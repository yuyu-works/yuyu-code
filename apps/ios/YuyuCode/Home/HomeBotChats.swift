import SwiftUI
import YuyuKit

struct HomeBotChats: View {
  let item: HostBot
  let list: HomePreview<BotChat>
  let dispatch: HomeDispatch
  let workRunning: Int
  let showWork: () -> Void
  let shortened: Bool
  let toggle: () -> Void
  let actions: BotChatActions
  let showAll: () -> Void
  let selected: (BotChat) -> Bool

  var body: some View {
    let shown = list.shown(shortened: shortened)
    ForEach(shown) { chat in
      HomeBotChatRow(
        item: item, chat: chat, main: chat.id == item.bot.defaultChat?.id, selected: selected(chat), actions: actions
      )
      .transition(.identity).plainRow()
    }
    HomePreviewTail(
      preview: list, title: Text("All \(list.rows.count) chats", tableName: "Yuyu"), shortened: shortened,
      dim: item.host.isOffline, dispatch: dispatch, workRunning: workRunning,
      agent: { chat in
        let id = chat.sessionId.flatMap { item.host.summary($0)?.agentId }
        return id?.isEmpty == false ? id : item.bot.agentId
      },
      name: { $0.shownTitle(in: item.bot, on: item.host) }, toggle: toggle,
      open: list.stack(shortened: shortened) == nil ? showWork : showAll)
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
        detail: status.detail, end: status.end, unread: status.unread, selected: selected, dim: item.host.isOffline)
    }
    .buttonStyle(RowPressStyle())
    .accessibilityElement(children: .combine)
    .modifier(BotChatRowActions(target: target, actions: actions))
    .homeCardInsets()
  }
}

/// Home and the full list use the same title, channel and status.
struct BotChatRowLabel: View {
  let target: BotChatTarget
  let main: Bool
  var showsIcon = true
  var spacing: CGFloat = 9

  var body: some View {
    let chat = target.chat
    let host = target.host
    let summary = chat.sessionId.flatMap { host.summary($0) }
    HStack(spacing: spacing) {
      if showsIcon {
        Image(icon: main ? .home : chat.icon)
          .font(Typography.icon(17)).foregroundStyle(Palette.ink2).frame(width: 20)
      }
      Group {
        if main { Text("Main chat") } else { Text(verbatim: chat.shownTitle(in: target.bot, on: host)) }
      }
      .font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.ink).lineLimit(1)
      Spacer(minLength: 0)
      HomeRowEndView(end(summary))
    }
  }

  private func end(_ summary: SessionSummary?) -> HomeRowEnd {
    if let summary {
      if OverviewRunningNowLogic.sessionWaits(summary) { return .waits }
      if OverviewRunningNowLogic.sessionWorks(summary) {
        return .runs(live: target.host.state.isConnected, step: nil)
      }
      if summary.attention == .unread { return .unread }
    }
    let at = summary?.updatedAt ?? target.chat.updatedAt
    return at > 0 ? .time(RelativeTime.brief(at)) : .none
  }
}

struct BotChatRowActions: ViewModifier {
  let target: BotChatTarget
  let actions: BotChatActions
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    content
      .contextMenu { commands }
      .accessibilityActions { commands }
      .swipeActions(edge: .trailing) {
        if target.canRemove && target.host.state.isConnected && !actions.busy {
          HomeSwipeButton(.archive) { actions.remove(target, permanently: false, in: app) }
          HomeSwipeButton(.delete) { actions.deleting = target }
        }
      }
      .swipeActions(edge: .leading) {
        if let id = target.chat.sessionId, !id.isEmpty, target.host.state.isConnected, !actions.busy {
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
