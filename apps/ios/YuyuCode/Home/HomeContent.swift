import SwiftUI
import YuyuKit

/// What Home's list is narrowed to.
enum HomeOnly: Hashable, CaseIterable {
  case all, waiting, running, unread

  var name: String {
    switch self {
    case .all: String(localized: "All")
    case .waiting: String(localized: "Needs you")
    case .running: String(localized: "Running")
    case .unread: String(localized: "Unread")
    }
  }

  @MainActor func holds(_ node: HomeNode) -> Bool {
    switch self {
    case .all: true
    case .waiting: node.core.needsAttention
    case .running: HomeGroup(node) == .running
    case .unread: node.core.hasUnread
    }
  }

  @MainActor func holds(_ line: HomeBotLine) -> Bool {
    switch self {
    case .all: true
    case .waiting: line.state == .waits
    case .running: line.running.isWorking
    case .unread: line.item.bot.unread
    }
  }
}

/// Home's list as it is drawn: the Pinned section (Bots, projects, sessions and tasks), then either
/// one part for each computer (its Bots, computer-pinned projects/sessions, and unpinned projects),
/// or the remaining Bots and projects across all computers shown.
struct HomeContent: Equatable {
  struct Group: Identifiable, Equatable {
    let host: HostModel
    /// Computer-pinned Bots on this host (by local drag order when dragged, else `pinnedAt` asc, then id).
    let pinnedBots: [HomeBotLine]
    /// Remaining unpinned Bots on this host in `HomeBotOrder`.
    let unpinnedBots: [HomeBotLine]
    var bots: [HomeBotLine] { pinnedBots + unpinnedBots }
    /// Projects and No project pinned on this computer (after its Bots, before its unpinned projects).
    let pinnedProjects: [HomeProject]
    /// Sessions and tasks pinned on this computer (after computer-pinned projects, before unpinned projects).
    let pinnedNodes: [HomeNode]
    /// Unpinned projects and No project on this computer.
    let projects: [HomeProject]
    let hiddenEmpty: Int
    /// True when this computer has at least one item in Home's top Pinned section.
    let hasTopPinned: Bool

    var id: String { host.id }

    static func == (a: Self, b: Self) -> Bool {
      a.host === b.host && a.pinnedBots == b.pinnedBots && a.unpinnedBots == b.unpinnedBots
        && a.pinnedProjects == b.pinnedProjects && a.pinnedNodes == b.pinnedNodes
        && a.projects == b.projects && a.hiddenEmpty == b.hiddenEmpty && a.hasTopPinned == b.hasTopPinned
    }

    @MainActor var waiting: Int {
      bots.reduce(0) { $0 + $1.waiting }
        + pinnedProjects.reduce(0) { $0 + $1.treeWaitingCount }
        + pinnedNodes.reduce(0) { $1.needsYou ? $0 + max(1, $1.requests) : $0 }
        + projects.reduce(0) { $0 + $1.treeWaitingCount }
    }
    @MainActor var running: Int {
      bots.reduce(0) { $0 + $1.running.total }
        + pinnedProjects.reduce(0) { $0 + $1.treeRunningCount }
        + pinnedNodes.count { HomeGroup($0) == .running }
        + projects.reduce(0) { $0 + $1.treeRunningCount }
    }
  }

  /// Overview includes work with no visible row, even when scoped to one computer.
  var runningCount = 0
  var activity: HomeActivity?

  /// Items in Home's top Pinned section: Bots -> projects -> sessions and tasks.
  /// Global (`.sidebar`) and computer-pinned (`.global`, in flat/single-computer mode) sub-groups
  /// stay distinct so drag-to-reorder stays within one place and never crosses pin scopes.
  var pinnedGlobalBots: [HomeBotLine] = []
  var pinnedComputerBots: [HomeBotLine] = []
  var pinnedBots: [HomeBotLine] { pinnedGlobalBots + pinnedComputerBots }
  var pinnedGlobalProjects: [HomeProject] = []
  var pinnedComputerProjects: [HomeProject] = []
  var pinnedProjects: [HomeProject] { pinnedGlobalProjects + pinnedComputerProjects }
  var pinnedNodes: [HomeNode] = []
  var groups: [Group] = []
  /// Drawn as one list of Bots and one of projects: a single computer, or the flat list of all.
  var parts = true
  /// Remaining unpinned Bots in `parts` mode, preserving cross-computer `HomeBotOrder`.
  var flatBots: [HomeBotLine] = []
  var bots: [HomeBotLine] { parts ? flatBots : groups.flatMap(\.bots) }
  /// The remaining unpinned projects of a flat / single-computer list.
  var projects: [HomeProject] = []

