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
    case .waiting: node.needsYou
    case .running: HomeGroup(node) == .running
    case .unread: node.unseen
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

/// Home's list as it is drawn: the pinned sessions, then either one part for each computer with
/// its Bots and projects, or the Bots and the projects of all computers shown.
struct HomeContent: Equatable {
  struct Group: Identifiable, Equatable {
    let host: HostModel
    let bots: [HomeBotLine]
    let projects: [HomeProject]
    let hiddenEmpty: Int

    var id: String { host.id }

    static func == (a: Self, b: Self) -> Bool {
      a.host === b.host && a.bots == b.bots && a.projects == b.projects && a.hiddenEmpty == b.hiddenEmpty
    }

    @MainActor var waiting: Int {
      projects.reduce(0) { $0 + $1.treeWaitingCount } + bots.reduce(0) { $0 + $1.waiting }
    }
    @MainActor var running: Int {
      projects.reduce(0) { $0 + $1.treeRunningCount } + bots.reduce(0) { $0 + $1.running.total }
    }
  }

  var runningCount = 0
  var activity: HomeActivity?
  var pinned: [HomeNode] = []
  var groups: [Group] = []
  /// Drawn as one list of Bots and one of projects: a single computer, or the flat list of all.
  var parts = true
  var bots: [HomeBotLine] { groups.flatMap(\.bots) }
  /// The projects of a flat list, which keeps an order of its own across computers.
  var projects: [HomeProject] = []

  var isEmpty: Bool {
    pinned.isEmpty && projects.isEmpty && groups.allSatisfy { $0.bots.isEmpty && $0.projects.isEmpty }
  }

  @MainActor static func build(
    _ app: AppModel, hosts: [HostModel], botOrder: String, limits: HomeLimits, previous: HomeContent
  ) -> HomeContent {
    let oldBots = Dictionary(previous.bots.map { ($0.id, $0.preview.order) }, uniquingKeysWith: { a, _ in a })
    let oldProjects = Dictionary(
      previous.allProjects.map { ($0.id, $0.preview?.order ?? []) }, uniquingKeysWith: { a, _ in a })
    let several = app.hosts.count > 1 && hosts.count > 1
    let snapshot = HomeProjectsSnapshot.build(
      hosts: hosts, several: several, layout: app.homeProjectLayout, sort: app.homeProjectSort,
      showEmpty: app.homeShowEmptyProjects && app.homeOnly == .all, flatOrder: app.homeFlatProjectOrder,
      shownBotIds: app.shownProjectBotIds)
    let (running, dispatch) = HomeRunning.build(in: app, snapshot: snapshot, hosts: hosts)
    let only = app.homeOnly
    let bots = HomeBotOrder.ordered(
      hosts.flatMap { host in host.bots.map { HostBot(host: host, bot: $0) } }, saved: botOrder
    )
    .map { item in
      let list = BotChatList(item.bot, on: item.host)
      let preview = HomePreview(
        list.chats.map { [$0] }, kind: .bot, limits: limits, previous: oldBots[item.id] ?? []
      ) { $0.homeItem(on: item.host) }
      return HomeBotLine(
        item, running: running.bots[item.id] ?? HomeRunning.Bot(), preview: preview,
        dispatch: dispatch[item.id] ?? HomeDispatch())
    }
    .filter(only.holds)

    func shownNode(_ node: HomeNode) -> HomeNode? {
      var copy = node
      copy.overviewRunning = running.nodes.contains(node.id)
      return only.holds(copy) ? copy : nil
    }

    /// The pinned sessions stand in a part of their own, and No project comes last.
    func rows(_ items: [HomeProject]) -> [HomeProject] {
      let shown = items.compactMap { item -> HomeProject? in
        let (total, nodes) = HomeProjectGrouping.preview(item.nodes, pinnedAt: \.pinnedAt, showing: shownNode)
        if nodes.isEmpty && ((item.project == nil && item.workflowHistory.isEmpty) || only != .all) { return nil }
        var project = HomeProject(host: item.host, project: item.project, nodes: nodes, sessionCount: total)
        project.workflowHistory = item.workflowHistory
        project.preview = HomePreview(
          project.blocks, kind: .project, limits: limits,
          previous: project.currentSessionSort == .activity ? oldProjects[item.id] ?? [] : []
        ) { $0.homeItem }
        return project
      }
      return shown.filter { $0.project != nil } + shown.filter { $0.project == nil }
    }

    var content = HomeContent()
    content.runningCount = running.total
    content.pinned = snapshot.allFlatEditableItems.flatMap(\.nodes)
      .compactMap { $0.pinnedAt != nil ? shownNode($0) : nil }
      .sorted { ($0.pinnedAt ?? 0, $0.id) < ($1.pinnedAt ?? 0, $1.id) }
    content.parts = !(several && app.homeProjectLayout == .computer)
    if content.parts {
      content.projects = rows(snapshot.flatItems)
      content.groups = hosts.map { host in
        Group(host: host, bots: bots.filter { $0.item.host === host }, projects: [], hiddenEmpty: 0)
      }
    } else {
      content.groups = snapshot.groups.compactMap { group in
        let made = Group(
          host: group.host, bots: bots.filter { $0.item.host === group.host }, projects: rows(group.items),
          hiddenEmpty: group.hiddenEmptyCount)
        return only != .all && made.bots.isEmpty && made.projects.isEmpty ? nil : made
      }
    }
    return content
  }

  /// Every project drawn, in either arrangement.
  var allProjects: [HomeProject] { parts ? projects : groups.flatMap(\.projects) }
}
