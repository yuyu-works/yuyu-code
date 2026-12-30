import SwiftUI
import YuyuKit

/// A single selection drives the three figures, stacked bars and vendor legend.
struct UsageTrendCard: View {
  let board: UsageBoard
  let names: UsageNames
  let rangeText: String
  let model: UsagePageModel
  let hosts: [HostModel]
  @State private var hidden: Set<String> = []
  @State private var picked: Int?
  @Environment(\.dynamicTypeSize) private var typeSize

  private var trend: UsageBoard.Trend { board.trend }

  private var activeCurrencies: [String] {
    board.currencies.isEmpty ? board.parts.pricedCurrencies.map(\.currency) : board.currencies
  }

  private var activeCurrency: String {
    if activeCurrencies.isEmpty || activeCurrencies.contains(board.currency) { return board.currency }
    return activeCurrencies.first ?? "USD"
  }

  private func valueText(_ value: Double) -> String {
    UsageWords.value(value, trend.kind, currency: activeCurrency, symbols: board.currencySymbols)
  }

  var body: some View {
    let plot = UsagePlot(trend, hidden: hidden)
    let bar = picked.flatMap { trend.bars.indices.contains($0) ? trend.bars[$0] : nil }
    VStack(alignment: .leading, spacing: 0) {
      UsageFigures(board: board, metric: model.metric, picked: picked) {
        picked = nil
        model.choose(metric: $0)
      }
      VStack(alignment: .leading, spacing: 0) {
        if model.behind {
          UsageMeta(text: Text(verbatim: rangeText)).padding(.top, 8)
        }
        if board.needsHours {
          waiting.padding(.top, 12)
        } else if !board.isPreview {
          chart(plot, bar)
        }
      }
      .padding(.horizontal, 12)
    }
    .padding(.horizontal, 6).padding(.top, 6).padding(.bottom, 14)
    .modifier(UsageSurface())
    .onChange(of: trend.bars) { picked = nil }
    .onChange(of: trend.series.map(\.id)) { hidden = [] }
  }

  @ViewBuilder private var waiting: some View {
    if model.loading && (board.readingHours || model.showingSaved || board.isPreview) {
      Text("Reading…").foregroundStyle(Palette.ink3)
    } else if hosts.contains(where: \.state.isConnected) {
      HStack {
        Text("By hour").foregroundStyle(Palette.ink3)
        UsageAction(title: Text("Try again")) { model.load() }
      }
    } else {
      Text("Not known for this range while the computer is offline.").foregroundStyle(Palette.ink3)
    }
  }

  @ViewBuilder private func chart(_ plot: UsagePlot, _ bar: UsageBoard.Trend.Bar?) -> some View {
    if trend.kind == .cost, activeCurrencies.count > 1 {
      PopButton {
        activeCurrencies.map { code in
          let cost = board.allParts.pricedCurrencies.first { $0.currency == code }?.parts.cost
          let value = cost.map { UsageFormat.cost($0, code, symbols: board.currencySymbols) }
          return .row(code, value: value, on: code == activeCurrency) { model.choose(currency: code) }
        }
      } label: {
        UsagePick(icon: .money, text: Text(verbatim: activeCurrency))
      }
      .buttonStyle(.plain)
    }
    UsagePlotView(
      plot: plot, picked: $picked, labels: labels, currency: activeCurrency, currencySymbols: board.currencySymbols
    )
    .padding(.top, 8)
    .accessibilityElement()
    .accessibilityLabel(Text(verbatim: "\(title), \(rangeText)"))
    .accessibilityValue(Text(verbatim: spoken(plot, bar)))
    .accessibilityAdjustableAction { step($0) }
    .accessibilityAction { picked = nil }
    legend(plot, bar)
    VStack(alignment: .leading, spacing: 0) {
      foot(plot)
      // The daily average and active days are already in the legend and caption.
      if trend.unit != .day || model.metric != .tokens || plot.average == nil {
        UsageMeta(text: detail(model.metric)).padding(.top, 3)
      }
    }
    .opacity(bar == nil ? 1 : 0)
    .overlay(alignment: .leading) {
      if let picked, let bar {
        UsageRead(name: name(bar), value: valueText(plot.totals[picked])).padding(.top, 7)
      }
    }
  }

