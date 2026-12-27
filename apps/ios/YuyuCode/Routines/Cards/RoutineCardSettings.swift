import SwiftUI
import YuyuKit

struct RoutineCardSettings: View {
  let host: HostModel
  let routine: Routine
  let store: RoutinesStore
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var type
  @State private var time: Routine?
  @State private var level: Routine?
  @State private var editingPrompt = false

  private var live: Bool { host.state.isConnected }
  private var bot: BotView? { routine.botId.flatMap(host.bot) }
  private var full: Bool? { routine.displayedBotFullAccess(connected: live, features: host.features) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !live {
        note(Text("Offline settings (routine) \(host.displayName)", tableName: "Yuyu")).padding(.bottom, 12)
      }
      Button {
        time = routine
      } label: {
        row(Text("Time"), value: RoutineCardSchedule.words(routine.schedule), icon: .clock)
      }
      .modifier(RoutineCardSurface(radius: 22))
      heading(Text("Runs as"))
      runner
      note(Text("A routine lives on its computer, so the computer can’t be changed."))
      heading(Text("May do"))
      permissions
      if full == true {
        note(Text(verbatim: RoutineScopeRows.fullWarning).foregroundColor(Palette.dangerStrong))
      }
      note(RoutineScopeNote(bot: full != nil))
      heading(Text("Prompt"))
      Button {
        editingPrompt = true
      } label: {
        HStack(spacing: 12) {
          Text(verbatim: routine.prompt)
            .lineSpacing(4)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
          chevron
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
      }
      .modifier(RoutineCardSurface(radius: 22))
      note(Text("Sent as written each time the routine runs."))
    }
    .font(Typography.scaled(16, relativeTo: .callout))
    .foregroundStyle(Palette.ink)
    .buttonStyle(.plain)
    .padding(.top, 14)
    .disabled(!live)
    .sheet(item: $time) { RoutineTimeSheet(store: store, host: host, routine: $0) }
    .sheet(item: $level) { RoutineLevelSheet(store: store, host: host, routine: $0) }
    .navigationDestination(isPresented: $editingPrompt) {
      RoutineCardPromptPage(store: store, host: host, routine: routine)
    }
  }

  private var runner: some View {
    VStack(spacing: 0) {
      if let botId = routine.botId {
        Button {
          openBot(botId)
        } label: {
          row(Text("Bot"), value: bot?.name ?? botId, icon: .bot, avatar: true)
        }
        Button {
          openBot(botId)
        } label: {
          let name = bot.map { BotDisplay.modelDisplayName(for: $0, on: host) }
          let effort = bot.flatMap { BotDisplay.effortDisplayName(for: $0, on: host) }
          row(
            Text("Model"), value: [name ?? modelTitle, effort].compactMap(\.self).joined(separator: " · "), icon: .cpu)
        }
      } else {
        PopButton(items: { agentItems }) {
          row(Text("Agent"), value: host.agentName(routine.agentId), icon: .bot, agent: true)
        }
        if let model {
          PopButton(items: { modelItems(model) }) {
            row(Text("Model"), value: modelTitle, icon: .cpu)
          }
        } else {
          row(Text("Model"), value: modelTitle, icon: .cpu, fixed: true)
        }
      }
      if routine.botId == nil || routine.projectPath != nil {
        let project = routine.projectPath.map(host.projectName) ?? String(localized: "No project")
        if routine.botId == nil {
          PopButton(items: { projectItems }) { row(Text("Project"), value: project, icon: .folder) }
        } else {
          row(Text("Project"), value: project, icon: .folder, fixed: true)
        }
      }
      row(Text("Computer"), value: host.displayName, icon: .computer, fixed: true)
    }
    .modifier(RoutineCardSurface(radius: 22))
  }

