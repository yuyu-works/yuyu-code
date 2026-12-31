import Foundation
import Testing
import YuyuKit

@Suite struct RoutineListPlanTests {
  private typealias Plan = RoutineListPlan

  private static func repoFile(_ relative: String) throws -> String {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    return try String(contentsOf: iosRoot.appendingPathComponent(relative), encoding: .utf8)
  }

  @Test func routineCardsDefaultOnInDebugAndRelease() {
    #expect(Plan.cardsEnabled(isDebug: false))
    #expect(Plan.cardsEnabled(isDebug: false, arguments: ["-routineCards", "NO"]))
    #expect(Plan.cardsEnabled(isDebug: true))
    #expect(Plan.cardsEnabled(isDebug: true, arguments: ["-routineCards", "YES"]))
    #expect(Plan.cardsEnabled(isDebug: true, arguments: ["-routineCards"]))
    #expect(!Plan.cardsEnabled(isDebug: true, arguments: ["-routineCards", "NO"]))
    #expect(!Plan.cardsEnabled(isDebug: true, arguments: ["-routineCards", "YES", "-routineCards", "NO"]))
    #expect(Plan.cardsEnabled(isDebug: true, arguments: ["-routineCards", "NO", "-routineCards", "YES"]))
  }

  @Test func releaseBuildsUseNewRoutinePages() throws {
    let source = try Self.repoFile("YuyuCode/Routines/Cards/RoutineCards.swift")
    #expect(!source.contains("static let isOn = false"))
    #expect(source.contains("let isDebug = false"))
    #expect(
      source.contains("RoutineListPlan.cardsEnabled(isDebug: isDebug, arguments: ProcessInfo.processInfo.arguments)"))
    #expect(Plan.cardsEnabled(isDebug: false))
    for relative in [
      "YuyuCode/Bots/BotSettingsPages.swift",
      "YuyuCode/Main/MainView.swift",
      "YuyuCode/Routines/RoutinesGallery.swift",
    ] {
      let file = try Self.repoFile(relative)
      #expect(file.contains("RoutineCards.isOn"), "\(relative)")
    }
  }

  @Test func newRoutinesUseTheComputersClock() throws {
    let page = try Self.repoFile("YuyuCode/Routines/NewRoutinePage.swift")
    let editor = try Self.repoFile("YuyuCode/Routines/ScheduleEditor.swift")
    #expect(page.contains("ScheduleEditor(schedule: $schedule, clock: clock)"))
    #expect(page.contains("ScheduleNote(schedule: schedule, clock: clock,"))
    #expect(page.contains("clock.problem(schedule, now:"))
    for source in [page, editor] {
      #expect(!source.contains("schedule.problem(now:"))
      #expect(!source.contains("schedule.nextRuns("))
      #expect(!source.contains("Calendar.current"))
    }
  }

  @Test func libraryOpensTheCurrentRoutineListFromTheOverviewTabLayout() throws {
    let tabs = try Self.repoFile("YuyuCode/Main/RootTabs.swift")
    let library = try Self.repoFile("YuyuCode/Library/LibraryView.swift")
    let main = try Self.repoFile("YuyuCode/Main/MainView.swift")
    for prefix in ["Tab(value: Choice.section(", "tab("] {
      var cursor = tabs.startIndex
      for name in ["home", "inbox", "library", "computers"] {
        let range = try #require(tabs.range(of: "\(prefix).\(name))", range: cursor..<tabs.endIndex))
        cursor = range.upperBound
      }
      #expect(!tabs.contains("\(prefix).routines)"))
    }
    #expect(tabs.contains("OverviewTabRootView()"))
    #expect(tabs.contains("Tab(value: Choice.newSession"))
    #expect(library.contains("LibraryRoutines(hosts: hosts, project: scope.project)"))
    #expect(library.contains("DeskLink(Text(\"See all\")) { app.open(.routines(hostId: only)) }"))
    #expect(main.contains("if RoutineCards.isOn { RoutineCardList(hostId: hostId) }"))
  }

  @Test func owedOneTimeRoutineMapsToOwedListPlanState() throws {
    func makeRoutine(state: String = "on", enabled: Bool = true, waiting: JSONValue? = nil) throws -> Routine {
      var json: JSONObject = [
        "id": "r1", "name": "Once", "prompt": "Check", "agentId": "claude-code", "projectPath": .null,
        "options": [],
        "trigger": ["kind": "schedule", "schedule": ["kind": "once", "at": "2026-12-27T09:00"]],
        "scope": ["level": "read", "web": false], "timeLimitMinutes": 60, "enabled": .bool(enabled),
        "createdAt": 0, "updatedAt": 0, "checkedThrough": 0, "state": .string(state),
        "nextRunAt": .null, "pause": .null, "activeRun": .null, "lastRun": .null,
        "unseen": ["failed": 0, "ended": 0], "sessions": 0,
      ]
      if let waiting { json["waiting"] = waiting }
      return try JSONValue.object(json).decode(as: Routine.self)
    }

    #expect(Plan.State(routine: try makeRoutine(state: "paused", waiting: ["for": "plan_limit"])) == .owed)
    #expect(Plan.State(routine: try makeRoutine(state: "on", waiting: ["for": "overlap"])) == .owed)
    #expect(Plan.State(routine: try makeRoutine(state: "on", waiting: ["for": "bot_slots"])) == .owed)
    #expect(Plan.State(routine: try makeRoutine(state: "on", waiting: ["for": "bot_daily"])) == .owed)
    #expect(Plan.State(routine: try makeRoutine(state: "off", enabled: false, waiting: ["for": "plan_limit"])) == .off)
    #expect(Plan.State(routine: try makeRoutine(state: "paused", waiting: ["for": "future_reason"])) == .paused)
    #expect(Plan.State(routine: try makeRoutine(state: "paused")) == .paused)
    #expect(Plan.State(routine: try makeRoutine(state: "on")) == .on)
    #expect(Plan.State(routine: try makeRoutine(state: "off", enabled: false)) == .off)
    #expect(Plan.State(routine: try makeRoutine(state: "done", enabled: false)) == .done)
  }

  @Test func skippedOccurrencesDoNotCountOrEndAFailureStreak() {
    let first: [RunStatus] = [.failed, .skipped, .failed, .skipped]
    let newest = Plan.failureStreak(first)
    #expect(newest.count == 2)
    #expect(newest.needsEarlier)
    let older = Plan.failureStreak(first + [.skipped, .timedOut, .succeeded, .failed])
    #expect(older.count == 3)
    #expect(!older.needsEarlier)
  }

  @Test(arguments: [RunStatus.cancelled, .interrupted, .succeeded])
  func aFinishedRunWithoutFailureEndsTheStreak(_ end: RunStatus) {
    let streak = Plan.failureStreak([.failed, .skipped, end, .failed])
    #expect(streak.count == 1)
    #expect(!streak.needsEarlier)
  }

  @Test(arguments: [
    ("-42", "-42"), ("#2001", "#2001"), (">42", ">42"), ("*value", "*value"),
    ("C#", "C#"), ("end-", "end-"), ("end>", "end>"), ("end*", "end*"),
    ("  ## **Change** -42\nNext", "Change -42"), ("> - -42", "-42"),
    ("<!-- hidden -->\n\n* #2001\nignored", "#2001"), ("  \n\t", ""),
    ("####### value", "####### value"),
  ])
  func preservesResultText(_ input: String, _ expected: String) {
    #expect(Plan.firstLine(input) == expected)
  }

  private struct Example: Decodable {
    let name: String
    let now: Date
    let hosts: [Plan.Host]
    let routines: [Plan.Item]
    let want: Expected
  }

  private struct Expected: Decodable {
    struct Section: Decodable {
      let key: String
      let ids: [String]
    }

    struct Row: Decodable {
      let line: Plan.Line?
      let side: Plan.Side?
      let fresh: Int?
      let card: Plan.Card?
    }

    let on: Int
    let next: Date?
    let sections: [Section]
    let rows: [String: Row]
  }

  private func key(_ group: Plan.Group) -> String {
    switch group {
    case .needs: "needs"
    case .today: "today"
    case .tomorrow: "tomorrow"
    case .later: "later"
    case .off: "off"
    case .offline(let host): "offline:\(host)"
    }
  }

  @Test(arguments: 0..<26)
  func routineList(_ index: Int) throws {
    let url = try #require(
      Bundle.module.url(forResource: "routine-list-cases", withExtension: "json", subdirectory: "Resources"))
    let cases = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
    try #require(cases.count == 26)
    let zone = try #require(cases[index]["zone"] as? String)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: zone))
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.calendar = calendar
    format.timeZone = calendar.timeZone
    format.dateFormat = "yyyy-MM-dd'T'HH:mm"
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .formatted(format)
    let example = try decoder.decode(Example.self, from: JSONSerialization.data(withJSONObject: cases[index]))
    let plan = Plan(hosts: example.hosts, routines: example.routines, now: example.now, calendar: calendar)
    let want = example.want
    #expect(plan.on == want.on, "\(example.name)")
    #expect(plan.next == want.next, "\(example.name)")
    #expect(plan.sections.map { key($0.id) } == want.sections.map(\.key), "\(example.name)")
    #expect(plan.sections.map { $0.rows.map(\.id.routine) } == want.sections.map(\.ids), "\(example.name)")
    for row in plan.sections.flatMap(\.rows) {
      let expected = try #require(want.rows[row.id.routine])
      if let card = expected.card {
        #expect(row.content == .need(card), "\(example.name)")
      } else {
        let line = try #require(expected.line)
        let side = try #require(expected.side)
        let fresh = try #require(expected.fresh)
        #expect(row.content == .regular(line, side, fresh: fresh), "\(example.name)")
      }
    }
  }
}
