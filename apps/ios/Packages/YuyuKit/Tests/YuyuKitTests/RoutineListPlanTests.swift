import Foundation
import Testing
import YuyuKit

@Suite struct RoutineListPlanTests {
  private typealias Plan = RoutineListPlan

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
