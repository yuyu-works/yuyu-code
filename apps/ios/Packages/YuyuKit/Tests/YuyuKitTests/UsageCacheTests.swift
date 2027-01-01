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

  @Test func offlineRangesUseCoveredDaysWithoutReusingBreakdownsOrExporting() throws {
    var month = page()
    let calendar = month.calendar
    month.range = calendar.range(.days(30), today: month.today, first: nil)
    month.starts = calendar.dayStarts(month.range)
    month.summary.days[0].day = 29
    month.summary.clock = [HourUsage(hour: 12, agentId: "private-agent", parts: month.summary.days[0].parts)]
    let week = try #require(month.offlineSlice(for: .days(7), today: month.today, calendar: calendar))
    #expect(week.range == calendar.range(.days(7), today: month.today, first: nil))
    #expect(week.days(agent: "private-agent").last?.total == 17)
    #expect(week.summary.models.isEmpty && week.summary.projects.isEmpty && week.summary.clock.isEmpty)
    #expect(!week.exportable)
    #expect(month.exportable && !month.summary.models.isEmpty)
    #expect(month.offlineSlice(for: .days(90), today: month.today, calendar: calendar) == nil)
    let tomorrow = calendar.add(days: 1, to: month.today)
    #expect(month.offlineSlice(for: .days(7), today: tomorrow, calendar: calendar) == nil)
    let disk = try #require(SavedUsageFigures(month, at: date).page(for: .days(30), today: month.today))
    #expect(disk.offlineSlice(for: .days(7), today: month.today, calendar: calendar) == nil)
    var other = month
    other.starts[26] += 3_600_000
    #expect(other.offlineSlice(for: .days(7), today: month.today, calendar: calendar) == nil)

    var complete = month
    complete.range = week.range
    complete.clock = week.clock
    let hosts = ["a", "b"].map { UsageHostSlot(id: $0, isConnected: false) }
    let merged = UsagePageMerge.merge(hosts: hosts, pages: ["a": complete, "b": week], statuses: [:], latest: nil)
    #expect(merged.page?.exportable == false)
    #expect(merged.page?.summary.models.isEmpty == true)
    #expect(merged.page?.summary.clock.isEmpty == true)
  }

  @Test func anOfflineCustomRangeCanUseCoveredLocalDaysAfterMidnight() throws {
    var local = Calendar(identifier: .gregorian)
    local.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let calendar = UsageCalendar(local)
    let last = try #require(local.date(from: DateComponents(year: 2026, month: 3, day: 12)))
    var saved = page()
    saved.calendar = calendar
    saved.today = last.timeIntervalSince1970 * 1000
    saved.range = calendar.range(.days(7), today: saved.today, first: nil)
    saved.clock = calendar.clockRange(saved.range)
    saved.starts = calendar.dayStarts(saved.range)
    saved.summary.first = saved.starts[0]
    saved.summary.days[0].day = 2

    // March 7–9 includes the 23-hour day. Only the first agent's usage falls in this range.
    let tomorrow = calendar.add(days: 1, to: saved.today)
    let choice = UsageRange.custom(from: saved.starts[1], to: saved.starts[3])
    let outside = UsageRange.custom(from: saved.starts[1], to: tomorrow)
    #expect(saved.offlineSlice(for: outside, today: tomorrow, calendar: calendar) == nil)
    local.timeZone = try #require(TimeZone(identifier: "America/Denver"))
    let moved = UsageCalendar(local)
    #expect(saved.offlineSlice(for: choice, today: moved.day(of: tomorrow), calendar: moved) == nil)

    let slice = try #require(saved.offlineSlice(for: choice, today: tomorrow, calendar: calendar))
    #expect(slice.today == tomorrow)
    #expect(slice.range == DayRange(from: saved.starts[1], to: saved.starts[4]))
    let figures = calendar.figures(slice.days(agent: nil), range: slice.range)
    #expect(figures.days == 3 && figures.tokens == 17)
    #expect(slice.summary.models.isEmpty && slice.summary.projects.isEmpty && !slice.exportable)
  }

  @Test func aFailedHourlyReadEndsTheWaitWithoutDroppingDailyTotals() throws {
    var today = page()
    today.range = today.calendar.range(.days(1), today: today.today, first: nil)
    #expect(today.offlineSlice(for: .days(7), today: today.today, calendar: today.calendar) == nil)
    let disk = try #require(SavedUsageFigures(today, at: date).page(for: .days(1), today: today.today))
    #expect(disk.needsHourlySummary && !disk.readingHours && !disk.exportable)
    var ready = today
    ready.hours = .init(starts: today.calendar.hourStarts(today.range), summary: today.summary)
    let hosts = ["a", "b"].map { UsageHostSlot(id: $0, isConnected: true) }
    for pending in [true, false] {
      today.readingHours = pending
      let result = UsagePageMerge.merge(hosts: hosts, pages: ["a": ready, "b": today], statuses: [:], latest: "a")
      let merged = try #require(result.page)
      #expect(merged.days(agent: nil).last?.total == 68)
      #expect(merged.needsHourlySummary && !merged.exportable)
      #expect(merged.readingHours == pending)
    }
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
    #expect(saved.page(for: .days(30), today: page().today) == nil)
    let shown = try #require(saved.page(for: .days(7), today: page().today))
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

  @Test func singleDayReservesOnlyBegunHoursForEveryFigure() throws {
    var today = page()
    today.range = today.calendar.range(.days(1), today: today.today, first: nil)
    let calendar = today.calendar
    let starts = calendar.hourStarts(today.range)
    let now = starts[10]
    let pending = try #require(today.figureBuckets(span: nil, now: now))
    #expect(today.needsHourlySummary && !today.exportable && today.chartClock.isEmpty)
    #expect(pending.begun == 11)
    #expect(pending.starts == starts)
    today.hours = .init(starts: starts, summary: today.summary)
    let ready = try #require(today.figureBuckets(span: nil, now: now))
    #expect(!today.needsHourlySummary && ready.begun == pending.begun)
    for metric in UsageMetric.allCases {
      let empty = calendar.hourBars(pending.totals, starts: pending.starts, metric: metric).filter { $0.from <= now }
      let bars = calendar.hourBars(ready.totals, starts: ready.starts, metric: metric).filter { $0.from <= now }
      #expect(empty.count == 11 && empty.allSatisfy { $0.total == 0 })
      #expect(empty.map(\.from) == bars.map(\.from))
      #expect(bars.contains { $0.total > 0 })
    }
  }

  @Test func planWindowKeepsItsOwnBuckets() {
    var today = page()
    today.range = today.calendar.range(.days(1), today: today.today, first: nil)
    let span = DayRange(from: today.today + 900_000, to: today.today + 3_600_000)
    #expect(today.figureBuckets(span: span, now: span.to) == nil)
    today.hours = .init(starts: [span.from, span.to], summary: today.summary)
    #expect(today.figureBuckets(span: span, now: span.to)?.starts == [span.from, span.to])
  }

  @Test func sevenDaysKeepDailyFigures() {
    let week = page()
    #expect(week.figureBuckets(span: nil, now: week.today) == nil)
    #expect(week.calendar.trend(week.days(agent: nil), range: week.range).bars.count == 7)
  }

  @Test func todayWaitsForHoursAndPreviewsCannotStandInForAnotherRange() throws {
    var today = page()
    let calendar = today.calendar
    today.range = calendar.range(.days(1), today: today.today, first: nil)
    today.clock = calendar.clockRange(today.range)
    today.summary.clock = [HourUsage(hour: 15, agentId: "private-agent", parts: today.summary.days[0].parts)]
    #expect(today.clock.from < today.range.from)
    #expect(today.needsHourlySummary)
    #expect(today.chartClock.isEmpty)
    let saved = SavedUsageFigures(today, at: date)
    let tomorrow = calendar.add(days: 1, to: today.today)
    #expect(saved.page(for: .days(1), today: tomorrow) == nil)
    #expect(saved.page(for: .days(7), today: today.today) == nil)
    #expect(saved.page(for: .all, today: today.today) == nil)
    var hourly = today.summary
    hourly.days = [DayUsage(day: 2, agentId: "private-agent", parts: today.summary.days[0].parts)]
    today.hours = .init(starts: calendar.hourStarts(today.range), summary: hourly)
    #expect(!today.needsHourlySummary)
    #expect(today.chartClock.map(\.hour) == [2])
    #expect(today.exportable)

    var recent = page()
    recent.summary.first = calendar.add(days: -730, to: recent.today)
    recent.range = calendar.range(.days(30), today: recent.today, first: recent.summary.first)
    recent.starts = calendar.dayStarts(calendar.heatmapRange(today: recent.today))
    let month = SavedUsageFigures(recent, at: date)
    #expect(month.page(for: .all, today: recent.today) == nil)
    #expect(month.page(for: .days(30), today: recent.today) != nil)
    recent.range = calendar.range(.all, today: recent.today, first: recent.summary.first)
    recent.starts = calendar.dayStarts(recent.range)
    let history = SavedUsageFigures(recent, at: date, allTime: true)
    #expect(history.page(for: .all, today: recent.today)?.range == recent.range)
  }

  @Test func anOfflinePreviewCannotChangeLiveTotalsDetailsOrExport() throws {
    var live = page()
    var parts = TokenParts()
    parts.input = 10
    live.summary.days = [DayUsage(day: 6, agentId: "a", parts: parts)]
    live.summary.agents = ["a"]
    live.summary.models = [ModelUsage(agentId: "a", model: "m", parts: parts)]
    live.summary.projects = [ProjectUsage(agentId: "a", project: "p", scratch: false, parts: parts)]
    var previous = live
    previous.summary.days[0].parts.input = 100
    let disk = SavedUsageFigures(previous, at: date)
    let b = try #require(disk.page(for: .days(7), today: live.today))
    let aHost = UsageHostSlot(id: "a", isConnected: true)
    let bHost = UsageHostSlot(id: "b", isConnected: false)
    let merged = UsagePageMerge.merge(
      hosts: [aHost, bHost], pages: ["a": live, "b": b], statuses: [:], latest: "a")
    let result = try #require(merged.page)
    #expect(result.days(agent: nil).last?.total == 10)
    #expect(result.summary.models == live.summary.models)
    #expect(result.summary.projects == live.summary.projects)
    #expect(result.exportable)
    #expect(!b.exportable)
    let both = [aHost, UsageHostSlot(id: "b", isConnected: true)]
    let pending = UsagePageMerge.merge(hosts: both, pages: ["a": live, "b": b], statuses: [:], latest: "a")
    #expect(pending.page?.days(agent: nil).last?.total == 110)
    #expect(pending.page?.exportable == false)
    let failed = UsagePageMerge.merge(
      hosts: both, pages: ["a": live, "b": b], statuses: [:], latest: "a", failed: ["b"])
    #expect(failed.page?.days(agent: nil).last?.total == 10)
  }

  @Test func aClearedUsageFileStaysInvalidEvenIfItsBytesSurvive() async throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let cache = DeviceCache(folder: folder)
    let a = cache.usage(on: "a", accountId: nil)
    let b = cache.usage(on: "b", accountId: nil)
    a.save(page(), at: date)
    b.save(page(), at: date)
    cache.waitForQueue()
    let host = a.file.deletingLastPathComponent().deletingLastPathComponent()
    let survivingCopy = folder.appending(path: "old-host")
    try FileManager.default.copyItem(at: host, to: survivingCopy)
    cache.removeUsage(on: "a")
    cache.waitForQueue()
    try FileManager.default.removeItem(at: host)
    try FileManager.default.moveItem(at: survivingCopy, to: host)
    #expect(await cache.usage(on: "a", accountId: nil).load() == nil)
    let reopened = DeviceCache(folder: folder)
    let current = reopened.usage(on: "a", accountId: nil)
    #expect(await current.load() == nil)
    #expect(await reopened.usage(on: "b", accountId: nil).load() != nil)
    current.save(page(), at: date)
    #expect(await current.load() != nil)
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