  // MARK: Legend

  private func legend(_ plot: UsagePlot, _ bar: UsageBoard.Trend.Bar?) -> some View {
    let columns = Array(
      repeating: GridItem(.flexible(), spacing: 26), count: typeSize >= .xxxLarge ? 1 : 2)
    return LazyVGrid(columns: columns, spacing: 0) {
      ForEach(Array(trend.series.enumerated()), id: \.element.id) { index, series in
        let off = hidden.contains(series.id)
        let value = bar?.values[index] ?? trend.bars.reduce(0) { $0 + $1.values[index] }
        Button {
          toggle(series.id)
        } label: {
          HStack(spacing: 0) {
            AgentMark(series.id, size: 15).foregroundStyle(series.color).accessibilityHidden(true)
              .padding(.trailing, 7)
            Text(verbatim: UsageWords.vendorName(series.id, names: names)).lineLimit(1).minimumScaleFactor(0.7)
            Spacer(minLength: 4)
            Text(verbatim: valueText(value)).fontWeight(.semibold).strikethrough(off)
              .foregroundStyle(Palette.ink).lineLimit(1).layoutPriority(1)
          }
          .frame(minHeight: 27)
          .opacity(off ? 0.4 : 1)
          .contentShape(Rectangle().inset(by: -3))
        }
        .buttonStyle(.plain)
        .accessibilityValue(Text(verbatim: valueText(value)))
        .accessibilityAddTraits(off ? [] : .isSelected)
        .accessibilityHint(off ? Text("Shows it in the chart") : Text("Hides it in the chart"))
      }
      if let average = plot.average {
        HStack(spacing: 7) {
          DashMark().stroke(Palette.ink.opacity(0.55), style: StrokeStyle(lineWidth: 1.5, dash: [2.6, 2]))
            .frame(width: 15, height: 2)
          Text(verbatim: averageName).lineLimit(1).minimumScaleFactor(0.8)
          Spacer(minLength: 4)
          if case .line(let value) = average {
            Text(verbatim: valueText(value)).fontWeight(.semibold).foregroundStyle(Palette.ink)
          }
        }
        .frame(minHeight: 27)
        .accessibilityElement(children: .combine)
      }
    }
    .font(Typography.scaled(13.5, relativeTo: .footnote)).tracking(-0.14).monospacedDigit()
    .foregroundStyle(Palette.ink2).lineLimit(1).minimumScaleFactor(0.7)
    .padding(.top, 10)
  }

  private func toggle(_ id: String) {
    picked = nil
    if hidden.contains(id) {
      hidden.remove(id)
    } else if hidden.count < trend.series.count - 1 {
      hidden.insert(id)
    }
  }

  // MARK: Words

  private var title: String {
    let metric = UsageWords.metric(trend.kind)
    return switch trend.unit {
    case .hour: String(localized: "\(metric) per hour")
    case .day: String(localized: "\(metric) per day")
    case .week: String(localized: "\(metric) per week")
    case .month: String(localized: "\(metric) per month")
    }
  }

  private var averageName: String {
    switch trend.unit {
    case .hour: String(localized: "30-day average")
    case .day: String(localized: "Daily average")
    case .week: String(localized: "Weekly average")
    case .month: String(localized: "Monthly average")
    }
  }

  /// "Thu, Dec 17", "Dec 7 – Dec 13", "14:00 – 15:00".
  private func name(_ bar: UsageBoard.Trend.Bar) -> String {
    switch trend.unit {
    case .hour: "\(UsageFormat.clock(bar.from)) – \(UsageFormat.clock(bar.to))"
    case .day: UsageFormat.weekdayDay(bar.from)
    case .week: UsageWords.span(DayRange(from: bar.from, to: bar.to), board.calendar)
    case .month: UsageFormat.date(bar.from).formatted(.dateTime.month(.wide).year())
    }
  }

