import SwiftUI
import YuyuKit

// The work sessions a Bot has in a project, folded into a row of the Bot.

extension HomeRow {
  var host: HostModel? { nodes.first?.host }

  /// What the Bot's work sessions say of it, which names it while its computer is not paired.
  var botRef: BotSessionRef? { nodes.first?.session?.bot }

  /// Folding Home counts list cells back from the tail to the project heading.
  var homeCellCount: Int {
    if botId == nil { return nodes.count * 2 }
    return botRef == nil ? 0 : 2
  }

  /// The Bot's name as it is now, else as the sessions were told it.
  @MainActor func botName(in app: AppModel) -> Text {
    guard let host, let ref = botRef else { return Text(verbatim: "") }
    let name = app.resolveBot(for: ref, fallbackHost: host)?.bot.name ?? ref.botName
    return name.map { Text(verbatim: $0) } ?? Text("Bot")
  }

  var unread: [SessionSummary] { nodes.compactMap(\.session).filter { $0.attention == .unread } }

  /// The one state that matters most of all its sessions, else when the last was active.
  @MainActor var end: HomeRowEnd {
    if nodes.contains(where: \.needsYou) { return .waits }
    // A failure the user has seen stays on its own row, unless nothing came after it.
    for (index, node) in nodes.enumerated() {
      guard let summary = node.session, index == 0 || summary.attention != .none else { continue }
      switch RowEnding(summary) {
      case .limit?: return .failed(true)
      case .failed?: return .failed(false)
      default: continue
      }
    }
    if let running = nodes.first(where: { HomeGroup($0) == .running }) {
      return .runs(live: running.host.state.isConnected, step: nil)
    }
    if !unread.isEmpty { return .unread }
    return nodes.first.map { .time(RelativeTime.brief($0.host.clock.local($0.updatedAt))) } ?? .none
  }

  /// Its sessions that are done, which can be archived together: none that runs, waits or left
  /// something running, and none whose Bot still holds the work open.
  @MainActor func finished(in app: AppModel) -> [SessionSummary] {
    var cachedSnapshots: [BotHomeHostSnapshot]?
    func snapshots() -> [BotHomeHostSnapshot] {
      if let cachedSnapshots { return cachedSnapshots }
      let built = app.botHomeHostSnapshots()
      cachedSnapshots = built
      return built
    }
    return nodes.compactMap { node in
      guard let summary = node.session, summary.parentId == nil, summary.pinnedAt == nil, !node.needsYou, !node.running
      else { return nil }
      let under = [summary] + node.subagents + node.children.compactMap(\.session) + node.children.flatMap(\.subagents)
      guard !under.contains(where: { $0.stillRunning?.isActive == true }) else { return nil }
      let home = summary.bot.flatMap {
        app.pairedBotHomeHost(app.resolveBotHomeHost(for: $0, on: node.host.id, snapshotsProvider: snapshots))
      }
      let request = home?.botRequest(ofSession: summary.id)
      return request.map(\.status.isTerminal) ?? true ? summary : nil
    }
  }
}

/// A Bot's avatar where a session's agent has its mark, or the Bot symbol while its computer is
/// not paired.
struct BotWorkMark: View {
  let ref: BotSessionRef
  let host: HostModel
  var size: CGFloat = 20
  @Environment(AppModel.self) private var app

  var body: some View {
    if let found = app.resolveBot(for: ref, fallbackHost: host) {
      BotAvatarView(
        avatar: found.bot.avatar, size: size, host: found.host, botId: found.bot.id, fallbackName: found.bot.name,
        showStatusDot: false, quiet: true)
    } else {
      Image(icon: .bot).font(Typography.icon(size * 0.85)).foregroundStyle(Palette.ink3)
    }
  }
}

/// The stack opens a list, even if some sessions are already running.
struct HomeBotWorkRow: View {
  let row: HomeRow
  var selected = false
  var drag: HomeRowDrag? = nil
  let open: () -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.homeRowFill) private var rowFill

  var body: some View {
    if let host = row.host, let ref = row.botRef {
      let spaceBelow = HomeCardStack.pileDepth + 13
      let bot = app.resolveBot(for: ref, fallbackHost: host)?.bot
      let waiting = row.nodes.count(where: \.needsYou)
      let running = row.homeItem.running
      let activity = HomeCardStatus.activity(running: running, waiting: waiting)
      let total = Text("\(row.nodes.count) sessions total", tableName: "Yuyu")
      let end: HomeCardEnd =
        waiting > 0
        ? .waiting(waiting)
        : running > 0
          ? .running(live: host.state.isConnected) : row.unread.isEmpty ? .none : .unread
      HomeCardStack(
        mark: bot.map { .avatar($0.avatar) } ?? .agent(row.nodes.first?.session?.agentId), title: row.botName(in: app),
        detail: HomeCardStatus.joined([activity, total]), compactDetail: activity ?? total,
        end: end, dim: host.isOffline, selected: selected, open: open
      )
      .botWorkActions(row, on: host, open: nil, drag: drag)
      .homeCardPile(reserveSpace: false)
      .homeCardInsets(bottom: 0)
      .background(alignment: .bottom) {
        // Keep Home's fading rows covered behind the pile during a fold.
        rowFill.frame(height: spaceBelow).offset(y: spaceBelow).allowsHitTesting(false)
      }
      .homeListRow()

      // The pile moves with the face. Reserve its overhang and the gap outside the swipe cell
      // so the system centers both the action and its hit area on the face.
      Color.clear.frame(height: spaceBelow)
        .allowsHitTesting(false).selectionDisabled().accessibilityHidden(true)
        .plainRow()
    }
  }
}

