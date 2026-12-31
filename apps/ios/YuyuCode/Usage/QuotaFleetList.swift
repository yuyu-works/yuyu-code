import SwiftUI
import YuyuKit

private extension UsagePageRules.Window {
  var exhausted: Bool { reached || percent >= 100 }

  func fleetValue(left: Bool) -> String {
    if exhausted { return String(localized: "Used up") }
    return String(left ? 100 - percent : percent) + "%"
  }
}

extension QuotaCard {
  fileprivate var fleetInk: Color {
    if risk == .login { return Palette.usageWarn }
    if risk == .stopped || card.state == .failed || account.kind == "used" { return Palette.usageBad }
    if risk == .soon || account.kind == "early" { return Palette.usageWarn }
    return Palette.ink
  }

  fileprivate func fleetMessage(_ now: Double, symbols: UsageCurrencySymbols) -> String {
    if risk == .stopped { return String(localized: "Subscription stopped", table: "Yuyu") }
    if risk == .login { return String(localized: "Sign-in expired", table: "Yuyu") }
    if card.state == .failed { return String(localized: "Read failed", table: "Yuyu") }
    if card.state == .reading { return String(localized: "Reading…", table: "Yuyu") }
    if card.state == .notYet { return String(localized: "Quota appears after first use", table: "Yuyu") }
    if let status = quotaStatus(now: now, symbols: symbols) { return status }
    guard let first = windows.first else { return "" }
    return QuotaWindowRow.status(first, now: now, symbols: symbols)
  }

  func fleetStatus(_ now: Double, left: Bool, symbols: UsageCurrencySymbols) -> Text {
    var parts = [card.tier].compactMap { $0 }
    var percent: String?
    if !blocked, let window = account.lineWindow {
      let value = window.fleetValue(left: left)
      if window.exhausted {
        parts.append(window.name + " " + value)
      } else {
        percent = value
        parts.append(
          left
            ? String(localized: "\(window.name) left \(value)", table: "Yuyu")
            : String(localized: "\(window.name) used \(value)", table: "Yuyu"))
      }
    }
    var text = AttributedString(parts.joined(separator: " · "))
    if let percent { UsageNumber.apply(percent, in: &text, 14, relativeTo: .body) }
    let message = fleetMessage(now, symbols: symbols)
    if !message.isEmpty {
      if !parts.isEmpty { text.append(AttributedString(String(localized: "Usage separator", table: "Yuyu"))) }
      var status = AttributedString(message)
      status.font = Typography.scaled(14, .semibold, relativeTo: .body)
      status.foregroundColor = fleetInk
      text.append(status)
    }
    return Text(text)
  }
}

struct FleetList: View {
  let fleet: QuotaFleet
  let names: UsageNames
  let now: Double
  @Binding var filter: FleetFilter
  @Binding var sort: QuotaSort
  let sorted: [QuotaCard]
  let show: (String) -> Void
  let retry: (QuotaCard) -> Void
  let reorder: ([String]) -> Void
  let visible: (String, Bool) -> Void

