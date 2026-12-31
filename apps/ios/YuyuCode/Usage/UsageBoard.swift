import SwiftUI
import YuyuKit

/// Everything the statistics draw for the filters, worked out once when an answer or a filter
/// changes, so no view adds anything up.
struct UsageBoard {
  var previous: TokenParts?
  var unit: TrendUnit
  var metric: UsageMetric
  var buckets: [UsageBucket]
  var currentIndex: Int?
  var series: [UsageSeries] = []

  struct Row: Identifiable {
    var id: String
    /// Nil for no project or an unknown model.
    var name: String?
    var cacheShare: Double?
    var tokens = 0
    var requests = 0
    var cost: Double?
    var currencyCosts: [UsageCurrencyParts] = []
    /// The amount in the metric, by which the rows are ordered.
    var value = 0.0
    /// The place of an agent or a kind of token in its colors; nil for one colored by its rank.
    var color: Int?
    var on = false
  }

  struct Activity {
    /// Whole weeks, the last one this week's.
    var days: [Double]
    var tokens: [Int]
    var levels: [Int]
    var inside: ClosedRange<Double>?
    var active: Int
    var average: Double
    var weekday: (index: Int, share: Double)?
    var streaks: Streaks
  }

  struct Hours {
    var values: [Double]
    var peak: Int
  }

  static let activityDays = 365

  var ask: UsageAsk
  var calendar: UsageCalendar
  var today: Double
  var range: DayRange
  /// The first day with usage on any computer.
  var first: Double?
  var pricesAsOf: String
  var sources: [String: UsageSource]
  var parts: TokenParts
  var allParts: TokenParts
  var currencies: [String]
  var currencySymbols = UsageCurrencySymbols()
  var currency: String
  /// Active days, or the hours so far of one day.
  var activeDays: Int
  var dayCount: Int
  var hourly: Bool
  var needsHours: Bool
  var readingHours: Bool
  var isPreview: Bool
  /// The range ends with today.
  var current: Bool
  var rows: [UsageGroup: [Row]]
  var activity: Activity
  var hours: Hours?

  var kind: UsageMetric.Kind { metric.kind(ask.scope) }
  var empty: Bool { parts.total == 0 && parts.requests == 0 }

  static func periodParts(_ page: UsagePage, window: Bool) -> TokenParts {
    if window, let hours = page.hours {
      return hours.summary.currencyTotals(agent: nil)
    }
    return page.days(agent: nil).reduce(into: TokenParts()) { totals, day in
      if day.day >= page.range.from && day.day < page.range.to { totals.add(day.parts) }
    }
  }

