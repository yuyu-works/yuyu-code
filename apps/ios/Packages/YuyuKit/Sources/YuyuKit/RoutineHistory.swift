import Foundation

/// The history already read, grouped by the phone's calendar. The host can merge several
/// skipped occurrences into a single record, but a catch-up only ran once.
public struct RoutineHistory: Sendable {
  public struct Day: Identifiable, Sendable {
    public let id: Date?
    public let runs: [RoutineRun]
  }

  public let days: [Day]
  public let latestSuccess: String?
  public let latestFinished: String?
  public let consecutiveFailures: Int
  public private(set) var succeeded = 0
  public private(set) var failed = 0
  public private(set) var skipped = 0
  public var total: Int { succeeded + failed + skipped }

  public init(_ runs: [RoutineRun], calendar: Calendar = .current) {
    let sorted = runs.sorted { (Self.time($0) ?? .infinity) > (Self.time($1) ?? .infinity) }
    let groups = Dictionary(grouping: sorted) { run in
      Self.time(run).map { calendar.startOfDay(for: Date(timeIntervalSince1970: $0 / 1000)) }
    }
    days = groups.map { Day(id: $0.key, runs: $0.value) }
      .sorted { ($0.id ?? .distantFuture) > ($1.id ?? .distantFuture) }
    latestSuccess = sorted.first { $0.status == .succeeded }?.id
    let finished = sorted.filter { !$0.status.isActive }
    latestFinished = finished.first?.id
    consecutiveFailures = finished.prefix { $0.status.isFailed }.count
    for run in finished {
      switch run.status {
      case .succeeded: succeeded += 1
      case .failed, .timedOut: failed += 1
      case .skipped: skipped += max(1, run.count)
      default: break
      }
    }
  }

  public static func time(_ run: RoutineRun) -> Double? {
    if run.trigger == .catchUp, let started = run.startedAt { return started }
    return run.time ?? run.endedAt
  }

  public static func unread(_ runs: [RoutineRun]) -> Set<String> {
    Set(runs.lazy.filter { !$0.seen && ($0.status == .succeeded || $0.status.isFailed) }.map(\.id))
  }

  public enum Remaining: Equatable, Sendable {
    case minutes(Int), hours(Int), days(Int)
  }

  public static func remaining(until at: Double, now: Date) -> Remaining {
    let minutes = max(0, Int((at - now.timeIntervalSince1970 * 1000) / 60_000))
    if minutes < 60 { return .minutes(minutes) }
    if minutes < 1440 { return .hours(minutes / 60) }
    return .days(minutes / 1440)
  }
}
