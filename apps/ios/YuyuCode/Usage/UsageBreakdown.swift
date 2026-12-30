import SwiftUI
import YuyuKit

/// A second tap on the selected model, project or agent restores the full page.
struct UsageBreakdownCard: View {
  let board: UsageBoard
  let names: UsageNames
  @Binding var group: UsageGroup
  let drill: (UsageGroup, UsageBoard.Row) -> Void
  @State private var all = false
  @Environment(\.dynamicTypeSize) private var typeSize
  @ScaledMetric(relativeTo: .subheadline) private var amountWidth: CGFloat = 62
  @ScaledMetric(relativeTo: .caption) private var shareWidth: CGFloat = 30

  private let top = 5

  var body: some View {
    let rows = board.rows[group] ?? []
    let total = max(rows.reduce(0) { $0 + $1.value }, .leastNonzeroMagnitude)
    let chosen = rows.contains(where: \.on)
    UsageCard(title: Text("Breakdown")) {
      Segmented(
        selection: $group, options: [.model, .project, .agent], small: true, track: Palette.selected, height: 30
      ) { name($0) }
      .frame(width: typeSize >= .xxxLarge ? nil : 172)
    } content: {
      if rows.isEmpty {
        Text("Not known for this range while the computer is offline.")
          .font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 16).padding(.bottom, 4)
      } else {
        LazyVStack(spacing: 0) {
          ForEach(rows.prefix(all ? rows.count : top)) { row in
            line(row, share: row.value / total, chosen: chosen)
              .overlay(alignment: .top) {
                if row.id != rows.first?.id { Rectangle().fill(Palette.line).frame(height: 0.5) }
              }
          }
          if rows.count > top { expand(rows.count - top) }
        }
        .padding(.top, 6).padding(.bottom, -9)
      }
    }
    .onChange(of: group) { all = false }
  }

  private func name(_ group: UsageGroup) -> Text {
    switch group {
    case .model: Text("Model")
    case .project: Text("Project")
    case .agent: Text("Agent")
    case .type: Text("Type")
    }
  }

  private func line(_ row: UsageBoard.Row, share: Double, chosen: Bool) -> some View {
    let vendor = row.agentId ?? ""
    let color = Palette.usageVendor(vendor, names: names)
    let spread = typeSize >= .xxxLarge || row.currencyCosts.count > 1 && board.kind != .cost
    let layout =
      spread
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
    return Button {
      drill(group, row)
    } label: {
      HStack(alignment: .top, spacing: 10) {
        Group {
          if group == .project {
            Image(icon: .folder).font(Typography.icon(18)).foregroundStyle(Palette.iconInk)
          } else if !vendor.isEmpty {
            AgentMark(vendor, size: 18)
          } else {
            Image(icon: .bot).font(Typography.icon(18)).foregroundStyle(Palette.iconInk)
          }
        }
        .accessibilityHidden(true).padding(.top, 1)
        VStack(spacing: 6) {
          layout {
            Text(verbatim: label(row)).contentTransition(.opacity)
              .font(Typography.scaled(14.5, row.on ? .semibold : .regular, relativeTo: .subheadline))
              .tracking(-0.15).foregroundStyle(Palette.ink)
              .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
              .truncationMode(group == .project ? .middle : .tail)
              .frame(maxWidth: .infinity, alignment: .leading)
            amounts(row, spread: spread)
          }
          .frame(minHeight: 19)
          HStack(spacing: 8) {
            GeometryReader { proxy in
              let extent = CGFloat(min(1, max(0, share))) * proxy.size.width
              Capsule().fill(color).frame(width: share > 0 ? max(3, extent) : 0)
            }
            .frame(height: 5).background(Palette.ringTrack, in: Capsule())
            Text(verbatim: UsageFormat.share(share))
              .font(Typography.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
              .lineLimit(1).minimumScaleFactor(0.7).frame(width: shareWidth, alignment: .trailing)
          }
          .frame(minHeight: 16)
        }
      }
      .monospacedDigit()
      .padding(.top, 10).padding(.bottom, 11)
      .opacity(chosen && !row.on ? 0.45 : 1)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(row.on ? .isSelected : [])
    .sensoryFeedback(.selection, trigger: row.on)
  }

  private func label(_ row: UsageBoard.Row) -> String {
    if group == .agent { return names.agentName(row.id) }
    if let name = row.name { return names.safe(name) }
    return group == .model ? String(localized: "Unknown model") : String(localized: "No project")
  }

  private func amounts(_ row: UsageBoard.Row, spread: Bool) -> some View {
    let priced = board.kind == .cost
    let cost: String =
      if priced {
        row.cost.map { UsageWords.costShort($0, board.currency, symbols: board.currencySymbols) } ?? "–"
      } else {
        UsageWords.costShortSummary(row.currencyCosts, fallback: row.cost, symbols: board.currencySymbols) ?? "–"
      }
    let amount =
      board.kind == .requests || board.kind == .turns
      ? UsageFormat.figure(Double(row.requests)) : UsageFormat.tokenFigure(Double(row.tokens))
    return HStack(alignment: .firstTextBaseline, spacing: 4) {
      Text(verbatim: priced ? amount : cost)
        .font(Typography.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      if spread { Spacer(minLength: 0) }
      Text(verbatim: priced ? cost : amount)
        .font(Typography.scaled(14.5, .semibold, relativeTo: .subheadline)).foregroundStyle(Palette.ink)
        .frame(width: spread ? nil : amountWidth, alignment: .trailing)
    }
    .lineLimit(1).minimumScaleFactor(0.6)
    .layoutPriority(1)
  }

  private func expand(_ count: Int) -> some View {
    Button {
      all.toggle()
    } label: {
      HStack(spacing: 4) {
        if all {
          Text("Show top \(top)")
        } else {
          switch group {
          case .model: Text("\(count) other models")
          case .project: Text("\(count) other projects")
          default: Text("\(count) other agents")
          }
        }
        Image(icon: .chevronDown).font(Typography.icon(13, .medium)).rotationEffect(.degrees(all ? 180 : 0))
      }
      .font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
      .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}
