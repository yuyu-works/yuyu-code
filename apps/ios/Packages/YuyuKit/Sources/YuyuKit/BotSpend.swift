import Foundation

/// Amounts spent across a group of sessions in their original currencies.
/// Usage without a price contributes to `tokens` and `unpricedTokens` only.
public struct SessionSpend: Codable, Hashable, Sendable {
  public static let zero = SessionSpend(costs: [:], tokens: 0, unpricedTokens: 0)

  public var costs: [String: Double]
  public var tokens: Int
  public var unpricedTokens: Int

  public init(costs: [String: Double] = [:], tokens: Int = 0, unpricedTokens: Int = 0) {
    self.costs = Self.sanitizeCosts(costs)
    self.tokens = max(0, tokens)
    self.unpricedTokens = max(0, unpricedTokens)
  }

  private enum CodingKeys: String, CodingKey {
    case costs, tokens, unpricedTokens
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let rawCosts: [String: Double]
    if let rawObject = try? c.decodeIfPresent([String: JSONValue].self, forKey: .costs) {
      rawCosts = rawObject.compactMapValues(\.numberValue)
    } else {
      rawCosts = (try? c.decodeIfPresent([String: Double].self, forKey: .costs)) ?? [:]
    }
    costs = Self.sanitizeCosts(rawCosts)
    tokens = Self.decodeCount(from: c, forKey: .tokens)
    unpricedTokens = Self.decodeCount(from: c, forKey: .unpricedTokens)
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(costs, forKey: .costs)
    try c.encode(tokens, forKey: .tokens)
    try c.encode(unpricedTokens, forKey: .unpricedTokens)
  }

  /// Whether any positive cost was reported in at least one currency.
  public var hasCosts: Bool { !costs.isEmpty }

  /// Whether this bucket recorded any spend or token activity.
  public var hasUsage: Bool { hasCosts || tokens > 0 || unpricedTokens > 0 }

  /// Currencies ordered deterministically: USD first, then descending amount, then currency code.
  public var orderedCosts: [(currency: String, amount: Double)] {
    costs
      .map { (currency: $0.key, amount: $0.value) }
      .sorted { lhs, rhs in
        if lhs.currency == "USD" { return rhs.currency != "USD" }
        if rhs.currency == "USD" { return false }
        if lhs.amount != rhs.amount { return lhs.amount > rhs.amount }
        return lhs.currency < rhs.currency
      }
  }

  /// Token count shown when usage has no price. Never returns a value for purely priced usage.
  public var unpricedDisplayTokens: Int {
    if hasCosts {
      return unpricedTokens
    }
    return unpricedTokens > 0 ? unpricedTokens : tokens
  }

  /// Sums matching currencies without combining distinct currencies.
  public func adding(_ other: SessionSpend) -> SessionSpend {
    var merged = costs
    for (code, amount) in other.costs where amount.isFinite && amount > 0 {
      let sum = (merged[code] ?? 0) + amount
      if sum.isFinite && sum > 0 {
        merged[code] = sum
      }
    }
    return SessionSpend(
      costs: merged,
      tokens: tokens.addingReportingOverflow(other.tokens).overflow ? Int.max : tokens + other.tokens,
      unpricedTokens: unpricedTokens.addingReportingOverflow(other.unpricedTokens).overflow
        ? Int.max : unpricedTokens + other.unpricedTokens
    )
  }

  private static func sanitizeCosts(_ raw: [String: Double]) -> [String: Double] {
    var out: [String: Double] = [:]
    for (key, value) in raw {
      guard value.isFinite && value > 0 else { continue }
      let code = key.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
      guard !code.isEmpty else { continue }
      let sum = (out[code] ?? 0) + value
      if sum.isFinite && sum > 0 {
        out[code] = sum
      }
    }
    return out
  }

  private static func decodeCount(
    from container: KeyedDecodingContainer<CodingKeys>, forKey key: CodingKeys
  ) -> Int {
    if let int = try? container.decodeIfPresent(Int.self, forKey: key) {
      return max(0, int)
    }
    if let double = try? container.decodeIfPresent(Double.self, forKey: key), double.isFinite, double > 0 {
      return GeometrySafety.safeInt(double.rounded(), in: 0...Int.max)
    }
    return 0
  }
}