  /// "9:00", or "9 AM" where the clock counts to 12; a plan window's hours keep their minutes.
  private func hour(_ at: Double) -> String {
    let parts = board.calendar.calendar.dateComponents([.hour, .minute], from: UsageFormat.date(at))
    guard parts.minute == 0, let hour = parts.hour else { return UsageFormat.clock(at) }
    return UsageFormat.axisHour(hour)
  }

  private func foot(_ plot: UsagePlot) -> some View {
    UsageFoot {
      if let best = plot.best {
        let bar = trend.bars[best]
        let when =
          switch trend.unit {
          case .hour: hour(bar.from)
          case .month: UsageFormat.date(bar.from).formatted(.dateTime.month(.abbreviated).year())
          default: UsageFormat.day(bar.from)
          }
        Text("Peak \(when) · \(valueText(plot.totals[best]))", tableName: "Yuyu")
      }
      let begun = trend.bars.count { !$0.later }
      let days = Text.figure(String(localized: "\("\(plot.used)") of \("\(begun)")"))
      switch trend.unit {
      case .hour: Text("Used in \(days) hours")
      case .day: Text("Used on \(days) days")
      case .week: Text("Used in \(days) weeks")
      case .month: Text("Used in \(days) months")
      }
    }
  }

  private func spoken(_ plot: UsagePlot, _ bar: UsageBoard.Trend.Bar?) -> String {
    if let picked, let bar { return "\(name(bar)), \(valueText(plot.totals[picked]))" }
    guard let best = plot.best else { return "" }
    return String(
      localized: "Busiest \(name(trend.bars[best])), \(valueText(plot.totals[best]))")
  }

  private func step(_ direction: AccessibilityAdjustmentDirection) {
    let last = trend.bars.lastIndex { !$0.later } ?? 0
    switch direction {
    case .increment: picked = min(last, (picked ?? last - 1) + 1)
    case .decrement: picked = max(0, (picked ?? last + 1) - 1)
    @unknown default: break
    }
  }

  // MARK: Labels

  /// The words under the bars: the weekdays of a week, every seventh day of a month, and so on,
  /// counted back from the last bar.
  private var labels: [UsagePlotView.Label] {
    let bars = trend.bars
    guard let last = bars.last else { return [] }
    let calendar = board.calendar.calendar
    switch trend.unit {
    case .hour:
      if bars.count <= 8 { return bars.indices.map { .init(index: $0, text: UsageFormat.clock(bars[$0].from)) } }
      return bars.indices.compactMap { index in
        let parts = calendar.dateComponents([.hour, .minute], from: UsageFormat.date(bars[index].from))
        guard parts.minute == 0, let hour = parts.hour, hour % 6 == 0 else { return nil }
        return .init(index: index, text: UsageFormat.axisHour(hour), leading: index == 0)
      }
    case .day where bars.count <= 8:
      return bars.indices.map { index in
        bars[index].now
          ? .init(index: index, text: String(localized: "Today"), strong: true)
          : .init(
            index: index, text: UsageFormat.date(bars[index].from).formatted(.dateTime.weekday(.abbreviated)))
      }
    case .day where bars.count <= 31:
      return stride(from: 0, to: bars.count, by: 7).map { index in
        let date = UsageFormat.date(bars[index].from)
        let month =
          index == 0 || !calendar.isDate(date, equalTo: UsageFormat.date(bars[index - 7].from), toGranularity: .month)
        let text = month ? date.formatted(.dateTime.month(.abbreviated).day()) : date.formatted(.dateTime.day())
        return .init(index: index, text: text, leading: index == 0)
      }
    default:
      let step = trend.unit == .week ? 13 : trend.unit == .month ? max(1, bars.count / 4) : bars.count > 40 ? 28 : 7
      return stride(from: bars.count - 1, to: 0, by: -step).map { index in
        if index == bars.count - 1, last.now {
          let text =
            switch trend.unit {
            case .week: String(localized: "This week")
            case .month: String(localized: "This month")
            default: String(localized: "Today")
            }
          return .init(index: index, text: text, strong: true, trailing: true)
        }
        let date = UsageFormat.date(bars[index].from)
        let text =
          trend.unit == .month
          ? date.formatted(.dateTime.month(.abbreviated).year(.twoDigits))
          : date.formatted(.dateTime.month(.abbreviated).day())
        return .init(index: index, text: text, trailing: index == bars.count - 1)
      }
    }
  }
}

