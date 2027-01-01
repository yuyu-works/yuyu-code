import Foundation
import Testing
@testable import YuyuKit

@Suite struct UsagePageRulesTests {
  private typealias Rules = UsagePageRules

  private struct Fixture: Decodable {
    let now: Double
    let offset: Int
    let accounts: [AccountCase]
    let titles: [TitleCase]
    let orders: [OrderCase]
    let agents: [AgentCase]
    let steps: [StepCase]
    let fits: [FitCase]
    let resetSlots: [ResetSlotCase]
    let resetRows: [ResetRowsCase]
    let dueSlots: [DueSlotCase]
  }

  private let fixture: Fixture
  private let calendar: Calendar

  init() throws {
    let url = try #require(
      Bundle.module.url(forResource: "usage-page-cases", withExtension: "json", subdirectory: "Resources"))
    let cases = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: cases.offset * 60))
    self.calendar = calendar
    self.fixture = cases
  }

  private struct AccountCase: Decodable {
    let name: String
    let account: Rules.Account
    let want: Expected

    struct Expected: Decodable {
      let kind: String
      let cell: Cell
      let rings: Rules.Rings
      let line: Rules.Line
      let back: Double?
    }

    enum Cell: Decodable, Equatable {
      case shade(Int)
      case kind(String)

      init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let shade = try? value.decode(Int.self) {
          self = .shade(shade)
        } else {
          self = .kind(try value.decode(String.self))
        }
      }
    }
  }

  @Test func accountCards() {
    #expect(fixture.accounts.count == 31)
    for item in fixture.accounts {
      let account = item.account
      let cell: AccountCase.Cell = account.kind == "ok" ? .shade(account.shade) : .kind(account.kind)
      #expect(account.kind == item.want.kind, "\(item.name)")
      #expect(cell == item.want.cell, "\(item.name)")
      #expect(account.rings == item.want.rings, "\(item.name)")
      #expect(account.line == item.want.line, "\(item.name)")
      #expect(account.back == item.want.back, "\(item.name)")
    }
  }

  private func twoWindows(short: Int, week: Int, prediction: Double? = nil) -> Rules.Account {
    let windows = [
      Rules.Window(name: "5h", minutes: 300, percent: short, reached: short == 100,
        covered: false, money: false, resetsAt: 500, runsOutAt: nil),
      Rules.Window(name: "7d", minutes: 10080, percent: week, reached: week == 100,
        covered: false, money: false, resetsAt: 700, runsOutAt: prediction),
    ]
    return Rules.Account(id: "one", agent: "agent", state: "ready", attention: nil, days: nil,
      groups: [.init(kind: "plan", name: nil, windows: windows)])
  }

  @Test func lastResetDeterminesTheDisplayedWindow() {
    let account = twoWindows(short: 100, week: 100)
    #expect(account.lineWindow?.name == "7d")
    #expect(account.lineWindow?.resetsAt == account.line.at)
    #expect(account.line.at == 700)
  }

  @Test func firstPredictionDeterminesTheDisplayedWindow() {
    let account = twoWindows(short: 80, week: 74, prediction: 400)
    #expect(account.lineWindow?.name == "7d")
    #expect(account.lineWindow?.percent == 74)
    #expect(account.lineWindow?.runsOutAt == account.line.at)
    #expect(account.line.at == 400)
  }

  @Test func dailyCostBarsRequireOneCurrencyAndAFullMonth() {
    var days = (0..<30).map { DayTotal(day: Double($0)) }
    days[7].parts.cost = 5
    days[29].parts.cost = 9
    let totals = days.reduce(into: TokenParts()) { $0.add($1.parts) }.pricedCurrencies
    let bars = Rules.dailyCosts(days, totals: totals)
    #expect(bars.count == 30)
    #expect(bars.first == 0)
    #expect(bars.dropFirst(7).first == 5)
    #expect(bars.last == 9)
    #expect(Rules.dailyCosts(Array(days.dropFirst()), totals: totals).isEmpty)
    let other = UsageCurrencyParts(currency: "CNY", parts: days[7].parts)
    #expect(Rules.dailyCosts(days, totals: totals + [other]).isEmpty)
    #expect(Rules.dailyCosts(days, totals: []).isEmpty)
  }

  private struct TitleCase: Decodable {
    let name: String
    let accounts: [Rules.Account]
    let want: Expected

    struct Expected: Decodable {
      let big: Counts
      let small: Counts?
    }

    struct Counts: Decodable {
      let kind: String
      let count, stopped, login, soon: Int?
    }
  }

  @Test func tileCountsMatchAccountStates() {
    #expect(fixture.titles.count == 24)
    for item in fixture.titles {
      let counts = Rules.count(item.accounts)
      let attention = Rules.attention(item.accounts)
      let total = attention.stopped + attention.login + attention.soon
      let expected = item.want.big.kind == "need" ? item.want.big.count : 0
      #expect(total == expected, "\(item.name)")
      #expect(total == counts["need"], "\(item.name)")
      if item.want.big.kind == "usable" {
        let ready = counts["ok", default: 0] + counts["early", default: 0]
        #expect(ready == item.want.big.count, "\(item.name)")
      }
      guard let small = item.want.small else { continue }
      if small.kind == "need" {
        #expect(attention.stopped == small.stopped, "\(item.name)")
        #expect(attention.login == small.login, "\(item.name)")
        #expect(attention.soon == small.soon, "\(item.name)")
      } else if small.kind == "used" {
        #expect(counts["used"] == small.count, "\(item.name)")
      }
    }
  }

  private struct OrderCase: Decodable {
    let name: String
    let accounts: [Rules.Account]
    let want: Expected

    struct Expected: Decodable {
      let ids: [String]
      let count: [String: Int]
    }
  }

  @Test func orderAndCounts() {
    #expect(fixture.orders.count == 3)
    for item in fixture.orders {
      let ids = Rules.order(item.accounts).map(\.id)
      #expect(ids == item.want.ids, "\(item.name)")
      #expect(Rules.count(item.accounts) == item.want.count, "\(item.name)")
    }
  }

  private struct AgentCase: Decodable {
    let name: String
    let max: Int
    let accounts: [Rules.Account]
    let want: [Rules.Agent]
  }

  @Test func agentGroups() {
    #expect(fixture.agents.count == 5)
    for item in fixture.agents {
      #expect(Rules.agents(item.accounts, max: item.max) == item.want, "\(item.name)")
    }
  }

  private struct StepCase: Decodable {
    let percent: Int?
    let want: Int
  }

  @Test func cellShades() {
    #expect(fixture.steps.count == 11)
    for item in fixture.steps {
      #expect(Rules.step(item.percent) == item.want, "Percent \(String(describing: item.percent))")
    }
  }

  private struct FitCase: Decodable {
    let name: String
    let counts: [Int]
    let width, height, from, min, between: Int
    let want: Rules.Fit?
  }

  @Test func gridFit() {
    #expect(fixture.fits.count == 9)
    for item in fixture.fits {
      let fit = Rules.fit(
        item.counts, width: item.width, height: item.height, from: item.from, min: item.min, between: item.between)
      #expect(fit == item.want, "\(item.name)")
    }
  }

  private struct ResetSlotCase: Decodable {
    let name: String
    let now: Double
    let at: Double?
    let want: Int
  }

  @Test func resetTimes() {
    #expect(fixture.resetSlots.count == 13)
    for item in fixture.resetSlots {
      #expect(Rules.resetSlot(item.at, now: item.now, calendar: calendar) == item.want, "\(item.name)")
    }
  }

  private struct ResetRowsCase: Decodable {
    let name: String
    let accounts: [Rules.Account]
    let want: [Rules.ResetRow]
  }

  @Test func resetRowsByAgent() {
    #expect(fixture.resetRows.count == 2)
    for item in fixture.resetRows {
      let rows = Rules.resetRows(item.accounts, now: fixture.now, calendar: calendar)
      #expect(rows == item.want, "\(item.name)")
    }
  }

  private struct DueSlotCase: Decodable {
    let attention: String?
    let days: Int?
    let want: Int
  }

  @Test func subscriptionDates() {
    #expect(fixture.dueSlots.count == 11)
    for (index, item) in fixture.dueSlots.enumerated() {
      #expect(Rules.dueSlot(attention: item.attention, days: item.days) == item.want, "Due date case \(index)")
    }
  }
}