/// Today's spend for one Bot, split between its chats and its dispatched work.
public struct BotSpend: Codable, Hashable, Sendable {
  /// Missing-computer notice rendered beneath the spend line (or alone when no spend was recorded).
  public enum MissingHostsNote: Equatable, Sendable {
    case one(host: String)
    case many(firstHost: String, count: Int)
  }

  public struct DisplayParts: Equatable, Sendable {
    public var total: String?
    public var chat: String?
    public var work: String?
    public var missingHosts: [String]
    public var missingNote: MissingHostsNote?

    public init(
      total: String?, chat: String?, work: String?, missingHosts: [String],
      missingNote: MissingHostsNote? = nil
    ) {
      self.total = total
      self.chat = chat
      self.work = work
      self.missingHosts = missingHosts
      if let missingNote {
        self.missingNote = missingNote
      } else if let first = missingHosts.first {
        self.missingNote =
          missingHosts.count == 1 ? .one(host: first) : .many(firstHost: first, count: missingHosts.count)
      } else {
        self.missingNote = nil
      }
    }
  }

  public var chat: SessionSpend
  public var work: SessionSpend
  public var missingHosts: [String]

  public init(chat: SessionSpend = .zero, work: SessionSpend = .zero, missingHosts: [String] = []) {
    self.chat = chat
    self.work = work
    self.missingHosts = Self.sanitizeMissingHosts(missingHosts)
  }

  private enum CodingKeys: String, CodingKey {
    case chat, work, missingHosts
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    chat = (try? c.decodeIfPresent(SessionSpend.self, forKey: .chat)) ?? .zero
    work = (try? c.decodeIfPresent(SessionSpend.self, forKey: .work)) ?? .zero
    let rawMissing = (try? c.decodeIfPresent([String].self, forKey: .missingHosts)) ?? []
    missingHosts = Self.sanitizeMissingHosts(rawMissing)
  }

  /// Combined total across chat and dispatched work, keeping each currency separate.
  public var total: SessionSpend { chat.adding(work) }

  /// Whether either chats or dispatched work recorded usage today.
  public var hasUsage: Bool { total.hasUsage }

  /// Whether the Bot page should show a spend line at all.
  public var shouldDisplay: Bool { hasUsage || !missingHosts.isEmpty }

  /// All currencies present across chats and dispatched work, ordered for symbol resolution.
  public var currencies: [String] { total.orderedCosts.map(\.currency) }

  /// Structured missing-computer notice (`nil` when no hosts were missing).
  public var missingHostsNote: MissingHostsNote? {
    guard let first = missingHosts.first else { return nil }
    return missingHosts.count == 1 ? .one(host: first) : .many(firstHost: first, count: missingHosts.count)
  }

  /// Local `[from, to)` epoch millisecond bounds for "today", matching the Usage page's Today range.
  public static func todayRange(now: Double, calendar: UsageCalendar = UsageCalendar()) -> DayRange {
    let today = calendar.day(of: now)
    return calendar.range(.days(1), today: today, first: nil)
  }

  /// Formats a single bucket using the Usage page's cost and token formatters.
  /// Distinct currencies are listed separately and unpriced usage displays tokens instead of zero money.
  public static func formatBucket(
    _ bucket: SessionSpend,
    formatCost: (Double, String) -> String,
    formatTokens: (Int) -> String
  ) -> String? {
    guard bucket.hasUsage else { return nil }
    var parts = bucket.orderedCosts.map { formatCost($0.amount, $0.currency) }
    let unpriced = bucket.unpricedDisplayTokens
    if unpriced > 0 {
      parts.append(formatTokens(unpriced))
    }
    return parts.isEmpty ? nil : parts.joined(separator: " + ")
  }

  /// Builds the structured display parts, or `nil` when there is neither usage nor missing hosts.
  /// When usage is empty but `missingHosts` is non-empty, `total` stays `nil` so missing hosts are never treated as 0.
  public func displayParts(
    formatCost: (Double, String) -> String,
    formatTokens: (Int) -> String
  ) -> DisplayParts? {
    guard shouldDisplay else { return nil }
    return DisplayParts(
      total: Self.formatBucket(total, formatCost: formatCost, formatTokens: formatTokens),
      chat: Self.formatBucket(chat, formatCost: formatCost, formatTokens: formatTokens),
      work: Self.formatBucket(work, formatCost: formatCost, formatTokens: formatTokens),
      missingHosts: missingHosts,
      missingNote: missingHostsNote
    )
  }

