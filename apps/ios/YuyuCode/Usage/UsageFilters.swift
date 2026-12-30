import SwiftUI
import YuyuKit

/// One pinned row. A custom date range replaces the calendar, leaving the filter always reachable.
struct UsageRangeBar: View {
  let model: UsagePageModel
  let dates: () -> Void
  let tools: () -> UsageTools
  @Environment(\.dynamicTypeSize) private var typeSize

  private var custom: String? {
    guard case .custom(let from, let to) = model.range, model.window == nil else { return nil }
    let calendar = UsageCalendar()
    return UsageWords.span(DayRange(from: from, to: calendar.add(days: 1, to: to)), calendar)
  }

  var body: some View {
    let filters = tools()
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 0) {
        if custom != nil || typeSize >= .xLarge {
          ScrollView(.horizontal) {
            controls(scrolls: true)
          }
          .scrollIndicators(.hidden)
          .defaultScrollAnchor(custom == nil ? .leading : .trailing)
          .id(custom)
        } else {
          controls(scrolls: false)
        }
        filters
      }
      filters.chips
    }
    .padding(.vertical, 5)
  }

  private func controls(scrolls: Bool) -> some View {
    HStack(spacing: 0) {
      ForEach(UsageRange.segments, id: \.self) { range in
        let selected = model.window == nil && model.range == range
        Button {
          model.choose(range: range)
        } label: {
          Text(verbatim: UsageWords.segment(range))
            .font(Typography.scaled(14, selected ? .semibold : .medium, relativeTo: .subheadline))
            .foregroundStyle(selected ? Palette.card : Palette.ink3)
            .lineLimit(1).minimumScaleFactor(0.75)
            .padding(.horizontal, scrolls ? 11 : 6)
            .frame(maxWidth: scrolls ? nil : 58, minHeight: 32)
            .background(selected ? Palette.ink : .clear, in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
      if !scrolls { Spacer(minLength: 0) }
      Button(action: dates) {
        if let custom {
          Text(verbatim: custom)
            .font(Typography.scaled(14, .semibold, relativeTo: .subheadline))
            .lineLimit(1).foregroundStyle(Palette.card)
            .padding(.horizontal, 11).frame(minHeight: 32).background(Palette.ink, in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        } else {
          Image(icon: .calendar).font(Typography.icon(19)).foregroundStyle(Palette.ink2)
            .frame(width: 36, height: 44).contentShape(Rectangle())
        }
      }
      .accessibilityLabel(Text("Choose dates"))
      .accessibilityValue(Text(verbatim: custom ?? ""))
      .accessibilityAddTraits(custom == nil ? [] : .isSelected)
      .accessibilityIdentifier("usage-dates")
    }
    .buttonStyle(.plain)
  }
}

/// Agents, accounts, sources, plan windows and export share a menu.
struct UsageTools: View {
  let model: UsagePageModel
  let hosts: [HostModel]
  let names: UsageNames
  let accountName: String?
  let windows: [UsageWindow]
  let accounts: [QuotaCard]
  let export: (UsageExport.Format) -> Void

  private var active: Bool {
    model.focus != nil || model.scope == .kettu || model.window != nil
      || model.modelFilter != nil || model.projectFilter != nil
  }

  var body: some View {
    PopButton {
      items
    } label: {
      Image(icon: .filter).font(Typography.icon(19))
        .foregroundStyle(active ? Palette.primaryInk : Palette.ink2)
        .frame(width: 36, height: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text("Filter"))
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityIdentifier("usage-filter")
  }

  private var items: [PopItem] {
    let focus = model.focus
    let current = focus?.card == nil ? focus.map { names.agentName($0.agentId) } : nil
    var rows: [PopItem] = [.more(String(localized: "Agents"), icon: .bot, value: current, agents)]
    let cards = accounts.filter { !$0.card.provider && !$0.card.places.isEmpty }
    if !cards.isEmpty {
      let options: [PopItem] = cards.map { item in
        .row(item.name, art: AgentMark(item.card.agentId, size: 18), value: item.card.tier, on: focus?.card == item.id)
        {
          model.choose(focus: UsageFocus.account(item.card))
        }
      }
      rows.append(.more(String(localized: "Accounts"), icon: .user, value: accountName, options))
    }
    if model.fromComputer == true || model.scope == .kettu {
      let logs = String(localized: "Logs + Kettu")
      let app = String(localized: "Kettu only")
      rows.append(
        .more(
          String(localized: "Source"), icon: .databaseCylinder, value: model.scope == .kettu ? app : logs,
          [
            .row(logs, icon: .databaseCylinder, on: model.scope == .computer) { model.choose(scope: .computer) },
            .row(app, icon: .bot, on: model.scope == .kettu) { model.choose(scope: .kettu) },
          ]))
    }
    if !windows.isEmpty || model.window != nil {
      var options: [PopItem] = windows.map { window in
        .row(window.name, icon: .timer, on: model.window?.id == window.id) { model.choose(window: window) }
      }
      if model.window != nil {
        options.append(.row(String(localized: "Back to 30 days"), icon: .calendar) { model.choose(window: nil) })
      }
      rows.append(.more(String(localized: "Plan window"), icon: .timer, value: model.window?.name, options))
    }
    let formats: [PopItem] = UsageExport.Format.allCases.map { format in
      .row(format.name, icon: format.icon, value: format.note) { export(format) }
    }
    rows.append(.line)
    rows.append(.more(String(localized: "Export"), icon: .download, disabled: !model.canExport, formats))
    return rows
  }

  private var agents: [PopItem] {
    let used = Set(model.used.values.flatMap(\.self))
    let ids = names.order.filter(used.contains) + used.subtracting(names.order).sorted()
    let reset = PopItem.row(String(localized: "All agents"), icon: .layers, on: model.focus == nil) {
      model.choose(focus: nil)
    }
    return [reset]
      + ids.map { id in
        let focus = UsageFocus.agent(id, hosts: hosts)
        return .row(names.agentName(id), art: AgentMark(id, size: 18), value: focus.tier, on: focus == model.focus) {
          model.choose(focus: focus)
        }
      }
  }

  @ViewBuilder var chips: some View {
    if active {
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          if let focus = model.focus {
            UsageChip {
              model.choose(focus: nil)
            } label: {
              AgentMark(focus.agentId, size: 15)
              Text(verbatim: accountName ?? names.agentName(focus.agentId)).fontWeight(.medium)
              if let tier = focus.tier { Text(verbatim: tier).opacity(0.75) }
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
              Text("Model")
              Text(verbatim: id.isEmpty ? String(localized: "Unknown model") : names.safe(id)).fontWeight(.medium)
            }
          }
          if let path = model.projectFilter {
            UsageChip {
              model.choose(project: path)
            } label: {
              Text("Project")
              Text(verbatim: path.isEmpty ? String(localized: "No project") : names.projectName(path)).fontWeight(
                .medium)
            }
          }
        }
      }
      .scrollIndicators(.hidden)
      if let window = model.window, !model.behind { UsageWindowNote(window: window) }
    }
  }
}