private nonisolated struct DashMark: Shape {
  func path(in rect: CGRect) -> Path {
    Path {
      $0.move(to: CGPoint(x: rect.minX, y: rect.midY))
      $0.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
    }
  }
}

/// The trend's bars with the hidden agents left out, and the scale they stand on.
struct UsagePlot {
  enum Average {
    case line(Double)
    /// One for each bar, an hour's own.
    case steps([Double])
  }

  let trend: UsageBoard.Trend
  /// The places in the series that show.
  let shown: [Int]
  let totals: [Double]
  let used: Int
  let best: Int?
  let average: Average?
  let top: Double

  init(_ trend: UsageBoard.Trend, hidden: Set<String>) {
    self.trend = trend
    shown = trend.series.indices.filter { !hidden.contains(trend.series[$0].id) }
    let shown = shown
    let totals = trend.bars.map { bar in shown.reduce(0) { $0 + bar.values[$1] } }
    self.totals = totals
    used = totals.count { $0 > 0 }
    best = totals.indices.max { totals[$0] < totals[$1] }.flatMap { totals[$0] > 0 ? $0 : nil }
    var most = totals.max() ?? 0
    if let usual = trend.usual {
      let steps = trend.bars.indices.map { index in shown.reduce(0) { $0 + usual[$1][index] } }
      average = steps.contains { $0 > 0 } ? .steps(steps) : nil
      most = max(most, steps.max() ?? 0)
    } else if used > 1 {
      average = .line(totals.reduce(0, +) / Double(used))
    } else {
      average = nil
    }
    top = Self.scale(most)
  }

  /// A round top for the axis, with ticks at zero, half and full height.
  static func scale(_ most: Double) -> Double {
    guard most.isFinite, most > 0 else { return 1 }
    let unit = pow(10, floor(log10(most)))
    let steps = [1.0, 1.5, 2, 3, 4, 5, 6, 8, 10]
    return (steps.first { $0 * unit >= most * 0.999 } ?? 10) * unit
  }
}

/// The bars, drawn in one canvas.
struct UsagePlotView: View {
  struct Label: Hashable {
    var index: Int
    var text: String
    var strong = false
    var leading = false
    var trailing = false
  }

  let plot: UsagePlot
  @Binding var picked: Int?
  let labels: [Label]
  var currency: String = "USD"
  var currencySymbols: UsageCurrencySymbols
  @ScaledMetric(relativeTo: .caption2) private var scaledText: CGFloat = 11.5
  @State private var width: CGFloat = 0

  private let tall: CGFloat = 158
  private let head: CGFloat = 8
  private var text: CGFloat { min(scaledText, 17) }
  private var gutter: CGFloat {
    (plot.trend.kind == .cost && currencySymbols.qualifiedSymbol(currency) != nil ? 56 : 34) * max(1, text / 11.5)
  }

