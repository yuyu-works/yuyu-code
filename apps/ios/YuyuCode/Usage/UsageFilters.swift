import SwiftUI
import YuyuKit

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
      .more(
        String(localized: "Agents"), icon: .layers,
        value: focus.map { names.agentName($0.agentId) } ?? String(localized: "All agents"), agents)
    ]
    if !cards.isEmpty {
      let account = cards.first { $0.id == focus?.card }
      result.append(
        .row(
          String(localized: "Account"), icon: .bot,
          value: account?.name ?? String(localized: "All accounts", table: "Yuyu"), action: { accounts(false) }))
    }
    if model.fromComputer == true || model.scope == .kettu {
      result.append(
        .more(
          String(localized: "Source", table: "Yuyu"), icon: .databaseCylinder,
          value: model.scope == .kettu ? String(localized: "Kettu only") : String(localized: "Logs + Kettu"),
          [
            .row(String(localized: "Logs + Kettu"), on: model.scope == .computer) { model.choose(scope: .computer) },
            .row(String(localized: "Kettu only"), on: model.scope == .kettu) { model.choose(scope: .kettu) },
          ]))
    }
    if !windows.isEmpty || model.window != nil {
      let all = String(localized: "All windows", table: "Yuyu")
      let choices: [PopItem] =
        [.row(all, on: model.window == nil) { model.choose(window: nil) }]
        + windows.map { window in
          .row(window.name, on: model.window?.id == window.id) { model.choose(window: window) }
        }
      result.append(.more(String(localized: "Plan window"), icon: .timer, value: model.window?.name ?? all, choices))
    } else if cards.contains(where: { $0.windows.contains { $0.limit.length != nil && $0.resetsAt != nil } }) {
      result.append(
        .row(String(localized: "Plan window"), icon: .timer, value: String(localized: "All windows", table: "Yuyu")) {
          accounts(true)
        })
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
    let matches = eligible.filter {
      (harness == nil || harness == $0.account.agent)
        && (query.isEmpty || $0.heading.localizedCaseInsensitiveContains(query))
    }
    VStack(spacing: 8) {
      UsageDrawerHead(title: pickingWindow ? Text("Plan window") : Text("Account")) { EmptyView() }
      HStack {
        if harness != nil {
          Button {
            harness = nil
          } label: {
            Image(systemName: "chevron.backward")
          }
          .accessibilityLabel(Text("All accounts", tableName: "Yuyu"))
        }
        TextField(String(localized: "Search \(eligible.count) accounts", table: "Yuyu"), text: $query)
          .textInputAutocapitalization(.never).autocorrectionDisabled().padding(12).background(
            Palette.subtle, in: Capsule())
      }
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if !pickingWindow && harness == nil && query.isEmpty {
            Button {
              model.choose(focus: nil)
              dismiss()
            } label: {
              HStack {
                Image(systemName: "person").frame(width: 26)
                Text("All accounts", tableName: "Yuyu")
                Spacer()
                UsageNumber.text(String(eligible.count), 16)
                if model.focus == nil { Image(systemName: "checkmark").foregroundStyle(UsageStyle.blue) }
              }.frame(minHeight: 48).contentShape(Rectangle())
            }
          }
          if matches.isEmpty {
            Text("No matching accounts", tableName: "Yuyu").foregroundStyle(Palette.ink3).padding()
          } else if matches.count >= 17 && harness == nil && query.isEmpty {
            groups(matches)
          } else {
            ForEach(matches) { card in row(card) }
          }
        }.buttonStyle(.plain)
      }.frame(height: 330)
    }.padding(.horizontal, 16)
  }

  @ViewBuilder private func groups(_ list: [QuotaCard]) -> some View {
    let groups = UsagePageRules.agents(list.map(\.account), max: list.count)
    ForEach(groups, id: \.agent) { group in
      if let key = group.agent {
        Button {
          harness = key
        } label: {
          HStack {
            AgentMark(key, size: 26)
            Text(verbatim: QuotaFleet.name(group, names)).lineLimit(1)
            Spacer()
            UsageNumber.text(String(group.count), 16)
            Image(icon: .chevronRight)
          }.frame(minHeight: 48).contentShape(Rectangle())
        }
      }
    }
    let recent = model.recentAccounts.compactMap { id in list.first { $0.id == id } }
    if !recent.isEmpty {
      Text("Recently viewed", tableName: "Yuyu").font(Typography.facts).foregroundStyle(Palette.ink3).padding(.top, 12)
      ForEach(recent) { card in row(card) }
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
    HStack {
      AgentMark(card.card.agentId, size: 26)
      VStack(alignment: .leading) {
        Text(verbatim: card.heading).lineLimit(1).truncationMode(.middle)
        if let tier = card.card.tier {
          Text(verbatim: tier).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
        }
      }
      Spacer()
      if pickingWindow {
        Image(icon: .chevronRight)
      } else if model.focus?.card == card.id {
        Image(systemName: "checkmark").foregroundStyle(UsageStyle.blue)
      }
    }.frame(minHeight: 48).contentShape(Rectangle())
  }
}
