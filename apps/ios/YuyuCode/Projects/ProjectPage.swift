import SwiftUI
import UIKit
import YuyuKit

/// A project's page, or the page of the sessions without one: its files, changes, terminal and
/// routines a tap away, then its sessions with what waits for the user first, what runs next and the
/// rest as the desktop's sidebar orders them. The title switches to the computer's other projects.
struct ProjectPage: View {
  let host: HostModel
  /// 初始路由传入的项目路径；无项目页为 nil。
  let path: String?
  @Environment(AppModel.self) private var app
  @Environment(\.isSplitRoot) private var isSplitRoot
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  // yuyu: A route can switch computers in place, even when the project path stays the same.
  @State private var activeHostId: String
  /// 当前展示的项目路径，支持通过顶栏菜单原地切换同电脑的其他项目而不堆叠导航栈。
  @State private var activePath: String?
  @State private var runs = RunLines()
  @State private var asks = PendingAsks()
  @State private var query = ""
  @State private var collapsedMatches: Set<String> = []
  /// The reads stop while another page covers this one, so they do not hold up the session
  /// opened from it.
  @State private var onScreen = false
  /// What showed when another page covered it, drawn until it is back, so a session streaming in
  /// front does not draw this page again behind it.
  @State private var covered: HomeProject?
  @State private var status: GitStatus?
  @State private var importing = false
  @State private var editingProject = false
  @State private var archiveTarget: Project?
  @State private var askingRemove = false
  @State private var removing = false
  @State private var failure: String?
  @State private var pushed: Pushed?
  @State private var expansion = SessionListExpansionState<ExpansionScope, SectionSlot>()
  @State private var record = false

  init(host: HostModel, path: String?) {
    self.host = host
    self.path = path
    _activeHostId = State(initialValue: host.id)
    _activePath = State(initialValue: path)
  }

  private enum Pushed: Hashable { case terminal, worktreeSettings, worktrees, archived, work(String) }

  private nonisolated struct ExpansionScope: Hashable, Sendable {
    let hostId: String
    let path: String?
  }

  private nonisolated enum SectionSlot: Hashable, Sendable {
    case waiting, running, group(ProjectSessionGroup.Kind)
  }

  private struct ExpansionSync: Equatable {
    let scope: ExpansionScope
    let slots: [SessionListGroupSlot<SectionSlot>]
    let searching: Bool
  }

  /// This page on the stack. The project it shows can change in place.
  private var route: AppRoute { path.map { AppRoute.project(hostId: host.id, path: $0) } ?? .noProject(hostId: host.id) }
  private var project: Project? { activePath.flatMap { path in host.projects.first { $0.path == path } } }
  private var online: Bool { host.state.isConnected }
  private var repo: Bool { status?.repo != nil || project?.isRepository == true }
  private var name: Text { project.map { Text(verbatim: $0.name) } ?? Text("No project") }

  /// 当前项目之外（含其他项目与其余电脑）仍在等待审批的会话数。
  private var waitingElsewhere: Int {
    let total = app.hosts.reduce(0) { $0 + $1.cachedPermissionCount }
    let local = host.cachedPermissionCount(inProject: activePath)
    return ExternalNavigationPlanner.waitingPermissionCountElsewhere(totalCount: total, excludedCount: local)
  }

  /// 外部仍有其他会话等待审批时，用带狐狸橙角标的液态玻璃返回按钮透传全局提醒；
  /// 侧边栏常驻展示时已自带全局总览角标与请求条，保持原生返回按钮避免重复提醒。
  private var showsBadgedBackButton: Bool { !isSplitRoot && waitingElsewhere > 0 }

  /// Current project aggregate row matching Home and Sidebar.
  private var item: HomeProject {
    HomeProject.rows([host], shownBotIds: app.shownProjectBotIds).first { $0.project?.path == activePath }
      ?? HomeProject(host: host, project: project, nodes: [])
  }

  /// Same-host project switcher choices matching Home and Sidebar ordering.
  private var switcherChoices: [HomeProject] {
    var rows = HomeProject.rows([host], shownBotIds: app.shownProjectBotIds)
    if !rows.contains(where: { $0.project?.path == activePath }) {
      rows.insert(item, at: 0)
    }
    return rows
  }

