import SwiftUI
import YuyuKit

struct HomeBotChats: View {
  let item: HostBot
  let list: HomePreview<BotChat>
  let dispatch: HomeDispatch
  let workRunning: Int
  let foldKey: String
  let loader: HomeBotChatLoader
  let drag: HomeDragState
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
    let mainId = item.bot.defaultChat?.id
    let scope = "botchat:\(item.id)"
    let baseShown = list.shown(length)
    let shown = drag.ordered(baseShown, scope: scope, id: \.id)
    let movableCount = baseShown.count { $0.id != mainId }
    let canDragScope = app.homeOnly == .all && !app.isSample && movableCount > 1
    let total = max(item.bot.openChatCount, list.total)
    let movableChats = baseShown.filter { $0.id != mainId }
    ForEach(shown) { chat in
      let isMain = chat.id == mainId
      let movableIdx = isMain ? nil : movableChats.firstIndex(where: { $0.id == chat.id })
      let upAction: (() -> Void)? =
        if canDragScope, let idx = movableIdx, idx > 0 {
          {
            let prev = idx >= 2 ? movableChats[idx - 2].id : mainId
            let next = movableChats[idx - 1].id
            commitChatOrder(moved: chat.id, prev: prev, next: next)
          }
        } else { nil }
      let downAction: (() -> Void)? =
        if canDragScope, let idx = movableIdx, idx + 1 < movableChats.count {
          {
            let prev = movableChats[idx + 1].id
            let next = idx + 2 < movableChats.count ? movableChats[idx + 2].id : nil
            commitChatOrder(moved: chat.id, prev: prev, next: next)
          }
        } else { nil }
      let rowDrag = HomeRowDrag(
        scope: scope,
        id: chat.id,
        enabled: canDragScope && !isMain,
        previewCornerRadius: 18,
        previewInsets: UIEdgeInsets(top: 0, left: 12, bottom: 0, right: 12),
        moveUp: upAction,
        moveDown: downAction,
        onStart: {
          drag.begin(scope: scope, id: chat.id, ids: shown.map(\.id), hostId: nil)
        },
        onEnd: { isForegroundActive in
          drag.end(scope: scope, id: chat.id, isForegroundActive: isForegroundActive) { moved, finalOrder in
            commitChatOrder(moved: moved, finalOrder: finalOrder)
          }
        },
        onReorder: { source in
          guard !isMain else { return }
          drag.hover(scope: scope, source: source, over: chat.id, currentIds: baseShown.map(\.id))
        }
      )
      HomeBotChatRow(
        item: item, chat: chat, main: isMain, selected: selected(chat), actions: actions, drag: rowDrag
      )
      .opacity(drag.isDragging(chat.id, in: scope) ? 0.55 : 1)
      .transition(.identity).zIndex(-1).homeListRow()

      // Reserve the card gap outside the swipe cell so iOS centers swipe actions and their hit areas on the card.
      Color.clear.frame(height: 8)
        .allowsHitTesting(false).selectionDisabled().accessibilityHidden(true)
        .transition(.identity).zIndex(-1)
        .homeListRow()
    }
    HomeMoreTail(
      preview: list,
      length: length,
      allLabel: Text("All \(total) chats", tableName: "Yuyu"),
      dim: item.host.isOffline,
      visibleCells: shown.count * 2,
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

  private func commitChatOrder(moved: String, finalOrder: [String]) {
    commitChatOrder(moved: moved, prev: nil, next: nil, finalOrder: finalOrder)
  }

  private func commitChatOrder(moved: String, prev: String?, next: String?, finalOrder: [String]? = nil) {
    guard let latestBot = item.currentHomeBot(in: app) else { return }
    let host = item.host
    let baseList = BotChatList(latestBot, on: host)
    let before = app.botChatOrders.order(hostId: host.id, botId: latestBot.id)
    let listed = BotChatOrdering.baseChatsForMove(
      latest: baseList.chats,
      screenOrder: list.every.map(\.id),
      mainId: baseList.mainId,
      before: before,
      id: \.id,
      createdAt: \.createdAt,
      activityAt: { chat in
        let summary = chat.sessionId.flatMap { host.summary($0) }
        return chat.activityTimestamp(summary: summary)
      }
    )
    let anchors: (prev: String?, next: String?)
    if let finalOrder {
      guard
        let resolved = HomeReorder.resolveDropAnchors(
          finalOrder: finalOrder, moved: moved, latestIds: listed.map(\.id))
      else { return }
      anchors = resolved
    } else {
      anchors = (prev: prev, next: next)
    }
    guard
      let target = BotChatOrdering.targetForDrop(
        listed: listed, mainId: baseList.mainId, moved: moved, prev: anchors.prev, next: anchors.next, chatId: \.id),
      let updated = BotChatOrdering.move(
        listed: listed, id: moved, target: target, before: before, chatId: \.id, createdAt: \.createdAt),
      updated != before
    else { return }
    withAnimation(.snappy(duration: 0.2)) {
      app.botChatOrders.set(updated, hostId: host.id, botId: latestBot.id)
    }
  }

  private func expandChats(length: HomeListLength, shownCount: Int) {
    let hasUnloaded = item.bot.chatCursor(archived: false) != nil || list.unloadedCount > 0
    switch HomeBotExpandAction.resolve(
      showingAll: length == .every,
      shownCount: shownCount,
      loadedCount: list.order.count,
      hasUnloaded: hasUnloaded,
      connected: item.host.state.isConnected
    ) {
    case .showLoadedOnly:
      setEvery(true)
    case .showLoadedAndFetch:
      setEvery(true)
      loader.loadAll(for: item, app: app)
    case .fetchMore:
      setEvery(true)
      loader.loadAll(for: item, app: app)
    case .showOfflineNotice:
      app.toast = Toast(message: String(localized: "This computer is offline."), action: String(localized: "OK")) {}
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
  var drag: HomeRowDrag? = nil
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
    .modifier(BotChatRowActions(target: target, actions: actions, externalContextMenu: drag != nil))
    .homeCardInsets(bottom: 0)
    .homeRowInteraction(
      drag: drag,
      uiMenu: { HomeContextMenus.botChatMenu(target: target, actions: actions, app: app) },
      swiftUIMenu: { EmptyView() }
    )
  }
}

struct BotChatRowActions: ViewModifier {
  let target: BotChatTarget
  let actions: BotChatActions
  var externalContextMenu = false
  @Environment(AppModel.self) private var app

  private var canAct: Bool {
    !actions.busy && target.item.currentHomeBot(in: app) != nil
      && target.current?.chat.createdAt == target.chat.createdAt
  }

  func body(content: Content) -> some View {
    Group {
      if externalContextMenu {
        content
      } else {
        content
          .homeCardPreview()
          .contextMenu { commands }
      }
    }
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