  private static func sanitizeMissingHosts(_ raw: [String]) -> [String] {
    var seen: Set<String> = []
    var out: [String] = []
    for entry in raw {
      let trimmed = entry.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, seen.insert(trimmed).inserted else { continue }
      out.append(trimmed)
    }
    return out
  }
}

/// A Bot's daily spend tagged with the local day boundary (`from` epoch ms) it belongs to.
public struct StampedBotSpend: Equatable, Sendable {
  public var spend: BotSpend
  public var dayStart: Double

  public init(spend: BotSpend, dayStart: Double) {
    self.spend = spend
    self.dayStart = dayStart
  }
}

/// Guards daily Bot spend display and polling against stale host/Bot responses, unsupported
/// hosts, midnight day rollovers, rapid page transitions, and refreshes more frequent than once per minute.
public struct BotSpendTracker: Equatable, Sendable {
  public struct Target: Equatable, Sendable {
    public var hostId: String
    public var botId: String
    public var generation: Int

    public init(hostId: String, botId: String, generation: Int) {
      self.hostId = hostId
      self.botId = botId
      self.generation = generation
    }
  }

  public static let refreshInterval: TimeInterval = 60

  private var loadedTarget: Target?
  private var loadedSpend: BotSpend?
  private var loadedDayStart: Double?
  private var lastFetchAt: Date?
  private var lastFetchTarget: Target?
  private var lastFetchDayStart: Double?

  public init() {}

  /// Local start-of-day epoch ms (`from`) for `date`.
  public static func dayStart(for date: Date, calendar: UsageCalendar = UsageCalendar()) -> Double {
    BotSpend.todayRange(now: date.timeIntervalSince1970 * 1000, calendar: calendar).from
  }

  /// Seconds remaining from `now` until `todayRange.to` (the next local midnight).
  public static func delayUntilNextMidnight(now: Date, todayRange: DayRange) -> TimeInterval {
    max(0, (todayRange.to - now.timeIntervalSince1970 * 1000) / 1000)
  }

  /// Returns the spend to display for `(hostId, botId)` on `todayStart`, or `nil` when
  /// unsupported, from another target, or recorded on an earlier day.
  public func displayed(
    hostId: String, botId: String, supported: Bool, todayStart: Double
  ) -> BotSpend? {
    guard supported,
      let loadedTarget,
      loadedTarget.hostId == hostId,
      loadedTarget.botId == botId,
      loadedDayStart == todayStart
    else {
      return nil
    }
    return loadedSpend
  }

  /// Returns the day-stamped spend entry for `(hostId, botId)` on `todayStart`, or `nil`.
  public func displayedEntry(
    hostId: String, botId: String, supported: Bool, todayStart: Double
  ) -> StampedBotSpend? {
    guard let spend = displayed(hostId: hostId, botId: botId, supported: supported, todayStart: todayStart) else {
      return nil
    }
    return StampedBotSpend(spend: spend, dayStart: todayStart)
  }

  /// Clears cached spend and cadence state if they belong to a different local day than `todayStart`.
  /// Returns `true` when previously cached spend was cleared.
  @discardableResult
  public mutating func expireIfDayChanged(todayStart: Double) -> Bool {
    var clearedSpend = false
    if let loadedDayStart, loadedDayStart != todayStart {
      clearedSpend = loadedSpend != nil
      self.loadedTarget = nil
      self.loadedSpend = nil
      self.loadedDayStart = nil
    }
    if let lastFetchDayStart, lastFetchDayStart != todayStart {
      self.lastFetchTarget = nil
      self.lastFetchAt = nil
      self.lastFetchDayStart = nil
    }
    return clearedSpend
  }

  /// Drops any cached spend or cadence state that belongs to another `(hostId, botId)`.
  public mutating func align(hostId: String, botId: String) {
    if let loadedTarget, loadedTarget.hostId != hostId || loadedTarget.botId != botId {
      self.loadedTarget = nil
      self.loadedSpend = nil
      self.loadedDayStart = nil
    }
    if let lastFetchTarget, lastFetchTarget.hostId != hostId || lastFetchTarget.botId != botId {
      self.lastFetchTarget = nil
      self.lastFetchAt = nil
      self.lastFetchDayStart = nil
    }
  }

