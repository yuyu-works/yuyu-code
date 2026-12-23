import Foundation
import Synchronization

public let rdRelayFeature = RDRelayDial.feature

/// Desktop viewers omit the purpose for compatibility with existing hosts.
enum RDViewerPurpose: String, Sendable {
  case computerLive = "computer-live-v1"
}

/// The only information exchanged on the paired control channel. Addresses, pins and
/// node grants always come from this device's own verified account view.
struct RDViewerBinding: Sendable, Equatable {
  static let approvalTimeout: Duration = .seconds(120)

  let regionId: String
  let generation: Int64
  let viewerId: String
  let purpose: RDViewerPurpose?

  init(node: RDNode, viewerId: String, purpose: RDViewerPurpose? = nil) {
    regionId = node.id
    generation = node.generation
    self.viewerId = viewerId
    self.purpose = purpose
  }

  func message(_ type: String? = nil) -> JSONValue {
    var fields: JSONObject = [
      "regionId": .string(regionId), "generation": .int(Int(generation)), "viewerId": .string(viewerId),
    ]
    if let type { fields["type"] = .string(type) }
    if let purpose { fields["purpose"] = .string(purpose.rawValue) }
    return .object(fields)
  }

  func matches(_ value: JSONValue) -> Bool {
    value["type"] == "rd.prepared" && value["viewerId"] == .string(viewerId)
      && value["regionId"] == .string(regionId) && value["generation"] == .int(Int(generation))
      && value["purpose"] == purpose.map { .string($0.rawValue) }
  }

  /// How a viewer's connection ended that this side did not end.
  enum Ending {
    /// It just went, as with the network or a node that restarts.
    case lost
    /// The computer's end went, whether the computer closed it or lost it.
    case left
    /// The node turns the viewer away.
    case refused
  }

  static func ending(code: Int?) -> Ending {
    switch code {
    // By which of the computer's connections to the node went first: the one it took the viewer on,
    // or the one it signed in with. A computer that ends the picture closes both at once.
    case 1000, 4404: .left
    case let code? where (4400..<4500).contains(code): .refused
    default: .lost
    }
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
    case "approval-timeout": .approvalTimeout
    case "unavailable": .unavailable
    default: .nodeFailed(node.name)
    }
  }
}

/// The dedicated socket is never pooled. Enforce its scope even for direct mux users.
final class RDStreamScope: Sendable {
  let viewerId: String
  let purpose: RDViewerPurpose?
  private let count = Mutex(0)
  init(viewerId: String, purpose: RDViewerPurpose? = nil) {
    self.viewerId = viewerId
    self.purpose = purpose
  }

