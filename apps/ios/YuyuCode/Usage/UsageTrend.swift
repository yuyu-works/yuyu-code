import SwiftUI
import YuyuKit

nonisolated enum UsageProduct {
  static func name(_ id: String) -> String {
    let harness = AgentProviderRouting.harnessId(of: id)
    return switch harness {
    case "codex": "Codex"
    case "claude", "claude-code": "Claude"
    case "google": String(localized: "Google", table: "Yuyu")
    case "gemini": "Gemini CLI"
    case "antigravity": "Antigravity"
    case "opencode": "OpenCode"
    case "kimi": "Kimi"
    case "pi": "Pi"
    default: harness
    }
  }
}

struct UsageTrendCard: View {
  let board: UsageBoard
  let names: UsageNames
  let model: UsagePageModel
  @Binding var picked: Int?
  @Environment(\.dynamicTypeSize) private var type

  private var measure: UsageMeasure { model.measure }

  private var heading: String {
    let metric = measure.title(board.ask.scope)
    if ShownLanguage.locale.language.languageCode == "zh" {
      let name = measure == .tokens ? " " + metric : metric
      return switch board.unit {
      case .hour: "每小时的" + name
      case .day: "每天的" + name
      case .week: "每周的" + name
      case .month: "每月的" + name
      }
    }
    switch board.unit {
    case .hour: return String(localized: "\(metric) per hour")
    case .day: return String(localized: "\(metric) per day")
    case .week: return String(localized: "\(metric) per week")
    case .month: return String(localized: "\(metric) per month")
    }
  }

  private var averageName: String {
    if measure == .cache { return String(localized: "Average", table: "Yuyu") }
    switch board.unit {
    case .hour: return String(localized: "Hourly average", table: "Yuyu")
    case .day: return String(localized: "Daily avg.", table: "Yuyu")
    case .week: return String(localized: "Weekly avg.", table: "Yuyu")
    case .month: return String(localized: "Monthly avg.", table: "Yuyu")
    }
  }

  var body: some View {
    let plot = UsagePlot(board: board, measure: measure)
    UsageCard(title: Text(verbatim: heading), inlineHead: true) {
      if measure == .cost && board.currencies.count > 1 {
        UsageSegments(
          selection: Binding(get: { board.currency }, set: { model.choose(currency: $0) }),
          options: board.currencies, height: 26, inset: 10
        ) { code in
          Text(verbatim: board.currencySymbols.symbol(code))
        }
      }
      Spacer(minLength: 0)
      if let average = plot.average {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          Text(verbatim: averageName).font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
          UsageNumber.text(board.format(average, measure), 14).foregroundStyle(Palette.ink)
        }
      }
    } content: {
      UsagePlotView(board: board, plot: plot, picked: $picked)
        .padding(.top, 18)
      if !board.series.isEmpty { legend.padding(.top, 10) }
    }
    .onChange(of: board.range) { picked = nil }
    .onDisappear { picked = nil }
  }

  private var legend: some View {
    let bucket = picked.flatMap { board.buckets.indices.contains($0) ? board.buckets[$0] : nil }
    let values = board.series.map { series in
      let total =
        bucket.map { series.sum($0.legend) }
        ?? board.buckets.reduce(into: TokenParts()) {
          $0.add(series.sum($1.legend))
        }
      return board.format(board.amount(measure, total), measure)
    }
    return ViewThatFits(in: .horizontal) {
      if board.series.count <= 4 {
        HStack(spacing: 0) {
          ForEach(Array(board.series.enumerated()), id: \.element.id) { index, series in
            if index > 0 { Spacer(minLength: 6) }
            legendButton(series, values[index], grid: false)
          }
        }
      }
      let column = GridItem(.flexible(), spacing: 26)
      LazyVGrid(columns: Array(repeating: column, count: type.isAccessibilitySize ? 1 : 2), spacing: 1) {
        ForEach(Array(board.series.enumerated()), id: \.element.id) { index, series in
          legendButton(series, values[index], grid: true)
        }
      }
    }.buttonStyle(.plain)
  }

  private func legendButton(_ series: UsageSeries, _ value: String, grid: Bool) -> some View {
    let selected = model.focus.map { series.ids.contains($0.agentId) } ?? false
    return Group {
      if series.key == "other" {
        PopButton {
          otherAgents(series.ids)
        } label: {
          item(series, value, grid: grid)
        }
      } else {
        Button {
          if selected {
            model.choose(focus: nil)
          } else {
            var focus = UsageFocus.agent(series.id, hosts: names.hosts)
            focus.places = focus.places.mapValues { _ in Set(series.ids) }
            model.choose(focus: focus)
          }
        } label: {
          item(series, value, grid: grid)
        }
      }
    }
    .opacity(model.focus == nil || selected ? 1 : 0.35)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func otherAgents(_ ids: [String]) -> [PopItem] {
    let products = Dictionary(grouping: ids, by: UsageProduct.name)
    var indices: [String: Int] = [:]
    return ids.map { id in
      let product = UsageProduct.name(id)
      var detail: String?
      if let group = products[product], group.count > 1 {
        indices[product, default: 0] += 1
        let account = names.agentName(id)
        let unknown = account == id || account == product || account == String(localized: "Agent")
        detail = unknown ? "#\(indices[product, default: 0])" : account
      }
      return .row(product, art: AgentMark(id, size: 18), value: detail, on: model.focus?.agentId == id) {
        model.choose(focus: model.focus?.agentId == id ? nil : .agent(id, hosts: names.hosts))
      }
    }
  }

  private func item(_ series: UsageSeries, _ value: String, grid: Bool) -> some View {
    let name = HStack(spacing: 6) {
      if series.key == "other" {
        Image(icon: .more).font(Typography.icon(15)).foregroundStyle(Palette.ink3)
        Text("Other agents", tableName: "Yuyu")
      } else {
        AgentMark(series.id, size: 15)
        Text(verbatim: UsageProduct.name(series.key))
      }
    }
    .font(Typography.scaled(13.5, relativeTo: .body)).foregroundStyle(Palette.ink2)
    let number = UsageNumber.text(value, 14).foregroundStyle(Palette.ink)
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 0) {
        name
        if grid { Spacer(minLength: 6) }
        number.padding(.leading, grid ? 0 : 6)
      }
      VStack(alignment: .leading, spacing: 2) {
        name
        number
      }.frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(minHeight: 26).contentShape(Rectangle())
  }
}

