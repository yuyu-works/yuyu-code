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

struct QuotaRings: View {
  let card: QuotaCard
  let now: Double
  let mode: PlanLimitDisplayMode
  let size: CGFloat
  var drawer = false
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.dynamicTypeSize) private var type

  private var entries: [(label: String, window: QuotaWindow)] {
    card.account.ringPositions.prefix(3).map { ($0.ring.label, card.groups[$0.group].windows[$0.index]) }
  }

  private func value(_ window: QuotaWindow) -> Int {
    mode.showsRemaining ? 100 - window.percent : window.percent
  }

  var body: some View {
    let items = entries
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
      : AnyLayout(HStackLayout(spacing: size >= 100 ? 20 : 9))
    layout {
      ZStack {
        if items.isEmpty || card.blocked {
          Circle().strokeBorder(
            Palette.faint, style: StrokeStyle(lineWidth: 2, dash: card.card.state == .reading ? [] : [4, 4]))
        } else {
          ForEach(items.indices, id: \.self) { index in
            let window = items[index].window
            let weight: CGFloat = size >= 100 ? 8 : size < 60 ? 4 : 5
            QuotaRing(
              progress: Double(value(window)) / 100, elapsed: window.passed ?? 0,
              ink: Palette.quota(window.tone), weight: weight
            )
            .padding(CGFloat(index) * (weight + (size >= 100 ? 3 : 2)))
          }
          if drawer, let tight = card.account.fullest {
            UsageNumber.text(String(mode.showsRemaining ? 100 - tight.percent : tight.percent) + "%", 18)
              .lineLimit(1).minimumScaleFactor(0.6).frame(width: 44)
          }
        }
      }.frame(width: size, height: size)
      VStack(alignment: .leading, spacing: size >= 100 ? 7 : 3) {
        if card.blocked {
          Text(card.risk == .stopped ? "Subscription stopped" : "Sign-in expired", tableName: "Yuyu")
            .foregroundStyle(card.risk == .stopped ? Palette.usageBad : Palette.usageWarn)
        } else if items.isEmpty {
          if card.card.state == .reading {
            QuotaPulses()
          } else if card.card.state == .notYet {
            Text("Quota appears after first use", tableName: "Yuyu")
          } else if let window = card.windows.first {
            Text(verbatim: QuotaWindowRow.status(window, now: now, symbols: symbols))
          } else {
            Text("Couldn’t read plan usage").foregroundStyle(Palette.usageBad)
          }
        } else {
          ForEach(items.indices, id: \.self) { index in
            let window = items[index].window
            VStack(alignment: .leading, spacing: 1) {
              HStack(spacing: 2) {
                Text(verbatim: items[index].label).foregroundStyle(Palette.ink2)
                Spacer(minLength: 0)
                UsageNumber.text(String(value(window)) + "%", size >= 100 ? 18 : 14)
                  .foregroundStyle(Palette.quota(window.tone)).layoutPriority(1)
              }.lineLimit(1).minimumScaleFactor(0.65)
              if size >= 100 {
                Text(verbatim: QuotaWindowRow.status(window, now: now, symbols: symbols))
                  .foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
              }
            }.accessibilityElement(children: .combine)
          }
        }
      }
      .font(Typography.scaled(size >= 100 ? 14 : 12.5, relativeTo: .footnote))
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .opacity(!card.blocked && card.card.state == .failed && !items.isEmpty ? 0.42 : 1)
  }
}

struct QuotaHeadline: View {
  let title: UsagePageRules.Title
  let now: Double
  let left: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      big.font(Typography.scaled(23, .semibold, relativeTo: .title2))
        .foregroundStyle(Palette.ink).lineLimit(2).minimumScaleFactor(0.72)
      if let small = title.small {
        Text(verbatim: note(small)).font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
      }
    }.accessibilityElement(children: .combine)
  }

  private var big: Text {
    let n = UsageNumber.text(String(title.big.count ?? 0), 26)
    switch title.big.kind {
    case "need": return Text("\(n) need attention", tableName: "Yuyu")
    case "usable": return Text("\(n) ready", tableName: "Yuyu")
    case "allUsed": return Text("All used up", tableName: "Yuyu")
    case "reading": return Text("Reading…")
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
              progress: Double(mode.showsRemaining ? 100 - window.percent : window.percent) / 100,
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
              UsageNumber.text(String(mode.showsRemaining ? 100 - window.percent : window.percent) + "%", 14)
            }.lineLimit(1).minimumScaleFactor(0.65)
          }
        }
      }.padding(14).usageSurface(18)
    }
  }
}
