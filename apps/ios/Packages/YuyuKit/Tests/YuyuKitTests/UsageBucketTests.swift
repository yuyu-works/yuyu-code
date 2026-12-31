import Testing

@testable import YuyuKit

@Suite struct UsageBucketTests {
  private let day: Double = 86_400_000

  private func parts(input: Int = 0, read: Int = 0, write: Int = 0) -> TokenParts {
    var value = TokenParts()
    value.input = input
    value.cacheRead = read
    value.cacheWrite = write
    return value
  }

  private func total(_ index: Int, _ agents: [String: TokenParts]) -> DayTotal {
    var value = DayTotal(day: Double(index) * day)
    value.agentParts = agents
    value.byAgent = agents.mapValues(\.total)
    for parts in agents.values { value.parts.add(parts) }
    value.total = value.parts.total
    return value
  }

  @Test func cacheRateDistinguishesNoInputFromZeroHits() {
    var value = TokenParts()
    #expect(value.inputCacheShare == nil)
    value.output = 80
    value.reasoning = 20
    #expect(value.inputCacheShare == nil)
    value.input = 10
    #expect(value.inputCacheShare == 0)
    value.cacheRead = 60
    value.cacheWrite = 10
    #expect(value.inputCacheShare == 0.75)
    #expect(parts(read: 10).inputCacheShare == 1)
    #expect(parts(write: 10).inputCacheShare == 0)
  }

  @Test func dailyBucketsKeepGapsAndExcludeBothOutsideDays() {
    let bars = (1...3).map { TrendBar(from: Double($0) * day, to: Double($0 + 1) * day) }
    let days = [
      total(0, ["a": parts(input: 100)]),
      total(1, ["a": parts(read: 4)]),
      total(3, ["b": parts(input: 8)]),
      total(4, ["b": parts(read: 200)]),
    ]
    let buckets = UsageBucket.collect(bars, selected: days, wide: days)
    #expect(buckets.map(\.from) == bars.map(\.from))
    #expect(buckets.map(\.to) == bars.map(\.to))
    #expect(buckets.map(\.parts.total) == [4, 0, 8])
    #expect(buckets.map(\.parts.inputCacheShare) == [1, nil, 0])
    #expect(buckets.map(\.agents.isEmpty) == [false, true, false])
    #expect(buckets.map(\.legend.isEmpty) == [false, true, false])
  }

  @Test func weeklyRateUsesCombinedInputsAndKeepsCurrencySplits() throws {
    let bars = [TrendBar(from: 0, to: 7 * day), TrendBar(from: 7 * day, to: 14 * day)]
    var first = parts(read: 1)
    first.cost = 2
    var last = parts(input: 2, write: 1)
    last.cost = 9
    last.currencies = [UsageCurrencyParts(currency: "CNY", parts: last)]
    let days = [total(0, ["a": first]), total(6, ["a": last]), total(7, ["a": parts(read: 5)])]
    let buckets = UsageBucket.collect(bars, selected: days, wide: days)
    #expect(buckets.map(\.parts.inputCacheShare) == [0.25, 1])
    let week = try #require(buckets.first)
    #expect(week.agents["a"]?.inputCacheShare == 0.25)
    #expect(week.legend["a"]?.total == 4)
    #expect(week.parts.selectingCost("USD").cost == 2)
    #expect(week.parts.selectingCost("CNY").cost == 9)
  }

  @Test func filteringKeepsOtherAgentsInTheLegendEvenOnAnEmptySelectedDay() {
    let bars = [TrendBar(from: 0, to: day), TrendBar(from: day, to: 2 * day)]
    let first = parts(input: 2, read: 2)
    let other = parts(input: 10)
    let selected = [total(0, ["a": first]), total(1, [:])]
    let wide = [total(0, ["a": first, "b": other]), total(1, ["b": other])]
    let buckets = UsageBucket.collect(bars, selected: selected, wide: wide)
    #expect(buckets.map(\.parts.inputCacheShare) == [0.5, nil])
    #expect(buckets.map(\.agents) == [["a": first], [:]])
    #expect(buckets.map(\.legend) == [["a": first, "b": other], ["b": other]])
  }
}
