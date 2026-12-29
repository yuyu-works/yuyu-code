import Foundation

/// Main connection upload pacing, in milliseconds and bytes/ms. The caller supplies
/// monotonic time and serializes turns, including any waits within a turn.
struct RelayPace {
  private struct Ping {
    let at: Double
    let sent: Int
    let busyFrom: Double
  }

  private struct Answer {
    let ping: Ping
    let at: Double
    let took: Double
    let jump: Double
  }

  private static let start = 128.0
  private static let catchUp = 30.0
  private static let lateFor = 300.0
  private static let minPiece = 2048
  private static let pieceMs = 70.0

  private var speed = start
  private var growth = 10.0
  private var grewAt = 0.0
  private var held = false
  private var nextAt = -Double.infinity
  private var sent = 0
  private var busyFrom = -Double.infinity
  private var pings: [Ping] = []
  private var pingedAt = -Double.infinity
  private var pingedAfter = 0
  private var answers: [Answer] = []
  private var usual = Double.infinity
  private var slack = 120.0
  private var quickest = Double.infinity
  private var lateFrom: Double?
  private var changedAt = -Double.infinity
  private var everFell = false
  private var falling = false
  private var lastSent = -Double.infinity
  private(set) var generation = 0

  /// Forget a previous upload after an idle minute, even if its last ping is still in flight.
  mutating func begin(at now: Double, afterIdle: Bool = false) {
    if afterIdle && !active(at: now) {
      let next = generation + 1
      self = Self()
      generation = next
    }
    if now - nextAt > Self.catchUp { busyFrom = now }
  }

  mutating func wait(at now: Double, wokeLate: Bool = false) -> Int? {
    // A delayed timer also delayed the processing of answers.
    if !wokeLate {
      for ping in pings {
        guard now - ping.at > usual + slack else { break }
        late(ping, at: now)
      }
    }
    let queued = falling && pings.first.map { $0.at < changedAt && now - $0.at > usual + slack } == true
    let wait = queued ? 20 : nextAt - now
    guard wait > 0 else { return nil }
    held = true
    return Int(ceil(min(wait, 100)))
  }

  mutating func acquire(_ left: Int, at now: Double) -> (bytes: Int, ping: Bool) {
    // A smaller payload only shortens the relay queue if its padded frame shrinks too.
    let most = (quickest.isInfinite ? Self.start : speed) * Self.pieceMs
    var size = Self.minPiece
    while size < 65536 && Double(size * 2) <= most { size *= 2 }
    while size > Self.minPiece && left <= size * 3 / 4 { size /= 2 }
    let count = min(left, min(size, NoiseChannel.maxFrame) - NoiseChannel.header - 4)
    nextAt = max(nextAt, now - Self.catchUp) + Double(count) / speed
    let close = !everFell || falling || lateFrom != nil
    let elapsed = now - pingedAt
    let ping = elapsed >= (close ? 50 : 100) && (sent - pingedAfter >= (close ? 8192 : 16384) || elapsed > 1000)
    if ping { pinged(at: now) }
    sent += count
    lastSent = now
    return (count, ping)
  }

  func active(at now: Double) -> Bool {
    now - lastSent < DataLaneConstants.idleTimeout / .milliseconds(1)
  }

  mutating func pinged(at now: Double) {
    if now - nextAt > Self.catchUp { busyFrom = now }
    pingedAt = now
    pingedAfter = sent
    pings.append(Ping(at: now, sent: sent, busyFrom: busyFrom))
  }

  mutating func answered(at now: Double) {
    guard !pings.isEmpty else { return }
    let ping = pings.removeFirst()
    let took = now - ping.at
    let jump = answers.last.map { took - $0.took - (ping.at - $0.ping.at) / 2 } ?? 0
    answers.removeAll { $0.at < now - 8000 }
    answers.append(Answer(ping: ping, at: now, took: took, jump: jump))
    usual = answers.reduce(took) { min($0, $1.took) }
    // A tap shares the outgoing socket queue as well as the relay queue.
    slack = 60 + min(60, answers.reduce(0.0) { max($0, $1.jump) })
    quickest = min(quickest, took)
    if took > usual + slack { return late(ping, at: now) }
    lateFrom = nil
    guard ping.at >= changedAt else { return }
    falling = false
    guard took <= usual + slack / 2 else { return }
    if held {
      let ms = min(1000, now - grewAt)
      speed += min(speed, (4 + speed * growth) * (ms / 1000))
      growth = min(10, growth * pow(2, ms / 500))
      nextAt = min(nextAt, now + max(Self.pieceMs, Double(Self.minPiece) / speed))
    }
    held = false
    grewAt = now
    if !everFell { changedAt = now }
  }

  mutating func drained(_ bytes: Int, since: Double, at now: Double) {
    guard bytes > 0, since >= changedAt, now - since >= Self.lateFor else { return }
    let through = Double(bytes) / (now - since)
    guard through < speed else { return }
    nextAt = now
    fall(through, at: now)
  }

  private mutating func late(_ ping: Ping, at now: Double) {
    guard ping.at >= changedAt else { return }
    let first = lateFrom ?? ping.at
    lateFrom = first
    guard ping.at - first >= Self.lateFor else { return }
    // Only continuous sending can establish a speed below the starting speed.
    var best = 0.0
    for answer in answers where answer.at >= now - 1500 {
      guard let from = answers.last(where: { answer.at - $0.at >= 500 }) else { continue }
      let rate = Double(answer.ping.sent - from.ping.sent) / (answer.at - from.at)
      if rate > Self.start || from.ping.at >= answer.ping.busyFrom { best = max(best, rate) }
    }
    guard best > 0, let last = answers.last else {
      if speed > Self.start {
        speed = Self.start
        changedAt = now
        lateFrom = nil
      }
      return
    }
    let through = min(speed, best)
    let queued = Double(sent - last.ping.sent) / through - (now - last.at) - quickest
    nextAt = max(nextAt, now + min(2000, max(0, queued)))
    fall(through, at: now)
  }

  private mutating func fall(_ through: Double, at now: Double) {
    speed = through * 0.9
    growth = max(0.05, growth / 64)
    grewAt = now
    changedAt = nextAt
    busyFrom = nextAt
    lateFrom = nil
    everFell = true
    falling = true
  }
}
