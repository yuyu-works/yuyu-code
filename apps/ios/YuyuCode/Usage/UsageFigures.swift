import SwiftUI
import YuyuKit

struct UsageSeries: Identifiable {
  let ids: [String]
  let color: Color
  var id: String { ids.first ?? "" }

  func sum(_ agents: [String: TokenParts]) -> TokenParts {
    ids.reduce(into: TokenParts()) { total, id in
      if let parts = agents[id] { total.add(parts) }
    }
  }

  static func make(_ rows: [UsageBoard.Row], order: [String]) -> [UsageSeries] {
    let keys = Set(rows.map(\.id))
    let ids = order.filter(keys.contains) + keys.subtracting(order).sorted()
    let handles = Dictionary(grouping: ids) { AgentProviderRouting.harnessId(of: $0) }
    var seen = Set<String>()
    let catalog = (order + ids).map { AgentProviderRouting.harnessId(of: $0) }.filter { seen.insert($0).inserted }
    return UsagePageRules.series(catalog).compactMap { item in
      let members = item.agents.flatMap { handles[$0, default: []] }
      guard !members.isEmpty else { return nil }
      return UsageSeries(
        ids: members, color: item.color == 0 ? UsageStyle.quiet : UsageStyle.plot[item.color - 1],
        key: item.key)
    }
  }

  let key: String
}

enum UsageMeasure: CaseIterable {
  case tokens, requests, cost, cache

  var metric: UsageMetric {
    switch self {
    case .tokens, .cache: .tokens
    case .requests: .requests
    case .cost: .cost
    }
  }

  func title(_ scope: UsageScope) -> String {
    self == .cache ? String(localized: "Cache rate", table: "Yuyu") : UsageWords.metric(metric.kind(scope))
  }

  var icon: ImageResource {
    switch self {
    case .tokens: .activity
    case .requests: .external
    case .cost: .money
    case .cache: .databaseCylinder
    }
  }
}

extension UsagePageModel {
  var measure: UsageMeasure {
    get {
      if cacheSelected { return .cache }
      switch metric {
      case .tokens: return .tokens
      case .cost: return .cost
      case .requests: return .requests
      }
    }
    set {
      cacheSelected = newValue == .cache
      choose(metric: newValue.metric)
    }
  }
}

extension UsageBoard {
  func amount(_ measure: UsageMeasure, _ parts: TokenParts) -> Double? {
    if measure == .cache { return parts.inputCacheShare }
    return measure.metric.value(measure == .cost ? parts.selectingCost(currency) : parts, ask.scope)
  }

  func format(_ value: Double?, _ measure: UsageMeasure) -> String {
    guard let value else {
      return measure == .cost ? String(localized: "No price", table: "Yuyu") : "–"
    }
    switch measure {
    case .cache: return UsageFormat.share(value)
    case .tokens: return UsageFormat.tokenFigure(value)
    case .requests: return value < 10_000 ? UsageFormat.whole(value) : UsageFormat.figure(value)
    case .cost: return UsageWords.costShort(value, currency, symbols: currencySymbols)
    }
  }

  func amountText(_ measure: UsageMeasure, _ parts: TokenParts) -> String {
    if measure == .cost, parts.pricedCurrencies.count > 1 {
      return UsageWords.costShortSummary(parts.pricedCurrencies, symbols: currencySymbols) ?? "–"
    }
    return format(amount(measure, parts), measure)
  }

  func delta(_ measure: UsageMeasure) -> String? {
    guard let previous, let before = amount(measure, previous), let next = amount(measure, allParts),
      measure != .cost || currencies.count < 2
    else { return nil }
    if measure == .cache {
      let change = Int(((next - before) * 100).rounded())
      let signed = (change >= 0 ? "+" : "") + String(change)
      return String(localized: "\(signed) pp", table: "Yuyu")
    }
    guard before > 0 else { return nil }
    let difference = next / before - 1
    return (difference >= 0 ? "+" : "") + UsageFormat.wholePercent(difference * 100)
  }
}

struct UsageFigureGrid: View {
  let board: UsageBoard
  @Binding var measure: UsageMeasure
  let picked: Int?
  @Environment(\.dynamicTypeSize) private var type
  @State private var width: CGFloat = 360

