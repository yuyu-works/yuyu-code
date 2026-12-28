import SwiftUI
import YuyuKit

extension BotChatList {
  @MainActor init(_ bot: BotView, on host: HostModel) {
    self.init(bot) { host.summary($0) }
  }
}

/// The menu at a Bot chat's chats button.
@MainActor enum BotChatsMenu {
  static func items(
    _ bot: BotView, list: BotChatList, on host: HostModel, current: String, pick: @escaping (String) -> Void,
    new: @escaping @MainActor () -> Void, show: @escaping (BotChatsPage) -> Void, this: [PopItem]
  ) -> [PopItem] {
    var items: [PopItem] = [
      .row(String(localized: "New chat"), icon: .newSession, disabled: !host.state.isConnected, action: new),
      .line,
    ]
    for chat in list.menu(current: current) {
      items.append(row(chat, isMain: chat.id == list.mainId, bot: bot, on: host, current: current, pick: pick))
    }
    let count = list.chats.count
    let away = bot.chats?.count { $0.archived } ?? 0
    let archived = count < HomeTreeSessionLimiter.defaultMaxShown && away > 0
    let name = archived ? String(localized: "Archived \(away)", table: "Yuyu") : String(localized: "All \(count)")
    let drawer = PopItem.row(name, icon: archived ? .archiveBox : .more) {
      show(archived ? .archived : .chats)
    }
    items.append(drawer.tail(Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint)))
    if !this.isEmpty {
      items.append(.line)
      items.append(.more(String(localized: "This chat"), icon: .edit, this))
    }
    return items
  }

  private static func row(
    _ chat: BotChat, isMain: Bool, bot: BotView, on host: HostModel, current: String,
    pick: @escaping (String) -> Void
  ) -> PopItem {
    let id = chat.id
    let summary = chat.sessionId.flatMap { host.summary($0) }
    let on = id == current
    let name = isMain ? String(localized: "Main chat") : chat.shownTitle(in: bot, on: host)
    let warm = summary.map(OverviewRunningNowLogic.sessionWaits) == true
    let unread = summary?.attention == .unread && !on
    let working = summary.map(OverviewRunningNowLogic.sessionWorks) == true
    // One mark at the end, for what matters most: it waits, it works, it has something new, else when.
    let at = summary?.updatedAt ?? chat.updatedAt
    let time = isMain || warm || working || unread || on || at <= 0 ? nil : RelativeTime.brief(at)
    let agent = (summary?.agentId).flatMap { $0.isEmpty ? nil : $0 } ?? bot.agentId
    let mark = Group {
      if !agent.isEmpty {
        AgentMark(agent, size: 18)
      } else {
        Image(icon: .chat).font(Typography.icon(18))
      }
    }
    let item = PopItem.row(
      name, art: mark, value: warm ? String(localized: "Needs you") : time,
      tone: warm ? Palette.att : Palette.ink3, on: on
    ) {
      if !on { pick(id) }
    }
    if warm { return item }
    if working { return item.tail(DotMatrix(phase: .chase, size: 15, tint: Palette.fox)) }
    if unread { return item.tail(Circle().fill(Palette.control).frame(width: 8, height: 8).padding(.trailing, 4)) }
    return item
  }
}

/// What came in from outside while the Bot was paused, and was turned away.
struct BotPausedCallsDrawer: View {
  let bot: BotView

  var body: some View {
    let calls = bot.pausedCalls ?? []
    VStack(spacing: 0) {
      DrawerBar(title: Text("Turned away while paused"))
      if calls.isEmpty {
        ContentUnavailableView("Nothing was turned away", image: .pause)
      } else {
        Form {
          Section {
            ForEach(calls) { call in
              HStack(alignment: .top, spacing: 12) {
                Image(icon: call.source == .webhook ? .webhook : .chat)
                  .font(Typography.icon(19)).foregroundStyle(Palette.iconInk).frame(width: 20, height: 20)
                BotRowText(
                  Text(
                    verbatim: call.chatTitle.map { $0.isEmpty ? call.title : "\(call.title) · \($0)" } ?? call.title),
                  note: call.text.isEmpty ? nil : Text(verbatim: call.text))
                Spacer(minLength: 8)
                Text(verbatim: BotV2Labels.shortRowTime(call.at))
                  .font(Typography.facts).foregroundStyle(Palette.ink3).fixedSize()
              }
            }
          }
        }
        .deskForm()
      }
    }
    .drawerHeight(.half(420, tall: 720))
  }
}

/// A channel's own mark on its colour (`.chn`), for the services whose mark the app has.
struct BotChannelMark: View {
  let key: String
  var size: CGFloat = 30

  var body: some View {
    let brand = BotChannelBrand(key: key)
    Image(icon: brand?.icon ?? .chat)
      .font(.system(size: size * 0.6))
      .foregroundStyle(brand == nil ? Palette.iconInk : .white)
      .frame(width: size, height: size)
      .background(brand?.ground ?? Palette.subtle, in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
      .accessibilityHidden(true)
  }
}

/// The mark and colour of a channel Kettu knows by name.
struct BotChannelBrand {
  let icon: ImageResource
  let ground: Color

  init?(key: String) {
    let key = key.lowercased()
    if key.contains("telegram") {
      icon = .telegram
      ground = Color(hex: 0x2AA1DA)
    } else if key.contains("discord") {
      icon = .discord
      ground = Color(hex: 0x5865F2)
    } else if key.contains("github") {
      icon = .github
      ground = Color(light: 0x24292F, dark: 0x3A4048)
    } else if key.contains("wechat") || key.contains("weixin") {
      icon = .wechat
      ground = Color(hex: 0x17B15E)
    } else if key.contains("slack") {
      icon = .slack
      ground = Color(hex: 0x4A154B)
    } else {
      return nil
    }
  }
}
