import YuyuKit
import SwiftUI

/// What a Bot does now, as its row says it: a word in front when there is one to say, then the
/// thing it is about.
struct HomeBotLine: Equatable {
  enum State: Equatable { case waits, runs, done, paused, quiet }

  let state: State
  let text: String
  /// When it was last at it, for the row's end while nothing is going on.
  let at: Double?

  @MainActor init(_ item: HostBot) {
    let bot = item.bot
    let host = item.host
    let requests = host.requests(forBot: bot.id)
    let latest = requests.filter { $0.endedAt != nil }.max { ($0.endedAt ?? 0) < ($1.endedAt ?? 0) }
    at = bot.lastActivityAt ?? latest?.endedAt
    if bot.needsYouCount > 0 || bot.status == .needsYou || host.waitingBotWorkCount(for: bot.id) > 0 {
      state = .waits
      text = requests.first { $0.status == .waitingUser }?.title ?? Self.chatTitle(bot, host) ?? bot.description
    } else if bot.paused {
      state = .paused
      text = bot.description
    } else if bot.activeCount > 0 || bot.status == .running {
      state = .runs
      text = requests.first { $0.status == .running }?.title ?? Self.chatTitle(bot, host) ?? bot.description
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
    bot.mainSessionId.flatMap { host.summary($0)?.title }
  }
}

extension BotView {
  /// Its chats that are not put away, the main one first.
  var openChats: [BotChat] {
    let open = (chats ?? []).filter { !$0.archived }
    let main = defaultChatId ?? open.first { $0.kind == .main }?.id
    return open.filter { $0.id == main } + open.filter { $0.id != main }
  }

  /// Where Home keeps whether its chats are open under it.
  func chatsFoldKey(on hostId: String) -> String { "bot:\(hostId)/\(id)" }
}

/// A Bot on Home. A tap opens its main chat; its chats, when it has several, open under it.
struct HomeBotRow: View {
  let item: HostBot
  /// In the flat list, the computer it lives on.
  var place: String?
  var selected = false
  @Environment(AppModel.self) private var app
  /// The room the chats' button takes at the end of the second line.
  @ScaledMetric(relativeTo: .subheadline) private var chatsWidth: CGFloat = 84

  private var bot: BotView { item.bot }
  private var host: HostModel { item.host }

  var body: some View {
    let line = HomeBotLine(item)
    let chats = bot.openChats.count
    let key = bot.chatsFoldKey(on: host.id)
    let open = chats > 1 && app.folds.isOpen(key: key, defaultOpen: false)
    Button {
      app.open(BotRef(hostId: host.id, botId: bot.id))
    } label: {
      HStack(spacing: 12) {
        face(line.state)
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(verbatim: bot.name).font(Typography.scaled(17, .semibold, relativeTo: .body))
              .foregroundStyle(Palette.ink)
            AgentMark(bot.agentId, size: 15)
            if let place { Text(verbatim: place).font(Typography.facts).foregroundStyle(Palette.faint) }
            Spacer(minLength: 8)
            HomeRowEndView(end(line))
          }
          let word = word(line.state)
          if word != nil || !line.text.isEmpty || chats > 1 {
            HStack(spacing: 5) {
              if let word {
                word.fontWeight(.semibold).foregroundStyle(line.state == .waits ? Palette.att : Palette.ink).fixedSize()
              }
              Text(verbatim: line.text).foregroundStyle(Palette.ink2)
              Spacer(minLength: chats > 1 ? chatsWidth : 0)
            }
            .font(Typography.scaled(15, relativeTo: .subheadline))
          }
        }
        .lineLimit(1)
      }
      .homeRow(HomeSize.bot, dim: host.isOffline, selected: selected)
    }
    .buttonStyle(RowPressStyle())
    .accessibilityElement(children: .combine)
    .overlay(alignment: .bottomTrailing) {
      if chats > 1 {
        Button {
          withAnimation(.snappy(duration: 0.22)) { app.folds.set(key: key, open: !open) }
        } label: {
          HStack(spacing: 1) {
            Text("\(chats) chats").monospacedDigit()
            Image(icon: .chevronRight).font(Typography.icon(12)).rotationEffect(.degrees(open ? 90 : 0))
              .frame(width: 16)
          }
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink3)
          .padding(.trailing, HomeSize.edge)
          .padding(.leading, 12)
          .frame(height: 38)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(host.isOffline ? 0.62 : 1)
        .accessibilityHint(open ? Text("Double-tap to collapse") : Text("Double-tap to expand"))
      }
    }
    .contextMenu { HomeBotMenu(item: item) }
    .swipeActions(edge: .leading) {
      if bot.unread {
        SwipeButton(title: Text("Mark as read"), icon: .checkDouble, color: Palette.control) {
          host.markBotSeen(bot.id)
        }
      }
    }
  }

  private func face(_ state: HomeBotLine.State) -> some View {
    BotAvatarView(
      avatar: bot.avatar, size: HomeSize.face,
      status: state == .waits ? .needsYou : state == .runs ? .running : state == .paused ? .paused : .idle,
      unread: bot.unread, isPrivate: bot.isPrivate, offline: host.isOffline, host: host, botId: bot.id,
      fallbackName: bot.name, showStatusDot: false
    )
    .faceRow(FaceFlight.key(host, bot.id))
    .overlay(alignment: .topLeading) {
      if item.isPersonal {
        Image(icon: .sparkles)
          .font(Typography.icon(10, .semibold))
          .foregroundStyle(.white)
          .frame(width: 18, height: 18)
          .background(Palette.control, in: Circle())
          .overlay(Circle().stroke(Palette.app, lineWidth: 1.5))
          .offset(x: -4, y: -4)
          .accessibilityLabel(Text("Assistant", tableName: "Yuyu"))
      }
    }
  }

  private func word(_ state: HomeBotLine.State) -> Text? {
    switch state {
    case .waits: Text("Needs you")
    case .runs: Text("Working")
    case .done: Text("Done")
    case .paused: Text("Paused")
    case .quiet: nil
    }
  }

  private func end(_ line: HomeBotLine) -> HomeRowEnd {
    switch line.state {
    case .waits: .waits
    case .runs: .runs(live: host.state.isConnected, step: nil)
    case .done: .unread
    case .paused, .quiet: line.at.map { .time(RelativeTime.brief($0)) } ?? .none
    }
  }
}