  private var rows: [QuotaCard] {
    var rows = sort == .risk ? fleet.ordered : sorted
    if filter.kind != "all" { rows = rows.filter { $0.account.kind == filter.kind } }
    if let key = filter.group, let group = fleet.ready.first(where: { QuotaFleet.key($0) == key }) {
      let members = Set(group.ids)
      rows = rows.filter { members.contains($0.id) }
    }
    let query = filter.query.trimmingCharacters(in: .whitespacesAndNewlines)
    return query.isEmpty ? rows : rows.filter { $0.heading.localizedCaseInsensitiveContains(query) }
  }

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      if !filter.searching && filter.kind == "all" && sort == .risk {
        statusGroups
        readyGroups
        if YuyuBrand.SUBSCRIPTION_DATES {
          FleetHistogram(values: fleet.due, due: true).quotaSurface().padding(.top, 14)
        }
      } else {
        results(rows)
      }
    }
    .coordinateSpace(.named(QuotaReorder.space))
    .font(Typography.scaled(14, relativeTo: .body))
  }

  @ViewBuilder private func results(_ matches: [QuotaCard]) -> some View {
    if !filter.searching && filter.kind == "used" && (sort == .risk || sort == .reset) && !matches.isEmpty {
      let calendar = Calendar.current
      let buckets = Dictionary(grouping: matches) {
        UsagePageRules.resetSlot($0.account.back, now: now, calendar: calendar)
      }
      let slots = buckets.keys.sorted()
      ForEach(slots, id: \.self) { slot in
        let group = buckets[slot, default: []]
        heading(resetHeading(slot), group.count, order: slot == slots.first)
        entries(group)
      }
    } else {
      let title = filter.searching ? String(localized: "Found", table: "Yuyu") : QuotaFleet.label(filter.kind)
      heading(title, matches.count, order: !filter.searching)
      if matches.isEmpty {
        Text("No matching accounts", tableName: "Yuyu").foregroundStyle(Palette.ink3).padding()
      }
      let custom = sort == .custom && !filter.searching && filter.kind == "all"
      entries(matches, ids: custom ? sorted.map(\.id) : [])
    }
  }

  private func resetHeading(_ slot: Int) -> String {
    switch slot {
    case 0: String(localized: "Back within 1 hour", table: "Yuyu")
    case 1: String(localized: "Back in 1–3 hours", table: "Yuyu")
    case 2: String(localized: "Back later today", table: "Yuyu")
    case 3: String(localized: "Back tomorrow", table: "Yuyu")
    case 4: String(localized: "Back in 2 days", table: "Yuyu")
    default: String(localized: "Back later", table: "Yuyu")
    }
  }

  private var statusKinds: [String] {
    QuotaFleet.sections.filter { fleet.counts[$0, default: 0] > 0 }
  }

  @ViewBuilder private var statusGroups: some View {
    let kinds = statusKinds
    ForEach(kinds, id: \.self) { kind in
      if let list = fleet.kinds[kind] {
        let more = list.count > 3
        let histogram = kind == "used"
        heading(QuotaFleet.label(kind), list.count, order: kind == kinds.first)
        if histogram {
          FleetHistogram(values: fleet.resets, due: false).fleetSurface(first: true, last: false)
        }
        entries(Array(list.prefix(3)), header: histogram, footer: more)
        if more {
          Button {
            filter.kind = kind
          } label: {
            HStack(spacing: 3) {
              Text("See all \(list.count)", tableName: "Yuyu")
              Image(icon: .chevronRight).font(Typography.icon(14))
            }.frame(maxWidth: .infinity, minHeight: 42).contentShape(Rectangle())
          }.buttonStyle(.plain).foregroundStyle(Palette.ink3).font(Typography.scaled(13.5, relativeTo: .footnote))
            .fleetSurface(first: false, last: true)
        }
      }
    }
  }

  @ViewBuilder private var readyGroups: some View {
    if let count = fleet.counts["ok"], count > 0 {
      heading(QuotaFleet.label("ok"), count, order: statusKinds.isEmpty)
      ForEach(fleet.ready.indices, id: \.self) { index in
        let group = fleet.ready[index]
        Button {
          filter.kind = "ok"
          filter.group = QuotaFleet.key(group)
        } label: {
          HStack(spacing: 10) {
            if let key = group.agent { AgentMark(key, size: 22) }
            VStack(alignment: .leading, spacing: 3) {
              Text(verbatim: QuotaFleet.name(group, names)).font(Typography.scaled(16, .semibold, relativeTo: .body))
              readyNote(group).font(Typography.scaled(13, relativeTo: .footnote))
                .foregroundStyle(Palette.ink3)
            }
            Spacer(minLength: 0)
            Image(icon: .chevronRight).font(Typography.icon(15)).foregroundStyle(Palette.ink3)
          }.padding(.horizontal, 16).padding(.vertical, 9).frame(minHeight: 66).contentShape(Rectangle())
        }.buttonStyle(.plain)
          .fleetSurface(first: index == 0, last: index == fleet.ready.count - 1)
      }
    }
  }

  private func readyNote(_ group: UsagePageRules.Agent) -> Text {
    guard let avg = group.average else { return Text("\(group.count) accounts", tableName: "Yuyu") }
    let label = String(localized: "\(group.count) · Average used \(avg)%", table: "Yuyu")
    return UsageNumber.inline("\(avg)%", in: label, 13)
  }

  private func heading(_ text: String, _ count: Int, order: Bool) -> some View {
    HStack(spacing: 4) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text(verbatim: text).font(Typography.scaled(16, .semibold, relativeTo: .body))
        UsageNumber.text(String(count), 16).foregroundStyle(Palette.ink3)
      }.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
      if order { QuotaOrder(sort: $sort, fleet: true) }
    }.padding(.leading, 4).padding(.top, 12).padding(.bottom, 8)
  }

  private func entries(
    _ list: [QuotaCard], header: Bool = false, footer: Bool = false, ids: [String] = []
  ) -> some View {
    ForEach(list) { card in
      FleetAccount(card: card, now: now, show: { show(card.id) }, retry: { retry(card) })
        .equatable()
        .onAppear { visible(card.id, true) }
        .onDisappear { visible(card.id, false) }
        .fleetSurface(first: !header && card.id == list.first?.id, last: !footer && card.id == list.last?.id)
        .modifier(QuotaReorder(id: card.id, ids: ids, on: !ids.isEmpty, move: reorder))
    }
  }
}

