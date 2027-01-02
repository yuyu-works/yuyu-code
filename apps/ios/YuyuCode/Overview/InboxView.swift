import SwiftUI
import YuyuKit

/// Formatting helpers for timestamps in the Inbox list and message detail page.
enum InboxTimeFormat {
  /// Compact row timestamp: clock time today (`9:29`), weekday within 6 days (`Fri`), else date (`Dec 20`).
  static func listTime(_ ms: Double, now: Date = .now) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) {
      return date.formatted(.dateTime.hour().minute())
    }
    let days =
      calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
    if days > 0 && days <= 6 {
      return date.formatted(.dateTime.weekday(.abbreviated))
    }
    return date.formatted(.dateTime.month(.abbreviated).day())
  }

  /// Header timestamp on a message page: clock time today (`9:29`), weekday + clock within 6 days
  /// (`Fri 18:04`), else date + clock (`Dec 20, 9:29`).
  static func messageTime(_ ms: Double, now: Date = .now) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) {
      return date.formatted(.dateTime.hour().minute())
    }
    let days =
      calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
    if days > 0 && days <= 6 {
      return "\(date.formatted(.dateTime.weekday(.abbreviated))) \(date.formatted(.dateTime.hour().minute()))"
    }
    return "\(date.formatted(.dateTime.month(.abbreviated).day())), \(date.formatted(.dateTime.hour().minute()))"
  }

  /// Earlier message row timestamp (`Fri 18:04`, `Wed 8:00`, or clock time today).
  static func earlierTime(_ ms: Double, now: Date = .now) -> String {
    messageTime(ms, now: now)
  }

  /// Compact turn duration: `4 s`, `2 min`, `38 min`, `1 h 12 min`.
  static func duration(_ ms: Double) -> String {
    let seconds = max(1, Int((ms / 1000).rounded()))
    if seconds < 60 {
      return String(localized: "\(seconds) s")
    }
    let minutes = Int((ms / 60_000).rounded())
    if minutes < 60 {
      return String(localized: "\(minutes) min")
    }
    let hours = minutes / 60
    let rem = minutes % 60
    if rem == 0 {
      return String(localized: "\(hours) h")
    }
    return String(localized: "\(hours) h \(rem) min")
  }
}

/// Resolved presentation metadata for one Inbox sender row or message header.
struct InboxSenderInfo {
  let name: String
  let subtitle: String
  let agentId: String?
  let bot: BotView?
  let botHost: HostModel?
  let host: HostModel?
  let summary: SessionSummary?
  let routine: Routine?
  let task: TaskSummary?

  @MainActor
  static func resolve(thread: InboxSenderThread, in app: AppModel) -> InboxSenderInfo {
    let host = app.host(thread.hostId)
    let latest = thread.latest
    let summary = host?.summary(latest.sessionId)
    let routine =
      thread.sender.kind == .routine
      ? app.requests.routines.routine(thread.hostId, thread.sender.id)
      : latest.routineId.flatMap { app.requests.routines.routine(thread.hostId, $0) }
    let task =
      thread.sender.kind == .task
      ? host?.tasks[thread.sender.id]
      : latest.taskId.flatMap { host?.tasks[$0] }
    let localBot =
      thread.sender.kind == .bot
      ? host?.bot(thread.sender.id)
      : (latest.botId ?? summary?.bot?.botId).flatMap { host?.bot($0) }
    let resolvedBot: (bot: BotView, host: HostModel)? =
      if let localBot, let host {
        (localBot, host)
      } else if let host, let ref = summary?.bot {
        app.resolveBot(for: ref, fallbackHost: host)
      } else {
        nil
      }
    let bot = resolvedBot?.bot
    let botHost = resolvedBot?.host
    let botDisplayName = bot?.name ?? summary?.bot?.botName.flatMap { $0.isEmpty ? nil : $0 }

    let name: String = {
      switch thread.sender.kind {
      case .bot:
        return botDisplayName ?? latest.agentName ?? (latest.taskTitle.isEmpty ? latest.title : latest.taskTitle)
      case .routine:
        if let r = routine, !r.name.isEmpty { return r.name }
        return latest.taskTitle.isEmpty ? latest.title : latest.taskTitle
      case .task:
        if let t = task, !t.title.isEmpty { return t.title }
        return latest.taskTitle.isEmpty ? latest.title : latest.taskTitle
      case .session:
        let workTitle: String = {
          if !latest.taskTitle.isEmpty { return latest.taskTitle }
          if let s = summary, !s.shownTitle.isEmpty { return s.shownTitle }
          return latest.title
        }()
        if let botName = botDisplayName {
          if workTitle.isEmpty || workTitle == botName { return botName }
          if workTitle.hasPrefix("\(botName) · ") || workTitle.hasPrefix("\(botName)·") {
            return workTitle
          }
          return "\(botName) · \(workTitle)"
        }
        return workTitle
      }
    }()

    let subtitle: String = {
      let hostName = host?.displayName
      switch thread.sender.kind {
      case .bot:
        return hostName ?? ""
      case .routine:
        return [String(localized: "Routine"), hostName].compactMap { $0 }.joined(separator: ", ")
      case .task, .session:
        let projectPath = latest.projectPath ?? task?.projectPath ?? summary?.projectPath
        let projectName = projectPath.flatMap { path -> String? in
          guard !path.isEmpty else { return nil }
          return host?.projectName(path) ?? URL(fileURLWithPath: path).lastPathComponent
        }
        return [projectName, hostName].compactMap { $0 }.joined(separator: ", ")
      }
    }()

    let agentId = latest.agentId ?? latest.harness ?? summary?.agentId ?? routine?.agentId
    return InboxSenderInfo(
      name: name,
      subtitle: subtitle,
      agentId: agentId,
      bot: bot,
      botHost: botHost,
      host: host,
      summary: summary,
      routine: routine,
      task: task
    )
  }
}

