import SwiftUI
import YuyuKit

/// Everything the statistics draw for the filters, worked out once when an answer or a filter
/// changes, so no view adds anything up.
struct UsageBoard {
  struct Figure {
    var value: Double?
    /// Against the same number of days before, 0.42 for 42% more; nil when there is nothing to
    /// compare with.
    var change: Double?
    /// The range in at most 60 bars.
    var spark: [SparkBar]
  }

  struct Trend {
    struct Bar: Hashable {
      var from: Double
      var to: Double
      /// A value for each of `series`.
      var values: [Double]
      var weekend = false
      /// The day, week or hour under way.
      var now = false
      /// Not begun yet.
      var later = false
    }

    struct Series: Hashable, Identifiable {
      var id: String
      var color: Int
    }

    var unit: TrendUnit
    var kind: UsageMetric.Kind
    var series: [Series]
    var bars: [Bar]
    /// What each of `series` uses in each bar's hour on an average day of the last 30.
    var usual: [[Double]]?
  }

  struct Row: Identifiable {
    var id: String
    /// Nil for no project or an unknown model.
    var name: String?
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
    var quietest: Int
    /// The nine hours in a row that hold the most; nil for a single day.
    var busiest: (from: Int, share: Double)?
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
  var figures: [UsageMetric: Figure]
  /// Active days, or the hours so far of one day.
  var units: Int
  var activeDays: Int
  var dayCount: Int
  var hourly: Bool
  var needsHours: Bool
  var readingHours: Bool
  var isPreview: Bool
  /// The range ends with today.
  var current: Bool
  var trend: Trend
  var rows: [UsageGroup: [Row]]
  var activity: Activity
  var hours: Hours?

  var kind: UsageMetric.Kind { trend.kind }
  var empty: Bool { parts.total == 0 && parts.requests == 0 }

