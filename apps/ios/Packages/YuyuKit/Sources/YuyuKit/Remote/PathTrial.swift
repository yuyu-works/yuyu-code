import Foundation
import Synchronization

/// One queue per connection. A late padded pong still belongs to the oldest outstanding
/// request, even after a timeout or a cancelled trial on the standby.
final class PaddedPings: Sendable {
  enum Event: Sendable {
    case answer(Int)
    case tick
    case timeout
  }

  private struct State {
    var bytes = 0
    var missing = 0
    var skip = 0
    var closed = false
    var listener: AsyncStream<Event>.Continuation?
  }

  private let state = Mutex(State())

  var bytes: Int { state.withLock { $0.bytes } }

  func received(_ count: Int) { state.withLock { $0.bytes += count } }

  func listen() -> (stream: AsyncStream<Event>, continuation: AsyncStream<Event>.Continuation) {
    let events = AsyncStream<Event>.makeStream()
    state.withLock { state in
      state.listener?.finish()
      state.skip = state.missing
      state.listener = events.continuation
      if state.closed { events.continuation.finish() }
    }
    return events
  }

  func asked() { state.withLock { $0.missing += 1 } }

  func answered() {
    state.withLock { state in
      guard state.missing > 0 else { return }
      state.missing -= 1
      if state.skip > 0 { state.skip -= 1 }
      else { state.listener?.yield(.answer(state.bytes)) }
    }
  }

  func close() {
    state.withLock { state in
      state.closed = true
      state.listener?.finish()
      state.listener = nil
    }
  }
}

extension PathTimes {
  /// Keep relay order among equal rates. The standby competes without another dial.
  func carriers(_ origins: [String], current: String, standby: String?, at now: Instant) -> [String] {
    let least = (pace(current, at: now) ?? 0) * Self.carryRatio
    var seen = Set<String>()
    var eligible: [(origin: String, rate: Double)] = []
    for origin in origins where seen.insert(origin).inserted {
      let key = "relay \(origin)"
      guard key != current, key != standby else { continue }
      let rate = pace(key, at: now) ?? 0
      if mayTry(key, at: now) || rate >= least { eligible.append((origin, rate)) }
    }
    return eligible.sorted { $0.rate > $1.rate }.prefix(PathTrial.maxRegionCandidates).map(\.origin)
  }
}

/// Measurements before hello, or on the existing standby. Never send these pings on the session.
enum PathTrial {
  typealias Pause = @Sendable (Duration) async throws -> Void

  static let feature = "path-trial"
  static let maxPad = 16 * 1024
  static let trialPads = [1, maxPad, maxPad, maxPad, maxPad]
  static let trialTimeoutMs: Duration = .seconds(5)
  static let trialRoundTrips = 3.0
  static let timedPings = 2 * PathTimes.waitsLeast
  static let timedGapMs: Duration = .milliseconds(100)
  static let timedMs: Duration = .seconds(6)
  static let maxTrials = 2
  static let maxRegionCandidates = 2

  static func behind(_ pong: JSONValue) -> Double? {
    guard let ms = pong["behind"]?.numberValue, ms.isFinite, ms >= 0 else { return nil }
    return ms
  }

  static func isPadded(_ pong: JSONValue) -> Bool { pong["pad"]?.stringValue != nil }

  static func capacity(bytes: Int, tookMs: Double, rtt: Double) -> (likely: Double, seen: Double) {
    let came = Double(bytes) * 1000
    let likely = came / max(1, rtt, tookMs - trialRoundTrips * rtt)
    return (likely, min(likely, came / max(1, tookMs - rtt)))
  }

  struct Timing {
    private(set) var took: [Double]
    private var sent: [ContinuousClock.Instant] = []
    private var left = timedPings
    private var behind = 0

    init(handshakeMs: Double) { took = [handshakeMs] }

    private var threshold: Double { PathTimes.roundTrips(took).usual + PathTimes.heldUpMs }

    private func late(at now: ContinuousClock.Instant) -> Double? {
      guard let first = sent.first else { return nil }
      let ms = (now - first) / .milliseconds(1)
      return ms > threshold ? ms : nil
    }

    mutating func ask(at now: ContinuousClock.Instant) -> Bool {
      guard left > 0, late(at: now) == nil else { return false }
      left -= 1
      sent.append(now)
      return true
    }

    /// Count a stalled packet just once, even if several replies queued behind it.
    mutating func answered(at now: ContinuousClock.Instant) -> Bool {
      guard !sent.isEmpty else { return false }
      let ms = (now - sent.removeFirst()) / .milliseconds(1)
      if behind > 0 {
        behind -= 1
      } else {
        if ms > threshold { behind = sent.count }
        took.append(ms)
      }
      let limit = threshold
      let held = took.filter { $0 > limit }.count
      let enough = took.count >= PathTimes.waitsLeast && (held == 0 || held >= PathTimes.heldUpSure)
      return enough || (left == 0 && sent.isEmpty)
    }

