import Foundation
import Testing
import YuyuKit

@Suite struct RoutineHistoryTests {
  private func run(_ id: String, _ status: RunStatus, _ at: Double, count: Int = 1) -> RoutineRun {
    RoutineRun(
      id: id, routineId: "routine", trigger: .schedule, scheduledFor: at, count: count, status: status, seen: false)
  }

  private func page(_ numbers: ClosedRange<Int>, older: Double?) -> RunPage {
    RunPage(runs: numbers.reversed().map { run(String($0), .succeeded, Double($0)) }, older: older)
  }

  @Test func resultHeadingsUseDayDistanceAcrossWeekBoundaries() {
    typealias Heading = RoutineHistory.DayHeading
    #expect(Heading(dayDelta: 0) == .today)
    #expect(Heading(dayDelta: -1) == .yesterday)
    // On Sunday the preceding Friday is still a weekday heading.
    #expect(Heading(dayDelta: -2) == .weekday)
    #expect(Heading(dayDelta: -6) == .weekday)
    #expect(Heading(dayDelta: -7) == .date)
    #expect(Heading(dayDelta: 6) == .weekday)
    #expect(Heading(dayDelta: 7) == .date)
  }

  @Test func usesLocalMidnightAndActualCatchUpTime() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: 8 * 3600))
    let midnight = 16.0 * 3600 * 1000
    var caughtUp = run("late", .succeeded, 0, count: 4)
    caughtUp.trigger = .catchUp
    caughtUp.startedAt = midnight + 1
    let history = RoutineHistory(
      [
        run("old", .succeeded, midnight - 1), caughtUp, run("new", .running, midnight + 2),
        run("first", .failed, midnight),
      ], calendar: calendar)
    #expect(history.days.map { $0.runs.map(\.id) } == [["new", "late", "first"], ["old"]])
    #expect(history.latestSuccess == "late")
    #expect(history.consecutiveFailures == 0)
    #expect(history.succeeded == 2)
  }

  @Test func countsMergedSkipsAndKeepsUnreadFailuresDistinct() {
    let runs = [
      run("active", .waiting, 9), run("failure", .failed, 8), run("timeout", .timedOut, 7),
      run("stop", .cancelled, 6), run("skip", .skipped, 5, count: 3), run("lost", .interrupted, 4),
      run("success", .succeeded, 3), run("unknown", .other("other"), 2),
    ]
    let history = RoutineHistory(runs)
    #expect(history.latestFinished == "failure")
    #expect(history.consecutiveFailures == 2)
    #expect(history.succeeded == 1)
    #expect(history.failed == 2)
    #expect(history.skipped == 3)
    #expect(history.total == 6)
    #expect(RoutineHistory.unread(runs, limit: 3) == ["failure", "timeout", "stop"])
    #expect(RoutineHistory.unread(runs, limit: 5) == ["failure", "timeout", "stop", "lost", "success"])
    #expect(RoutineHistory.unread(runs, limit: 1) == ["failure"])
    var seen = runs[1]
    seen.seen = true
    #expect(RoutineHistory.unread([seen], limit: 1).isEmpty)
  }

  @Test func detectsUnseenResultsBeyondTheFirstPage() {
    let first = [run("active", .running, 4), run("skip", .skipped, 3), run("stop", .cancelled, 2)]
    let unseen = Routine.Unseen(failed: 1, ended: 2)
    #expect(RoutineHistory.hasMoreUnseen(first, unseen: unseen))
    let both = first + [run("timeout", .timedOut, 1)]
    #expect(!RoutineHistory.hasMoreUnseen(both, unseen: unseen))
    #expect(RoutineHistory.unread(both, limit: 2) == ["stop", "timeout"])
    #expect(RoutineHistory.hasMoreUnseen(first, unseen: Routine.Unseen(failed: 1, ended: 0)))
  }

  @Test func floorsTimeToNextRun() {
    let now = Date(timeIntervalSince1970: 0)
    #expect(RoutineHistory.remaining(until: -1, now: now) == .minutes(0))
    #expect(RoutineHistory.remaining(until: 179_999, now: now) == .minutes(2))
    #expect(RoutineHistory.remaining(until: 3_599_999, now: now) == .minutes(59))
    #expect(RoutineHistory.remaining(until: 3_600_000, now: now) == .hours(1))
    #expect(RoutineHistory.remaining(until: 86_399_999, now: now) == .hours(23))
    #expect(RoutineHistory.remaining(until: 86_400_000, now: now) == .days(1))
  }

  @Test(arguments: [0, 1, 2])
  func marksOnlyAfterEveryUnseenPageWasRead(successfulPages: Int) async {
    struct Offline: Error {}
    let first = (1...50).map { run(String($0), .succeeded, Double(100 - $0)) }
    let last = run("last", .failed, 1)
    var shown: [RoutineRun] = []
    let result = try? await RoutineHistory.readUnseen(.init(failed: 1, ended: 51)) { cursor in
      if cursor == nil && successfulPages > 0 { return RunPage(runs: first, older: 50) }
      if cursor == 50 && successfulPages > 1 { return RunPage(runs: [last], older: nil) }
      throw Offline()
    } publish: {
      shown = $0.runs
      return true
    }
    #expect((result == .complete) == (successfulPages == 2))
    #expect(shown.count == [0, 50, 51][successfulPages])
  }

  @Test func failedRefreshKeepsEarlierRunsWithoutCountingThemAsRead() async {
    struct Offline: Error {}
    let first = run("first", .succeeded, 5)
    let older = run("older", .failed, 3)
    let oldest = run("oldest", .succeeded, 2)
    var shown = RunPage(runs: [run("first", .running, 5), older, oldest], older: 2)
    var cursors: [Double?] = []
    var read: [RoutineRun] = []
    let result = try? await RoutineHistory.readUnseen(.init(failed: 1, ended: 2)) { cursor in
      cursors.append(cursor)
      if cursor != nil { throw Offline() }
      return RunPage(runs: [first], older: 5)
    } publish: { page in
      read = page.runs
      shown = RoutineHistory.pageForDisplay(page, keeping: shown, newestReadID: first.id)
      return true
    }
    #expect(result == nil)
    #expect(cursors == [nil, 5])
    #expect(read == [first])
    #expect(shown.runs == [first, older, oldest])
    #expect(shown.older == 2)
  }

  @Test func secondPageKeepsANewWaitingRunAtTheFront() async throws {
    let first = (71...120).reversed().map { run(String($0), .succeeded, Double($0)) }
    let last = run("70", .succeeded, 70)
    let waiting = run("121", .waiting, 121)
    var events: [String: RoutineRun] = [:]
    var shown: [RunPage] = []
    let result = try await RoutineHistory.readUnseen(.init(failed: 0, ended: 51)) { cursor in
      if cursor == nil { return RunPage(runs: first, older: 71) }
      events[waiting.id] = waiting
      return RunPage(runs: [last], older: nil)
    } publish: { page in
      shown.append(RoutineHistory.pageForDisplay(page, keeping: nil, newestReadID: nil, events: events))
      return true
    }
    #expect(result == .complete)
    #expect(shown.first?.runs == first)
    #expect(shown.last?.runs == [waiting] + first + [last])
  }

  @Test func laterPagesUseTheLiveStatusOfAnAlreadyReadRun() {
    let running = run("120", .running, 120)
    let waiting = run("120", .waiting, 120)
    let earlier = run("70", .succeeded, 70)
    let page = RunPage(runs: [running, earlier], older: 70)
    let shown = RoutineHistory.pageForDisplay(page, keeping: nil, newestReadID: nil, events: [waiting.id: waiting])
    #expect(shown == RunPage(runs: [waiting, earlier], older: 70))
  }

  @Test func firstPageKeepsNewArrivalsButDoesNotPromoteOlderResults() {
    let latest = run("120", .succeeded, 120)
    let newer = run("121", .succeeded, 121)
    let active = run("119", .waiting, 119)
    let older = run("20", .failed, 20)
    let page = RunPage(runs: [latest], older: 120)
    let shown = RoutineHistory.pageForDisplay(
      page, keeping: nil, newestReadID: nil, events: [newer.id: newer, active.id: active, older.id: older])
    #expect(shown == RunPage(runs: [newer, active, latest], older: 120))
  }

  @Test func liveResultsDoNotAuthorizeAMark() async throws {
    let first = run("120", .succeeded, 120)
    let newer = run("121", .failed, 121)
    var shown: [RoutineRun] = []
    let result = try await RoutineHistory.readUnseen(.init(failed: 1, ended: 2)) { _ in
      RunPage(runs: [first], older: nil)
    } publish: { page in
      shown = RoutineHistory.pageForDisplay(page, keeping: nil, newestReadID: nil, events: [newer.id: newer]).runs
      return true
    }
    #expect(shown == [newer, first])
    #expect(result == .incomplete)
  }

  @Test func refreshedPagesReplaceDuplicatesAndAdvancePastTheCachedTail() {
    let earlier = run("earlier", .failed, 4)
    let first = run("first", .succeeded, 6)
    let second = run("second", .succeeded, 5)
    let cached = RunPage(runs: [second, earlier], older: 4)
    let partial = RoutineHistory.pageForDisplay(
      RunPage(runs: [first, second], older: 5), keeping: cached, newestReadID: second.id)
    #expect(partial == RunPage(runs: [first, second, earlier], older: 4))
    let next = RunPage(runs: [first, second, earlier, run("last", .succeeded, 3)], older: 3)
    #expect(RoutineHistory.pageForDisplay(next, keeping: partial, newestReadID: first.id) == next)
    let end = RunPage(runs: [first, second], older: nil)
    #expect(RoutineHistory.pageForDisplay(end, keeping: next, newestReadID: first.id) == end)
    let allLoaded = RunPage(runs: [second, earlier], older: nil)
    let refreshed = RoutineHistory.pageForDisplay(
      RunPage(runs: [first, second], older: 5), keeping: allLoaded, newestReadID: second.id)
    #expect(refreshed == RunPage(runs: [first, second, earlier], older: nil))
  }

  @Test(arguments: [true, false])
  func disconnectedPagesKeepTheFreshCursorEvenAfterALiveEvent(allLoaded: Bool) {
    let fresh = RunPage(runs: (31...80).reversed().map { run(String($0), .succeeded, Double($0)) }, older: 31)
    var cached = RunPage(
      runs: (1...20).reversed().map { run(String($0), .succeeded, Double($0)) }, older: allLoaded ? nil : 1)
    #expect(RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: "20") == fresh)
    cached.runs.insert(run("80", .running, 80), at: 0)
    #expect(RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: "20") == fresh)
  }

  @Test(arguments: [true, false])
  func eventAtThePageBoundaryCannotBridgeAGap(allLoaded: Bool) {
    let fresh = RunPage(runs: (31...80).reversed().map { run(String($0), .succeeded, Double($0)) }, older: 31)
    let paged = (1...20).reversed().map { run(String($0), .succeeded, Double($0)) }
    let cached = RunPage(runs: [run("31", .succeeded, 31)] + paged, older: allLoaded ? nil : 1)
    let shown = RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: "20")
    #expect(shown == fresh)
    #expect(shown.older == 31)
    #expect(RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: nil) == fresh)
    #expect(RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: "missing") == fresh)
  }

  @Test(arguments: [true, false])
  func pageReachingPastEventsKeepsThePagedTail(allLoaded: Bool) {
    let all = (1...60).reversed().map { run(String($0), .succeeded, Double($0)) }
    let cached = RunPage(runs: all, older: allLoaded ? nil : 1)
    let fresh = RunPage(runs: Array(all.prefix(50)), older: 11)
    let shown = RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: "50")
    #expect(shown == cached)
  }

  @Test(arguments: [RunStatus.queued, .starting, .running, .waiting])
  func activeTailNeedsAFreshPageUnlessAnEventEndedTheRun(status: RunStatus) {
    let skipped = run("2", .skipped, 2)
    let cached = RunPage(runs: [skipped, run("1", status, 1)], older: nil)
    let fresh = RunPage(runs: page(3...51, older: 3).runs + [skipped], older: 2)
    let shown = RoutineHistory.pageForDisplay(fresh, keeping: cached, newestReadID: skipped.id)
    #expect(shown == fresh)
    #expect(shown.older == 2)

    let ended = run("1", .succeeded, 1)
    let joined = RoutineHistory.pageForDisplay(
      fresh, keeping: cached, newestReadID: skipped.id, events: [ended.id: ended])
    #expect(joined == RunPage(runs: fresh.runs + [ended], older: nil))
  }

  @Test(arguments: [true, false])
  func laterPageJoinsOnlyTheTailAfterItsOldestRun(allLoaded: Bool) async throws {
    let newest = run("80", .succeeded, 80)
    let first = RunPage(runs: [newest, run("31", .succeeded, 31)], older: 31)
    let boundary = run("20", .failed, 20)
    let next = RunPage(runs: [run("30", .succeeded, 30), boundary], older: 20)
    let tail = run("19", .succeeded, 19)
    let cached = RunPage(
      runs: [newest, run("superseded", .failed, 25), run("20", .running, 20), tail],
      older: allLoaded ? nil : 19)
    var shown: [RunPage] = []
    let result = try await RoutineHistory.readUnseen(.init(failed: 1, ended: 4)) { cursor in
      cursor == nil ? first : next
    } publish: { page in
      shown.append(RoutineHistory.pageForDisplay(page, keeping: cached, newestReadID: boundary.id))
      return true
    }
    #expect(result == .complete)
    let joined = RunPage(runs: first.runs + next.runs + [tail], older: cached.older)
    #expect(shown == [first, joined])
  }

  @Test(arguments: [true, false], [true, false])
  func returningFromAllRunsKeepsBothPages(earlierFirst: Bool, atEnd: Bool) {
    var reads = RoutineHistory.Reads()
    let first = page(51...100, older: 51)
    let earlier = atEnd ? page(1...50, older: nil) : page(11...50, older: 11)
    let initial = reads.begin(keeping: nil)
    var shown = reads.publish(first, for: initial)
    reads.end(initial)

    let refresh = reads.begin(keeping: shown)
    var fresh = first
    fresh.runs[0].seen = true
    if earlierFirst {
      shown = reads.appendEarlier(earlier, before: 51, to: shown)
      #expect(shown == RunPage(runs: first.runs + earlier.runs, older: earlier.older))
    }
    let waiting = run("101", .waiting, 101)
    reads.record(waiting)
    shown = reads.publish(fresh, for: refresh)
    reads.end(refresh)
    if !earlierFirst {
      shown = reads.appendEarlier(earlier, before: 51, to: shown)
    }
    #expect(shown == RunPage(runs: [waiting] + fresh.runs + earlier.runs, older: earlier.older))
  }

  @Test func earlierPageRestoresAnUpdatedRunToItsPagedPosition() {
    var reads = RoutineHistory.Reads()
    let first = page(51...100, older: 51)
    let initial = reads.begin(keeping: nil)
    var shown = reads.publish(first, for: initial)
    reads.end(initial)

    // The host cleared the session after preparing the older page.
    var earlier = page(1...50, older: nil)
    earlier.runs[0].sessionId = "removed"
    let cleared = run("50", .succeeded, 50)
    shown?.runs.insert(cleared, at: 0)
    let returning = reads.begin(keeping: shown)
    shown = reads.appendEarlier(earlier, before: 51, to: shown)
    let expected = page(1...100, older: nil)
    #expect(shown == expected)
    #expect(shown?.runs.filter { $0.id == "50" } == [cleared])

    shown = reads.publish(first, for: returning)
    reads.end(returning)
    #expect(shown == expected)
    let refresh = reads.begin(keeping: shown)
    let refreshed = reads.publish(first, for: refresh)
    #expect(refreshed == expected)
  }

  @Test func secondPageCanStillJoinASnapshotWithTheOriginalCursor() {
    var reads = RoutineHistory.Reads()
    let initial = reads.begin(keeping: nil)
    let cached = reads.publish(page(51...100, older: 51), for: initial)
    reads.end(initial)

    let refresh = reads.begin(keeping: cached)
    let first = page(131...180, older: 131)
    let shown = reads.publish(first, for: refresh)
    #expect(shown == first)
    let other = reads.begin(keeping: shown)
    // The old cursor still matches the first refresh's snapshot, but neither
    // the visible page nor the snapshot taken by the second refresh.
    let replacement = reads.appendEarlier(page(1...50, older: nil), before: 51, to: shown)
    #expect(replacement == nil)
    let joined = reads.publish(page(81...180, older: 81), for: refresh)
    #expect(joined == page(1...180, older: nil))
    let unchanged = reads.publish(first, for: other)
    #expect(unchanged == first)
  }

  @Test(arguments: [true, false])
  func latestPublishedRefreshWinsEvenAfterItEnds(newerFirst: Bool) async throws {
    var reads = RoutineHistory.Reads()
    let a = reads.begin(keeping: nil)
    let b = reads.begin(keeping: nil)
    let old = page(51...100, older: 51)
    let new = page(52...101, older: 52)
    var shown: RunPage?
    var remembered: [RoutineRun] = []
    if newerFirst {
      shown = reads.publish(new, for: b)
      reads.end(b)
    }
    let result = try await RoutineHistory.readUnseen(.init(failed: 0, ended: 50)) { _ in
      old
    } publish: { page in
      guard let accepted = reads.publish(page, for: a) else { return false }
      shown = accepted
      remembered = page.runs
      return true
    }
    reads.end(a)
    #expect(result == (newerFirst ? .superseded : .complete))
    #expect(remembered == (newerFirst ? [] : old.runs))
    if !newerFirst {
      #expect(shown == old)
      shown = reads.publish(new, for: b)
      reads.end(b)
    }
    #expect(shown == new)
    // A stale reply must not change the newest paged ID used for the next join.
    let next = reads.begin(keeping: shown)
    let joined = reads.publish(page(101...102, older: 101), for: next)
    #expect(joined == page(52...102, older: 52))
  }

  @Test func supersededSecondPageNeedsAFreshReadEvenWithTheSameUnseenCount() async throws {
    var reads = RoutineHistory.Reads()
    let a = reads.begin(keeping: nil)
    let first = page(51...100, older: 51)
    let new = page(52...101, older: 52)
    var shown: RunPage?
    var remembered: [RunPage] = []
    let unseen = Routine.Unseen(failed: 0, ended: 100)
    let result = try await RoutineHistory.readUnseen(unseen) { cursor in
      if cursor == nil { return first }
      let b = reads.begin(keeping: shown)
      shown = reads.publish(new, for: b)
      reads.end(b)
      return page(1...50, older: nil)
    } publish: { page in
      guard let accepted = reads.publish(page, for: a) else { return false }
      shown = accepted
      remembered.append(page)
      return true
    }
    reads.end(a)
    #expect(result == .superseded)
    #expect(remembered == [first])
    #expect(shown == page(51...101, older: 51))

    let retry = reads.begin(keeping: shown)
    let retried = try await RoutineHistory.readUnseen(unseen) { cursor in
      cursor == nil ? new : page(2...51, older: 2)
    } publish: { page in
      guard let accepted = reads.publish(page, for: retry) else { return false }
      shown = accepted
      return true
    }
    #expect(retried == .complete)
    #expect(shown == page(2...101, older: 2))
  }

  @Test(arguments: [true, false])
  func unpublishedRefreshDoesNotBlockAnEarlierRead(cancelled: Bool) async throws {
    struct Offline: Error {}
    var reads = RoutineHistory.Reads()
    let a = reads.begin(keeping: nil)
    let b = reads.begin(keeping: nil)
    let failed = try? await RoutineHistory.readUnseen(.init(failed: 0, ended: 1)) { _ in
      if cancelled { throw CancellationError() }
      throw Offline()
    } publish: { page in
      reads.publish(page, for: b) != nil
    }
    reads.end(b)
    #expect(failed == nil)
    #expect(!reads.isSuperseded(a))
    let first = page(51...100, older: 51)
    var shown: RunPage?
    let result = try await RoutineHistory.readUnseen(.init(failed: 0, ended: 50)) { _ in
      first
    } publish: { page in
      shown = reads.publish(page, for: a)
      return shown != nil
    }
    #expect(result == .complete)
    #expect(shown == first)
  }

  @Test func missingOrRepeatedUnseenIDsDoNotAuthorizeAMark() async throws {
    let first = run("first", .failed, 1)
    let result = try await RoutineHistory.readUnseen(.init(failed: 2, ended: 2)) { cursor in
      RunPage(runs: [first], older: 1)
    } publish: { _ in
      true
    }
    #expect(result == .incomplete)
    let missing = try await RoutineHistory.readUnseen(.init(failed: 2, ended: 2)) { _ in
      RunPage(runs: [first], older: nil)
    } publish: { _ in
      true
    }
    #expect(missing == .incomplete)
  }

  @Test func skipsNeitherBreakNorExtendAFailureStreak() {
    let skipped = run("skipped", .skipped, 8, count: 4)
    let history = RoutineHistory([
      skipped, run("last", .timedOut, 7), run("missed", .skipped, 6),
      run("first", .failed, 5), run("ok", .succeeded, 4), run("old", .failed, 3),
    ])
    #expect(history.latestFinished == "last")
    #expect(history.consecutiveFailures == 2)
    #expect(history.skipped == 5)
    #expect(RoutineHistory([skipped]).latestFinished == nil)
    #expect(RoutineHistory([skipped]).consecutiveFailures == 0)
  }

  @Test func activeAndLastRunMayReferToTheSameRun() {
    let active = run("one", .waiting, 5)
    let previous = run("two", .succeeded, 2)
    let history = RoutineHistory([active, run("one", .running, 5), previous, previous])
    #expect(history.days.flatMap(\.runs) == [active, previous])
    #expect(history.total == 1)
  }
}
