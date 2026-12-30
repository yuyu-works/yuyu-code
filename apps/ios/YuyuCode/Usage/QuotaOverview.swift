import SwiftUI
import YuyuKit

struct UsageSurface: ViewModifier {
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
    content
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.card, in: shape)
      .overlay(shape.strokeBorder(Palette.line, lineWidth: scheme == .dark ? 0 : 0.5))
      .shadow(color: .black.opacity(scheme == .dark ? 0 : 0.025), radius: 1, y: 1)
  }
}

struct QuotaOverview: View {
  let plan: QuotaBoardPlan
  let cards: [String: QuotaCard]
  let sources: [QuotaSource]
  let now: Double
  let left: Bool
  let select: (String) -> Void
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var read: Int?
  @State private var chartWidth: CGFloat = 320

  private var few: Bool { plan.columns.count <= 4 && !typeSize.isAccessibilitySize }

  var body: some View {
    let layout =
      few
      ? AnyLayout(HStackLayout(spacing: 12))
      : AnyLayout(VStackLayout(alignment: .leading, spacing: 16))
    layout {
      VStack(alignment: .leading, spacing: 2) {
        if let read, plan.columns.indices.contains(read), let card = cards[plan.columns[read].id] {
          let column = plan.columns[read]
          title(column.reading.map { "\($0.percent)%" } ?? "", Text(verbatim: card.name))
          subtitle(status(card, column))
        } else if let read, plan.columns.indices.contains(read),
          let source = sources.first(where: { $0.id == plan.columns[read].id })
        {
          let reading = plan.columns[read].reading
          title(reading.map { "\($0.percent)%" } ?? "", Text(verbatim: source.card.title))
          subtitle(reading.map { QuotaWindowRow.status($0.window, now: now, symbols: symbols) } ?? "")
        } else {
          headline
          subtitle(summary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      if few {
        columns.frame(width: CGFloat(plan.columns.count * 30 - 14))
      } else {
        columns
      }
    }
    .padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 14)
    .modifier(UsageSurface())
  }

  private func title(_ value: String, _ label: Text) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      if !value.isEmpty { Text(verbatim: value).monospacedDigit() }
      label.font(Typography.scaled(15, .medium, relativeTo: .subheadline))
        .lineLimit(1).truncationMode(.middle).minimumScaleFactor(0.75)
    }
    .font(Typography.scaled(26, .semibold, relativeTo: .title2))
    .frame(minHeight: 32)
  }

