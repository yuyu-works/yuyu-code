import SwiftUI
import YuyuKit

/// The three totals also choose the metric for every chart on this page.
struct UsageFigures: View {
  let board: UsageBoard
  let metric: UsageMetric
  let picked: Int?
  let choose: (UsageMetric) -> Void
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var narrow = false

  var body: some View {
    let layout = typeSize >= .xxxLarge ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 2))
    layout {
      ForEach(UsageMetric.allCases, id: \.self) { figure($0) }
    }
    .onGeometryChange(for: Bool.self) {
      $0.size.width < 350
    } action: {
      narrow = $0
    }
    .sensoryFeedback(.selection, trigger: metric)
  }

  private func figure(_ its: UsageMetric) -> some View {
    let on = its == metric
    let figure = board.figures[its]
    let kind = its.kind(board.ask.scope)
    let shown: String =
      if let picked, let values = figure?.values, values.indices.contains(picked) {
        UsageWords.value(values[picked], kind, currency: board.currency, symbols: board.currencySymbols)
      } else if its == .cost, board.allParts.pricedCurrencies.count < 2 {
        UsageWords.costSummary(
          board.allParts.pricedCurrencies, fallback: figure?.value, symbols: board.currencySymbols) ?? "–"
      } else {
        figure?.value.map { UsageWords.value($0, kind, currency: board.currency, symbols: board.currencySymbols) }
          ?? "–"
      }
    return Button {
      choose(its)
    } label: {
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 2) {
          Text(verbatim: UsageWords.metric(kind))
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(on ? Palette.ink : Palette.ink3)
          Spacer(minLength: 0)
          if let change = figure?.change {
            Text(verbatim: Self.change(change))
              .font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.ink3)
              .opacity(picked == nil ? 1 : 0)
          }
        }
        .frame(minHeight: 17)
        .minimumScaleFactor(0.7)
        number(shown, metric: its)
          .font(Typography.scaled(narrow ? 21.5 : 23, .semibold, relativeTo: .title2))
          .tracking(-0.7).foregroundStyle(on ? Palette.ink : Palette.ink2)
          .frame(minHeight: 28).minimumScaleFactor(0.5)
      }
      .lineLimit(1).monospacedDigit()
      .padding(.horizontal, narrow ? 8 : 12).padding(.vertical, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(on ? Palette.subtle : .clear, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// Respect the chosen token unit and the locale's compact notation.
  private func number(_ value: String, metric: UsageMetric) -> Text {
    guard metric != .cost, let last = value.lastIndex(where: \.isNumber), value.index(after: last) != value.endIndex
    else {
      return Text(verbatim: value)
    }
    var amount = AttributedString(String(value[...last]))
    var unit = AttributedString(String(value[value.index(after: last)...]))
    unit.font = Typography.scaled(13.5, .semibold, relativeTo: .footnote)
    amount.append(unit)
    return Text(amount)
  }

  /// "+42%", "−5%"; more than tenfold reads as how many times.
  private static func change(_ change: Double) -> String {
    let percent = (change * 100).rounded()
    if percent >= 1000 { return "×\((change + 1).formatted(.number.precision(.fractionLength(0))))" }
    return (percent < 0 ? "−" : "+") + UsageFormat.wholePercent(abs(percent))
  }
}

extension UsageTrendCard {
  /// Detail for the selected metric below the chart.
  func detail(_ metric: UsageMetric) -> Text {
    let units = Double(board.units)
    let tokens = Double(board.parts.total)
    let requests = board.figures[.requests]?.value ?? 0
    switch metric {
    case .tokens:
      let each = Text.figure(UsageFormat.tokenFigure(tokens / units))
      return board.hourly
        ? Text("\(each) an hour") : Text("\(each) a day · \(board.activeDays)/\(board.dayCount) days")
    case .requests:
      let each = Text.figure(UsageFormat.figure(requests / units))
      let size = Text.figure(UsageFormat.tokenFigure(requests > 0 ? tokens / requests : 0))
      return board.hourly ? Text("\(each) an hour · \(size) each") : Text("\(each) a day · \(size) each")
    case .cost:
      let priced = board.allParts.pricedCurrencies
      if priced.count > 1 {
        return Text(verbatim: priced.map(\.currency).joined(separator: " · "))
      }
      if let single = priced.first, let cost = single.parts.cost {
        let count = Double(board.ask.scope == .kettu ? single.parts.turns : single.parts.requests)
        let denom = count > 0 ? count : requests
        guard denom > 0 else { return Text("No prices known") }
        let each = Text.figure(UsageFormat.cost(cost / denom, single.currency, symbols: board.currencySymbols))
        return board.ask.scope == .kettu ? Text("\(each) a turn") : Text("\(each) a request")
      }
      guard let cost = board.parts.cost, requests > 0 else { return Text("No prices known") }
      let each = Text.figure(UsageFormat.cost(cost / requests, board.currency, symbols: board.currencySymbols))
      return board.ask.scope == .kettu ? Text("\(each) a turn") : Text("\(each) a request")
    }
  }
}

/// Cache savings and the five token kinds stay in tokens when the chart's metric changes.
struct UsageCompositionCard: View {
  let board: UsageBoard
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let rows = board.rows[.type] ?? []
    let columns = Array(repeating: GridItem(.flexible(), spacing: 26), count: typeSize >= .xxxLarge ? 1 : 2)
    UsageCard(title: Text("Token composition")) {
      summary
        .font(Typography.scaled(13, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3).monospacedDigit().lineLimit(1).minimumScaleFactor(0.65)
    } content: {
      UsageMixBar(values: rows.map(\.value)).padding(.top, 13)
      LazyVGrid(columns: columns, spacing: 0) {
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
          HStack(spacing: 0) {
            RoundedRectangle(cornerRadius: 2.5).fill(Palette.usagePart(index)).frame(width: 8, height: 8)
              .padding(.trailing, 8)
            Text(verbatim: row.name ?? "").foregroundStyle(Palette.ink2)
            Spacer(minLength: 4)
            Text(verbatim: UsageFormat.tokenFigure(row.value)).fontWeight(.semibold)
              .foregroundStyle(Palette.ink).monospacedDigit().layoutPriority(1)
          }
          .font(Typography.scaled(13.5, relativeTo: .footnote)).lineLimit(1).minimumScaleFactor(0.7)
          .frame(minHeight: 26)
          .accessibilityElement(children: .combine)
        }
      }
      .padding(.top, 11)
    }
  }

  private var summary: Text {
    let parts = board.allParts
    let share = UsageFormat.share(parts.total > 0 ? Double(parts.cacheRead) / Double(parts.total) : 0)
    if let saved = UsageWords.savedSummary(
      parts.pricedCurrencies, fallback: parts.cacheSaved, symbols: board.currencySymbols)
    {
      let amount = Text(verbatim: saved).fontWeight(.semibold).foregroundStyle(Palette.success)
      return Text("\(share) from cache, saving \(amount)", tableName: "Yuyu")
    }
    return Text("\(share) from cache", tableName: "Yuyu")
  }
}

/// The kinds of token as one bar.
struct UsageMixBar: View {
  let values: [Double]

  var body: some View {
    Canvas { context, size in
      let shown = values.enumerated().filter { $0.element > 0 }
      let total = shown.reduce(0) { $0 + $1.element }
      guard total > 0 else { return }
      let gap: CGFloat = 2
      let room = size.width - gap * CGFloat(shown.count - 1) - 3 * CGFloat(shown.count)
      context.clip(to: Path(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 5))
      var x: CGFloat = 0
      for (index, value) in shown {
        let width = 3 + max(0, room) * CGFloat(value / total)
        context.fill(
          Path(roundedRect: CGRect(x: x, y: 0, width: width, height: size.height), cornerRadius: 2),
          with: .color(Palette.usagePart(index)))
        x += width + gap
      }
    }
    .frame(height: 10)
    .accessibilityHidden(true)
  }
}
