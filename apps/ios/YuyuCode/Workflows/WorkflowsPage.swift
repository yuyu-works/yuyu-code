import SwiftUI
import YuyuKit

/// The workflows of one computer and how their steps run. With several computers the title says
/// which one is shown and changes it.
struct WorkflowsPage: View {
  let hosts: [HostModel]
  @Environment(AppModel.self) private var app
  @State private var hostId: String?
  @State private var settingsState = WorkflowSettingsState()
  @State private var failure: String?
  @State private var sheet: MarketSheet?
  @State private var importing = false

  private var host: HostModel? { hosts.first { $0.id == hostId } ?? hosts.first }

  var body: some View {
    Group {
      if let host { page(host) } else { Color.clear }
    }
    .navigationTitle(Text("Workflows"))
    .navigationBarTitleDisplayMode(.inline)
  }

  private func page(_ host: HostModel) -> some View {
    let library = WorkflowLibrary.of(host)
    let model = MarketplaceModel.of(host)
    let currentSettings = settingsState.settings(for: host.id)
    return Form {
      if let currentSettings {
        Section {
          Toggle(isOn: Binding(get: { currentSettings.suggest }, set: { on in suggest(on, host) })) {
            Text("Agents can suggest one")
          }
          .toggleStyle(.soft)
          .disabled(!host.state.isConnected)
        }
      }
      list(host, library)
      runs(host, settings: currentSettings)
    }
    .deskForm()
    .toolbar {
      ToolbarItem(placement: .principal) { title(host).modifier(TitleGround(color: Palette.desk)) }
      ToolbarItem(placement: .topBarTrailing) {
        PopButton(items: { adds }) { PlusLabel.toolbar }
          .disabled(!host.state.isConnected)
          .accessibilityLabel("Add a workflow")
      }
    }
    .marketSheets(model, $sheet)
    .marketToasts(quiet: sheet != nil)
    .workflowFileImporter(isPresented: $importing, library: library) { model.toast = $0 }
    .failureAlert($failure)
    .task(id: host.id) { await library.follow() }
    .task(id: "\(host.id)/\(host.state.isConnected)") {
      let targetHostId = host.id
      guard host.state.isConnected else {
        settingsState.selectHost(targetHostId)
        settingsState.clear(for: targetHostId)
        return
      }
      let token = settingsState.beginRequest(for: targetHostId, clearExisting: true)
      host.admin.start()
      do {
        let loaded = try await host.client.workflowSettings()
        settingsState.apply(loaded, for: token, isCancelled: Task.isCancelled)
      } catch is CancellationError {
        // Host switched or task cancelled; keep the newly selected host's state untouched.
      } catch {
        // Leave settings nil for this host until the next connection or reload succeeds.
      }
    }
  }

  private var adds: [PopItem] {
    var items: [PopItem] = [
      .row(String(localized: "From GitHub"), icon: .github) { sheet = .addWorkflow },
      .row(String(localized: "From a file"), icon: .file) { importing = true },
    ]
    if app.instancePolicy.allowsPublicMarketplace {
      items.append(
        .row(String(localized: "From the Marketplace"), icon: .marketplace) {
          app.open(.marketplace(hostId: nil, tab: .workflows))
        })
    }
    return items
  }

  @ViewBuilder private func title(_ host: HostModel) -> some View {
    let label = VStack(spacing: 1) {
      Text("Workflows").font(Typography.navTitle).foregroundStyle(Palette.ink)
      HStack(spacing: 4) {
        HostIcon(host.info, size: 11, relativeTo: .caption)
        Text(verbatim: host.displayName).lineLimit(1)
        if hosts.count > 1 { Image(icon: .chevronDown).font(Typography.icon(11)) }
      }
      .font(Typography.scaled(12.5, relativeTo: .caption))
      .foregroundStyle(Palette.ink3)
    }
    if hosts.count > 1 {
      PopButton(items: {
        hosts.map { other in
          .row(
            other.displayName, art: HostIcon(other.info, size: 18, relativeTo: .body),
            value: other.state.isConnected ? nil : String(localized: "Offline"), on: other.id == host.id
          ) {
            hostId = other.id
            failure = nil
            settingsState.selectHost(other.id)
          }
        }
      }) { label.contentShape(Rectangle()) }
      .buttonStyle(.plain)
      .accessibilityLabel(Text("Workflows on \(host.displayName)"))
      .accessibilityHint(Text("Shows another computer"))
    } else {
      label
    }
  }

