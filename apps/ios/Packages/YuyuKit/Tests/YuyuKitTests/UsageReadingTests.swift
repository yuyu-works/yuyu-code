import Testing

@testable import YuyuKit

struct UsageReadingTests {
  private func keepsWeek(
    changed: Bool = true, reading: Bool = true, hasCurrent: Bool = false, sameRecords: Bool = true,
    today: Double = 86_400_000, preview: Bool = false, focused: Bool = false
  ) -> Bool {
    UsagePageMerge.keepPrevious(
      changed: changed, reading: reading, hasCurrent: hasCurrent, sameRecords: sameRecords,
      previousDay: 86_400_000, today: today, preview: preview, focused: focused)
  }

  @Test func thePreviousWeekStaysWhileBothComputersReadTheMonth() {
    #expect(keepsWeek())
    #expect(keepsWeek(preview: true))
    #expect(!keepsWeek(changed: false))
  }

  @Test func theFirstMatchingReadingOrPreviewReplacesTheWeek() {
    #expect(!keepsWeek(hasCurrent: true))
    #expect(!keepsWeek(hasCurrent: true, preview: true))
  }

  @Test func thePreviousWeekDisappearsWhenAllComputersFail() {
    #expect(!keepsWeek(reading: false))
  }

  @Test func clearedOrReplacedRecordsCannotKeepThePreviousWeek() {
    #expect(!keepsWeek(sameRecords: false))
  }

  @Test func midnightEndsThePreviousPageEvenDuringASwitch() {
    #expect(!keepsWeek(today: 172_800_000))
  }

  @Test func anAgentCannotInheritAnAnonymousPreview() {
    #expect(!keepsWeek(preview: true, focused: true))
    #expect(keepsWeek(focused: true))
  }

  @Test @MainActor func aConnectionChangeKeepsThePendingLogSync() async {
    let starts = UsageLogStarts()
    let (status, reply) = AsyncStream<Bool>.makeStream()
    let (requests, requested) = AsyncStream<String>.makeStream()
    var synced: [String] = []
    let opening = Task {
      let a = starts.start("a") {
        requested.yield("a")
        for await enabled in status {
          if enabled && !Task.isCancelled { synced.append("a") }
          break
        }
      }
      await a.value
    }
    var iterator = requests.makeAsyncIterator()
    let first = await iterator.next()
    #expect(first == "a")
    opening.cancel()
    let b = starts.start("b") { synced.append("b") }
    let a = starts.start("a") { synced.append("duplicate") }
    reply.yield(true)
    reply.finish()
    await a.value
    await b.value
    await opening.value
    #expect(synced.sorted() == ["a", "b"])
    starts.stop("a")
    await starts.start("a") { synced.append("reconnected") }.value
    #expect(synced.last == "reconnected")
    starts.stopAll()
  }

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