/// The Inbox tab: one row per sender across all paired computers, newest first.
/// Bot conversations with an open hand-off stay in the Inbox.
/// Requests stay in the request bar and are not mixed into this list.
struct InboxView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.inSplitList) private var inSplitList
  @Environment(\.scenePhase) private var phase

  var body: some View {
    let threads = app.agentInbox.senderThreads()
    let teamWaiting = app.teamInstancesEnabled && !app.teams.waiting.isEmpty
    let teamHandled = app.teamInstancesEnabled && !app.teams.handled.isEmpty
    List {
      TabTitle(Text("Inbox")) {
        if !app.agentInbox.markAllReadHosts(in: threads).isEmpty {
          GlassButton(.checkDouble, label: "Mark all as read") { app.agentInbox.markAllRead() }
        }
      }
      .plainRow()
      if teamWaiting {
        VStack(alignment: .leading, spacing: 0) {
          Text("Needs you")
            .font(Typography.scaled(17, .semibold, relativeTo: .headline))
            .foregroundStyle(Palette.ink)
            .accessibilityAddTraits(.isHeader)
          TeamInboxGroup()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .plainRow()
      }
      ForEach(threads) { thread in
        InboxSenderRow(
          thread: thread,
          selected: isSelected(thread),
          onOpen: { open(thread) },
          onToggleMute: { toggleMute(thread) },
          onRemove: { remove(thread) },
          onToggleUnread: { toggleUnread(thread) }
        )
        .plainRow()
      }
      if teamHandled {
        TeamInboxGroup(isDone: true)
          .padding(.horizontal, 16)
          .plainRow()
      }
    }
    .environment(\.defaultMinListHeaderHeight, 0)
    .plainList()
    .listSectionSpacing(0)
    .contentMargins(.top, 0, for: .scrollContent)
    .contentMargins(.bottom, 24, for: .scrollContent)
    .yuyuProtectedSurface()
    .yuyuScrollEdgeSoftBottom()
    .overlay {
      if threads.isEmpty && !teamWaiting && !teamHandled {
        InboxEmptyState()
          .allowsHitTesting(false)
      }
    }
    .tabTopBar(search: .app, home: false, ground: Palette.app)
    .refreshable {
      await app.agentInbox.refresh(hosts: app.hosts)
    }
    .task(id: refreshKey) {
      guard phase == .active, app.tabRootShows else { return }
      await app.agentInbox.refresh(hosts: app.hosts)
    }
  }

  private var refreshKey: String {
    let connected = app.hosts.filter { $0.state.isConnected }.map(\.id).joined(separator: ",")
    return "\(phase == .active && app.tabRootShows)|\(connected)"
  }

  private func isSelected(_ thread: InboxSenderThread) -> Bool {
    guard inSplitList else { return false }
    if let selected = app.selection {
      guard thread.sender.kind == .bot,
        case .session(let hostId, let sessionId) = app.inboxBotTarget(for: thread)
      else { return false }
      return selected.hostId == hostId && selected.sessionId == sessionId
    }
    guard let first = app.paths[.home]?.first else { return false }
    switch first {
    case .inboxDetail(.sender(let hostId, let sender)):
      return hostId == thread.hostId && sender == thread.sender
    case .inboxDetail(.message(let hostId, let itemId, _, let sender)):
      guard hostId == thread.hostId else { return false }
      if let sender { return sender == thread.sender }
      return thread.allItems.contains { $0.id == itemId }
    case .session(let ref):
      guard thread.sender.kind == .bot,
        case .session(let hostId, let sessionId) = app.inboxBotTarget(for: thread)
      else { return false }
      return ref.hostId == hostId && ref.sessionId == sessionId
    case .bot(let ref):
      guard thread.sender.kind == .bot,
        case .bot(let hostId, let botId) = app.inboxBotTarget(for: thread)
      else { return false }
      return ref.hostId == hostId && ref.botId == botId
    case .botChat(let route):
      guard thread.sender.kind == .bot,
        case .bot(let hostId, let botId) = app.inboxBotTarget(for: thread)
      else { return false }
      return route.hostId == hostId && route.botId == botId
    default:
      return false
    }
  }

  private func open(_ thread: InboxSenderThread) {
    if let detail = thread.inboxRoute(drafts: app.agentInbox.drafts) {
      let route = AppRoute.inboxDetail(detail)
      if inSplitList, case .inboxDetail(let selected) = app.paths[.home]?.first,
        let item = detail.unreadOnReselection(of: selected, in: thread), let host = app.host(thread.hostId),
        !app.agentInbox.isSending(hostId: host.id, itemId: item.id)
      {
        app.agentInbox.markRead(host: host, item: item)
      }
      if inSplitList {
        app.openInPlace(route)
      } else {
        app.open(route)
      }
      return
    }
    let host = app.host(thread.hostId)
    if let host {
      app.agentInbox.markRead(host: host, item: thread.latest)
    }
    switch app.inboxBotTarget(for: thread) {
    case .bot(let hostId, let botId):
      let route: AppRoute =
        if let host, let chat = app.botChatRoute(for: host.summary(thread.latest.sessionId), on: host) {
          .botChat(chat)
        } else {
          .bot(BotRef(hostId: hostId, botId: botId))
        }
      if inSplitList {
        app.openInPlace(route)
      } else {
        app.open(route)
      }
    case .session(let hostId, let sessionId):
      if let targetHost = app.host(hostId) {
        app.openSessionOrBotChat(sessionId, on: targetHost, inPlace: inSplitList)
      } else {
        let ref = SessionRef(hostId: hostId, sessionId: sessionId)
        if inSplitList {
          app.prefetch(ref)
          app.openInPlace(.session(ref))
        } else {
          app.open(ref)
        }
      }
    }
  }

  private func toggleUnread(_ thread: InboxSenderThread) {
    guard let host = app.host(thread.hostId) else { return }
    let markUnread = !thread.hasUnread
    app.agentInbox.markSenderRead(host: host, sender: thread.sender, unread: markUnread)
  }

  private func toggleMute(_ thread: InboxSenderThread) {
    guard let host = app.host(thread.hostId) else { return }
    Task {
      let ok = await app.agentInbox.setMuted(host: host, sender: thread.sender, muted: !thread.isMuted)
      if !ok, let err = app.agentInbox.error(for: thread.id) {
        app.toast = Toast(message: err, action: String(localized: "OK")) {}
      }
    }
  }

  private func remove(_ thread: InboxSenderThread) {
    guard let host = app.host(thread.hostId) else { return }
    let sender = thread.sender
    Task {
      guard let removal = await app.agentInbox.removeSender(host: host, thread: thread) else {
        if let err = app.agentInbox.error(for: thread.id) {
          app.toast = Toast(message: err, action: String(localized: "OK")) {}
        }
        return
      }
      app.toast = Toast(
        message: String(localized: "Removed from Inbox"),
        action: String(localized: "Undo")
      ) {
        Task {
          await app.agentInbox.restoreSender(host: host, sender: sender, removal: removal)
        }
      }
    }
  }
}

