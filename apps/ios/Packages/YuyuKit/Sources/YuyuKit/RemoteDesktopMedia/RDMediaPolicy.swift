/// The negative IDs belong to the control stream and survive cancelled probe rounds.
struct RDMediaPolicy {
  enum Action: Equatable { case ping(Int), connect }

  private var started = false
  private var id = 0
  private var sent: Double?
  private var samples = 0
  private var shortest = Double.infinity
  private var shortRuns = 0
  private var failures = 0
  private(set) var next: Double?

  mutating func start(now: Double) -> Action? {
    guard !started else { return nil }
    started = true
    return ping(now)
  }

  mutating func reset() {
    let last = id
    self = Self()
    id = last
  }

  private mutating func ping(_ now: Double) -> Action {
    id -= 1
    sent = now
    next = now + 2000
    return .ping(id)
  }

  mutating func pong(_ reply: Int, now: Double) -> Action? {
    guard let sent, id == reply else { return nil }
    shortest = min(shortest, now - sent)
    return sampled(now)
  }

  private mutating func sampled(_ now: Double) -> Action? {
    sent = nil
    samples += 1
    if samples == 3 {
      next = nil
      return shortest < 25 ? nil : .connect
    }
    next = now + 200
    return nil
  }

  mutating func poll(now: Double) -> Action? {
    guard let next, now >= next else { return nil }
    self.next = nil
    if sent != nil { return sampled(now) }
    return samples < 3 ? ping(now) : .connect
  }

  mutating func retry(after ran: Double, now: Double) {
    if ran >= 60_000 {
      shortRuns = 0
      failures = 0
    } else {
      shortRuns += 1
    }
    if ran >= 10_000 && shortRuns < 3 {
      next = now + 3000
    } else {
      let delays = [30_000.0, 60_000, 120_000, 300_000]
      next = now + delays[min(failures, delays.count - 1)]
      failures += 1
    }
  }
}