  // MARK: The library

  @ViewBuilder private func list(_ host: HostModel, _ library: WorkflowLibrary) -> some View {
    Section {
      if let error = library.error {
        Text(verbatim: error).foregroundStyle(Palette.danger)
      }
      if library.rows.isEmpty && library.error == nil {
        if library.loaded {
          Text("A workflow is a task in steps, each done by the agent you choose. Add one with +.")
            .font(Typography.scaled(14.5, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
        } else if host.isOffline {
          Text("\(host.displayName) is offline.").foregroundStyle(Palette.ink3)
        } else {
          FormLoadingRow()
        }
      }
      let used = host.tasks.values.reduce(into: [String: Int]()) { $0[$1.workflowId, default: 0] += 1 }
      ForEach(library.rows) { row in
        if let entry = row.entry {
          NavigationLink {
            WorkflowPage(host: host, workflowId: entry.id)
          } label: {
            HStack(spacing: 12) {
              Image(icon: .flow).font(Typography.icon(20)).foregroundStyle(Palette.iconInk).frame(width: 22)
              VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: entry.shownName).foregroundStyle(Palette.ink).lineLimit(1)
                note(entry, used: used[entry.id] ?? 0)
                  .font(Typography.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3).lineLimit(1)
              }
            }
            .opacity(entry.isEnabled ? 1 : 0.6)
          }
          .disabled(entry.workflow == nil)
        } else {
          VStack(alignment: .leading, spacing: 1) {
            if let name = row.name, !name.isEmpty {
              Text(verbatim: VisibleText.singleLine(name)).lineLimit(1)
            }
            Text("This workflow couldn’t be read.", tableName: "Yuyu").foregroundStyle(Palette.danger)
          }
        }
      }
    } header: {
      CountedHeader(title: Text("On this computer"), count: library.rows.count)
    }
  }

  /// "6 steps · used 14 times", or what keeps it from being used.
  private func note(_ entry: WorkflowEntry, used: Int) -> Text {
    if let block = entry.block {
      return switch block {
      case .pending: Text("Needs your approval").foregroundStyle(Palette.att)
      case .changed: Text("Changed, needs your approval").foregroundStyle(Palette.att)
      default: Text(block.label).foregroundStyle(Palette.danger)
      }
    }
    let steps = entry.workflow?.steps.count ?? 0
    if !entry.isEnabled { return Text("\(steps) steps · off") }
    switch used {
    case 0: return Text("\(steps) steps")
    case 1: return Text("\(steps) steps · used once")
    default: return Text("\(steps) steps · used \(used) times")
    }
  }

  // MARK: How they run