extension View {
  /// The long press and the swipe of a Bot's folded row, on Home and on the project's page.
  func botWorkActions(_ row: HomeRow, on host: HostModel, open: Bool?, drag: HomeRowDrag? = nil) -> some View {
    modifier(BotWorkActionsModifier(row: row, host: host, open: open, drag: drag))
  }
}

private struct BotWorkActionsModifier: ViewModifier {
  let row: HomeRow
  let host: HostModel
  let open: Bool?
  let drag: HomeRowDrag?
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    Group {
      if open == true {
        content
      } else {
        content
          .accessibilityElement(children: .combine)
          .accessibilityHint(
            open.map { $0 ? Text("Double-tap to collapse") : Text("Double-tap to expand") } ?? Text("All sessions")
          )
      }
    }
    .homeCardPreview(enabled: drag == nil)
    .homeRowInteraction(
      drag: drag,
      uiMenu: { HomeContextMenus.botWorkMenu(row: row, host: host, app: app) },
      swiftUIMenu: { BotWorkMenu(row: row, host: host) }
    )
    .swipeActions(edge: .leading) {
      if host.state.isConnected && !row.unread.isEmpty {
        HomeSwipeButton(.read) {
          for summary in row.unread { host.markUnread(summary.id, false) }
        }
      }
    }
  }
}

/// The long press of a Bot's folded row: the Bot, then what is done to all its sessions here.
private struct BotWorkMenu: View {
  let row: HomeRow
  let host: HostModel
  @Environment(AppModel.self) private var app

  var body: some View {
    let live = host.state.isConnected
    if let ref = row.botRef, let found = app.resolveBot(for: ref, fallbackHost: host) {
      Section {
        Button {
          app.open(BotRef(hostId: found.host.id, botId: found.bot.id))
        } label: {
          Label("Open Bot chat", image: .bot)
        }
      }
    }
    Section {
      Button {
        for summary in row.unread { host.markUnread(summary.id, false) }
      } label: {
        Label("Mark all as read", image: .checkDouble)
      }
      .disabled(row.unread.isEmpty)
      let finished = row.finished(in: app)
      if !finished.isEmpty {
        Button {
          app.archive(host, finished)
        } label: {
          Label("Archive \(finished.count) finished", image: .archive)
        }
        .disabled(!live)
      }
    }
    // A computer that does not say where a session shows cannot move it either.
    let shown = row.nodes.compactMap(\.session).filter { $0.bot?.visibility == .project }.map(\.id)
    if !shown.isEmpty {
      Section {
        Button {
          app.keepWithBot(shown, on: host)
        } label: {
          Label("Move all back to Bot private", image: .lock)
        }
        .disabled(!live)
      }
    }
  }
}

extension AppModel {
  /// Archives several sessions of a computer at once, with one Undo for all (restoring any pins).
  func archive(_ host: HostModel, _ summaries: [SessionSummary]) {
    let items = summaries.map { ($0.id, $0.effectivePinScope) }
    for summary in summaries {
      host.archive(summary.id)
      if selection == SessionRef(hostId: host.id, sessionId: summary.id) { selection = nil }
    }
    toast = Toast(message: String(localized: "Archived \(summaries.count) sessions")) {
      for (id, pin) in items { host.unarchive(id, restorePin: pin) }
    }
  }

  /// Takes a Bot's work sessions out of their project, so they show with the Bot alone; Undo puts
  /// back those that moved.
  func keepWithBot(_ ids: [String], on host: HostModel) {
    Task {
      let moved = await host.showBotWork(ids, .botPrivate)
      guard !moved.isEmpty else { return }
      toast = Toast(message: String(localized: "Moved \(moved.count) sessions back to Bot private")) {
        Task { await host.showBotWork(moved, .project) }
      }
    }
  }
}

extension HostModel {
  /// Changes where Bot work sessions show and returns those that changed; a failure is said once.
  @discardableResult func showBotWork(_ ids: [String], _ visibility: BotWorkVisibility) async -> [String] {
    var moved: [String] = []
    var failure: (any Error)?
    for id in ids {
      do {
        try await client.setBotWorkVisibility(id, visibility)
        moved.append(id)
      } catch { failure = error }
    }
    if let failure { actionError = words(for: failure) }
    return moved
  }
}