  /// Seconds to wait before the next automatic read for `target` on `todayStart` (`0` means read now).
  public func delayBeforeNextRead(for target: Target, now: Date, todayStart: Double) -> TimeInterval {
    guard lastFetchTarget == target, lastFetchDayStart == todayStart, let lastFetchAt else { return 0 }
    let elapsed = now.timeIntervalSince(lastFetchAt)
    guard elapsed >= 0 else { return 0 }
    return max(0, Self.refreshInterval - elapsed)
  }

  /// Seconds until the next scheduled wake for `target`, capped at `todayRange.to` so yesterday's
  /// spend clears promptly at midnight instead of waiting out the rest of a 60-second window.
  public func nextWakeDelay(for target: Target, now: Date, todayRange: DayRange) -> TimeInterval {
    let wait = delayBeforeNextRead(for: target, now: now, todayStart: todayRange.from)
    guard wait > 0 else { return 0 }
    return min(wait, Self.delayUntilNextMidnight(now: now, todayRange: todayRange))
  }

  /// Records that a read for `target` on `dayStart` settled at `now`.
  public mutating func recordAttempt(for target: Target, dayStart: Double, at now: Date) {
    lastFetchTarget = target
    lastFetchDayStart = dayStart
    lastFetchAt = now
  }

  /// Applies a completed read only if the current target, connection generation, local day, and
  /// host capability still match.
  @discardableResult
  public mutating func accept(
    _ spend: BotSpend,
    from requested: Target,
    requestedDayStart: Double,
    current: Target,
    currentDayStart: Double,
    supported: Bool
  ) -> Bool {
    guard supported, requested == current, requestedDayStart == currentDayStart else { return false }
    loadedTarget = requested
    loadedSpend = spend
    loadedDayStart = requestedDayStart
    return true
  }

  /// Clears all cached spend and cadence state.
  public mutating func clear() {
    loadedTarget = nil
    loadedSpend = nil
    loadedDayStart = nil
    lastFetchAt = nil
    lastFetchTarget = nil
    lastFetchDayStart = nil
  }
}

/// Shared per-host Bot spend state machine: coordinates multiple viewers per Bot, deduplicates
/// polling and in-flight requests, expires stale days across midnight, and reports only actual
/// published display changes so SwiftUI does not redraw unchanged pages.
public struct BotSpendRegistry: Equatable, Sendable {
  public struct ReadOutcome: Equatable, Sendable {
    public var accepted: Bool
    public var publishedChanged: Bool
    public var published: StampedBotSpend?

    public init(accepted: Bool, publishedChanged: Bool, published: StampedBotSpend?) {
      self.accepted = accepted
      self.publishedChanged = publishedChanged
      self.published = published
    }
  }

  private struct Slot: Equatable, Sendable {
    var viewers: Set<UUID> = []
    var tracker = BotSpendTracker()
    var inFlight = false
    var published: StampedBotSpend?
  }

  private var slots: [String: Slot] = [:]

  public init() {}

  /// Registers a foreground viewer for `botId`. Returns `true` when active viewers transition `0 -> 1`.
  @discardableResult
  public mutating func addViewer(_ token: UUID, botId: String) -> Bool {
    var slot = slots[botId, default: Slot()]
    let wasEmpty = slot.viewers.isEmpty
    slot.viewers.insert(token)
    slots[botId] = slot
    return wasEmpty
  }

  /// Unregisters a viewer for `botId`. Returns `true` when active viewers transition `1 -> 0`.
  @discardableResult
  public mutating func removeViewer(_ token: UUID, botId: String) -> Bool {
    guard var slot = slots[botId] else { return false }
    let hadViewers = !slot.viewers.isEmpty
    slot.viewers.remove(token)
    slots[botId] = slot
    return hadViewers && slot.viewers.isEmpty
  }

  public func hasViewers(for botId: String) -> Bool {
    !(slots[botId]?.viewers.isEmpty ?? true)
  }

  public func viewerCount(for botId: String) -> Int {
    slots[botId]?.viewers.count ?? 0
  }

  public var watchedBotIds: [String] {
    slots.compactMap { $0.value.viewers.isEmpty ? nil : $0.key }.sorted()
  }

  public func isInFlight(botId: String) -> Bool {
    slots[botId]?.inFlight ?? false
  }

  public func published(for botId: String) -> StampedBotSpend? {
    slots[botId]?.published
  }

  public func displayed(
    hostId: String, botId: String, supported: Bool, todayStart: Double
  ) -> BotSpend? {
    slots[botId]?.tracker.displayed(
      hostId: hostId, botId: botId, supported: supported, todayStart: todayStart)
  }

