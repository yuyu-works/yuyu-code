import Foundation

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
  private let today: Double
  private let starts: [Double]
  private let first: Double?
  private let totals: [Int: TokenParts]

  init(_ page: UsagePage, at date: Date) {
    readAt = date
    today = page.today
    starts = page.starts
    first = page.summary.first
    totals = page.summary.days.reduce(into: [:]) { sum, row in
      sum[row.day, default: TokenParts()].add(row.parts)
    }
  }

  var valid: Bool {
    guard starts.count > 1, starts.dropLast().contains(today), zip(starts, starts.dropFirst()).allSatisfy({ $0 < $1 }),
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

  /// The saved day boundaries travel with their indices. Never relabel yesterday as today.
  public func page(for choice: UsageRange) -> UsagePage {
    let calendar = UsageCalendar()
    let range = calendar.range(choice, today: today, first: first)
    let days = totals.keys.sorted().compactMap { day in
      totals[day].map { DayUsage(day: day, agentId: "", parts: $0) }
    }
    let summary = UsageSummary(
      days: days, models: [], projects: [], sources: [:], first: first, agents: [], pricesAsOf: "")
    return UsagePage(
      calendar: calendar, today: today, starts: starts, range: range, summary: summary, hours: nil,
      clock: calendar.clockRange(range))
  }
}