  init(
    ask: UsageAsk, page: UsagePage, wide: UsagePage, models: UsagePage?, projects: UsagePage?, earlier: UsageSummary?,
    focus: UsageFocus?, metric: UsageMetric, names: UsageNames, now: Double,
    rawPage: UsagePage? = nil, rawWide: UsagePage? = nil, rawModels: UsagePage? = nil, rawProjects: UsagePage? = nil,
    currencies: [String] = [], currency: String = "USD", catalog: [String]
  ) {
    let calendar = page.calendar
    let scope = ask.scope
    let days = page.days(agent: nil)
    let fine = page.hours.map {
      (starts: $0.starts, totals: calendar.dayTotals($0.summary, starts: $0.starts, agent: nil))
    }
    let hourly = fine.map { Self.isHourly($0.starts) } ?? false
    // A plan window starts and ends within a day, so its days are the clipped ones.
    let clipped = ask.span != nil ? fine?.totals : nil
    let inRange = clipped ?? days.filter { $0.day >= page.range.from && $0.day < page.range.to }
    let current = page.range.from <= page.today && page.range.to > page.today

    let unprojected = rawPage ?? page
    let rawFine = unprojected.hours.map {
      calendar.dayTotals($0.summary, starts: $0.starts, agent: nil)
    }
    let rawInRange =
      (ask.span != nil ? rawFine : nil)
      ?? unprojected.days(agent: nil).filter { $0.day >= unprojected.range.from && $0.day < unprojected.range.to }
    let computedAllParts = rawInRange.reduce(into: TokenParts()) { $0.add($1.parts) }
    let resolvedCurrencies = currencies.isEmpty ? computedAllParts.pricedCurrencies.map(\.currency) : currencies

    self.ask = ask
    self.calendar = calendar
    self.hourly = hourly
    needsHours = page.needsHourlySummary
    readingHours = page.readingHours
    isPreview = page.isPreview
    self.current = current
    today = page.today
    range = page.range
    first = page.summary.first
    pricesAsOf = page.summary.pricesAsOf
    sources = page.summary.sources
    parts = inRange.reduce(into: TokenParts()) { $0.add($1.parts) }
    allParts = computedAllParts
    self.currencies = resolvedCurrencies
    self.currency = currency
    activeDays = inRange.count { $0.total > 0 }
    dayCount = inRange.count
    // The figures, and what they are against.
    let before = ask.span == nil ? Self.before(ask.range, page.range, calendar) : nil
    let compared: TokenParts? =
      if ask.span == nil, ask.range == .days(1) {
        earlier.map { $0.days.reduce(into: TokenParts()) { $0.add($1.parts) } }
      } else if let before, let first = page.summary.first, calendar.day(of: first) <= before.from {
        unprojected.days(agent: nil).filter { $0.day >= before.from && $0.day < before.to }.reduce(into: TokenParts()) {
          $0.add($1.parts)
        }
      } else {
        nil
      }
    previous = compared
    self.metric = metric
    let bars: [TrendBar]
    if let fine {
      unit = hourly ? .hour : .day
      bars = calendar.hourBars(fine.totals, starts: fine.starts, metric: metric, scope: scope)
    } else {
      let trend = calendar.trend(days, range: page.range, metric: metric, scope: scope)
      unit = trend.unit
      bars = trend.bars
    }
    let unfiltered = rawWide ?? wide
    let legendDays =
      unfiltered.hours.map {
        calendar.dayTotals($0.summary, starts: $0.starts, agent: nil)
      } ?? unfiltered.days(agent: nil)
    buckets = UsageBucket.collect(bars, selected: rawFine ?? rawInRange, wide: legendDays)
    currentIndex = bars.lastIndex { $0.from <= now }

    // The breakdowns. Each lists everything but the filter of its own kind, and marks that one.
    let models = models ?? page
    let projects = projects ?? page
    let rawModelSource = rawModels ?? rawPage ?? models
    let rawProjectSource = rawProjects ?? rawPage ?? projects
    let rawWideSource = rawWide ?? wide
    var rows: [UsageGroup: [Row]] = [:]
    rows[.model] = Self.rows(
      models.summary.models.map { ($0.model, $0.model.isEmpty ? nil : $0.model, $0.parts) },
      raw: rawModelSource.summary.models.map { ($0.model, $0.parts) },
      metric, scope, on: ask.model)
    rows[.project] = Self.rows(
      projects.summary.projects.map { row in
        let path = row.scratch ? "" : row.project ?? ""
        return (path, path.isEmpty ? nil : names.projectName(path), row.parts)
      },
      raw: rawProjectSource.summary.projects.map { row in
        let path = row.scratch ? "" : row.project ?? ""
        return (path, row.parts)
      },
      metric, scope, on: ask.project)
    let agents: [DayUsage] = wide.hours.map(\.summary.days) ?? Self.days(wide)
    let rawAgents: [DayUsage] = rawWideSource.hours.map(\.summary.days) ?? Self.days(rawWideSource)
    let chosen = focus.map { Set($0.places.values.flatMap(\.self)) }
    rows[.agent] = Self.rows(
      agents.filter { !$0.agentId.isEmpty }.map { ($0.agentId, nil, $0.parts) },
      raw: rawAgents.map { ($0.agentId, $0.parts) },
      metric, scope, on: nil
    ).map { row in
      var row = row
      row.color = names.order.firstIndex(of: row.id) ?? names.order.count
      row.on = chosen?.contains(row.id) ?? false
      return row
    }
    series = UsageSeries.make(rows[.agent] ?? [], order: catalog)
    self.rows = rows

    activity = Self.activity(days, page: page, ask: ask)
    let clock: [Double] =
      if hourly, let fine {
        fine.totals.reduce(into: [Double](repeating: 0, count: 24)) { sums, hour in
          let index = calendar.calendar.component(.hour, from: UsageFormat.date(hour.day))
          sums[index] += metric.value(hour.parts, scope) ?? 0
        }
      } else {
        UsageCalendar.hourValues(page.chartClock, agent: nil, metric: metric, scope: scope)
      }
    if let peak = clock.indices.max(by: { clock[$0] < clock[$1] }), clock[peak] > 0 {
      hours = Hours(values: clock, peak: peak)
    } else {
      hours = nil
    }
  }

  /// The range the figures are compared with: as many days, right before. A year and all time
  /// have none.
  static func before(_ choice: UsageRange, _ range: DayRange, _ calendar: UsageCalendar) -> DayRange? {
    switch choice {
    case .all, .days(1), .days(365): return nil
    case .days, .custom:
      let days = calendar.days(from: range.from, to: range.to)
      guard days > 0, days <= UsageCalendar.dailyBars * 2 else { return nil }
      return DayRange(from: calendar.add(days: -days, to: range.from), to: range.from)
    }
  }

