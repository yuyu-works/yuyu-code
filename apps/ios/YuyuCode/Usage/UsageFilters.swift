import SwiftUI
import YuyuKit

private extension PopItem {
  func usageFilter(_ icon: ImageResource, value: String?, fallback: String? = nil) -> PopItem {
    var item = self
    item.art = AnyView(
      Image(icon: icon).font(Typography.icon(19)).foregroundStyle(Palette.ink2).accessibilityHidden(true))
    let opensDrawer = more == nil
    return item.tail(
      HStack(spacing: 6) {
        if let value {
          Text(verbatim: value).font(Typography.scaled(13.5, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3).truncationMode(.middle)
        } else if let fallback {
          Color.clear.frame(width: 0, height: 0)
            .accessibilityElement().accessibilityLabel(Text(verbatim: fallback))
        }
        if opensDrawer {
          Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint)
            .accessibilityHidden(true)
        }
      })
  }
}

struct UsageTools: View {
  let model: UsagePageModel
  let hosts: [HostModel]
  let names: UsageNames
  let cards: [QuotaCard]
  let windows: [UsageWindow]
  @Binding var hidden: Bool
  let accounts: (Bool) -> Void
  let export: (UsageExport.Format) -> Void

  private var active: Bool {
    model.focus != nil || model.scope == .kettu || model.window != nil || model.modelFilter != nil
      || model.projectFilter != nil
  }

  var body: some View {
    PopButton {
      items
    } label: {
      GlassGroupIcon(.filter, size: 20).foregroundStyle(active ? UsageStyle.blue : Palette.ink)
    }
    .accessibilityLabel(Text("Filter"))
    .accessibilityIdentifier("usage-filter")
  }

  private var items: [PopItem] {
    let focus = model.focus
    let used = Set(model.used.values.flatMap(\.self))
    let ids = names.order.filter(used.contains) + used.subtracting(names.order).sorted()
    let agents: [PopItem] =
      [.row(String(localized: "All agents"), on: focus == nil) { model.choose(focus: nil) }]
      + ids.map { id in
        .row(names.agentName(id), art: AgentMark(id, size: 18), on: focus?.agentId == id) {
          model.choose(focus: .agent(id, hosts: hosts))
        }
      }
    var result: [PopItem] = [
      .more(String(localized: "Agents"), agents)
        .usageFilter(.bot, value: focus.map { names.agentName($0.agentId) }, fallback: String(localized: "All agents"))
    ]
    if !cards.isEmpty {
      let account = cards.first { $0.id == focus?.card }
      result.append(
        .row(String(localized: "Account")) { accounts(false) }
          .usageFilter(.user, value: account?.name, fallback: String(localized: "All accounts", table: "Yuyu")))
    }
    if model.fromComputer == true || model.scope == .kettu {
      result.append(
        .more(
          String(localized: "Source", table: "Yuyu"),
          [
            .row(String(localized: "Logs + Kettu"), on: model.scope == .computer) { model.choose(scope: .computer) },
            .row(String(localized: "Kettu only"), on: model.scope == .kettu) { model.choose(scope: .kettu) },
          ]
        ).usageFilter(
          .databaseCylinder,
          value: model.scope == .kettu ? String(localized: "Kettu only") : String(localized: "Logs + Kettu")))
    }
    if !windows.isEmpty || model.window != nil {
      let all = String(localized: "All windows", table: "Yuyu")
      let choices: [PopItem] =
        [.row(all, on: model.window == nil) { model.choose(window: nil) }]
        + windows.map { window in
          .row(window.name, on: model.window?.id == window.id) { model.choose(window: window) }
        }
      result.append(
        .more(String(localized: "Plan window"), choices)
          .usageFilter(.timer, value: model.window?.name, fallback: all))
    } else if cards.contains(where: { $0.windows.contains { $0.limit.length != nil && $0.resetsAt != nil } }) {
      result.append(
        .row(String(localized: "Plan window")) { accounts(true) }
          .usageFilter(.timer, value: nil, fallback: String(localized: "All windows", table: "Yuyu")))
    }
    result.append(.line)
    result.append(
      .row(String(localized: "Hide account names", table: "Yuyu"), icon: .eyeOff, on: hidden) {
        hidden.toggle()
      })
    result.append(
      .more(
        String(localized: "Export"), icon: .download, disabled: !model.canExport,
        UsageExport.Format.allCases.map { format in
          .row(format.name, icon: format.icon, value: format.note) { export(format) }
        }))
    return result
  }