    func finished(at now: ContinuousClock.Instant) -> [Double] {
      if behind == 0, let ms = late(at: now) { return took + [ms] }
      return took
    }
  }

  struct Path: Sendable {
    let ref: PathRef
    let connection: AsideConnection
    let handshakeMs: Double
    let access: RemoteChannel.RelayAccess?

    func ask(pad: Int) async -> Bool {
      guard !Task.isCancelled, await RemoteChannel.mayMove(to: connection.reach, via: access),
        !Task.isCancelled, connection.transport.relay?.isDraining != true
      else { return false }
      return connection.ask(pad: pad)
    }
  }

  enum Measurement: Sendable {
    case waits([Double])
    case rate(likely: Double, seen: Double)

    func record(_ key: String, in times: inout PathTimes, at now: ContinuousClock.Instant) {
      switch self {
      case .waits(let took): times.answers(key, took, at: now)
      case .rate(let likely, let seen): times.carries(key, likely, seen: seen, at: now)
      }
    }
  }

  /// A closed or cancelled connection contributes no measurement. A timeout still tells
  /// how much arrived by then, or how long the first missing reply has waited.
  static func measure(
    _ path: Path, capacityAt rtt: Double?, now: @escaping @Sendable () -> ContinuousClock.Instant,
    pause: @escaping Pause
  ) async -> Measurement? {
    guard !Task.isCancelled else { return nil }
    let pings = path.connection.padded
    let (events, writer) = pings.listen()
    let before = pings.bytes
    let start = now()
    var timing = Timing(handshakeMs: path.handshakeMs)
    var missing = trialPads.count
    var fastest = rtt ?? path.handshakeMs
    let deadline = Task {
      try await pause(rtt == nil ? timedMs : trialTimeoutMs)
      writer.yield(.timeout)
    }
    let ticker = Task {
      guard rtt == nil else { return }
      while !Task.isCancelled {
        try await pause(timedGapMs)
        writer.yield(.tick)
      }
    }
    defer {
      ticker.cancel()
      deadline.cancel()
      writer.finish()
    }

    if rtt != nil {
      for pad in trialPads {
        guard await path.ask(pad: pad) else { return nil }
      }
    } else if timing.ask(at: start), !(await path.ask(pad: 1)) { return nil }

    for await event in events {
      guard !Task.isCancelled else { return nil }
      let at = now()
      let elapsed = (at - start) / .milliseconds(1)
      let bytes: Int
      switch event {
      case .tick:
        if timing.ask(at: at), !(await path.ask(pad: 1)) { return nil }
        continue
      case .timeout:
        bytes = pings.bytes
      case .answer(let received):
        if rtt == nil {
          if !timing.answered(at: at) { continue }
        } else {
          if missing == trialPads.count { fastest = min(fastest, elapsed) }
          missing -= 1
          if missing > 0 { continue }
        }
        bytes = received
      }
      if rtt == nil { return .waits(timing.finished(at: at)) }
      let rate = capacity(bytes: bytes - before, tookMs: elapsed, rtt: fastest)
      return .rate(likely: rate.likely, seen: rate.seen)
    }
    return nil
  }

  static func run(
    times: PathTimes, current: PathRef, paths: [Path], beside: Path?, backlog: Bool,
    now: @escaping @Sendable () -> ContinuousClock.Instant, pause: @escaping Pause
  ) async -> [String: Measurement] {
    let at = now()
    let selected: [Path]
    if backlog {
      let untried = paths.map(\.ref).filter { times.mayTry($0.key, at: at) }
      let best = times.rank(untried, at: at).prefix(maxTrials)
      selected = Array(paths.lazy.filter { best.contains($0.ref) }.prefix(maxTrials))
    } else {
      selected = paths.filter {
        times.unsure($0.ref.key, at: at) && (beside != nil || times.beats($0.ref, from: current, steady: $0.ref, at: at))
      }
      guard !selected.isEmpty || beside != nil else { return [:] }
      for path in paths where !selected.contains(where: { $0.ref == path.ref }) {
        guard !Task.isCancelled else { return [:] }
        _ = await path.ask(pad: 1)
      }
    }

    return await withTaskGroup(of: (String, Measurement?).self) { group in
      var snapshot = times
      var remaining = selected.count
      var results: [String: Measurement] = [:]
      for path in selected + (beside.map { [$0] } ?? []) {
        let key = path.ref.key
        let rtt = backlog ? times.least(key) ?? path.handshakeMs : nil
        group.addTask { (key, await measure(path, capacityAt: rtt, now: now, pause: pause)) }
      }
      // A better alternative even on a perfectly steady current path needs no second opinion.
      func won() -> Bool {
        remaining == 0 && paths.contains { snapshot.beats($0.ref, from: current, steady: current, at: now()) }
      }
      if beside != nil && won() { group.cancelAll() }
      for await (key, result) in group {
        if let result {
          results[key] = result
          result.record(key, in: &snapshot, at: now())
        }
        if key != current.key { remaining -= 1 }
        if beside != nil && won() { group.cancelAll() }
      }
      return Task.isCancelled ? [:] : results
    }
  }
}
