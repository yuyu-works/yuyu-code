import SwiftUI
import YuyuKit

// The rows a routine's page and New routine share (`.group` of `.frow`): where it runs, its
// permissions and its time limit, each changed in place from a menu on its value.

/// Where a routine runs, as a section's rows: its computer, fixed once it exists, then the
/// project, the agent and its model.
struct RoutineWhereRows: View {
  let hosts: [HostModel]
  let host: HostModel?
  /// Picks another host; nil once the routine lives on one.
  var pickHost: ((String) -> Void)?
  let projectPath: String?
  let agentId: String
  let options: [RoutineOption]
  let setProject: (String?) -> Void
  let setAgent: (String) -> Void
  let setOptions: ([RoutineOption]) -> Void

  var body: some View {
    hostRow
    LabeledContent {
      PopButton {
        projectItems
      } label: {
        HStack(spacing: 5) {
          if let projectPath, let icon = host?.projectIcon(projectPath) {
            ProjectIconMark(
              icon: icon,
              size: 15,
              fallback: .line(Palette.iconInk),
              defaultIconTint: Palette.iconInk,
              dynamicType: false
            )
          }
          MenuValue(text: projectPath.map { Text(verbatim: host?.projectName($0) ?? $0) } ?? Text("No project"))
        }
      }
    } label: {
      Label("Project", image: .folder)
    }
    LabeledContent {
      PopButton {
        agentItems
      } label: {
        HStack(spacing: 5) {
          AgentMark(agentId, size: 15)
          MenuValue(text: Text(verbatim: host?.agents.first(where: { $0.id == agentId })?.name ?? agentId))
        }
      }
    } label: {
      Label("Agent", image: .bot)
    }
    if let model = option(.model) {
      let effort = effortOption(for: model)
      let effortSummary = effort.flatMap { $0.shownEffortName(for: chosen($0)) }
      LabeledContent {
        PopButton {
          var items = choices(model)
          if let effort {
            items += [.line, .more(effort.name, value: choiceName(effort), choices(effort))]
          }
          return items
        } label: {
          MenuValue(
            text: Text(
              verbatim: [choiceName(model), effortSummary].compactMap(\.self).joined(separator: " · ")))
        }
      } label: {
        Label("Model", image: .cpu)
      }
    }
  }

  @ViewBuilder private var hostRow: some View {
    let name = HStack(spacing: 5) {
      if let host { HostIcon(host.info, size: 14, relativeTo: .subheadline) }
      Text(verbatim: host?.displayName ?? "")
    }
    if let pickHost {
      LabeledContent {
        PopButton {
          hosts.filter { $0.state.isConnected }.map { candidate in
            .row(candidate.displayName, art: HostIcon(candidate.info, size: 19), on: candidate.id == host?.id) {
              pickHost(candidate.id)
            }
          }
        } label: {
          HStack(spacing: 5) {
            name
            Image(icon: .upDown).font(Typography.icon(14))
          }
          .foregroundStyle(Palette.ink2)
        }
      } label: {
        Label("Computer", image: .computer)
      }
    } else {
      LabeledContent {
        name
      } label: {
        Label("Computer", image: .computer)
      }
    }
  }

  /// The harnesses of the selectable agents, in the host's agent order.
  private var harnesses: [String] {
    var seen: Set<String> = []
    return agents.map { AgentMark.harness($0.id) }.filter { seen.insert($0).inserted }
  }

  /// All usable agents offered by the host across harnesses, plus a fallback for the selected agent.
  private var agents: [Routine.AgentChoice] {
    Routine.selectableAgents(from: host?.agents ?? [], selectedAgentId: agentId)
  }

  private func harnessTitle(_ harness: String) -> String {
    if let name = agents.first(where: { AgentMark.harness($0.id) == harness })?.harnessName, !name.isEmpty {
      return name
    }
    if let host, host.agents.contains(where: { $0.id == harness }) {
      return host.harnessName(harness)
    }
    return harness
  }

  /// The agent's model and effort options, as New session offers them.
  private func option(_ category: ConfigOption.Category) -> ConfigOption? {
    host?.agentOptions.first { $0.agentId == agentId }?.config.first {
      $0.category == category && !$0.isBoolean
    }
  }

  /// 按当前选中的模型解析思考等级选项，服务商模型按服务商元数据解析，无思考等级的模型不展示该菜单。
  private func effortOption(for model: ConfigOption) -> ConfigOption? {
    let selected = chosen(model)
    return host?.selectableEffortOption(agentId: agentId, model: selected.isEmpty ? nil : selected)
  }

