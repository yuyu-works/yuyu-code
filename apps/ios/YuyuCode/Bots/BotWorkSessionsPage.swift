import SwiftUI
import YuyuKit

/// A single entry per target session. A request can arrive before its session does, and the
/// session can outlive the request. Keep either one accessible across those two transitions.
struct BotDispatchSession: Identifiable {
  let host: HostModel
  let request: BotRequest?
  let node: HomeNode?
  let project: String
  let path: String?

  var id: String { node?.id ?? "\(host.id)/request/\(request?.id ?? "")" }
  var title: String { node?.title ?? request?.title ?? "" }
  var time: Double { node?.updatedAt ?? request?.updatedAt ?? 0 }
  var waiting: Bool { node?.needsYou == true || request?.isAwaitingApproval == true }
  var running: Bool {
    if let node { return HomeGroup(node) == .running }
    return request?.status.isWorking == true
  }
  var selectable: Bool { host.state.isConnected && node != nil }

  init(host: HostModel, node: HomeNode?, request: BotRequest? = nil) {
    self.host = host
    self.node = node
    self.request = request
    let path = node?.session?.scratch == true ? nil : node?.projectPath ?? request?.projectPath
    self.path = path
    if let path, !path.isEmpty {
      project = host.project(path)?.name ?? request?.projectName ?? host.projectName(path)
    } else {
      project = String(localized: "No project")
    }
  }

  static func sessions(for item: HostBot, in app: AppModel) -> [Self] {
    var entries: [Self] = []
    var seen: Set<String> = []
    func append(_ host: HostModel, _ session: SessionSummary?, _ request: BotRequest?) {
      let node = session.map {
        HomeNode(host: host, core: HomeTreeBuilder.sessionNode($0, summaries: host.summaries, index: host.homeIndex))
      }
      entries.append(Self(host: host, node: node, request: request))
    }
    for job in item.host.botRequests where job.botId == item.bot.id && job.archivedAt == nil {
      guard let target = app.host(job.targetHostId ?? item.host.id) else { continue }
      if let id = job.sessionId {
        let summary = target.summary(id)
        guard seen.insert("\(target.id)/\(id)").inserted, summary?.archivedAt == nil else { continue }
        append(target, summary, job)
      } else if !job.status.isTerminal {
        append(target, nil, job)
      }
    }
    var cachedSnapshots: [BotHomeHostSnapshot]?
    func snapshots() -> [BotHomeHostSnapshot] {
      if let cachedSnapshots { return cachedSnapshots }
      let built = app.botHomeHostSnapshots()
      cachedSnapshots = built
      return built
    }
    for target in app.hosts {
      for summary in target.summaries.values
      where summary.isBotWork && summary.archivedAt == nil && summary.parentId == nil {
        guard let ref = summary.bot, ref.botId == item.bot.id,
          app.resolveBotHomeHost(for: ref, on: target.id, snapshotsProvider: snapshots) == item.host.id,
          seen.insert("\(target.id)/\(summary.id)").inserted
        else { continue }
        append(target, summary, nil)
      }
    }
    return entries
  }

  func matches(_ query: String) -> Bool {
    query.isEmpty || node?.matches(query) == true || title.localizedCaseInsensitiveContains(query)
      || project.localizedCaseInsensitiveContains(query) || host.displayName.localizedCaseInsensitiveContains(query)
  }
}

struct BotWorkSessionList: View {
  let item: HostBot?
  let rows: [BotDispatchSession]
  let plan: BotListPlan<BotDispatchSession>
  let byProject: Bool
  let expanded: Bool
  let openGroups: Set<BotListGroup>
  let toggle: (BotListGroup) -> Void
  var selecting = false
  @Binding var chosen: Set<String>
  @Environment(AppModel.self) private var app
  @State private var runs = RunLines()

  var body: some View {
    let followed: [HomeSession] = rows.compactMap { row in
      guard row.running, let session = row.node?.session else { return nil }
      return (row.host, session)
    }
    BotListSections(
      plan: plan, expanded: expanded, openGroups: openGroups, toggle: toggle
    ) { row in
      entry(row)
    }
    .task(id: runs.key(followed)) { await runs.follow(followed) }
  }

  @ViewBuilder private func entry(_ row: BotDispatchSession) -> some View {
    let run = row.node?.session.flatMap { runs.line(row.host, $0) }
    if !selecting, let node = row.node {
      SessionListNode(node: node, run: run, project: byProject ? row.project : nil, showsBotAvatar: false)
    } else if selecting {
      BotListPick(id: row.id, chosen: $chosen) { label(row, run: run) }
        .disabled(!row.selectable).opacity(row.selectable ? 1 : 0.5)
        .homeCardInsets().plainRow()
    } else if let request = row.request, let item {
      Button {
        app.open(.botTask(hostId: item.host.id, botId: item.bot.id, requestId: request.id))
      } label: {
        label(row, run: nil).homeCardSurface(dim: row.host.isOffline)
      }
      .buttonStyle(HomeCardPressStyle()).homeCardInsets().plainRow()
    }
  }