  @ViewBuilder var chips: some View {
    if active {
      UsageWrap(spacing: 6) {
        if let focus = model.focus {
          UsageChip {
            model.choose(focus: nil)
          } label: {
            AgentMark(focus.agentId, size: 15)
            Text(verbatim: cards.first { $0.id == focus.card }?.name ?? names.agentName(focus.agentId))
          }
        }
        if model.scope == .kettu {
          UsageChip {
            model.choose(scope: .computer)
          } label: {
            Text("Kettu only")
          }
        }
        if let window = model.window {
          UsageChip {
            model.choose(window: nil)
          } label: {
            Text(verbatim: window.name)
          }
        }
        if let id = model.modelFilter {
          UsageChip {
            model.choose(model: id)
          } label: {
            Text(verbatim: id.isEmpty ? String(localized: "Unknown model") : names.safe(id))
          }
        }
        if let path = model.projectFilter {
          UsageChip {
            model.choose(project: path)
          } label: {
            Text(verbatim: path.isEmpty ? String(localized: "No project") : names.projectName(path))
          }
        }
      }
      if let window = model.window, !model.behind { UsageWindowNote(window: window) }
    }
  }
}

struct UsageAccountPicker: View {
  let cards: [QuotaCard]
  let model: UsagePageModel
  let names: UsageNames
  let pickingWindow: Bool
  let windows: (QuotaCard) -> [UsageWindow]
  @State private var query = ""
  @State private var harness: String?
  @Environment(\.putAway) private var dismiss

