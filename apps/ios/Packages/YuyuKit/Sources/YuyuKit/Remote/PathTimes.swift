import Foundation

/// A path to a host as ranking knows it: a key that names it, whether it goes through a relay,
/// and an optional server-reported load penalty in milliseconds for relay paths.
struct PathRef: Hashable, Sendable {
  let key: String
  let relay: Bool
  let penaltyMs: Int

  init(key: String, relay: Bool, penaltyMs: Int = 0) {
    self.key = key
    self.relay = relay
    self.penaltyMs = penaltyMs
  }

  init(_ reach: HostReach, penaltyMs: Int = 0) {
    self.init(key: reach.pathKey, relay: reach.isRelay, penaltyMs: reach.isRelay ? penaltyMs : 0)
  }
}

/// The round trips and failures of each path to a host, ranked as the hosts' `paths.ts` ranks
/// them: a path's round trip is the median of its last samples, pings on open connections and
/// handshakes on candidates; composite scoring compresses latency inside a sweet spot, adds
/// jitter, server load penalty, and fixed-step failure penalties, prefers direct paths when close,
/// and moves only to a clearly better path or off a failing one.
struct PathTimes: Sendable {
  /// Samples a path's round trip is the median of.
  static let samples = 5
  /// Latency threshold (ms) below which raw RTT differences are compressed by `sweetSpotSlope`.
  static let sweetSpotRttMs: Double = 150
  /// Slope applied to RTT values within `sweetSpotRttMs`.
  static let sweetSpotSlope: Double = 0.35
  /// Jitter (`maxSample - median`) threshold in ms above which jitter penalty starts.
  static let jitterThresholdMs: Double = 80
  /// Multiplier applied to jitter above `jitterThresholdMs`.
  static let jitterWeight: Double = 0.5
  /// Maximum jitter penalty in ms added to a path's score.
  static let maxJitterPenaltyMs: Double = 300
  /// How long a failure counts toward recent failure penalty and repeated-failure detection.
  static let failureWindow: Duration = .seconds(600)
  /// Maximum failure escalation steps (1 -> 120, 2 -> 240, 3+ -> 480).
  static let maxDoublings = 3
  /// Base additive penalty in ms for the first recent failure.
  static let failureBasePenaltyMs: Double = 120
  /// Immediate cooldown after a single failure so reconnects avoid the path that just dropped.
  static let recentDropCooldown: Duration = .seconds(90)
  /// Extended cooldown after >= 2 failures within `failureWindow`.
  static let repeatedFailureCooldown: Duration = .seconds(900)
  /// A path without a relay ranks first while its score is within this factor of a relay's.
  static let noRelayMargin = 1.2
  /// A device moves when the best path's score is at most this share of the current one's.
  static let moveRatio = 0.7
  /// Minimum composite score improvement required before moving between healthy paths.
  static let minMoveGain: Double = 25
  /// Two pings in a row on the current path over this many times its median make the device compare
  /// again.
  static let slowRatio = 2.0

  /// Compresses latency differences inside the 150 ms sweet spot, leaving higher RTT linear.
  static func effectiveRtt(_ ms: Double) -> Double {
    let clamped = max(0, ms)
    if clamped <= sweetSpotRttMs { return clamped * sweetSpotSlope }
    return sweetSpotRttMs * sweetSpotSlope + (clamped - sweetSpotRttMs)
  }

  /// Fixed-step failure penalty: 0 -> 0, 1 -> 120, 2 -> 240, 3+ -> 480.
  static func failurePenalty(for count: Int) -> Double {
    guard count > 0 else { return 0 }
    return failureBasePenaltyMs * Double(1 << (min(maxDoublings, count) - 1))
  }

