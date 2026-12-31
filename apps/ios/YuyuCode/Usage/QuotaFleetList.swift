import SwiftUI
import YuyuKit

extension QuotaCard {
  func fleetStatus(_ now: Double, left: Bool = false) -> String {
    var parts = [QuotaFleet.label(account.kind)]
    if let tight = account.fullest, !blocked {
      parts.append(tight.name + " " + String(left ? 100 - tight.percent : tight.percent) + "%")
    }
    if let at = account.line.at, !blocked {
      let time = UsageFormat.left(max(0, at - now))
      switch account.line.kind {
      case "back": parts.append(String(localized: "Back in \(time)"))
      case "early": parts.append(String(localized: "Est. runs out in \(time)"))
      case "reset": parts.append(String(localized: "Resets in \(time)"))
      default: break
      }
    }
    return parts.joined(separator: " · ")
  }
}

struct FleetList: View {
  let fleet: QuotaFleet
  let names: UsageNames
  let now: Double
  @Binding var filter: FleetFilter
  let sort: QuotaSort
  let sorted: [QuotaCard]
  let show: (String) -> Void
  let retry: (QuotaCard) -> Void
  let reorder: ([String]) -> Void
  let visible: (String, Bool) -> Void

  private var rows: [QuotaCard] {
    var rows = sort == .risk ? fleet.ordered : sorted
    if filter.kind != "all" { rows = rows.filter { $0.account.kind == filter.kind } }
    if let key = filter.group, let group = fleet.groups.first(where: { QuotaFleet.key($0) == key }) {
      let members = Set(group.ids)
      rows = rows.filter { members.contains($0.id) }
    }
    let query = filter.query.trimmingCharacters(in: .whitespacesAndNewlines)
    return query.isEmpty ? rows : rows.filter { $0.heading.localizedCaseInsensitiveContains(query) }
  }

  var body: some View {
    let custom = sort == .custom && !filter.searching && filter.kind == "all"
    let ids = custom ? sorted.map(\.id) : []
    LazyVStack(alignment: .leading, spacing: 0) {
      if filter.searching || filter.kind != "all" || sort != .risk {
        let matches = rows
        if matches.isEmpty {
          Text("No matching accounts", tableName: "Yuyu").foregroundStyle(Palette.ink3).padding()
        }
        ForEach(matches) { card in
          row(card).modifier(QuotaReorder(id: card.id, ids: ids, on: custom, move: reorder))
        }
      } else {
        statusGroups
        readyGroups
        if YuyuBrand.SUBSCRIPTION_DATES { FleetHistogram(values: fleet.due, due: true).padding(.top, 14) }
      }
    }
    .coordinateSpace(.named(QuotaReorder.space))
    .font(Typography.scaled(14, relativeTo: .body))
  }

  @ViewBuilder private var statusGroups: some View {
    ForEach(["need", "used", "early", "blank"], id: \.self) { kind in
      if let list = fleet.kinds[kind], !list.isEmpty {
        heading(QuotaFleet.label(kind), list.count)
        if kind == "used" { FleetHistogram(values: fleet.resets, due: false) }
        ForEach(list.prefix(3)) { card in row(card) }
        if list.count > 3 {
          Button {
            filter.kind = kind
          } label: {
            HStack {
              Text("See all \(list.count)", tableName: "Yuyu")
              Image(icon: .chevronRight)
            }.frame(maxWidth: .infinity, minHeight: 42).contentShape(Rectangle())
          }.buttonStyle(.plain).foregroundStyle(UsageStyle.blue).background(UsageStyle.card)
        }
      }
    }
  }

  @ViewBuilder private var readyGroups: some View {
    if let count = fleet.counts["ok"], count > 0 {
      heading(QuotaFleet.label("ok"), count)
      ForEach(fleet.groups.indices, id: \.self) { index in
        let group = fleet.groups[index]
        let number: Int = fleet.cells[index].count { $0.kind == "ok" }
        if number > 0 {
          Button {
            filter.kind = "ok"
            filter.group = QuotaFleet.key(group)
          } label: {
            HStack {
              if let key = group.agent { AgentMark(key, size: 21) }
              Text(verbatim: QuotaFleet.name(group, names))
              Spacer()
              UsageNumber.text(String(number), 16)
              Image(icon: .chevronRight)
            }.padding(.horizontal, 14).frame(minHeight: 50).background(UsageStyle.card)
          }.buttonStyle(.plain)
        }
      }
    }
  }