  @ViewBuilder private func runs(_ host: HostModel, settings currentSettings: WorkflowSettings?) -> some View {
    let atOnce = host.admin.settings?.workflow?.maxWorkingSteps
    if atOnce != nil || currentSettings?.agents.isEmpty == false {
      Section {
        if let atOnce {
          PopButton(items: {
            HostSettings.Workflow.workingStepLimits.map { count in
              .row(count.formatted(), on: count == atOnce) { limit(count, host) }
            }
          }) {
            LabeledContent {
              HStack(spacing: 7) {
                Text(atOnce, format: .number).monospacedDigit()
                Image(icon: .sort).font(Typography.icon(14)).foregroundStyle(Palette.faint)
              }
            } label: {
              Text("Steps working at once").foregroundStyle(Palette.ink)
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!host.state.isConnected)
        }
        if let currentSettings, !currentSettings.agents.isEmpty {
          NavigationLink {
            StepAgentsPage(host: host, initialSettings: currentSettings) { updated in
              settingsState.applyExternalUpdate(updated, forHostId: host.id)
            }
          } label: {
            LabeledContent {
              Text(verbatim: names(currentSettings.agents.filter(\.allowed).map(\.agentId), host)).lineLimit(1)
            } label: {
              Text("Agents Auto can pick")
            }
          }
        }
      } header: {
        Text("How they run")
      }
    }
  }

  private func names(_ ids: [String], _ host: HostModel) -> String {
    if ids.isEmpty { return String(localized: "None") }
    let names = ids.prefix(2).map { host.agentName($0) }.joined(separator: ", ")
    return ids.count > 2 ? "\(names) +\(ids.count - 2)" : names
  }

  private func suggest(_ on: Bool, _ host: HostModel) {
    let token = settingsState.beginRequest(for: host.id, clearExisting: false)
    Task {
      do {
        let updated = try await host.client.setWorkflowSettings(suggest: on)
        settingsState.apply(updated, for: token, isCancelled: Task.isCancelled)
      } catch is CancellationError {
        return
      } catch {
        if settingsState.shouldReportFailure(for: token, isCancelled: Task.isCancelled) {
          failure = error.localizedDescription
        }
      }
    }
  }

  private func limit(_ count: Int, _ host: HostModel) {
    let targetHostId = host.id
    Task {
      do {
        try await host.admin.update(HostSettingsPatch().maxWorkingSteps(count))
      } catch is CancellationError {
        return
      } catch {
        if !Task.isCancelled, self.host?.id == targetHostId {
          failure = error.localizedDescription
        }
      }
    }
  }
}

/// Which agents Auto may give a step to.
private struct StepAgentsPage: View {
  let host: HostModel
  let onUpdate: (WorkflowSettings) -> Void
  @State private var settings: WorkflowSettings
  @State private var failure: String?
  @State private var inFlightCount = 0
  @State private var requestGeneration: UInt64 = 0

  init(host: HostModel, initialSettings: WorkflowSettings, onUpdate: @escaping (WorkflowSettings) -> Void) {
    self.host = host
    self.onUpdate = onUpdate
    _settings = State(initialValue: initialSettings)
  }

  var body: some View {
    let agents = settings.agents
    Form {
      Section {
        ForEach(agents, id: \.agentId) { agent in
          Toggle(isOn: Binding(get: { agent.allowed }, set: { change([agent.agentId: $0]) })) {
            HStack(spacing: 12) {
              AgentMark(agent.agentId, size: 20).frame(width: 22)
              VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: host.agentName(agent.agentId)).lineLimit(1)
                if !agent.byDefault {
                  Text("Off by default: paid by the token")
                    .font(Typography.scaled(13.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3).lineLimit(1)
                }
              }
            }
          }
          .toggleStyle(.soft)
        }
        if agents.contains(where: { $0.allowed != $0.byDefault }) {
          Button("Use the defaults") {
            let changed = agents.filter { $0.allowed != $0.byDefault }.map { ($0.agentId, Bool?.none) }
            change(Dictionary(uniqueKeysWithValues: changed))
          }
          .disabled(inFlightCount > 0)
        }
      } footer: {
        FormFootnoteMark {
          Text("When a step is on Auto, the agent that hands off to it picks one of these.")
        }
      }
    }
    .formPage(Text("Agents Auto can pick"), computer: host)
    .disabled(!host.state.isConnected)
    .failureAlert($failure)
  }

  private func change(_ picks: [String: Bool?]) {
    requestGeneration &+= 1
    let generation = requestGeneration
    inFlightCount += 1
    Task {
      defer { inFlightCount = max(0, inFlightCount - 1) }
      do {
        let updated = try await host.client.setWorkflowSettings(autoPick: picks)
        guard !Task.isCancelled, requestGeneration == generation else { return }
        settings = updated
        onUpdate(updated)
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, requestGeneration == generation else { return }
        failure = error.localizedDescription
      }
    }
  }
}
