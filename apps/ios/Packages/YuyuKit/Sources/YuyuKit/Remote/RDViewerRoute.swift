import Foundation
import Synchronization

public let rdRelayFeature = RDRelayDial.feature

/// The only information exchanged on the paired control channel. Addresses, pins and
/// node grants always come from this device's own verified account view.
struct RDViewerBinding: Sendable, Equatable {
  let regionId: String
  let generation: Int64
  let viewerId: String

  init(node: RDNode, viewerId: String) {
    regionId = node.id
    generation = node.generation
    self.viewerId = viewerId
  }

  func message(_ type: String? = nil) -> JSONValue {
    var fields: JSONObject = [
      "regionId": .string(regionId), "generation": .int(Int(generation)), "viewerId": .string(viewerId),
    ]
    if let type { fields["type"] = .string(type) }
    return .object(fields)
  }

  func matches(_ value: JSONValue) -> Bool {
    value["type"] == "rd.prepared" && value["viewerId"] == .string(viewerId)
      && value["regionId"] == .string(regionId) && value["generation"] == .int(Int(generation))
  }

  static func failure(code: Int?, node: RDNode) -> DataLaneFailure.Relay {
    switch code {
    case 4430: .bandwidth(node.name)
    case 4431: .streams(node.maxStreams)
    default: .nodeFailed(node.name)
    }
  }

  static func refusal(_ reason: JSONValue, node: RDNode) -> DataLaneFailure.Relay {
    switch reason.stringValue {
    case "signed-out": .hostSignedOut
    case "forbidden": .accountMismatch
    case "policy": .disabledByHost
    case "busy": .bandwidth(node.name)
    case "account-limit": .streams(node.maxStreams)
    case "unavailable": .unavailable
    default: .nodeFailed(node.name)
    }
  }
}

/// The dedicated socket is never pooled. Enforce its scope even for direct mux users.
final class RDStreamScope: Sendable {
  let viewerId: String
  private let count = Mutex(0)
  init(viewerId: String) { self.viewerId = viewerId }

  func take(_ target: LaneTarget, meta: JSONObject?) -> Bool {
    guard case .plugin(let pluginId, let channel) = target,
      pluginId == RemoteDesktopBinaryConstants.pluginId, meta?["viewerId"] == .string(viewerId)
    else { return false }
    return count.withLock { opened in
      guard
        (opened == 0 && channel == RemoteDesktopBinaryConstants.controlChannel)
          || (opened == 1 && channel == RemoteDesktopBinaryConstants.videoChannel)
      else { return false }
      opened += 1
      return true
    }
  }
}

/// Registered against one authenticated connection, never resumed on a different one.
final class RDPreparation: Sendable {
  let binding: RDViewerBinding
  let connection: Int
  let reply = AsyncStream.makeStream(of: JSONValue.self, bufferingPolicy: .bufferingOldest(1))
  private let transport = Mutex<(ended: Bool, socket: (any Transport)?)>((false, nil))

  init(_ binding: RDViewerBinding, connection: Int) {
    self.binding = binding
    self.connection = connection
  }

  func attach(_ socket: any Transport) -> Bool {
    transport.withLock { state in
      guard !state.ended else { return false }
      state.socket = socket
      return true
    }
  }

  func invalidate() {
    reply.continuation.finish()
    let socket = transport.withLock { state in
      defer { state = (true, nil) }
      return state.socket
    }
    socket?.close()
  }
}

extension DataLaneFailure {
  func restricted(_ reason: Relay, p2p: P2pFailureReason?) -> HostRequestError {
    var error = ClientDataLane.officialRelayRestrictedError(p2pReason: p2p)
    error.dataLaneFailure = DataLaneFailure(direct: direct, peer: peer, relay: reason)
    return error
  }
}

