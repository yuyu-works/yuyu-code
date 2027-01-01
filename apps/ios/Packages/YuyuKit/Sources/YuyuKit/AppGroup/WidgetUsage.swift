import Foundation

/// The local days requested from each computer for the Usage widget.
public struct WidgetUsage: Sendable {
  public let range: DayRange
  private let today: Double
  public let starts: [Double]
  public var readings: [String: (days: [DayUsage], at: ContinuousClock.Instant)] = [:]
  private var failures: [String: ContinuousClock.Instant] = [:]
  private var changed = false

  public init(now: Date = .now, calendar: UsageCalendar = UsageCalendar(), previous: Self? = nil) {
    today = calendar.day(of: now.timeIntervalSince1970 * 1000)
    range = calendar.range(.days(30), today: today, first: nil)
    starts = calendar.dayStarts(range)
    // Host day indexes are relative to the requested boundaries, even on a reconnect.
    if let previous, previous.starts == starts {
      readings = previous.readings
      failures = previous.failures
    }
  }

  public func lastAttempt(for id: String) -> ContinuousClock.Instant? {
    failures[id] ?? readings[id]?.at
  }

  public mutating func read(_ id: String, from client: HostClient) async {
    guard
      let summary = try? await client.usageSummary(dayStarts: starts, from: range.from, to: range.to, scope: .computer),
      // An unreadable usage database also returns an empty summary.
      summary.days.isEmpty ? (try? await client.usageStatus().unavailable) == false : true
    else {
      failures[id] = .now
      return
    }
    failures[id] = nil
    readings[id] = (summary.days, .now)
    changed = true
  }

  /// After a restart the saved total can outlive the readings that contributed to it.
  public func publication(connected: Set<String>) -> Self? {
    changed && connected.isSubset(of: readings.keys) ? self : nil
  }

  public func apply(
    to snapshot: inout UsageSnapshot, harness: (String) -> String, name: (String) -> String, other: String
  ) {
    guard !readings.isEmpty else { return }
    // The final boundary closes today's interval.
    let days = starts.count - 1
    let rows = readings.values.flatMap(\.days)
    func total(_ rows: [DayUsage]) -> (tokens: Int, cost: Double?, costs: [UsageSnapshot.Spend.CurrencyAmount]?) {
      let summed = rows.reduce(into: TokenParts()) { $0.add($1.parts) }
      let priced = summed.pricedCurrencies.compactMap { entry in
        entry.parts.cost.map { UsageSnapshot.Spend.CurrencyAmount(currency: entry.currency, amount: $0) }
      }
      let usdOnly = priced.count == 1 && priced[0].currency == "USD" ? priced[0].amount : nil
      return (summed.total, usdOnly, priced.isEmpty ? nil : priced)
    }
    let byAgent = Dictionary(grouping: rows) { harness($0.agentId) }
    let ranked = byAgent.map { ($0.key, total($0.value).tokens) }.sorted { $0.1 > $1.1 }.map(\.0)
    let shown = Array(ranked.prefix(ranked.count > 5 ? 4 : 5))
    let first = days - UsageSnapshot.Spend.shownDays
    let bars = (first..<days).map { day in
      let entries = rows.filter { $0.day == day }
      var parts = shown.map { agent in
        entries.filter { harness($0.agentId) == agent }.reduce(0) { $0 + $1.parts.total }
      }
      if ranked.count > 5 {
        parts.append(entries.filter { !shown.contains(harness($0.agentId)) }.reduce(0) { $0 + $1.parts.total })
      }
      return parts
    }
    let now = total(rows.filter { $0.day == days - 1 })
    let month = total(rows)
    snapshot.spend = UsageSnapshot.Spend(
      days: bars, agents: shown.map(name) + (ranked.count > 5 ? [other] : []),
      today: now.tokens, todayCost: now.cost, month: month.tokens, monthCost: month.cost, day: today,
      todayCosts: now.costs, monthCosts: month.costs)
    snapshot.todayTokens = now.tokens
  }
}