  var body: some View {
    Segmented(
      selection: $measure, options: UsageMeasure.allCases, track: .clear, height: 82,
      columns: type.isAccessibilitySize ? 1 : width >= 660 ? 4 : 2, outline: UsageStyle.blue, radius: 18
    ) { option in
      figure(option)
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
    .padding(.bottom, 10)
  }

  private func figure(_ option: UsageMeasure) -> some View {
    let bar = picked.flatMap { board.buckets.indices.contains($0) ? board.buckets[$0] : nil }
    let name = option.title(board.ask.scope)
    let parts = bar?.parts ?? board.allParts
    let amount = board.amountText(option, parts)
    let selected = option == measure
    let delta = bar == nil ? board.delta(option) : nil
    let side = delta ?? (selected ? bar.map { UsageWords.bar($0, board.calendar) } : nil)
    let value = option == .cost ? cost(amount, parts) : number(amount)
    return VStack(alignment: .leading, spacing: 7) {
      HStack(spacing: 6) {
        Image(icon: option.icon).font(Typography.icon(16)).foregroundStyle(Palette.ink2)
        Text(verbatim: name).font(Typography.scaled(14, relativeTo: .body))
          .foregroundStyle(selected ? Palette.ink : Palette.ink2)
        Spacer(minLength: 0)
        if let side {
          Text(verbatim: side).font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3).multilineTextAlignment(.trailing)
        }
      }
      .frame(minHeight: 20)
      ViewThatFits(in: .horizontal) {
        if !type.isAccessibilitySize {
          HStack(spacing: 0) {
            value.fixedSize()
            Spacer(minLength: 10)
            UsageSparkline(
              values: board.buckets.map { board.amount(option, $0.parts) }, cache: option == .cache,
              selected: selected, highlight: picked ?? board.currentIndex
            )
            .frame(minWidth: 34, idealWidth: 34, maxWidth: 76).frame(height: 28)
            .layoutPriority(1)
          }
        }
        value.fixedSize(horizontal: false, vertical: true)
      }
      .foregroundStyle(Palette.ink)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .lineLimit(nil).minimumScaleFactor(1).multilineTextAlignment(.leading)
    .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 9)
    .frame(maxWidth: .infinity, minHeight: 82, maxHeight: .infinity)
    .usageSurface()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: name))
    .accessibilityValue(Text(verbatim: spoken(amount, delta)))
  }

  private func spoken(_ value: String, _ delta: String?) -> String {
    guard let delta else { return value }
    return String(localized: "\(value), \(delta) versus the previous \(board.dayCount) days", table: "Yuyu")
  }

  private func cost(_ amount: String, _ parts: TokenParts) -> Text {
    let currencies = parts.pricedCurrencies
    guard currencies.count > 1 else { return number(amount) }
    let items = UsageWords.ordered(currencies).compactMap { entry -> String? in
      guard let value = entry.parts.cost else { return nil }
      if value >= 100 && value < 10_000 {
        return board.currencySymbols.amount(value, entry.currency, digits: 0)
      }
      return UsageFormat.compactCost(value, entry.currency, symbols: board.currencySymbols)
    }
    guard let first = items.first, items.count > 1 else { return number(amount) }
    return number(first) + UsageNumber.text(" + " + items.dropFirst().joined(separator: " + "), 15)
  }

  private func number(_ amount: String) -> Text {
    let suffix = amount.reversed().prefix { $0.isLetter || $0 == "%" }.count
    let size: CGFloat = width < 360 ? 25 : 28
    guard suffix > 0, suffix < amount.count else { return UsageNumber.text(amount, size) }
    return UsageNumber.text(String(amount.dropLast(suffix)), size) + UsageNumber.text(String(amount.suffix(suffix)), 15)
  }
}

private struct UsageSparkline: View {
  let values: [Double?]
  let cache: Bool
  let selected: Bool
  let highlight: Int?

  var body: some View {
    Canvas { context, size in
      guard !values.isEmpty else { return }
      let step = size.width / CGFloat(values.count)
      let ink = selected ? UsageStyle.blue.opacity(cache ? 0.60 : 0.46) : UsageStyle.quiet
      let low = cache ? min(0.8, values.compactMap { $0 }.min() ?? 0.8) : 0
      let high = cache ? 1 : max(0.000001, values.compactMap { $0 }.max() ?? 0)
      var path = Path()
      var gap = true
      var dot: CGPoint?
      for (i, value) in values.enumerated() {
        guard let value else { gap = true; continue }
        let height = (size.height - 6) * (value - low) / (high - low)
        let x = (CGFloat(i) + 0.5) * step
        if cache {
          let point = CGPoint(x: min(size.width - 3, max(3, x)), y: size.height - 3 - height)
          if gap { path.move(to: point) } else { path.addLine(to: point) }
          gap = false
          if i == highlight { dot = point }
        } else if value > 0 {
          let h = max(1, height * size.height / (size.height - 6))
          let rect = CGRect(x: x - step / 3, y: size.height - h, width: step * 0.66, height: h)
          context.fill(
            Path(roundedRect: rect, cornerRadius: 0.7),
            with: .color(i == highlight ? UsageStyle.blue : ink))
        }
      }
      context.stroke(path, with: .color(ink), style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
      if let dot {
        context.fill(
          Path(ellipseIn: CGRect(x: dot.x - 2.7, y: dot.y - 2.7, width: 5.4, height: 5.4)),
          with: .color(UsageStyle.blue))
      }
    }
  }
}
