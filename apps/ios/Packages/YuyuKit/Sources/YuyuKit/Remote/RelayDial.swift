import Foundation
import Synchronization

/// How asking a host's relays to join it ended.
public enum RelayDialResult: Sendable {
  case joined(any RelaySocket, relay: String)
  /// Every relay that answered said the host is not signed in to it.
  case offline
  /// An official Kettu relay refused this device's account (`4403`): it is not the host's, or the
  /// sign-in is not valid.
  case forbidden
  /// An official Kettu relay refused this device's token (`4401`), which should be refreshed once.
  case unauthorized
  /// A relay refused for another reason, such as too many connections, or an owner-run relay's refusal.
  case refused(RelayRefusal)
  /// No relay answered.
  case unreachable

  /// For the log.
  var trace: TraceLine {
    switch self {
    case .joined: "handshake"
    case .offline: "host_offline"
    case .forbidden: "account_refused"
    case .unauthorized: "token_refused"
    case .refused(let reason): "\(reason)"
    case .unreachable: "unreachable"
    }
  }

  /// Whether an official Kettu relay rejected the caller's token (`4401` or `4403`).
  var isOfficialAuthRefusal: Bool {
    switch self {
    case .forbidden, .unauthorized: true
    default: false
    }
  }
}

/// How one relay's try ended, for the day's report.
public enum RelayAttempt: Sendable {
  case joined
  /// The relay could not be reached.
  case unreachable
  /// It answered without joining, as when the host is not signed in to it.
  case answered
  /// A listed node did not take the token made for it.
  case refusedNodeToken
}

/// All official attempts in a dial share one lookup, including a negative answer. The
/// attempts are cancelled together, so the first cancellation can end the shared wait.
private actor DialToken {
  private var pending: Task<String?, Never>?

  func value(
    _ fetch: @escaping @Sendable () async -> String?, waiting: (@Sendable (Bool) async -> Void)?
  ) async -> String? {
    guard !Task.isCancelled else { return nil }
    let request = pending ?? Task { await Self.wait(for: fetch, waiting: waiting) }
    pending = request
    return await withTaskCancellationHandler {
      await request.value
    } onCancel: {
      request.cancel()
    }
  }

  /// The service may keep working for another dial. Losing this race must not wait for it.
  static func wait(
    for fetch: @escaping @Sendable () async -> String?, waiting: (@Sendable (Bool) async -> Void)?
  ) async -> String? {
    guard !Task.isCancelled else { return nil }
    await waiting?(true)
    let (answers, answer) = AsyncStream<String?>.makeStream()
    Task {
      answer.yield(await fetch())
      answer.finish()
    }
    var iterator = answers.makeAsyncIterator()
    let token = await iterator.next() ?? nil
    await waiting?(false)
    return token
  }
}

extension RemoteChannel.RelayAccess {
  /// Try the same routes again with one fresh credential only on an official auth refusal.
  /// A renewal can also change the permitted regions and their individual node tokens.
  func dial(
    id: String, timeout: Duration?, stagger: Duration,
    plan: @Sendable () async -> (endpoints: [RelayEndpoint], mode: RelayRoutingMode),
    waiting: (@Sendable (Bool) async -> Void)? = nil,
    attempted: @escaping @Sendable (String, RelayAttempt, Bool) -> Void = { _, _, _ in }
  ) async throws -> (result: RelayDialResult, endpoints: [RelayEndpoint], hadToken: Bool) {
    let given = Mutex<String?>(nil)
    @Sendable func credential() async -> String? {
      guard canUseOfficial else { return nil }
      if let held = given.withLock({ $0 }) { return held }
      let fetched = await token(nil)
      given.withLock { $0 = fetched }
      return fetched
    }

    var refreshed = false
    while true {
      try Task.checkCancellation()
      let (endpoints, mode) = await plan()
      let official = Set(endpoints.filter(\.sendsToken).map(\.origin))
      let result = try await Relay.dial(
        relays: endpoints, id: id, token: credential, timeout: timeout, stagger: stagger, mode: mode,
        allowed: { canUseOfficial }, regions: regions, waiting: waiting, open: open,
        attempted: { origin, attempt in attempted(origin, attempt, official.contains(origin)) })
      if result.isOfficialAuthRefusal, !refreshed, canUseOfficial, let current = given.withLock({ $0 }),
        let fresh = await DialToken.wait(for: { await token(current) }, waiting: waiting), fresh != current
      {
        refreshed = true
        given.withLock { $0 = fresh }
        continue
      }
      // The official-only switch may have barred a sponsor while its socket was opening.
      if case .joined(let socket, let origin) = result, official.contains(origin),
        let regions, await regions.isBarred(origin)
      {
        socket.close()
        continue
      }
      return (result, endpoints, given.withLock { $0 != nil })
    }
  }
}