  var body: some View {
    Group {
      if activePath != nil && project == nil {
        ContentUnavailableView("This project is gone", image: .folderSearch)
      } else {
        page(covered ?? projectList)
      }
    }
    .onChange(of: query) { collapsedMatches.removeAll() }
    .onChange(of: host.id) { _, _ in switchProject(to: path) }
    .onChange(of: path) { _, next in
      switchProject(to: next)
    }
    .failureAlert($failure, title: "Couldn't remove the project")
  }

  private func page(_ list: HomeProject) -> some View {
    let nodes = list.nodes
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let searching = !trimmed.isEmpty
    let shown = trimmed.isEmpty ? nodes : (nodes + recorded(list)).filter { $0.matches(trimmed) }
    // Group a Bot's work before assigning its section, so one batch never splits across dates.
    let sections = ProjectListSections(
      groups(shown, foldingIn: trimmed.isEmpty ? project?.path : nil), byHand: sort == .custom)
    let scope = ExpansionScope(hostId: host.id, path: activePath)
    let slots = sectionSlots(sections)
    let openSlots = expansion.visibleExpanded(for: slots, scope: scope, searching: searching)
    let openDates = Set(openSlots.compactMap { slot -> ProjectSessionGroup.Kind? in
      if case .group(let kind) = slot { return kind }
      return nil
    })
    let beforeCard =
      !searching && sections.waiting.isEmpty && sections.running.isEmpty
      && (sections.rest.first.map { $0.kind.startsClosed && !openDates.contains($0.kind) } ?? false)
    let sync = ExpansionSync(scope: scope, slots: slots, searching: searching)
    let archived = archivedCount
    return List {
      if !online { SessionListOffline(host: host) }
      if trimmed.isEmpty { tiles.plainRow() }
      if !nodes.isEmpty {
        SessionListSearch(
          query: $query, prompt: Text("Search ^[\(list.sessionCount) session](inflect: true)"),
          beforeCard: beforeCard)
      }
      listed(sections, openDates: openDates, searching: searching) { kind in
        expansion.toggle(.group(kind), scope: scope, groups: slots, searching: searching)
      }
      if trimmed.isEmpty {
        let ended = list.workflowHistory.count
        if ended > 0 {
          SessionListMore(
            icon: .flow, title: Text("Stopped and finished workflows", tableName: "Yuyu"), count: ended
          ) { record = true }
          .plainRow()
        }
        if archived > 0 {
          SessionListMore(
            icon: .archive, title: Text("Archived sessions"), count: archived, apart: ended == 0
          ) { pushed = .archived }
          .plainRow()
        }
      }
      if shown.isEmpty { empty(trimmed).plainRow() }
    }
    .sessionCardList()
    .onChange(of: sync, initial: true) { _, next in
      expansion.sync(scope: next.scope, groups: next.slots, searching: next.searching)
    }
    .yuyuAnchoredBottomBar(extraBottomMargin: 24, ignoresKeyboardOnContent: false) { newSessionBar }
    .navigationTitle(name)
    .navigationBarTitleDisplayMode(.inline)
    .navigationBarBackButtonHidden(showsBadgedBackButton)
    .background {
      InteractivePopEnabler(enabled: showsBadgedBackButton, allowPop: true)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }
    .toolbar { toolbar }
    .navigationDestination(item: $pushed) { page in destination(page) }
    .drawer(isPresented: $record) { WorkflowRecord(item: item) }
    .sheet(isPresented: $importing) {
      if let project { ImportSessionsSheet(host: host, project: project).popHost() }
    }
    .sheet(isPresented: $editingProject) {
      if let project { EditProjectSheet(host: host, project: project) { app.closePage(route) }.popHost() }
    }
    .removeProjectConfirmation($askingRemove, host: host, project: project) { target in
      remove(target)
    }
    .alert(
      Text("Archive \u{201C}\(archiveTarget?.name ?? "")\u{201D}?"),
      isPresented: Binding(get: { archiveTarget != nil }, set: { if !$0 { archiveTarget = nil } }),
      presenting: archiveTarget
    ) { target in
      Button("Archive", role: .destructive) { archive(target) }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("Its sessions are archived and hidden from Home. The folder on \(host.displayName) stays.")
    }
    .onAppear {
      onScreen = true
      covered = nil
    }
    .onDisappear {
      onScreen = false
      covered = list
    }
    .task(id: onScreen ? runs.key(followed(nodes)) : nil) {
      if onScreen { await runs.follow(followed(nodes)) }
    }
    .task(id: onScreen ? asks.key(askSources(nodes)) : nil) {
      if onScreen { await asks.refresh(askSources(nodes)) }
    }
    .task(id: "\(online):\(activePath ?? "")") { await readStatus() }
  }

