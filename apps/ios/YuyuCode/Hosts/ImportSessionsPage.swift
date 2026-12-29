import SwiftUI
import YuyuKit

/// Sessions the agents kept outside Kettu on a computer, by project, to bring in several at once.
struct ImportSessionsPage: View {
  let host: HostModel
  private var state: SessionImportState { host.sessionImports }
  private var connection: Int? { host.state.isConnected ? host.welcomeGeneration : nil }
  @State private var filter = Filter.all

  private enum Filter: Hashable {
    case all, week
    case harness(String)
  }

  private struct Group: Identifiable {
    let path: String
    var sessions: [FoundSession]
    var id: String { path }
  }

  var body: some View {
    Form {
      Section {
        Text("Sessions you started in a terminal. They go on here; the originals stay.")
          .font(Typography.scaled(16, relativeTo: .callout))
          .lineSpacing(3)
          .foregroundStyle(Palette.ink2)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
          .padding(.bottom, 12)
          .formBareRow()
        if !state.rows.isEmpty { chips(state.rows).padding(.horizontal, -16).formBareRow() }
      }
      status
      if !host.state.isConnected {
        Section { LoadingRow(host: host) }
      } else if state.loading || (!state.ready && !state.sending && !state.loadFailed && !state.copyStorageFailed) {
        Section { FormLoadingRow() }
      } else if state.rows.isEmpty && !state.incomplete && state.ready && !state.interrupted {
        Section {
          Text("Nothing left to import from this computer.").foregroundStyle(Palette.ink3)
        }
      }
      ForEach(groups(state.rows)) { group in
        section(group)
      }
    }
    .formPage(Text("Import sessions"), computer: host)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if state.sending || !state.selected.isEmpty {
        bar.transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .animation(.snappy, value: state.sending || !state.selected.isEmpty)
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .refreshable { await state.refresh() }
    .task(id: connection) {
      guard !Task.isCancelled else { return }
      await state.sync()
    }
    .onDisappear { state.leave() }
    .onChange(of: state.rows) {
      if case .harness(let id) = filter, !state.rows.contains(where: { $0.harnessId == id }) { filter = .all }
    }
  }

  @ViewBuilder private var status: some View {
    if state.interrupted || state.incomplete || state.loadFailed || state.copyStorageFailed
      || (!state.sending && state.total > 0)
    {
      Section {
        if state.interrupted {
          Text("It’s unclear which sessions were imported. Check before continuing.", tableName: "Yuyu")
            .foregroundStyle(Palette.warning)
        } else if !state.sending && state.total > 0 && !state.incomplete {
          progress
        }
        if state.incomplete {
          Text("Some sessions couldn’t be read. The list may be incomplete.", tableName: "Yuyu")
            .foregroundStyle(Palette.warning)
        }
        if state.loadFailed {
          Text("Couldn’t read the session list.", tableName: "Yuyu").foregroundStyle(Palette.warning)
        }
        if state.copyStorageFailed {
          Text("Copy history is unavailable on this device. Refresh before importing.", tableName: "Yuyu")
            .foregroundStyle(Palette.warning)
        }
        if state.loadFailed || state.incomplete || state.copyStorageFailed {
          Button("Refresh") { Task { await state.refresh() } }
            .disabled(!host.state.isConnected || state.loading || state.sending)
        }
        if state.canRetry && !state.sending && !state.loadFailed {
          Button {
            Task { await state.run(onlyFailures: true) }
          } label: {
            Text("Retry failed imports", tableName: "Yuyu")
          }
          .disabled(!state.ready)
        }
      }
    }
  }

  // MARK: The list

  private func chips(_ found: [FoundSession]) -> some View {
    let harnesses = Dictionary(grouping: found, by: \.harnessId).mapValues(\.count).sorted { $0.value > $1.value }
    return ScrollView(.horizontal) {
      HStack(spacing: 8) {
        FilterChip(title: Text("All \(found.count)"), on: filter == .all, large: true) {
          filter = .all
        }
        ForEach(harnesses, id: \.key) { harness, count in
          let on = filter == .harness(harness)
          Button {
            filter = .harness(harness)
          } label: {
            HStack(spacing: 6) {
              AgentMark(harness, size: 15)
              Text(count, format: .number).monospacedDigit()
            }
            .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
            .foregroundStyle(on ? Palette.onFill : Palette.ink2)
            .padding(.horizontal, 14)
            .frame(minHeight: 36)
            .background(on ? Palette.inkFill : Palette.selected, in: Capsule())
            .contentShape(Capsule())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(Text(verbatim: "\(host.agentName(harness)) \(count)"))
          .accessibilityAddTraits(on ? .isSelected : [])
        }
        FilterChip(title: Text("This week"), on: filter == .week, large: true) { filter = .week }
      }
      .padding(.vertical, 2)
    }
    .scrollIndicators(.hidden)
    .contentMargins(.horizontal, 16, for: .scrollContent)
  }

  private func groups(_ found: [FoundSession]) -> [Group] {
    let week = Calendar.current.dateInterval(of: .weekOfYear, for: .now)?.start ?? .distantPast
    var groups: [Group] = []
    for session in found {
      switch filter {
      case .all: break
      case .week: guard let date = session.updated, date >= week else { continue }
      case .harness(let id): guard session.harnessId == id else { continue }
      }
      let path = session.attributedProjectPath ?? session.cwd ?? ""
      if let index = groups.firstIndex(where: { $0.path == path }) {
        groups[index].sessions.append(session)
      } else {
        groups.append(Group(path: path, sessions: [session]))
      }
    }
    return groups
  }

  private func section(_ group: Group) -> some View {
    let ids = state.selectableKeys(in: group.sessions)
    let all = !ids.isEmpty && ids.isSubset(of: state.selected)
    return Section {
      ForEach(group.sessions) { row($0) }
    } header: {
      HStack(spacing: 6) {
        ProjectIconMark(
          icon: host.projects.first { $0.path == group.path }?.icon, size: 15, fallback: .line(Palette.ink3),
          defaultIconTint: Palette.ink3)
        Text(verbatim: group.path.isEmpty ? String(localized: "No project") : host.projectName(group.path)).lineLimit(1)
        Spacer(minLength: 8)
        Button(all ? "Select none" : "Select all") {
          state.toggleAll(in: group.sessions)
        }
        .disabled(!state.ready || ids.isEmpty)
        .layoutPriority(1)
        .fixedSize(horizontal: false, vertical: true)
        .font(Typography.scaled(14, .medium, relativeTo: .footnote))
        .foregroundStyle(Palette.primaryInk)
        .buttonStyle(.plain)
      }
    }
  }

  private func row(_ session: FoundSession) -> some View {
    let on = state.selected.contains(session.id)
    return Button {
      state.toggle(session.id)
    } label: {
      HStack(spacing: 12) {
        Label {
          VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: title(session)).foregroundStyle(Palette.ink).lineLimit(2)
            if let note = note(session) {
              Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
            }
            reasons(session)
              .font(.footnote)
              .foregroundStyle(Palette.warning)
              .multilineTextAlignment(.leading)
              .fixedSize(horizontal: false, vertical: true)
          }
        } icon: {
          AgentMark(session.agentId ?? session.harnessId, size: 21)
        }
        Spacer(minLength: 0)
        ZStack {
          if on {
            Circle().fill(Palette.control)
            Image(icon: .check).font(Typography.icon(14, .bold)).foregroundStyle(Palette.onFill)
          } else {
            Circle().strokeBorder(Palette.lineStrong, lineWidth: 1.5)
          }
        }
        .frame(width: 24, height: 24)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!state.ready || session.tooLarge == true || state.unavailable.contains(session.id))
    .accessibilityAddTraits(on ? .isSelected : [])
    .sensoryFeedback(.selection, trigger: on)
  }

  private func title(_ session: FoundSession) -> String {
    let words = [session.title, session.firstPrompt].compactMap(\.self).first { !$0.isEmpty }
    return words ?? String(localized: "Untitled session")
  }

  /// "38 messages · 2 min ago".
  private func note(_ session: FoundSession) -> String? {
    var parts: [String] = []
    if let count = session.messageCount { parts.append(Inflected.text("^[\(count) message](inflect: true)")) }
    if let date = session.updated {
      let local = date.addingTimeInterval(host.clock.offset / 1000)
      parts.append(local.formatted(.relative(presentation: .named, unitsStyle: .abbreviated)))
    }
    if session.held == true { parts.append(String(localized: "Open in a terminal")) }
    if session.earlierVersion == true { parts.append(String(localized: "Earlier version")) }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  @ViewBuilder private func reasons(_ session: FoundSession) -> some View {
    if state.unavailable.contains(session.id) {
      Text("This session wasn’t found. Refresh before importing it.", tableName: "Yuyu")
    }
    if session.tooLarge == true {
      Text("This session’s history is too large to import.", tableName: "Yuyu")
    }
    if state.possibleCopy(session.id) {
      Text("A copy may already exist. Check your session list first.", tableName: "Yuyu")
    } else if state.confirmedCopy(session.id) {
      Text("A copy was imported. Select this session individually to import it again.", tableName: "Yuyu")
    }
    if let code = state.errors[session.id] {
      switch code {
      case "cwd_missing": Text("Restore the missing working folder first.", tableName: "Yuyu")
      case "held_outside": Text("Close the session in the other tool and try again.", tableName: "Yuyu")
      case "unregistered_config_dir":
        Text("Add an agent for this configuration folder on the computer first.", tableName: "Yuyu")
      case "not_found": Text("The original session couldn’t be found. Refresh the list.", tableName: "Yuyu")
      case "busy": Text("This session is busy. Try again later.", tableName: "Yuyu")
      case "agent_unavailable": Text("The agent is unavailable. Check its setup on the computer.", tableName: "Yuyu")
      case "invalid_params": Text("The session details are invalid. Refresh and try again.", tableName: "Yuyu")
      default: Text("The computer couldn’t import this session. Try again later.", tableName: "Yuyu")
      }
    }
  }

  private var progress: some View {
    Text("\(state.imported) of \(state.total) imported", tableName: "Yuyu").monospacedDigit()
  }

  @ViewBuilder private var barCount: some View {
    if state.sending {
      progress
    } else {
      Text("\(state.selected.count) selected").foregroundStyle(Palette.ink3).monospacedDigit()
    }
  }

  @ViewBuilder private var barAction: some View {
    if state.sending {
      Button {
        state.stop()
      } label: {
        SwiftUI.Group {
          if state.stopping {
            Text("Stopping after this batch…", tableName: "Yuyu")
          } else {
            Text("Stop after this batch", tableName: "Yuyu")
          }
        }
        .lineLimit(nil)
      }
      .disabled(state.stopping)
    } else {
      Button {
        Task { await state.run() }
      } label: {
        Text("Import \(state.sendableCount)")
      }
      .disabled(!state.ready || state.sendableCount == 0)
    }
  }

  private var bar: some View {
    GlassBar {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) {
          barCount.padding(.leading, 14)
          Spacer(minLength: 0)
          barAction
        }
        VStack(spacing: 8) {
          barCount.padding(.top, 6)
          barAction
        }
        .frame(maxWidth: .infinity)
        .fixedSize(horizontal: false, vertical: true)
      }
      .buttonStyle(.primary(.large, pill: true))
    }
  }
}
