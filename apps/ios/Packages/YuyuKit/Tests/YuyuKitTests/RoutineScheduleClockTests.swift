import Foundation
import Testing
import YuyuKit

@Suite struct RoutineScheduleClockTests {
  private func ms(_ iso: String) throws -> Double {
    try #require(ISO8601DateFormatter().date(from: iso)).timeIntervalSince1970 * 1000
  }

  @Test func dailyAndOnceUseTheHostDayAndHour() throws {
    let phone = try #require(TimeZone(secondsFromGMT: 8 * 3600))
    let response: JSONValue = ["routines": [], "timeZone": "UTC"]
    let list = try response.decode(as: RoutineList.self)
    let now = try ms("2026-12-27T08:00:00Z")
    let nine = try ms("2026-12-27T09:00:00Z")
    let daily = Schedule.weekly(days: Array(0...6), time: "09:00")
    let once = RoutineTrigger(schedule: .once(at: "2026-12-27T09:00"))
    let clock = RoutineScheduleClock(once, host: list.timeZone, phone: phone)
    #expect(clock.usesHost)
    #expect(clock.problem(once.schedule, now: now) == nil)
    #expect(clock.preview(once.schedule, now: now).map(\.at) == [nine])
    #expect(clock.preview(daily, now: now).map(\.at) == [nine, nine + Schedule.day, nine + 2 * Schedule.day])
    #expect(clock.clock(Date(timeIntervalSince1970: nine / 1000)) == "09:00")
    #expect(clock.once(clock.date(once: "2026-12-27T09:00")) == "2026-12-27T09:00")
    #expect(!clock.spent(once, state: .off, now: now))
    #expect(clock.spent(once, state: .off, now: nine))
    #expect(clock.spent(once, state: .done, now: now))
    let local = RoutineScheduleClock(once, host: nil, phone: phone)
    #expect(local.problem(once.schedule, now: now)?.reason == .past)
    #expect(local.preview(daily, now: now).first?.at == nine + 16 * 3_600_000)
  }

  @Test func previewUsesWeekdaysThroughDaySixInTheScheduleZone() throws {
    let trigger = RoutineTrigger(schedule: .standard, timeZone: "Asia/Shanghai")
    let clock = RoutineScheduleClock(trigger, host: "UTC")
    let locale = Locale(identifier: "zh-Hans-CN")
    let now = Date(timeIntervalSince1970: try ms("2026-12-26T16:30:00Z") / 1000)
    func label(_ once: String) -> String {
      let date = clock.date(once: once)
      let day = clock.previewDay(date, daysFromToday: clock.dayDelta(date, now: now), locale: locale)
      return "\(day) \(clock.clock(date))"
    }
    #expect(label("2026-12-29T09:00") == "周二 09:00")
    #expect(label("2027-01-02T00:15") == "周六 00:15")
    #expect(label("2027-01-03T09:00") == "1月3日 09:00")
  }

  @Test func theNextHourIsAFullHourOnTheComputersClock() throws {
    let standard = RoutineTrigger(schedule: .standard)
    let now = Date(timeIntervalSince1970: try ms("2026-12-27T08:10:00Z") / 1000)
    let utc = RoutineScheduleClock(standard, host: "UTC")
    #expect(utc.once(utc.nextHour(after: now)) == "2026-12-27T09:00")
    // 13:40 there, so its next full hour is at half past here.
    let kolkata = RoutineScheduleClock(standard, host: "Asia/Kolkata")
    #expect(kolkata.nextHour(after: now).timeIntervalSince1970 * 1000 == (try ms("2026-12-27T08:30:00Z")))
    #expect(kolkata.once(kolkata.nextHour(after: now)) == "2026-12-27T14:00")
    let sharp = Date(timeIntervalSince1970: try ms("2026-12-27T09:00:00Z") / 1000)
    #expect(utc.once(utc.nextHour(after: sharp)) == "2026-12-27T10:00")
  }

  @Test func editingOneMinutePreservesTheTasksZone() throws {
    let wire: JSONValue = [
      "kind": "schedule",
      "schedule": ["kind": "weekly", "days": [0], "time": "09:00", "timeZone": "America/New_York"],
    ]
    let original = try wire.decode(as: RoutineTrigger.self)
    let clock = RoutineScheduleClock(original, host: "UTC")
    #expect(clock.overrideName == "America/New_York")
    let minute = clock.date(clock: "09:00").addingTimeInterval(60)
    let changed = RoutineTrigger(schedule: .weekly(days: [0], time: clock.clock(minute)), timeZone: original.timeZone)
    let json = try RoutineChange.trigger(changed).json
    #expect(json["trigger"]?["schedule"]?["time"] == .string("09:01"))
    #expect(json["trigger"]?["schedule"]?["timeZone"] == .string("America/New_York"))
    #expect(try json["trigger"]?.decode(as: RoutineTrigger.self) == changed)
    let interval = RoutineTrigger(schedule: .every(minutes: 10, from: 0), timeZone: original.timeZone)
    #expect(try RoutineChange.trigger(interval).json["trigger"]?["schedule"]?["timeZone"] == nil)
  }

  @Test func previewAndPickerAgreeAcrossDaylightSavingChanges() throws {
    let trigger = RoutineTrigger(schedule: .once(at: "2026-03-08T02:30"), timeZone: "America/New_York")
    let clock = RoutineScheduleClock(trigger, host: "UTC")
    let now = try ms("2026-03-08T06:59:00Z")
    let gap = try ms("2026-03-08T07:00:00Z")
    let first = try #require(clock.preview(trigger.schedule, now: now).first)
    #expect(first.shift == .gap)
    #expect(first.at == gap)
    #expect(clock.once(clock.date(once: "2026-03-08T02:30")) == "2026-03-08T03:00")
    #expect(clock.problem(trigger.schedule, now: now) == nil)
    #expect(clock.problem(trigger.schedule, now: gap)?.reason == .past)
    let repeated = clock.date(once: "2026-11-01T01:30")
    let earlier = try ms("2026-11-01T05:30:00Z")
    #expect(repeated.timeIntervalSince1970 * 1000 == earlier)
  }
}