  // MARK: Above the list

  /// Files and Changes open on the project's latest session, in whose folder they work.
  @ViewBuilder private var tiles: some View {
    if let project, !project.missing {
      let session = item.panelSession.map { SessionRef(hostId: host.id, sessionId: $0.id) }
      HStack(spacing: 8) {
        if let session {
          ProjectToolTile(icon: .folder, title: Text("Files")) { app.open(.sessionPanel(session, .files)) }
          if repo {
            ProjectToolTile(icon: .branch, title: Text("Changes")) { app.open(.sessionPanel(session, .changes)) }
          }
        }
        if host.terminalAllowed, online {
          ProjectToolTile(icon: .terminal, title: Text("Terminal")) { pushed = .terminal }
        }
        ProjectToolTile(icon: .routines, title: Text("Routines")) { app.open(.routines(hostId: host.id)) }
      }
      .padding(.horizontal, 12)
      .padding(.top, 4).padding(.bottom, 10)
      .buttonStyle(.plain)
      .disabled(!online)
    }
  }

  /// The workflows in the record, which a search finds as well.
  private func recorded(_ list: HomeProject) -> [HomeNode] {
    list.workflowHistory.map { task in
      HomeNode(host: host, core: HomeTreeBuilder.taskNode(task, summaries: host.summaries, index: host.homeIndex))
    }
  }

  @ViewBuilder private func empty(_ trimmed: String) -> some View {
    if trimmed.isEmpty, let notice = ListGapNotice(host, of: [.sessions]) {
      notice.padding(.top, 14)
    } else if trimmed.isEmpty {
      ContentUnavailableView("No sessions yet", image: .sessions, description: emptyNote).padding(.top, 60)
    } else {
      ContentUnavailableView.search(text: trimmed).padding(.top, 40)
    }
  }

  /// Switches in place to another project (or No project), clearing transient
  /// search/confirmation state and cancelling any pending removal check for the previous project.
  private func switchProject(to nextPath: String?) {
    guard nextPath != activePath || activeHostId != host.id else { return }
    activeHostId = host.id
    activePath = nextPath
    query = ""
    status = nil
    covered = nil
    askingRemove = false
    archiveTarget = nil
    expansion.reset()
  }

  private var emptyNote: Text {
    project == nil
      ? Text("No sessions outside a project on \(host.displayName).")
      : Text("Sessions started in \(project?.name ?? "") show here.")
  }

  // MARK: Rows

  private var sort: SessionSort {
    (project == nil ? host.noProject?.sessionSort : project?.sessionSort) ?? .activity
  }

  private func groups(_ nodes: [HomeNode], foldingIn path: String?) -> [ProjectSessionGroup] {
    let order = project == nil ? host.noProject?.sessionOrder : project?.sessionOrder
    return ProjectSessionOrder.groups(
      nodes, foldingIn: path, sort: sort, order: order, pinnedSort: host.noProject?.pinnedSessionSort ?? .pin,
      pinnedOrder: host.noProject?.pinnedSessionOrder)
  }

  private func sectionSlots(_ sections: ProjectListSections) -> [SessionListGroupSlot<SectionSlot>] {
    var slots: [SessionListGroupSlot<SectionSlot>] = []
    if !sections.waiting.isEmpty { slots.append(SessionListGroupSlot(key: .waiting, kind: .open)) }
    if !sections.running.isEmpty { slots.append(SessionListGroupSlot(key: .running, kind: .open)) }
    for group in sections.rest {
      slots.append(
        SessionListGroupSlot(key: .group(group.kind), kind: group.kind.startsClosed ? .closedDate : .open))
    }
    return slots
  }

  @ViewBuilder private func listed(
    _ sections: ProjectListSections,
    openDates: Set<ProjectSessionGroup.Kind>,
    searching: Bool,
    toggle: @escaping (ProjectSessionGroup.Kind) -> Void
  ) -> some View {
    let dates = sections.rest.map(\.kind).filter(\.startsClosed)
    let folds = SessionListFold.groups(dates, opened: openDates, toggle: toggle)
    section(Text("Needs you").foregroundStyle(Palette.att), sections.waiting, state: .needsYou)
    section(Text("Running"), sections.running, state: .running)
    ForEach(sections.rest) { group in
      SessionListSection(
        title: group.kind.sectionTitle, count: group.rows.reduce(0) { $0 + $1.nodes.count },
        fold: searching ? nil : folds[group.kind]
      ) {
        ForEach(group.rows) { row($0) }
      }
    }
  }

