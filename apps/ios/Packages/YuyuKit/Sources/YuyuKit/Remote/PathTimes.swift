import Foundation

/// Device-local history across hosts and launches. Unlike short path cooldowns, deadlines
/// must survive a restart, so all times here are Unix milliseconds.
struct RelayHistory: Codable, Sendable {
  static let stableAfter: Duration = .seconds(600)
  private static let day: Int64 = 86_400_000
  private static let outage: Int64 = 30_000

  struct Node: Codable, Sendable {
    var failures: [Int64] = []
    var joins: [Int64] = []
    var rests = 0
    var until: Int64 = 0
    var lastFailure: Int64?

    var duration: Int64 {
      switch rests {
      case 1: 3_600_000
      case 2: 14_400_000
      default: RelayHistory.day
      }
    }
  }

  private var version = 1
  private(set) var nodes: [String: Node] = [:]

  static func milliseconds(_ date: Date) -> Int64 {
    Int64((date.timeIntervalSince1970 * 1000).rounded())
  }

  static func restored(_ data: Data?, at now: Int64) -> Self {
    guard let data, var history = try? JSONDecoder().decode(Self.self, from: data), history.version == 1,
      history.nodes.allSatisfy({ origin, node in
        Relay.origin(of: origin) == origin && (0...Int(Int32.max)).contains(node.rests)
          && (0...(now + node.duration)).contains(node.until)
          && (node.until == 0 || node.rests > 0)
          && node.joins.allSatisfy { (0...now).contains($0) }
          && node.failures.allSatisfy { (0...now).contains($0) }
          && (0...now).contains(node.lastFailure ?? 0)
      })
    else { return Self() }
    history.trim(at: now)
    return history
  }

  private mutating func trim(at now: Int64) {
    nodes = nodes.compactMapValues { node in
      var kept = node
      kept.failures.removeAll { $0 <= now - Self.day }
      kept.joins.removeAll { $0 <= now - Self.day }
      if let last = kept.lastFailure, last < now - Self.outage { kept.lastFailure = nil }
      return kept.failures.isEmpty && kept.joins.isEmpty && kept.rests == 0 && kept.lastFailure == nil ? nil : kept
    }
  }

  mutating func joined(_ origin: String, at now: Int64) {
    trim(at: now)
    nodes[origin, default: Node()].joins.append(now)
    if let until = nodes[origin]?.until, until <= now { nodes[origin]?.until = 0 }
  }

  mutating func failed(_ origin: String, main: String, at now: Int64) {
    trim(at: now)
    nodes[origin, default: Node()].lastFailure = now
    // A second origin implicates the network. Undo even a rest just started, but keep
    // the last observations so more nodes in the same outage are discounted too.
    let cutoff = now - Self.outage
    if nodes.contains(where: { $0.key != origin && $0.value.lastFailure != nil }) {
      for key in nodes.keys {
        guard var node = nodes[key] else { continue }
        node.failures.removeAll { $0 >= cutoff }
        if node.until > now && node.until - node.duration >= cutoff {
          node.until = 0
          node.rests -= 1
        }
        nodes[key] = node
      }
      return
    }
    guard origin != main, var node = nodes[origin] else { return }
    node.failures.append(now)
    let count = node.failures.count
    let frequent = count >= 3 && count * 10 >= (count + node.joins.count) * 3
    if node.until <= now && (node.rests > 0 || frequent) {
      node.rests += 1
      node.until = now + node.duration
    }
    nodes[origin] = node
  }

  mutating func stable(_ origin: String, after elapsed: Duration) {
    if elapsed >= Self.stableAfter { nodes[origin] = nil }
  }

  mutating func networkChanged(at now: Int64) {
    trim(at: now)
    for origin in nodes.keys {
      nodes[origin]?.lastFailure = nil
      if let until = nodes[origin]?.until, until > now { nodes[origin]?.until = now }
    }
  }

  /// Claim a due retry once. Keep its escalation level until a real session is stable.
  mutating func retried(_ origin: String) {
    nodes[origin]?.until = 0
  }
}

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