  /// Jitter penalty from recent RTT samples: half of `(max - median - 80)`, capped at 300.
  static func jitterPenalty(for samples: [Double]) -> Double {
    guard !samples.isEmpty else { return 0 }
    let sorted = samples.sorted()
    let mid = sorted.count / 2
    let median = sorted.count % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    let maxSample = sorted[sorted.count - 1]
    let jitter = max(0, maxSample - median)
    return jitter > jitterThresholdMs
      ? min(maxJitterPenaltyMs, (jitter - jitterThresholdMs) * jitterWeight)
      : 0
  }

  /// Milliseconds, oldest first.
  private var times: [String: [Double]] = [:]
  /// Samples set aside until the path's next one, as they may have been held up.
  private var doubted: [String: Double] = [:]
  private var failures: [String: [ContinuousClock.Instant]] = [:]
  private var repeatedCooldownUntil: [String: ContinuousClock.Instant] = [:]

  /// A round trip measured on `key`.
  mutating func sample(_ key: String, _ rtt: Duration) {
    let ms = Self.milliseconds(rtt)
    guard ms.isFinite, ms >= 0 else { return }
    var kept = times[key] ?? []
    // The faster counts of one set aside and the one after it.
    kept.append(min(ms, doubted.removeValue(forKey: key) ?? ms))
    if kept.count > Self.samples { kept.removeFirst() }
    times[key] = kept
  }

  /// Takes back the path's last sample, which is to be checked; nil when it has none.
  mutating func takeLast(_ key: String) -> Duration? {
    times[key]?.popLast().map { .milliseconds($0) }
  }

  /// Whether a round trip of `rtt` is far slower than the path has been.
  func isSlow(_ key: String, _ rtt: Duration) -> Bool {
    self.rtt(key).map { Self.milliseconds(rtt) > $0 * Self.slowRatio } ?? false
  }

  /// After a comparison that did not move to `path`: true, setting its last sample aside, when that
  /// alone kept the session from moving there from `current`. The path did well enough before it, or
  /// was never timed and may yet, so the handshake may only have been held up.
  mutating func doubt(_ path: PathRef, from current: PathRef, at now: ContinuousClock.Instant = .now) -> Bool {
    guard let from = score(current, at: now), let last = times[path.key]?.popLast() else { return false }
    let hoped = score(path, at: now) ?? score(path, rtt: 0, at: now)
    guard Self.isClearlyBetter(hoped, than: from) else {
      times[path.key]?.append(last)
      return false
    }
    doubted[path.key] = last
    return true
  }

  /// Whether the path's last sample is set aside, so the next one settles how fast it is.
  func inDoubt(_ key: String) -> Bool { doubted[key] != nil }

  /// Whether that is so for any relay.
  var doubtsRelay: Bool { doubted.keys.contains { $0.hasPrefix("relay ") } }

  private static func milliseconds(_ duration: Duration) -> Double { duration / .milliseconds(1) }

  /// The path failed or timed out.
  mutating func failed(_ key: String, at now: ContinuousClock.Instant = .now) {
    if let until = repeatedCooldownUntil[key], now >= until {
      repeatedCooldownUntil[key] = nil
    }
    var kept = retainedFailures(key, at: now)
    kept.append(now)
    failures[key] = kept
    let inWindow = kept.reduce(0) { count, recorded in
      let age = now - recorded
      return count + (age >= .zero && age <= Self.failureWindow ? 1 : 0)
    }
    if inWindow >= 2 {
      let until = now + Self.repeatedFailureCooldown
      if let existing = repeatedCooldownUntil[key] {
        repeatedCooldownUntil[key] = max(existing, until)
      } else {
        repeatedCooldownUntil[key] = until
      }
    }
  }

  /// Forgets every failure, as once this device is on another network, where a path may do better.
  mutating func clearFailures() {
    failures = [:]
    repeatedCooldownUntil = [:]
  }

  /// The median of the path's samples in milliseconds, or nil before the first.
  func rtt(_ key: String) -> Double? {
    guard let kept = times[key], !kept.isEmpty else { return nil }
    let sorted = kept.sorted()
    let mid = sorted.count / 2
    return sorted.count % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  }