  private func section(_ title: Text, _ rows: [HomeRow], state: HomeGroup) -> some View {
    SessionListSection(
      title: title, count: rows.reduce(0) { total, row in total + row.nodes.count { HomeGroup($0) == state } }
    ) {
      ForEach(rows) { row($0) }
    }
  }

  @ViewBuilder private func row(_ item: HomeRow) -> some View {
    if item.botId == nil {
      ForEach(item.nodes) { node in
        session(node)
      }
    } else {
      HomeBotWorkRow(row: item) { pushed = .work(item.id) }.plainRow()
    }
  }

  @ViewBuilder private func session(_ node: HomeNode) -> some View {
    let row = sessionRow(node)
    if node.needsYou, let request = asker(node).flatMap(request) {
      row.accessibilityHint(request.headline(computer: host.displayName, folder: node.projectPath, mono: 13))
    } else {
      row
    }
  }

  @ViewBuilder private func sessionRow(_ node: HomeNode) -> some View {
    let run = node.session.flatMap { runs.line(host, $0) }
    if host.state.isConnected, let summary = node.session, !node.children.isEmpty {
      let ref = SessionRef(hostId: host.id, sessionId: summary.id)
      HomeNodeRow(
        node: node, run: run, runs: runs, searchExpansion: searchExpansion(node),
        selected: splitCanDockColumns && (app.selection == ref || app.paths[.home]?.first == .session(ref)))
    } else {
      SessionListNode(node: node, run: run)
    }
  }

  private func searchExpansion(_ node: HomeNode) -> Binding<Bool>? {
    guard let expanded = node.core.searchExpansion(
      query, collapsed: collapsedMatches, untitledSessionTitle: String(localized: "New session"))
    else { return nil }
    return Binding(get: { expanded }) { open in
      if open {
        collapsedMatches.remove(node.core.id)
      } else {
        collapsedMatches.insert(node.core.id)
      }
    }
  }

  private var archivedCount: Int {
    host.archivedSessions.count { summary in
      if let activePath { return !summary.scratch && summary.projectPath == activePath }
      return summary.scratch
    }
  }

