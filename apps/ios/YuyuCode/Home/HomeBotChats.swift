import SwiftUI
import YuyuKit

struct HomeBotChats: View {
  let item: HostBot
  let list: HomePreview<BotChat>
  let dispatch: HomeDispatch
  let workRunning: Int
  let foldKey: String
  let loader: HomeBotChatLoader
  let fold: (_ open: Bool, _ shortened: Bool?) -> Void
  let setEvery: (_ every: Bool) -> Void
  let collapseToNormal: () -> Void
  let showWork: () -> Void
  let actions: BotChatActions
  let showAll: () -> Void
  let selected: (BotChat) -> Bool
  @Environment(AppModel.self) private var app

  var body: some View {
    let length = app.folds.length(for: foldKey)
    let shown = list.shown(length)
    let total = max(item.bot.openChatCount, list.total)
    ForEach(shown) { chat in
      HomeBotChatRow(
        item: item, chat: chat, main: chat.id == item.bot.defaultChat?.id, selected: selected(chat), actions: actions
      )
      .transition(.identity).zIndex(-1).homeListRow()
    }
    HomeMoreTail(
      preview: list,
      length: length,
      allLabel: Text("All \(total) chats", tableName: "Yuyu"),
      dim: item.host.isOffline,
      visibleCells: shown.count,
      loading: loader.isLoading(item.id),
      expand: { expandChats(length: length, shownCount: shown.count) },
      collapse: collapseToNormal,
      toggleShort: { fold(true, length != .shortened) },
      openAll: showAll
    )
    if dispatch.count > 0 {
      HomeDispatchLine(dispatch: dispatch, workRunning: workRunning, dim: item.host.isOffline, open: showWork)
    }
  }

  private func expandChats(length: HomeListLength, shownCount: Int) {
    let hasHiddenLoaded = length != .every && shownCount < list.order.count
    let hasUnloaded = item.bot.chatCursor(archived: false) != nil || list.unloadedCount > 0
    if hasHiddenLoaded {
      setEvery(true)
      if item.host.state.isConnected && hasUnloaded {
        loader.loadAll(for: item, app: app)
      }
    } else if hasUnloaded {
      if !item.host.state.isConnected {
        app.toast = Toast(message: String(localized: "This computer is offline."), action: String(localized: "OK")) {}
      } else {
        setEvery(true)
        loader.loadAll(for: item, app: app)
      }
    } else {
      setEvery(true)
    }
  }
}

/// One of a Bot's chats, under it.
struct HomeBotChatRow: View {
  let item: HostBot
  let chat: BotChat
  let main: Bool
  let selected: Bool
  let actions: BotChatActions
  @Environment(AppModel.self) private var app

  var body: some View {
    let target = BotChatTarget(item: item, chat: chat)
    Button {
      guard item.currentHomeBot(in: app) != nil else { return }
      if main {
        app.open(BotRef(hostId: item.host.id, botId: item.bot.id))
      } else {
        app.open(.botChat(BotChatRoute(hostId: item.host.id, botId: item.bot.id, chatId: chat.id)))
      }
    } label: {
      let summary = chat.sessionId.flatMap { item.host.summary($0) }
      let status = HomeCardStatus(chat: chat, summary: summary, live: item.host.state.isConnected)
      HomeCard(
        mark: chat.homeMark(in: item.bot, summary: summary),
        title: main ? Text("Main chat") : Text(verbatim: chat.shownTitle(in: item.bot, on: item.host)),
        detail: status.line(), end: status.end, unread: status.unread, selected: selected, dim: item.host.isOffline)
    }
    .buttonStyle(HomeCardPressStyle())
    .accessibilityElement(children: .combine)
    .modifier(BotChatRowActions(target: target, actions: actions))
    .homeCardInsets()
  }
}

struct BotChatRowActions: ViewModifier {
  let target: BotChatTarget
  let actions: BotChatActions
  @Environment(AppModel.self) private var app

  private var canAct: Bool {
    !actions.busy && target.item.currentHomeBot(in: app) != nil
      && target.current?.chat.createdAt == target.chat.createdAt
  }

  func body(content: Content) -> some View {
    content
      .homeCardPreview()
      .contextMenu { commands }
      .accessibilityActions { commands }
      .swipeActions(edge: .trailing) {
        if target.canRemove && target.host.state.isConnected && canAct {
          if !target.chat.archived { HomeSwipeButton(.archive) { actions.remove(target, permanently: false, in: app) } }
          HomeSwipeButton(.delete) { actions.deleting = target }
        }
      }
      .swipeActions(edge: .leading) {
        if let id = target.chat.sessionId, !id.isEmpty, target.host.state.isConnected, canAct {
          let unread = target.host.summary(id)?.attention == .unread
          HomeSwipeButton(unread ? .read : .unread) { target.host.markUnread(id, !unread) }
        }
      }
  }

  @ViewBuilder private var commands: some View {
    let items = actions.items(for: target, in: app)
    ForEach(items.indices, id: \.self) { index in
      let item = items[index]
      if let icon = item.icon {
        let button = Button(role: item.danger ? .destructive : nil) {
          item.action()
        } label: {
          Label {
            Text(verbatim: item.name)
          } icon: {
            Image(icon: icon)
          }
        }
        .disabled(item.disabled)
        if item.danger {
          button.destructiveMenuIcon()
        } else {
          button
        }
      } else {
        Divider()
      }
    }
  }
}

extension BotChat {
  var icon: ImageResource {
    guard kind == .channel, let key = channel?.channelKey else { return .chat }
    return BotChannelBrand(key: key)?.icon ?? .message
  }

  func shownTitle(in bot: BotView, on host: HostModel) -> String {
    let title = BotDisplay.chatTitle(self, bot: bot, on: host)
    guard let key = channel?.channelKey, let channel = host.botChannels.first(where: { $0.channelKey == key })
    else { return title }
    let place = channel.shownTitle(locale: WorkflowLocale.code)
    return title.localizedCaseInsensitiveContains(place) ? title : "\(place) · \(title)"
  }
}
