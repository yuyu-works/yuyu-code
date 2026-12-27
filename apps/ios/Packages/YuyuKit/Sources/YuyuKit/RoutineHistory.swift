import Foundation

/// The history already read, grouped by the phone's calendar. The host can merge several
/// skipped occurrences into a single record, but a catch-up only ran once.
public struct RoutineHistory: Sendable {
  public struct Day: Identifiable, Sendable {
    public let id: Date?
    public let runs: [RoutineRun]
  }

  public enum DayHeading: Equatable, Sendable {
    case today, yesterday, weekday, date

    /// The last seven calendar days can span two calendar weeks.
    public init(dayDelta: Int) {
      switch dayDelta {
      case 0: self = .today
      case -1: self = .yesterday
      case -6...6: self = .weekday
      default: self = .date
      }
    }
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
    // The list snapshot supplies activeRun first and may repeat it as lastRun.
    var ids = Set<String>()
    let sorted = runs.filter { ids.insert($0.id).inserted }.sorted {
      (Self.time($0) ?? .infinity) > (Self.time($1) ?? .infinity)
    }
    let groups = Dictionary(grouping: sorted) { run in
      Self.time(run).map { calendar.startOfDay(for: Date(timeIntervalSince1970: $0 / 1000)) }
    }
    days = groups.map { Day(id: $0.key, runs: $0.value) }
      .sorted { ($0.id ?? .distantFuture) > ($1.id ?? .distantFuture) }
    latestSuccess = sorted.first { $0.status == .succeeded }?.id
    let finished = sorted.filter { !$0.status.isActive }
    let attempted = finished.lazy.filter { $0.status != .skipped }
    latestFinished = attempted.first?.id
    consecutiveFailures = attempted.prefix { $0.status.isFailed }.count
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

  /// Reads in progress for one host and routine. Each refresh keeps its original
  /// join point even if only its second or later page reaches the old history.
  public struct Reads: Sendable {
    private struct RunRead: Sendable {
      var cached: RunPage?
      let newestReadID: String?
      var events: [String: RoutineRun] = [:]
    }

    private var newestReadID: String?
    private var next = 0
    private var latestPublished = 0
    private var active: [Int: RunRead] = [:]

    public init() {}

    public mutating func begin(keeping cached: RunPage?) -> Int {
      next += 1
      active[next] = RunRead(cached: cached, newestReadID: newestReadID)
      return next
    }

    public mutating func end(_ id: Int) {
      active[id] = nil
    }

    public mutating func record(_ run: RoutineRun) {
      for id in active.keys { active[id]?.events[run.id] = run }
    }

    /// Starting another read is not enough: it could fail before its first page.
    public func isSuperseded(_ id: Int) -> Bool { id < latestPublished }

    public mutating func publish(_ page: RunPage, for id: Int) -> RunPage? {
      guard !isSuperseded(id), let read = active[id] else { return nil }
      latestPublished = id
      newestReadID = page.runs.first?.id
      return RoutineHistory.pageForDisplay(
        page, keeping: read.cached, newestReadID: read.newestReadID, events: read.events)
    }

    /// A page requested from All Runs may arrive after returning to the detail.
    /// Extend each matching snapshot independently of the currently visible page.
    public mutating func appendEarlier(_ page: RunPage, before cursor: Double, to current: RunPage?) -> RunPage? {
      var earlierIDs = Set<String>()
      let earlier = page.runs.filter { earlierIDs.insert($0.id).inserted }

      func extended(_ base: RunPage?) -> RunPage? {
        guard let base, base.older == cursor else { return nil }
        // An event may have prepended a run from this page. Keep its newer
        // contents at the position supplied by the host's paging order.
        var updates: [String: RoutineRun] = [:]
        var runs = base.runs.filter { run in
          guard earlierIDs.contains(run.id) else { return true }
          updates[run.id] = run
          return false
        }
        runs.append(contentsOf: earlier.map { updates[$0.id] ?? $0 })
        return RunPage(runs: runs, older: page.older)
      }

      for (id, read) in active {
        if let updated = extended(read.cached) { active[id]?.cached = updated }
      }
      return extended(current)
    }
  }