  /// Jitter penalty derived from recent RTT samples on `key`.
  func jitterPenalty(_ key: String) -> Double {
    guard let kept = times[key], !kept.isEmpty else { return 0 }
    return Self.jitterPenalty(for: kept)
  }

  /// Number of failures on `key` within `failureWindow` (10 min).
  func recentFailureCount(_ key: String, at now: ContinuousClock.Instant = .now) -> Int {
    retainedFailures(key, at: now).reduce(0) { count, recorded in
      let age = now - recorded
      return count + (age >= .zero && age <= Self.failureWindow ? 1 : 0)
    }
  }

  /// True when >= 2 failures within `failureWindow` triggered an active 15-minute cooldown.
  func isRepeatedFailureCoolingDown(_ key: String, at now: ContinuousClock.Instant = .now) -> Bool {
    guard let until = repeatedCooldownUntil[key] else { return false }
    return now < until
  }

  /// True when `key` should be deprioritized on reconnect: within 90s of its last failure, or
  /// within 15m of a repeated failure (>= 2 failures within 10m).
  func isCoolingDown(_ key: String, at now: ContinuousClock.Instant = .now) -> Bool {
    if isRepeatedFailureCoolingDown(key, at: now) { return true }
    guard let last = retainedFailures(key, at: now).last else { return false }
    let age = now - last
    return age >= .zero && age < Self.recentDropCooldown
  }

  /// Composite stability score of `path`, or nil when unknown. Lower is better.
  func score(_ path: PathRef, at now: ContinuousClock.Instant = .now) -> Double? {
    rtt(path.key).map { score(path, rtt: $0, at: now) }
  }

  private func score(_ path: PathRef, rtt: Double, at now: ContinuousClock.Instant) -> Double {
    let base =
      Self.effectiveRtt(rtt)
      + jitterPenalty(path.key)
      + Self.failurePenalty(for: recentFailureCount(path.key, at: now))
    if path.relay {
      let loadPenalty = path.penaltyMs > 0 ? Double(path.penaltyMs) : 0
      return base + loadPenalty
    }
    return base / Self.noRelayMargin
  }

  /// The paths best first; those whose score is unknown last, in the order given.
  func rank(_ paths: [PathRef], at now: ContinuousClock.Instant = .now) -> [PathRef] {
    paths.enumerated()
      .map { (path: $0.element, order: $0.offset, score: score($0.element, at: now)) }
      .sorted { a, b in
        switch (a.score, b.score) {
        case (let x?, let y?) where x != y: x < y
        case (nil, _?): false
        case (_?, nil): true
        default: a.order < b.order
        }
      }
      .map(\.path)
  }

  /// Whether to move from `current` to `best`: off a failing path, or to one clearly better by score.
  func shouldMove(
    from current: PathRef, to best: PathRef, failing: Bool, at now: ContinuousClock.Instant = .now
  ) -> Bool {
    guard best.key != current.key else { return false }
    if failing { return true }
    guard let to = score(best, at: now) else { return false }
    guard let from = score(current, at: now) else { return true }
    return Self.isClearlyBetter(to, than: from)
  }

  /// Whether a path's score beats the current one's by enough to move there.
  private static func isClearlyBetter(_ score: Double, than current: Double) -> Bool {
    score <= current * moveRatio && current - score >= minMoveGain
  }

  private func retainedFailures(_ key: String, at now: ContinuousClock.Instant) -> [ContinuousClock.Instant] {
    (failures[key] ?? []).filter { recorded in
      let age = now - recorded
      return age >= .zero && age <= Self.repeatedFailureCooldown
    }
  }
}

/// The pings that time the path a session is on. A slow one may only have been held up, so another
/// goes at once and the faster of the two counts, which is the first once the second has taken as
/// long. The handshake a session begins with is checked so as well, slow or not: of a new path there
/// is nothing else to go by. The channel sends the pings and keeps the time.
struct PathPings: Sendable {
  /// What the channel does next.
  enum Step: Equatable, Sendable {
    case nothing
    /// Send a ping now, and call `unanswered(_:_:)` with this check once `limit` has passed.
    case check(Check, limit: Duration)
    /// Two in a row were slow, the first of which went at `since`.
    case slow(since: ContinuousClock.Instant)
  }

