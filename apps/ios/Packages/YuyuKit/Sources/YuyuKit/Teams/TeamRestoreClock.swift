import Foundation
import Synchronization

/// Keep elapsed time across sign-ins to the same account. Only the date travels across launches.
final class TeamRestoreClock: Sendable {
  private static let week: TimeInterval = 7 * 86_400

  private struct Period {
    let since: Date
    var until: ContinuousClock.Instant
    var needsConfirmation: Bool
  }

  private let periods = Mutex<[TeamPlace: Period]>([:])

  func start(_ place: TeamPlace, time: SessionTime) -> Date {
    let date = time.date()
    let until = time.now() + .seconds(Self.week)
    periods.withLock { $0[place] = Period(since: date, until: until, needsConfirmation: false) }
    return date
  }

  /// Read the saved date just once. Keep the corrected start for the next launch as well.
  func resume(_ place: TeamPlace, since: Date, time: SessionTime) -> Date {
    let date = time.date()
    let now = time.now()
    return periods.withLock { periods in
      if periods[place]?.since == since { return since }
      let start = min(since, date)
      let remaining = max(0, Self.week - date.timeIntervalSince(start))
      periods[place] = Period(since: start, until: now + .seconds(remaining), needsConfirmation: true)
      return start
    }
  }

  /// A saved date alone never settles the first absence after launch.
  func protectsMissingMember(_ place: TeamPlace, at now: ContinuousClock.Instant) -> Bool {
    periods.withLock { periods in
      guard var period = periods[place] else { return false }
      if period.needsConfirmation {
        period.until = max(period.until, now + TeamSync.slowPace)
        period.needsConfirmation = false
        periods[place] = period
      }
      return now < period.until
    }
  }

  func clear(_ place: TeamPlace) {
    periods.withLock { $0[place] = nil }
  }
}