  private func subtitle(_ text: String) -> some View {
    Text(verbatim: text)
      .font(Typography.scaled(14, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink3).frame(minHeight: 19)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func status(_ card: QuotaCard, _ column: QuotaBoardPlan.Column) -> String {
    if let notice = card.quotaNotice(now: now) { return notice }
    if card.card.state == .failed { return String(localized: "Couldn’t read plan usage") }
    guard let window = column.reading?.window else {
      return card.card.state == .reading ? String(localized: "Reading…") : String(localized: "Not reported")
    }
    return QuotaWindowRow.status(window, now: now, symbols: symbols)
  }

  private var headline: some View {
    Group {
      switch plan.title {
      case .none: Text("No plan accounts")
      case .need(let count):
        title(
          "\(count)",
          count == 1
            ? Text("account needs attention", tableName: "Yuyu") : Text("accounts need attention", tableName: "Yuyu"))
      case .usable(let count):
        title(
          "\(count)", count == 1 ? Text("account ready", tableName: "Yuyu") : Text("accounts ready", tableName: "Yuyu"))
      case .allUsed: Text("All used up", tableName: "Yuyu")
      case .fine:
        if plan.detail == nil && cards.values.contains(where: { $0.card.state == .reading }) {
          Text("Reading…")
        } else if cards.values.allSatisfy({ $0.card.state == .failed }) {
          Text("Couldn't read")
        } else if plan.detail == nil {
          Text("No window has started")
        } else {
          Text("All good")
        }
      }
    }.font(Typography.scaled(26, .semibold, relativeTo: .title2))
      .foregroundStyle(Palette.ink).frame(minHeight: 32)
  }

  private var summary: String {
    let parts: [String?]
    switch plan.detail {
    case .need(let stopped, let login, let soon):
      parts = [
        stopped > 0 ? String(localized: "\(stopped) ended", table: "Yuyu") : nil,
        login > 0 ? String(localized: "\(login) to sign in again", table: "Yuyu") : nil,
        soon > 0 ? String(localized: "\(soon) expiring soon", table: "Yuyu") : nil,
      ]
    case .back(let count, let at):
      parts = [
        count > 0 ? String(localized: "\(count) used up", table: "Yuyu") : nil,
        at.map { String(localized: "one back in \(UsageFormat.left($0 - now))", table: "Yuyu") },
      ]
    case .early(let count, let at):
      return String(localized: "\(count) running out early, first in \(UsageFormat.left(at - now))", table: "Yuyu")
    case .tightest(let percent, let at):
      let share = "\(percent)%"
      parts = [
        left
          ? String(localized: "Tightest plan: \(share) left", table: "Yuyu")
          : String(localized: "Tightest plan: \(share) used", table: "Yuyu"),
        at.map { String(localized: "Resets in \(UsageFormat.left($0 - now))") },
      ]
    case nil: return cards.isEmpty ? String(localized: "Sign in with a plan") : ""
    }
    return parts.compactMap { $0 }.reduce("") { result, next in
      result.isEmpty ? next : String(localized: "\(result), \(next)")
    }
  }

  private var columns: some View {
    let count = plan.columns.count
    let height: CGFloat = few ? 46 : 66
    return GeometryReader { proxy in
      let capacity = max(1, Int(proxy.size.width / 7))
      let lines = (count + capacity - 1) / capacity
      VStack(alignment: .leading, spacing: 8) {
        ForEach(0..<lines, id: \.self) { line in
          let start = line * capacity
          let end = min(start + capacity, count)
          strip(start..<end, available: proxy.size.width, height: height, single: lines == 1)
        }
      }
    }
    .frame(height: chartHeight(height, count: count))
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      chartWidth = $0
    }
    .accessibilityHidden(true)
  }

  private func chartHeight(_ height: CGFloat, count: Int) -> CGFloat {
    let capacity = max(1, Int(chartWidth / 7))
    let lines = CGFloat((count + capacity - 1) / capacity)
    return (height + 8) * lines - 8 + (few || chartWidth >= CGFloat(count * 17) ? 22 : 0)
  }

  private func strip(_ indices: Range<Int>, available: CGFloat, height: CGFloat, single: Bool) -> some View {
    let count = indices.count
    let slot = available / CGFloat(max(1, count))
    let marks = few || (single && slot >= 17)
    let width = single ? min(12, max(6, slot - 3)) : 6
    let step = single ? (available - (marks ? 16 : width)) / CGFloat(max(1, count - 1)) : 7
    return HStack(spacing: single ? 0 : 1) {
      ForEach(indices, id: \.self) { index in
        let column = plan.columns[index]
        if single && index != indices.lowerBound { Spacer(minLength: 0) }
        VStack(spacing: 7) {
          bar(column, width: width, height: height)
          if marks, let card = cards[column.id] {
            AgentMark(card.card.agentId, size: 15).grayscale(column.blocked ? 1 : 0)
              .opacity(column.blocked ? 0.42 : 1)
          } else if marks {
            if let brand = sources.first(where: { $0.id == column.id })?.card.brand, AgentMark.hasMark(brand) {
              AgentMark(brand, size: 15)
            } else {
              Image(icon: .serverStack).font(Typography.icon(15)).foregroundStyle(Palette.iconInk)
            }
          }
        }
        .frame(width: marks ? 16 : width)
        .opacity(read == nil || read == index ? 1 : 0.45)
      }
    }
    .contentShape(Rectangle())
    .modifier(
      UsageReader(read: $read) { point in index(at: point, indices: indices, step: step, inset: marks ? 8 : width / 2) }
    )
    .onTapGesture(coordinateSpace: .local) { point in
      if let i = index(at: point, indices: indices, step: step, inset: marks ? 8 : width / 2) {
        select(plan.columns[i].id)
      }
    }
  }

  private func index(at point: CGPoint, indices: Range<Int>, step: CGFloat, inset: CGFloat) -> Int? {
    guard !indices.isEmpty, step > 0, point.x.isFinite else { return indices.first }
    let offset = max(0, Int(((point.x - inset) / step).rounded()))
    return min(indices.upperBound - 1, indices.lowerBound + offset)
  }

  private func bar(_ column: QuotaBoardPlan.Column, width: CGFloat, height: CGFloat) -> some View {
    ZStack(alignment: .bottom) {
      if column.blocked {
        Capsule().strokeBorder(Palette.faint, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
      } else {
        Capsule().fill(Palette.ink.opacity(0.08))
        if let value = column.reading {
          RoundedRectangle(cornerRadius: 1.5)
            .fill(Palette.quota(value.window.tone))
            .frame(height: height * CGFloat(value.percent) / 100)
        }
      }
    }
    .frame(width: width, height: height).clipShape(Capsule())
  }
}
