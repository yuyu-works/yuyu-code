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

/// Guards daily Bot spend display and polling against stale host/Bot responses, unsupported
/// hosts, rapid page transitions, and refreshes more frequent than once per minute.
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
  private var lastFetchAt: Date?
  private var lastFetchTarget: Target?

  public init() {}

  /// Returns the spend to display for `(hostId, botId)`, or `nil` when unsupported or from another target.
  public func displayed(hostId: String, botId: String, supported: Bool) -> BotSpend? {
    guard supported, let loadedTarget, loadedTarget.hostId == hostId, loadedTarget.botId == botId else {
      return nil
    }
    return loadedSpend
  }

  /// Drops any cached spend or cadence state that belongs to another `(hostId, botId)`.
  public mutating func align(hostId: String, botId: String) {
    if let loadedTarget, loadedTarget.hostId != hostId || loadedTarget.botId != botId {
      self.loadedTarget = nil
      self.loadedSpend = nil
    }
    if let lastFetchTarget, lastFetchTarget.hostId != hostId || lastFetchTarget.botId != botId {
      self.lastFetchTarget = nil
      self.lastFetchAt = nil
    }
  }

  /// Seconds to wait before the next automatic read for `target` (`0` means read now).
  public func delayBeforeNextRead(for target: Target, now: Date) -> TimeInterval {
    guard lastFetchTarget == target, let lastFetchAt else { return 0 }
    let elapsed = now.timeIntervalSince(lastFetchAt)
    guard elapsed >= 0 else { return 0 }
    return max(0, Self.refreshInterval - elapsed)
  }

  /// Records that a read for `target` settled at `now`.
  public mutating func recordAttempt(for target: Target, at now: Date) {
    lastFetchTarget = target
    lastFetchAt = now
  }

  /// Applies a completed read only if the current target, connection generation, and support still match.
  @discardableResult
  public mutating func accept(
    _ spend: BotSpend,
    from requested: Target,
    current: Target,
    supported: Bool
  ) -> Bool {
    guard supported, requested == current else { return false }
    loadedTarget = requested
    loadedSpend = spend
    return true
  }
}