private struct UsagePlot {
  let measure: UsageMeasure
  let amounts: [Double?]
  let stacks: [[Double]]
  let average: Double?
  let low, high: Double

  init(board: UsageBoard, measure: UsageMeasure) {
    self.measure = measure
    let values = board.buckets.map { board.amount(measure, $0.parts) }
    amounts = values
    if measure == .cache {
      stacks = []
      average = board.allParts.inputCacheShare
      low = min(0.8, floor((values.compactMap { $0 }.min() ?? 0.8) * 10) / 10)
      high = 1
    } else {
      stacks = board.buckets.map { bucket in
        board.series.map { board.amount(measure, $0.sum(bucket.agents)) ?? 0 }
      }
      let maximum = values.compactMap { $0 }.max() ?? 0
      let magnitude = pow(10.0, floor(log10(max(maximum, 0.000001))))
      low = 0
      high = maximum > 0 ? ([1.0, 2, 4, 6, 10].first { $0 * magnitude >= maximum } ?? 10) * magnitude : 1
      let count = max(1, (board.currentIndex ?? -1) + 1)
      average = values.compactMap { $0 }.isEmpty ? nil : values.compactMap { $0 }.reduce(0, +) / Double(count)
    }
  }

  func fraction(_ value: Double) -> CGFloat { min(1, max(0, (value - low) / (high - low))) }
}

private struct UsagePlotView: View {
  let board: UsageBoard
  let plot: UsagePlot
  @Binding var picked: Int?
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var width: CGFloat = 280

