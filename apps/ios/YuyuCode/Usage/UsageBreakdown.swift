import SwiftUI
import YuyuKit

struct UsageMix: View {
  let board: UsageBoard
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let parts = board.allParts
    let values = [parts.cacheRead, parts.cacheWrite, parts.input, parts.output, parts.reasoning]
    UsageCard(title: Text("Token mix", tableName: "Yuyu")) {
      if let saved = UsageWords.savedSummary(
        parts.pricedCurrencies, fallback: parts.cacheSaved, symbols: board.currencySymbols)
      {
        let amount = UsageNumber.text(saved, 14).foregroundStyle(Palette.usagePart(2))
        Text("Saved \(amount) with caching", tableName: "Yuyu")
          .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
    } content: {
      UsageMixBar(values: values.map(Double.init)).padding(.vertical, 12)
      LazyVGrid(
        columns: Array(repeating: GridItem(.flexible(), spacing: 26), count: type.isAccessibilitySize ? 1 : 2),
        spacing: 0
      ) {
        ForEach(values.indices.filter { values[$0] > 0 }, id: \.self) { index in
          HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 2.5).fill(Palette.usagePart(index)).frame(width: 8, height: 8)
            Text(verbatim: UsageWords.part(index)).font(Typography.scaled(13.5, relativeTo: .body)).foregroundStyle(
              Palette.ink2)
            Spacer(minLength: 0)
            UsageNumber.text(UsageFormat.tokenFigure(Double(values[index])), 13.5).foregroundStyle(Palette.ink)
          }.frame(minHeight: 26).accessibilityElement(children: .combine)
        }
      }
    }
  }
}

struct UsageBreakdownCard: View {
  let board: UsageBoard
  let names: UsageNames
  let cache: Bool
  @Binding var group: UsageGroup
  let drill: (UsageGroup, UsageBoard.Row) -> Void
  @State private var expanded = false
  @Environment(\.dynamicTypeSize) private var type

  private var available: [UsageGroup] {
    UsageGroup.allCases.filter { board.rows[$0]?.isEmpty == false }
  }

  private var current: UsageGroup { available.contains(group) ? group : available.first ?? group }

  var body: some View {
    let rows = board.rows[current] ?? []
    let sorted = cache ? rows.sorted { ($0.cacheShare ?? -1) > ($1.cacheShare ?? -1) } : rows
    let total = rows.reduce(0) { $0 + $1.value }
    let colors = current == .agent ? agentColors : [:]
    if !rows.isEmpty {
      UsageCard(title: Text("Breakdown")) {
        if !type.isAccessibilitySize { selector }
      } content: {
        if type.isAccessibilitySize { selector.padding(.top, 8) }
        let shown = expanded ? sorted : Array(sorted.prefix(5))
        ForEach(shown) { row in
          if row.id != shown.first?.id { Palette.line.frame(height: 0.5) }
          let fraction = cache ? row.cacheShare ?? 0 : total > 0 ? row.value / total : 0
          item(row, share: fraction, agentColor: colors[row.id])
        }
        if rows.count > 5 {
          Button {
            expanded.toggle()
          } label: {
            HStack(spacing: 5) {
              if expanded { Text("Show less", tableName: "Yuyu") } else { rest(rows.count - 5) }
              Image(icon: .chevronDown).font(Typography.icon(13)).rotationEffect(.degrees(expanded ? 180 : 0))
            }
            .font(Typography.scaled(13, relativeTo: .footnote))
            .frame(maxWidth: .infinity, minHeight: 36).contentShape(Rectangle())
          }.buttonStyle(.plain).foregroundStyle(Palette.ink3)
        }
      }
      .onChange(of: group) { expanded = false }
    }
  }

  private var selector: some View {
    UsageSegments(
      selection: Binding(get: { current }, set: { group = $0 }), options: available,
      height: 30, inset: 11
    ) { item in
      switch item {
      case .model: Text("Model")
      case .project: Text("Project")
      case .agent: Text("Agent")
      }
    }
  }

  private func rest(_ count: Int) -> Text {
    let chinese = ShownLanguage.locale.language.languageCode == "zh"
    return switch current {
    case .model where chinese: Text(verbatim: "另外 \(count) 个模型")
    case .project where chinese: Text(verbatim: "另外 \(count) 个项目")
    case .model: Text("\(count) other models")
    case .project: Text("\(count) other projects")
    case .agent: Text("\(count) more agents", tableName: "Yuyu")
    }
  }

  private func name(_ row: UsageBoard.Row) -> String {
    switch current {
    case .model: row.name.map { names.safe($0) } ?? String(localized: "Unknown model")
    case .project: row.id.isEmpty ? String(localized: "No project") : names.projectName(row.id)
    case .agent: names.agentName(row.id)
    }
  }

  private var agentColors: [String: Color] {
    var colors: [String: Color] = [:]
    for series in board.series {
      for id in series.ids { colors[id] = series.color }
    }
    return colors
  }

  private func item(_ row: UsageBoard.Row, share: Double, agentColor: Color?) -> some View {
    let cost =
      UsageWords.costShortSummary(row.currencyCosts, fallback: row.cost, symbols: board.currencySymbols)
      ?? String(localized: "No price", table: "Yuyu")
    let primary =
      cache
      ? board.format(row.cacheShare, .cache)
      : board.kind == .cost
        ? board.format(row.cost, .cost) : board.format(row.value, board.metric == .tokens ? .tokens : .requests)
    let secondary = board.kind == .cost ? UsageFormat.tokenFigure(Double(row.tokens)) : cost
    let fraction = min(1, max(0, share))
    let color = agentColor ?? Palette.usageHeat(4).opacity(0.24 + 0.76 * sqrt(min(1, fraction / 0.70)))
    let label = Text(verbatim: name(row)).font(Typography.scaled(15, relativeTo: .body))
      .foregroundStyle(row.on ? UsageStyle.blue : Palette.ink)
    let detail = UsageNumber.text(secondary, 14, regular: true).foregroundStyle(Palette.ink3)
    let amount = UsageNumber.text(primary, 15).foregroundStyle(Palette.ink)
      .frame(minWidth: 66, alignment: .trailing)
    return Button {
      drill(current, row)
    } label: {
      VStack(alignment: .leading, spacing: 8) {
        ViewThatFits(in: .horizontal) {
          HStack(alignment: .firstTextBaseline, spacing: 0) {
            label
            Spacer(minLength: 8)
            detail
            amount.padding(.leading, 4)
          }
          VStack(alignment: .leading, spacing: 4) {
            label
            HStack(alignment: .firstTextBaseline) {
              detail
              Spacer(minLength: 0)
              amount
            }
          }
        }
        GeometryReader { geo in
          Capsule().fill(color)
            .frame(width: geo.size.width * fraction)
        }.frame(height: 5).background(UsageStyle.track(), in: Capsule())
      }
      .multilineTextAlignment(.leading)
      .padding(.top, 10).padding(.bottom, 11).contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityAddTraits(row.on ? .isSelected : [])
  }
}
