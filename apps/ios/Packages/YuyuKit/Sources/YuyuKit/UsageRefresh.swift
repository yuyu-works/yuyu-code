import Foundation

/// A view's follower can be replaced when a different computer connects. The log status
/// request and subsequent sync belong to this connection, not to that follower.
@MainActor
public final class UsageLogStarts {
  private var tasks: [String: Task<Void, Never>] = [:]

  public init() {}

  @discardableResult
  public func start(_ id: String, operation: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
    if let current = tasks[id] { return current }
    let task = Task { @MainActor in
      guard !Task.isCancelled else { return }
      await operation()
    }
    tasks[id] = task
    return task
  }

  public func stop(_ id: String) { tasks.removeValue(forKey: id)?.cancel() }

  public func stopAll() {
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
  }
}

/// One per computer. Notices received during a read or its cooldown leave a single pending read.
/// Opening the page or explicitly changing the query always consumes that pending work.
public struct UsageReadPace: Sendable {
  private var next: ContinuousClock.Instant?
  private var pending = false

  public init() {}

  public var startedReading: Bool { next != nil }

  public mutating func started(at now: ContinuousClock.Instant = .now) {
    next = now + .seconds(15)
    pending = false
  }

  public mutating func changed() { pending = true }

  public func delay(at now: ContinuousClock.Instant = .now, foreground: Bool, reading: Bool) -> Duration? {
    guard pending, foreground, !reading else { return nil }
    return max(.zero, now.duration(to: next ?? now))
  }
}

/// A daily preview. The host's summary also contains project paths, models, agents and log
/// sources. None of those, or the status of the log reader, belong in the on-disk preview.
public struct SavedUsageFigures: Codable, Sendable {
  public let readAt: Date
  private let serial: Int
  var receipt: Data { Data(String(serial).utf8) }
  private let from: Double
  private let to: Double
  private let allTime: Bool
  private let starts: [Double]
  private let first: Double?
  private let totals: [Int: TokenParts]

  init(_ page: UsagePage, at date: Date, allTime: Bool = false) {
    readAt = date
    serial = Int.random(in: 1...9_007_199_254_740_991)
    from = page.range.from
    to = page.range.to
    self.allTime = allTime
    starts = page.starts
    first = page.summary.first
    totals = page.summary.days.reduce(into: [:]) { sum, row in
      sum[row.day, default: TokenParts()].add(row.parts)
    }
  }

  var valid: Bool {
    guard from < to, starts.contains(from), starts.contains(to), zip(starts, starts.dropFirst()).allSatisfy({ $0 < $1 }),
      starts.allSatisfy({ abs($0) < 1e13 }), first.map({ abs($0) < 1e13 }) ?? true,
      abs(readAt.timeIntervalSince1970) < 1e10
    else { return false }
    func validCounts(_ part: TokenParts) -> Bool {
      let counts = [
        part.input, part.output, part.reasoning, part.cacheRead, part.cacheWrite, part.requests, part.turns,
        part.unpricedTokens,
      ]
      return counts.allSatisfy { (0...1_000_000_000_000_000).contains($0) }
    }
    return totals.allSatisfy { index, parts in
      (0..<(starts.count - 1)).contains(index) && validCounts(parts) && (parts.currencies ?? []).allSatisfy {
        $0.currency.utf8.count == 3 && $0.currency.utf8.allSatisfy { (65...90).contains($0) }
          && $0.parts.currencies == nil && validCounts($0.parts)
      }
    }
  }

  /// A heatmap covers many more days than the range used for the figures.
  public func page(for choice: UsageRange, today: Double, calendar: UsageCalendar = UsageCalendar()) -> UsagePage? {
    let range = DayRange(from: from, to: to)
    guard allTime == (choice == .all),
      calendar.range(choice, today: today, first: allTime ? from : first) == range,
      let start = starts.first, let end = starts.last, start <= from, end >= to,
      end - start <= Double(starts.count) * 2 * 86_400_000,
      calendar.dayStarts(DayRange(from: start, to: end)) == starts
    else { return nil }
    let days = totals.keys.sorted().compactMap { day in
      totals[day].map { DayUsage(day: day, agentId: "", parts: $0) }
    }
    let summary = UsageSummary(
      days: days, models: [], projects: [], sources: [:], first: first, agents: [], pricesAsOf: "")
    var page = UsagePage(
      calendar: calendar, today: today, starts: starts, range: range, summary: summary, hours: nil,
      clock: calendar.clockRange(range))
    page.isPreview = true
    return page
  }
}