  private func heading(_ text: String, _ count: Int) -> some View {
    HStack {
      Text(verbatim: text).fontWeight(.semibold)
      UsageNumber.text(String(count), 15).foregroundStyle(Palette.ink3)
    }.padding(.vertical, 12).accessibilityAddTraits(.isHeader)
  }

  private func row(_ card: QuotaCard) -> some View {
    FleetAccount(card: card, now: now, show: { show(card.id) }, retry: { retry(card) })
      .equatable()
      .onAppear { visible(card.id, true) }
      .onDisappear { visible(card.id, false) }
  }
}

private struct FleetAccount: View, Equatable {
  let card: QuotaCard
  let now: Double
  let show: () -> Void
  let retry: () -> Void
  @AppStorage(PlanLimitDisplayMode.storageKey) private var mode = PlanLimitDisplayMode.used

  nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.card.stamp == rhs.card.stamp
  }

  var body: some View {
    let plan = card.card.subscription.map { SubscriptionWords($0, now: UsageFormat.date(now)) }
    let date = SubscriptionWords.badge(card.risk, left: plan?.left) ?? plan?.title
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Button(action: show) {
          HStack(spacing: 9) {
            AgentMark(card.card.agentId, size: 26)
            VStack(alignment: .leading, spacing: 3) {
              Text(verbatim: card.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
              Text(verbatim: [card.card.tier, date].compactMap { $0 }.joined(separator: " · "))
                .foregroundStyle(card.risk == .other ? Palette.ink3 : Palette.usageWarn).font(Typography.facts)
            }
            Spacer(minLength: 0)
            if !card.blocked {
              reading
            }
          }.frame(minHeight: 50).contentShape(Rectangle())
        }.buttonStyle(.plain)
        if card.blocked { QuotaAttention(card: card, compact: true) }
      }
      if let failure = card.card.failure, !card.blocked {
        QuotaFailureRow(failure: failure, card: card, now: now, retry: retry, compact: true)
      }
    }.padding(.horizontal, 14).padding(.vertical, 7).background(UsageStyle.card)
      .overlay(alignment: .bottom) { Divider().padding(.leading, 48) }
  }

  private var reading: some View {
    VStack(alignment: .trailing, spacing: 3) {
      if let tight = card.account.fullest {
        let percent: Int = mode.showsRemaining ? 100 - tight.percent : tight.percent
        let ink: Color =
          card.account.kind == "used"
          ? Palette.usageBad : card.account.kind == "early" ? Palette.usageWarn : Palette.ink
        UsageNumber.text(String(percent) + "%", 16).foregroundStyle(ink)
      }
      Text(verbatim: card.fleetStatus(now, left: mode.showsRemaining))
        .font(Typography.facts).foregroundStyle(Palette.ink3).multilineTextAlignment(.trailing)
        .lineLimit(2).minimumScaleFactor(0.7)
    }.frame(maxWidth: 155, alignment: .trailing)
  }
}

private struct FleetHistogram: View {
  let values: [Int]
  let due: Bool

  private var labels: [String] {
    if due {
      return [
        String(localized: "Ended", table: "Yuyu"), String(localized: "Within 3d", table: "Yuyu"),
        String(localized: "4–7d", table: "Yuyu"), String(localized: "8–30d", table: "Yuyu"),
        String(localized: "Later", table: "Yuyu"), String(localized: "No date", table: "Yuyu"),
      ]
    }
    return [
      String(localized: "Within 1h", table: "Yuyu"), String(localized: "Within 3h", table: "Yuyu"),
      String(localized: "Today"), String(localized: "Tomorrow"), String(localized: "In 2 days", table: "Yuyu"),
      String(localized: "Later", table: "Yuyu"),
    ]
  }

  var body: some View {
    let top = CGFloat(max(1, values.max() ?? 1))
    let names = labels
    VStack(alignment: .leading, spacing: 10) {
      Text(due ? "Subscription dates" : "When quota returns", tableName: "Yuyu").fontWeight(.semibold)
      HStack(alignment: .bottom, spacing: 4) {
        ForEach(values.indices, id: \.self) { index in
          VStack(spacing: 4) {
            UsageNumber.text(String(values[index]), 14)
            RoundedRectangle(cornerRadius: 3)
              .fill(due && index == 0 ? Palette.usageBad : due && index < 3 ? Palette.usageWarn : UsageStyle.plot[0])
              .frame(height: values[index] == 0 ? 0 : max(3, 44 * CGFloat(values[index]) / top))
            Text(verbatim: names[index]).font(Typography.facts).lineLimit(1).minimumScaleFactor(0.5)
          }.frame(maxWidth: .infinity).accessibilityElement(children: .combine)
        }
      }
    }.padding(15).usageSurface()
  }
}
