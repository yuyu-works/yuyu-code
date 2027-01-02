import Foundation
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

  @Test func baseQueryFollowsSelectedScopeAndReusesMainWhenUnfiltered() {
    let kettuPlain = UsagePageMerge.AuxiliaryPlan(scope: .kettu, model: nil, project: nil)
    #expect(!kettuPlain.needsBase)
    #expect(kettuPlain.baseScope == .kettu)
    #expect(!kettuPlain.needsModels)
    #expect(!kettuPlain.needsProjects)

    let computerPlain = UsagePageMerge.AuxiliaryPlan(scope: .computer, model: nil, project: nil)
    #expect(!computerPlain.needsBase)
    #expect(computerPlain.baseScope == .computer)

    let kettuModel = UsagePageMerge.AuxiliaryPlan(scope: .kettu, model: "claude", project: nil)
    #expect(kettuModel.needsBase)
    #expect(kettuModel.baseScope == .kettu)
    #expect(kettuModel.reuseBaseForModels)
    #expect(!kettuModel.needsModels)
    #expect(!kettuModel.needsProjects)

    let kettuProject = UsagePageMerge.AuxiliaryPlan(scope: .kettu, model: nil, project: "/work")
    #expect(kettuProject.needsBase)
    #expect(kettuProject.baseScope == .kettu)
    #expect(kettuProject.reuseBaseForProjects)
    #expect(!kettuProject.needsProjects)

    let kettuBoth = UsagePageMerge.AuxiliaryPlan(scope: .kettu, model: "claude", project: "/work")
    #expect(kettuBoth.needsBase)
    #expect(kettuBoth.baseScope == .kettu)
    #expect(kettuBoth.needsModels)
    #expect(kettuBoth.needsProjects)
  }

  @Test func switchingScopeKeepsPreviousBoardButDropsPreviousTile() {
    let keepsBoard = UsagePageMerge.keepPrevious(
      changed: true, reading: true, hasCurrent: false, sameRecords: true,
      previousDay: 86_400_000, today: 86_400_000, preview: false, focused: false)
    #expect(keepsBoard)

    let computerToKettu = UsagePageMerge.keepPreviousTile(previousScope: .computer, nextScope: .kettu)
    let kettuToComputer = UsagePageMerge.keepPreviousTile(previousScope: .kettu, nextScope: .computer)
    let sameComputer = UsagePageMerge.keepPreviousTile(previousScope: .computer, nextScope: .computer)
    let sameKettu = UsagePageMerge.keepPreviousTile(previousScope: .kettu, nextScope: .kettu)
    #expect(!computerToKettu)
    #expect(!kettuToComputer)
    #expect(sameComputer)
    #expect(sameKettu)
  }

  @Test func tileTodayReadsCurrentDayAndDoesNotCarryYesterdayPastMidnight() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let usageCal = UsageCalendar(calendar)
    let yesterday = usageCal.day(of: 1_765_843_200_000)  // 2025-12-16 UTC
    let today = usageCal.add(days: 1, to: yesterday)
    let tomorrow = usageCal.add(days: 1, to: today)
    let span = DayRange(from: yesterday, to: tomorrow)
    let starts = usageCal.dayStarts(span)
    var yesterdayParts = TokenParts()
    yesterdayParts.input = 500
    var todayParts = TokenParts()
    todayParts.input = 120
    let summary = UsageSummary(
      days: [
        DayUsage(day: 0, agentId: "claude", parts: yesterdayParts),
        DayUsage(day: 1, agentId: "claude", parts: todayParts),
      ],
      models: [], projects: [], sources: ["claude": .kettu],
      first: yesterday, agents: ["claude"], pricesAsOf: "2026-01-01"
    )
    let page = UsagePage(
      calendar: usageCal, today: today, starts: starts,
      range: DayRange(from: today, to: tomorrow), summary: summary, hours: nil, clock: span)

    let sameDay = UsagePageMerge.tileToday(page, now: today + 3_600_000)
    #expect(sameDay == 120)
    // Past midnight, yesterday's page must not report yesterday's 120 as the new day's total.
    let afterMidnight = UsagePageMerge.tileToday(page, now: tomorrow + 60_000)
    #expect(afterMidnight == 0)
  }

  @Test func showRecentCostPreservesSelectedScope() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let model = try String(contentsOf: root.appendingPathComponent("YuyuCode/Usage/UsageModel.swift"), encoding: .utf8)
    let startRange = model.range(of: "func showRecentCost()")
    let start = try #require(startRange)
    let endRange = model.range(of: "func choose(range next:", range: start.upperBound..<model.endIndex)
    let end = try #require(endRange)
    let body = String(model[start.lowerBound..<end.lowerBound])
    let resetsScope = body.contains("scope = .computer")
    let setsRecentMonth = body.contains("range = .days(30)")
    let setsCost = body.contains("metric = .cost")
    #expect(!resetsScope)
    #expect(setsRecentMonth)
    #expect(setsCost)
  }
}