/// One of a Bot's chats, under it.
struct HomeBotChatRow: View {
  let item: HostBot
  let chat: BotChat
  let main: Bool
  var selected = false
  @Environment(AppModel.self) private var app

  var body: some View {
    let summary = chat.sessionId.flatMap { item.host.summary($0) }
    Button {
      if main {
        app.open(BotRef(hostId: item.host.id, botId: item.bot.id))
      } else {
        app.open(.botChat(BotChatRoute(hostId: item.host.id, botId: item.bot.id, chatId: chat.id)))
      }
    } label: {
      HStack(spacing: 9) {
        Image(icon: main ? .home : chat.icon)
          .font(Typography.icon(17)).foregroundStyle(Palette.ink2).frame(width: 20)
        Group {
          if main { Text("Main chat") } else { Text(verbatim: chat.shownTitle(summary)) }
        }
        .font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.ink).lineLimit(1)
        Spacer(minLength: 8)
        HomeRowEndView(end(summary))
      }
      .homeRow(leading: HomeSize.chat, dim: item.host.isOffline, selected: selected)
    }
    .buttonStyle(RowPressStyle())
    .accessibilityElement(children: .combine)
  }

  private func end(_ summary: SessionSummary?) -> HomeRowEnd {
    if summary?.waits == true { return .waits }
    if summary?.working == true { return .runs(live: item.host.state.isConnected, step: nil) }
    if summary?.attention == .unread { return .unread }
    let at = summary?.updatedAt ?? chat.updatedAt
    return at > 0 ? .time(RelativeTime.brief(at)) : .none
  }
}

extension BotChat {
  /// The channel it comes from, or a chat.
  var icon: ImageResource {
    guard kind == .channel, let key = channel?.channelKey.lowercased() else { return .chat }
    let known: [(String, ImageResource)] = [
      ("telegram", .telegram), ("discord", .discord), ("slack", .slack), ("wechat", .wechat), ("weixin", .wechat),
    ]
    return known.first { key.contains($0.0) }?.1 ?? .message
  }

  func shownTitle(_ summary: SessionSummary?) -> String {
    if !title.isEmpty { return title }
    return summary?.title ?? String(localized: "New chat")
  }
}

/// A Bot's long press: start something, look at it, then what changes it.
struct HomeBotMenu: View {
  let item: HostBot
  @Environment(AppModel.self) private var app

  var body: some View {
    let bot = item.bot
    let host = item.host
    let live = host.state.isConnected
    Section {
      Button {
        Task {
          if let chat = try? await host.newBotChat(bot.id) {
            app.open(.botChat(BotChatRoute(hostId: host.id, botId: bot.id, chatId: chat.chatId)))
          } else {
            app.open(BotRef(hostId: host.id, botId: bot.id))
          }
        }
      } label: {
        Label("New chat", image: .newSession)
      }
      .disabled(!live)
      Button {
        app.open(.botPanel(BotPanelRoute(hostId: host.id, botId: bot.id, tab: .tasks)))
      } label: {
        Label("Tasks", image: .plan)
      }
      Button {
        app.open(.botAbout(BotRef(hostId: host.id, botId: bot.id)))
      } label: {
        Label(String(localized: "About Bot %@", defaultValue: "About \(bot.name)"), image: .info)
      }
    }
    Section {
      if !item.isPersonal {
        Button {
          HomeBotOrder.lead(item, among: app.hosts)
        } label: {
          Label("Move to top", image: .pin)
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
