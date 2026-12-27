import Foundation
import Testing
import YuyuKit

@Suite struct RoutineHistoryTests {
  private func run(_ id: String, _ status: RunStatus, _ at: Double, count: Int = 1) -> RoutineRun {
    RoutineRun(
      id: id, routineId: "routine", trigger: .schedule, scheduledFor: at, count: count, status: status, seen: false)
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
    let complete = try? await RoutineHistory.readUnseen(.init(failed: 1, ended: 51)) { cursor in
      if cursor == nil && successfulPages > 0 { return RunPage(runs: first, older: 50) }
      if cursor == 50 && successfulPages > 1 { return RunPage(runs: [last], older: nil) }
      throw Offline()
    } publish: {
      shown = $0.runs
    }
    #expect((complete == true) == (successfulPages == 2))
    #expect(shown.count == [0, 50, 51][successfulPages])
  }

  @Test func missingOrRepeatedUnseenIDsDoNotAuthorizeAMark() async throws {
    let first = run("first", .failed, 1)
    let complete = try await RoutineHistory.readUnseen(.init(failed: 2, ended: 2)) { cursor in
      RunPage(runs: [first], older: 1)
    } publish: { _ in
    }
    #expect(!complete)
    let missing = try await RoutineHistory.readUnseen(.init(failed: 2, ended: 2)) { _ in
      RunPage(runs: [first], older: nil)
    } publish: { _ in
    }
    #expect(!missing)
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
