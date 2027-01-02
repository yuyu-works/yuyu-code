import SwiftUI
import YuyuKit

/// What a Bot does now, as its row says it: a word in front when there is one to say, then the
/// thing it is about.
struct HomeBotLine: Identifiable, Equatable {
  enum State: Equatable { case waits, runs, done, paused, quiet }

  let item: HostBot
  let running: HomeRunning.Bot
  var id: String { item.id }

  let preview: HomePreview<BotChat>
  let dispatch: HomeDispatch
  let waiting: Int
  let state: State
  let text: String
  /// The last activity time, shown when the row has no count or unread mark.
  let at: Double?

  @MainActor init(_ item: HostBot, running: HomeRunning.Bot, preview: HomePreview<BotChat>, dispatch: HomeDispatch) {
    var dispatch = dispatch
    dispatch.agents = dispatch.agents.map { $0?.isEmpty == false ? $0 : item.bot.agentId }
    self.dispatch = dispatch
    self.preview = preview
    self.item = item
    self.running = running
    let bot = item.bot
    let host = item.host
    let requests = host.requests(forBot: bot.id)
    let latest = requests.filter { $0.endedAt != nil }.max { ($0.endedAt ?? 0) < ($1.endedAt ?? 0) }
    at = bot.lastActivityAt ?? running.projectWork?.updatedAt ?? latest?.endedAt
    waiting = max(
      preview.waiting + dispatch.waiting, bot.needsYouCount, bot.status == .needsYou ? 1 : 0,
      host.waitingBotWorkCount(for: bot.id))
    if waiting > 0 {
      state = .waits
      text = requests.first { $0.status == .waitingUser }?.title ?? Self.chatTitle(bot, host) ?? bot.description
    } else if bot.paused {
      state = .paused
      text = bot.description
    } else if running.isWorking {
      state = .runs
      text =
        running.projectWork?.title ?? requests.first { $0.status == .running }?.title
        ?? Self.chatTitle(bot, host) ?? bot.description
    } else if bot.unread {
      state = .done
      text = Self.said(latest) ?? Self.chatTitle(bot, host) ?? bot.description
    } else {
      state = .quiet
      text = Self.said(latest) ?? bot.description
    }
  }

  private static func said(_ request: BotRequest?) -> String? {
    guard let request else { return nil }
    let summary = request.shownSummary?.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
    return ReplyAccessibilityText.plain(summary.isEmpty ? request.title : summary)
  }

  /// The main chat's own title, once it has one.
  @MainActor private static func chatTitle(_ bot: BotView, _ host: HostModel) -> String? {
    if let chat = bot.defaultChat {
      let summaryTitle = (chat.sessionId ?? bot.mainSessionId).flatMap { host.summary($0)?.title }
      if let manual = chat.resolvedTitle(summaryTitle: summaryTitle, isDefault: true) { return manual }
      if let summary = summaryTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
        return summary
      }
    }
    return bot.mainSessionId
      .flatMap { host.summary($0)?.title?.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 }
  }
}

extension HostBot {
  /// A board snapshot can outlive a pairing or the Bot it showed.
  @MainActor func currentHomeBot(in app: AppModel) -> BotView? {
    guard app.host(host.id) === host, !host.wasRemoved, let current = host.bot(bot.id),
      current.createdAt == bot.createdAt
    else { return nil }
    return current
  }
}

extension BotView {
  /// Where Home keeps whether its chats are open under it.
  func chatsFoldKey(on hostId: String) -> String { "bot:\(hostId)/\(id)" }
}

/// Tapping a Bot reveals its chats, with its main chat first.
struct HomeBotRow: View {
  let line: HomeBotLine
  let open: Bool
  let toggle: () -> Void
  private var item: HostBot { line.item }
  /// In the flat list, the computer it lives on.
  var place: String?
  var selected = false
  var drag: HomeRowDrag? = nil
  @Environment(AppModel.self) private var app
  @Environment(\.tabletWorkbench) private var tabletWorkbench
  @State private var starting = false

  private var bot: BotView { item.bot }
  private var host: HostModel { item.host }