  private func updatedOptions(setting option: ConfigOption, to value: String) -> [RoutineOption] {
    var thoughtIds = host?.agentOptions.first(where: { $0.agentId == agentId })?.thoughtLevelIds ?? []
    if let providerEffId = AgentProviderRouting.effortOptionId(for: agentId) {
      thoughtIds.insert(providerEffId)
    }
    if option.category == .model && !option.isBoolean {
      let nextEffort = host?.selectableEffortOption(agentId: agentId, model: value.isEmpty ? nil : value)
      if let nextEffort {
        thoughtIds.insert(nextEffort.id)
      }
      var next = options.filter { existing in
        if existing.id == option.id { return false }
        if thoughtIds.contains(existing.id) {
          guard let nextEffort else { return false }
          return existing.id == nextEffort.id && nextEffort.takes(existing.value)
        }
        return true
      }
      next.append(RoutineOption(id: option.id, value: .string(value)))
      return next
    }
    if option.category == .thoughtLevel && !option.isBoolean {
      thoughtIds.insert(option.id)
      var next = options.filter { !thoughtIds.contains($0.id) }
      next.append(RoutineOption(id: option.id, value: .string(value)))
      return next
    }
    var next = options.filter { $0.id != option.id }
    next.append(RoutineOption(id: option.id, value: .string(value)))
    return next
  }

  private func chosen(_ option: ConfigOption) -> String {
    let value = options.first { $0.id == option.id }?.value ?? option.value
    if case .string(let text) = value { return text }
    return ""
  }

  private func choiceName(_ option: ConfigOption) -> String {
    let selected = chosen(option)
    if option.category == .thoughtLevel && !option.isBoolean {
      let selectedModel = self.option(.model).map(chosen)
      return host?.formatEffortChoiceLabel(
        agentId: agentId,
        model: selectedModel,
        effort: selected
      ) ?? option.effortDisplayName(for: selected)
    }
    if option.category == .model && !option.isBoolean {
      return host?.formatModelChoiceLabel(agentId: agentId, model: selected)
        ?? AgentProviderRouting.formatModelChoiceLabel(
          agentId: agentId,
          rawValue: selected,
          agentOptions: [],
          providers: []
        )
        ?? selected
    }
    return option.choices?.first { $0.value == selected }?.name ?? selected
  }

  private func modelPickerChoices(for option: ConfigOption) -> [ConfigOption.Choice] {
    host?.modelPickerChoices(for: agentId, currentModel: chosen(option))
      ?? AgentProviderRouting.modelPickerChoices(
        listed: option.choices ?? [],
        currentValue: chosen(option),
        agentId: agentId,
        agentOptions: [],
        providers: []
      )
  }

  private func choices(_ option: ConfigOption) -> [PopItem] {
    let values: [(name: String, value: String)] =
      if option.category == .thoughtLevel && !option.isBoolean {
        option.effortStops.map { ($0.name, $0.value) }
      } else if option.category == .model && !option.isBoolean {
        modelPickerChoices(for: option).map { ($0.name, $0.value) }
      } else {
        (option.choices ?? []).map { ($0.name, $0.value) }
      }
    let chosen = chosen(option)
    return values.map { choice in
      .row(choice.name, on: choice.value == chosen) {
        guard choice.value != chosen else { return }
        setOptions(updatedOptions(setting: option, to: choice.value))
      }
    }
  }

  private var projectItems: [PopItem] {
    var items = (host?.projects ?? []).map { project in
      PopItem.row(
        project.name,
        art: ProjectIconMark(icon: project.icon, size: 19, fallback: .line(Palette.iconInk), dynamicType: false),
        on: project.path == projectPath
      ) { setProject(project.path) }
    }
    // A project the computer no longer lists stays the routine's until another is chosen.
    if let projectPath, host?.projects.contains(where: { $0.path == projectPath }) != true {
      items.append(.row(host?.projectName(projectPath) ?? projectPath, icon: .folder, on: true) {})
    }
    if !items.isEmpty { items.append(.line) }
    items.append(.row(String(localized: "No project"), icon: .file, on: projectPath == nil) { setProject(nil) })
    return items
  }

  /// A heading per harness once there are several, so its accounts are set apart from the others'.
  private var agentItems: [PopItem] {
    let harnesses = harnesses
    return harnesses.flatMap { harness in
      let rows = agents.filter { AgentMark.harness($0.id) == harness }.map { agent in
        PopItem.row(agent.name, art: AgentMark(agent.id, size: 19), on: agent.id == agentId) { setAgent(agent.id) }
      }
      return harnesses.count > 1 && rows.count > 1 ? [.head(harnessTitle(harness))] + rows : rows
    }
  }
}

/// What a run may do without asking, and for how long, as a section's rows: the level with what it
/// allows, from a menu; the web's switch; and the time limit.
struct RoutineScopeRows: View {
  let scope: PermissionScope
  let projectName: String?
  let timeLimitMinutes: Int
  var botFullAccess: Bool?
  var permissionMode: String? = nil
  let set: (PermissionScope, Bool?) -> Void
  var clearPermissionMode: ((PermissionScope) -> Void)? = nil
  let setTimeLimit: (Int) -> Void

  private enum Choice: Hashable {
    case level(PermissionScope.Level)
    case full
    case preset(String)
  }