  func take(_ target: LaneTarget, meta: JSONObject?) -> Bool {
    guard meta?["viewerId"] == .string(viewerId) else { return false }
    if purpose == .computerLive {
      guard target == .core(service: .computerLive), meta?.count == 2, meta?["v"] == .int(1)
      else { return false }
      return count.withLock { opened in
        guard opened == 0 else { return false }
        opened += 1
        return true
      }
    }
    guard case .plugin(let pluginId, let channel) = target,
      pluginId == RemoteDesktopBinaryConstants.pluginId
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

/// Registered against one authenticated connection, never resumed on a different one before its
/// picture is open.
final class RDPreparation: Sendable {
  private struct Link {
    var ended = false
    var socket: (any Transport)?
    var onWithdrawn: (@Sendable () -> Void)?
  }

  let binding: RDViewerBinding
  let connection: Int
  let reply = AsyncStream.makeStream(of: JSONValue.self, bufferingPolicy: .bufferingOldest(1))
  private let link = Mutex(Link())

  init(_ binding: RDViewerBinding, connection: Int) {
    self.binding = binding
    self.connection = connection
  }

  func attach(_ socket: any Transport, onWithdrawn: @escaping @Sendable () -> Void = {}) -> Bool {
    link.withLock { link in
      guard !link.ended else { return false }
      link.socket = socket
      link.onWithdrawn = onWithdrawn
      return true
    }
  }

  /// Ends the viewer. `withdrawn` says that this device may not have it any more, rather than that
  /// something it needs went.
  func invalidate(withdrawn: Bool = false) {
    reply.continuation.finish()
    let last = link.withLock { link in
      defer { link = Link(ended: true) }
      return link
    }
    if withdrawn { last.onWithdrawn?() }
    last.socket?.close()
  }
}

extension DataLaneFailure {
  func restricted(_ reason: Relay, p2p: P2pFailureReason?) -> HostRequestError {
    var error = ClientDataLane.officialRelayRestrictedError(p2pReason: p2p)
    error.dataLaneFailure = DataLaneFailure(direct: direct, peer: peer, relay: reason)
    return error
  }
}

extension RemoteChannel.DataLaneContext {
  public var supportsComputerLive: Bool {
    supportsDataLane && hostFeatures.contains(computerLiveFeature)
  }
}

extension HostRequestError {
  /// Map local diagnostics and explicit peer denials to stable window status codes.
  /// Never expose the peer's free-form message, node address or account metadata.
  public var computerLiveReason: String {
    if let safeReason = reason.flatMap({ computerLiveReasonCode(.string($0)) }), safeReason != "unknown" {
      return safeReason
    }
    switch dataLaneFailure?.relay {
    case .declined: return "relay_declined"
    case .approvalTimeout: return "relay_approval_timeout"
    case .bandwidth: return "busy"
    case .streams: return "account-limit"
    case .hostSignedOut: return "signed-out"
    case .accountMismatch: return "account_mismatch"
    case .disabledByHost: return "policy"
    case .updateHost: return "update_host"
    case .nodeFailed: return "host_offline"
    default: break
    }
    if isOfficialRelayRestricted { return "relay_restricted" }
    switch code {
    case "forbidden": return "forbidden"
    case "timeout": return "host_timeout"
    case "busy": return "busy"
    case "unsupported": return "update_host"
    default: return "host_offline"
    }
  }
}

extension ClientDataLane {
  private enum ApprovalOutcome: Sendable {
    case answered(Bool)
    case timedOut
  }

  private static func awaitApproval(
    _ node: RDNode,
    timeout: Duration,
    approve: @escaping @Sendable (RDNode) async -> Bool
  ) async throws -> ApprovalOutcome {
    let outcome = await withTaskGroup(of: ApprovalOutcome?.self) { group in
      group.addTask {
        .answered(await approve(node))
      }
      group.addTask {
        do {
          try await Task.sleep(for: timeout)
          return .timedOut
        } catch {
          return nil
        }
      }
      var result: ApprovalOutcome = .answered(false)
      while let next = await group.next() {
        if let next {
          result = next
          break
        }
      }
      group.cancelAll()
      return result
    }
    try Task.checkCancellation()
    return outcome
  }

  /// This is the final desktop-only candidate. Never insert it in the reusable endpoint
  /// list, where fallback, token substitution or a second viewer would be possible.
  /// `last` is the node the picture before came through, and then the only one tried.
  /// `onClose` hears of an end this side did not ask for; `onWithdrawn` that this device may not
  /// have the viewer any more.
  static func dialViewer(
    via remote: RemoteChannel, context: RemoteChannel.DataLaneContext, viewerId: String,
    purpose: RDViewerPurpose? = nil, last: RDNode? = nil,
    original: HostRequestError, approve: @escaping @Sendable (RDNode) async -> Bool,
    approvalTimeout: Duration = RDViewerBinding.approvalTimeout, keepalive: Keepalive = .standard,
    onAttempt: @Sendable () -> Void, onWithdrawn: @escaping @Sendable () -> Void = {},
    onClose: @escaping @Sendable (HostRequestError, RDViewerBinding.Ending) -> Void
  ) async throws -> (ClientDataLane, RDNode) {
    try Task.checkCancellation()
    guard original.isOfficialRelayRestricted, let failure = original.dataLaneFailure,
      let access = context.relay, let regions = access.regions, let hostRelay = context.host.relay,
      context.isConnected
    else { throw original }
    func unavailable(_ reason: String) -> HostRequestError {
      var error = original
      if purpose == .computerLive { error.reason = reason }
      return error
    }
    guard let account = context.client.account, isAccountId(account) else { throw unavailable("signed-out") }
    guard access.allowed(), await remote.rdCurrent(context),
      await regions.rdAllowed(hostId: context.host.id, hostRelay: hostRelay)
    else { throw unavailable("policy") }
    guard let grant = await regions.rdGrant(for: last) else { throw unavailable("no_rd_node") }
    try Task.checkCancellation()
    let node = grant.node
    let p2p = original.p2pReason
    guard context.hostFeatures.contains(rdRelayFeature), context.supportsDataLane else {
      throw failure.restricted(.updateHost, p2p: p2p)
    }

    let binding = RDViewerBinding(node: node, viewerId: viewerId, purpose: purpose)
    let pending = RDPreparation(binding, connection: context.controlConnection)
    @Sendable func valid(_ candidate: RDGrant) async -> Bool {
      guard candidate.sameRoute(as: grant),
        access.allowed(), await regions.rdAllowed(hostId: context.host.id, hostRelay: hostRelay),
        await regions.rdValid(candidate)
      else { return false }
      return await remote.rdCurrent(context, for: pending)
    }

    guard await valid(grant) else { throw original }
    await remote.openRD(pending)
    do {
      switch try await awaitApproval(node, timeout: approvalTimeout, approve: approve) {
      case .timedOut:
        throw failure.restricted(.approvalTimeout, p2p: p2p)
      case .answered(let approved):
        guard await valid(grant) else { throw original }
        guard approved else {
          throw purpose == .computerLive ? failure.restricted(.declined, p2p: p2p) : original
        }
      }
    } catch {
      await remote.releaseRD(pending)
      throw error
    }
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
            hostId: hostRelay.id, grant: current, renew: { await regions.rdGrant(renewing: $0) },
            valid: valid, changes: regions.changes(),
            now: access.node.now, get: access.node.get, socket: access.node.socket,
            onClose: { code in
              onClose(
                failure.restricted(RDViewerBinding.failure(code: code, node: node), p2p: p2p),
                RDViewerBinding.ending(code: code))
            })
          break
        } catch let close as RelaySocketClosed where attempt == 0 && (close.code == 4401 || close.code == 4403) {
          guard let refreshed = await regions.rdGrant(renewing: current, refresh: true), await valid(refreshed) else {
            throw original
          }
          current = refreshed
        }
      }
      guard let transport = opened else { throw original }
      guard pending.attach(transport, onWithdrawn: onWithdrawn) else { transport.close(); throw original }
      try Task.checkCancellation()
      let lane = try await withTaskCancellationHandler {
        try await performHandshake(
          transport: transport, hostKey: context.host.publicKey, deviceKey: context.deviceKey(),
          client: context.client, routeKind: .rdRelay, p2pFeature: false, rd: binding, keepalive: keepalive,
          onEnded: { Task { await remote.releaseRD(pending) } })
      } onCancel: {
        transport.close()
      }
      guard !Task.isCancelled, await valid(current) else { lane.close(); throw original }
      lane.restrictDesktop(to: viewerId, purpose: purpose)
      // A window belongs to the connection the computer shows it on, a desktop to the session.
      if purpose == nil {
        guard await remote.keepRD(pending, context: context) else { lane.close(); throw original }
      }
      return (lane, node)
    } catch {
      await remote.releaseRD(pending)
      try Task.checkCancellation()
      if let e = error as? HostRequestError,
        e.isOfficialRelayRestricted || e.code == "forbidden" || e.reason == "update_host"
      {
        throw e
      }
      let code = (error as? RelaySocketClosed)?.code
      throw failure.restricted(RDViewerBinding.failure(code: code, node: node), p2p: p2p)
    }
  }
}