  // MARK: Bars

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    if showsBadgedBackButton {
      ToolbarItem(placement: .topBarLeading) {
        SessionBackButton(count: waitingElsewhere) { app.goBack() }
      }
      .yuyuSharedBackgroundHidden()
    }
    ToolbarItem(placement: .principal) {
      titleControl
    }
    if let project {
      ToolbarItem(placement: .topBarTrailing) {
        PopButton(items: { menu(project) }) { Image(icon: .more) }
          .accessibilityLabel("Project options")
      }
    }
  }

  /// The project's name over its computer and branch, which opens the list of the others.
  @ViewBuilder private var titleControl: some View {
    let choices = switcherChoices
    if choices.count > 1 {
      PickButton(
        title: Text("Switch project"), prompt: Text("Search projects"), items: switcher(choices)
      ) {
        titleLabel(caret: true)
      }
      .buttonStyle(.plain)
      .accessibilityHint(Text("Switch project"))
    } else {
      titleLabel(caret: false)
    }
  }

  private func switcher(_ choices: [HomeProject]) -> [PopItem] {
    [.head(String(localized: "Projects on \(host.displayName)"))]
      + choices.map { choice in
        .row(
          choice.project?.name ?? String(localized: "No project"),
          art: ProjectIconMark(
            icon: choice.project?.icon, size: 18, fallback: .folder(repo: choice.project?.isRepository == true),
            dynamicType: false),
          value: choice.sessionCount == 0 ? nil : choice.sessionCount.formatted(),
          on: choice.project?.path == activePath
        ) { switchProject(to: choice.project?.path) }
      }
  }

  private func titleLabel(caret: Bool) -> some View {
    VStack(spacing: 1) {
      HStack(spacing: 6) {
        name.font(.headline).foregroundStyle(Palette.ink)
        if caret {
          Image(icon: .chevronDown)
            .font(Typography.icon(13))
            .foregroundStyle(.secondary)
            .frame(width: Typography.iconSpace(17), height: Typography.iconSpace(17))
            .background(Palette.selected, in: Circle())
            .fixedSize()
        }
      }
      HStack(spacing: 4) {
        HostIcon(host.info, size: 11, relativeTo: .caption)
        if let branch = status?.head.branch, repo {
          Text(verbatim: "\(host.displayName) \u{00B7} \(branch)")
        } else {
          Text(verbatim: host.displayName)
        }
      }
      .font(.caption)
      .foregroundStyle(.secondary)
      .truncationMode(.middle)
    }
    .lineLimit(1)
    .modifier(TitleGround())
    .frame(maxWidth: 238)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  private func menu(_ project: Project) -> [PopItem] {
    let ready = online && !project.missing
    var items: [PopItem] = []
    if let session = item.panelSession {
      items.append(
        .row(String(localized: "Artifacts"), icon: .artifacts) {
          app.open(.sessionPanel(SessionRef(hostId: host.id, sessionId: session.id), .artifacts))
        })
    }
    if !worktrees.isEmpty {
      items.append(
        .row(String(localized: "Worktrees"), icon: .branch, value: worktrees.count.formatted()) {
          pushed = .worktrees
        })
    }
    if repo {
      items.append(
        .row(String(localized: "Worktree settings"), icon: .gitFork, disabled: !ready) { pushed = .worktreeSettings })
    }
    if !items.isEmpty { items.append(.line) }
    items += [
      .row(String(localized: "Edit project…"), icon: .edit, disabled: !online) { editingProject = true },
      .row(String(localized: "Import sessions…"), icon: .download, disabled: !ready) { importing = true },
      .line,
      .row(String(localized: "Archive project…"), icon: .archive, disabled: !online) { archiveTarget = project },
      .row(
        String(localized: "Remove project…"), icon: .trash, danger: true, disabled: !online || removing || askingRemove
      ) {
        askingRemove = true
      },
    ]
    return items
  }

  @ViewBuilder private func destination(_ page: Pushed) -> some View {
    switch page {
    case .terminal:
      if let activePath { TerminalPage(host: host, cwd: activePath, repo: repo) }
    case .worktreeSettings:
      if let project { WorktreeSettingsPage(host: host, project: project) }
    case .worktrees:
      ProjectWorktreesPage(host: host, worktrees: worktrees)
    case .work(let id):
      if let row = groups(projectList.nodes, foldingIn: project?.path).lazy.flatMap(\.rows).first(where: { $0.id == id }
      ) {
        BotWorkSessionsPage(row: row)
      } else {
        ContentUnavailableView("No sessions yet", image: .chat)
      }
    case .archived:
      ArchivedSessionsView(host: host, project: activePath, repo: repo, noProject: activePath == nil)
    }
  }

  /// Keep the project's live Bot work visible even when a Bot hides completed work from Home.
  private var projectList: HomeProject {
    let current = item
    guard let activePath else { return current }
    let listed = Set(current.nodes.compactMap(\.session?.id))
    let work = host.summaries.values.filter {
      $0.origin == .botWork && $0.archivedAt == nil && ($0.working || $0.waits) && !$0.scratch
        && $0.projectPath == activePath && !listed.contains($0.id)
    }
    guard !work.isEmpty else { return current }
    let extra = work.map { summary in
      HomeNode(host: host, core: HomeTreeBuilder.sessionNode(summary, summaries: host.summaries, index: host.homeIndex))
    }
    var whole = HomeProject(
      host: host, project: current.project, nodes: current.nodes + extra, sessionCount: current.sessionCount)
    whole.workflowHistory = current.workflowHistory
    return whole
  }

  private var newSessionBar: some View {
    SessionListBar(
      title: project.map { Text("New session in \($0.name)") } ?? Text("New session"),
      agent: startAgent,
      enabled: online && project?.missing != true
    ) {
      app.startNewSession(NewSessionTarget(hostId: host.id, projectPath: activePath, noProject: activePath == nil))
    }
  }

  /// Preview the automatic selection without turning it into an explicit choice.
  private var startAgent: String? {
    if host.needsSessionAccountPick && !host.hasLiveSessionAgents { return nil }
    let last = app.lastSessionPlace
    let fallback = NewSessionAgentSelection.initialFallback(
      for: host.id, lastSessionHostId: last?.host.id, lastSessionAgentId: last?.agentId)
    return NewSessionAccount(
      agents: host.agents, settings: host.hostSettings, last: fallback,
      waiting: host.waitingForSettings || host.changingAccount, requiresChoice: host.needsSessionAccountPick)?.id
  }

  // MARK: What the rows read

  /// The session whose request a parent's row names: its own, its sub-agent's, else a child's.
  private func asker(_ node: HomeNode) -> SessionSummary? {
    ownAsker(node) ?? node.askingChild?.asking
  }

  /// The session whose request the parent itself owns (excluding expanded child sessions).
  private func ownAsker(_ node: HomeNode) -> SessionSummary? {
    guard let session = node.session else { return nil }
    return session.waits ? session : node.askingSubagent
  }

  /// What the session asks, as this page read it, else as the request bar last did.
  private func request(_ summary: SessionSummary) -> OpenRequest? {
    asks.ask(host, summary.id) ?? app.requests.asks.ask(host, summary.id)
  }

  private func askSources(_ nodes: [HomeNode]) -> [AskSource] {
    nodes.compactMap { node in
      guard node.needsYou, let summary = asker(node) else { return nil }
      return AskSource(host: host, sessionId: summary.id, changedAt: summary.updatedAt)
    }
  }

  /// The sessions with a turn running, whose rows say what it is at.
  private func followed(_ nodes: [HomeNode]) -> [HomeSession] {
    var out: [HomeSession] = []
    for node in nodes {
      if let summary = node.session, summary.status.isRunning {
        out.append((host, summary))
      }
      if !node.children.isEmpty && (searchExpansion(node)?.wrappedValue ?? app.folds.isOpen(node)) {
        for child in node.children {
          if let summary = child.session, summary.status.isRunning {
            out.append((host, summary))
          }
        }
      }
    }
    return out
  }

  // MARK: The project

  /// The worktrees Kettu made for its sessions here, by folder.
  private var worktrees: [String: [SessionWorktree]] {
    guard let activePath else { return [:] }
    let live = ProjectRemoval.sessions(host, activePath).filter { !host.isArchived($0.id) }
    return Dictionary(grouping: live.compactMap(\.worktree), by: \.path)
  }

  private func archive(_ target: Project) {
    let archivedPath = target.path
    Task {
      do {
        _ = try await host.client.archiveProject(archivedPath)
        if activeHostId == host.id, activePath == archivedPath {
          app.closePage(route)
        }
      } catch {
        failure = error.localizedDescription
      }
    }
  }

  private func remove(_ target: Project) {
    guard !removing else { return }
    removing = true
    let removedPath = target.path
    Task {
      defer { removing = false }
      do {
        try await host.client.removeProject(removedPath)
        if activeHostId == host.id, activePath == removedPath {
          app.closePage(route)
        }
      } catch {
        failure = error.localizedDescription
      }
    }
  }

  /// Reads whether the project is a repository and how its worktree branches are named, ignoring an
  /// answer that comes after the page moved to another project.
  private func readStatus() async {
    guard online, let targetPath = activePath else { return }
    let watch = GitWatch(client: host.client, projectPath: targetPath)
    defer { Task { try? await watch.stop() } }
    let nextStatus = try? await watch.status()
    guard !Task.isCancelled, activePath == targetPath else { return }
    status = nextStatus
    if repo { await WorktreeChoice.shared.readTemplate(host.client, host: host.id, project: targetPath) }
  }
}

