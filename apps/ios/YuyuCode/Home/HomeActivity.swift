import SwiftUI
import YuyuKit

/// Activity is a different projection of the whole tree, independent of project folds,
/// pinned rows and the number of sessions previewed under each project.
struct HomeActivity: Equatable {
  enum Kind: CaseIterable {
    case waiting, interrupted, running, completed

    var title: Text {
      switch self {
      case .waiting: Text("Needs you")
      case .interrupted: Text("Interrupted")
      case .running: Text("Running")
      case .completed: Text("Completed")
      }
    }
  }

  struct Group: Identifiable, Equatable {
    let id: Kind
    let rows: [Row]
  }

  struct Row: Identifiable, Equatable {
    let node: HomeNode
    let kind: Kind
    let background: Bool
    let updatedAt: Double
    let botName: String?
    let chat: AppRoute?
    var id: String { node.id }
  }

  let groups: [Group]
  var count: Int { groups.reduce(0) { $0 + $1.rows.count } }

  init(_ app: AppModel, hosts: [HostModel], live: [RunningNowItem]) {
    // A Bot dispatch belongs to the computer doing the work. Overview already resolves
    // duplicate requests and omits permissions escalated to the Bot chat.
    var activeWork = Set<SessionRef>()
    for item in live {
      switch item.destination {
      case .botRequest(_, let target, _, let id?):
        activeWork.insert(SessionRef(hostId: target, sessionId: id))
      case .session(let summary, _) where summary.isBotWork:
        activeWork.insert(SessionRef(hostId: item.host.id, sessionId: summary.id))
      default: break
      }
    }
    let shownBots = app.shownProjectBotIds
    var snapshots: [BotHomeHostSnapshot]?
    var buckets: [Kind: [Row]] = [:]
    for host in hosts where host.state.isConnected {
      let archived = HomeTreeBuilder.registeredProjectPaths(for: host.projects.filter { $0.archivedAt != nil })
      func add(_ node: HomeNode) {
        let session = node.session
        guard session?.prepared == nil else { return }
        if !node.scratch, session?.isBotMain != true,
          archived.contains(SessionLocationInfo.normalizePath(node.projectPath))
        {
          return
        }

        let work = session?.isBotWork == true
        let active = work && activeWork.contains(SessionRef(hostId: host.id, sessionId: node.parentId))
        guard let state = Self.classify(node, activeWork: active) else { return }
        let (kind, background) = state
        if work, kind == .interrupted, session?.isProjectListed(shownBotIds: shownBots) != true { return }
        switch app.homeOnly {
        case .all: break
        case .waiting: guard kind == .waiting else { return }
        case .running: guard kind == .running else { return }
        case .unread: guard node.unseen else { return }
        }

        var chat: AppRoute?
        let bot = session?.bot.flatMap { ref in
          if snapshots == nil { snapshots = app.botHomeHostSnapshots() }
          return app.resolveBot(for: ref, fallbackHost: host, snapshots: snapshots)
        }
        if let session, session.isBotMain {
          guard let bot else { return }
          if let target = bot.bot.chat(forSessionId: session.id) {
            guard !target.archived else { return }
            chat = .botChat(BotChatRoute(hostId: bot.host.id, botId: bot.bot.id, chatId: target.id))
          } else {
            chat = .bot(BotRef(hostId: bot.host.id, botId: bot.bot.id))
          }
        }
        let latest = node.children.reduce(node.updatedAt) { max($0, $1.session?.updatedAt ?? 0) }
        buckets[kind, default: []].append(
          Row(
            node: node, kind: kind, background: background, updatedAt: latest,
            botName: bot?.bot.name ?? session?.bot?.botName, chat: chat))
      }

      for node in host.homeTree { add(node) }
      // Bot chats and work sessions have no root in the ordinary project tree.
      for summary in host.summaries.values where summary.origin == .botMain || summary.origin == .botWork {
        guard summary.archivedAt == nil, summary.parentId.flatMap({ host.summaries[$0] }) == nil else { continue }
        let core = HomeTreeBuilder.sessionNode(summary, summaries: host.summaries, index: host.homeIndex)
        add(HomeNode(host: host, core: core))
      }
    }
    groups = Kind.allCases.compactMap { kind in
      guard let rows = buckets[kind] else { return nil }
      return Group(
        id: kind,
        rows: rows.sorted { a, b in
          if a.background != b.background { return !a.background }
          return a.updatedAt != b.updatedAt ? a.updatedAt > b.updatedAt : a.id < b.id
        })
    }
  }