/// One 68pt sender row in the Inbox list matching `i-list.png`, `i-swipe.png`, and `i-dark.png`.
private struct InboxSenderRow: View {
  let thread: InboxSenderThread
  let selected: Bool
  let onOpen: () -> Void
  let onToggleMute: () -> Void
  let onRemove: () -> Void
  let onToggleUnread: () -> Void

  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let info = InboxSenderInfo.resolve(thread: thread, in: app)
    let reply = app.agentInbox.replies(for: thread).last
    let indicator = thread.indicator(nowMs: app.agentInbox.deferrals.nowMs)
    let isFreshOrWaiting = indicator != .none
    let isSessionArchived =
      reply == nil && InboxArchiveState.isSessionArchived(summary: info.summary, item: thread.latest)
    let timestamp = info.host?.clock.local(thread.sortTimestamp) ?? thread.sortTimestamp

    Button(action: onOpen) {
      HStack(spacing: 12) {
        senderMark(info: info)
          .frame(width: 44, height: 44)

        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: info.name)
              .font(Typography.scaled(17, isFreshOrWaiting ? .semibold : .medium, relativeTo: .body))
              .tracking(-0.3)
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)

            TimelineView(.periodic(from: .now, by: 30)) { context in
              Text(verbatim: InboxTimeFormat.listTime(timestamp, now: context.date))
                .font(Typography.scaled(14, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink3)
                .monospacedDigit()
                .fixedSize()
            }
          }

