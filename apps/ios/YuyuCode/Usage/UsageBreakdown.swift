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
        Text("Saved \(UsageNumber.text(saved, 14)) with caching", tableName: "Yuyu")
          .font(Typography.facts).foregroundStyle(Palette.usagePart(2)).lineLimit(1).minimumScaleFactor(0.65)
      }
    } content: {
      UsageMixBar(values: values.map(Double.init)).padding(.vertical, 12)
      LazyVGrid(
        columns: Array(repeating: GridItem(.flexible(), spacing: 14), count: type.isAccessibilitySize ? 1 : 2),
        spacing: 9
      ) {
        ForEach(values.indices.filter { values[$0] > 0 }, id: \.self) { index in
          HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 2).fill(Palette.usagePart(index)).frame(width: 9, height: 9)
            Text(verbatim: UsageWords.part(index)).font(Typography.scaled(13, relativeTo: .body)).foregroundStyle(
              Palette.ink2)
            Spacer(minLength: 0)
            UsageNumber.text(UsageFormat.tokenFigure(Double(values[index])), 15)
          }.lineLimit(1).minimumScaleFactor(0.65).accessibilityElement(children: .combine)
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
    if !rows.isEmpty {
      UsageCard(title: Text("Breakdown")) {
        if !type.isAccessibilitySize { selector.frame(maxWidth: 230) }
      } content: {
        if type.isAccessibilitySize { selector.padding(.top, 8) }
        ForEach(expanded ? sorted : Array(sorted.prefix(5))) { row in
          let fraction = cache ? row.cacheShare ?? 0 : total > 0 ? row.value / total : 0
          item(row, share: fraction)
        }
        if rows.count > 5 {
          Button {
            expanded.toggle()
          } label: {
            HStack {
              if expanded { Text("Show less", tableName: "Yuyu") } else { rest(rows.count - 5) }
              Image(icon: .chevronDown).rotationEffect(.degrees(expanded ? 180 : 0))
            }.font(Typography.facts).frame(maxWidth: .infinity, minHeight: 36)
          }.buttonStyle(.plain).foregroundStyle(Palette.ink2)
        }
      }
      .onChange(of: group) { expanded = false }
    }
  }

  private var selector: some View {
    Segmented(
      selection: Binding(get: { current }, set: { group = $0 }), options: available, small: true,
      track: UsageStyle.track(),
      thumb: UsageStyle.pair(0xffffff, 0x4b4b50)
    ) { item in
      switch item {
      case .model: Text("Model")
      case .project: Text("Project")
      case .agent: Text("Agent")
      }
    }
  }

  private func rest(_ count: Int) -> Text {
    switch current {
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

  private func item(_ row: UsageBoard.Row, share: Double) -> some View {
    let cost =
      UsageWords.costShortSummary(row.currencyCosts, fallback: row.cost, symbols: board.currencySymbols)
      ?? String(localized: "No price", table: "Yuyu")
    let primary =
      cache
      ? board.format(row.cacheShare, .cache)
      : board.kind == .cost
        ? board.format(row.cost, .cost) : board.format(row.value, board.metric == .tokens ? .tokens : .requests)
    let secondary = board.kind == .cost ? UsageFormat.tokenFigure(Double(row.tokens)) : cost
    return Button {
      drill(current, row)
    } label: {
      VStack(spacing: 7) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(verbatim: name(row)).font(Typography.scaled(14, .medium, relativeTo: .body))
            .foregroundStyle(row.on ? UsageStyle.blue : Palette.ink).truncationMode(.middle)
          Spacer(minLength: 0)
          UsageNumber.text(secondary, 13).foregroundStyle(Palette.ink3)
          UsageNumber.text(primary, 16).layoutPriority(1)
        }.lineLimit(1).minimumScaleFactor(0.65)
        GeometryReader { geo in
          Capsule().fill(UsageStyle.plot[1].opacity(0.35 + min(1, share * 1.5) * 0.65))
            .frame(width: geo.size.width * min(1, max(0, share)))
        }.frame(height: 5).background(Palette.subtle, in: Capsule())
      }
      .padding(.top, 14).contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityAddTraits(row.on ? .isSelected : [])
  }
}