extension Relay {
  /// Asks a host's relays to join this device to the host, keeping the first that joins and closing
  /// the rest. In `.auto` mode, dials sequentially with `stagger`; in `.priority` mode, dials
  /// tier-by-tier (healthy tiers first, cooling-down tiers last), launching all endpoints within a
  /// tier concurrently, advancing at 0 ms when every endpoint in the frontier tier fails/refuses,
  /// and staggering the next tier after `tierStagger` on silence. Throws only `CancellationError`.
  /// - Parameters:
  ///   - relays: the relays, in the order to try them.
  ///   - id: the host's relay id.
  ///   - token: asks for this device's credential once, only for official relays.
  ///   - timeout: how long the whole try has, or nil when the caller manages the deadline.
  ///   - stagger: delay between sequential starts in `.auto` mode.
  ///   - mode: `.auto` (sequential stagger) or `.priority` (tiered staggered failover).
  ///   - tierStagger: delay before dialing the next tier on silence in `.priority` mode.
  ///   - attempted: a relay's try ended, unless the dial ended first.
  public static func dial(
    relays: [RelayEndpoint], id: String, token: @escaping @Sendable () async -> String?,
    timeout: Duration?, stagger: Duration = Relay.stagger,
    mode: RelayRoutingMode = .auto, tierStagger: Duration? = nil,
    allowed: @escaping @Sendable () -> Bool = { true }, regions: RelayRegionService? = nil,
    waiting: (@Sendable (Bool) async -> Void)? = nil,
    open: @escaping @Sendable (URL, _ pin: String?) throws -> any RelaySocket,
    attempted: @escaping @Sendable (String, RelayAttempt) -> Void = { _, _ in }
  ) async throws -> RelayDialResult {
    struct SettledRefusal: Sendable {
      let refusal: RelayRefusal
      let sendsToken: Bool
    }

    enum Event: Sendable {
      case joined(any RelaySocket, String)
      /// A relay that did not join, with its refusal and tier index (for priority mode).
      case settled(SettledRefusal?, tierIndex: Int)
      /// The wait after the `started`th relay or tier ran out.
      case stagger(Int)
      case timeout
    }

    let shared = DialToken()
    @Sendable func attempt(_ endpoint: RelayEndpoint, tierIndex: Int) async -> Event {
      let relay = endpoint.origin
      let credential: String?
      let nodeToken: String?
      if endpoint.sendsToken {
        guard allowed(), let token = await shared.value(token, waiting: waiting), !Task.isCancelled, allowed() else {
          return .settled(nil, tierIndex: tierIndex)
        }
        if let regions {
          guard let current = await regions.authorizedForDial(endpoint), !Task.isCancelled, allowed() else {
            return .settled(nil, tierIndex: tierIndex)
          }
          nodeToken = current.token
        } else {
          nodeToken = endpoint.token
        }
        credential = nodeToken ?? token
      } else {
        nodeToken = nil
        credential = nil
      }
      guard let url = socketURL(relay, path: connectPath(id)), let socket = try? open(url, endpoint.pin) else {
        attempted(relay, .unreachable)
        return .settled(nil, tierIndex: tierIndex)
      }
      do {
        try await socket.open()
      } catch {
        socket.close()
        if !Task.isCancelled { attempted(relay, .unreachable) }
        return .settled(nil, tierIndex: tierIndex)
      }
      guard !Task.isCancelled, !endpoint.sendsToken || allowed() else {
        socket.close()
        return .settled(nil, tierIndex: tierIndex)
      }
      socket.send(.text(connectMessage(token: credential)))
      do {
        while true {
          if case .text(let text) = try await socket.receive(), isJoined(text) {
            attempted(relay, .joined)
            return .joined(socket, relay)
          }
        }
      } catch let closed as RelaySocketClosed {
        // A relay that closed without a reason answered, but said nothing of the host.
        var refusal = closed.code.flatMap(RelayRefusal.init(closeCode:)) ?? .offline
        // What a node says of its own token says nothing of the account or the host.
        let nodeRefused = nodeToken != nil && (refusal == .unauthorized || refusal == .forbidden)
        if !Task.isCancelled { attempted(relay, nodeRefused ? .refusedNodeToken : .answered) }
        if nodeRefused { refusal = .offline }
        return .settled(SettledRefusal(refusal: refusal, sendsToken: endpoint.sendsToken), tierIndex: tierIndex)
      } catch {
        socket.close()
        return .settled(nil, tierIndex: tierIndex)
      }
    }

    guard !relays.isEmpty else { return .unreachable }

    // Build dial batches: one endpoint per batch in `.auto` mode, or grouped by (coolingDown, tier)
    // in `.priority` mode so healthy higher tiers are dialed concurrently before lower/cooling tiers.
    let batches: [[RelayEndpoint]]
    let effectiveStagger: Duration
    if mode == .priority {
      var healthyByTier: [Int: [RelayEndpoint]] = [:]
      var coolingByTier: [Int: [RelayEndpoint]] = [:]
      for (idx, endpoint) in relays.enumerated() {
        // Within a tier, try a healthy manual pick first, then what a session would move to.
        let picked = endpoint.isPicked && !endpoint.coolingDown
        let key = 3 * (endpoint.tier ?? idx) + (picked ? 0 : endpoint.isWorthMoving ? 1 : 2)
        if endpoint.coolingDown, !endpoint.isWorthMoving {
          coolingByTier[key, default: []].append(endpoint)
        } else {
          healthyByTier[key, default: []].append(endpoint)
        }
      }
      var grouped: [[RelayEndpoint]] = []
      for tier in healthyByTier.keys.sorted() {
        if let list = healthyByTier[tier], !list.isEmpty { grouped.append(list) }
      }
      for tier in coolingByTier.keys.sorted() {
        if let list = coolingByTier[tier], !list.isEmpty { grouped.append(list) }
      }
      batches = grouped
      effectiveStagger = tierStagger ?? (stagger == .zero ? .zero : Relay.priorityTierStagger)
    } else {
      batches = relays.map { [$0] }
      effectiveStagger = stagger
    }

    let result = await withTaskGroup(of: Event.self) { group -> RelayDialResult in
      var nextBatch = 0
      var remainingPerBatch = batches.map(\.count)
      var unsettled = relays.count
      var refusals: [SettledRefusal] = []

      func startNextBatch() {
        guard nextBatch < batches.count else { return }
        let batchIndex = nextBatch
        let batch = batches[batchIndex]
        nextBatch += 1
        let started = nextBatch
        let mixed = batch.contains { !$0.isSponsor }
        for endpoint in batch {
          group.addTask {
            if endpoint.isSponsor, endpoint.proPool != .premium, mixed {
              do {
                try await Task.sleep(for: Relay.sponsorStartDelay)
              } catch {
                return .settled(nil, tierIndex: batchIndex)
              }
            }
            return await attempt(endpoint, tierIndex: batchIndex)
          }
        }
        if nextBatch < batches.count {
          group.addTask {
            if effectiveStagger > .zero {
              try? await Task.sleep(for: effectiveStagger)
            }
            return .stagger(started)
          }
        }
      }
      func verdict() -> RelayDialResult {
        if refusals.isEmpty { return .unreachable }
        let official = refusals.filter(\.sendsToken).map(\.refusal)
        let own = refusals.filter { !$0.sendsToken }.map(\.refusal)
        // Official auth refusals (4403/4401) are strictly scoped to tokened official endpoints.
        if official.contains(.forbidden) { return .forbidden }
        if official.contains(.unauthorized) { return .unauthorized }
        if let other = official.first(where: { $0 != .offline }) { return .refused(other) }
        // Never let an owner-hosted refusal (such as 4401/4403) mask an official host-offline answer.
        if official.contains(.offline) { return .offline }
        if let other = own.first(where: { $0 != .offline }) { return .refused(other) }
        return .offline
      }
      /// Ends the try with `result`: the rest are given up, and a relay that joined meanwhile closed.
      func finish(_ result: RelayDialResult) async -> RelayDialResult {
        group.cancelAll()
        while let late = await group.next() {
          if case .joined(let socket, _) = late { socket.close() }
        }
        return result
      }

      if let timeout {
        group.addTask {
          try? await Task.sleep(for: timeout)
          return .timeout
        }
      }
      startNextBatch()
      while let event = await group.next() {
        switch event {
        case .joined(let socket, let relay):
          return await finish(.joined(socket, relay: relay))
        case .settled(let refusal, let tierIndex):
          unsettled -= 1
          remainingPerBatch[tierIndex] -= 1
          if let refusal { refusals.append(refusal) }
          if unsettled == 0 { return await finish(verdict()) }
          // In `.auto` mode every batch has size 1; in `.priority` mode advance immediately (0 ms)
          // as soon as every endpoint in the current frontier tier has settled with a failure/refusal.
          if tierIndex == nextBatch - 1, remainingPerBatch[tierIndex] == 0 {
            startNextBatch()
          }
        case .stagger(let started):
          // Only the wait after the latest batch start counts.
          if started == nextBatch { startNextBatch() }
        case .timeout:
          return await finish(verdict())
        }
      }
      return verdict()
    }
    if Task.isCancelled {
      if case .joined(let socket, _) = result { socket.close() }
      throw CancellationError()
    }
    return result
  }
}

/// A transport over a socket the relay joined to the host: each binary message is one Noise
/// message, and the relay's own text, as its `pong`, is passed over but for `drain`, which says
/// the region is being emptied.
public final class RelayTransport: Transport {
  private let socket: any RelaySocket
  private let drained: @Sendable () -> Void

  public init(_ socket: any RelaySocket, drained: @escaping @Sendable () -> Void = {}) {
    self.socket = socket
    self.drained = drained
  }

  public func send(_ message: Data) throws {
    guard message.count <= maxNoiseMessage else { throw TransportError.tooLong }
    socket.send(.data(message))
  }

  public func receive() async throws -> Data {
    while true {
      let message: RelaySocketMessage
      do {
        message = try await socket.receive()
      } catch {
        throw TransportError.closed
      }
      guard case .data(let data) = message else {
        if case .text(let text) = message, Relay.isDrain(text) { drained() }
        continue
      }
      // The channel carries binary messages only, none longer than a Noise message.
      guard data.count <= maxNoiseMessage else {
        socket.close()
        throw TransportError.tooLong
      }
      return data
    }
  }

  public func close() {
    socket.close()
  }

  public func drained(below limit: Int) async {
    await socket.drained(below: limit)
  }
}