  /// The hours of one day or of a short plan window, or the days a longer window cuts; nil when
  /// whole days do.
  static func fineStarts(_ ask: UsageAsk, _ range: DayRange, today: Double, _ calendar: UsageCalendar) -> [Double]? {
    guard let span = ask.span else { return calendar.isOneDay(range) ? calendar.hourStarts(range) : nil }
    if span.to - span.from <= 86_400_000 + 900_000 { return calendar.hourStarts(span) }
    let end = min(span.to, calendar.add(days: 1, to: today))
    let days = calendar.dayStarts(DayRange(from: calendar.day(of: span.from), to: calendar.add(days: 1, to: today)))
    return [span.from] + days.filter { $0 > span.from && $0 < end } + [end]
  }

  private static func isHourly(_ starts: [Double]) -> Bool {
    guard starts.count > 2 else { return true }
    return starts[2] - starts[1] <= 3_600_000
  }

  private static func days(_ page: UsagePage) -> [DayUsage] {
    page.summary.days.filter { row in
      page.starts.indices.contains(row.day) && page.starts[row.day] >= page.range.from
        && page.starts[row.day] < page.range.to
    }
  }

  private static func rows(
    _ list: [(id: String, name: String?, parts: TokenParts)],
    raw: [(id: String, parts: TokenParts)] = [],
    _ metric: UsageMetric, _ scope: UsageScope, on: String?
  ) -> [Row] {
    var rawTotals: [String: TokenParts] = [:]
    for (id, parts) in raw { rawTotals[id, default: TokenParts()].add(parts) }
    var rows: [String: Row] = [:]
    for (id, name, parts) in list {
      var row = rows[id] ?? Row(id: id, name: name, on: id == on)
      row.tokens += parts.total
      row.requests += scope == .kettu ? parts.turns : parts.requests
      if let cost = parts.cost, cost.isFinite { row.cost = (row.cost ?? 0) + max(0, cost) }
      row.value += GeometrySafety.nonNegativeFinite(metric.value(parts, scope) ?? 0)
      rows[id] = row
    }
    return rows.values.filter { $0.tokens > 0 || $0.requests > 0 }
      .map { row in
        var row = row
        row.cacheShare = rawTotals[row.id]?.inputCacheShare
        row.currencyCosts = rawTotals[row.id]?.pricedCurrencies ?? []
        return row
      }
      .sorted { $0.value == $1.value ? $0.id < $1.id : $0.value > $1.value }
  }

  private static func activity(_ days: [DayTotal], page: UsagePage, ask: UsageAsk) -> Activity {
    let calendar = page.calendar
    let heat = calendar.heatmapRange(today: page.today)
    let shown = days.filter { $0.day >= heat.from && $0.day < heat.to }
    let year = DayRange(from: calendar.add(days: 1 - activityDays, to: page.today), to: heat.to)
    let used = shown.filter { $0.day >= year.from && $0.total > 0 }
    let whole = ask.span == nil && (ask.range == .days(365) || ask.range == .all)
    return Activity(
      days: shown.map(\.day), tokens: shown.map(\.total),
      levels: UsageCalendar.heatLevels(shown.map { Double($0.total) }),
      inside: whole
        ? nil : calendar.day(of: page.range.from)...max(calendar.day(of: page.range.from), page.range.to - 1),
      active: used.count, average: Double(used.reduce(0) { $0 + $1.total }) / Double(max(1, used.count)),
      weekday: calendar.busiestWeekday(shown, range: year).map { ($0.weekday, $0.share) },
      streaks: calendar.streaks(shown, range: year, today: page.today))
  }
}

/// Precompute spending from the unfiltered record already in memory.
struct UsageSpending {
  var month: [UsageCurrencyParts]
  var week: [UsageCurrencyParts]
  let dailyCosts: [Double]

  init(_ page: UsagePage, now: Double) {
    let today = page.calendar.day(of: now)
    let days = page.days(agent: nil)
    let start = page.calendar.add(days: -29, to: today)
    let weekStart = page.calendar.add(days: -6, to: today)
    let recent = days.filter { $0.day >= start && $0.day <= today }
    month = recent.reduce(into: TokenParts()) { $0.add($1.parts) }.pricedCurrencies
    week = recent.filter { $0.day >= weekStart }.reduce(into: TokenParts()) { $0.add($1.parts) }.pricedCurrencies
    dailyCosts = UsagePageRules.dailyCosts(recent, totals: month)
  }
}