extension ClientDataLane {
  /// This is the final desktop-only candidate. Never insert it in the reusable endpoint
  /// list, where fallback, token substitution or a second viewer would be possible.
  static func dialViewer(
    via remote: RemoteChannel, context: RemoteChannel.DataLaneContext, viewerId: String,
    original: HostRequestError, approve: @Sendable (RDNode) async -> Bool,
    onAttempt: @Sendable () -> Void, onClose: @escaping @Sendable (HostRequestError) -> Void
  ) async throws -> (ClientDataLane, String) {
    try Task.checkCancellation()
    guard original.isOfficialRelayRestricted, let failure = original.dataLaneFailure,
      let access = context.relay, let regions = access.regions, let hostRelay = context.host.relay,
      context.isConnected, let account = context.client.account, isAccountId(account), access.allowed(),
      await remote.rdCurrent(context),
      await regions.rdAllowed(hostId: context.host.id, hostRelay: hostRelay),
      let grant = await regions.rdGrant()
    else { throw original }
    try Task.checkCancellation()
    let node = grant.node
    let p2p = original.p2pReason
    guard context.hostFeatures.contains(rdRelayFeature), context.supportsDataLane else {
      throw failure.restricted(.updateHost, p2p: p2p)
    }

    @Sendable func valid(_ candidate: RDGrant) async -> Bool {
      guard candidate.node == node, candidate.binding == grant.binding,
        candidate.account == grant.account, candidate.family == grant.family,
        access.allowed(), await regions.rdAllowed(hostId: context.host.id, hostRelay: hostRelay),
        await regions.rdValid(candidate)
      else { return false }
      return await remote.rdCurrent(context)
    }

    guard await valid(grant), await approve(node), !Task.isCancelled, await valid(grant)
    else { throw original }
    let binding = RDViewerBinding(node: node, viewerId: viewerId)
    let pending = RDPreparation(binding, connection: context.controlConnection)
    // Once the host has been asked, withdraw its reservation even if the reply
    // has not arrived yet. The joined socket installs its own renewal-aware watch.
    let changes = regions.changes()
    let preparing = Task {
      for await _ in changes {
        if Task.isCancelled { return }
        if await !valid(grant) {
          await remote.releaseRD(pending)
          return
        }
      }
    }
    defer { preparing.cancel() }
    onAttempt()
    do {
      let reply = try await remote.prepareRD(pending, context: context)
      if let refusal = reply["reason"] {
        throw failure.restricted(RDViewerBinding.refusal(refusal, node: node), p2p: p2p)
      }
      var current = grant
      var opened: (any Transport)?
      for attempt in 0...1 {
        try Task.checkCancellation()
        guard await valid(current) else { throw original }
        do {
          opened = try await RDRelayDial.open(
            hostId: hostRelay.id, grant: current, renew: { await regions.rdGrant() },
            valid: valid, changes: regions.changes(),
            onClose: { code in
              onClose(failure.restricted(RDViewerBinding.failure(code: code, node: node), p2p: p2p))
            })
          break
        } catch let close as RelaySocketClosed where attempt == 0 && (close.code == 4401 || close.code == 4403) {
          guard let refreshed = await regions.rdGrant(refresh: true), await valid(refreshed) else {
            throw original
          }
          current = refreshed
        }
      }
      guard let transport = opened else { throw original }
      guard pending.attach(transport) else { transport.close(); throw original }
      try Task.checkCancellation()
      let lane = try await withTaskCancellationHandler {
        try await performHandshake(
          transport: transport, hostKey: context.host.publicKey, deviceKey: context.deviceKey(),
          client: context.client, routeKind: .rdRelay, p2pFeature: false, rd: binding,
          onEnded: { Task { await remote.releaseRD(pending) } })
      } onCancel: {
        transport.close()
      }
      guard !Task.isCancelled, await valid(current) else { lane.close(); throw original }
      lane.restrictDesktop(to: viewerId)
      return (lane, node.name)
    } catch {
      await remote.releaseRD(pending)
      try Task.checkCancellation()
      if let e = error as? HostRequestError, e.isOfficialRelayRestricted || e.code == "forbidden" { throw e }
      let code = (error as? RelaySocketClosed)?.code
      throw failure.restricted(RDViewerBinding.failure(code: code, node: node), p2p: p2p)
    }
  }
}