  var pinnedCount: Int { pinnedBots.count + pinnedProjects.count + pinnedNodes.count }
  var hasPinned: Bool { pinnedCount > 0 }
  var hasAnyBots: Bool { !pinnedBots.isEmpty || !bots.isEmpty }
  var hasAnyProjects: Bool {
    !pinnedProjects.isEmpty || !projects.isEmpty
      || groups.contains { !$0.pinnedProjects.isEmpty || !$0.projects.isEmpty }
  }

  var isEmpty: Bool {
    !hasPinned && flatBots.isEmpty && projects.isEmpty
      && groups.allSatisfy {
        $0.bots.isEmpty && $0.pinnedProjects.isEmpty && $0.pinnedNodes.isEmpty && $0.projects.isEmpty
      }
  }

  @MainActor var pinnedWaiting: Int {
    pinnedBots.reduce(0) { $0 + $1.waiting }
      + pinnedProjects.reduce(0) { $0 + $1.treeWaitingCount }
      + pinnedNodes.reduce(0) { $1.needsYou ? $0 + max(1, $1.requests) : $0 }
  }

  @MainActor var pinnedRunning: Int {
    pinnedBots.reduce(0) { $0 + $1.running.total }
      + pinnedProjects.reduce(0) { $0 + $1.treeRunningCount }
      + pinnedNodes.count { HomeGroup($0) == .running }
  }

