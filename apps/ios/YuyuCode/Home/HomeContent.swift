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

  @MainActor func holds(_ item: HostBot) -> Bool {
    switch self {
    case .all: true
    case .waiting: HomeBotLine(item).state == .waits
    case .running: HomeBotLine(item).state == .runs
    case .unread: item.bot.unread
    }
  }
}

/// Home's list as it is drawn: the pinned sessions, then either one part for each computer with
/// its Bots and projects, or the Bots and the projects of all computers shown.
struct HomeContent: Equatable {
  struct Group: Identifiable, Equatable {
    let host: HostModel
    let bots: [HostBot]
    let projects: [HomeProject]
    let hiddenEmpty: Int

    var id: String { host.id }

    static func == (a: Self, b: Self) -> Bool {
      a.host === b.host && a.bots == b.bots && a.projects == b.projects && a.hiddenEmpty == b.hiddenEmpty
    }

    @MainActor var waiting: Int {
      projects.reduce(0) { $0 + $1.treeWaitingCount } + bots.count { HomeBotLine($0).state == .waits }
    }
    @MainActor var running: Int {
      projects.reduce(0) { $0 + $1.treeRunningCount } + bots.count { HomeBotLine($0).state == .runs }
    }
  }

  var pinned: [HomeNode] = []
  var expandedChats: [String: BotChatList] = [:]
  var groups: [Group] = []
  /// Drawn as one list of Bots and one of projects: a single computer, or the flat list of all.
  var parts = true
  var bots: [HostBot] { groups.flatMap(\.bots) }
  /// The projects of a flat list, which keeps an order of its own across computers.
  var projects: [HomeProject] = []

  var isEmpty: Bool {
    pinned.isEmpty && projects.isEmpty && groups.allSatisfy { $0.bots.isEmpty && $0.projects.isEmpty }
  }

  @MainActor static func build(_ app: AppModel, hosts: [HostModel], botOrder: String) -> HomeContent {
    let several = app.hosts.count > 1 && hosts.count > 1
    let snapshot = HomeProjectsSnapshot.build(
      hosts: hosts, several: several, layout: app.homeProjectLayout, sort: app.homeProjectSort,
      showEmpty: app.homeShowEmptyProjects && app.homeOnly == .all, flatOrder: app.homeFlatProjectOrder,
      shownBotIds: app.shownProjectBotIds)
    let only = app.homeOnly
    let bots = HomeBotOrder.ordered(
      hosts.flatMap { host in host.bots.map { HostBot(host: host, bot: $0) } }, saved: botOrder
    )
    .filter(only.holds)

    /// The pinned sessions stand in a part of their own, and No project comes last.
    func rows(_ items: [HomeProject]) -> [HomeProject] {
      let shown = items.compactMap { item -> HomeProject? in
        let nodes = item.nodes.filter { $0.pinnedAt == nil && only.holds($0) }
        if nodes.isEmpty && (item.project == nil || only != .all) { return nil }
        return HomeProject(host: item.host, project: item.project, nodes: nodes)
      }
      return shown.filter { $0.project != nil } + shown.filter { $0.project == nil }
    }

    var content = HomeContent()
    content.pinned = snapshot.allFlatEditableItems.flatMap(\.nodes)
      .filter { $0.pinnedAt != nil && only.holds($0) }
      .sorted { ($0.pinnedAt ?? 0, $0.id) < ($1.pinnedAt ?? 0, $1.id) }
    content.parts = !(several && app.homeProjectLayout == .computer)
    if content.parts {
      content.projects = rows(snapshot.flatItems)
      content.groups = hosts.map { host in
        Group(host: host, bots: bots.filter { $0.host === host }, projects: [], hiddenEmpty: 0)
      }
    } else {
      content.groups = snapshot.groups.compactMap { group in
        let made = Group(
          host: group.host, bots: bots.filter { $0.host === group.host }, projects: rows(group.items),
          hiddenEmpty: group.hiddenEmptyCount)
        return only != .all && made.bots.isEmpty && made.projects.isEmpty ? nil : made
      }
    }
    // Keep summary reads inside HomeBoard so scrolling and covering Home also defer chat moves.
    for item in content.bots {
      guard content.parts || app.folds.isOpen(key: homeHostFoldKey(item.host.id), defaultOpen: true),
        app.folds.isOpen(key: item.bot.chatsFoldKey(on: item.host.id), defaultOpen: false)
      else { continue }
      content.expandedChats[item.id] = BotChatList(item.bot, on: item.host)
    }
    return content
  }

  /// Every project drawn, in either arrangement.
  var allProjects: [HomeProject] { parts ? projects : groups.flatMap(\.projects) }
}