/// The worktrees Kettu made for a project's sessions: each branch with its folder and how many
/// sessions work there.
private struct ProjectWorktreesPage: View {
  let host: HostModel
  let worktrees: [String: [SessionWorktree]]

  var body: some View {
    Form {
      Section {
        ForEach(worktrees.keys.sorted(), id: \.self) { path in
          if let group = worktrees[path], let tree = group.first {
            HStack(spacing: 12) {
              Image(icon: .gitFork).font(Typography.icon(19)).foregroundStyle(Palette.iconInk).frame(width: 30)
              VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: tree.branch).font(Typography.scaled(16, .medium, relativeTo: .callout)).lineLimit(1)
                Text(verbatim: NewSessionView.shortPath(path)).font(Typography.mono(12, relativeTo: .caption))
                  .foregroundStyle(Palette.ink3).lineLimit(1).truncationMode(.middle)
              }
              Spacer(minLength: 8)
              HStack(spacing: 6) {
                Image(icon: .sessions).font(Typography.icon(14)).foregroundStyle(Palette.faint)
                Text(group.count, format: .number)
              }
              .font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
            }
          }
        }
      } footer: {
        FormFootnoteMark {
          Text("Made by Kettu for its sessions.")
        }
      }
    }
    .formPage(Text("Worktrees"))
  }
}
