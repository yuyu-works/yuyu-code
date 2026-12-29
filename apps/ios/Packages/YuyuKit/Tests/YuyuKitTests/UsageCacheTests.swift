import Foundation
import Testing

@testable import YuyuKit

struct UsageCacheTests {
  private let date = Date(timeIntervalSince1970: 1_800_000_000)

  private func page() -> UsagePage {
    let calendar = UsageCalendar()
    let today = calendar.day(of: date.timeIntervalSince1970 * 1000)
    let range = calendar.range(.days(7), today: today, first: nil)
    let starts = calendar.dayStarts(range)
    var parts = TokenParts()
    parts.input = 17
    parts.requests = 1
    parts.cost = 0.5
    parts.currencies = [UsageCurrencyParts(currency: "EUR", parts: parts)]
    let summary = UsageSummary(
      days: [
        DayUsage(day: 6, agentId: "private-agent", parts: parts),
        DayUsage(day: 6, agentId: "private-second", parts: parts),
      ],
      models: [ModelUsage(agentId: "private-agent", model: "private-model", parts: parts)],
      projects: [ProjectUsage(agentId: "private-agent", project: "/private-path", scratch: false, parts: parts)],
      sources: ["private-agent": .log], first: today, agents: ["private-agent"], pricesAsOf: "private-price")
    return UsagePage(
      calendar: calendar, today: today, starts: starts, range: range, summary: summary, hours: nil, clock: range)
  }

  @Test func relaunchRestoresOnlyDailyFiguresForTheSameComputerAndAccount() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    let access = cache.usage(on: "private-host", accountId: "private-user")
    access.save(page(), at: date)
    cache.waitForQueue()
    let raw = try String(contentsOf: access.file, encoding: .utf8)
    #expect(!raw.contains("private-"))
    #expect(!access.file.path.contains("private-"))
    let reopened = DeviceCache(folder: folder)
    let restored = await reopened.usage(on: "private-host", accountId: "private-user").load()
    let saved = try #require(restored)
    #expect(saved.readAt == date)
    let shown = saved.page(for: .days(7))
    #expect(shown.days(agent: nil).last?.total == 34)
    #expect(shown.summary.days.first?.parts.selectingCost("EUR").cost == 1)
    #expect(shown.summary.models.isEmpty && shown.summary.projects.isEmpty && shown.summary.agents.isEmpty)
    #expect(await reopened.usage(on: "another", accountId: "private-user").load() == nil)
    #expect(await reopened.usage(on: "private-host", accountId: "another").load() == nil)
    let slots = ["first", "slow"].map { UsageHostSlot(id: $0, isConnected: true) }
    let partial = UsagePageMerge.merge(hosts: slots, pages: ["first": shown], statuses: [:], latest: "first")
    #expect(partial.page?.days(agent: nil).last?.total == 34)
  }

  @Test func dailyTotalsDoNotWaitForTheOtherHourlyChart() {
    let daily = page()
    var complete = daily
    complete.hours = .init(starts: daily.starts, summary: daily.summary)
    let hosts = ["a", "b"].map { UsageHostSlot(id: $0, isConnected: true) }
    for latest in ["a", "b"] {
      let partial = UsagePageMerge.merge(
        hosts: hosts, pages: ["a": complete, "b": daily], statuses: [:], latest: latest)
      #expect(partial.page?.days(agent: nil).last?.total == 68)
      #expect(partial.page?.hours == nil)
    }
    let both = UsagePageMerge.merge(
      hosts: hosts, pages: ["a": complete, "b": complete], statuses: [:], latest: "b")
    #expect(both.page?.hourTotals(agent: nil)?.last?.total == 68)
  }

  @Test func anUnknownOrBrokenUsageFileIsAMiss() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    let access = cache.usage(on: "host", accountId: nil)
    access.save(page(), at: date)
    cache.waitForQueue()
    var object = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: access.file)) as? [String: Any])
    object["version"] = 999
    try JSONSerialization.data(withJSONObject: object).write(to: access.file)
    #expect(await access.load() == nil)
    try Data("{".utf8).write(to: access.file)
    #expect(await access.load() == nil)
  }

  @Test func clearingUsageRejectsLateAnswersWithoutDroppingOtherComputers() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    let a = cache.usage(on: "a", accountId: nil)
    let b = cache.usage(on: "b", accountId: nil)
    a.save(page(), at: date)
    b.save(page(), at: date)
    cache.waitForQueue()
    cache.remove("a")
    a.save(page(), at: date)
    #expect(await cache.usage(on: "a", accountId: nil).load() == nil)
    #expect(await b.load() != nil)
    cache.removeUsage(on: "b")
    b.save(page(), at: date)
    let beforeSignOut = cache.usage(on: "b", accountId: nil)
    #expect(await beforeSignOut.load() == nil)
    beforeSignOut.save(page(), at: date)
    #expect(await beforeSignOut.load() != nil)
    cache.removeUsage()
    beforeSignOut.save(page(), at: date)
    let current = cache.usage(on: "b", accountId: nil)
    #expect(await current.load() == nil)
    current.save(page(), at: date)
    cache.removeAll()
    current.save(page(), at: date)
    #expect(await cache.usage(on: "b", accountId: nil).load() == nil)
  }
}