  private var permissions: some View {
    VStack(spacing: 0) {
      if let botId = routine.botId, full == nil {
        Button {
          openBot(botId)
        } label: {
          row(Text("Permissions"), value: String(localized: "What \(bot?.name ?? botId) may do"), icon: .shield)
        }
      } else {
        Button {
          level = routine
        } label: {
          let name = full == true ? String(localized: "Full access") : RoutineFormat.levelName(routine.scope.level)
          row(Text("Permissions"), value: name, icon: .shield)
        }
      }
      Toggle(
        isOn: Binding(
          get: { routine.scope.web },
          set: { enabled in
            guard let current = store.routine(host.id, routine.id) else { return }
            save(.scope(PermissionScope(level: current.scope.level, web: enabled)))
          })
      ) {
        HStack(spacing: 12) {
          Image(icon: .web).font(Typography.icon(20)).foregroundStyle(Palette.iconInk)
          Text("Use the web")
        }
      }
      .accessibilityHint(Text("Fetch pages and search the web."))
      .toggleStyle(.soft)
      .padding(.horizontal, 16)
      .frame(minHeight: 52)
      PopButton {
        Set(Routine.timeLimits + [routine.timeLimitMinutes]).sorted().map { limit in
          .row(RoutineFormat.minutes(limit), on: routine.timeLimitMinutes == limit) {
            save(.timeLimitMinutes(limit))
          }
        }
      } label: {
        row(Text("Time limit"), value: RoutineFormat.minutes(routine.timeLimitMinutes), icon: .timer)
      }
    }
    .modifier(RoutineCardSurface(radius: 22))
  }

  private func heading(_ title: Text) -> some View {
    title.font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
      .foregroundStyle(Palette.ink2)
      .accessibilityAddTraits(.isHeader)
      .padding(.horizontal, 8)
      .padding(.top, 20)
      .padding(.bottom, 8)
  }

  private func note(_ content: some View) -> some View {
    content.font(Typography.scaled(13, relativeTo: .footnote))
      .foregroundStyle(Palette.ink3)
      .lineSpacing(2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 16)
      .padding(.top, 8)
  }