  /// A family contributes one row. Foreground work takes priority over interruptions,
  /// which in turn take priority over work left in the background.
  private static func classify(_ node: HomeNode, activeWork: Bool) -> (Kind, Bool)? {
    let task = node.task
    if let task, task.status != .running { return (.completed, false) }
    let session = node.session
    if node.needsYou || task?.error == true || session.map(OverviewRunningNowLogic.sessionWaits) == true
      || node.children.contains(where: { $0.session.map(OverviewRunningNowLogic.sessionWaits) == true })
      || (session?.directPermissionCount ?? 0) > 0
    {
      return (.waiting, false)
    }
    let running =
      session?.isBotWork == true
      ? activeWork || node.children.contains(where: { $0.session.map(OverviewRunningNowLogic.sessionWorks) == true })
      : OverviewRunningNowLogic.nodeWorks(node.core)
    if running || task?.running == true { return (.running, false) }
    if session?.interrupted != nil || node.children.contains(where: { $0.session?.interrupted != nil }) {
      return (.interrupted, false)
    }
    if session?.work.isBackground == true || node.children.contains(where: { $0.session?.work.isBackground == true }) {
      return (.running, true)
    }
    if task != nil { return (.running, false) }
    guard let session, !session.isBotWork else { return nil }
    if completed(session) || node.children.contains(where: { $0.session.map(completed) == true }) {
      return (.completed, false)
    }
    return nil
  }

  private static func completed(_ session: SessionSummary) -> Bool {
    guard session.archivedAt == nil, session.prepared == nil, session.status != .failed,
      session.status != .authRequired, session.attention != .error
    else { return false }
    return session.attention == .unread
      || (session.origin == .user && (session.lastTurn != nil || session.status == .closed))
  }
}

struct HomeActivityRow: View {
  let row: HomeActivity.Row
  let showComputer: Bool
  let selected: Bool
  @Environment(AppModel.self) private var app

  private var node: HomeNode { row.node }
  private var host: HostModel { node.host }

  var body: some View {
    if let chat = row.chat {
      Button {
        app.open(chat)
      } label: {
        label(selected: app.selection == nil && app.paths[.home]?.first == chat)
      }
      .buttonStyle(RowPressStyle())
    } else if let task = node.task {
      HomeTaskRow(host: host, task: task) { label(selected: selected) }
    } else if let session = node.session {
      HomeSessionRow(host: host, summary: session, hasKids: !node.children.isEmpty) { label(selected: selected) }
    }
  }

  private var facts: Text {
    let project = node.scratch ? Text("No project") : Text(verbatim: host.projectName(node.projectPath))
    return HomeCardStatus.joined([
      row.background ? Text("Still running in background") : nil,
      row.botName.map { Text(verbatim: $0) },
      row.chat == nil ? project : nil,
      showComputer ? Text(verbatim: host.displayName) : nil,
    ])
  }

  private func label(selected: Bool) -> some View {
    OverviewRowBody(title: node.title, facts: facts, strong: node.unseen) {
      if let task = node.task {
        TaskRing(task: task, size: 20, line: 2)
      } else if let session = node.session {
        session.mark
      }
    } end: {
      switch row.kind {
      case .waiting: HomeCardEnd.waiting(max(1, node.requests))
      case .running: HomeCardEnd.running(live: host.state.isConnected)
      case .interrupted: Image(icon: .alertCircle).foregroundStyle(Palette.warning)
      case .completed: Text(verbatim: RelativeTime.brief(row.updatedAt))
      }
    }
    .homeRowSelection(selected)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// A row of the page: a mark, a name over one line of facts, and what goes at its end.
private struct OverviewRowBody<Mark: View, End: View>: View {
  let title: String
  let facts: Text
  var strong = false
  var quiet = false
  @ViewBuilder let mark: Mark
  @ViewBuilder let end: End

  var body: some View {
    HStack(spacing: 10) {
      mark.frame(width: 22, height: 22)
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: title)
          .font(Typography.scaled(16, strong ? .semibold : .regular, relativeTo: .callout))
          .foregroundStyle(quiet ? Palette.ink2 : Palette.ink)
        facts.font(Typography.facts).foregroundStyle(Palette.ink3)
      }
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
      end.font(Typography.facts).foregroundStyle(Palette.ink3).monospacedDigit().fixedSize()
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .frame(minHeight: 56)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }
}
