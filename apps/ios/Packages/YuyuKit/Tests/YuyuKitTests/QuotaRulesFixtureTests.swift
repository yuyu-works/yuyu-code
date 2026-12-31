import Foundation
import Testing
import YuyuKit

@Suite struct QuotaRulesFixtureTests {
  private struct Fixture: Decodable {
    let now: Double
    let windows: [WindowCase]
    let sorts: [SortCase]

    static func load() throws -> Self {
      let url = try #require(
        Bundle.module.url(forResource: "quota-rules-cases", withExtension: "json", subdirectory: "Resources"))
      return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }
  }

  private struct WindowCase: Decodable {
    let name: String
    let limit: PlanLimit
    let credits: Bool?
    let pack: Bool?
    let want: Expected

    struct Expected: Decodable {
      let percent: Int
      let reached: Bool
      let covered: Bool
      let tone: String
      let status: String
      let at: Double?
      let passed: Double?
      let timeMark: Bool
    }
  }

  @Test(arguments: 0..<32)
  func window(_ index: Int) throws {
    let fixture = try Fixture.load()
    try #require(fixture.windows.count == 32)
    let input = fixture.windows[index]
    let want = input.want
    let window = QuotaWindow(input.limit, credits: input.credits == true, now: fixture.now)
    #expect(window.percent == want.percent, "\(input.name)")
    #expect(window.reached == want.reached, "\(input.name)")
    #expect(window.covered == want.covered, "\(input.name)")

    let (status, at): (String, Double?)
    switch window.status {
    case .idle: (status, at) = ("idle", nil)
    case .covered(let credits):
      #expect(credits == (input.credits == true), "\(input.name)")
      (status, at) = ("covered", nil)
    case .amount(let amount):
      #expect(amount == input.limit.amount, "\(input.name)")
      (status, at) = ("amount", nil)
    case .back(let time): (status, at) = ("recover", time)
    case .runsOut(let time): (status, at) = ("paceOut", time)
    case .resets(let time): (status, at) = ("reset", time)
    case .none: (status, at) = ("none", nil)
    }
    #expect(status == want.status, "\(input.name)")
    if let expected = want.at {
      let actual = try #require(at, "\(input.name)")
      #expect(abs(actual - expected) < 0.001, "\(input.name)")
    } else {
      #expect(at == nil, "\(input.name)")
    }
    let passed = window.passed.map { ($0 * 10_000).rounded() / 10_000 }
    #expect(passed == want.passed, "\(input.name)")

    let tone = String(describing: window.tone)
    if input.pack == true {
      // Desktop distinguishes resource packs. iOS uses the general extra usage warning.
      #expect(want.tone == "bad")
      #expect(tone == "warn", "\(input.name)")
    } else {
      #expect(tone == want.tone, "\(input.name)")
    }
    if want.reached, want.passed != nil {
      // Desktop hides the elapsed marker on exhausted windows. iOS keeps it.
      #expect(!want.timeMark)
      #expect(window.showsTime, "\(input.name)")
    } else {
      #expect(window.showsTime == want.timeMark, "\(input.name)")
    }
  }

  private struct SortCase: Decodable {
    let name: String
    let accounts: [Account]
    let saved: [String]
    let want: [String: [String]]

    struct Account: Decodable {
      let key: String
      let name: String
      let tier: String?
      let state: String
      let attention: String?
      let expiresOn: String?
      let windows: [Window]

      struct Window: Decodable {
        let limit: PlanLimit
        let main: Bool
      }

      func card(now: Double) -> QuotaSort.Card {
        let risk: SubscriptionRisk =
          switch attention {
          case "stopped": .stopped
          case "login": .login
          case "soon": .soon
          default: .other
          }
        let groups = windows.map(\.limit).quotaGroups(now: now)
        let primary = windows.filter { $0.main && !$0.limit.isExtraUsage }.map(\.limit.window)
        #expect(Set(groups.sortWindows.map(\.id)) == Set(primary), "\(key)")
        return QuotaSort.Card(
          key: key, name: name, tier: tier ?? "", windows: groups.sortWindows,
          emptyRank: state == "failed" ? 0 : state == "notYet" ? 1 : 2,
          risk: risk, day: expiresOn)
      }
    }
  }

  @Test(arguments: 0..<5)
  func orders(_ index: Int) throws {
    let fixture = try Fixture.load()
    try #require(fixture.sorts.count == 5)
    let input = fixture.sorts[index]
    let cards = input.accounts.map { $0.card(now: fixture.now) }
    #expect(Set(input.want.keys) == Set(QuotaSort.allCases.map(\.rawValue)))
    for mode in QuotaSort.allCases {
      let expected = try #require(input.want[mode.rawValue])
      let actual = mode.order(cards, saved: input.saved, now: fixture.now)
      switch (index, mode) {
      case (0, .custom):
        // iOS includes subscription attention when ordering accounts outside the saved order.
        #expect(expected == ["g", "a", "b", "c", "f", "d", "e"])
        #expect(actual == ["g", "a", "f", "e", "d", "b", "c"])
      case (0, .expiry):
        // iOS also uses subscription attention to break ties between undated accounts.
        #expect(expected == ["f", "d", "b", "g", "a", "c", "e"])
        #expect(actual == ["f", "d", "b", "g", "a", "e", "c"])
      case (2, .reset):
        // iOS orders resets by the primary group. Desktop also considers model-specific windows.
        #expect(expected == ["side", "main", "money"])
        #expect(actual == ["main", "side", "money"])
      default:
        #expect(actual == expected, "\(input.name) \(mode)")
      }
    }
  }
}
