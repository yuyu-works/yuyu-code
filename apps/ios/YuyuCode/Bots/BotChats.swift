import SwiftUI
import YuyuKit

/// Home keeps the host's order within each group. The menu starts with the most recently used.
struct BotChatList: Equatable {
  let mainId: String?
  let chats: [BotChat]

  init(_ bot: BotView, on host: HostModel, recentFirst: Bool = false) {
    let mainId = bot.defaultChat?.id
    var main: [BotChat] = []
    var active: [BotChat] = []
    var other: [BotChat] = []
    for chat in bot.allChats where !chat.archived {
      if chat.id == mainId {
        main.append(chat)
      } else if let summary = chat.sessionId.flatMap({ host.summary($0) }), summary.working || summary.waits {
        active.append(chat)
      } else {
        other.append(chat)
      }
    }
    if recentFirst {
      active.sort { $0.updatedAt > $1.updatedAt }
      other.sort { $0.updatedAt > $1.updatedAt }
    }
    self.mainId = mainId
    chats = main + active + other
  }
}

/// The menu at a Bot chat's chats button.
@MainActor enum BotChatsMenu {
  static func items(
    _ bot: BotView, list: BotChatList, on host: HostModel, current: String, pick: @escaping (String) -> Void,
    new: @escaping @MainActor () -> Void, archived: @escaping @MainActor () -> Void, this: [PopItem]
  ) -> [PopItem] {
    var items = list.chats.map { chat in
      row(chat, isMain: chat.id == list.mainId, bot: bot, on: host, current: current, pick: pick)
    }
    items.append(.line)
    items.append(
      .row(String(localized: "New chat"), icon: .newSession, disabled: !host.state.isConnected, action: new))
    if !this.isEmpty { items.append(.more(String(localized: "This chat"), icon: .edit, this)) }
    let away = bot.chats?.count { $0.archived } ?? 0
    if away > 0 {
      items.append(
        .row(
          String(localized: "Archived chats"), icon: .archiveBox, value: away.formatted(.number), action: archived))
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
    let name = isMain ? String(localized: "Main chat") : name(chat, bot: bot, on: host)
    let warm = summary?.waits == true
    let unread = summary?.attention == .unread && !on
    let working = summary?.working == true
    // One mark at the end, for what matters most: it waits, it works, it has something new, else when.
    let time: String? =
      isMain || warm || working || unread || on
      ? nil : BotV2Labels.shortRowTime(chat.updatedAt)
    let item = PopItem.row(
      name, icon: isMain ? .home : icon(chat), value: warm ? String(localized: "Needs you") : time,
      warm: warm, on: on
    ) {
      if !on { pick(id) }
    }
    if warm { return item }
    if working { return item.tail(DotMatrix(phase: .chase, size: 15, tint: Palette.fox)) }
    if unread { return item.tail(Circle().fill(Palette.control).frame(width: 8, height: 8).padding(.trailing, 4)) }
    return item
  }

  /// "Telegram · Amigoer" for a channel's chat, else its own name.
  private static func name(_ chat: BotChat, bot: BotView, on host: HostModel) -> String {
    let title = BotDisplay.chatTitle(chat, bot: bot, on: host)
    guard let key = chat.channel?.channelKey, let channel = host.botChannels.first(where: { $0.channelKey == key })
    else { return title }
    let place = channel.shownTitle(locale: WorkflowLocale.code)
    return title.localizedCaseInsensitiveContains(place) ? title : "\(place) · \(title)"
  }

  private static func icon(_ chat: BotChat) -> ImageResource {
    guard let key = chat.channel?.channelKey else { return .chat }
    return BotChannelBrand(key: key)?.icon ?? .chat
  }
}

/// The chats put away, to open, take back or delete.
struct BotArchivedChatsDrawer: View {
  let host: HostModel
  let botId: String
  let open: (String) -> Void

  @State private var query = ""
  @State private var deleting: BotChat?
  @State private var busy: String?
  @State private var failure: String?
  @Environment(\.putAway) private var putAway

  private var bot: BotView? { host.bot(botId) }
  private var online: Bool { host.state.isConnected }

  private var chats: [BotChat] {
    guard let bot else { return [] }
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return bot.allChats
      .filter { $0.archived && (words.isEmpty || title($0).localizedCaseInsensitiveContains(words)) }
      .sorted { $0.updatedAt > $1.updatedAt }
  }

  private func title(_ chat: BotChat) -> String {
    bot.map { BotDisplay.chatTitle(chat, bot: $0, on: host) } ?? chat.title
  }

  var body: some View {
    let chats = chats
    VStack(spacing: 0) {
      DrawerBar(title: Text("Archived chats"))
      if chats.isEmpty && query.isEmpty {
        ContentUnavailableView("No archived chats", image: .archiveBox)
      } else {
        Form {
          if !query.isEmpty || chats.count > 6 {
            SearchField(prompt: Text("Search chats"), text: $query, raised: true).formBareRow()
          }
          Section {
            ForEach(chats) { chat in row(chat) }
          } footer: {
            FormFootnoteMark {
              Text("What was learned in them stays in the shared memory.")
            }
          }
        }
        .deskForm()
      }
    }
    .drawerHeight(.half(420, tall: 720))
    .alert(
      deleting.map { String(localized: "Delete “\(title($0))”?") } ?? "",
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting
    ) { chat in
      Button("Delete permanently", role: .destructive) { delete(chat) }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("Its messages are gone for good. Memory, files and running work are not affected.")
    }
    .failureAlert($failure)
  }

  private func row(_ chat: BotChat) -> some View {
    HStack(spacing: 10) {
      Button {
        putAway()
        open(chat.id)
      } label: {
        TwoLineLabel(
          title: Text(verbatim: title(chat)).foregroundStyle(Palette.ink),
          note: chat.updatedAt > 0 ? Text(verbatim: BotV2Labels.relativeTime(chat.updatedAt)) : nil, icon: .chat
        )
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      Button("Restore") { restore(chat) }
        .buttonStyle(.secondary(.small))
        .disabled(!online || busy == chat.id)
    }
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if online {
        SwipeButton(title: Text("Delete"), icon: .trash, color: Palette.dangerStrong) {
          deleting = chat
        }
      }
    }
    .contextMenu {
      Button {
        restore(chat)
      } label: {
        Label("Restore", image: .undo)
      }
      .disabled(!online)
      Button(role: .destructive) {
        deleting = chat
      } label: {
        Label("Delete…", image: .trash)
      }
      .disabled(!online)
    }
  }

  private func restore(_ chat: BotChat) {
    busy = chat.id
    Task {
      defer { busy = nil }
      do {
        _ = try await host.restoreBotChat(botId: botId, chatId: chat.id)
      } catch {
        failure = host.words(for: error)
      }
    }
  }

  private func delete(_ chat: BotChat) {
    Task {
      do {
        _ = try await host.deleteBotChat(botId: botId, chatId: chat.id)
      } catch {
        failure = host.words(for: error)
      }
    }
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