  /// Clears cached spend for `botId` if its recorded day is no longer `todayStart`.
  /// Returns `true` only when the published value changed from non-nil to `nil`.
  @discardableResult
  public mutating func expireIfDayChanged(botId: String, todayStart: Double) -> Bool {
    guard var slot = slots[botId] else { return false }
    _ = slot.tracker.expireIfDayChanged(todayStart: todayStart)
    let nextPublished = slot.published?.dayStart == todayStart ? slot.published : nil
    let changed = slot.published != nextPublished
    slot.published = nextPublished
    slots[botId] = slot
    return changed
  }

  /// Expires stale days across every Bot slot and returns the Bot IDs whose published value changed.
  @discardableResult
  public mutating func expireAllIfDayChanged(todayStart: Double) -> [String] {
    var changed: [String] = []
    for botId in slots.keys.sorted() {
      if expireIfDayChanged(botId: botId, todayStart: todayStart) {
        changed.append(botId)
      }
    }
    return changed
  }

  /// Attempts to claim a read for `target`. Rejects overlapping in-flight requests and, unless
  /// `force` is `true`, reads still inside the 60-second cadence for the same target and day.
  public mutating func beginRead(
    for target: BotSpendTracker.Target, dayStart: Double, now: Date, force: Bool = false
  ) -> Bool {
    var slot = slots[target.botId, default: Slot()]
    slot.tracker.align(hostId: target.hostId, botId: target.botId)
    guard !slot.inFlight else {
      slots[target.botId] = slot
      return false
    }
    if !force && slot.tracker.delayBeforeNextRead(for: target, now: now, todayStart: dayStart) > 0 {
      slots[target.botId] = slot
      return false
    }
    slot.inFlight = true
    slots[target.botId] = slot
    return true
  }

  /// Clears an in-flight flag after cancellation without advancing the 60-second throttle.
  public mutating func cancelInFlight(botId: String) {
    slots[botId]?.inFlight = false
  }

  /// Finishes an in-flight read (pass `nil` on error, or `current: nil` if the host was
  /// deallocated while the request was suspended) and reports whether the displayed value changed.
  public mutating func finishRead(
    _ spend: BotSpend?,
    from requested: BotSpendTracker.Target,
    requestedDayStart: Double,
    current: BotSpendTracker.Target?,
    currentDayStart: Double,
    supported: Bool,
    at now: Date
  ) -> ReadOutcome {
    var slot = slots[requested.botId, default: Slot()]
    slot.inFlight = false
    guard let current else {
      slots[requested.botId] = slot
      return ReadOutcome(accepted: false, publishedChanged: false, published: slot.published)
    }
    _ = slot.tracker.expireIfDayChanged(todayStart: currentDayStart)
    if requested == current && requestedDayStart == currentDayStart {
      slot.tracker.recordAttempt(for: requested, dayStart: requestedDayStart, at: now)
    }
    let accepted: Bool
    if let spend {
      accepted = slot.tracker.accept(
        spend,
        from: requested,
        requestedDayStart: requestedDayStart,
        current: current,
        currentDayStart: currentDayStart,
        supported: supported
      )
    } else {
      accepted = false
    }
    let nextPublished = slot.tracker.displayedEntry(
      hostId: current.hostId,
      botId: requested.botId,
      supported: supported,
      todayStart: currentDayStart
    )
    let changed = slot.published != nextPublished
    slot.published = nextPublished
    slots[requested.botId] = slot
    return ReadOutcome(accepted: accepted, publishedChanged: changed, published: nextPublished)
  }

  /// Seconds until the next scheduled wake for `target`, capped at `todayRange.to`.
  public func nextSleepDelay(
    for target: BotSpendTracker.Target, now: Date, todayRange: DayRange
  ) -> TimeInterval {
    slots[target.botId]?.tracker.nextWakeDelay(for: target, now: now, todayRange: todayRange) ?? 0
  }

  /// Clears cached spend and cadence state across all Bots and returns the IDs whose display cleared.
  @discardableResult
  public mutating func clearAll() -> [String] {
    var cleared: [String] = []
    for botId in slots.keys.sorted() {
      guard var slot = slots[botId] else { continue }
      let hadPublished = slot.published != nil
      slot.tracker.clear()
      slot.inFlight = false
      slot.published = nil
      slots[botId] = slot
      if hadPublished { cleared.append(botId) }
    }
    return cleared
  }
}
