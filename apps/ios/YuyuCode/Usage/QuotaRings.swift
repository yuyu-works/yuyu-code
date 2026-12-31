import SwiftUI
import YuyuKit

struct QuotaRing: View {
  let progress: Double
  let elapsed: Double
  let ink: Color
  let weight: CGFloat
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    ZStack {
      Circle().strokeBorder(ink.opacity(scheme == .dark ? 0.24 : 0.16), lineWidth: weight)
      arc(elapsed, opacity: scheme == .dark ? 0.26 : 0.20)
      arc(progress, opacity: 1)
    }
    .accessibilityHidden(true)
  }

  private func arc(_ amount: Double, opacity: Double) -> some View {
    Circle().inset(by: weight / 2).trim(from: 0, to: min(1, max(0, amount)))
      .stroke(ink.opacity(opacity), style: StrokeStyle(lineWidth: weight, lineCap: .round))
      .rotationEffect(.degrees(-90))
  }
}

extension QuotaWindow {
  @MainActor var quotaInk: Color {
    switch tone {
    case .bad: Palette.usageBad
    case .warn: Palette.usageWarn
    case .ok, .idle: Palette.ink
    }
  }
}

private extension QuotaCard {
  var ringEntries: [(label: String, window: QuotaWindow)] {
    account.ringPositions.prefix(3).map { ($0.ring.label, groups[$0.group].windows[$0.index]) }
  }
}

struct QuotaRingStack: View {
  let card: QuotaCard
  let mode: PlanLimitDisplayMode
  let size: CGFloat

  var body: some View {
    let items = card.ringEntries
    let weight: CGFloat = size >= 128 ? 10 : size >= 100 ? 8 : items.count == 3 ? 5.5 : 6
    let gap: CGFloat = size >= 128 ? 3.5 : size >= 100 ? 3 : 1.5
    ZStack {
      if card.blocked || card.card.state == .notYet {
        blank
      } else if card.card.state == .reading {
        Circle().strokeBorder(UsageStyle.track(), lineWidth: weight)
      } else if items.isEmpty {
        blank
      } else {
        ForEach(items.indices, id: \.self) { index in
          let window = items[index].window
          QuotaRing(
            progress: mode.shownShare(usedPercent: window.percent, reached: window.reached), elapsed: window.passed ?? 0,
            ink: Palette.quota(window.tone), weight: weight
          )
          .padding(CGFloat(index) * (weight + gap))
        }
        .opacity(card.card.state == .failed ? 0.42 : 1)
      }
    }.frame(width: size, height: size).accessibilityHidden(true)
  }

  private var blank: some View {
    Circle().strokeBorder(Palette.faint, style: StrokeStyle(lineWidth: 2, dash: [2, 4.6])).opacity(0.75)
  }
}

struct QuotaRings: View {
  let card: QuotaCard
  let now: Double
  let mode: PlanLimitDisplayMode
  let size: CGFloat
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.dynamicTypeSize) private var type

  private var large: Bool { size >= 100 }
  private var narrow: Bool { size < 60 }
  private var pointSize: CGFloat { large ? 15 : narrow ? 12.5 : 13 }

  var body: some View {
    let layout =
      type.isAccessibilitySize || (!large && type >= .xxLarge)
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
      : AnyLayout(HStackLayout(spacing: large ? 20 : narrow ? 10 : 13))
    layout {
      QuotaRingStack(card: card, mode: mode, size: size)
      VStack(alignment: .leading, spacing: large ? 9 : 0) {
        readings
      }
      .font(Typography.scaled(pointSize, relativeTo: .footnote))
      .frame(maxWidth: .infinity, alignment: .leading)
      .fixedSize(horizontal: false, vertical: true)
    }
  }

  @ViewBuilder private var readings: some View {
    let items = card.ringEntries
    if card.blocked {
      Text(card.risk == .stopped ? "Subscription stopped" : "Sign-in expired", tableName: "Yuyu")
        .font(Typography.scaled(15, .semibold, relativeTo: .body)).tracking(-0.3)
        .foregroundStyle(card.risk == .stopped ? Palette.usageBad : Palette.usageWarn)
        .frame(minHeight: 20)
    } else if card.card.state == .reading {
      ForEach(0..<max(2, items.count), id: \.self) { index in
        HStack(spacing: 2) {
          if items.indices.contains(index) {
            Text(verbatim: items[index].label).foregroundStyle(Palette.ink3)
            Spacer(minLength: 0)
          }
          Capsule().fill(UsageStyle.track()).frame(width: 30, height: 9)
        }.frame(minHeight: narrow ? 18 : 20)
      }.accessibilityHidden(true)
    } else if card.card.state == .notYet {
      Text("Quota appears after first use", tableName: "Yuyu").foregroundStyle(Palette.ink3)
    } else if items.isEmpty {
      if let window = card.windows.first {
        Text(verbatim: QuotaWindowRow.status(window, now: now, symbols: symbols))
      } else if card.card.failure == nil {
        Text("Couldn’t read plan usage").foregroundStyle(Palette.usageBad)
      }
    } else {
      ForEach(items.indices, id: \.self) { index in
        reading(items[index].label, window: items[index].window)
      }
      .opacity(card.card.state == .failed ? 0.42 : 1)
    }
  }

  private func reading(_ label: String, window: QuotaWindow) -> some View {
    let name = Text(verbatim: label).foregroundStyle(large ? Palette.ink : Palette.ink3)
    let value = QuotaAmount(window: window, mode: mode, pointSize: pointSize)
    return VStack(alignment: .leading, spacing: 0) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 1) {
          name
          Spacer(minLength: 0)
          value
        }
        VStack(alignment: .leading, spacing: 0) {
          name
          value
        }
      }.frame(minHeight: narrow ? 18 : 20)
      if large {
        Text(verbatim: QuotaWindowRow.status(window, now: now, symbols: symbols))
          .font(Typography.scaled(12.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          .frame(minHeight: 16)
      }
    }.accessibilityElement(children: .combine)
  }
}