private extension View {
  /// Each lazy row paints only its own part of the card.
  func fleetSurface(first: Bool, last: Bool) -> some View {
    let top: CGFloat = first ? 20 : 0
    let bottom: CGFloat = last ? 20 : 0
    let shape = UnevenRoundedRectangle(
      topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: top)
    return background(Palette.usageWell, in: shape).overlay(alignment: .bottom) {
      if !last { Rectangle().fill(Palette.lineSubtle).frame(height: 0.5).padding(.horizontal, 16) }
    }
  }
}

private struct FleetAccount: View, Equatable {
  let card: QuotaCard
  let now: Double
  let show: () -> Void
  let retry: () -> Void
  @AppStorage(PlanLimitDisplayMode.storageKey) private var mode = PlanLimitDisplayMode.used
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.dynamicTypeSize) private var type

  nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.card.stamp == rhs.card.stamp && lhs.now == rhs.now
  }

  private var needsAction: Bool { card.account.kind == "need" || card.card.state == .failed }

  var body: some View {
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 6))
    layout {
      Button(action: show) {
        layout {
          identity
          if !needsAction { reading }
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }.buttonStyle(.plain)
      if needsAction { action.fixedSize(horizontal: false, vertical: true) }
    }
    .padding(.horizontal, 16).padding(.vertical, 9).frame(maxWidth: .infinity, minHeight: 66, alignment: .leading)
  }

  private var identity: some View {
    HStack(spacing: 9) {
      AgentMark(card.card.agentId, size: 26)
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: card.name).font(Typography.scaled(16, .semibold, relativeTo: .body))
          .lineLimit(type.isAccessibilitySize ? nil : 1).truncationMode(.middle)
        note.font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private var note: Text {
    let words = card.card.subscription.map { SubscriptionWords($0, now: UsageFormat.date(now)) }
    if !needsAction {
      return Text(verbatim: [card.card.tier, words?.title].compactMap { $0 }.joined(separator: " · "))
    }
    let failure = !card.blocked && card.card.state == .failed
    let status = card.risk == .soon && !failure
      ? SubscriptionWords.badge(card.risk, left: words?.left) : nil
    var label = AttributedString(status ?? card.fleetMessage(now, symbols: symbols))
    label.font = Typography.scaled(13, .medium, relativeTo: .footnote)
    label.foregroundColor = card.fleetInk
    if failure, let at = card.card.readAt {
      let time = UsageFormat.agoShort(at, now: UsageFormat.date(now))
      label.append(AttributedString(" · " + String(localized: "Reading from \(time)", table: "Yuyu")))
    } else if let tier = card.card.tier {
      label.append(AttributedString(" · " + tier))
    }
    return Text(label)
  }

  @ViewBuilder private var action: some View {
    if let failure = card.card.failure, !card.blocked {
      QuotaFailureRow(failure: failure, card: card, now: now, retry: retry, compact: true, actionOnly: true)
    } else if card.risk == .login || SubscriptionWebsite.url(for: card.card.agentId) != nil {
      QuotaAttention(card: card, compact: true)
    } else {
      Button(action: show) { Text("Details", tableName: "Yuyu") }.buttonStyle(QuotaPill())
    }
  }

  private var reading: some View {
    let window = card.account.lineWindow
    let message = card.fleetMessage(now, symbols: symbols)
    let urgent = card.account.kind == "used" || card.account.kind == "early"
    let statusFirst = window == nil || (urgent && !message.isEmpty)
    return VStack(alignment: type.isAccessibilitySize ? .leading : .trailing, spacing: 3) {
      if statusFirst {
        Text(verbatim: message).font(Typography.scaled(15.5, .semibold, relativeTo: .body))
      } else if let window {
        let value = window.fleetValue(left: mode.showsRemaining)
        (window.exhausted
          ? Text(verbatim: value).font(Typography.scaled(15.5, .semibold, relativeTo: .body))
          : UsageNumber.text(value, 15.5))
      }
      if let window {
        let value = window.fleetValue(left: mode.showsRemaining)
        let line = statusFirst
          ? window.name + " " + value : [window.name, message].filter { !$0.isEmpty }.joined(separator: " · ")
        (statusFirst && !window.exhausted ? UsageNumber.inline(value, in: line, 12.5) : Text(verbatim: line))
          .font(Typography.scaled(12.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
    }
    .foregroundStyle(card.fleetInk)
    .multilineTextAlignment(type.isAccessibilitySize ? .leading : .trailing)
    .fixedSize(horizontal: false, vertical: true)
  }
}

private struct FleetHistogram: View {
  let values: [Int]
  let due: Bool
  @Environment(\.dynamicTypeSize) private var type

  private var labels: [String] {
    let later = String(localized: "Later on", table: "Yuyu")
    if due {
      return [
        String(localized: "Ended", table: "Yuyu"), String(localized: "Within 3d", table: "Yuyu"),
        String(localized: "Within 7d", table: "Yuyu"), String(localized: "Within 30d", table: "Yuyu"),
        later, String(localized: "Unset", table: "Yuyu"),
      ]
    }
    return [
      String(localized: "Within 1h", table: "Yuyu"), String(localized: "Within 3h", table: "Yuyu"),
      String(localized: "Today"), String(localized: "Tomorrow"), String(localized: "In 2 days", table: "Yuyu"), later,
    ]
  }

  var body: some View {
    let top = CGFloat(max(1, values.max() ?? 1))
    let names = labels
    let columns = Array(
      repeating: GridItem(.flexible(), spacing: 4, alignment: .top), count: type.isAccessibilitySize ? 3 : 6)
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text(due ? "Subscription dates" : "When quota returns", tableName: "Yuyu")
          .font(Typography.scaled(17, .semibold, relativeTo: .headline))
        if due {
          Spacer(minLength: 4)
          Text("Renewals and expiries", tableName: "Yuyu")
            .font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.ink3)
        }
      }
      LazyVGrid(columns: columns, alignment: .center, spacing: 10) {
        ForEach(values.indices, id: \.self) { index in
          let height: CGFloat = values[index] == 0 ? 0 : max(3, 42 * CGFloat(values[index]) / top)
          VStack(spacing: 4) {
            UsageNumber.text(String(values[index]), 15).foregroundStyle(due && index == 0 ? Palette.limitBad : Palette.ink)
            UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4)
              .fill(color(index)).frame(width: 24, height: height).frame(height: 42, alignment: .bottom)
            Text(verbatim: names[index]).font(Typography.scaled(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink3).multilineTextAlignment(.center)
          }.frame(maxWidth: .infinity).accessibilityElement(children: .combine)
        }
      }
    }.padding(16)
  }

  private func color(_ index: Int) -> Color {
    if due && index == 0 { return Palette.limitBad }
    if due && index == 5 { return Palette.usageInk }
    return Palette.limitOk.opacity(0.62)
  }
}
