import Foundation
import Testing

@testable import YuyuKit

@Suite struct UsageBalanceRulesTests {
  private struct Fixture: Decodable {
    let balances: [BalanceCase]
    let balancePages: [PageCase]
    let balanceAccounts: [AccountsCase]
    let secondTab: [TabCase]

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

  private struct AccountsCase: Decodable {
    struct Synced: Decodable {
      let host: String
      let online: Bool
      let provider: HostModelProvider
    }

    struct Added: Decodable, Equatable {
      let cards: [UsagePageRules.Money]
      let kind: String
      let sums: [UsagePageRules.Sum]
      let failed: Int
      let separate: Bool
    }

    let name: String
    let sources: [Synced]
    let want: Added
  }

  private struct TabCase: Decodable {
    let last: String
    let plans: Int?
    let providers: Int
    let want: String
  }

  @Test func uncappedNewAPIKeyStaysOutOfWallet() throws {
    let json = #"{"total":12,"currency":"CNY","fetchedAt":1200,"scope":"key"}"#
    let key = try JSONDecoder().decode(HostProviderBalance.self, from: Data(json.utf8))
    let provider = UsagePageRules.Provider(id: "key", local: false, reader: "new-api", balance: key)
    #expect(key.scope == "key")
    #expect(UsagePageRules.balancePage([provider]).title.sums == [.init(currency: "CNY", amount: 12)])
    let reading = UsagePageRules.money(provider)
    #expect(reading.left == 12 && reading.limit == nil && reading.amount == nil)
    let wallet = UsagePageRules.Provider(
      id: "wallet", local: false, reader: "deepseek", balance: HostProviderBalance(total: 30, currency: "CNY"))
    #expect(UsagePageRules.balancePage([provider, wallet]).title.sums?.first?.amount == 30)
  }

  @Test func failedRefreshDoesNotLookCurrent() throws {
    let stale = HostProviderBalance(total: 30, currency: "CNY", fetchedAt: 1200, error: "timeout")
    let provider = UsagePageRules.Provider(id: "demo", local: false, reader: "deepseek", balance: stale)
    let page = UsagePageRules.balancePage([provider])
    #expect(page.title.sums?.isEmpty != false)
    let reading = UsagePageRules.money(provider)
    #expect(reading.old == 30 && reading.at == 1200)
  }

  @Test func transportFailureKeepsTheOriginalReadingTime() {
    let original = HostProviderBalance(total: 30, currency: "CNY", fetchedAt: 1200)
    let timeout = HostProviderBalance(total: nil, currency: "CNY", fetchedAt: 1700, error: "timeout")
    for reply in [nil, timeout] {
      let stale = UsagePageRules.refreshedBalance(reply, previous: original)
      #expect(stale.error != nil && stale.total == 30 && stale.fetchedAt == 1200)
      #expect(UsagePageRules.refreshedBalance(original, previous: stale) == original)
    }
  }

  @Test func refreshFailureMessagesNameTheProviderInChinese() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let data = try Data(contentsOf: root.appendingPathComponent("YuyuCode/Resources/Yuyu.xcstrings"))
    let catalog = try JSONDecoder().decode(JSONValue.self, from: data)
    for (key, expected) in [
      ("Some balances couldn’t be refreshed", "部分余额未能刷新"),
      ("Couldn’t refresh balances for %@", "未能刷新 %@ 的余额"),
    ] {
      let labels = catalog["strings"]?[key]?["localizations"]
      #expect(labels?["zh-Hans"]?["stringUnit"]?["value"]?.stringValue == expected)
      #expect(labels?["en"]?["stringUnit"]?["value"]?.stringValue == key)
    }
  }

  @Test func failedBalanceSurvivesListsUntilNewReadingOrConfiguration() throws {
    let original = HostModelProvider(
      id: "a", name: "A", balanceSpec: ProviderBalanceSpec(reader: "deepseek"),
      balance: HostProviderBalance(total: 30, currency: "USD", fetchedAt: 1200))
    let other = HostModelProvider(id: "b", name: "B", balance: original.balance)
    var failures = UsageBalanceFailures()
    var stale = original
    let failed = UsagePageRules.refreshedBalance(nil, previous: original.balance)
    stale.balance = failed
    failures.record(failed, for: original.id)
    var providers = [stale]
    for _ in 0..<2 {
      providers = failures.applying(to: [other, original], replacing: providers)
      #expect(providers.first == other)
      let item = try #require(providers.last)
      let value = UsagePageRules.Provider(id: item.id, local: false, reader: "deepseek", balance: item.balance)
      let reading = UsagePageRules.money(value)
      #expect(reading.old == 30 && reading.at == 1200)
      #expect(UsagePageRules.balancePage([value]).title.sums == nil)
    }

    var checked = original
    checked.status.latencyMs = 77
    let unchanged = failures.applying(to: [checked], replacing: providers)
    #expect(unchanged.first?.balance?.error == failed.error)
    var reported = original
    reported.balance?.error = "timeout"
    let marked = failures.applying(to: [reported], replacing: unchanged)
    #expect(marked == [reported])

    var newer = original
    newer.balance?.fetchedAt = 1500
    var edited = original
    edited.key = ProviderKeySummary(set: true, last4: "4321")
    for loaded in [[newer], [edited], [other]] {
      var copy = failures
      let merged = copy.applying(to: loaded, replacing: providers)
      #expect(merged == loaded)
      let restored = copy.applying(to: [original], replacing: loaded)
      #expect(restored == [original])
    }
    let success = try #require(original.balance)
    failures.record(success, for: original.id)
    let retried = failures.applying(to: [original], replacing: providers)
    #expect(retried == [original])
  }

  @Test func singleProviderFailureReachesUsagePage() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let model = try String(contentsOf: root.appendingPathComponent("YuyuCode/Usage/UsageModel.swift"), encoding: .utf8)
    #expect(!model.contains("_ = try? await host.client.refreshProviderBalance"))
    #expect(model.contains("failedProviders"))
  }

  @Test func providerBalances() throws {
    let cases = try Fixture.load().balances
    #expect(cases.count == 25)
    for item in cases {
      let value = UsagePageRules.money(item.provider)
      #expect(value == item.want, "\(item.name)")
    }
  }

  @Test func balanceTitlesAndProviderOrder() throws {
    let cases = try Fixture.load().balancePages
    #expect(cases.count == 12)
    for item in cases {
      let page = UsagePageRules.balancePage(item.providers)
      #expect(page.needs == item.want.needs, "\(item.name)")
      #expect(page.order == item.want.order, "\(item.name)")
      #expect(page.title == item.want.title, "\(item.name)")
    }
  }

  @Test func balancesOfSeveralComputers() throws {
    let cases = try Fixture.load().balanceAccounts
    #expect(cases.count == 21)
    for item in cases {
      let sources = item.sources.map { row in
        UsageBalanceAccounts.Source(hostId: row.host, provider: row.provider, online: row.online, agents: [])
      }
      let result = UsageBalanceAccounts(sources)
      let title = result.page.title
      let sums = title.sums ?? []
      let cards = result.page.order.cards.compactMap { id in result.cards.first { $0.id == id }?.reading }
      let found = AccountsCase.Added(
        cards: cards, kind: result.hasSeparateBalances && sums.isEmpty ? "separate" : title.kind, sums: sums,
        failed: title.failed, separate: result.hasSeparateBalances)
      #expect(found == item.want, "\(item.name)")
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