  var body: some View {
    HStack(alignment: .top, spacing: 6) {
      VStack(spacing: 10) {
        GeometryReader { geo in
          ZStack(alignment: .bottomLeading) {
            VStack(spacing: 0) {
              ForEach(0..<3, id: \.self) { index in
                if index > 0 { Spacer() }
                Rectangle().fill(Palette.line).frame(height: 0.5)
              }
            }
            if plot.measure == .cache { curve } else { bars(geo.size) }
            if let avg = plot.average, picked == nil {
              Path { path in
                path.move(to: CGPoint(x: 0, y: 1))
                path.addLine(to: CGPoint(x: geo.size.width, y: 1))
              }
              .stroke(Palette.ink.opacity(0.45), style: StrokeStyle(lineWidth: 1.3, dash: [3, 3]))
              .frame(height: 2)
              .offset(y: 1 - plot.fraction(avg) * geo.size.height)
            }
          }
          .animation(still ? nil : .timingCurve(0.22, 1, 0.36, 1, duration: 0.42), value: plot.amounts)
        }
        .frame(height: 150)
        .contentShape(Rectangle())
        .onGeometryChange(for: CGFloat.self) {
          $0.size.width
        } action: {
          width = $0
        }
        .usageReading($picked, count: board.buckets.count, width: width, inset: 0)
        ViewThatFits(in: .horizontal) {
          dates(labels)
          if let end = labels.last, end > 1 { dates([0, end]) }
          if let end = labels.last { dates([end]) }
        }
      }
      VStack(alignment: .trailing, spacing: 0) {
        ForEach(0..<3, id: \.self) { index in
          if index > 0 { Spacer() }
          let value = plot.high - Double(index) * (plot.high - plot.low) / 2
          UsageNumber.text(tick(value), 11.5, regular: true)
            .fixedSize().frame(height: 0)
        }
      }.frame(minWidth: 28, alignment: .trailing).frame(height: 150)
    }
    .foregroundStyle(Palette.ink3)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: plot.measure.title(board.ask.scope)))
    .accessibilityValue(Text(verbatim: spoken))
    .accessibilityAdjustableAction { direction in
      guard !board.buckets.isEmpty else { return }
      let last = board.buckets.count - 1
      let index = (picked ?? board.currentIndex ?? last) + (direction == .increment ? 1 : -1)
      picked = (0...last).contains(index) ? index : nil
    }
  }

  private var spoken: String {
    guard let picked, board.buckets.indices.contains(picked) else {
      return board.amountText(plot.measure, board.allParts)
    }
    return UsageWords.bar(board.buckets[picked], board.calendar) + ", "
      + board.format(plot.amounts[picked], plot.measure)
  }

  private var labels: [Int] {
    let count = board.buckets.count
    if count <= 5 { return Array(0..<count) }
    return [0, count / 4, count / 2, count * 3 / 4, count - 1]
  }

  private func dates(_ indices: [Int]) -> some View {
    HStack(spacing: 0) {
      ForEach(indices, id: \.self) { index in
        if index != indices.first { Spacer(minLength: 6) }
        Text(verbatim: label(index)).font(Typography.scaled(11.5, relativeTo: .caption2))
      }
    }
  }

  private func tick(_ value: Double) -> String {
    if value == 0 && plot.measure != .cache { return "0" }
    let text =
      plot.measure == .cost
      ? UsageFormat.compactCost(value, board.currency, symbols: board.currencySymbols)
      : board.format(value, plot.measure)
    guard let point = text.range(of: Locale.current.decimalSeparator ?? ".") else { return text }
    let fraction = text[point.upperBound...].prefix(while: \.isNumber)
    guard !fraction.isEmpty, fraction.allSatisfy({ $0 == "0" }) else { return text }
    return String(text[..<point.lowerBound]) + String(text[fraction.endIndex...])
  }

  private func label(_ index: Int) -> String {
    let start = board.buckets[index].from
    switch board.unit {
    case .hour: return UsageFormat.clock(start)
    case .month: return UsageFormat.date(start).formatted(.dateTime.month(.abbreviated))
    case .day where start == board.today: return String(localized: "Today")
    default: return UsageFormat.day(start)
    }
  }

  private func bars(_ size: CGSize) -> some View {
    let step = size.width / CGFloat(max(1, plot.stacks.count))
    let gap = min(3, step / 2)
    return HStack(alignment: .bottom, spacing: 0) {
      ForEach(plot.stacks.indices, id: \.self) { index in
        let stack = plot.stacks[index]
        let top = stack.lastIndex { $0 > 0 }
        VStack(spacing: 0) {
          ForEach(board.series.indices.reversed().map { $0 }, id: \.self) { n in
            let h = plot.fraction(stack[n]) * size.height
            let space = n == top ? 0 : min(1.5, h * 0.6)
            let radius: CGFloat = n == top ? 2.8 : 0.5
            UnevenRoundedRectangle(
              topLeadingRadius: radius, bottomLeadingRadius: 0.5, bottomTrailingRadius: 0.5, topTrailingRadius: radius
            )
            .fill(board.series[n].color).frame(height: h - space).padding(.top, space)
          }
        }.frame(width: step - gap)
          .frame(width: step).opacity(picked == nil || picked == index ? 1 : 0.25)
      }
    }.frame(height: size.height, alignment: .bottom)
  }

  private var curve: some View {
    Canvas { context, size in
      let count = CGFloat(max(1, plot.amounts.count))
      var path = Path()
      var last: CGPoint?
      let focus = picked ?? board.currentIndex
      var dot: CGPoint?
      for (index, amount) in plot.amounts.enumerated() {
        guard let amount else { last = nil; continue }
        let point = CGPoint(
          x: (CGFloat(index) + 0.5) / count * size.width, y: (1 - plot.fraction(amount)) * size.height)
        if let last {
          let mid = (last.x + point.x) / 2
          path.addCurve(to: point, control1: CGPoint(x: mid, y: last.y), control2: CGPoint(x: mid, y: point.y))
        } else {
          path.move(to: point)
          context.fill(
            Path(ellipseIn: CGRect(x: point.x - 1, y: point.y - 1, width: 2, height: 2)),
            with: .color(UsageStyle.plot[0]))
        }
        if index == focus { dot = point }
        last = point
      }
      context.stroke(path, with: .color(UsageStyle.plot[0].opacity(picked == nil ? 1 : 0.5)), lineWidth: 2.2)
      if let dot {
        context.fill(
          Path(ellipseIn: CGRect(x: dot.x - 6.5, y: dot.y - 6.5, width: 13, height: 13)), with: .color(UsageStyle.card))
        context.fill(
          Path(ellipseIn: CGRect(x: dot.x - 4, y: dot.y - 4, width: 8, height: 8)), with: .color(UsageStyle.plot[0]))
      }
    }
  }
}