  private var chevron: some View {
    Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint).accessibilityHidden(true)
  }

  private func row(
    _ title: Text, value: String, icon: ImageResource, fixed: Bool = false, agent: Bool = false, avatar: Bool = false
  ) -> some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 12))
    return HStack(spacing: 12) {
      Group {
        if agent {
          AgentMark(routine.agentId, size: 20)
        } else {
          Image(icon: icon).font(Typography.icon(20)).foregroundStyle(Palette.iconInk)
        }
      }
      .frame(width: 20)
      .accessibilityHidden(true)
      layout {
        title.layoutPriority(1)
        if !type.isAccessibilitySize { Spacer(minLength: 0) }
        HStack(spacing: 6) {
          if avatar { RoutineCardAvatar(host: host, routine: routine, size: 22) }
          Text(verbatim: value)
            .foregroundStyle(Palette.ink3)
            .multilineTextAlignment(type.isAccessibilitySize ? .leading : .trailing)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if !fixed { chevron }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .frame(minHeight: 52)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  private func openBot(_ id: String) {
    app.open(.bot(BotRef(hostId: host.id, botId: id)))
  }

  private func save(_ change: RoutineChange) {
    if live { store.update(host, routine.id, [change]) }
  }

  // The original form keeps its PopButton menus private. Use the same host choices and
  // provider routing here, including unlisted selections and model-dependent effort.
  private var agentItems: [PopItem] {
    let all = Routine.selectableAgents(from: host.agents, selectedAgentId: routine.agentId)
    var seen = Set<String>()
    var items: [PopItem] = []
    let groups = Dictionary(grouping: all) { AgentMark.harness($0.id) }
    for agent in all {
      let key = AgentMark.harness(agent.id)
      guard seen.insert(key).inserted, let group = groups[key] else { continue }
      if groups.count > 1, group.count > 1 {
        items.append(.head(agent.harnessName ?? host.harnessName(key)))
      }
      for item in group {
        items.append(
          .row(item.name, art: AgentMark(item.id, size: 19), on: item.id == routine.agentId) {
            guard item.id != routine.agentId else { return }
            save(.agent(item.id, options: RoutineDefaults.options(host, agentId: item.id)))
          })
      }
    }
    return items
  }

  private var projectItems: [PopItem] {
    var items = host.projects.map { project in
      PopItem.row(
        project.name,
        art: ProjectIconMark(icon: project.icon, size: 19, fallback: .line(Palette.iconInk), dynamicType: false),
        on: project.path == routine.projectPath
      ) { save(.projectPath(project.path)) }
    }
    if let path = routine.projectPath, !host.projects.contains(where: { $0.path == path }) {
      items.append(.row(host.projectName(path), icon: .folder, on: true) {})
    }
    if !items.isEmpty { items.append(.line) }
    items.append(
      .row(String(localized: "No project"), icon: .file, on: routine.projectPath == nil) {
        save(.projectPath(nil))
      })
    return items
  }

  private var model: ConfigOption? {
    host.agentOptions.first { $0.agentId == routine.agentId }?.config.first { $0.category == .model && !$0.isBoolean }
  }

  private func chosen(_ option: ConfigOption) -> String {
    let value = routine.options.first { $0.id == option.id }?.value ?? option.value
    return value.json.stringValue ?? ""
  }

  private var modelTitle: String {
    let raw = model.map(chosen) ?? routine.options.first { $0.id == "model" }?.value.json.stringValue
    let name = host.formatModelChoiceLabel(agentId: routine.agentId, model: raw) ?? raw
    let effort = host.selectableEffortOption(agentId: routine.agentId, model: raw)
    let label = effort.flatMap { $0.shownEffortName(for: chosen($0)) }
    let parts = [name, label].compactMap(\.self).filter { !$0.isEmpty }
    return parts.isEmpty ? String(localized: "Default") : parts.joined(separator: " · ")
  }

  private func modelItems(_ model: ConfigOption) -> [PopItem] {
    let id = routine.agentId
    let current = chosen(model)
    let effort = host.selectableEffortOption(agentId: id, model: current.isEmpty ? nil : current)
    var items = host.modelPickerChoices(for: id, currentModel: current).map { choice in
      PopItem.row(choice.name, on: choice.value == current) {
        if choice.value != current { select(model, value: choice.value) }
      }
    }
    if let effort {
      let selected = chosen(effort)
      let label =
        host.formatEffortChoiceLabel(agentId: id, model: current, effort: selected)
        ?? effort.effortDisplayName(for: selected)
      let choices = effort.effortStops.map { stop in
        PopItem.row(stop.name, on: stop.value == selected) {
          if stop.value != selected { select(effort, value: stop.value) }
        }
      }
      items += [.line, .more(effort.name, value: label, choices)]
    }
    return items
  }

  private func select(_ option: ConfigOption, value: String) {
    let id = routine.agentId
    var thoughtIds = host.agentOptions.first { $0.agentId == id }?.thoughtLevelIds ?? []
    if let key = AgentProviderRouting.effortOptionId(for: id) { thoughtIds.insert(key) }
    let nextEffort =
      option.category == .model
      ? host.selectableEffortOption(agentId: id, model: value.isEmpty ? nil : value) : nil
    if let nextEffort { thoughtIds.insert(nextEffort.id) }
    var next = routine.options.filter { existing in
      if existing.id == option.id { return false }
      guard thoughtIds.contains(existing.id) else { return true }
      guard let nextEffort else { return false }
      return existing.id == nextEffort.id && nextEffort.takes(existing.value)
    }
    next.append(RoutineOption(id: option.id, value: .string(value)))
    save(.options(next))
  }
}
/// What a routine's agent is told, saved as the page is left.
private struct RoutineCardPromptPage: View {
  let store: RoutinesStore
  let host: HostModel
  let routine: Routine
  @State private var text: String
  @FocusState private var focused: Bool

  init(store: RoutinesStore, host: HostModel, routine: Routine) {
    self.store = store
    self.host = host
    self.routine = routine
    _text = State(initialValue: routine.prompt)
  }

  var body: some View {
    Form {
      Section {
        TextField("What should the agent do each time?", text: $text, axis: .vertical)
          .font(Typography.scaled(16, relativeTo: .callout))
          .lineSpacing(4)
          .lineLimit(6...)
          .focused($focused)
          .disabled(!host.state.isConnected)
          .formRowInsets(EdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14))
      } footer: {
        FormFootnoteMark { Text("Sent as written each time the routine runs.") }
      }
    }
    .scrollDismissesKeyboard(.interactively)
    .formPage(Text("What it is told"))
    .toolbar {
      if focused {
        ToolbarItem(placement: .topBarTrailing) { Button("Done") { focused = false }.fontWeight(.medium) }
      }
    }
    .onChange(of: focused) { if !focused { save() } }
    .onDisappear(perform: save)
  }

  private func save() {
    let saved = store.routine(host.id, routine.id)?.prompt ?? routine.prompt
    guard host.state.isConnected, text != saved else { return }
    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      text = saved
    } else {
      store.update(host, routine.id, [.prompt(text)])
    }
  }
}
