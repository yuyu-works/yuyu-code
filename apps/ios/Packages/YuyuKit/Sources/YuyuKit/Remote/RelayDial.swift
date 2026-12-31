import Foundation
import Synchronization
import os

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

/// Only time spent fetching a credential pauses the dial, including a refresh after a refusal.
struct RelayTokenWait {
  private(set) var began: ContinuousClock.Instant?
  private var elapsed: Duration = .zero

  mutating func update(_ waiting: Bool, at now: ContinuousClock.Instant) {
    if waiting {
      began = now
    } else if let began {
      elapsed += now - began
      self.began = nil
    }
  }

  func deadline(
    from start: ContinuousClock.Instant, limit: Duration, at now: ContinuousClock.Instant
  ) -> ContinuousClock.Instant {
    start + limit + elapsed + (began.map { now - $0 } ?? .zero)
  }
}

/// All official attempts in a dial share one lookup, including a negative answer. The
/// attempts are cancelled together, so the first cancellation can end the shared wait.
actor DialToken {
  /// Scoped to this lookup so simultaneous dials can share a renewal independently.
  @TaskLocal static var onRenewal: (@Sendable () -> Void)?
  private var waitedForRenewal = false

  let timeout: Duration?
  private let start = ContinuousClock.now
  private let waiting: (@Sendable (Bool) async -> Void)?
  private var waits = RelayTokenWait()
  private var pending: Task<String?, Never>?
  private(set) var given: String?
  private(set) var refused: String?
  private var usedNodeAlone = false
  private(set) var triedMainAccess = false
  private var receivedAt: ContinuousClock.Instant?
  private var waitedTogether = false

  init(timeout: Duration?, waiting: (@Sendable (Bool) async -> Void)?) {
    self.timeout = timeout
    self.waiting = waiting
  }

  func rejected(_ credential: String) { refused = credential }

  func attemptingNodeAlone() { usedNodeAlone = true }

  var hadCredential: Bool { given != nil || usedNodeAlone }

  func reserveMainAccess() -> Bool {
    guard usedNodeAlone, given == nil, !triedMainAccess else { return false }
    let now = ContinuousClock.now
    if let timeout, waits.deadline(from: start, limit: timeout, at: now) <= now { return false }
    triedMainAccess = true
    return true
  }

  func waitForTimeout(_ limit: Duration) async {
    while true {
      let now = ContinuousClock.now
      let end = waits.deadline(from: start, limit: limit, at: now)
      guard end > now, (try? await Task.sleep(until: end)) != nil else { return }
    }
  }

  func value(_ fetch: @escaping @Sendable () async -> String?, refresh: Bool = false) async -> String? {
    guard !Task.isCancelled else { return nil }
    if refresh {
      pending = nil
      receivedAt = nil
      waitedTogether = false
      waitedForRenewal = false
    } else if pending != nil, receivedAt == nil {
      waitedTogether = true
    }
    let request = pending ?? Task { await wait(for: fetch) }
    pending = request
    return await withTaskCancellationHandler {
      await request.value
    } onCancel: {
      request.cancel()
    }
  }

  /// Even a plan with a node grant may have had to wait for renewal.
  /// Otherwise even an immediate answer arrives after the first attempt was scheduled.
  func sponsorStart(
    for endpoint: RelayEndpoint, scheduled: ContinuousClock.Instant, mixed: Bool, hasRegions: Bool
  ) -> ContinuousClock.Instant? {
    guard endpoint.isSponsor, endpoint.proPool != .premium else { return nil }
    let needsGrant = hasRegions && endpoint.token == nil
    if let receivedAt, receivedAt > scheduled, waitedForRenewal || needsGrant || waitedTogether {
      return receivedAt + Relay.sponsorStartDelay
    }
    return mixed ? scheduled + Relay.sponsorStartDelay : nil
  }

  /// The service may keep working for another dial. Losing this race must not wait for it.
  private func wait(for fetch: @escaping @Sendable () async -> String?) async -> String? {
    guard !Task.isCancelled else { return nil }
    waits.update(true, at: .now)
    await waiting?(true)
    let renewed = Mutex(false)
    let (answers, answer) = AsyncStream<String?>.makeStream()
    Task {
      let token = await Self.$onRenewal.withValue({ renewed.withLock { $0 = true } }) { await fetch() }
      answer.yield(token)
      answer.finish()
    }
    var iterator = answers.makeAsyncIterator()
    let token = await iterator.next() ?? nil
    let now = ContinuousClock.now
    if let token {
      given = token
      receivedAt = now
      waitedForRenewal = renewed.withLock { $0 }
    }
    waits.update(false, at: now)
    await waiting?(false)
    return token
  }
}