  @MainActor static func build(
    _ app: AppModel, hosts: [HostModel], botOrder: String, pinnedBotOrder: String, limits: HomeLimits,
    previous: HomeContent, splitSelection: HomeSplitSelection? = nil
  ) -> HomeContent {
    let oldBots = Dictionary(
      (previous.pinnedBots + previous.bots).map { ($0.id, $0.preview.order) }, uniquingKeysWith: { a, _ in a })
    let oldProjects = Dictionary(
      previous.allProjects.map { ($0.id, $0.preview?.order ?? []) }, uniquingKeysWith: { a, _ in a })
    let several = app.hosts.count > 1 && hosts.count > 1
    let byComputer = several && app.homeProjectLayout == .computer
    let snapshot = HomeProjectsSnapshot.build(
      hosts: hosts, several: several, layout: app.homeProjectLayout, sort: app.homeProjectSort,
      showEmpty: app.homeShowEmptyProjects && app.homeOnly == .all, flatOrder: app.homeFlatProjectOrder,
      shownBotIds: app.shownProjectBotIds)
    let (running, dispatch) = HomeRunning.build(in: app, snapshot: snapshot, hosts: hosts)
    let only = app.homeOnly

    // 1. Partition Bots: global -> top Pinned; computer-pinned -> host's top Bots (or top Pinned in parts mode).
    let pinnedBotRank = Dictionary(BotOrder.parse(pinnedBotOrder).enumerated().map { ($1, $0) }) { first, _ in first }
    let orderedBots = HomeBotOrder.ordered(
      hosts.flatMap { host in host.bots.map { HostBot(host: host, bot: $0) } }, saved: botOrder
    )
    .map { item in
      let list = BotChatList(item.bot, on: item.host)
      let savedOrder = app.botChatOrders.order(hostId: item.host.id, botId: item.bot.id)
      let chats: [BotChat] =
        if let savedOrder {
          BotChatOrdering.order(
            list.chats,
            mainId: list.mainId,
            order: savedOrder,
            id: \.id,
            createdAt: \.createdAt,
            activityAt: { chat in
              let summary = chat.sessionId.flatMap { item.host.summary($0) }
              return chat.activityTimestamp(summary: summary)
            }
          )
        } else {
          list.chats
        }
      let keeping: String? =
        if case .botChat(let hostId, let botId, let chatId)? = splitSelection,
          hostId == item.host.id, botId == item.bot.id
        { chatId } else { nil }
      let preview = HomePreview(
        chats.map { [$0] }, kind: .bot, limits: limits, manual: savedOrder != nil,
        total: item.bot.openChatCount, keeping: keeping,
        previous: savedOrder == nil ? (oldBots[item.id] ?? []) : []
      ) { $0.homeItem(on: item.host) }
      return HomeBotLine(
        item, running: running.bots[item.id] ?? HomeRunning.Bot(), preview: preview,
        dispatch: dispatch[item.id] ?? HomeDispatch())
    }
    .filter(only.holds)
    let botPartition = HomePinPlacement.partitionBots(
      orderedBots.map { line in
        let item = line.item
        return HomePinPlacement.BotEntry(
          id: item.id, hostId: item.host.id, pin: item.host.botPins[item.bot.id],
          orderRank: pinnedBotRank[item.id], item: line)
      },
      byComputer: byComputer
    )

    func shownNode(_ node: HomeNode) -> HomeNode? {
      var copy = node
      copy.overviewRunning = running.nodes.contains(node.id)
      return only.holds(copy) ? copy : nil
    }

    // 2. Partition sessions & tasks: `.sidebar` -> top Pinned, `.global` -> computer-pinned (or top Pinned),
    //    `.project` and unpinned stay inside their projects.
    let allNodes = snapshot.allFlatEditableItems.flatMap(\.nodes).compactMap(shownNode)
    let nodePartition = HomePinPlacement.partitionNodes(
      allNodes.map { node in
        HomePinPlacement.NodeEntry(
          id: node.id, hostId: node.host.id, pinnedAt: node.pinnedAt, pinScope: node.pinScope, item: node)
      },
      byComputer: byComputer
    )

    /// Rebuilds project buckets keeping only unpinned and `.project`-pinned sessions/tasks matching `only`.
    func projectRows(_ items: [HomeProject]) -> [HomeProject] {
      let shown = items.compactMap { item -> HomeProject? in
        let nodes = item.nodes.compactMap { node -> HomeNode? in
          let scope = node.effectivePinScope
          return scope == nil || scope == .project ? shownNode(node) : nil
        }
        if nodes.isEmpty && ((item.project == nil && !item.isPinned && item.workflowHistory.isEmpty) || only != .all) {
          return nil
        }
        let total = item.nodes.count { $0.effectivePinScope == nil || $0.effectivePinScope == .project }
        var project = HomeProject(host: item.host, project: item.project, nodes: nodes, sessionCount: total)
        project.workflowHistory = item.workflowHistory
        project.workflowMovedNoticeRows = WorkflowMovedNotice.rowCount(for: project)
        let blocks = project.blocks
        let keeping: String? =
          switch splitSelection {
          case .session(let hostId, let sessionId)? where hostId == item.host.id:
            blocks.lazy.flatMap(\.self).first { row in row.nodes.contains { $0.session?.id == sessionId } }?.id
          case .task(let hostId, let taskId)? where hostId == item.host.id:
            blocks.lazy.flatMap(\.self).first { row in row.nodes.contains { $0.task?.id == taskId } }?.id
          default:
            nil
          }
        let manual = project.currentSessionSort == .custom
        project.preview = HomePreview(
          blocks, kind: .project, limits: limits, manual: manual, keeping: keeping,
          previous: !manual && project.currentSessionSort == .activity ? oldProjects[item.id] ?? [] : []
        ) { $0.homeItem }
        return project
      }
      return shown.filter { $0.project != nil } + shown.filter { $0.project == nil }
    }

    let pinnedProjectRank = Dictionary(app.homePinnedProjectOrder.enumerated().map { ($1, $0) }) { first, _ in first }
    let useCustomRank = app.homeProjectSort == .custom

    func projectEntry(_ item: HomeProject) -> HomePinPlacement.ProjectEntry<HomeProject> {
      let hostRank: Int? =
        if let path = item.project?.path, let order = item.host.noProject?.pinnedProjectOrder {
          order.firstIndex(of: path)
        } else {
          nil
        }
      let topRank: Int? = useCustomRank ? (several ? pinnedProjectRank[item.id] : hostRank) : nil
      return HomePinPlacement.ProjectEntry(
        id: item.id,
        hostId: item.host.id,
        pinnedAt: item.pinnedAt,
        pinScope: item.pinScope,
        topPinRank: topRank,
        computerPinRank: useCustomRank ? hostRank : nil,
        item: item
      )
    }

    // A pin changes the group, but the personal assistant still leads its own group.
    let personal = HomeBotOrder.personalIds(in: orderedBots.map(\.item))
    func personalFirst(_ bots: [HomeBotLine]) -> [HomeBotLine] {
      PersonalAgentHelpers.orderedFirst(bots, id: \.id, personalIds: personal)
    }

    var content = HomeContent(runningCount: running.total)
    content.parts = !byComputer
    content.pinnedGlobalBots = personalFirst(botPartition.topGlobal)
    content.pinnedComputerBots = personalFirst(botPartition.topComputer)
    content.pinnedNodes = nodePartition.topPinned

    if content.parts {
      let flatRows = projectRows(snapshot.flatItems)
      let projectPartition = HomePinPlacement.partitionProjects(
        flatRows.map(projectEntry),
        byComputer: false
      )
      content.pinnedGlobalProjects = projectPartition.topGlobal
      content.pinnedComputerProjects = projectPartition.topComputer
      content.projects = projectPartition.unpinned
      content.flatBots = botPartition.unpinned
      content.groups = hosts.map { host in
        Group(
          host: host, pinnedBots: [], unpinnedBots: [], pinnedProjects: [], pinnedNodes: [], projects: [],
          hiddenEmpty: 0, hasTopPinned: false)
      }
    } else {
      let allGroupRows = snapshot.groups.flatMap { projectRows($0.items) }
      let projectPartition = HomePinPlacement.partitionProjects(
        allGroupRows.map(projectEntry),
        byComputer: true
      )
      content.pinnedGlobalProjects = projectPartition.topGlobal
      content.pinnedComputerProjects = projectPartition.topComputer
      let topHosts = botPartition.hostsWithTopPinned
        .union(projectPartition.hostsWithTopPinned)
        .union(nodePartition.hostsWithTopPinned)
      let unpinnedByHost = Dictionary(grouping: projectPartition.unpinned, by: \.host.id)

      content.groups = snapshot.groups.compactMap { group in
        let hostId = group.host.id
        let computerBots = personalFirst(botPartition.computerPinnedByHost[hostId] ?? [])
        let freeBots = botPartition.unpinned.filter { $0.item.host === group.host }
        let hostPinnedProjects = projectPartition.computerPinnedByHost[hostId] ?? []
        let hostPinnedNodes = nodePartition.computerPinnedByHost[hostId] ?? []
        let hostProjects = unpinnedByHost[hostId] ?? []
        let made = Group(
          host: group.host,
          pinnedBots: computerBots,
          unpinnedBots: freeBots,
          pinnedProjects: hostPinnedProjects,
          pinnedNodes: hostPinnedNodes,
          projects: hostProjects,
          hiddenEmpty: group.hiddenEmptyCount,
          hasTopPinned: topHosts.contains(hostId)
        )
        let emptyGroup =
          made.bots.isEmpty && made.pinnedProjects.isEmpty && made.pinnedNodes.isEmpty && made.projects.isEmpty
        return only != .all && emptyGroup ? nil : made
      }
    }
    return content
  }

  /// Every project drawn, in either arrangement (Pinned, computer-pinned, and unpinned).
  var allProjects: [HomeProject] {
    pinnedProjects + (parts ? projects : groups.flatMap { $0.pinnedProjects + $0.projects })
  }

  /// Every top-level pinned session or task row (in top Pinned and under each computer).
  var allPinnedNodes: [HomeNode] {
    pinnedNodes + groups.flatMap(\.pinnedNodes)
  }
}