/// The statistics' own words.
enum UsageWords {
  /// What stretch of time a bar is: "14:00 – 15:00", "Thu, Dec 17", "Dec 7 – Dec 13".
  static func bar(_ bar: UsageBucket, _ calendar: UsageCalendar) -> String {
    if bar.to - bar.from < 20 * 3_600_000 { return "\(UsageFormat.clock(bar.from)) – \(UsageFormat.clock(bar.to))" }
    if bar.to <= calendar.add(days: 1, to: bar.from) { return UsageFormat.weekdayDay(bar.from) }
    return span(DayRange(from: bar.from, to: bar.to), calendar)
  }

  static func part(_ index: Int) -> String {
    switch index {
    case 0: String(localized: "Cache read")
    case 1: String(localized: "Cache write")
    case 2: String(localized: "Input")
    case 3: String(localized: "Output")
    default: String(localized: "Reasoning")
    }
  }

  static func metric(_ kind: UsageMetric.Kind) -> String {
    switch kind {
    case .tokens: String(localized: "Tokens")
    case .requests: String(localized: "Requests")
    case .turns: String(localized: "Turns")
    case .cost: String(localized: "Cost")
    }
  }

  static func segment(_ range: UsageRange) -> String {
    switch range {
    case .days(1): String(localized: "Today")
    case .days(7): String(localized: "7d")
    case .days(30): String(localized: "30d")
    case .days(90): String(localized: "90d")
    case .days(365): String(localized: "1y")
    case .days(let n): String(localized: "\(n)d")
    case .all: String(localized: "All")
    case .custom: String(localized: "Custom")
    }
  }

  /// An amount in the metric, compact.
  static func value(_ value: Double, _ kind: UsageMetric.Kind, currency: String = "USD", symbols: UsageCurrencySymbols)
    -> String
  {
    switch kind {
    case .tokens: UsageFormat.tokenFigure(value)
    case .requests, .turns: UsageFormat.figure(value)
    case .cost: UsageFormat.cost(value, currency, symbols: symbols)
    }
  }

  /// Formats one or more per-currency totals without adding distinct currencies together.
  static func ordered(_ entries: [UsageCurrencyParts]) -> [UsageCurrencyParts] {
    entries.sorted { $0.currency == "CNY" && $1.currency != "CNY" }
  }

  static func costSummary(_ currencies: [UsageCurrencyParts], fallback: Double? = nil, symbols: UsageCurrencySymbols)
    -> String?
  {
    let items = ordered(currencies).compactMap { entry in
      entry.parts.cost.map { UsageFormat.cost($0, entry.currency, symbols: symbols) }
    }
    if !items.isEmpty { return items.joined(separator: " + ") }
    return fallback.map { UsageFormat.usd($0, symbols: symbols) }
  }

  /// Compact single-currency cost for table cells.
  static func costShort(_ amount: Double, _ currency: String, symbols: UsageCurrencySymbols) -> String {
    if currency == "USD" { return UsageFormat.compactCost(amount, currency, symbols: symbols) }
    return UsageFormat.cost(amount, currency, symbols: symbols)
  }

  /// Compact per-currency costs for table cells.
  static func costShortSummary(
    _ currencies: [UsageCurrencyParts], fallback: Double? = nil, symbols: UsageCurrencySymbols
  ) -> String? {
    let items = ordered(currencies).compactMap { entry in
      entry.parts.cost.map { costShort($0, entry.currency, symbols: symbols) }
    }
    if !items.isEmpty { return items.joined(separator: " + ") }
    return fallback.map { costShort($0, "USD", symbols: symbols) }
  }

  /// Formats cache savings per currency without collapsing distinct currencies.
  static func savedSummary(_ currencies: [UsageCurrencyParts], fallback: Double = 0, symbols: UsageCurrencySymbols)
    -> String?
  {
    let items = ordered(currencies).compactMap { entry -> String? in
      guard entry.parts.cacheSaved >= 0.01 else { return nil }
      return costShort(entry.parts.cacheSaved, entry.currency, symbols: symbols)
    }
    if !items.isEmpty { return items.joined(separator: " + ") }
    return fallback >= 0.01 ? costShort(fallback, "USD", symbols: symbols) : nil
  }

  static func span(_ range: DayRange, _ calendar: UsageCalendar) -> String {
    let last = calendar.add(days: -1, to: range.to)
    guard last > range.from else { return UsageFormat.day(range.from) }
    return "\(UsageFormat.day(range.from)) – \(UsageFormat.day(last))"
  }
}
