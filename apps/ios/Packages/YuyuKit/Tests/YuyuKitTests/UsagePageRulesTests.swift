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

  private struct TitleCase: Decodable {
    let name: String
    let left: Bool
    let accounts: [Rules.Account]
    let want: Rules.Title
  }

  @Test func titles() {
    #expect(fixture.titles.count == 24)
    for item in fixture.titles {
      #expect(Rules.title(item.accounts, left: item.left) == item.want, "\(item.name)")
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
