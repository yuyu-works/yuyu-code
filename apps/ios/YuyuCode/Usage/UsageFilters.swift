import SwiftUI
import YuyuKit

struct UsageTools: View {
  let model: UsagePageModel
  let hosts: [HostModel]
  let names: UsageNames
  let cards: [QuotaCard]
  let windows: [UsageWindow]
  @Binding var hidden: Bool
  let accounts: () -> Void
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
          value: account?.name ?? String(localized: "All accounts", table: "Yuyu"), action: accounts))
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
  @State private var query = ""
  @Environment(\.putAway) private var dismiss

  var body: some View {
    VStack(spacing: 8) {
      UsageDrawerHead(title: Text("Account")) { EmptyView() }
      TextField(String(localized: "Search accounts", table: "Yuyu"), text: $query)
        .textInputAutocapitalization(.never).autocorrectionDisabled().padding(12).background(
          Palette.subtle, in: Capsule())
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          Button(String(localized: "All accounts", table: "Yuyu")) {
            model.choose(focus: nil)
            dismiss()
          }.frame(minHeight: 44)
          ForEach(cards.filter { query.isEmpty || $0.heading.localizedCaseInsensitiveContains(query) }) { card in
            Button {
              model.choose(focus: .account(card.card))
              dismiss()
            } label: {
              HStack {
                AgentMark(card.card.agentId, size: 20)
                Text(verbatim: card.heading).lineLimit(1).truncationMode(.middle)
                Spacer()
                if model.focus?.card == card.id { Image(systemName: "checkmark") }
              }.frame(minHeight: 44).contentShape(Rectangle())
            }
          }
        }.buttonStyle(.plain)
      }.frame(height: 330)
    }.padding(.horizontal, 16)
  }
}