/// The round trips, delays, capacity and failures of each path to a host, ranked as the hosts' `paths.ts` ranks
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
  /// So does a median over this many times what it was when the session settled on the path. No single
  /// ping shows a path that slows bit by bit, or to less than twice as long.
  static let riseRatio = 1.5
  /// How much more than it was that median has to be as well, or the jitter of a near path would do.
  static let riseMs: Double = 40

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

  static let waitsKept = 60
  static let waitsLeast = 20
  static let heldUpLeast = 3
  static let waitsMs: Duration = .seconds(60 * 60)
  static let heldUpSure = 5
  static let heldUpMs = 100.0
  static let waitWeight = 3.0
  static let loadBytes = 4 * 1024
  static let burstBytes = 64 * 1024
  static let backlogMs = 20_000.0
  static let behindMs = 300.0
  static let nearMs = 30.0
  static let lateMs = 3_000.0
  static let carryRatio = 1.5
  static let carriesEnough = 512.0 * 1024
  static let carriedMs: Duration = .seconds(60 * 60)
  static let tryAgainMs: Duration = .seconds(10 * 60)
  static let untriedMs = 60_000.0
  static let returnMs: Duration = .seconds(30 * 60)
  static let awayCompareMs: Duration = .seconds(10 * 60)
  static let returnRatio = 0.4
  static let askedMs = returnMs
  static let askAgainMs: Duration = .seconds(5 * 60)
  static let rateMs: Duration = .seconds(8)

  typealias Instant = ContinuousClock.Instant
  private var waits: [String: [(ms: Double, usual: Double, at: Instant)]] = [:]
  private var asked: [String: (extra: Double, at: Instant, until: Instant)] = [:]
  private var questioned: Set<String> = []
  private var carried: [String: (rate: Double, seen: Double?, at: Instant)] = [:]
  private var demand: [(rate: Double, at: Instant)] = []
  private var leftAt: [String: Instant] = [:]
  private var guessed: Set<String> = []

  /// Milliseconds, oldest first.
  private var times: [String: [Double]] = [:]
  /// Samples set aside until the path's next one, as they may have been held up.
  private var doubted: [String: Double] = [:]
  /// What each path's median was when the session settled on it, from which it may rise.
  private var levels: [String: (usual: Double, own: Double, known: Double)] = [:]
  private var failures: [String: [ContinuousClock.Instant]] = [:]
  private var repeatedCooldownUntil: [String: ContinuousClock.Instant] = [:]

  /// A round trip measured on `key`.
  @discardableResult mutating func sample(
    _ key: String, _ rtt: Duration, first: Duration? = nil, at now: Instant = .now
  ) -> Bool {
    let ms = Self.milliseconds(rtt)
    guard ms.isFinite, ms >= 0 else { return false }
    if guessed.remove(key) != nil { times[key] = nil }
    let usual = self.rtt(key) ?? ms
    var kept = times[key] ?? []
    kept.append(min(ms, doubted.removeValue(forKey: key) ?? ms))
    if kept.count > Self.samples { kept.removeFirst() }
    times[key] = kept
    let original = Self.milliseconds(first ?? rtt)
    waits[key, default: []].append((original, usual, now))
    if waits[key, default: []].count > Self.waitsKept { waits[key]?.removeFirst() }
    return original - usual > Self.heldUpMs
  }

  /// Take back both entries when checking the handshake.
  mutating func takeLast(_ key: String) -> Duration? {
    _ = waits[key]?.popLast()
    return times[key]?.popLast().map { .milliseconds($0) }
  }

  func extraWait(_ key: String, at now: Instant = .now) -> Double? {
    answered(key, at: now) ?? ownWait(key, at: now)
  }

  private func answered(_ key: String, at now: Instant) -> Double? {
    guard let answer = asked[key], now < answer.until else { return nil }
    return answer.extra
  }

  private func ownWait(_ key: String, at now: Instant) -> Double? {
    let usual = rtt(key) ?? 0
    let recent = (waits[key] ?? []).filter { now - $0.at <= Self.waitsMs }
    let held = recent.map { $0.ms - max($0.usual, usual) }.filter { $0 > Self.heldUpMs }
    if held.count < Self.heldUpLeast { return recent.count < Self.waitsLeast ? nil : 0 }
    return held.reduce(0, +) / Double(max(recent.count, Self.waitsLeast))
  }

  static func roundTrips(_ took: [Double]) -> (usual: Double, extra: Double, sure: Bool) {
    let usual = took.sorted()[took.count >> 2]
    let held = took.map { $0 - usual }.filter { $0 > heldUpMs }
    let many = took.count >= waitsLeast
    let often = held.count >= heldUpLeast
    let extra = many && !often ? 0 : held.reduce(0, +) / Double(took.count)
    return (usual, extra, many || often)
  }

  mutating func answers(_ key: String, _ took: [Double], at now: Instant = .now) {
    guard !took.isEmpty else { return }
    let (usual, extra, sure) = Self.roundTrips(took)
    times[key] = [usual, usual, usual]
    waits[key] = nil
    guessed.remove(key)
    doubted[key] = nil
    questioned.remove(key)
    asked[key] = (extra, now, now + (sure ? Self.askedMs : Self.askAgainMs))
  }

  mutating func disturbed(_ key: String, at now: Instant = .now) {
    questioned.remove(key)
    if unsure(key, at: now) { asked[key] = (0, now, now + Self.askAgainMs) }
    else { asked[key]?.at = now }
  }

  func unsure(_ key: String, at now: Instant = .now) -> Bool { answered(key, at: now) == nil }

  mutating func question(_ key: String, at now: Instant = .now) -> Bool {
    if let last = asked[key], now - last.at < Self.askAgainMs { return false }
    guard (rtt(key) ?? 0) >= Self.nearMs, (answered(key, at: now) ?? 0) <= 0 else { return false }
    questioned.insert(key)
    return true
  }

  func inQuestion(_ key: String, at now: Instant = .now) -> Bool {
    if questioned.contains(key) || hasRisen(key, at: now) { return true }
    let own = ownWait(key, at: now) ?? 0
    guard own > 0, let known = answered(key, at: now), let last = asked[key] else { return own > 0 }
    let usual = rtt(key) ?? 0
    return now - last.at >= Self.askAgainMs && Self.isRise(
      from: usual + waitCost(key, known), to: usual + waitCost(key, own))
  }

  mutating func carries(_ key: String, _ rate: Double, seen: Double? = nil, at now: Instant = .now) {
    carried[key] = (rate, seen, now)
  }

  func pace(_ key: String, at now: Instant = .now) -> Double? {
    guard let known = carried[key], now - known.at < Self.carriedMs else { return nil }
    return known.rate
  }

  func mayTry(_ key: String, at now: Instant = .now) -> Bool {
    guard let known = carried[key], pace(key, at: now) != nil else { return true }
    return known.seen != nil && now - known.at >= Self.tryAgainMs
  }

  /// Keep only peaks that can still become the largest in the return window.
  mutating func needs(_ rate: Double, at now: Instant = .now) {
    demand.removeAll { $0.rate <= rate || now - $0.at >= Self.returnMs }
    demand.append((rate, now))
  }

  private func overrun(_ key: String, from current: String, at now: Instant) -> Bool {
    guard let pace = pace(key, at: now) else { return false }
    let enough = min(self.pace(current, at: now) ?? .infinity, Self.carriesEnough)
    let peak = demand.first { now - $0.at < Self.returnMs }?.rate ?? 0
    return (carried[key]?.seen ?? pace) < min(enough, peak * Self.carryRatio)
  }

  mutating func moved(from: String, to: String, backlog: Bool, at now: Instant = .now) {
    leftAt[from] = now
    leftAt[to] = nil
    if backlog { needs((pace(to, at: now) ?? 0) / Self.carryRatio, at: now) }
  }

  func awayFrom(_ current: String, at now: Instant = .now) -> Bool {
    let usual = rtt(current) ?? 0
    return leftAt.contains { key, at in
      now - at < Self.returnMs + Self.awayCompareMs || (least(key) ?? .infinity) < usual
    }
  }

  mutating func networkChanged(at now: Instant = .now) {
    for key in times.keys {
      if let usual = rtt(key) {
        times[key] = [usual]
        guessed.insert(key)
      }
    }
    for key in leftAt.keys { leftAt[key] = now - Self.returnMs - Self.awayCompareMs }
    doubted.removeAll()
    waits.removeAll()
    asked.removeAll()
    questioned.removeAll()
    carried.removeAll()
    demand.removeAll()
  }

  /// Whether a round trip of `rtt` is far slower than the path has been.
  func isSlow(_ key: String, _ rtt: Duration) -> Bool {
    self.rtt(key).map { Self.milliseconds(rtt) > $0 * Self.slowRatio } ?? false
  }

  /// A session begins on the path, whose median may rise from what it is now.
  mutating func began(_ key: String, at now: Instant = .now) {
    leftAt[key] = nil
    levels[key] = nil
    settled(key, at: now)
  }

  /// Lower a baseline only once every sample is well below it.
  mutating func settled(_ key: String, at now: Instant = .now) {
    guard let most = times[key]?.max(), let usual = rtt(key) else { return }
    let known = waitCost(key, extraWait(key, at: now))
    let own = max(known, waitCost(key, ownWait(key, at: now)))
    let was = levels[key]
    func level(_ from: Double?, _ held: Double) -> Double {
      if let from, usual + held < from, !Self.isRise(from: most + held, to: from) { return from }
      return usual + held
    }
    levels[key] = (level(was?.usual, 0), level(was?.own, own), level(was?.known, known))
  }

  func hasRisen(_ key: String, known: Bool = false, at now: Instant = .now) -> Bool {
    guard let level = levels[key], let usual = rtt(key) else { return false }
    if Self.isRise(from: level.usual, to: usual) { return true }
    let extra = known ? extraWait(key, at: now) : ownWait(key, at: now)
    return Self.isRise(from: known ? level.known : level.own, to: usual + waitCost(key, extra))
  }

  /// Whether a round trip that went from `from` to `to` got far slower.
  private static func isRise(from: Double, to: Double) -> Bool {
    to > from * riseRatio && to - from > riseMs
  }

  /// After a comparison that did not move to `path`: true, setting its last sample aside, when that
  /// alone kept the session from moving there from `current`. The path did well enough before it, or
  /// was never timed and may yet, so the handshake may only have been held up.
  mutating func doubt(_ path: PathRef, from current: PathRef, at now: ContinuousClock.Instant = .now) -> Bool {
    guard let from = score(current, at: now), let to = score(path, at: now),
      !Self.isClearlyBetter(to, than: from), let last = times[path.key]?.popLast()
    else { return false }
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
  func least(_ key: String) -> Double? { times[key]?.min() }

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

  private func waitCost(_ key: String, _ extra: Double?) -> Double {
    (extra ?? 0) * ((rtt(key) ?? 0) < Self.nearMs ? 1 : Self.waitWeight)
  }

  func heldUp(_ path: PathRef, at now: Instant = .now) -> Double {
    let jitter = jitterPenalty(path.key)
    if let extra = extraWait(path.key, at: now) {
      return max(waitCost(path.key, extra), jitter - 2 * extra)
    }
    let least = path.relay ? times.keys.compactMap { extraWait($0, at: now) }.min() ?? 0 : 0
    return max(least * Self.waitWeight, jitter)
  }

  private func score(_ path: PathRef, rtt: Double, steady: Bool = false, at now: Instant) -> Double {
    let base =
      Self.effectiveRtt(rtt)
      + (steady ? 0 : heldUp(path, at: now))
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
    return failing || beats(best, from: current, at: now)
  }

  func beats(_ path: PathRef, from current: PathRef, steady: PathRef? = nil, at now: Instant = .now) -> Bool {
    func cost(_ path: PathRef) -> Double? {
      rtt(path.key).map { score(path, rtt: $0, steady: path == steady, at: now) }
    }
    guard let to = cost(path) else { return false }
    guard let from = cost(current) else { return true }
    if overrun(path.key, from: current.key, at: now) { return false }
    let lately = leftAt[path.key].map { now - $0 < Self.returnMs } ?? false
    let held = lately && !hasRisen(current.key, known: true, at: now)
    return Self.isClearlyBetter(to, than: from) && (!held || to <= from * Self.returnRatio)
  }

  func shouldCarry(
    from current: PathRef, paths: [PathRef], lastedMs: Double, at now: Instant = .now
  ) -> PathRef? {
    guard let from = pace(current.key, at: now), from < Self.carriesEnough else { return nil }
    var best: PathRef?
    var most = from * Self.carryRatio
    for path in paths where path.key != current.key {
      guard let rate = pace(path.key, at: now), rate >= most else { continue }
      best = path
      most = rate
    }
    if best != nil || lastedMs < Self.untriedMs { return best }
    let untried = paths.filter {
      $0.key != current.key && pace($0.key, at: now) == nil && rtt($0.key) != nil
    }
    return rank(untried, at: now).first
  }

  /// Whether the session would leave a path that scores `current` for `path`, if that took `rttMs`.
  func isWorthMoving(
    to path: PathRef, rttMs: Double, from current: Double, at now: ContinuousClock.Instant = .now
  ) -> Bool {
    Self.isClearlyBetter(score(path, rtt: rttMs, at: now), than: current)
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
  /// How long after something long went over a path a ping may still wait behind more of it: longer
  /// than a host that takes something long goes between the pings it sends meanwhile.
  static let holdTime: Duration = .seconds(2)

  /// What the channel does next.
  enum Step: Equatable, Sendable {
    case nothing
    /// Send a ping now, and call `unanswered(_:_:)` with this check once `limit` has passed.
    case check(Check, limit: Duration)
    /// Two in a row were slow, or the path has risen: the ping that showed it went at `since`.
    case slow(since: ContinuousClock.Instant)
  }

  /// The slow ping, or the handshake, that another ping checks.
  struct Check: Equatable, Sendable {
    let sentAt: ContinuousClock.Instant
    let rtt: Duration
    var isHandshake = false
  }

  let key: String
  /// When the ping went whose answer is awaited.
  private var sentAt: ContinuousClock.Instant?
  /// Whether that answer may have waited behind something long, and until when others may.
  private var held = false
  private var heldUntil: ContinuousClock.Instant?
  private(set) var checking: Check?

  private var unansweredCount = 0
  private var ahead = 0
  private var bytes = 0
  private var from = 0
  private var looked: (at: ContinuousClock.Instant, bytes: Int)?
  private var rates: [Double] = []
  private var lateSince: ContinuousClock.Instant?
  private var wasLate = false
  private var behindMs = 0.0
  private(set) var heldUpSince: ContinuousClock.Instant?
  private(set) var foundBacklog = false
  private let relay: Bool

  init(key: String, relay: Bool = true) {
    self.key = key
    self.relay = relay
  }

  func backlogMs(_ times: PathTimes, at now: ContinuousClock.Instant = .now) -> Double {
    guard behindMs >= PathTimes.backlogMs, (times.pace(key, at: now) ?? 0) < PathTimes.carriesEnough,
      relay || (times.rtt(key) ?? 0) >= PathTimes.nearMs
    else { return 0 }
    return behindMs
  }

  mutating func networkChanged() {
    let outstanding = unansweredCount
    self = PathPings(key: key, relay: relay)
    unansweredCount = outstanding
  }

  mutating func received(_ count: Int) { bytes += count }

  struct Reading: Sendable {
    let at: ContinuousClock.Instant
    let bytes: Int
  }

  func reading(at now: ContinuousClock.Instant) -> Reading { Reading(at: now, bytes: bytes) }

  func countMore(since reading: Reading, at now: ContinuousClock.Instant) -> Double {
    let always = rates.count < 2 ? 0 : rates.min() ?? 0
    return Double(bytes - reading.bytes) - always * ((now - reading.at) / .seconds(1))
  }

  mutating func begin(_ times: inout PathTimes, at now: ContinuousClock.Instant = .now) -> Step {
    guard let rtt = times.takeLast(key) else { return .nothing }
    return check(Check(sentAt: now, rtt: rtt, isHandshake: true), &times, at: now)
  }

  /// Sample an upload heartbeat only when a full rate interval has passed.
  mutating func beat(_ times: inout PathTimes, at now: ContinuousClock.Instant) {
    if sentAt == nil, let looked, now - looked.at >= PathTimes.rateMs {
      pinged(&times, at: now)
    } else {
      unansweredCount += 1
    }
  }

  mutating func pinged(_ times: inout PathTimes, at now: ContinuousClock.Instant) {
    if sentAt == nil {
      if let looked, now - looked.at >= PathTimes.rateMs {
        let rate = Double(bytes - looked.bytes) / ((now - looked.at) / .seconds(1))
        rates = Array(rates.suffix(1)) + [rate]
        times.needs(rate, at: now)
        self.looked = (now, bytes)
      } else if looked == nil {
        looked = (now, bytes)
      }
    }
    pinged(at: now)
  }

  mutating func pinged(at now: ContinuousClock.Instant = .now) {
    defer { unansweredCount += 1 }
    guard sentAt == nil else { return }
    sentAt = now
    from = bytes
    ahead = unansweredCount
    held = heldUntil.map { now < $0 } ?? false
  }

  /// Something long goes over the path, either way: a part of it came, or the host pinged, as it does
  /// while it takes one. Pings and their answers wait behind it, so a slow one tells nothing.
  mutating func hold(at now: ContinuousClock.Instant = .now) {
    held = true
    heldUntil = now + Self.holdTime
  }

  /// An answer came.
  mutating func answered(
    _ times: inout PathTimes, behind: Double? = nil, at now: ContinuousClock.Instant = .now
  ) -> Step {
    heldUpSince = nil
    foundBacklog = false
    unansweredCount = max(0, unansweredCount - 1)
    guard let sentAt else { return .nothing }
    if ahead > 0 {
      ahead -= 1
      return .nothing
    }
    let rtt = now - sentAt
    let ms = rtt / .milliseconds(1)
    let usual = times.rtt(key)
    let late = bytes - from >= PathTimes.loadBytes && ms >= (usual ?? .infinity) + PathTimes.behindMs
    if late { lateSince = lateSince ?? sentAt }
    else if !wasLate { lateSince = nil }
    wasLate = late
    behindMs = behind ?? lateSince.map { (now - $0) / .milliseconds(1) } ?? 0
    if behindMs >= PathTimes.backlogMs {
      if let rate = rates.max() { times.carries(key, rate, at: now) }
      foundBacklog = backlogMs(times, at: now) > 0
    }
    let more = countMore(since: Reading(at: sentAt, bytes: from), at: now)
    let loaded = behindMs >= PathTimes.lateMs || more >= Double(PathTimes.loadBytes)
    if let checking {
      held = held || loaded
      return settle(checking, rtt, &times, at: now)
    }
    stop()
    if held { return .nothing }
    if loaded, let usual, ms > usual {
      if behindMs < PathTimes.lateMs, more < Double(PathTimes.burstBytes), ms - usual > PathTimes.heldUpMs {
        heldUpSince = sentAt
      }
      return .nothing
    }
    if times.isSlow(key, rtt) { return check(Check(sentAt: sentAt, rtt: rtt), &times, at: now) }
    if times.sample(key, rtt, at: now) { heldUpSince = sentAt }
    return times.hasRisen(key, at: now) ? .slow(since: sentAt) : .nothing
  }

  mutating func unanswered(
    _ check: Check, _ times: inout PathTimes, at now: ContinuousClock.Instant = .now
  ) -> Step {
    heldUpSince = nil
    foundBacklog = false
    guard checking == check else { return .nothing }
    return settle(check, check.rtt, &times, at: now)
  }

  mutating func stop() {
    sentAt = nil
    checking = nil
  }

  private mutating func check(_ first: Check, _ times: inout PathTimes, at now: ContinuousClock.Instant) -> Step {
    checking = first
    pinged(&times, at: now)
    return .check(first, limit: first.rtt)
  }

  private mutating func settle(
    _ first: Check, _ rtt: Duration, _ times: inout PathTimes, at now: ContinuousClock.Instant
  ) -> Step {
    let faster = min(rtt, first.rtt)
    let slow = times.isSlow(key, faster)
    let known = !slow || !held
    if known, times.sample(key, faster, first: first.rtt, at: now), !first.isHandshake {
      heldUpSince = first.sentAt
    }
    if first.isHandshake { times.began(key, at: now) }
    stop()
    return known && (slow || times.hasRisen(key, at: now)) ? .slow(since: first.sentAt) : .nothing
  }
}

/// When a ping goes whatever is heard, as the hosts' `Keepalive` sends its steady ones: a host that
/// keeps sending would otherwise hide that the path got slow. They go as often as on an idle
/// connection, counted from the first thing heard after the last ping, as its answer is there.
struct SteadyPings: Sendable {
  /// When something first came after the last ping, or nil until then.
  private var answeredAt: ContinuousClock.Instant?

  init(at now: ContinuousClock.Instant = .now) { answeredAt = now }

  /// Something came from the host.
  mutating func heard(at now: ContinuousClock.Instant = .now) {
    if answeredAt == nil { answeredAt = now }
  }

  /// A ping is to go now, this one or another. False while the last one waits for its answer, which
  /// does for both.
  @discardableResult mutating func pinged() -> Bool {
    defer { answeredAt = nil }
    return answeredAt != nil
  }

  /// When the next one goes; nil while the last ping has no answer.
  func due(after quiet: Duration) -> ContinuousClock.Instant? { answeredAt.map { $0 + quiet } }
}

/// When slow pings may have the paths compared, as the hosts' `CompareTimer`: each comparison opens a
/// handshake on every other path, so where round trips jitter they wait until `slowGap` after the
/// last one they asked for. Nothing else is held back, nor holds them back.
struct CompareSchedule: Sendable {
  /// The least time from one comparison to the next that slow pings ask for.
  static let slowCompareGap: Duration = .seconds(120)

  let slowGap: Duration
  let worseGap: Duration
  /// When the last comparison began that slow pings asked for, and whether they ask for one now.
  private(set) var lastStartedAt: ContinuousClock.Instant?
  static let worseCompareGap: Duration = .seconds(30)
  private var lastWorse: ContinuousClock.Instant?
  private var lastBacklog: ContinuousClock.Instant?
  private var wanted = false
  private var wantsWorse = false
  private var wantsBacklog = false

  init(slowGap: Duration = Self.slowCompareGap, worseGap: Duration = Self.worseCompareGap) {
    self.slowGap = slowGap
    self.worseGap = worseGap
  }

  /// A comparison opens its handshakes now, whatever asked for it.
  mutating func started(at now: ContinuousClock.Instant = .now) {
    if wanted { lastStartedAt = now }
    if wantsWorse { lastWorse = now }
    if wantsBacklog { lastBacklog = now }
    wanted = false
    wantsWorse = false
    wantsBacklog = false
  }

  /// How long the comparison waits that pings from `since` on ask for, as they were slow, which one
  /// begun meanwhile may not have known.
  mutating func slowPingDelay(since: ContinuousClock.Instant, at now: ContinuousClock.Instant = .now) -> Duration {
    wanted = true
    guard let lastStartedAt, lastStartedAt < since else { return .zero }
    return max(.zero, lastStartedAt + slowGap - now)
  }

  mutating func worseDelay(since: ContinuousClock.Instant, at now: ContinuousClock.Instant) -> Duration {
    wantsWorse = true
    guard let lastWorse, lastWorse < since else { return .zero }
    return max(.zero, lastWorse + worseGap - now)
  }

  mutating func backlogDelay(at now: ContinuousClock.Instant) -> Duration {
    wantsBacklog = true
    return lastBacklog.map { max(.zero, $0 + slowGap - now) } ?? .zero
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