  private func label(_ row: BotDispatchSession, run: RunLine?) -> some View {
    let status =
      row.node.map { HomeCardStatus(node: $0, run: run) }
      ?? HomeCardStatus(
        summary: nil, waiting: row.waiting ? 1 : 0, running: row.running, unread: false,
        live: row.host.state.isConnected, updatedAt: row.time)
    let agent = row.node?.cardAgent(in: app) ?? row.request?.agentId
    return HomeCardLabel(
      mark: .agent(agent), title: Text(verbatim: row.title),
      detail: status.line(context: [byProject ? Text(verbatim: row.project) : nil]),
      end: status.end, unread: status.unread)
  }
}

/// A stack in a project opens just that Bot's work here, grouped by date instead of project.
struct BotWorkSessionsPage: View {
  private struct ExpansionSync: Equatable {
    let scope: String
    let slots: [SessionListGroupSlot<BotListGroup>]
    let searching: Bool
  }

  let row: HomeRow
  @Environment(AppModel.self) private var app
  @State private var query = ""
  @State private var archived = false
  @State private var expansion = SessionListExpansionState<String, BotListGroup>()

  var body: some View {
    if let host = row.host, let ref = row.botRef, let first = row.nodes.first {
      let resolved = app.resolveBot(for: ref, fallbackHost: host)
      let item = resolved.map { HostBot(host: $0.host, bot: $0.bot) }
      let project = host.projects.first { $0.path == first.projectPath }
      let name = project?.name ?? String(localized: "No project")
      let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
      let searching = !words.isEmpty
      let shown = row.nodes.filter { words.isEmpty || $0.matches(words) }
      let dispatchRows = shown.map { BotDispatchSession(host: host, node: $0) }
      let plan = BotListPlan(dispatchRows, status: { ($0.waiting, $0.running, $0.time) })
      let slots = plan.slots
      let openGroups = expansion.visibleExpanded(for: slots, scope: row.id, searching: searching)
      let beforeCard = !shown.isEmpty && plan.startsWithCard(open: openGroups, expanded: searching)
      let sync = ExpansionSync(scope: row.id, slots: slots, searching: searching)
      let count = archivedCount(host: host, projectPath: first.projectPath, ref: ref)
      List {
        if !host.state.isConnected { SessionListOffline(host: host) }
        if let home = item?.host, home !== host && !home.state.isConnected { SessionListOffline(host: home) }
        SessionListSearch(
          query: $query, prompt: Text("Search ^[\(row.nodes.count) session](inflect: true)"),
          beforeCard: beforeCard)
        if shown.isEmpty {
          ContentUnavailableView.search(text: words).plainRow()
        } else {
          BotWorkSessionList(
            item: item, rows: dispatchRows, plan: plan, byProject: false,
            expanded: searching, openGroups: openGroups,
            toggle: { expansion.toggle($0, scope: row.id, groups: slots, searching: searching) },
            chosen: .constant([]))
        }
        if count > 0 && words.isEmpty {
          SessionListMore(icon: .archive, title: Text("Archived sessions"), count: count) { archived = true }.plainRow()
        }
      }
      .sessionCardList()
      .onChange(of: sync, initial: true) { _, next in
        expansion.sync(scope: next.scope, groups: next.slots, searching: next.searching)
      }
      .navigationTitle(row.botName(in: app))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if let item {
          ToolbarItem(placement: .principal) {
            BotListTitle(item: item, project: "\(name) · \(host.displayName)")
          }
        }
        ToolbarItem(placement: .topBarTrailing) {
          Menu {
            Button {
              for session in row.unread { host.markUnread(session.id, false) }
            } label: {
              Label("Mark all as read", image: .checkDouble)
            }.disabled(row.unread.isEmpty)
            let finished = row.finished(in: app)
            if !finished.isEmpty {
              Button {
                app.archive(host, finished)
              } label: {
                Label("Archive \(finished.count) finished", image: .archive)
              }
            }
          } label: {
            Image(icon: .more)
          }.disabled(!host.state.isConnected)
        }
      }
      .navigationDestination(isPresented: $archived) {
        ArchivedSessionsView(host: host, project: first.projectPath, repo: project?.isRepository == true, bot: ref)
      }
      .yuyuAnchoredBottomBar(extraBottomMargin: 24, ignoresKeyboardOnContent: false) {
        if let item { BotListNewChat(item: item) }
      }
    }
  }

  private func archivedCount(host: HostModel, projectPath: String, ref: BotSessionRef) -> Int {
    var cachedSnapshots: [BotHomeHostSnapshot]?
    func snapshots() -> [BotHomeHostSnapshot] {
      if let cachedSnapshots { return cachedSnapshots }
      let built = app.botHomeHostSnapshots()
      cachedSnapshots = built
      return built
    }
    let botHomeHostId = app.resolveBotHomeHost(for: ref, on: host.id, snapshotsProvider: snapshots)
    return ArchivedSessionsModel.filter(
      host.archivedSessions,
      project: .project(projectPath),
      botId: ref.botId,
      botHomeHostId: botHomeHostId,
      resolveBotHomeHost: { app.resolveBotHomeHost(for: $0, on: host.id, snapshotsProvider: snapshots) }
    ).count
  }
}