  init(
    ask: UsageAsk, page: UsagePage, wide: UsagePage, models: UsagePage?, projects: UsagePage?, earlier: UsageSummary?,
    focus: UsageFocus?, metric: UsageMetric, names: UsageNames, now: Double,
    rawPage: UsagePage? = nil, rawWide: UsagePage? = nil, rawModels: UsagePage? = nil, rawProjects: UsagePage? = nil,
    currencies: [String] = [], currency: String = "USD"
  ) {
    let calendar = page.calendar
    let scope = ask.scope
    let days = page.days(agent: nil)
    let fine = page.figureBuckets(span: ask.span, now: now)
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
    units =
      hourly
      ? max(1, fine?.begun ?? 1)
      : max(1, activeDays)

    // The figures, and what they are against.
    let before = ask.span == nil ? Self.before(ask.range, page.range, calendar) : nil
    let compared: TokenParts? =
      if ask.span == nil, ask.range == .days(1) {
        earlier.map { $0.days.reduce(into: TokenParts()) { $0.add($1.parts) } }
      } else if let before, let first = page.summary.first, calendar.day(of: first) <= before.from {
        days.filter { $0.day >= before.from && $0.day < before.to }.reduce(into: TokenParts()) { $0.add($1.parts) }
      } else {
        nil
      }
    var figures: [UsageMetric: Figure] = [:]
    var bars: [TrendBar] = []
    var unit = TrendUnit.day
    for each in UsageMetric.allCases {
      let (its, found): (TrendUnit, [TrendBar]) =
        if let fine, hourly {
          (.hour, calendar.hourBars(fine.totals, starts: fine.starts, metric: each, scope: scope))
        } else if let fine {
          (.day, calendar.hourBars(fine.totals, starts: fine.starts, metric: each, scope: scope))
        } else {
          calendar.trend(days, range: page.range, metric: each, scope: scope)
        }
      if each == metric { (unit, bars) = (its, found) }
      let value = each.value(parts, scope)
      let was = compared.flatMap { each.value($0, scope) } ?? 0
      figures[each] = Figure(
        value: value, change: was > 0 ? value.map { $0 / was - 1 } : nil,
        spark: Self.squeezed(
          found.filter { $0.from <= now }.map { SparkBar(from: $0.from, to: $0.to, value: $0.total) }))
    }
    self.figures = figures

    // The trend, a stack of agents.
    // Size the pending legend from the agents already known for this day.
    let legendBars =
      needsHours && hourly ? calendar.trend(inRange, range: page.range, metric: metric, scope: scope).bars : bars
    let ids = UsageCalendar.series(legendBars, order: names.order)
    let series = ids.map { id in
      Trend.Series(id: id, color: names.order.firstIndex(of: id) ?? names.order.count)
    }
    let weekend = Set([1, 7])
    var usual: [[Double]]?
    if hourly, ask.span == nil {
      usual = ids.map { id in
        let hours = UsageCalendar.hourValues(page.summary.clock, agent: id, metric: metric, scope: scope)
        return bars.map { bar in
          hours[calendar.calendar.component(.hour, from: UsageFormat.date(bar.from))] / Double(UsageCalendar.clockDays)
        }
      }
    }
    trend = Trend(
      unit: unit, kind: metric.kind(scope), series: series,
      bars: bars.map { bar in
        Trend.Bar(
          from: bar.from, to: bar.to, values: ids.map { bar.byAgent[$0] ?? 0 },
          weekend: unit == .day
            && weekend.contains(calendar.calendar.component(.weekday, from: UsageFormat.date(bar.from))),
          now: bar.from <= now && bar.to > now, later: bar.from > now)
      }, usual: usual)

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
    let kinds = [parts.cacheRead, parts.cacheWrite, parts.input, parts.output, parts.reasoning]
    rows[.type] = kinds.enumerated().filter { $0.element > 0 }.map { index, tokens in
      Row(id: "\(index)", name: UsageWords.part(index), tokens: tokens, value: Double(tokens), color: index)
    }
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
      let lowest = clock.indices.filter { clock[$0] > 0 }.min { clock[$0] < clock[$1] } ?? peak
      hours = Hours(
        values: clock, peak: peak, quietest: lowest, busiest: hourly ? nil : UsageCalendar.busiestHours(clock))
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

  /// At most 60 bars, three days to one beyond that.
  private static func squeezed(_ bars: [SparkBar]) -> [SparkBar] {
    guard bars.count > 60 else { return bars }
    let size = max(3, Int((Double(bars.count) / 60).rounded(.up)))
    return stride(from: bars.count, to: 0, by: -size).reversed().map { end in
      let part = bars[max(0, end - size)..<end]
      return SparkBar(from: part[part.startIndex].from, to: bars[end - 1].to, value: part.reduce(0) { $0 + $1.value })
    }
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

/// One of a card's small bars: a stretch of time and its amount.
struct SparkBar: Hashable {
  var from: Double
  var to: Double
  var value: Double
  var cost: Double?
  var currencyCosts: [UsageCurrencyParts] = []
}

/// The statistics tile: today and the last 30 days of every agent, whatever the filters.
struct UsageTile {
  var today: Int
  var month: Int
  var cost: Double?
  var currencyCosts: [UsageCurrencyParts]
  var spark: [SparkBar]
  let dailyCosts: [Double]

  init(_ page: UsagePage, now: Double) {
    let today = page.calendar.day(of: now)
    let from = page.calendar.add(days: -29, to: today)
    let days = page.days(agent: nil).filter { $0.day >= from }
    self.today = days.last { $0.day == today }?.total ?? 0
    month = days.reduce(0) { $0 + $1.total }
    let summed = days.reduce(into: TokenParts()) { $0.add($1.parts) }
    currencyCosts = summed.pricedCurrencies
    dailyCosts = UsagePageRules.dailyCosts(days, totals: currencyCosts)
    cost = summed.cost.flatMap { $0.isFinite ? $0 : nil }
    spark = days.map {
      SparkBar(
        from: $0.day, to: page.calendar.add(days: 1, to: $0.day), value: Double($0.total),
        cost: $0.parts.cost.flatMap { $0.isFinite ? $0 : nil },
        currencyCosts: $0.parts.pricedCurrencies)
    }
  }
}

/// The statistics' own words.
enum UsageWords {
  /// What stretch of time a bar is: "14:00 – 15:00", "Thu, Dec 17", "Dec 7 – Dec 13".
  static func bar(_ bar: SparkBar, _ calendar: UsageCalendar) -> String {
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
  static func costSummary(_ currencies: [UsageCurrencyParts], fallback: Double? = nil, symbols: UsageCurrencySymbols)
    -> String?
  {
    let items = currencies.compactMap { entry in
      entry.parts.cost.map { UsageFormat.cost($0, entry.currency, symbols: symbols) }
    }
    if !items.isEmpty { return items.joined(separator: " · ") }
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
    let items = currencies.compactMap { entry in
      entry.parts.cost.map { costShort($0, entry.currency, symbols: symbols) }
    }
    if !items.isEmpty { return items.joined(separator: " · ") }
    return fallback.map { costShort($0, "USD", symbols: symbols) }
  }

  /// Formats cache savings per currency without collapsing distinct currencies.
  static func savedSummary(_ currencies: [UsageCurrencyParts], fallback: Double = 0, symbols: UsageCurrencySymbols)
    -> String?
  {
    let items = currencies.compactMap { entry -> String? in
      guard entry.parts.cacheSaved >= 0.01 else { return nil }
      return costShort(entry.parts.cacheSaved, entry.currency, symbols: symbols)
    }
    if !items.isEmpty { return items.joined(separator: " · ") }
    return fallback >= 0.01 ? costShort(fallback, "USD", symbols: symbols) : nil
  }

  /// Sums multiple per-currency cost lists by currency code without mixing currencies.
  static func mergeCurrencies(_ lists: [[UsageCurrencyParts]]) -> [UsageCurrencyParts] {
    var summed = TokenParts()
    for list in lists {
      var bucket = TokenParts()
      bucket.currencies = list
      summed.add(bucket)
    }
    return summed.pricedCurrencies
  }

  /// "Nov 23 – Dec 22", or one day alone.
  static func span(_ range: DayRange, _ calendar: UsageCalendar) -> String {
    let last = calendar.add(days: -1, to: range.to)
    guard last > range.from else { return UsageFormat.day(range.from) }
    return "\(UsageFormat.day(range.from)) – \(UsageFormat.day(last))"
  }
}
