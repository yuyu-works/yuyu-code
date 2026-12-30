import SwiftUI
import YuyuKit

@MainActor extension QuotaCard {
  func quotaNotice(now: Double) -> String? {
    switch risk {
    case .login: return String(localized: "Sign-in expired")
    case .stopped: return String(localized: "Subscription ended", table: "Yuyu")
    case .soon:
      let words = card.subscription.map { SubscriptionWords($0, now: UsageFormat.date(now)) }
      return SubscriptionWords.badge(risk, left: words?.left)
    case .other: return nil
    }
  }
}

@MainActor private extension QuotaBoardPlan.Reading {
  var name: String { group.map(QuotaCardView.name) ?? QuotaWindowRow.name(window.limit) }

  func ink(_ normal: Color) -> Color {
    switch window.tone {
    case .bad: Palette.usageBad
    case .warn: Palette.usageWarn
    default: normal
    }
  }
}

/// A row in the two short lists or an independently movable card in the grid.
struct QuotaPanel: View {
  typealias Reading = QuotaBoardPlan.Reading
  let card: QuotaCard
  let plan: QuotaBoardPlan.Card
  let now: Double
  let left: Bool
  let few: Bool
  let row: Bool
  let show: () -> Void
  let retry: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(AppModel.self) private var app
  @State private var small = false

  private var stacked: Bool { typeSize.isAccessibilitySize }
  private var failed: Bool { card.card.state == .failed }
  private var across: Bool {
    if case .wide = plan { return true }
    return few
  }
  private var date: SubscriptionWords? {
    guard let subscription = card.card.subscription, subscription.date != nil else { return nil }
    return SubscriptionWords(subscription, now: UsageFormat.date(now))
  }

  var body: some View {
    if row {
      content.padding(.vertical, 11)
    } else {
      content
        .padding(.horizontal, small ? 12 : 14).padding(.vertical, 13)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .background {
          Color.clear.contentShape(Rectangle()).onTapGesture(perform: show).accessibilityHidden(true)
        }
        .modifier(UsageSurface())
        .onGeometryChange(for: Bool.self) {
          $0.size.width < 174
        } action: {
          small = $0
        }
    }
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 6) {
      let layout =
        stacked || !row
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        : AnyLayout(HStackLayout(spacing: 8))
      layout {
        Button(action: show) {
          Group {
            if row { line } else { panel }
          }
          .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text("Show account details", tableName: "Yuyu"))
        if card.risk != .other {
          QuotaAttention(card: card, compact: true).fixedSize(horizontal: !stacked, vertical: true)
        }
      }
      if card.risk == .login, let last = card.card.lastRead(in: app, now: now) {
        Text(verbatim: last)
      }
      if card.risk != .login, let failure = card.card.failure {
        QuotaFailureRow(failure: failure, card: card, now: now, retry: retry, compact: !row)
      }
    }
    .font(Typography.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
    .multilineTextAlignment(.leading)
  }

  private var name: some View {
    Text(verbatim: card.name)
      .font(Typography.scaled(row ? 15.5 : 14.5, .semibold, relativeTo: .subheadline))
      .tracking(-0.25).foregroundStyle(Palette.ink)
      .lineLimit(1).truncationMode(.middle)
  }

  private var info: some View {
    HStack(spacing: 3) {
      if let tier = card.card.tier {
        Text(verbatim: tier)
        if date != nil { Text(verbatim: "·") }
      }
      if let date {
        Text(verbatim: date.title)
          .foregroundStyle((date.left ?? 0) < 0 ? Palette.usageWarn : Palette.ink3)
      }
    }
    .lineLimit(1).minimumScaleFactor(0.7)
  }

  private func notice(_ text: String) -> some View {
    HStack(spacing: 4) {
      Text(verbatim: text).foregroundStyle(card.risk == .stopped ? Palette.usageBad : Palette.usageWarn)
      if card.risk == .soon, let main {
        Text(verbatim: "·")
        secondary(main)
      } else if let tier = card.card.tier {
        Text(verbatim: "· \(tier)")
      }
    }.lineLimit(1).minimumScaleFactor(0.7)
  }

  private var main: Reading? {
    switch plan {
    case .compact(let reading, _, _): reading
    case .wide(let panels): panels.first?.main
    case .row(let last, _): last
    }
  }