  /// Events received during this read take precedence, but cannot establish
  /// a page boundary or count towards the host's unread total.
  public static func pageForDisplay(
    _ fresh: RunPage, keeping cached: RunPage?, newestReadID: String?, events: [String: RoutineRun] = [:]
  ) -> RunPage {
    let page = joiningTail(fresh, keeping: cached, newestReadID: newestReadID, events: events)
    guard !events.isEmpty else { return page }
    let read = Set(fresh.runs.map(\.id))
    let newest = fresh.runs.first.flatMap(time) ?? -.infinity
    let added = events.values.filter { run in
      !read.contains(run.id) && (run.status.isActive || (time(run) ?? -.infinity) > newest)
    }.sorted { (time($0) ?? .infinity) > (time($1) ?? .infinity) }
    let leading = Set(added.map(\.id))
    let rest = page.runs.compactMap { run -> RoutineRun? in
      leading.contains(run.id) ? nil : events[run.id] ?? run
    }
    return RunPage(runs: added + rest, older: page.older)
  }

  /// The oldest freshly read run must reach the paged portion of the cache.
  /// Events ahead of it can be separated from that history by a gap.
  private static func joiningTail(
    _ fresh: RunPage, keeping cached: RunPage?, newestReadID: String?, events: [String: RoutineRun]
  ) -> RunPage {
    guard fresh.older != nil, let oldest = fresh.runs.last, let cached, let newestReadID,
      let start = cached.runs.firstIndex(where: { $0.id == newestReadID }),
      let boundary = cached.runs[start...].firstIndex(where: { $0.id == oldest.id })
    else { return fresh }
    var ids = Set(fresh.runs.map(\.id))
    let earlier = cached.runs.dropFirst(boundary + 1).filter { ids.insert($0.id).inserted }
    // A cached active run may have finished while disconnected. Keep the fresh
    // cursor so it can be read again unless an event already supplied its result.
    guard !earlier.isEmpty, !earlier.contains(where: { (events[$0.id] ?? $0).status.isActive }) else { return fresh }
    return RunPage(runs: fresh.runs + earlier, older: cached.older)
  }

  public enum ReadResult: Equatable, Sendable {
    case complete, incomplete, superseded
  }

  /// Only pages read during this pass can authorize the host's all-or-nothing mark.
  /// Publish each page immediately, including when the following read fails.
  public static func readUnseen(
    isolation: isolated (any Actor)? = #isolation,
    _ unseen: Routine.Unseen, read: (Double?) async throws -> RunPage, publish: (RunPage) -> Bool
  ) async throws -> ReadResult {
    var before: Double?
    var ids = Set<String>()
    var runs: [RoutineRun] = []
    repeat {
      try Task.checkCancellation()
      let page = try await read(before)
      try Task.checkCancellation()
      let added = page.runs.filter { ids.insert($0.id).inserted }
      runs.append(contentsOf: added)
      guard publish(RunPage(runs: runs, older: page.older)) else { return .superseded }
      if !hasMoreUnseen(runs, unseen: unseen) { return .complete }
      guard let cursor = page.older, !added.isEmpty, before.map({ cursor < $0 }) ?? true else { return .incomplete }
      before = cursor
    } while true
  }

  /// A whole-routine markSeen includes stopped and interrupted runs as well as results.
  /// Count those records when deciding if there are unread IDs on the next page.
  public static func hasMoreUnseen(_ runs: [RoutineRun], unseen: Routine.Unseen) -> Bool {
    guard unseen.ended > 0 || unseen.failed > 0 else { return false }
    let ended = runs.lazy.filter(isUnread)
    return ended.count < unseen.ended || ended.count(where: { $0.status.isFailed }) < unseen.failed
  }

  private static func isUnread(_ run: RoutineRun) -> Bool {
    guard !run.seen else { return false }
    switch run.status {
    case .succeeded, .failed, .timedOut, .cancelled, .interrupted: return true
    default: return false
    }
  }

  /// A full markSeen publishes the aggregate, not an event per run. Older cached pages
  /// may still have stale flags, so only take as many results as the host reports.
  public static func unread(_ runs: [RoutineRun], limit: Int) -> Set<String> {
    let results = runs.lazy.filter(isUnread)
    return Set(results.prefix(max(0, limit)).map(\.id))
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