  private var selected: Choice {
    if let permissionMode { return .preset(permissionMode) }
    return botFullAccess == true ? .full : .level(scope.level)
  }
  private var title: String {
    switch selected {
    case .preset(let mode): RoutineFormat.permissionModeName(mode)
    case .full: String(localized: "Full access")
    case .level(let level): RoutineFormat.levelName(level)
    }
  }
  private var fullDetail: String {
    String(
      localized: "Allow edits, commands and reads outside the project without asking where the Bot has Full access.")
  }

  static var fullWarning: String {
    String(
      localized:
        "Scheduled runs and Run now can use Full access. Requests that require your approval still wait for you.")
  }

  static var fullConfirmWarning: String {
    String(
      localized:
        "Once turned on, this Bot’s scheduled runs and Run now can edit files, run commands, and read outside the project without asking where the Bot has Full access. Requests that require your approval still wait for you.",
      table: "Yuyu")
  }

  private func choose(_ choice: Choice) {
    guard choice != selected else { return }
    switch choice {
    case .preset: break
    case .full: set(PermissionScope(level: .commands, web: scope.web), true)
    case .level(let level):
      let next = PermissionScope(level: level, web: scope.web)
      if permissionMode != nil, let clearPermissionMode {
        clearPermissionMode(next)
      } else {
        set(next, botFullAccess == nil ? nil : false)
      }
    }
  }

  private var noteText: Text? {
    switch selected {
    case .preset: nil
    case .full: Text(fullDetail)
    case .level: Text(Self.detail(scope.level, projectName: projectName))
    }
  }

  var body: some View {
    PopButton {
      var items: [PopItem] = PermissionScope.Level.allCases.map { level in
        .row(RoutineFormat.levelName(level), icon: Self.icon(level), on: selected == .level(level)) {
          choose(.level(level))
        }
      }
      if botFullAccess != nil {
        items.append(
          .row(String(localized: "Full access"), icon: .shield, on: selected == .full) {
            choose(.full)
          }
        )
      }
      if let mode = permissionMode {
        items.append(
          .row(RoutineFormat.permissionModeName(mode), icon: .shield, on: selected == .preset(mode)) {
            choose(.preset(mode))
          }
        )
      }
      return items
    } label: {
      HStack(spacing: 12) {
        TwoLineLabel(title: Text(title), note: noteText, icon: .shield)
        Spacer(minLength: 0)
        Image(icon: .upDown).font(Typography.icon(14)).foregroundStyle(Palette.faint)
      }
      .foregroundStyle(Palette.ink)
      .contentShape(Rectangle())
    }
    .accessibilityLabel(Text("Permissions"))
    .accessibilityValue(Text(title))
    if selected == .full || selected == .preset("full-access") {
      Label {
        Text(Self.fullWarning).font(Typography.facts)
      } icon: {
        Image(icon: .alertCircle)
      }
      .foregroundStyle(Palette.dangerStrong)
    }
    Toggle(isOn: Binding(get: { scope.web }, set: { set(PermissionScope(level: scope.level, web: $0), nil) })) {
      TwoLineLabel(title: Text("Use the web"), note: Text("Fetch pages and search the web."), icon: .web)
    }
    LabeledContent {
      PopButton {
        Self.limits(timeLimitMinutes).map { limit in
          .row(RoutineFormat.minutes(limit), on: limit == timeLimitMinutes) { setTimeLimit(limit) }
        }
      } label: {
        MenuValue(text: Text(RoutineFormat.minutes(timeLimitMinutes)))
      }
    } label: {
      Label("Time limit", image: .timer)
    }
  }

  /// What a level lets a run do, naming the project it may edit.
  static func detail(_ level: PermissionScope.Level, projectName: String?) -> String {
    if level == .edit, let projectName {
      return String(localized: "Also create, change, move and delete files in \(projectName).")
    }
    return RoutineFormat.levelDetail(level)
  }

  static func icon(_ level: PermissionScope.Level) -> ImageResource {
    switch level {
    case .read: .eye
    case .edit: .edit
    case .commands: .terminal
    }
  }

  /// The routine's own limit too, when it is not one of the usual ones.
  private static func limits(_ current: Int) -> [Int] {
    Routine.timeLimits.contains(current) ? Routine.timeLimits : (Routine.timeLimits + [current]).sorted()
  }
}

/// Changing the agent starts it from its own model and effort.
enum RoutineDefaults {
  static func options(_ host: HostModel?, agentId: String) -> [RoutineOption] {
    let config = host?.agentOptions.first { $0.agentId == agentId }?.config ?? []
    return config.filter { [.model, .modelConfig, .thoughtLevel].contains($0.category) }.map {
      RoutineOption(id: $0.id, value: $0.value)
    }
  }

  /// The first agent a routine can use on the host.
  static func agent(_ host: HostModel?) -> String {
    Routine.defaultAgent(in: host?.agents ?? [])
  }
}
