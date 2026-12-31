import SwiftUI
import YuyuKit

extension BotChatList {
  @MainActor init(_ bot: BotView, on host: HostModel) {
    // Keep the shared list's priorities and the computer's order for waiting and running chats.
    // Only the timestamps used to rank recent chats change, never the summaries in the host cache.
    var bySession: [String: BotChat] = [:]
    for chat in bot.allChats where !chat.archived {
      if let id = chat.sessionId { bySession[id] = chat }
    }
    self.init(bot) { id in
      guard var summary = host.summary(id) else { return nil }
      if let chat = bySession[id] { summary.updatedAt = chat.activityTimestamp(summary: summary) }
      return summary
    }
  }
}

/// The dot of a chat with something new.
private struct BotChatDot: View {
  var body: some View {
    Circle().fill(Palette.control).frame(width: 8, height: 8).padding(.trailing, 4)
      .accessibilityLabel("Something new")
  }
}

/// The menu at a Bot chat's chats button.
@MainActor enum BotChatsMenu {
  static func items(
    _ bot: BotView, list: BotChatList, on host: HostModel, current: String, pick: @escaping (String) -> Void,
    new: @escaping @MainActor () -> Void, show: @escaping (BotChatsPage) -> Void,
    this: [PopItem], creating: Bool = false
  ) -> [PopItem] {
    var items: [PopItem] = [
      .row(String(localized: "New chat"), icon: .newSession, disabled: creating || !host.botsLoadedLive, action: new),
      .line,
    ]
    let listed = list.menu(current: current)
    for chat in listed {
      items.append(row(chat, isMain: chat.id == list.mainId, bot: bot, on: host, current: current, pick: pick))
    }
    let count = bot.openChatCount
    let away = bot.archivedChatCount
    let archived = count < HomeTreeSessionLimiter.defaultMaxShown && away > 0
    let name = archived ? String(localized: "Archived \(away)", table: "Yuyu") : String(localized: "All \(count)")
    let shown = Set(listed.map(\.id))
    let hidden = list.chats.compactMap { chat in
      shown.contains(chat.id) ? nil : chat.sessionId.flatMap { host.summary($0) }
    }
    let waits = hidden.contains(where: OverviewRunningNowLogic.sessionWaits)
    let drawer = PopItem.row(
      name, icon: archived ? .archiveBox : .more,
      value: waits ? String(localized: "Needs you") : nil, tone: waits ? Palette.att : Palette.ink3
    ) {
      show(archived ? .archived : .chats)
    }
    if !waits && hidden.contains(where: { $0.attention == .unread }) {
      items.append(drawer.tail(BotChatDot()))
    } else {
      items.append(drawer.tail(Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint)))
    }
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
    let name = chat.shownTitle(in: bot, on: host)
    let warm = summary.map(OverviewRunningNowLogic.sessionWaits) == true
    let unread = summary?.attention == .unread && !on
    let working = summary.map(OverviewRunningNowLogic.sessionWorks) == true
    // One mark at the end, for what matters most: it waits, it works, it has something new, else when.
    let at = chat.activityTimestamp(summary: summary)
    let time =
      isMain || warm || working || unread || on || !at.isFinite || at <= 0
      ? nil : RelativeTime.brief(host.clock.local(at))
    let item = PopItem.row(
      name, icon: isMain ? .home : chat.icon, value: warm ? String(localized: "Needs you") : time,
      tone: warm ? Palette.att : Palette.ink3, on: on
    ) {
      if !on { pick(id) }
    }
    if warm { return item }
    if working { return item.tail(DotMatrix(phase: .chase, size: 15, tint: Palette.fox)) }
    if unread { return item.tail(BotChatDot()) }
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

/// Tells the column beside a Bot's chat which chat is in front, again when another takes its place.
struct ShowsBotChat: ViewModifier {
  let chat: ShownBotChat

  @Environment(\.tabletWorkbench) private var tabletWorkbench
  @State private var inFront = false

  func body(content: Content) -> some View {
    content
      .onAppear {
        inFront = true
        tabletWorkbench?.show(chat)
      }
      .onChange(of: chat) { _, chat in
        if inFront { tabletWorkbench?.show(chat) }
      }
      .onDisappear { inFront = false }
  }
}

/// Closes in-session find whenever a Bot chat switches chats, Bots, computers, or leaves the screen.
private struct BotChatFindLifecycleModifier: ViewModifier {
  let host: HostModel
  let sessionId: String?

  @Environment(AppModel.self) private var app
  @State private var lifecycle = BotChatFindLifecycle()

  private var activeTarget: RunningNowSessionKey? {
    guard let sessionId, !sessionId.isEmpty else { return nil }
    return RunningNowSessionKey(hostId: host.id, sessionId: sessionId)
  }

  func body(content: Content) -> some View {
    content
      .onAppear {
        closeFind(on: lifecycle.update(hostId: host.id, sessionId: sessionId))
      }
      .onChange(of: activeTarget, initial: true) { _, next in
        closeFind(on: lifecycle.update(hostId: next?.hostId ?? host.id, sessionId: next?.sessionId))
      }
      .onDisappear {
        closeFind(on: lifecycle.leave())
      }
  }

  private func closeFind(on target: RunningNowSessionKey?) {
    guard let target else { return }
    let targetHost = target.hostId == host.id ? host : app.host(target.hostId)
    targetHost?.session(target.sessionId).finding = false
  }
}

extension View {
  func trackBotChatFindLifecycle(host: HostModel, sessionId: String?) -> some View {
    modifier(BotChatFindLifecycleModifier(host: host, sessionId: sessionId))
  }
}
