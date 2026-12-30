import Foundation
import Testing
import YuyuKit

@Suite struct UsageCurrencyTests {
  @Test func usageSummariesDisambiguatePageCurrencies() throws {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let page = try String(contentsOf: root.appendingPathComponent("YuyuCode/Usage/UsageView.swift"), encoding: .utf8)
    for source in ["board.rows[model.group", "$0.currencyCosts", "quota.currencies", "board.allParts.pricedCurrencies"]
    {
      #expect(page.contains(source))
    }
    for name in ["UsageBoard", "UsageTrend", "StatsView", "QuotaView"] {
      let file = root.appendingPathComponent("YuyuCode/Usage/\(name).swift")
      let source = try String(contentsOf: file, encoding: .utf8)
      #expect(source.contains("currencySymbols"))
    }
  }

  @Test func onlyAmbiguousSymbolsAreQualifiedAcrossThePage() {
    let both = UsageCurrencySymbols(["USD", "CAD", "JPY", "CNY", "EUR"])
    for language in ["zh_CN", "en_US"] {
      let locale = Locale(identifier: language)
      for (code, sign) in ["USD": "US$", "CAD": "CA$", "CNY": "CN¥", "JPY": "JP¥"] {
        #expect(both.symbol(code, locale: locale) == sign)
        #expect(both.amount(12.5, code, digits: 2, locale: locale).contains(sign + "12.50"))
      }
      #expect(both.qualifiedSymbol("EUR") == nil)
      let separate = UsageCurrencySymbols(["CNY", "CNY", "USD"])
      for code in ["CNY", "USD"] {
        let original = 12.5.formatted(
          .currency(code: code).presentation(.narrow).precision(.fractionLength(2)).locale(locale))
        #expect(separate.amount(12.5, code, digits: 2, locale: locale) == original)
        #expect(UsageCurrencySymbols([code]).qualifiedSymbol(code) == nil)
      }
    }
  }

  @Test func preservesCurrencyBreakdownInFlattenedUsageRows() throws {
    let raw = """
      {"day":0,"agentId":"codex","input":30,"cost":2,
       "currencies":[{"currency":"USD","input":10,"cost":2},{"currency":"CNY","input":20,"cost":8}]}
      """
    let row = try JSONDecoder().decode(DayUsage.self, from: Data(raw.utf8))
    let encoded = try JSONEncoder().encode(row)
    #expect(String(decoding: encoded, as: UTF8.self).contains(#""currency":"CNY""#))
  }

  @Test func aggregatesAndChartsOnlyTheSelectedCurrency() throws {
    let raw = """
      {"days":[
        {"day":0,"agentId":"codex","input":30,"cost":99,
         "currencies":[{"currency":"USD","input":10,"cost":2},{"currency":"CNY","input":20,"cost":8}]},
        {"day":1,"agentId":"codex","input":5,"cost":3},
        {"day":2,"agentId":"codex","input":4,"unpricedTokens":4}
      ],"models":[],"projects":[],"sources":{},"agents":["codex"],"pricesAsOf":""}
      """
    let summary = try JSONDecoder().decode(UsageSummary.self, from: Data(raw.utf8))
    let totals = summary.currencyTotals(agent: nil).pricedCurrencies
    #expect(totals.map(\.currency) == ["USD", "CNY"])
    #expect(totals.map(\.parts.cost) == [5, 8])
    #expect(summary.days[1].parts.pricedCurrencies.map(\.currency) == ["USD"])
    #expect(summary.days[2].parts.pricedCurrencies.isEmpty)

    let calendar = UsageCalendar()
    let start = calendar.day(of: 1_781_654_400_000)
    let starts = (0...3).map { calendar.add(days: $0, to: start) }
    let range = DayRange(from: starts[0], to: starts[3])
    for (code, expected) in [("USD", [2.0, 3, 0]), ("CNY", [8.0, 0, 0])] {
      let days = calendar.dayTotals(summary.selectingCost(code), starts: starts, agent: nil)
      let trend = calendar.trend(days, range: range, metric: .cost)
      #expect(trend.bars.map { $0.byAgent.values.reduce(0, +) } == expected)
    }
  }
}
