import Foundation

/// A schedule's wall clock. Only an explicit override belongs in the saved trigger.
public struct RoutineScheduleClock: Equatable, Sendable {
  public let zone: TimeZone
  public let overrideName: String?
  public let usesHost: Bool

  public init(_ trigger: RoutineTrigger, host: String?, phone: TimeZone = .current) {
    let taskZone = trigger.timeZone.flatMap { TimeZone(identifier: $0) }
    let hostZone = host.flatMap { TimeZone(identifier: $0) }
    zone = taskZone ?? hostZone ?? phone
    overrideName = taskZone == nil ? nil : trigger.timeZone
    usesHost = taskZone == nil && hostZone != nil
  }

  public var calendar: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar
  }

  public func preview(_ schedule: Schedule, now: Double) -> [ScheduledRun] {
    schedule.nextRuns(after: now, count: 3, timeZone: zone)
  }

  public func problem(_ schedule: Schedule, now: Double) -> ScheduleProblem? {
    schedule.problem(now: now, timeZone: zone)
  }

  public func spent(_ trigger: RoutineTrigger, state: Routine.State, now: Double) -> Bool {
    if state == .done { return true }
    guard state == .off, case .once = trigger.schedule else { return false }
    return problem(trigger.schedule, now: now)?.reason == .past
  }

  public func date(once: String) -> Date {
    let run = Schedule.once(at: once).nextRuns(after: -Double.greatestFiniteMagnitude, timeZone: zone).first
    return run.map { Date(timeIntervalSince1970: $0.at / 1000) } ?? .now
  }

  public func date(clock: String) -> Date {
    // A weekly time has no day. Anchor the picker away from a DST change today.
    date(once: "2001-01-15T\(clock)")
  }

  public func clock(_ date: Date) -> String {
    let parts = calendar.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
  }

  public func once(_ date: Date) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02dT", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0) + clock(date)
  }

  /// The next full hour on this clock, where a new one-time run or interval starts.
  public func nextHour(after date: Date = .now) -> Date {
    calendar.nextDate(after: date, matching: DateComponents(minute: 0), matchingPolicy: .nextTime) ?? date
  }

  public func dayDelta(_ date: Date, now: Date) -> Int {
    calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
  }

  /// The day part of a preview after today and tomorrow, in the schedule's zone.
  public func previewDay(_ date: Date, daysFromToday: Int, locale: Locale = ShownLanguage.locale) -> String {
    let style = Date.FormatStyle.dateTime.locale(locale)
    return format(date, daysFromToday < 7 ? style.weekday(.abbreviated) : style.month(.abbreviated).day())
  }

  public func format(_ date: Date, _ style: Date.FormatStyle) -> String {
    var local = style
    local.timeZone = zone
    return date.formatted(local)
  }
}