  /// The slow ping, or the handshake, that another ping checks.
  struct Check: Equatable, Sendable {
    let sentAt: ContinuousClock.Instant
    let rtt: Duration
  }

  let key: String
  /// When the ping went whose answer is awaited.
  private var sentAt: ContinuousClock.Instant?
  private(set) var checking: Check?

  init(key: String) { self.key = key }

  /// The session begins, its handshake being the path's last sample.
  mutating func begin(_ times: inout PathTimes, at now: ContinuousClock.Instant = .now) -> Step {
    guard let rtt = times.takeLast(key) else { return .nothing }
    return check(Check(sentAt: now, rtt: rtt), at: now)
  }

  /// A ping went, whose answer comes after that to any still awaited.
  mutating func pinged(at now: ContinuousClock.Instant = .now) {
    if sentAt == nil { sentAt = now }
  }

  /// An answer came.
  mutating func answered(_ times: inout PathTimes, at now: ContinuousClock.Instant = .now) -> Step {
    guard let sentAt else { return .nothing }
    let rtt = now - sentAt
    if let checking { return settle(checking, rtt, &times) }
    stop()
    if times.isSlow(key, rtt) { return check(Check(sentAt: sentAt, rtt: rtt), at: now) }
    times.sample(key, rtt)
    return .nothing
  }

  /// The ping that makes `check` has gone without an answer for as long as the first took.
  mutating func unanswered(_ check: Check, _ times: inout PathTimes) -> Step {
    guard checking == check else { return .nothing }
    return settle(check, check.rtt, &times)
  }

  /// Times nothing more until the next ping.
  mutating func stop() {
    sentAt = nil
    checking = nil
  }

  private mutating func check(_ first: Check, at now: ContinuousClock.Instant) -> Step {
    checking = first
    pinged(at: now)
    return .check(first, limit: first.rtt)
  }

  private mutating func settle(_ first: Check, _ rtt: Duration, _ times: inout PathTimes) -> Step {
    let slow = times.isSlow(key, rtt)
    times.sample(key, min(rtt, first.rtt))
    stop()
    return slow ? .slow(since: first.sentAt) : .nothing
  }
}

/// When slow pings may have the paths compared, as the hosts' `CompareTimer`: each comparison opens a
/// handshake on every other path, so where round trips jitter they wait until `slowGap` after the
/// last one. Nothing else is held back.
struct CompareSchedule: Sendable {
  /// The least time from one comparison to the next that slow pings ask for.
  static let slowCompareGap: Duration = .seconds(120)

  let slowGap: Duration
  private(set) var lastStartedAt: ContinuousClock.Instant?

  init(slowGap: Duration = Self.slowCompareGap) {
    self.slowGap = slowGap
  }

  /// A comparison opens its handshakes now, whatever asked for it.
  mutating func started(at now: ContinuousClock.Instant = .now) {
    lastStartedAt = now
  }

  /// How long to wait after pings from `since` on were slow, which a comparison begun meanwhile may
  /// not have known.
  func slowPingDelay(since: ContinuousClock.Instant, at now: ContinuousClock.Instant = .now) -> Duration {
    guard let lastStartedAt, lastStartedAt < since else { return .zero }
    return max(.zero, lastStartedAt + slowGap - now)
  }

  /// How long anything else waits, as a network change, coming back or a failing path.
  func immediateDelay() -> Duration { .zero }
}

extension HostReach {
  /// The key that names the path when ranking.
  var pathKey: String {
    switch self {
    case .direct(let address): "direct \(address.key)"
    case .relay(let origin, _, _, _): "relay \(origin)"
    case .missed: "missed"
    }
  }

  var isRelay: Bool {
    if case .relay = self { true } else { false }
  }
}