  private var line: some View {
    let layout =
      stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    return layout {
      HStack(spacing: 11) {
        AgentMark(card.card.agentId, size: 26)
        VStack(alignment: .leading, spacing: 2) {
          name
          if let text = card.quotaNotice(now: now) {
            notice(text)
          } else if case .row(_, let others) = plan, let other = others.first {
            secondary(other)
          } else {
            info
          }
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
      if case .row(let last, _) = plan {
        VStack(alignment: stacked ? .leading : .trailing, spacing: 2) {
          let back = last.window.resetsAt.map { String(localized: "Back in \(UsageFormat.left($0 - now))") }
          Text(verbatim: back ?? String(localized: "Used up"))
            .font(Typography.scaled(15.5, .semibold, relativeTo: .subheadline)).foregroundStyle(Palette.usageBad)
          secondary(last)
        }.minimumScaleFactor(0.75).lineLimit(1).opacity(failed ? 0.42 : 1)
      }
    }
  }

  private var panel: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 7) {
        AgentMark(card.card.agentId, size: few ? 22 : 19)
        name
        if across && !stacked && !card.blocked {
          Spacer(minLength: 0)
          info
        }
      }.frame(minHeight: 20)
      if let text = card.quotaNotice(now: now) { notice(text).padding(.top, 7) }
      if !card.blocked {
        readings.opacity(failed ? 0.42 : 1)
        if !across || stacked { info.padding(.top, 2) }
      }
      extra
    }
  }

  @ViewBuilder private var readings: some View {
    if card.card.state == .reading {
      UsagePulse(width: 64, height: 22).padding(.vertical, 10)
      UsagePulse(height: 5, radius: 3).accessibilityLabel(Text("Reading…"))
    } else if card.card.state == .notYet {
      Text("No plan usage reported yet. It will appear after this agent sends its next request.")
        .lineLimit(2).padding(.vertical, 9)
    } else {
      switch plan {
      case .wide(let panels):
        let columns = stacked ? 1 : min(2, panels.count)
        LazyVGrid(
          columns: Array(repeating: GridItem(.flexible(), spacing: 24, alignment: .topLeading), count: max(1, columns)),
          spacing: 10
        ) {
          ForEach(Array(panels.enumerated()), id: \.offset) { _, panel in
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: panel.main.name).fontWeight(.medium).lineLimit(1).minimumScaleFactor(0.7)
              gauge(panel.main, others: panel.others)
            }
          }
        }.padding(.top, 9)
      case .compact(let main?, let others, let more):
        if few {
          let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 24))
          layout {
            gauge(main)
            if let next = others.first, next.group == nil { gauge(next) }
          }.padding(.top, 8)
          ForEach(others.dropFirst(others.first?.group == nil ? 1 : 0), id: \.window.id) { other in
            HStack(spacing: 8) {
              Text(verbatim: other.name).lineLimit(1).minimumScaleFactor(0.7).layoutPriority(1)
              bar(other)
              Text(verbatim: "\(other.percent)%").lineLimit(1).fontWeight(.semibold)
                .foregroundStyle(other.ink(Palette.ink)).layoutPriority(1)
            }.padding(.top, 11)
          }
        } else {
          gauge(main, others: others).padding(.top, 8)
        }
        if more > 0 { Text("\(more) more items", tableName: "Yuyu").lineLimit(1).minimumScaleFactor(0.7) }
      case .compact, .row: EmptyView()
      }
    }
  }

  private func secondary(_ reading: Reading) -> some View {
    HStack(spacing: 3) {
      Text(verbatim: reading.name)
      Text(verbatim: "\(reading.percent)%").fontWeight(.semibold).foregroundStyle(reading.ink(Palette.ink))
        .layoutPriority(1)
    }.lineLimit(1).minimumScaleFactor(0.7)
  }

  private func gauge(_ reading: Reading, others: [Reading] = []) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .bottom, spacing: 4) {
        HStack(alignment: .firstTextBaseline, spacing: 1) {
          Text(verbatim: "\(reading.percent)").font(
            Typography.scaled(small ? 21.5 : 23, .semibold, relativeTo: .title3)
          ).tracking(-0.7)
          Text(verbatim: "%").font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
        }.foregroundStyle(reading.ink(Palette.ink)).layoutPriority(2)
        Text(verbatim: QuotaWindowRow.name(reading.window.limit)).padding(.bottom, 2)
        Spacer(minLength: 0)
        if !others.isEmpty {
          VStack(alignment: .trailing, spacing: 0) {
            ForEach(Array(others.enumerated()), id: \.offset) { _, other in secondary(other) }
          }.layoutPriority(1)
        }
      }
      .lineLimit(1).minimumScaleFactor(0.7).frame(minHeight: 32, alignment: .bottom)
      bar(reading).padding(.top, 8)
      if !failed { status(reading).padding(.top, 9) }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func status(_ reading: Reading) -> some View {
    Text(verbatim: QuotaWindowRow.status(reading.window, now: now, symbols: symbols))
      .foregroundStyle(reading.ink(Palette.ink3)).lineLimit(1).minimumScaleFactor(0.68)
  }

  private func bar(_ reading: Reading) -> some View {
    QuotaBar(window: reading.window, left: left, shown: reading.percent, height: 5)
  }

  @ViewBuilder private var extra: some View {
    if let balance = card.shownBalances(now: now).first {
      let label = balance.localizedLabel()
      let value = UsageFormat.balance(balance.amount, balance.currency, symbols: symbols)
      Text(verbatim: (label.isEmpty ? String(localized: "Balance") : label) + " " + value)
        .lineLimit(1).minimumScaleFactor(0.7).padding(.top, 2)
    } else if let resets = card.card.resets, resets.count > 0 {
      Text("\(resets.count) resets").lineLimit(1).minimumScaleFactor(0.7).padding(.top, 2)
    }
  }
}