  var body: some View {
    let eligible = pickingWindow ? cards.filter { !windows($0).isEmpty } : cards
    let root = harness == nil && query.isEmpty
    let matches =
      root
      ? eligible
      : eligible.filter {
        (harness == nil || harness == $0.account.agent)
          && (query.isEmpty || $0.heading.localizedCaseInsensitiveContains(query))
      }
    VStack(spacing: 12) {
      header
      HStack(spacing: 7) {
        Image(icon: .search).font(Typography.icon(18)).foregroundStyle(Palette.ink2)
        TextField(String(localized: "Search \(eligible.count) accounts", table: "Yuyu"), text: $query)
          .font(Typography.scaled(15.5, relativeTo: .body))
          .textInputAutocapitalization(.never).autocorrectionDisabled()
      }
      .padding(.horizontal, 12).frame(minHeight: 38)
      .background(UsageStyle.track(large: true), in: RoundedRectangle(cornerRadius: 12))
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if !pickingWindow && root {
            Button {
              model.choose(focus: nil)
              dismiss()
            } label: {
              HStack(spacing: 11) {
                Image(icon: .user).font(Typography.icon(18)).foregroundStyle(Palette.ink2).frame(width: 26)
                Text("All accounts", tableName: "Yuyu")
                Spacer(minLength: 0)
                count(eligible.count)
                if model.focus == nil { check }
              }.frame(minHeight: 54).contentShape(Rectangle())
            }
            .accessibilityAddTraits(model.focus == nil ? .isSelected : [])
            divider
          }
          if matches.isEmpty {
            Text("No matching accounts", tableName: "Yuyu").foregroundStyle(Palette.ink3).padding()
          } else if matches.count >= 17 && root {
            groups(matches)
          } else {
            rows(matches)
          }
        }
        .padding(.horizontal, 4)
        .font(Typography.scaled(15.5, .semibold, relativeTo: .body))
        .foregroundStyle(Palette.ink).buttonStyle(.plain)
      }
      .scrollDismissesKeyboard(.interactively)
      .id(harness)
    }
    .padding(.horizontal, 16).padding(.top, 10)
    .drawerHeight(.half(640, tall: 900), fill: Palette.raised)
  }

  private var header: some View {
    ZStack {
      (pickingWindow ? Text("Plan window") : Text("Account"))
        .font(Typography.scaled(17, .semibold, relativeTo: .headline))
        .foregroundStyle(Palette.ink).multilineTextAlignment(.center)
        .padding(.horizontal, 44).accessibilityAddTraits(.isHeader)
      HStack {
        if harness != nil {
          Button {
            harness = nil
          } label: {
            Image(icon: .back).frame(width: 40, height: 40).contentShape(Circle())
          }.accessibilityLabel(Text("All accounts", tableName: "Yuyu"))
        }
        Spacer(minLength: 0)
        Button(action: dismiss) {
          Image(icon: .close).frame(width: 40, height: 40)
            .background(UsageStyle.track(large: true), in: Circle())
        }.accessibilityLabel(Text("Close"))
      }
      .font(Typography.icon(18)).foregroundStyle(Palette.ink2).buttonStyle(.plain)
    }
    .frame(minHeight: 52)
  }

  private var divider: some View { Palette.line.frame(height: 0.5) }

  private func count(_ number: Int) -> some View {
    Text(verbatim: String(number)).font(Typography.scaled(14.5, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink3)
  }

  private var check: some View {
    Image(icon: .check).font(Typography.icon(16)).foregroundStyle(UsageStyle.blue).accessibilityHidden(true)
  }

  private var arrow: some View {
    Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint).accessibilityHidden(true)
  }

  @ViewBuilder private func groups(_ list: [QuotaCard]) -> some View {
    let groups = UsagePageRules.agents(list.map(\.account), max: list.count)
    ForEach(groups, id: \.agent) { group in
      if let key = group.agent {
        Button {
          harness = key
        } label: {
          HStack(spacing: 11) {
            AgentMark(key, size: 26)
            Text(verbatim: QuotaFleet.name(group, names))
            Spacer(minLength: 0)
            count(group.count)
            arrow
          }.frame(minHeight: 54).contentShape(Rectangle())
        }
        if key != groups.last?.agent { divider.padding(.leading, 37) }
      }
    }
    let recent = model.recentAccounts.compactMap { id in list.first { $0.id == id } }
    if !recent.isEmpty {
      Text("Recently viewed", tableName: "Yuyu")
        .font(Typography.scaled(13, .medium, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
        .padding(.top, 14).padding(.bottom, 2)
      rows(recent)
    }
  }

  private func rows(_ list: [QuotaCard]) -> some View {
    ForEach(list) { card in
      row(card)
        .overlay(alignment: .bottom) {
          if card.id != list.last?.id { divider.padding(.leading, 37) }
        }
    }
  }

  @ViewBuilder private func row(_ card: QuotaCard) -> some View {
    if pickingWindow {
      PopButton {
        windows(card).map { window in
          .row(window.name) {
            model.choose(account: card, window: window)
            dismiss()
          }
        }
      } label: {
        label(card)
      }
    } else {
      Button {
        model.choose(focus: .account(card.card))
        dismiss()
      } label: {
        label(card)
      }
    }
  }

  private func label(_ card: QuotaCard) -> some View {
    let plan = card.card.subscription.map { SubscriptionWords($0) }
    let date = SubscriptionWords.badge(card.risk, left: plan?.left) ?? plan?.title
    let detail = [card.card.tier, date].compactMap { $0 }.joined(separator: " · ")
    return HStack(spacing: 11) {
      AgentMark(card.card.agentId, size: 26)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: card.heading).multilineTextAlignment(.leading)
        if !detail.isEmpty {
          Text(verbatim: detail).font(Typography.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
        }
      }
      Spacer(minLength: 0)
      if pickingWindow {
        arrow
      } else if model.focus?.card == card.id {
        check
      }
    }
    .padding(.vertical, 5).frame(minHeight: 54).contentShape(Rectangle())
    .accessibilityAddTraits(!pickingWindow && model.focus?.card == card.id ? .isSelected : [])
  }
}