          HStack(alignment: .center, spacing: 8) {
            previewText(reply: reply)
              .font(Typography.scaled(15, relativeTo: .subheadline))
              .tracking(-0.15)
              .lineLimit(type.isAccessibilitySize ? 2 : 1)
              .frame(maxWidth: .infinity, alignment: .leading)

            if isSessionArchived {
              Text("Archived")
                .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
                .fixedSize()
            }

            trailingMark(indicator)
          }
        }
      }
      .padding(.horizontal, 16)
      .frame(minHeight: 68)
      .background(selected ? Palette.selected : Color.clear)
      .contentShape(Rectangle())
    }
    .buttonStyle(RowPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityValue(accessibilityStatus(indicator))
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if thread.supportsSenderActions {
        SwipeButton(title: Text("Remove"), icon: .trash, color: Palette.dangerStrong, action: onRemove)
        SwipeButton(
          title: thread.isMuted ? Text("Unmute") : Text("Mute"),
          icon: thread.isMuted ? .bell : .bellOff,
          color: Palette.ink2,
          action: onToggleMute
        )
      }
    }
    .contextMenu {
      Button(action: onToggleUnread) {
        Label {
          indicator == .unread ? Text("Mark as read") : Text("Mark as unread")
        } icon: {
          Image(icon: indicator == .unread ? .circle : .mailOpen)
        }
      }
      .disabled(indicator != .unread && app.agentInbox.isSending(hostId: thread.hostId, itemId: thread.latest.id))
      if thread.supportsSenderActions {
        Button(action: onToggleMute) {
          Label {
            thread.isMuted ? Text("Unmute this sender") : Text("Mute this sender")
          } icon: {
            Image(icon: thread.isMuted ? .bell : .bellOff)
          }
        }
        Divider()
        Button(role: .destructive, action: onRemove) {
          Label("Remove from Inbox", image: .trash)
        }
        .destructiveMenuIcon()
      }
    }
  }

  @ViewBuilder
  private func senderMark(info: InboxSenderInfo) -> some View {
    if let host = info.botHost, let bot = info.bot {
      BotAvatarView(
        avatar: bot.avatar,
        size: 44,
        host: host,
        botId: bot.id,
        fallbackName: bot.name,
        ground: Palette.app,
        showStatusDot: false,
        quiet: false
      )
      .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(Palette.line, lineWidth: 0.5)
      )
    } else {
      AgentMark(info.agentId ?? "", size: 26)
    }
  }

  private func previewText(reply: String?) -> Text {
    if let reply, !reply.isEmpty {
      return Text("You: \(reply)").foregroundStyle(Palette.ink2)
    }
    let color = thread.isUnreadFailure ? Palette.danger : Palette.ink2
    return Text(verbatim: thread.latest.title).foregroundStyle(color)
  }

  @ViewBuilder
  private func trailingMark(_ indicator: InboxTabDot) -> some View {
    if indicator != .none {
      (indicator == .waiting ? Text("Needs you") : Text("Unread"))
        .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
        .foregroundStyle(indicator == .waiting ? Palette.att : Palette.primaryInk)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(indicator == .waiting ? Palette.attTint : Palette.primaryBg, in: Capsule())
        .fixedSize()
        .accessibilityHidden(true)
    } else if thread.isMuted {
      Image(icon: .bellOff)
        .font(Typography.icon(15))
        .foregroundStyle(Palette.ink3)
    }
  }

  private func accessibilityStatus(_ indicator: InboxTabDot) -> Text {
    if indicator == .waiting { return Text("Something waits for you") }
    if indicator == .unread { return Text("Unread") }
    if thread.isMuted { return Text("Muted") }
    return Text(verbatim: "")
  }
}

/// Centered empty state matching `i-empty.png`.
private struct InboxEmptyState: View {
  var body: some View {
    VStack(spacing: 0) {
      Image(icon: .inbox)
        .font(Typography.icon(28))
        .foregroundStyle(Palette.ink3)
      Text("No messages yet")
        .font(Typography.scaled(19, .semibold, relativeTo: .title3))
        .tracking(-0.3)
        .foregroundStyle(Palette.ink)
        .padding(.top, 12)
      Text("When a session finishes while you are away, or an agent has something to tell you, it lands here.")
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink2)
        .lineSpacing(3)
        .multilineTextAlignment(.center)
        .padding(.top, 5)
    }
    .padding(.horizontal, 48)
    .padding(.bottom, 70)
    .frame(maxWidth: 420)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
