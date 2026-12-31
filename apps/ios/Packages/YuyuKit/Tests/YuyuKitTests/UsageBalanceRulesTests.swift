import Foundation
import Testing

@testable import YuyuKit

@Suite struct UsageBalanceRulesTests {
  private struct Fixture: Decodable {
    let balances: [BalanceCase]
    let balancePages: [PageCase]
    let secondTab: [TabCase]
    let colors: [ColorCase]

    static func load() throws -> Self {
      let url = try #require(
        Bundle.module.url(forResource: "usage-page-cases", withExtension: "json", subdirectory: "Resources"))
      return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }
  }

  private struct BalanceCase: Decodable {
    let name: String
    let provider: UsagePageRules.Provider
    let want: UsagePageRules.Money
  }

  private struct PageCase: Decodable {
    let name: String
    let providers: [UsagePageRules.Provider]
    let want: UsagePageRules.BalancePage
  }

  private struct TabCase: Decodable {
    let last: String
    let plans: Int?
    let providers: Int
    let want: String
  }

  private struct ColorCase: Decodable {
    let seen: [String]
    let want: [UsagePageRules.Series]
  }

  @Test func providerBalances() throws {
    let cases = try Fixture.load().balances
    #expect(cases.count == 25)
    for item in cases {
      #expect(UsagePageRules.money(item.provider) == item.want, "\(item.name)")
    }
  }

  @Test func balanceTitlesAndProviderOrder() throws {
    let cases = try Fixture.load().balancePages
    #expect(cases.count == 12)
    for item in cases {
      #expect(UsagePageRules.balancePage(item.providers) == item.want, "\(item.name)")
    }
  }

  @Test func secondTabWhileLoadingAndAfterReadingAccounts() throws {
    let cases = try Fixture.load().secondTab
    #expect(cases.count == 6)
    for item in cases {
      let tab = UsagePageRules.second(plans: item.plans, providers: item.providers, last: item.last)
      #expect(
        tab == item.want, "Plans \(String(describing: item.plans)), providers \(item.providers), last \(item.last)")
    }
  }

  @Test func chartSeriesKeepTheirAgentsAndColors() throws {
    let cases = try Fixture.load().colors
    #expect(cases.count == 6)
    for item in cases {
      #expect(UsagePageRules.series(item.seen) == item.want, "Agents \(item.seen)")
    }
  }

  @Test func olderHostsNeedNoCapOrDashboardFields() throws {
    let decoder = JSONDecoder()
    let old = try decoder.decode(
      HostProviderBalance.self, from: Data(#"{"total":12,"currency":"CNY","fetchedAt":1200}"#.utf8))
    #expect(old.total == 12)
    #expect(old.limit == nil)
    #expect(old.unlimited == nil)
    let preset = try decoder.decode(
      ProviderPreset.self, from: Data(#"{"id":"demo","name":"Demo","keyUrl":"https://example.com/keys"}"#.utf8))
    #expect(preset.dashboardUrl == nil)
    let current = try decoder.decode(
      ProviderPreset.self, from: Data(#"{"id":"demo","name":"Demo","dashboardUrl":"https://example.com/billing"}"#.utf8)
    )
    #expect(current.dashboardUrl == "https://example.com/billing")
  }
}
