import Testing

@testable import YuyuKit

/// A remote desktop's heartbeats as the app sends them: one every two seconds, with a look at the
/// time in between.
private struct Beats {
  private(set) var latency = RemoteDesktopLatency()
  /// When the network was found to do poorly, or well again.
  private(set) var changes: [(isPoor: Bool, atMs: Int64)] = []
  /// Every delay shown so far.
  private(set) var shown: [Double] = []
  private(set) var now: Int64 = 0
  private var id = 0

  /// Sends one that comes back after `delay` milliseconds of the two seconds, or not at all.
  mutating func beat(_ delay: Int64?) {
    id += 1
    let id = id
    let start = now
    note { $0.sent(id, atMs: start) }
    let steps = [(delay, true), (1000, false)].compactMap { step in step.0.map { ($0, step.1) } }
    for (after, isAnswer) in steps.sorted(by: { $0.0 < $1.0 }) {
      now = start + after
      note { [now] in isAnswer ? $0.answered(id, atMs: now) : $0.look(atMs: now) }
    }
    now = start + 2000
  }

  mutating func beat(_ delays: [Int64?]) { for delay in delays { beat(delay) } }

  private mutating func note(_ change: (inout RemoteDesktopLatency) -> Void) {
    let wasPoor = latency.isPoor
    change(&latency)
    if latency.isPoor != wasPoor { changes.append((latency.isPoor, now)) }
    if let ms = latency.shownMs { shown.append(ms) }
  }
}

@Suite struct RemoteDesktopLatencyTests {
  @Test func saysOnceThatTheNetworkIsPoorAndOnceThatItIsWellAgain() {
    var beats = Beats()
    beats.beat(Array(repeating: 40, count: 10))
    #expect(beats.changes.isEmpty)
    #expect(beats.latency.shownMs == 40)

    let slowFrom = beats.now
    beats.beat(Array(repeating: 300, count: 15))
    #expect(beats.changes.map(\.isPoor) == [true])
    // The smoothed delay passes 200 with the third slow answer, and the fifth makes it three in a row.
    #expect(beats.changes.first?.atMs == slowFrom + 4 * 2000 + 300)

    let goodFrom = beats.now
    beats.beat(Array(repeating: 40, count: 15))
    #expect(beats.changes.map(\.isPoor) == [true, false])
    // It is back under 200 with the second quick answer, and has to stay there for five seconds.
    #expect(beats.changes.last?.atMs == goodFrom + 4 * 2000)
  }

  @Test func countsAHeartbeatThatStaysOutByHowLongItHasWaited() {
    var beats = Beats()
    beats.beat(Array(repeating: 40, count: 5))
    let silentFrom = beats.now
    let shown = beats.shown.count
    beats.beat([nil, nil, nil])
    #expect(beats.shown.dropFirst(shown) == [40, 1000, 2000, 3000, 4000, 5000])
    #expect(beats.changes.map(\.isPoor) == [true])
    #expect(beats.changes.first?.atMs == silentFrom + 4000)

    // The next answer settles those before it too.
    beats.beat(Array(repeating: 40, count: 10))
    #expect(beats.changes.map(\.isPoor) == [true, false])
    #expect(beats.latency.shownMs == 40)
  }

  /// The smoothed delay goes over 200 and back with every answer here.
  @Test func doesNotFlickerAroundTheLimit() {
    var beats = Beats()
    beats.beat(190)
    for _ in 0..<50 { beats.beat([250, 150]) }
    #expect(beats.changes.isEmpty)

    beats.beat(Array(repeating: 300, count: 10))
    for _ in 0..<50 { beats.beat([150, 250]) }
    #expect(beats.changes.map(\.isPoor) == [true])
  }

  /// Computers before 0.1.73 leave every heartbeat unanswered on a connection that does well.
  @Test func saysNothingOfAComputerThatAnswersNoHeartbeat() {
    var beats = Beats()
    beats.beat(Array(repeating: nil, count: 30))
    #expect(beats.changes.isEmpty)
    #expect(beats.latency.shownMs == nil)
  }

  @Test func expiresFallbackStatsRttAfterSilenceAndRefreshesOnActivity() {
    var latency = RemoteDesktopLatency()
    latency.noteStats(rttMs: 28, atMs: 1_000)
    #expect(latency.statsRttMs == 28)
    #expect(latency.shownMs == nil)
    #expect(!latency.isPoor)

    latency.look(atMs: 5_999)
    #expect(latency.statsRttMs == 28)

    // Receiving a video frame extends the freshness window.
    latency.noteActivity(atMs: 5_500)
    latency.look(atMs: 10_499)
    #expect(latency.statsRttMs == 28)

    // Once silent for 5 seconds without stats or frames, the stale RTT clears.
    latency.look(atMs: 10_500)
    #expect(latency.statsRttMs == nil)
    #expect(!latency.isPoor)

    // A fresh stats update restores the display, and non-positive RTT clears it.
    latency.noteStats(rttMs: 35, atMs: 12_000)
    #expect(latency.statsRttMs == 35)
    latency.noteStats(rttMs: 0, atMs: 13_000)
    #expect(latency.statsRttMs == nil)
  }
}