private struct QuotaAmount: View {
  let window: QuotaWindow
  let mode: PlanLimitDisplayMode
  let pointSize: CGFloat

  var body: some View {
    if window.reached {
      Text("Used up").font(Typography.scaled(pointSize, .semibold, relativeTo: .footnote))
        .foregroundStyle(window.quotaInk)
    } else {
      UsageNumber.text(mode.formattedPercent(usedPercent: window.percent), pointSize)
        .foregroundStyle(window.quotaInk)
    }
  }
}

struct QuotaHeadline: View {
  let title: UsagePageRules.Title
  let now: Double
  let left: Bool
  @Binding var sort: QuotaSort
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
    VStack(alignment: .leading, spacing: 2) {
      big.font(Typography.scaled(28, .semibold, relativeTo: .title2))
        .tracking(-0.9).foregroundStyle(Palette.ink).frame(minHeight: 34)
      layout {
        if let small = title.small {
          Text(verbatim: note(small)).font(Typography.scaled(14, relativeTo: .footnote))
            .tracking(-0.15).foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, minHeight: 19, alignment: .leading)
        } else if !type.isAccessibilitySize {
          Spacer(minLength: 0)
        }
        QuotaOrder(sort: $sort).layoutPriority(1)
      }
    }
  }

  static func ready(_ count: Int, size: CGFloat) -> Text {
    Text("\(UsageNumber.text(String(count), size)) ready", tableName: "Yuyu")
  }

  private var big: Text {
    let n = UsageNumber.text(String(title.big.count ?? 0), 28)
    switch title.big.kind {
    case "need": return Text("\(n) need attention", tableName: "Yuyu")
    case "usable": return Self.ready(title.big.count ?? 0, size: 28)
    case "allUsed": return Text("All used up", tableName: "Yuyu")
    case "reading": return Text("Reading…", tableName: "Yuyu")
    case "failed": return Text("Couldn’t read plan usage")
    case "fine": return Text("Enough for everyone", tableName: "Yuyu")
    default: return Text("Plan quota")
    }
  }

  private func note(_ message: UsagePageRules.Message) -> String {
    let count = message.count ?? 0
    let time = message.at.map { UsageFormat.left(max(0, $0 - now)) }
    var words: [String] = []
    switch message.kind {
    case "need":
      if let n = message.stopped, n > 0 { words.append(String(localized: "\(n) stopped", table: "Yuyu")) }
      if let n = message.login, n > 0 { words.append(String(localized: "\(n) need to sign in", table: "Yuyu")) }
      if let n = message.soon, n > 0 { words.append(String(localized: "\(n) ending soon", table: "Yuyu")) }
    case "unread":
      if let n = message.failed, n > 0 { words.append(String(localized: "\(n) failed to load", table: "Yuyu")) }
      if let n = message.reading, n > 0 { words.append(String(localized: "\(n) loading", table: "Yuyu")) }
    case "accounts": return String(localized: "\(count) accounts", table: "Yuyu")
    case "back", "used":
      if count > 0 { words.append(String(localized: "\(count) used up", table: "Yuyu")) }
      if let time { words.append(String(localized: "one back in \(time)", table: "Yuyu")) }
    case "early":
      words.append(String(localized: "\(count) will run out early", table: "Yuyu"))
      if let time { words.append(String(localized: "first in \(time)", table: "Yuyu")) }
    case "tightest":
      let value = String(message.percent ?? 0) + "%"
      words.append(
        left
          ? String(localized: "Tightest has \(value) left", table: "Yuyu")
          : String(localized: "Tightest used \(value)", table: "Yuyu"))
      if let time { words.append(String(localized: "Resets in \(time)")) }
    default: break
    }
    return words.joined(separator: String(localized: "Usage separator", table: "Yuyu"))
  }
}

/// A source selected for the main rings keeps its detailed controls under Other sources.
struct IncludedQuota: View {
  let source: QuotaSource
  let now: Double
  let mode: PlanLimitDisplayMode

  var body: some View {
    let limits = source.card.limits
    let primary = limits.quotaRings(now: now)
    let windows = primary.isEmpty ? limits.filter { $0.usedPercent != nil }.map { QuotaWindow($0, now: now) } : primary
    if !windows.isEmpty {
      HStack(spacing: 12) {
        ZStack {
          ForEach(Array(windows.prefix(3).enumerated()), id: \.offset) { index, window in
            QuotaRing(
              progress: mode.shownShare(usedPercent: window.percent, reached: window.reached),
              elapsed: window.passed ?? 0, ink: Palette.quota(window.tone), weight: 5
            ).padding(CGFloat(index) * 7)
          }
        }.frame(width: 62, height: 62)
        VStack(alignment: .leading) {
          Text(verbatim: source.card.title).font(.headline)
          ForEach(windows.prefix(3)) { window in
            HStack {
              Text(verbatim: QuotaWindowRow.name(window.limit)).font(Typography.facts)
              Spacer()
              QuotaAmount(window: window, mode: mode, pointSize: 14)
            }
          }
        }
      }.padding(14).usageSurface(18)
    }
  }
}
