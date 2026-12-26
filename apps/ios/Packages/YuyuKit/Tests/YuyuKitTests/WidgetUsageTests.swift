import Foundation
import Testing
import YuyuKit

struct WidgetUsageTests {
  private func calendar(_ zone: String) throws -> UsageCalendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: zone))
    return UsageCalendar(calendar)
  }

  private func row(_ day: Int, _ tokens: Int, euro: Bool = false) -> DayUsage {
    var parts = TokenParts()
    parts.input = tokens
    parts.cost = Double(tokens) / 100
    if euro { parts.currencies = [UsageCurrencyParts(currency: "EUR", parts: parts)] }
    return DayUsage(day: day, agentId: euro ? "b" : "a", parts: parts)
  }

  private func snapshot(_ usage: WidgetUsage) throws -> UsageSnapshot {
    var snapshot = UsageSnapshot()
    usage.apply(to: &snapshot, harness: { $0 }, name: { $0 }, other: "Other")
    return try JSONDecoder().decode(UsageSnapshot.self, from: JSONEncoder().encode(snapshot))
  }

  @Test(arguments: [
    ("Asia/Singapore", "2026-12-26T23:59:59+08:00", 24, "active"),
    ("Asia/Singapore", "2026-12-27T00:00:00+08:00", 24, "yesterday"),
    ("Asia/Singapore", "2026-12-27T01:11:00+08:00", 24, "active"),
    ("Asia/Singapore", "2026-12-27T01:11:00+08:00", 24, "empty"),
    ("America/Los_Angeles", "2026-03-08T04:11:00-07:00", 23, "active"),
    ("America/Los_Angeles", "2026-11-01T04:11:00-08:00", 25, "active"),
  ])
  func lastIntervalIsToday(zone: String, stamp: String, hours: Int, mode: String) throws {
    let calendar = try calendar(zone)
    let now = try #require(ISO8601DateFormatter().date(from: stamp))
    let today = calendar.calendar.startOfDay(for: now).timeIntervalSince1970 * 1000
    var usage = WidgetUsage(now: now, calendar: calendar)
    #expect(usage.starts.count == 31)
    #expect(usage.starts.first == usage.range.from)
    #expect(usage.range.from == calendar.add(days: -29, to: today))
    #expect(usage.starts.last == usage.range.to)
    #expect(usage.range.to == today + Double(hours * 3_600_000))
    #expect(usage.starts.dropLast().last == today)

    let active = mode == "active"
    let empty = mode == "empty"
    var first = empty ? [] : [row(0, 400), row(16, 30), row(28, 70)]
    if active { first.append(row(29, 100)) }
    usage.readings["one"] = (first, .now)
    usage.readings["two"] = (active ? [row(29, 200, euro: true)] : [], .now)
    let saved = try snapshot(usage)
    let spend = try #require(saved.spend)
    let bars = spend.days.map { $0.reduce(0, +) }
    #expect(spend.day == today)
    #expect(saved.spend(on: now, calendar: calendar) == spend)
    #expect(spend.today == (active ? 300 : 0))
    #expect(saved.todayTokens == spend.today)
    #expect(bars.count == 14)
    #expect(bars.first == (empty ? 0 : 30))
    #expect(bars.dropLast().last == (empty ? 0 : 70))
    #expect(bars.last == spend.today)
    let month = empty ? 0 : (active ? 800 : 500)
    #expect(spend.month == month)
    #expect(spend.todayCost == nil)
    #expect(spend.todayCosts?.map(\.currency) == (active ? ["USD", "EUR"] : nil))
    #expect(spend.todayCosts?.map(\.amount) == (active ? [1, 2] : nil))
    let amounts: [Double]? = empty ? nil : (active ? [6, 2] : [5])
    #expect(spend.monthCosts?.map(\.amount) == amounts)
  }

  @Test func readingsBelongToTheirQueryAcrossMidnightAndReconnect() throws {
    let calendar = try calendar("Asia/Singapore")
    let midnight = try #require(ISO8601DateFormatter().date(from: "2026-12-27T00:00:00+08:00"))
    var before = WidgetUsage(now: midnight.addingTimeInterval(-1), calendar: calendar)
    before.readings["one"] = ([row(29, 70)], .now)
    let cached = try snapshot(before)
    #expect(cached.spend(on: midnight, calendar: calendar) == nil)
    var after = WidgetUsage(now: midnight, calendar: calendar, previous: before)
    #expect(after.readings.isEmpty)
    #expect(try snapshot(after).spend == nil)
    after.readings["two"] = ([row(29, 200, euro: true)], .now)
    #expect(try snapshot(after).todayTokens == 200)
    var reconnected = WidgetUsage(now: midnight, calendar: calendar, previous: after)
    reconnected.readings["one"] = ([row(28, 70), row(29, 100)], .now)
    let refreshed = UsageSnapshot(hosts: [], previous: try snapshot(reconnected))
    #expect(refreshed.todayTokens == 300)
    #expect(refreshed.spend?.today == refreshed.todayTokens)
    let tokyo = try self.calendar("Asia/Tokyo")
    #expect(refreshed.spend(on: midnight, calendar: tokyo) == nil)
    let moved = WidgetUsage(now: midnight, calendar: tokyo, previous: reconnected)
    #expect(moved.readings.isEmpty)
  }

  @Test func singleCurrencyAndYesterdayOnly() throws {
    var usage = WidgetUsage()
    usage.readings["one"] = ([row(29, 100)], .now)
    let spend = try #require(try snapshot(usage).spend)
    #expect(spend.todayCost == 1)
    #expect(spend.todayCosts?.map(\.currency) == ["USD"])
    usage.readings["one"] = ([row(28, 70)], .now)
    let saved = try snapshot(usage)
    #expect(saved.todayTokens == 0)
    #expect(saved.spend?.todayCost == nil)
    #expect(saved.spend?.todayCosts == nil)
    #expect(saved.spend?.monthCost == 0.7)
  }
}