extension RemoteChannel.RelayAccess {
  /// Reuse the dial check when a socket is kept through a policy change or a handoff.
  func barsOwnRelay(_ reach: HostReach) -> Bool {
    guard case .relay(let origin, _, _, true) = reach else { return false }
    return barsOwnRelay(at: origin)
  }

  func barsOwnRelay(at origin: String) -> Bool {
    guard let recheckOwnRelay else { return false }
    guard let url = URL(string: origin) else { return true }
    return (try? recheckOwnRelay(url)) == nil
  }

  /// Surface a withdrawn origin separately from a network failure or another policy block.
  func companyBlocks(_ origin: String) -> Bool {
    guard let recheckOwnRelay, let url = URL(string: origin) else { return false }
    return Self.companyBlocks(url, check: recheckOwnRelay)
  }

  static func companyBlocks(_ url: URL, check: (URL) throws -> Void) -> Bool {
    do {
      try check(url)
    } catch let error as InstanceEgressBlockedError {
      if case .relayNotListed = error.reason { return true }
    } catch {}
    return false
  }

  /// Try the same routes again with one fresh credential only on an official auth refusal.
  /// A renewal can also change the permitted regions and their individual node tokens.
  func dial(
    id: String, timeout: Duration?, stagger: Duration,
    roundExpired: @escaping @Sendable () -> Bool = { false },
    plan: @Sendable () async -> (endpoints: [RelayEndpoint], mode: RelayRoutingMode),
    waiting: (@Sendable (Bool) async -> Void)? = nil,
    comparing: Bool = false,
    attempted: @escaping @Sendable (String, RelayAttempt, Bool) -> Void = { _, _, _ in }
  ) async throws -> (result: RelayDialResult, endpoints: [RelayEndpoint], hadToken: Bool) {
    let companyOwner = companySockets == nil ? nil : account?()
    let shared = DialToken(timeout: timeout, waiting: waiting)
    let owner = regions?.relayOwner
    @Sendable func allowedNow() -> Bool { canUseOfficial && owner?.isCurrent != false }
    var retryOrigins: Set<String>?
    while true {
      try Task.checkCancellation()
      let (candidates, mode) = await plan()
      let retryCandidates =
        retryOrigins.map { origins in
          candidates.filter { $0.sendsToken && origins.contains($0.origin) }
        } ?? candidates
      let endpoints = retryCandidates.filter { $0.sendsToken || !barsOwnRelay(at: $0.origin) }
      @Sendable func credential() async -> String? {
        guard allowedNow() else { return nil }
        if let main = await token(nil) { return main }
        return await regions?.mainIfNeeded(for: endpoints)
      }
      let official = Set(endpoints.filter(\.sendsToken).map(\.origin))
      let result = try await Relay.dial(
        relays: endpoints, id: id, token: credential, shared: shared, stagger: stagger, mode: mode,
        allowed: allowedNow, regions: regions, roundExpired: roundExpired, comparing: comparing, open: open,
        trackOwnRelay: { socket, url in
          guard let companySockets, let recheckOwnRelay else { return socket }
          return CompanyRelaySocket(socket, registry: companySockets) { [account] in
            account?() == companyOwner && (try? recheckOwnRelay(url)) != nil
          }
        },
        attempted: { origin, attempt in attempted(origin, attempt, official.contains(origin)) })
      if result.isOfficialAuthRefusal, retryOrigins == nil, allowedNow(), await !shared.triedMainAccess,
        let current = await shared.refused,
        let fresh = await shared.value({ await token(current) }, refresh: true), fresh != current
      {
        // A main grant is only sent to the fixed main relay. The other routes already had a turn.
        retryOrigins =
          regions != nil && current.hasPrefix(Relay.relayTokenPrefix) ? official.intersection([main]) : official
        continue
      }
      // The policy or drain state may have changed while joining.
      if case .joined(let socket, let origin) = result {
        if official.contains(origin), let regions, await regions.excludes(origin, comparing: comparing) {
          socket.close()
          continue
        }
      }
      let hadToken = await shared.hadCredential
      // Finishing the race waits for other attempts. The winner must still be usable now.
      if case .joined(let socket, let origin) = result, !official.contains(origin),
        (socket as? CompanyRelaySocket)?.recheck() == false || barsOwnRelay(at: origin)
      {
        socket.close()
        return (.unreachable, endpoints, hadToken)
      }
      return (result, endpoints, hadToken)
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
  ///   - timeout: time to join excluding token waits, or nil when the caller manages the deadline.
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
    try await dial(
      relays: relays, id: id, token: token, shared: DialToken(timeout: timeout, waiting: waiting),
      stagger: stagger, mode: mode, tierStagger: tierStagger, allowed: allowed, regions: regions,
      open: open, attempted: attempted)
  }

  /// A retry with a fresh token keeps the first try's deadline and its accumulated waits.
  static func dial(
    relays: [RelayEndpoint], id: String, token: @escaping @Sendable () async -> String?,
    shared: DialToken, stagger: Duration, mode: RelayRoutingMode, tierStagger: Duration? = nil,
    allowed: @escaping @Sendable () -> Bool, regions: RelayRegionService?,
    roundExpired: @escaping @Sendable () -> Bool = { false }, comparing: Bool = false,
    waitForTimeout: @escaping @Sendable (DialToken, Duration) async -> Void = { await $0.waitForTimeout($1) },
    open: @escaping @Sendable (URL, _ pin: String?) throws -> any RelaySocket,
    trackOwnRelay: @escaping @Sendable (any RelaySocket, URL) -> any RelaySocket = { socket, _ in socket },
    attempted: @escaping @Sendable (String, RelayAttempt) -> Void
  ) async throws -> RelayDialResult {
    struct SettledRefusal: Sendable {
      let refusal: RelayRefusal
      let sendsToken: Bool
    }

    enum Event: Sendable {
      case joined(any RelaySocket, String, tierIndex: Int, attemptId: Int)
      /// A relay that did not join, with its refusal, attempt outcome, tier index, and attempt id.
      case settled(SettledRefusal?, outcome: RelayAttempt?, tierIndex: Int, attemptId: Int)
      /// The wait after the `started`th relay or tier ran out.
      case stagger(Int)
      case mainDue
      case timeout
      case cancelled
    }

    // Waiting for an account or a node grant does not mean the endpoint failed.
    let owner = regions?.relayOwner
    let startedDials = OSAllocatedUnfairLock(initialState: Set<Int>())
    let (nodeAttempts, nodeStarted) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    @Sendable func attempt(
      _ endpoint: RelayEndpoint, tierIndex: Int, attemptId: Int, mixed: Bool, scheduled: ContinuousClock.Instant,
      fallback: Bool = false
    ) async -> Event {
      let relay = endpoint.origin
      var credential: String?
      let offered: String?
      if endpoint.sendsToken {
        guard allowed() else {
          return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
        }
        if fallback {
          // Other nodes keep using the original lookup while main access is being renewed.
          let access = DialToken(timeout: nil, waiting: nil)
          offered = await access.value { await regions?.mainFallback(owner: owner) }
        } else {
          offered = await shared.value(token)
          if endpoint.origin == regions?.main, await shared.triedMainAccess {
            return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
          }
        }
        if let start = await shared.sponsorStart(
          for: endpoint, scheduled: scheduled, mixed: mixed, hasRegions: regions != nil)
        {
          do {
            try await Task.sleep(until: start)
          } catch {
            return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
          }
        }
        guard !Task.isCancelled, allowed() else {
          return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
        }
        if let regions {
          // A path comparison can probe the main relay before a grant is installed.
          // Check the route now and resolve the live credential just before sending.
          guard owner?.isCurrent != false, let target = await regions.authorizedForDial(endpoint) else {
            return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
          }
          credential = target.token ?? offered
          if offered == nil, target.token != nil {
            await shared.attemptingNodeAlone()
            nodeStarted.yield(())
          }
        } else {
          credential = offered == nil ? nil : endpoint.token ?? offered
        }
        guard credential != nil, allowed() else {
          return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
        }
      } else {
        offered = nil
        credential = nil
      }
      guard !Task.isCancelled else {
        return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
      }
      startedDials.withLock { _ = $0.insert(attemptId) }
      guard let url = socketURL(relay, path: connectPath(id)), let raw = try? open(url, endpoint.pin) else {
        return .settled(nil, outcome: .unreachable, tierIndex: tierIndex, attemptId: attemptId)
      }
      let socket = endpoint.sendsToken ? raw : trackOwnRelay(raw, url)
      let company = socket as? CompanyRelaySocket
      do {
        try await socket.open()
      } catch {
        socket.close()
        return .settled(
          nil, outcome: Task.isCancelled || company?.withdrawn == true ? nil : .unreachable,
          tierIndex: tierIndex, attemptId: attemptId)
      }
      if endpoint.sendsToken, let regions, await regions.excludes(relay, comparing: comparing) {
        socket.close()
        return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
      }
      if endpoint.sendsToken, let regions {
        let refreshed = await regions.credential(for: endpoint, offered: offered, owner: owner)
        if refreshed != credential, let before = credential.flatMap(Relay.nodeOfToken),
          refreshed.flatMap(Relay.nodeOfToken) != before
        {
          socket.close()
          return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
        }
        credential = refreshed
      }
      guard !Task.isCancelled, !endpoint.sendsToken || (allowed() && owner?.isCurrent != false && credential != nil)
      else {
        socket.close()
        return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
      }
      let frame = connectMessage(token: credential)
      if endpoint.sendsToken, regions != nil {
        do {
          try await withTaskCancellationHandler {
            try Task.checkCancellation()
            try await socket.sendConnect(frame)
          } onCancel: {
            socket.close()
          }
        } catch {
          socket.close()
          return .settled(
            nil, outcome: Task.isCancelled ? nil : .unreachable, tierIndex: tierIndex, attemptId: attemptId)
        }
      } else {
        socket.send(.text(frame))
      }
      do {
        while true {
          guard case .text(let text) = try await socket.receive() else { continue }
          if comparing, isDrain(text) {
            socket.close()
            if endpoint.sendsToken { await regions?.drained(relay) }
            return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
          }
          if isJoined(text) {
            if company?.recheck() == false {
              socket.close()
              return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
            }
            return .joined(socket, relay, tierIndex: tierIndex, attemptId: attemptId)
          }
        }
      } catch let closed as RelaySocketClosed {
        if company?.withdrawn == true {
          return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
        }
        // A relay that closed without a reason answered, but said nothing of the host.
        var refusal = closed.code.flatMap(RelayRefusal.init(closeCode:)) ?? .offline
        // What a node says of its own token says nothing of the account or the host.
        let rejected = refusal == .unauthorized || refusal == .forbidden
        let nodeRefused = rejected && (endpoint.token != nil || credential?.hasPrefix("kr2.") == true)
        if rejected, endpoint.sendsToken, let credential, owner?.isCurrent != false {
          if !nodeRefused { await shared.rejected(credential) }
          await regions?.refuse(credential, owner: owner)
        }
        if nodeRefused { refusal = .offline }
        return .settled(
          SettledRefusal(refusal: refusal, sendsToken: endpoint.sendsToken),
          outcome: nodeRefused ? .refusedNodeToken : .answered, tierIndex: tierIndex, attemptId: attemptId)
      } catch {
        socket.close()
        return .settled(nil, outcome: nil, tierIndex: tierIndex, attemptId: attemptId)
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
      var nextAttemptId = 0
      var inFlight: [Int: String] = [:]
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
        let scheduled = ContinuousClock.now
        for endpoint in batch {
          let attemptId = nextAttemptId
          nextAttemptId += 1
          inFlight[attemptId] = endpoint.origin
          group.addTask {
            await attempt(endpoint, tierIndex: batchIndex, attemptId: attemptId, mixed: mixed, scheduled: scheduled)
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
      // Do not add a new destination. Only retry a fixed main relay from the caller's plan.
      let fallback = relays.first {
        $0.sendsToken && $0.origin == regions?.main && $0.pin == nil && $0.token == nil
      }
      func startMain(_ target: RelayEndpoint) {
        let attemptId = nextAttemptId
        let batch = remainingPerBatch.count
        remainingPerBatch.append(1)
        nextAttemptId += 1
        unsettled += 1
        inFlight[attemptId] = target.origin
        group.addTask {
          await attempt(target, tierIndex: batch, attemptId: attemptId, mixed: false, scheduled: .now, fallback: true)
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
          if case .joined(let socket, _, _, _) = late { socket.close() }
        }
        return result
      }

      if let timeout = shared.timeout {
        group.addTask {
          await waitForTimeout(shared, timeout)
          return Task.isCancelled ? .cancelled : .timeout
        }
      }
      if fallback != nil, relays.contains(where: { $0.sendsToken && $0.origin != regions?.main }) {
        // Leave room for main access when a node stays silent. Keep the node in the race.
        group.addTask {
          var iterator = nodeAttempts.makeAsyncIterator()
          guard await iterator.next() != nil else { return .cancelled }
          await shared.waitForTimeout(min(Relay.stagger, shared.timeout.map { $0 / 2 } ?? Relay.stagger))
          return .mainDue
        }
      }
      startNextBatch()
      while var event = await group.next() {
        if Task.isCancelled {
          if case .joined(let socket, _, _, _) = event { socket.close() }
          if roundExpired() {
            let started = startedDials.withLock { $0 }
            for id in inFlight.keys.sorted() where started.contains(id) {
              if let origin = inFlight[id] { attempted(origin, .unreachable) }
            }
          }
          return await finish(verdict())
        }
        // Leave the other candidates running when this address lost permission in the event queue.
        if case .joined(let socket, _, let tier, let id) = event,
          (socket as? CompanyRelaySocket)?.recheck() == false
        {
          event = .settled(nil, outcome: nil, tierIndex: tier, attemptId: id)
        }
        switch event {
        case .joined(let socket, let relay, _, let attemptId):
          if inFlight.removeValue(forKey: attemptId) != nil {
            attempted(relay, .joined)
          }
          return await finish(.joined(socket, relay: relay))
        case .settled(let refusal, let outcome, let tierIndex, let attemptId):
          if let origin = inFlight.removeValue(forKey: attemptId), let outcome {
            attempted(origin, outcome)
          }
          unsettled -= 1
          remainingPerBatch[tierIndex] -= 1
          if let refusal { refusals.append(refusal) }
          if unsettled == 0 {
            guard let fallback, allowed(), !roundExpired(), await shared.reserveMainAccess() else {
              return await finish(verdict())
            }
            startMain(fallback)
            continue
          }
          // In `.auto` mode every batch has size 1; in `.priority` mode advance immediately (0 ms)
          // as soon as every endpoint in the current frontier tier has settled with a failure/refusal.
          if tierIndex == nextBatch - 1, remainingPerBatch[tierIndex] == 0 {
            startNextBatch()
          }
        case .mainDue:
          if let fallback, allowed(), !roundExpired(), await shared.reserveMainAccess() { startMain(fallback) }
        case .stagger(let started):
          // Only the wait after the latest batch start counts.
          if started == nextBatch { startNextBatch() }
        case .timeout:
          // Report started endpoints that never answered so the next round cools them down and
          // advances to relays later in the list instead of repeating the same timed-out prefix.
          if !Task.isCancelled {
            let started = startedDials.withLock { $0 }
            for attemptId in inFlight.keys.sorted() where started.contains(attemptId) {
              if let origin = inFlight.removeValue(forKey: attemptId) {
                attempted(origin, .unreachable)
              }
            }
          }
          return await finish(verdict())
        case .cancelled:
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
  var withdrawn: Bool { (socket as? CompanyRelaySocket)?.withdrawn == true }
  var bufferedBytes: Int {
    let socket = (self.socket as? CompanyRelaySocket)?.socket ?? self.socket
    if let socket = socket as? URLSessionRelaySocket { return socket.bufferedBytes }
    return (socket as? NWRelaySocket)?.bufferedBytes ?? 0
  }
  private let drained: @Sendable (RelayTransport) -> Void
  private let draining = Mutex(false)
  var isDraining: Bool { draining.withLock { $0 } }

  public init(_ socket: any RelaySocket, drained: @escaping @Sendable () -> Void = {}) {
    self.socket = socket
    self.drained = { _ in drained() }
  }

  init(_ socket: any RelaySocket, reportingDrain: @escaping @Sendable (RelayTransport) -> Void) {
    self.socket = socket
    self.drained = reportingDrain
  }

  public func send(_ message: Data) throws {
    guard message.count <= maxNoiseMessage else { throw TransportError.tooLong }
    guard !withdrawn else { throw TransportError.closed }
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
        if case .text(let text) = message, Relay.isDrain(text) {
          // Publish synchronously, before the channel actor gets the notification.
          draining.withLock { $0 = true }
          drained(self)
        }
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
