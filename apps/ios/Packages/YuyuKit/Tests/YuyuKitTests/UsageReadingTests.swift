import Testing

@testable import YuyuKit

struct UsageReadingTests {
  private func status(_ bytes: Int, syncedAt: Double? = nil) -> UsageStatus {
    let log = UsageLogStatus(
      agentId: "codex", locations: [], found: true, rows: 1, first: 1, last: 1, syncedAt: syncedAt, error: nil)
    return UsageStatus(
      fromComputer: true, scanning: ScanProgress(files: 9, bytes: bytes, doneFiles: 1, doneBytes: 1),
      recordSince: nil, logs: [log], unavailable: false)
  }

  @Test func smallReadAfterRestart() {
    let never = UsagePageMerge.neverCounted(first: 1, plain: true, focused: false)
    #expect(status(49_999_999).importing(neverCounted: never) == nil)
  }

  @Test func thresholdIncludesFiftyMB() {
    let read = status(50_000_000, syncedAt: 1)
    #expect(read.importing(neverCounted: false) == read.scanning)
  }

  @Test func firstReadNeedsPositiveBytes() {
    let never = UsagePageMerge.neverCounted(first: nil, plain: true, focused: false)
    #expect(status(1, syncedAt: 1).importing(neverCounted: never) != nil)
    #expect(status(0).importing(neverCounted: never) == nil)
  }

  @Test func pendingOrFilteredFiguresDoNotImplyFirstRead() {
    let pending = UsagePageMerge.neverCounted(first: nil, plain: nil, focused: false)
    #expect(status(1).importing(neverCounted: pending) == nil)
    #expect(status(50_000_000).importing(neverCounted: pending) != nil)
    #expect(!UsagePageMerge.neverCounted(first: nil, plain: false, focused: false))
    #expect(!UsagePageMerge.neverCounted(first: nil, plain: true, focused: true))
  }

  @Test func largestActiveReadWins() {
    let hosts = ["a", "b", "c"].map { UsageHostSlot(id: $0, isConnected: true) }
    let statuses = ["a": status(1), "b": status(310_000_000), "c": status(50_000_000), "outside": status(400_000_000)]
    let merged = UsagePageMerge.merge(hosts: hosts, pages: [:], statuses: statuses, latest: nil)
    #expect(merged.status?.scanning == statuses["b"]?.scanning)
  }

  @Test func syncBurstsLeaveOneTrailingReadPerComputer() {
    let start = ContinuousClock.now
    var slow = UsageReadPace()
    var fast = UsageReadPace()
    slow.started(at: start)
    fast.started(at: start + .seconds(4))
    for _ in 0..<100 {
      slow.changed()
      fast.changed()
    }
    #expect(slow.delay(at: start + .seconds(14), foreground: true, reading: false) == .seconds(1))
    #expect(fast.delay(at: start + .seconds(15), foreground: true, reading: false) == .seconds(4))
    #expect(slow.delay(at: start + .seconds(20), foreground: true, reading: true) == nil)
    #expect(slow.delay(at: start + .seconds(20), foreground: true, reading: false) == .zero)
    slow.started(at: start + .seconds(20))
    #expect(slow.delay(at: start + .seconds(40), foreground: true, reading: false) == nil)
  }

  @Test func anExplicitReadConsumesChangesEvenDuringCooldown() {
    var pace = UsageReadPace()
    let start = ContinuousClock.now
    pace.started(at: start)
    pace.changed()
    #expect(pace.delay(at: start + .seconds(30), foreground: false, reading: false) == nil)
    pace.started(at: start + .seconds(31))
    #expect(pace.delay(at: start + .seconds(31), foreground: true, reading: false) == nil)
    pace.changed()
    pace.started(at: start + .seconds(32))
    #expect(pace.delay(at: start + .seconds(47), foreground: true, reading: false) == nil)
  }
}
