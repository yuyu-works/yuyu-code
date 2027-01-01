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
    /// The node turns the viewer away, or the computer or somebody asked does.
    case refused
    /// This device may not have it any more.
    case withdrawn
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

/// Why a viewer did not get through a node, or what ended it there.
struct RDViewerFailure: Error {
  /// What the user hears of it; nil when no node came into it.
  var relay: DataLaneFailure.Relay?
  var ending = RDViewerBinding.Ending.refused
  /// The status code a window has where no node came into it.
  var reason: String?

  /// Whether its line went, so that the node may do when it is tried again.
  var isBroken: Bool { ending == .lost || ending == .left }

  /// For the log.
  var trace: TraceLine {
    switch (ending, relay, reason) {
    case (.lost, _, _): "broke"
    case (.left, _, _): "host_left"
    case (.refused, let relay?, _): relay.trace
    case (.refused, nil, "no_rd_node"): "no_node"
    case (.refused, nil, "signed-out"): "signed_out"
    case (.refused, nil, _), (.withdrawn, _, _): "not_allowed"
    }
  }
}

/// The dedicated socket is never pooled. Enforce its scope even for direct mux users.
final class RDStreamScope: Sendable {
  let viewerId: String
  let purpose: RDViewerPurpose?
  private let media: Bool
  private let count = Mutex(0)
  init(viewerId: String, purpose: RDViewerPurpose? = nil, media: Bool = false) {
    self.media = media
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
      if channel == RemoteDesktopBinaryConstants.mediaChannel {
        return media && opened == 2 && meta?.count == 1
      }
      // No optional stream advances the required control/video sequence.
      if channel == RemoteDesktopBinaryConstants.audioChannel || channel == RemoteDesktopBinaryConstants.clipChannel {
        return opened == 2 && meta?.count == 2 && meta?["v"] == .int(1)
      }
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
  /// Why no way led to the host, this being why none did before the node was asked.
  func afterNode(_ failure: RDViewerFailure) -> HostRequestError {
    if let relay = failure.relay, let ways = dataLaneFailure { return ways.restricted(relay, p2p: p2pReason) }
    var error = self
    if let reason = failure.reason { error.reason = reason }
    return error
  }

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

/// One choice on a particular control connection. A return after failure has no live viewer.
public struct RDNodeSwitch: Sendable {
  private let remote: RemoteChannel
  private let connection: Int
  private let viewer: RemoteDesktopBinarySession?

  public init?(via remote: RemoteChannel, from viewer: RemoteDesktopBinarySession?) {
    guard let connection = remote.desktopConnection, viewer?.canSwitchNode != false else { return nil }
    self.remote = remote
    self.connection = connection
    self.viewer = viewer
  }

  public var isCurrent: Bool {
    remote.desktopConnection == connection && viewer?.canSwitchNode != false
  }

  /// Ask without saving anything until the answer and the original route have both been checked.
  public func awaitApproval(
    _ node: RDNode, approve: @escaping @Sendable (RDNode) async -> Bool
  ) async throws -> ClientDataLane.ApprovalOutcome {
    guard isCurrent else { return .answered(false) }
    let answer = try await ClientDataLane.awaitApproval(
      node, timeout: RDViewerBinding.approvalTimeout, approve: approve)
    return isCurrent ? answer : .answered(false)
  }
}

extension ClientDataLane {
  /// How somebody asked about a node answered.
  public enum ApprovalOutcome: Sendable {
    case answered(Bool)
    case timedOut
  }

  static func awaitApproval(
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

  /// Goes through a sponsor's node. Never insert it in the reusable endpoint list, where fallback,
  /// token substitution or a second viewer would be possible. Until `approve` says yes, the node
  /// hears nothing at all, and the host nothing of it.
  /// `last` is the node to go through as long as it is listed, or else the best there is now.
  /// `onClose` hears of an end this side did not ask for, before the lane closes with it. It throws
  /// `RDViewerFailure`, or the host's answer to every way there is.
  static func dialNode(
    via remote: RemoteChannel, context: RemoteChannel.DataLaneContext, viewerId: String,
    purpose: RDViewerPurpose? = nil, last: RDNode? = nil, allowFallback: Bool = true,
    keepalive: Keepalive = .standard,
    welcomeTimeout: Duration = DataLaneConstants.welcomeTimeout,
    approve: (RDNode, @Sendable () async -> Bool) async throws -> ApprovalOutcome, onAttempt: @Sendable () -> Void,
    onStep: @Sendable (TraceLine) -> Void = { _ in }, onClose: @escaping @Sendable (RDViewerFailure) -> Void
  ) async throws -> (ClientDataLane, RDNode) {
    try Task.checkCancellation()
    guard let access = context.relay, let regions = access.regions, let hostRelay = context.host.relay,
      context.isConnected
    else { throw RDViewerFailure() }
    guard let account = context.client.account, isAccountId(account) else {
      throw RDViewerFailure(reason: "signed-out")
    }
    guard access.allowed(), await remote.rdCurrent(context),
      await regions.rdAllowed(hostId: context.host.id, hostRelay: hostRelay)
    else { throw RDViewerFailure(reason: "policy") }
    var found = await regions.rdGrant(for: last)
    if allowFallback, found == nil, last != nil { found = await regions.rdGrant() }
    guard let grant = found else { throw RDViewerFailure(reason: "no_rd_node") }
    try Task.checkCancellation()
    onStep("listed")
    let node = grant.node
    guard context.hostFeatures.contains(rdRelayFeature), context.supportsDataLane else {
      throw RDViewerFailure(relay: .updateHost)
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
    @Sendable func failure(_ code: Int?) -> RDViewerFailure {
      RDViewerFailure(
        relay: RDViewerBinding.failure(code: code, node: node), ending: RDViewerBinding.ending(code: code))
    }

    guard await valid(grant) else { throw RDViewerFailure() }
    await remote.openRD(pending)
    do {
      switch try await approve(node, { await valid(grant) }) {
      case .timedOut:
        throw RDViewerFailure(relay: .approvalTimeout)
      case .answered(let approved):
        guard await valid(grant) else { throw RDViewerFailure() }
        guard approved else { throw RDViewerFailure(relay: .declined) }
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
      onStep(reply["reason"] == nil ? "host there" : "host not there")
      if let refusal = reply["reason"] {
        // One that could not reach the node may a moment later.
        throw RDViewerFailure(
          relay: RDViewerBinding.refusal(refusal, node: node), ending: refusal == "failed" ? .lost : .refused)
      }
      var current = grant
      var opened: (any Transport)?
      for attempt in 0...1 {
        try Task.checkCancellation()
        guard await valid(current) else { throw RDViewerFailure() }
        do {
          opened = try await RDRelayDial.open(
            hostId: hostRelay.id, grant: current, renew: { await regions.rdGrant(renewing: $0) },
            valid: valid, changes: regions.changes(),
            now: access.node.now, get: access.node.get, socket: access.node.socket,
            onClose: { onClose(failure($0)) })
          break
        } catch let close as RelaySocketClosed where attempt == 0 && (close.code == 4401 || close.code == 4403) {
          guard let refreshed = await regions.rdGrant(renewing: current, refresh: true), await valid(refreshed) else {
            throw RDViewerFailure()
          }
          current = refreshed
        }
      }
      guard let transport = opened else { throw RDViewerFailure() }
      onStep("met")
      guard pending.attach(transport, onWithdrawn: { onClose(RDViewerFailure(ending: .withdrawn)) }) else {
        transport.close()
        throw RDViewerFailure()
      }
      let lane = try await performHandshake(
        transport: transport, hostKey: context.host.publicKey, deviceKey: context.deviceKey(),
        client: context.client, routeKind: .rdRelay, p2pFeature: false, rd: binding, welcomeTimeout: welcomeTimeout,
        clock: context.clock, keepalive: keepalive, onEnded: { Task { await remote.releaseRD(pending) } })
      guard !Task.isCancelled, await valid(current) else { lane.close(); throw RDViewerFailure() }
      lane.restrictDesktop(to: viewerId, purpose: purpose)
      // A window belongs to the connection the computer shows it on, a desktop to the session.
      if purpose == nil {
        guard await remote.keepRD(pending, context: context) else { lane.close(); throw RDViewerFailure() }
      }
      return (lane, node)
    } catch {
      await remote.releaseRD(pending)
      try Task.checkCancellation()
      if error is RDViewerFailure { throw error }
      if let answer = error as? HostRequestError,
        answer.isOfficialRelayRestricted || answer.code == "forbidden" || answer.reason == "update_host"
      {
        throw answer
      }
      throw failure((error as? RelaySocketClosed)?.code)
    }
  }
}

/// The way through a sponsor's node during one dial of a desktop: which node, whether the user
/// agreed to it, and why it did not do.
final class RDNodeWay: Sendable {
  /// What the user says to a node.
  struct Consent: Sendable {
    /// Whether they agreed to it before.
    var isGiven: @Sendable (RDNode) async -> Bool
    var ask: @Sendable (RDNode) async -> Bool
    /// How long they have to answer.
    var timeout: Duration
  }

  /// The computer ended the desktop before it was open. One that reads which viewer the next takes
  /// the place of is not asked: it turns that one away itself.
  struct EndedByHost: Error {}

  /// How long the computer has to answer there once the two have met.
  static let answer: Duration = .seconds(8)

  private struct State {
    var failure = RDViewerFailure()
    /// The one to stay with.
    var node: RDNode?
    /// The one there was a yes for.
    var agreed: RDNode?
  }

  private let remote: RemoteChannel
  private let context: RemoteChannel.DataLaneContext
  private let consent: Consent
  private let last: RDNode?
  private let allowFallback: Bool
  private let keepalive: ClientDataLane.Keepalive
  private let state: Mutex<State>

  /// `last` is the node the desktop came through before.
  init(
    via remote: RemoteChannel, context: RemoteChannel.DataLaneContext, consent: Consent, last: RDNode?,
    allowFallback: Bool,
    keepalive: ClientDataLane.Keepalive
  ) {
    self.remote = remote
    self.context = context
    self.consent = consent
    self.last = last
    self.allowFallback = allowFallback
    self.keepalive = keepalive
    state = Mutex(State(node: last))
  }

  /// Why it did not do, once it did not.
  var failure: RDViewerFailure { state.withLock { $0.failure } }

  func open(
    _ attempt: RDViewerDial.Attempt, of dial: RDViewerDial, onAttempt: @Sendable () -> Void
  ) async -> RDViewerDial.Outcome {
    let ended = Mutex<RDViewerFailure?>(nil)
    do {
      let (lane, node) = try await ClientDataLane.dialNode(
        via: remote, context: context, viewerId: attempt.viewerId, last: state.withLock { $0.node },
        allowFallback: allowFallback, keepalive: keepalive, welcomeTimeout: Self.answer,
        approve: { try await self.approve($0, valid: $1, for: attempt, of: dial) },
        onAttempt: onAttempt, onStep: { dial.reached($0, by: attempt) },
        onClose: { failure in ended.withLock { $0 = $0 ?? failure } })
      return .through(
        RDViewerDial.Path(
          way: .node, viewerId: attempt.viewerId, lane: lane, node: node, problem: { ended.withLock { $0 } }))
    } catch let failure as RDViewerFailure {
      let isWorthAgain = await isWorthAgain(after: failure)
      if failure.ending == .left, !context.readsReplaces, await remote.answers(on: context.controlConnection) {
        return .refused(EndedByHost())
      }
      // The others did not do while the desktop came by it, and trying them only puts its answer off.
      if last != nil, failure.relay?.isFull == true { return .refused(failure) }
      return .failed(broke: isWorthAgain, why: failure.trace)
    } catch is CancellationError {
      return .failed(broke: false, why: "canceled")
    } catch {
      return .refused(error)
    }
  }

  /// Notes why it did not do. It may the next time when only its line went, while the computer can
  /// still be asked to come there.
  func isWorthAgain(after failure: RDViewerFailure) async -> Bool {
    state.withLock { if failure.relay != nil { $0.failure = failure } }
    guard failure.isBroken else { return false }
    return await remote.isOn(context.controlConnection)
  }

  /// Whether the desktop may go through `node`. Nobody is asked before the other ways had their time.
  private func approve(
    _ node: RDNode, valid: @Sendable () async -> Bool, for attempt: RDViewerDial.Attempt, of dial: RDViewerDial
  ) async throws -> ClientDataLane.ApprovalOutcome {
    let agreed = state.withLock { state in
      state.node = node
      return state.agreed
    }
    if agreed?.sameRoute(as: node) == true { return .answered(true) }
    if await consent.isGiven(node) { return .answered(true) }
    try await dial.relaysTurn()
    guard await valid() else { throw RDViewerFailure() }
    dial.reached("asked", by: attempt)
    let outcome = try await dial.whileAsking { [consent] in
      try await ClientDataLane.awaitApproval(node, timeout: consent.timeout, approve: consent.ask)
    }
    if case .answered(true) = outcome {
      state.withLock { $0.agreed = node }
      dial.reached("agreed", by: attempt)
    }
    return outcome
  }
}