  var body: some View {
    let chats = bot.openChatCount
    let activity =
      line.running.total == 0 && line.state == .runs
      ? HomeCardStatus.joined([Text("Working"), Text(verbatim: line.text)])
      : HomeCardStatus.activity(running: line.running.total, waiting: line.waiting)
    let detail = HomeCardStatus.joined([activity, Text("\(chats) chats total", tableName: "Yuyu")])
    Button {
      guard item.currentHomeBot(in: app) != nil else { return }
      if chats > 0 || line.dispatch.count > 0 {
        toggle()
      } else {
        app.open(BotRef(hostId: host.id, botId: bot.id))
      }
    } label: {
      HomeBotTitle(
        name: bot.name, agentId: bot.agentId, detail: detail, activity: activity, open: open, computer: place
      ) {
        face(line.state)
      }
      .padding(.leading, 12)
    }
    .buttonStyle(HomeTitlePressStyle(open: open))
    .accessibilityElement(children: .combine)
    .accessibilityValue(Text("Assistant", tableName: "Yuyu"), isEnabled: item.isPersonal)
    .accessibilityHint(open ? Text("Double-tap to collapse") : Text("Double-tap to expand"))
    .accessibilityAction(named: Text("Main chat")) { app.open(BotRef(hostId: host.id, botId: bot.id)) }
    .homeRowAdd(
      Text("Start a new chat in \(bot.name)", tableName: "Yuyu"),
      enabled: canStartChat, action: startChat
    )
    .homeTitleSurface(selected: selected, dim: host.isOffline, open: open)
    .homeCardPreview(enabled: !open && drag == nil)
    .homeCardInsets(bottom: open ? 0 : 8)
    .homeRowInteraction(
      drag: drag,
      uiMenu: { HomeContextMenus.botMenu(item: item, starting: starting, newChat: startChat, app: app) },
      swiftUIMenu: { HomeBotMenu(item: item, starting: starting, newChat: startChat) }
    )
    .swipeActions(edge: .leading) {
      if host.state.isConnected && bot.unread {
        HomeSwipeButton(.read) {
          host.markBotSeen(bot.id)
        }
      }
    }
  }

  private var canStartChat: Bool {
    !starting && host.state.isConnected && item.currentHomeBot(in: app) != nil
  }

  private func startChat() {
    guard canStartChat else { return }
    starting = true
    let selection = tabletWorkbench?.chatSelection.capture()
    let nextTap = ContinuousClock.now + .milliseconds(400)
    Task {
      defer { starting = false }
      guard host.state.isConnected, item.currentHomeBot(in: app) != nil else { return }
      await item.startNewChat(in: app, isCurrent: selection)
      // A fast computer can reply between the taps of a double-tap.
      try? await Task.sleep(until: nextTap, clock: .continuous)
    }
  }

  private func face(_ state: HomeBotLine.State) -> some View {
    BotAvatarView(
      avatar: bot.avatar, size: 42,
      status: state == .waits ? .needsYou : state == .runs ? .running : state == .paused ? .paused : .idle,
      unread: bot.unread, isPrivate: bot.isPrivate, offline: host.isOffline, host: host, botId: bot.id,
      fallbackName: bot.name, showStatusDot: false
    )
  }

}

/// A Bot's long press: start something, look at it, then what changes it.
struct HomeBotMenu: View {
  let item: HostBot
  let starting: Bool
  let newChat: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let bot = item.bot
    let host = item.host
    let live = host.state.isConnected && item.currentHomeBot(in: app) != nil
    Section {
      Button(action: newChat) {
        Label("New chat", image: .newSession)
      }
      .disabled(!live || starting)
      Button {
        app.open(.botPanel(BotPanelRoute(hostId: host.id, botId: bot.id, tab: .tasks)))
      } label: {
        Label("Tasks", image: .plan)
      }
      Button {
        app.open(.botAbout(BotRef(hostId: host.id, botId: bot.id), chatSessionId: nil))
      } label: {
        Label(String(localized: "About Bot %@", defaultValue: "About \(bot.name)"), image: .info)
      }
    }
    Section {
      PinSystemMenuItem(target: PinPickerTarget(subject: .bot(host, bot)), disabled: !live)
      if !host.supportsSidebarPins && !item.isPersonal {
        Button {
          HomeBotOrder.lead(item, among: app.hosts)
        } label: {
          Label("Move to top", image: .arrowUp)
        }
      }
      if host.supportsPersonalAgent {
        let isPersonal = item.isPersonal
        Button {
          Task {
            do {
              _ = try await host.setPersonalBot(isPersonal ? nil : bot.id)
              app.toast = Toast(
                message: isPersonal
                  ? String(localized: "Personal Assistant role removed", table: "Yuyu")
                  : String(localized: "\(bot.name) is now your Personal Assistant", table: "Yuyu"),
                action: String(localized: "OK")
              ) {}
            } catch {
              host.actionError = host.words(for: error)
            }
          }
        } label: {
          Label {
            if isPersonal {
              Text("Remove Personal Assistant role", tableName: "Yuyu")
            } else {
              Text("Set as Personal Assistant", tableName: "Yuyu")
            }
          } icon: {
            Image(icon: isPersonal ? .star : .starFill)
          }
        }
        .disabled(!live)
      }
      FollowMenuItem(subject: .bot(hostId: host.id, botId: bot.id))
      if bot.unread {
        Button {
          host.markBotSeen(bot.id)
        } label: {
          Label("Mark as read", image: .checkDouble)
        }
      }
      Button {
        host.setBotPaused(bot.id, paused: !bot.paused)
      } label: {
        Label(bot.paused ? "Resume" : "Pause", image: bot.paused ? .play : .pause)
      }
      .disabled(!live)
    }
  }
}