  var body: some View {
    // Read here rather than while drawing, so a change of unit redraws the axis.
    let unit = TokenUnitStore.shared.unit
    Canvas { context, size in draw(context, size, unit) }
      .frame(height: tall + text + 13)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        width = $0
      }
      .contentShape(Rectangle())
      .onTapGesture(coordinateSpace: .local) { point in
        let next = index(point)
        picked = picked == next ? nil : next
      }
      .modifier(UsageReader(read: $picked, part: index))
  }

  private func index(_ point: CGPoint) -> Int? {
    let count = plot.trend.bars.count
    guard count > 0, width > gutter else { return nil }
    let index = min(count - 1, max(0, Int(point.x / (width - gutter) * CGFloat(count))))
    return plot.trend.bars[index].later ? nil : index
  }

  private func draw(_ context: GraphicsContext, _ size: CGSize, _ unit: TokenUnit) {
    let trend = plot.trend
    let bars = trend.bars
    guard !bars.isEmpty, size.width > gutter else { return }
    let step = (size.width - gutter) / CGFloat(bars.count)
    let wide = step - min(3, step * 0.32)
    func y(_ value: Double) -> CGFloat { tall - CGFloat(value / plot.top) * (tall - head) }
    func label(_ text: String, _ color: Color = Palette.ink3) -> GraphicsContext.ResolvedText {
      context.resolve(Text(verbatim: text).font(.system(size: self.text)).foregroundStyle(color))
    }

    for part in 0...2 {
      let value = plot.top * Double(part) / 2
      var line = Path()
      line.move(to: CGPoint(x: 0, y: y(value)))
      line.addLine(to: CGPoint(x: size.width - gutter, y: y(value)))
      context.stroke(line, with: .color(Palette.line), lineWidth: 0.5)
      let name =
        part == 0
        ? "0"
        : trend.kind == .cost
          ? UsageFormat.compactCost(value, currency, symbols: currencySymbols)
          : trend.kind == .tokens
            ? unit.text(value, followingLanguage: UsageFormat.figure) : UsageFormat.figure(value)
      context.draw(label(name), at: CGPoint(x: size.width, y: y(value)), anchor: .trailing)
    }

    for (index, bar) in bars.enumerated() where plot.totals[index] > 0 {
      let x = CGFloat(index) * step + (step - wide) / 2
      let on = picked == index
      let segments = plot.shown.filter { bar.values[$0] > 0 }
      var sum = 0.0
      for (order, place) in segments.enumerated() {
        let low = y(sum)
        sum += bar.values[place]
        let last = order == segments.count - 1
        let height = max(0.6, low - y(sum) - (last ? 0 : 1))
        let rect = CGRect(x: x, y: last ? y(sum) : low - height, width: wide, height: height)
        let round = last ? min(2.5, height, wide / 2) : 0
        context.fill(
          Path(
            roundedRect: rect,
            cornerRadii: RectangleCornerRadii(topLeading: round, topTrailing: round)),
          with: .color(
            picked == nil || on ? trend.series[place].color : Palette.ink.opacity(0.17)))
      }
    }

    switch plot.average {
    case .line(let value)?:
      var line = Path()
      line.move(to: CGPoint(x: 0, y: y(value)))
      line.addLine(to: CGPoint(x: size.width - gutter, y: y(value)))
      context.stroke(
        line, with: .color(Palette.ink.opacity(0.45)), style: StrokeStyle(lineWidth: 1.3, dash: [4, 3]))
    case .steps(let values)?:
      var line = Path()
      for (index, value) in values.enumerated() {
        let x = CGFloat(index) * step
        line.move(to: CGPoint(x: x + 1.5, y: y(value)))
        line.addLine(to: CGPoint(x: x + step - 1.5, y: y(value)))
      }
      context.stroke(
        line, with: .color(Palette.ink.opacity(0.45)), style: StrokeStyle(lineWidth: 1.3, lineCap: .round))
    case nil: break
    }

    // The words under the bars, from the last one back while they do not touch.
    var room = CGFloat.infinity
    for each in labels.sorted(by: { $0.index > $1.index }) {
      let words = label(each.text, each.strong ? Palette.ink : Palette.ink3)
      let wide = words.measure(in: size).width
      let middle = (CGFloat(each.index) + 0.5) * step
      let x =
        each.trailing
        ? size.width - gutter - wide : each.leading ? 0 : min(size.width - gutter - wide, max(0, middle - wide / 2))
      guard x + wide + 6 <= room else { continue }
      context.draw(words, at: CGPoint(x: x, y: tall + 7), anchor: .topLeading)
      room = x
    }
  }

}
