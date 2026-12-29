import SwiftUI
import YuyuKit

/// What waits and what goes on across every computer, on a page: beside a split layout's sidebar
/// each request on a card of its own, answered in place; on a phone, where the drawer over Home
/// answers them, one row that opens it. Under them is what runs now, what agents posted to look
/// at, and what was answered.
struct NeedPage: View {
  @Environment(AppModel.self) private var app
  @Environment(\.inSplitLayout) private var inSplitLayout
  @Environment(\.tabletInboxSelect) private var tabletInboxSelect
  @State private var asking: Batch?
  @State private var busy = false

  /// Safe permissions about to be answered together.
  private struct Batch: Identifiable {
    let items: [NeedItem]
    let allow: Bool
    var id: Bool { allow }
  }

  var body: some View {
    let items = app.requests.items(in: app)
    let teamRequestsCount = app.teams.waiting.count
    let messages = app.agentInbox.openMessages()
    let runningItems = RunningNowItem.items(in: app)
    let running = runningItems.filter { $0.group == .running }
    let paused = runningItems.filter { $0.group == .paused }
    let done = app.agentInbox.doneDaySections()
    let nothing =
      items.isEmpty && teamRequestsCount == 0 && app.teams.handled.isEmpty && messages.isEmpty && running.isEmpty
      && paused.isEmpty && done.isEmpty
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 14) {
        title(items.count + teamRequestsCount)
          .font(Typography.scaled(28, .bold, relativeTo: .title))
          .tracking(-0.4)
          .foregroundStyle(Palette.ink)
          .padding(.horizontal, 2)
          .accessibilityAddTraits(.isHeader)
        TeamInboxGroup()
        if inSplitLayout {
          ForEach(items) { NeedCard(item: $0) }
        } else if !items.isEmpty {
          waitingRow(items)
        }
        if !running.isEmpty {
          section(Text("Running now"), count: running.count) {
            ForEach(Array(running.enumerated()), id: \.element.id) { index, item in
              RunningRow(item: item).ruled(index > 0)
            }
          }
        }
        if !messages.isEmpty {
          section(Text("To look at"), count: messages.count) {
            ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
              OverviewMessageRow(scoped: message) { open(message) }.ruled(index > 0)
            }
          }
        }
        if !paused.isEmpty {
          section(Text("Paused"), count: paused.count) {
            ForEach(Array(paused.enumerated()), id: \.element.id) { index, item in
              RunningRow(item: item).ruled(index > 0)
            }
          }
        }
        ForEach(done) { day in
          section(Text(verbatim: InboxCopy.dayBucketTitle(day.bucket)), count: day.items.count) {
            ForEach(Array(day.items.enumerated()), id: \.element.id) { index, entry in
              DoneRow(entry: entry) { open(entry) }.ruled(index > 0)
            }
          }
        }
        TeamInboxGroup(isDone: true)
      }
      .frame(maxWidth: 640)
      // Once a card goes, the next one stands where its answers were; one that comes stands on top.
      .holdsAnswers(
        ofCards: inSplitLayout ? items.map { $0.answersId(app.requests.view($0)) } : [], asks: app.requests.asks
      )
      .padding(.horizontal, 16)
      .padding(.top, inSplitLayout ? 20 : 4)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity)
    }
    .background(Palette.desk.ignoresSafeArea())
    .yuyuProtectedSurface()
    .yuyuScrollEdgeSoftTop()
    .overlay {
      if nothing {
        ContentUnavailableView {
          Label("All caught up", image: .checkCircle)
        } description: {
          Text("When an agent needs a decision, approval, or hands something back, it lands here.")
        }
        .allowsHitTesting(false)
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        let menu = more(items, messages)
        if !menu.isEmpty {
          PopButton {
            menu
          } label: {
            Image(icon: .more).frame(minWidth: 32, minHeight: 32)
          }
          .disabled(busy)
          .accessibilityLabel("More")
        }
      }
    }
    .confirmationDialog(
      batchTitle, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
      titleVisibility: .visible, presenting: asking
    ) { batch in
      Button(role: batch.allow ? nil : .destructive) {
        answer(batch)
      } label: {
        batch.allow ? Text("Allow once") : Text("Deny")
      }
      Button("Cancel", role: .cancel) {}
    } message: { batch in
      // Every request by what it asks for, which its session's name does not say. The numbers tell
      // that more follow where the list is cut.
      let lines = batch.items.enumerated().map { "\($0.offset + 1). \($0.element.batchLine(app.requests.asks))" }
        .joined(separator: "\n")
      batch.items.count > 5
        ? Text("Scroll to see all \(batch.items.count).\n\(lines)") : Text(verbatim: lines)
    }
    .task(id: app.hosts.map { "\($0.id):\($0.state.isConnected)" }.joined(separator: ",")) {
      if YuyuBrand.INBOX_TAB {
        await app.agentInbox.refresh(hosts: app.hosts)
      } else {
        await withTaskGroup(of: Void.self) { group in
          for host in app.hosts where host.state.isConnected {
            group.addTask { await host.refreshOverviewMessages() }
          }
        }
      }
    }
  }

  private func title(_ count: Int) -> Text {
    if count > 0, inSplitLayout { return Text("\(count) need you") }
    return Text("Overview")
  }

  private var batchTitle: Text {
    guard let asking else { return Text(verbatim: "") }
    return asking.allow
      ? Text("Allow \(asking.items.count) safe requests once?") : Text("Deny \(asking.items.count) safe requests?")
  }

  private func more(_ items: [NeedItem], _ messages: [ScopedAgentInboxItem]) -> [PopItem] {
    let asks = app.requests.asks
    let safe = items.filter { $0.isBatchEligible(asks) }
    var menu: [PopItem] = []
    if safe.count > 1 {
      menu.append(
        .row(String(localized: "Allow \(safe.count) safe requests once"), icon: .check) {
          asking = Batch(items: safe, allow: true)
        })
      menu.append(
        .row(String(localized: "Deny \(safe.count) safe requests"), icon: .close) {
          asking = Batch(items: safe, allow: false)
        })
    }
    if messages.contains(where: \.item.unread) {
      if !menu.isEmpty { menu.append(.line) }
      menu.append(
        .row(String(localized: "Mark all read"), icon: .checkDouble) { app.agentInbox.markAllRead(hosts: app.hosts) })
    }
    return menu
  }

  private func waitingRow(_ items: [NeedItem]) -> some View {
    Button {
      app.requests.sheet = true
    } label: {
      RequestBarLabel(items: items)
        .padding(.horizontal, 14)
        .frame(minHeight: 60)
        .contentShape(Rectangle())
    }
    .buttonStyle(RowPressStyle())
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
  }

  private func section<Rows: View>(_ title: Text, count: Int, @ViewBuilder rows: () -> Rows) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .firstTextBaseline, spacing: 7) {
        title.font(Typography.scaled(15, .medium, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
        Text(count, format: .number)
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline)).foregroundStyle(Palette.ink)
          .monospacedDigit()
      }
      .padding(.horizontal, 14)
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      VStack(spacing: 0) { rows() }
        .background(Palette.card)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
    .padding(.top, 8)
  }

  private func open(_ message: ScopedAgentInboxItem) {
    if let host = app.host(message.hostId), message.item.unread {
      app.agentInbox.markRead(host: host, item: message.item, unread: false)
    }
    open(.message(hostId: message.hostId, itemId: message.item.id))
  }

  private func open(_ entry: InboxDoneEntry) {
    switch entry {
    case .message(let scoped): open(.message(hostId: scoped.hostId, itemId: scoped.item.id))
    case .blocking(let record): open(.doneBlocking(id: record.id))
    }
  }

  private func open(_ route: InboxDetailRoute) {
    if let tabletInboxSelect { tabletInboxSelect(route) } else { app.open(.inboxDetail(route)) }
  }

  private func answer(_ batch: Batch) {
    guard !busy else { return }
    busy = true
    Task {
      await app.answerTogether(batch.items, allow: batch.allow)
      busy = false
    }
  }
}

extension View {
  /// A hairline over this row, under the one before.
  fileprivate func ruled(_ on: Bool) -> some View {
    overlay(alignment: .top) {
      if on { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 46) }
    }
  }
}

/// One waiting request on the page: its head opens where it comes from, its answers are here.
private struct NeedCard: View {
  let item: NeedItem
  @Environment(AppModel.self) private var app

  var body: some View {
    let store = app.requests
    let view = store.view(item)
    VStack(alignment: .leading, spacing: 8) {
      Button(action: open) { NeedHead(item: item, open: true, asks: store.asks, view: view) }
        .buttonStyle(.plain)
        .accessibilityHint(Text("Opens the session"))
      NeedBody(item: item, asks: store.asks, view: view, open: open)
        .disabled(!item.host.state.isConnected)
    }
    .padding(.horizontal, 15)
    .padding(.top, 10)
    .padding(.bottom, 14)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private func open() { item.open(in: app, regular: app.usesSplitSelection) }
}

/// A row of the page: a mark, a name over one line of facts, and what goes at its end.
struct OverviewRowBody<Mark: View, End: View>: View {
  let title: String
  let facts: Text
  var strong = false
  var quiet = false
  @ViewBuilder let mark: Mark
  @ViewBuilder let end: End

  var body: some View {
    HStack(spacing: 10) {
      mark.frame(width: 22, height: 22)
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: title)
          .font(Typography.scaled(16, strong ? .semibold : .regular, relativeTo: .callout))
          .foregroundStyle(quiet ? Palette.ink2 : Palette.ink)
        facts.font(Typography.facts).foregroundStyle(Palette.ink3)
      }
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
      end.font(Typography.facts).foregroundStyle(Palette.ink3).monospacedDigit().fixedSize()
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .frame(minHeight: 56)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }
}

/// Something an agent posted to look at that nothing waits on.
private struct OverviewMessageRow: View {
  let scoped: ScopedAgentInboxItem
  let action: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let item = scoped.item
    let host = app.host(scoped.hostId)
    let kind = Text(verbatim: InboxCopy.messageTagString(item.kind))
      .foregroundStyle(item.kind == .failed ? Palette.danger : Palette.ink2)
    Button(action: action) {
      OverviewRowBody(
        title: item.title, facts: item.taskTitle.isEmpty ? kind : Text("\(kind) · \(Text(verbatim: item.taskTitle))"),
        strong: item.unread
      ) {
        PostedMark(
          agentId: item.agentId ?? item.harness, bot: item.botId.flatMap { host?.bot($0) }, name: item.agentName,
          host: host)
      } end: {
        HStack(spacing: 7) {
          TimelineView(.periodic(from: .now, by: 30)) { context in
            Text(verbatim: RelativeTime.short(host?.clock.local(item.createdAt) ?? item.createdAt, now: context.date))
          }
          if item.unread {
            Circle().fill(Palette.control).frame(width: 8, height: 8).accessibilityLabel("Unread")
          }
        }
      }
    }
    .buttonStyle(RowPressStyle())
    .opacity(host?.isOffline == true ? 0.5 : 1)
  }
}

/// A task, session, Bot or routine at work on any computer.
private struct RunningRow: View {
  let item: RunningNowItem
  @Environment(AppModel.self) private var app

  var body: some View {
    Button {
      item.open(in: app, regular: app.usesSplitSelection)
    } label: {
      OverviewRowBody(
        title: item.title,
        facts: Text(verbatim: "\(item.subtitleSubject) · \(item.host.displayName)")
      ) {
        if let bot = item.bot, let botHost = item.botHost {
          PostedMark(agentId: item.agentId, bot: bot, name: item.botFallbackName, host: botHost)
        } else if item.ringStates.count > 1 {
          TaskRing(states: item.ringStates, size: 20, line: 2.4)
        } else {
          AgentMark(item.agentId ?? "", size: 20)
        }
      } end: {
        if item.group == .paused {
          Text("Paused")
            .foregroundStyle(Palette.danger)
        } else {
          HStack(spacing: 7) {
            if let progress = item.stepProgressText { Text(verbatim: progress) }
            DotMatrix(size: 14, tint: Palette.fox, live: item.host.state.isConnected)
          }
        }
      }
    }
    .buttonStyle(RowPressStyle())
    .opacity(item.host.isOffline ? 0.5 : 1)
  }
}

/// What was answered or put away, with what was chosen.
private struct DoneRow: View {
  let entry: InboxDoneEntry
  let action: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let host = app.host(entry.hostId)
    let (title, under, outcome, tone, agentId, botId, name) = facts
    let word = Text(verbatim: outcome)
      .foregroundStyle(tone == .danger ? Palette.danger : tone == .ok ? Palette.success : Palette.ink2)
    Button(action: action) {
      OverviewRowBody(
        title: title, facts: under.isEmpty ? word : Text("\(word) · \(Text(verbatim: under))"), quiet: true
      ) {
        PostedMark(agentId: agentId, bot: botId.flatMap { host?.bot($0) }, name: name, host: host).opacity(0.8)
      } end: {
        Text(verbatim: InboxCopy.doneClock(entry.doneAt))
      }
    }
    .buttonStyle(RowPressStyle())
  }

  private var facts: (String, String, String, InboxDoneOutcomeTone, String?, String?, String?) {
    switch entry {
    case .message(let scoped):
      let item = scoped.item
      let outcome = InboxCopy.doneOutcome(for: item)
      return (
        item.title, item.taskTitle, outcome.label, outcome.tone, item.agentId ?? item.harness, item.botId,
        item.agentName
      )
    case .blocking(let record):
      return (
        record.title, record.taskTitle, record.outcomeLabel, record.outcomeTone, record.agentId, record.botId,
        record.agentName
      )
    }
  }
}

/// A Bot's avatar, or an agent's mark.
private struct PostedMark: View {
  let agentId: String?
  let bot: BotView?
  let name: String?
  let host: HostModel?

  var body: some View {
    if let bot, let host {
      BotAvatarView(avatar: bot.avatar, size: 22, host: host, botId: bot.id, fallbackName: name ?? bot.name)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
    } else {
      AgentMark(agentId ?? "", size: 20)
    }
  }
}

extension AppModel {
  /// Opens what waits for the user: the drawer over the page in front, or the page beside a split
  /// layout's sidebar.
  func openNeeds() {
    if regular { open(.overview) } else { requests.sheet = true }
  }

  /// Says that requests answered here were gone by then: in the drawer while it is open, and at the
  /// bottom of the screen.
  func sayRequestsGone(_ count: Int = 1) {
    let note = Toast(
      message: count > 1
        ? String(localized: "\(count) requests were already answered or withdrawn.")
        : String(localized: "This request was already answered or withdrawn."),
      action: String(localized: "OK")
    ) {}
    requests.goneNote = note.id
    toast = note
  }

  /// Sends Allow once or Deny to several safe permissions, after one Face ID when allowing asks
  /// for it. One that fails stays and says why.
  func answerTogether(_ items: [NeedItem], allow: Bool) async {
    let asks = requests.asks
    if allow, !(await AppLock.mayAllow()) { return }
    let sends = items.compactMap { item -> Task<Bool, Never>? in
      guard let batch = item.batchPermission(asks), let permission = batch.tool.permission else { return nil }
      let option =
        allow
        ? permission.options.first { $0.kind == .allowOnce }
        : permission.options.first { $0.kind == .rejectOnce } ?? permission.options.first { !$0.kind.allows }
      guard let option else { return nil }
      let record = doneRecord(
        item, sessionId: batch.sessionId, allow: allow,
        context: AskedSubject(batch.tool, folder: item.folder).primaryReason)
      let sessionId = batch.sessionId
      let entryId = batch.entryId
      let requestId = permission.requestId
      asks.answered(item.host, sessionId, entryId: entryId)
      return Task {
        do {
          try await item.host.client.respondToPermission(
            sessionId, requestId: requestId, optionId: option.id, note: nil)
          agentInbox.recordDoneBlocking(record)
        } catch let error as HostRequestError where error.answeredAlready || error.code == "not_found" {
          item.host.requestsMayDiffer(sessionId)
          return true
        } catch {
          asks.answerFailed(item.host, sessionId, entryId: entryId, item.host.words(for: error))
        }
        return false
      }
    }
    var gone = 0
    for send in sends where await send.value { gone += 1 }
    if gone > 0 { sayRequestsGone(gone) }
  }

  private func doneRecord(_ item: NeedItem, sessionId: String, allow: Bool, context: String? = nil)
    -> DoneBlockingRecord
  {
    let asks = requests.asks
    let tag = InboxCopy.blockingTag(for: item, asks: asks)
    let bot = item.bot(in: self)
    return DoneBlockingRecord(
      id: item.id, hostId: item.host.id, sessionId: sessionId, taskId: item.node?.task?.id, botId: bot?.ref.botId,
      agentId: item.agentIds.first, agentName: bot?.name ?? item.host.agentName(item.agentIds.first ?? ""),
      title: InboxCopy.blockingTitle(for: item, asks: asks, view: requests.view(item)), taskTitle: item.name(in: self),
      projectName: item.folder.map { item.host.projectName($0) } ?? String(localized: "No project"),
      branch: item.host.summary(sessionId)?.branch, context: context, tagLabel: tag.label, tagTone: tag.tone,
      outcomeLabel: allow ? String(localized: "Allowed once") : String(localized: "Denied"),
      outcomeTone: allow ? .ok : .danger, answeredAt: Date.now.timeIntervalSince1970 * 1000)
  }
}

/// Pushed reading & answering detail page for any Inbox item (`g15-inbox-perm`, `m-pick`, `m-handoff`),
/// with centered section position (`1 of 3 · Needs you`), prev/next navigation chevrons, kind-specific
/// content, compact single-row tappable Task card, and floating Liquid Glass answer dock.
struct OverviewDetailPage: View {
  let initialRoute: InboxDetailRoute
  /// True when displayed side-by-side in iPad Column 3 instead of pushed onto a navigation stack.
  var embedded = false

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  @State private var current: InboxDetailRoute
  @State private var busy = false
  @State private var inlineError: String?
  @State private var bottomInset: CGFloat = 0
  @State private var dockHeight: CGFloat = 132

  init(initialRoute: InboxDetailRoute, embedded: Bool = false) {
    self.initialRoute = initialRoute
    self.embedded = embedded
    _current = State(initialValue: initialRoute)
  }

  /// Resolves the ordered list of routes in the active section for prev/next stepping and position header.
  private func sectionRoutes() -> (routes: [InboxDetailRoute], label: String) {
    switch current {
    case .message(let hostId, let itemId):
      if let scoped = app.agentInbox.item(hostId: hostId, itemId: itemId), scoped.item.status == .done {
        return doneRoutes()
      }
      let open = app.agentInbox.openMessages()
      return (
        open.map { .message(hostId: $0.hostId, itemId: $0.item.id) },
        String(localized: "Messages")
      )
    case .sender, .doneBlocking:
      return doneRoutes()
    }
  }

  private func doneRoutes() -> (routes: [InboxDetailRoute], label: String) {
    let entries = app.agentInbox.doneDaySections().flatMap(\.items)
    let routes: [InboxDetailRoute] = entries.map { entry in
      switch entry {
      case .message(let scoped): .message(hostId: scoped.hostId, itemId: scoped.item.id)
      case .blocking(let record): .doneBlocking(id: record.id)
      }
    }
    return (routes, String(shown: LocalizedStringResource("Inbox tab: Done", defaultValue: "Done")))
  }

  var body: some View {
    let section = sectionRoutes()
    let index = section.routes.firstIndex(of: current)
    let canPrev = (index ?? 0) > 0
    let canNext = index.map { $0 + 1 < section.routes.count } ?? false
    let positionText: String = {
      guard let index, !section.routes.isEmpty else { return section.label }
      return String(localized: "\(index + 1) of \(section.routes.count) · \(section.label)")
    }()

    Group {
      switch current {
      case .message(let hostId, let itemId):
        messagePage(hostId: hostId, itemId: itemId, routes: section.routes, index: index)
      case .sender:
        EmptyView()
      case .doneBlocking(let id):
        doneBlockingPage(recordId: id)
      }
    }
    .background(Palette.app)
    .yuyuScrollEdgeSoftTop()
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .toolbar {
      if !embedded {
        ToolbarItem(placement: .principal) {
          Text(verbatim: positionText)
            .font(Typography.scaled(13.5, .medium, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .monospacedDigit()
            .lineLimit(1)
            .modifier(TitleGround())
        }
      }
      if section.routes.count > 1 {
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button {
            step(-1, in: section.routes, from: index)
          } label: {
            Image(icon: .chevronUp)
          }
          .disabled(!canPrev || busy)
          .accessibilityLabel("Previous")

          Button {
            step(1, in: section.routes, from: index)
          } label: {
            Image(icon: .chevronDown)
          }
          .disabled(!canNext || busy)
          .accessibilityLabel("Next")
        }
      }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.safeAreaInsets.bottom
    } action: {
      bottomInset = $0
    }
    .onChange(of: initialRoute) { _, next in
      selectRoute(next)
    }
    .onChange(of: current, initial: true) { _, route in
      markRead(route)
    }
    .task(id: current) {
      await loadContext(for: current)
    }
  }

  // MARK: - Navigation & Draft Lifecycle

  private func selectRoute(_ route: InboxDetailRoute) {
    current = route
    inlineError = nil
  }

  private func step(_ delta: Int, in routes: [InboxDetailRoute], from index: Int?) {
    guard let index else { return }
    let nextIdx = index + delta
    guard routes.indices.contains(nextIdx) else { return }
    withAnimation(.snappy(duration: 0.2)) {
      selectRoute(routes[nextIdx])
    }
  }

  private func advanceAfterAction(from routes: [InboxDetailRoute], index: Int?) {
    let remaining = routes.filter { $0 != current }
    guard !remaining.isEmpty else {
      if !embedded { dismiss() }
      return
    }
    let nextIdx = min(index ?? 0, remaining.count - 1)
    withAnimation(.snappy(duration: 0.22)) {
      selectRoute(remaining[nextIdx])
    }
  }

  private func markRead(_ route: InboxDetailRoute) {
    guard case .message(let hostId, let itemId) = route,
      let scoped = app.agentInbox.item(hostId: hostId, itemId: itemId),
      scoped.item.unread, let host = app.host(hostId)
    else { return }
    app.agentInbox.markRead(host: host, item: scoped.item, unread: false)
  }

  private func loadContext(for route: InboxDetailRoute) async {
    switch route {
    case .message(let hostId, let itemId):
      guard let host = app.host(hostId), let scoped = app.agentInbox.item(hostId: hostId, itemId: itemId) else {
        return
      }
      let updatedAt = host.summary(scoped.item.sessionId)?.updatedAt ?? scoped.item.updatedAt
      await app.overview.loadSessionOutputs(host: host, sessionId: scoped.item.sessionId, updatedAt: updatedAt)
      if let taskId = scoped.item.taskId {
        await app.overview.loadTaskView(host: host, taskId: taskId)
      }
    case .sender, .doneBlocking:
      break
    }
  }

  // MARK: - 2. Non-Blocking AgentInboxItem Page (Open & Done)

  @ViewBuilder
  private func messagePage(hostId: String, itemId: String, routes: [InboxDetailRoute], index: Int?) -> some View {
    if let scoped = app.agentInbox.item(hostId: hostId, itemId: itemId) {
      let item = scoped.item
      let route = InboxDetailRoute.message(hostId: hostId, itemId: itemId)
      let draft = app.agentInbox[draft: route]
      let host = app.host(hostId)
      let bot = item.botId.flatMap { host?.bot($0) }
      let summary = host?.summary(item.sessionId)
      let task = item.taskId.flatMap { host?.tasks[$0] }
      let agentId = item.agentId ?? item.harness ?? summary?.agentId
      let agentName = bot?.name ?? item.agentName ?? host?.agentName(agentId ?? "") ?? String(localized: "Agent")
      let projectPath = item.projectPath ?? task?.projectPath ?? summary?.projectPath
      let projectName =
        projectPath.map { host?.projectName($0) ?? URL(fileURLWithPath: $0).lastPathComponent }
        ?? String(localized: "No project")
      let projectIcon = projectPath.flatMap { host?.projectIcon($0) }
      let branch = summary?.branch
      let errMsg = inlineError ?? app.agentInbox.error(for: scoped.id)

      ZStack(alignment: .bottom) {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            readingHeader(
              agentId: agentId,
              bot: bot,
              agentName: agentName,
              host: host,
              tagLabel: InboxCopy.messageTagString(item.kind),
              tagTone: item.kind.tone,
              timestampMs: item.status == .done ? item.doneAt : item.createdAt,
              title: item.title,
              projectName: projectName,
              projectIcon: projectIcon,
              branch: branch
            )

            if let context = item.context, !context.isEmpty {
              reportText(context, host: host)
                .foregroundStyle(Palette.ink)
                .lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 20)
                .padding(.top, 14)
            }

            if item.status == .done {
              messageDoneBanner(item: item)
              if draft.hasNote {
                VStack(alignment: .leading, spacing: 6) {
                  Text("Draft")
                    .font(Typography.scaled(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink3)
                  Text(verbatim: draft.text)
                    .textSelection(.enabled)
                }
                .padding(.horizontal, 20)
                .padding(.top, 14)
              }
            }

            if let link = item.link {
              messageLinkCard(link: link, host: host)
                .padding(.horizontal, 16)
                .padding(.top, 16)
            }

            if let options = item.options, !options.isEmpty {
              messageOptionsView(item: item, options: options, host: host)
            }

            if let facts = item.facts, !facts.isEmpty {
              let rows = facts.enumerated().map { idx, fact in
                InboxFactRowData(
                  id: "\(idx):\(fact.label)",
                  label: fact.label,
                  value: fact.value,
                  mono: fact.mono == true,
                  danger: item.kind == .failed && idx == facts.count - 1 && fact.mono != true
                )
              }
              InboxFactsCard(rows: rows)
                .padding(.horizontal, 16)
                .padding(.top, 16)
            }

            if let artifacts = item.artifacts, !artifacts.isEmpty, let host {
              messageArtifactsCard(artifacts: artifacts, host: host)
                .padding(.horizontal, 16)
                .padding(.top, 16)
            }

            if item.status == .open, let suggestions = item.suggestions, !suggestions.isEmpty {
              InboxFlowChips(spacing: 8, lineSpacing: 8) {
                ForEach(suggestions.prefix(6), id: \.self) { chip in
                  let active = draft.suggestion == chip
                  Button {
                    withAnimation(.snappy(duration: 0.16)) {
                      app.agentInbox[draft: route].toggleSuggestion(chip)
                    }
                  } label: {
                    Text(verbatim: chip)
                      .font(Typography.scaled(15, active ? .medium : .regular, relativeTo: .subheadline))
                      .foregroundStyle(active ? Palette.primaryInk : Palette.ink)
                      .padding(.horizontal, 14)
                      .frame(height: 36)
                      .background(
                        active ? Palette.primaryBg : Palette.card,
                        in: Capsule()
                      )
                      .overlay(
                        Capsule()
                          .strokeBorder(active ? Palette.control : Palette.line, lineWidth: active ? 1 : 0.5)
                      )
                      .shadow(color: .black.opacity(active ? 0 : 0.04), radius: 2, y: 1)
                  }
                  .buttonStyle(.plain)
                }
              }
              .padding(.horizontal, 20)
              .padding(.top, 16)
            }

            if item.status == .open {
              messageInfoNote(item: item, agentName: agentName, summary: summary, task: task)
            }

            if let errMsg, !errMsg.isEmpty {
              Banner(tone: .bad, icon: .alert) {
                Text(verbatim: errMsg).fixedSize(horizontal: false, vertical: true)
              }
              .padding(.horizontal, 20)
              .padding(.top, 12)
            }

            messageTaskCard(item: item, host: host, task: task, summary: summary)
              .padding(.horizontal, 16)
              .padding(.top, 20)

            Color.clear.frame(height: dockHeight + 36)
          }
        }

        if item.status == .open {
          messageOpenDock(item: item, host: host, agentName: agentName, route: route, routes: routes, index: index)
            .id(route)
            .onGeometryChange(for: CGFloat.self) {
              $0.size.height
            } action: {
              dockHeight = max(84, $0)
            }
        } else {
          messageDoneDock(item: item, host: host, routes: routes, index: index)
            .onGeometryChange(for: CGFloat.self) {
              $0.size.height
            } action: {
              dockHeight = max(72, $0)
            }
        }
      }
    } else {
      missingState
    }
  }

  private func messageDoneBanner(item: AgentInboxItem) -> some View {
    let outcome = InboxCopy.doneOutcome(for: item)
    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        InboxDoneOutcomeTag(text: outcome.label, tone: outcome.tone)
        Spacer(minLength: 0)
        Text(verbatim: InboxCopy.doneClock(item.doneAt))
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
          .monospacedDigit()
      }
      if let text = item.done?.outcomeText, !text.isEmpty, text != outcome.label {
        Text(verbatim: text)
          .font(Typography.scaled(14, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(14)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .padding(.horizontal, 16)
    .padding(.top, 16)
  }

  @ViewBuilder private func reportText(_ text: String, host: HostModel?) -> some View {
    let font = Typography.scaled(16, relativeTo: .body)
    if ArtifactLink.isMentioned(in: text) {
      MarkdownText(markdown: text, font: font)
        .environment(\.artifactLinkHost, host)
    } else {
      Text(verbatim: text).font(font)
    }
  }

  private func messageLinkCard(link: AgentInboxLink, host: HostModel?) -> some View {
    Button {
      guard let url = URL(string: link.url) else { return }
      if let artifact = ArtifactLink(url) {
        app.openArtifact(artifact, on: host)
      } else {
        openURL(url)
      }
    } label: {
      HStack(spacing: 12) {
        Image(icon: .external)
          .font(Typography.icon(19))
          .foregroundStyle(Palette.ink)
          .frame(width: 24)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: link.label)
            .font(Typography.scaled(15.5, .medium, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          Text(verbatim: link.subtitle ?? (URL(string: link.url)?.host ?? link.url))
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
        Spacer(minLength: 4)
        Image(icon: .chevronRight)
          .font(Typography.icon(15))
          .foregroundStyle(Palette.faint)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(minHeight: 58)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .strokeBorder(Palette.line, lineWidth: 0.5)
      )
      .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
    .buttonStyle(RowPressStyle())
  }

  @ViewBuilder
  private func messageOptionsView(item: AgentInboxItem, options: [AgentInboxOption], host: HostModel?) -> some View {
    let route = current
    let isDone = item.status == .done
    let doneOptionId: String? = {
      if case .reply(let opt, _)? = item.done?.answer { return opt }
      return nil
    }()
    let activeId =
      isDone ? (doneOptionId ?? item.recommendedOption?.id) : app.agentInbox[draft: route].activeOption(for: item)?.id
    let useThreeColumnGrid =
      (item.renderKind == .pick || item.kind == .defaultChosen || item.hasVisualPreviews)
      && options.count <= 3
      && !options.contains { !($0.pros ?? []).isEmpty || !($0.cons ?? []).isEmpty }

    if useThreeColumnGrid {
      let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: max(2, min(3, options.count)))
      LazyVGrid(columns: columns, spacing: 10) {
        ForEach(options) { option in
          let isOn = option.id == activeId
          Button {
            guard !isDone else { return }
            withAnimation(.snappy(duration: 0.16)) { app.agentInbox[draft: route].selectedOptionId = option.id }
          } label: {
            VStack(alignment: .leading, spacing: 0) {
              ZStack(alignment: .topTrailing) {
                InboxOptionPreviewView(option: option, sessionId: item.sessionId, host: host)
                  .frame(height: 86)
                  .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                if isOn {
                  Image(icon: .check)
                    .font(Typography.icon(12, .bold))
                    .foregroundStyle(Palette.onFill)
                    .frame(width: 22, height: 22)
                    .background(Palette.control, in: Circle())
                    .padding(6)
                }
              }
              Text(verbatim: option.title)
                .font(Typography.scaled(14, .semibold, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
                .padding(.top, 8)
              if let summary = option.summary, !summary.isEmpty {
                Text(verbatim: summary)
                  .font(Typography.scaled(12.5, relativeTo: .caption))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(2)
              }
              if option.recommended == true {
                Text("Recommended")
                  .font(Typography.scaled(11, .medium, relativeTo: .caption2))
                  .lineLimit(1)
                  .minimumScaleFactor(0.8)
                  .foregroundStyle(Palette.primaryInk)
                  .padding(.horizontal, 5)
                  .frame(height: 19)
                  .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                  .padding(.top, 6)
              }
            }
            .padding(8)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(isOn ? Palette.control : Palette.line, lineWidth: isOn ? 2 : 0.5)
            )
            .background {
              if isOn {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                  .fill(Palette.controlTint)
                  .padding(-4)
              }
            }
          }
          .buttonStyle(.plain)
          .disabled(isDone)
        }
      }
      .padding(.horizontal, 20)
      .padding(.top, 16)
    } else {
      VStack(spacing: 8) {
        ForEach(Array(options.enumerated()), id: \.element.id) { idx, option in
          let isOn = option.id == activeId
          let pros = (option.pros ?? []).prefix(3)
          let cons = (option.cons ?? []).prefix(3)
          Button {
            guard !isDone else { return }
            withAnimation(.snappy(duration: 0.16)) { app.agentInbox[draft: route].selectedOptionId = option.id }
          } label: {
            HStack(alignment: .top, spacing: 10) {
              Text(verbatim: "\(idx + 1)")
                .font(Typography.scaled(13, .semibold, relativeTo: .caption))
                .foregroundStyle(isOn ? Palette.onFill : Palette.ink2)
                .frame(width: 24, height: 24)
                .background(isOn ? Palette.control : Palette.subtle, in: Circle())
                .padding(.top, 1)

              VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                  Text(verbatim: option.title)
                    .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
                    .foregroundStyle(Palette.ink)
                  if option.recommended == true {
                    Text("Recommended")
                      .font(Typography.scaled(11.5, .medium, relativeTo: .caption2))
                      .foregroundStyle(Palette.primaryInk)
                      .padding(.horizontal, 6)
                      .frame(height: 19)
                      .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                  }
                }
                if let summary = option.summary, !summary.isEmpty {
                  Text(verbatim: summary)
                    .font(Typography.scaled(13.5, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink3)
                    .fixedSize(horizontal: false, vertical: true)
                }
                if isOn && (!pros.isEmpty || !cons.isEmpty) {
                  VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(pros), id: \.self) { pro in
                      HStack(alignment: .top, spacing: 5) {
                        Text(verbatim: "+").fontWeight(.semibold).foregroundStyle(Palette.success)
                        Text(verbatim: pro).foregroundStyle(Palette.ink2)
                      }
                      .font(Typography.scaled(13, relativeTo: .footnote))
                    }
                    ForEach(Array(cons), id: \.self) { con in
                      HStack(alignment: .top, spacing: 5) {
                        Text(verbatim: "–").fontWeight(.semibold).foregroundStyle(Palette.danger)
                        Text(verbatim: con).foregroundStyle(Palette.ink2)
                      }
                      .font(Typography.scaled(13, relativeTo: .footnote))
                    }
                  }
                  .padding(.top, 4)
                }
              }
              Spacer(minLength: 0)
            }
            .padding(12)
            .background(
              isOn ? Palette.controlTint : Palette.card,
              in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .overlay(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(isOn ? Palette.control : Palette.line, lineWidth: isOn ? 1.5 : 0.5)
            )
          }
          .buttonStyle(.plain)
          .disabled(isDone)
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 16)
    }
  }

  private func messageArtifactsCard(artifacts: [AgentInboxArtifact], host: HostModel) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(artifacts.enumerated()), id: \.element.id) { idx, artifact in
        if idx > 0 {
          Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 46)
        }
        Button {
          app.open(.artifact(hostId: host.id, id: artifact.id, sheet: nil))
        } label: {
          HStack(spacing: 12) {
            Image(icon: .artifacts)
              .font(Typography.icon(18))
              .foregroundStyle(Palette.iconInk)
              .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: artifact.title)
                .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
              let meta = [artifact.kind, artifact.version.map { "v\($0)" }].compactMap { $0 }.joined(separator: " · ")
              Text(verbatim: meta.isEmpty ? String(localized: "Artifact") : meta)
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
            }
            Spacer(minLength: 4)
            Image(icon: .chevronRight).font(Typography.icon(15)).foregroundStyle(Palette.faint)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 10)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
      }
    }
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  @ViewBuilder
  private func messageInfoNote(
    item: AgentInboxItem, agentName: String, summary: SessionSummary?, task: TaskSummary?
  ) -> some View {
    let noteText: String? = {
      switch item.kind {
      case .defaultChosen:
        if let rec = item.recommendedOption {
          return String(localized: "\(agentName) kept working with \(rec.title). This does not stop it.")
        }
        return String(localized: "\(agentName) kept working with the default. This does not stop it.")
      case .handOff:
        let isRunning = (task?.status == .running) || (summary?.working == true)
        return isRunning
          ? String(localized: "The session is running. Your answer goes back to it.")
          : String(localized: "The session finished. Your answer goes back to it.")
      default:
        return nil
      }
    }()

    if let noteText {
      HStack(alignment: .top, spacing: 6) {
        Image(icon: .info)
          .font(Typography.icon(14))
          .padding(.top, 1)
        Text(verbatim: noteText)
      }
      .font(Typography.scaled(13, relativeTo: .footnote))
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 20)
      .padding(.top, 12)
    }
  }

  @ViewBuilder
  private func messageTaskCard(
    item: AgentInboxItem, host: HostModel?, task: TaskSummary?, summary: SessionSummary?
  ) -> some View {
    // Non-blocking messages NEVER show "Waiting on you"; always show the real live task/session status.
    let status: InboxTaskCardStatus = {
      if let task {
        if task.error { return .failed }
        switch task.status {
        case .running: return .running
        case .done: return .finished
        case .dropped, .cancelled, .unknown: return .paused
        }
      }
      if let summary {
        if summary.status == .failed || summary.attention == .error { return .failed }
        if summary.working { return .running }
        if summary.lastTurn?.reason == .cancelled { return .paused }
        return .finished
      }
      return item.kind == .failed ? .failed : .finished
    }()

    let ringStates: [StepState] = {
      if let task, !task.steps.isEmpty { return task.steps.map(\.state) }
      if let summary { return sessionRingStates(summary: summary, waiting: false) }
      switch status {
      case .running: return [.running]
      case .finished: return [.done]
      case .failed: return [.error]
      case .paused, .waitingOnYou: return [.waiting]
      }
    }()

    let title = task?.title ?? (item.taskTitle.isEmpty ? (summary?.shownTitle ?? item.title) : item.taskTitle)
    let subtitle: String = {
      var parts: [String] = []
      if let task, !task.steps.isEmpty {
        let done = task.steps.count { $0.state == .done }
        if task.status == .running {
          parts.append(String(localized: "Step \(task.workflowStepAt) of \(task.steps.count)"))
        } else {
          parts.append(String(localized: "\(done) of \(task.steps.count) steps"))
        }
      } else if let summary, let plan = summary.plan, plan.total > 0 {
        if status == .running {
          let at = min(plan.total, plan.done + 1)
          parts.append(String(localized: "Step \(at) of \(plan.total)"))
        } else {
          parts.append(String(localized: "\(plan.done) of \(plan.total) steps"))
        }
      }
      if let pr = summary?.pr {
        parts.append(String(localized: "PR #\(pr.number)"))
      } else {
        let count =
          item.artifacts?.count
          ?? (host.flatMap { app.overview.outputs(hostId: $0.id, sessionId: item.sessionId)?.artifacts.count } ?? 0)
        if count == 1 {
          parts.append(String(localized: "1 artifact"))
        } else if count > 1 {
          parts.append(String(localized: "\(count) artifacts"))
        }
      }
      if parts.isEmpty {
        return task != nil ? String(localized: "Open task") : String(localized: "Open session")
      }
      return parts.joined(separator: " · ")
    }()

    InboxTaskSummaryCard(
      title: title,
      subtitle: subtitle,
      status: status,
      ringStates: ringStates,
      ended: status == .paused
    ) {
      guard let host else { return }
      if let task {
        app.open(TaskRef(hostId: host.id, taskId: task.id))
      } else if let botId = item.botId {
        app.open(BotRef(hostId: host.id, botId: botId))
      } else {
        app.open(SessionRef(hostId: host.id, sessionId: item.sessionId), regular: splitCanDockColumns)
      }
    }
  }

  @ViewBuilder
  private func messageOpenDock(
    item: AgentInboxItem, host: HostModel?, agentName: String, route: InboxDetailRoute,
    routes: [InboxDetailRoute], index: Int?
  ) -> some View {
    let connected = host?.state.isConnected == true
    let draft = app.agentInbox[draft: route]
    let replyText = draft.reply
    let trimmed = replyText.trimmingCharacters(in: .whitespacesAndNewlines)
    let activeOption = draft.activeOption(for: item)
    let recommendedOption = item.recommendedOption
    let isPick = item.renderKind == .pick || item.kind == .defaultChosen
    let isApproval = item.renderKind == .approval
    let isQuestion = item.renderKind == .question && (item.options?.isEmpty ?? true)
    let placeholder =
      isQuestion
      ? String(localized: "Answer \(agentName)")
      : String(localized: "Add a note for \(agentName)")

    InboxGlassDock(
      placeholder: placeholder,
      draft: Binding(
        get: { app.agentInbox[draft: route] },
        set: { app.agentInbox[draft: route] = $0 }
      ),
      canSendText: !trimmed.isEmpty && connected && !busy,
      onSendText: {
        guard let host else { return }
        submitMessageAnswer(
          host: host,
          item: item,
          draft: draft,
          answer: .reply(option: activeOption?.id, text: trimmed),
          label: nil,
          routes: routes,
          index: index
        )
      }
    ) {
      HStack(spacing: 8) {
        Button(LocalizedStringResource("Inbox action: Later", defaultValue: "Later").shown) {
          guard let host else { return }
          submitMessageLater(host: host, item: item, routes: routes, index: index)
        }
        .buttonStyle(OverviewDockButtonStyle(kind: .later))
        .frame(maxWidth: 88)
        .disabled(!connected || busy)

        if isPick, let activeOption {
          let keepingDefault =
            item.kind == .defaultChosen && activeOption.id == recommendedOption?.id && trimmed.isEmpty
          let buttonTitle: String =
            keepingDefault
            ? String(localized: "Send · keep \(activeOption.title)")
            : String(localized: "Send · \(activeOption.title)")
          Button {
            guard let host else { return }
            let answerLabel = keepingDefault ? String(localized: "Kept the default") : nil
            submitMessageAnswer(
              host: host,
              item: item,
              draft: draft,
              answer: .reply(option: activeOption.id, text: trimmed.isEmpty ? nil : trimmed),
              label: answerLabel,
              routes: routes,
              index: index
            )
          } label: {
            HStack(spacing: 6) {
              Image(icon: .send).font(Typography.icon(15, .medium))
              Text(verbatim: buttonTitle)
            }
          }
          .buttonStyle(OverviewDockButtonStyle(kind: .primary))
          .disabled(!connected || busy)
        } else if isApproval {
          Button {
            guard let host else { return }
            let submission = AgentInboxApprovalSubmission.resolve(action: .decline, note: replyText)
            submitMessageAnswer(
              host: host,
              item: item,
              draft: draft,
              answer: submission.answer,
              label: approvalLabelText(submission.label),
              routes: routes,
              index: index
            )
          } label: {
            HStack(spacing: 5) {
              Image(icon: .close).font(Typography.icon(15, .semibold)).foregroundStyle(Palette.dangerStrong)
              Text("Decline")
            }
          }
          .buttonStyle(OverviewDockButtonStyle(kind: .secondary))
          .disabled(!connected || busy)

          let submission = AgentInboxApprovalSubmission.resolve(action: .primary, note: replyText)
          Button {
            guard let host else { return }
            submitMessageAnswer(
              host: host,
              item: item,
              draft: draft,
              answer: submission.answer,
              label: approvalLabelText(submission.label),
              routes: routes,
              index: index
            )
          } label: {
            HStack(spacing: 5) {
              Image(icon: .check).font(Typography.icon(15, .semibold))
              Text(submission.consumesNote ? "Send" : "Approve")
            }
          }
          .buttonStyle(OverviewDockButtonStyle(kind: .primary))
          .disabled(!connected || busy)
        } else if isQuestion {
          if !trimmed.isEmpty {
            Button {
              guard let host else { return }
              submitMessageAnswer(
                host: host,
                item: item,
                draft: draft,
                answer: .reply(option: nil, text: trimmed),
                label: nil,
                routes: routes,
                index: index
              )
            } label: {
              HStack(spacing: 6) {
                Image(icon: .send).font(Typography.icon(15, .medium))
                Text("Send")
              }
            }
            .buttonStyle(OverviewDockButtonStyle(kind: .primary))
            .disabled(!connected || busy)
          } else {
            Button {
              guard let host else { return }
              submitMessageArchive(host: host, item: item, routes: routes, index: index)
            } label: {
              HStack(spacing: 6) {
                Image(icon: .archive).font(Typography.icon(16))
                Text("Archive")
              }
            }
            .buttonStyle(OverviewDockButtonStyle(kind: .secondary))
            .disabled(!connected || busy)
          }
        } else {
          Button {
            guard let host else { return }
            submitMessageArchive(host: host, item: item, routes: routes, index: index)
          } label: {
            HStack(spacing: 5) {
              Image(icon: .archive).font(Typography.icon(15))
              Text("Archive")
            }
          }
          .buttonStyle(OverviewDockButtonStyle(kind: .secondary))
          .disabled(!connected || busy)

          Button {
            guard let host else { return }
            submitMessageAnswer(
              host: host,
              item: item,
              draft: draft,
              answer: .reply(option: activeOption?.id, text: trimmed.isEmpty ? nil : trimmed),
              label: nil,
              routes: routes,
              index: index
            )
          } label: {
            HStack(spacing: 5) {
              Image(icon: .send).font(Typography.icon(15, .medium))
              Text("Send")
            }
          }
          .buttonStyle(OverviewDockButtonStyle(kind: .primary))
          .disabled(!connected || busy || (activeOption == nil && trimmed.isEmpty))
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.bottom, dockBottomPadding)
  }

  @ViewBuilder
  private func messageDoneDock(
    item: AgentInboxItem, host: HostModel?, routes: [InboxDetailRoute], index: Int?
  ) -> some View {
    let connected = host?.state.isConnected == true
    HStack(spacing: 8) {
      Button {
        guard let host else { return }
        let route = InboxDetailRoute.message(hostId: host.id, itemId: item.id)
        guard !busy, current == route else { return }
        busy = true
        Task { @MainActor in
          defer { busy = false }
          let ok = await app.agentInbox.reopen(host: host, item: item)
          if ok, current == route, !app.agentInbox[draft: route].hasNote {
            advanceAfterAction(from: routes, index: index)
          }
        }
      } label: {
        HStack(spacing: 6) {
          Image(icon: .undo).font(Typography.icon(15))
          Text("Reopen")
        }
      }
      .buttonStyle(OverviewDockButtonStyle(kind: .secondary))
      .disabled(!connected || busy)

      if let host {
        Button {
          if let taskId = item.taskId {
            app.open(TaskRef(hostId: host.id, taskId: taskId))
          } else {
            app.open(SessionRef(hostId: host.id, sessionId: item.sessionId), regular: splitCanDockColumns)
          }
        } label: {
          Text(item.taskId != nil ? "Open task" : "Open session")
        }
        .buttonStyle(OverviewDockButtonStyle(kind: .primary))
      }
    }
    .padding(8)
    .yuyuGlass(in: RoundedRectangle(cornerRadius: 28, style: .continuous), fallback: .tray)
    .padding(.horizontal, 12)
    .padding(.bottom, dockBottomPadding)
  }

  private func approvalLabelText(_ label: AgentInboxApprovalLabel?) -> String? {
    switch label {
    case .approved: String(localized: "Approved")
    case .declined: String(localized: "Declined")
    case nil: nil
    }
  }

  private func submitMessageAnswer(
    host: HostModel,
    item: AgentInboxItem,
    draft: InboxReplyDraft,
    answer: AgentInboxAnswer,
    label: String?,
    routes: [InboxDetailRoute],
    index: Int?
  ) {
    let route = InboxDetailRoute.message(hostId: host.id, itemId: item.id)
    // A text field can commit a change before SwiftUI replaces the previous button action.
    guard !busy, current == route, app.agentInbox[draft: route] == draft else { return }
    busy = true
    inlineError = nil
    Task { @MainActor in
      defer { busy = false }
      let ok = await app.agentInbox.answer(host: host, item: item, answer: answer, draft: draft, label: label)
      if ok, current == route, !app.agentInbox[draft: route].hasNote {
        advanceAfterAction(from: routes, index: index)
      }
    }
  }

  private func submitMessageArchive(
    host: HostModel, item: AgentInboxItem, routes: [InboxDetailRoute], index: Int?
  ) {
    let route = InboxDetailRoute.message(hostId: host.id, itemId: item.id)
    guard !busy, current == route else { return }
    busy = true
    inlineError = nil
    Task { @MainActor in
      defer { busy = false }
      let ok = await app.agentInbox.archive(host: host, item: item)
      if ok, current == route { advanceAfterAction(from: routes, index: index) }
    }
  }

  private func submitMessageLater(
    host: HostModel, item: AgentInboxItem, routes: [InboxDetailRoute], index: Int?
  ) {
    let route = InboxDetailRoute.message(hostId: host.id, itemId: item.id)
    guard !busy, current == route else { return }
    busy = true
    inlineError = nil
    Task { @MainActor in
      defer { busy = false }
      let ok = await app.agentInbox.later(host: host, item: item)
      if ok, current == route { advanceAfterAction(from: routes, index: index) }
    }
  }

  // MARK: - 3. Done Blocking Record Page

  @ViewBuilder
  private func doneBlockingPage(recordId: String) -> some View {
    if let record = app.agentInbox.doneBlockingRecord(id: recordId) {
      let host = app.host(record.hostId)
      let bot = record.botId.flatMap { host?.bot($0) }
      let summary = record.sessionId.flatMap { host?.summary($0) }
      let task = record.taskId.flatMap { host?.tasks[$0] }

      ZStack(alignment: .bottom) {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            readingHeader(
              agentId: record.agentId,
              bot: bot,
              agentName: record.agentName,
              host: host,
              tagLabel: record.tagLabel,
              tagTone: record.tagTone,
              timestampMs: record.answeredAt,
              title: record.title,
              projectName: record.projectName,
              projectIcon: nil,
              branch: record.branch
            )

            if let context = record.context, !context.isEmpty {
              reportText(context, host: host)
                .foregroundStyle(Palette.ink)
                .lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 20)
                .padding(.top, 14)
            }

            HStack(spacing: 8) {
              InboxDoneOutcomeTag(text: record.outcomeLabel, tone: record.outcomeTone)
              Spacer(minLength: 0)
              Text(verbatim: InboxCopy.doneClock(record.answeredAt))
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
                .monospacedDigit()
            }
            .padding(14)
            .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.horizontal, 16)
            .padding(.top, 16)

            if let host {
              let taskStatus: InboxTaskCardStatus =
                task?.status == .running || summary?.working == true ? .running : .finished
              InboxTaskSummaryCard(
                title: task?.title ?? record.taskTitle,
                subtitle: task != nil ? String(localized: "Open task") : String(localized: "Open session"),
                status: taskStatus,
                ringStates: task?.steps.map(\.state) ?? [.done],
                ended: false
              ) {
                if let taskId = record.taskId {
                  app.open(TaskRef(hostId: host.id, taskId: taskId))
                } else if let sessionId = record.sessionId {
                  app.open(SessionRef(hostId: host.id, sessionId: sessionId), regular: splitCanDockColumns)
                }
              }
              .padding(.horizontal, 16)
              .padding(.top, 20)
            }

            Color.clear.frame(height: 110)
          }
        }

        if let host, record.taskId != nil || record.sessionId != nil {
          Button {
            if let taskId = record.taskId {
              app.open(TaskRef(hostId: host.id, taskId: taskId))
            } else if let sessionId = record.sessionId {
              app.open(SessionRef(hostId: host.id, sessionId: sessionId), regular: splitCanDockColumns)
            }
          } label: {
            Text(record.taskId != nil ? "Open task" : "Open session")
          }
          .buttonStyle(OverviewDockButtonStyle(kind: .primary))
          .padding(8)
          .yuyuGlass(in: RoundedRectangle(cornerRadius: 28, style: .continuous), fallback: .tray)
          .padding(.horizontal, 12)
          .padding(.bottom, dockBottomPadding)
        }
      }
    } else {
      missingState
    }
  }

  // MARK: - Shared Header & Helpers

  private func readingHeader(
    agentId: String?,
    bot: BotView?,
    botHost: HostModel? = nil,
    agentName: String,
    host: HostModel?,
    tagLabel: String,
    tagTone: AgentInboxTone,
    timestampMs: Double,
    title: String,
    projectName: String,
    projectIcon: ProjectIcon?,
    branch: String?
  ) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        InboxAgentMark(
          agentId: agentId,
          bot: bot,
          botFallbackName: agentName,
          host: botHost ?? host,
          size: 26
        )
        Text(verbatim: agentName)
          .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        InboxTagPill(text: tagLabel, tone: tagTone)
        Spacer(minLength: 4)
        TimelineView(.periodic(from: .now, by: 30)) { context in
          Text(verbatim: RelativeTime.short(host?.clock.local(timestampMs) ?? timestampMs, now: context.date))
            .font(Typography.scaled(14, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3)
            .monospacedDigit()
            .fixedSize()
        }
      }

      Text(verbatim: title)
        .font(Typography.scaled(23, .semibold, relativeTo: .title2))
        .tracking(-0.5)
        .foregroundStyle(Palette.ink)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 12)

      HStack(spacing: 5) {
        if let projectIcon {
          ProjectIconMark(
            icon: projectIcon,
            size: 14,
            fallback: .line(Palette.folder),
            defaultIconTint: Palette.folder,
            relativeTo: .footnote
          )
          .fixedSize()
        } else {
          Image(icon: .folder)
            .font(Typography.icon(14))
            .foregroundStyle(Palette.folder)
            .fixedSize()
        }
        Text(verbatim: projectName)
          .lineLimit(1)
        if let branch, !branch.isEmpty {
          Text(verbatim: "·")
          Image(icon: .branch)
            .font(Typography.icon(13))
            .fixedSize()
          Text(verbatim: branch)
            .lineLimit(1)
        }
        if let host {
          Text(verbatim: "·")
          HostIcon(host.info, size: 12, relativeTo: .caption)
            .fixedSize()
          Text(verbatim: host.displayName)
            .lineLimit(1)
        }
      }
      .font(Typography.scaled(13.5, relativeTo: .footnote))
      .foregroundStyle(Palette.ink3)
      .padding(.top, 6)
    }
    .padding(.horizontal, 20)
    .padding(.top, 8)
  }

  private func sessionRingStates(summary: SessionSummary?, waiting: Bool) -> [StepState] {
    if let plan = summary?.plan, plan.total > 0 {
      let currentIdx = plan.current?.index ?? min(plan.done, plan.total - 1)
      return (0..<plan.total).map { idx in
        if idx < plan.done { return .done }
        if idx == currentIdx {
          if waiting { return .needsYou }
          return summary?.working == true ? .running : .done
        }
        return .notReached
      }
    }
    if waiting { return [.needsYou] }
    if summary?.working == true { return [.running] }
    if summary?.status == .failed { return [.error] }
    return [.done]
  }

  private var dockBottomPadding: CGFloat {
    if #available(iOS 26.0, *) { max(6, 20 - bottomInset) } else { 8 }
  }

  private var missingState: some View {
    ContentUnavailableView("Not found", image: .eyeOff)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

// MARK: - Bottom Liquid Glass Dock

/// Floating Liquid Glass bottom dock matching `.ix-dock` (`g15-inbox-perm`, `m-pick`, `m-handoff`):
/// rounded reply/note text field with circular send arrow on top, action buttons row underneath.
private struct InboxGlassDock<Actions: View>: View {
  let placeholder: String
  @Binding var draft: InboxReplyDraft
  let canSendText: Bool
  let onSendText: () -> Void
  @ViewBuilder var actions: Actions

  var body: some View {
    VStack(spacing: 8) {
      HStack(spacing: 8) {
        Group {
          if let suggestion = draft.suggestion, !draft.text.isEmpty {
            Button {
              draft.toggleSuggestion(suggestion)
            } label: {
              HStack {
                Text(verbatim: suggestion)
                  .multilineTextAlignment(.leading)
                  .frame(maxWidth: .infinity, alignment: .leading)
                Image(icon: .close)
              }
            }
            .buttonStyle(.plain)
            .accessibilityHint("Cancel")
          } else {
            TextField(placeholder, text: Binding(get: { draft.reply }, set: { draft.text = $0 }), axis: .vertical)
              .submitLabel(.send)
              .onSubmit {
                if canSendText { onSendText() }
              }
          }
        }
        .lineLimit(1...4)
        .font(Typography.scaled(15.5, relativeTo: .body))
        .foregroundStyle(Palette.ink)

        Button(action: onSendText) {
          Image(icon: .send)
            .font(Typography.icon(15, .medium))
            .foregroundStyle(canSendText ? Palette.onFill : Palette.faint)
            .frame(width: 30, height: 30)
            .background(canSendText ? Palette.control : Palette.subtle, in: Circle())
        }
        .buttonStyle(.plain)
        .disabled(!canSendText)
        .accessibilityLabel("Send")
      }
      .padding(.leading, 14)
      .padding(.trailing, 6)
      .padding(.vertical, 6)
      .frame(minHeight: 42)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .strokeBorder(Palette.line, lineWidth: 0.75)
      )

      actions
    }
    .padding(8)
    .yuyuGlass(in: RoundedRectangle(cornerRadius: 28, style: .continuous), fallback: .tray)
  }
}

/// Dock action button matching `.ix-acts .btn` (`height: 46pt`, `radius: 20pt`, `16pt medium`).
private struct OverviewDockButtonStyle: PrimitiveButtonStyle {
  let kind: InboxDockButtonLook.Kind

  func makeBody(configuration: Configuration) -> some View {
    AskingButtonStyle(look: InboxDockButtonLook(kind: kind)).makeBody(configuration: configuration)
  }
}

private struct InboxDockButtonLook: ButtonStyle {
  enum Kind {
    case later
    case secondary
    case primary
    case dangerOutline
  }

  let kind: Kind
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
    configuration.label
      .font(Typography.scaled(16, .medium, relativeTo: .body))
      .lineLimit(1)
      .minimumScaleFactor(0.82)
      .foregroundStyle(ink)
      .loadingInk(ink)
      .padding(.horizontal, 12)
      .frame(maxWidth: .infinity, minHeight: 46)
      .background {
        switch kind {
        case .later:
          Color.clear
        case .secondary:
          shape.fill(Palette.card)
            .overlay(shape.strokeBorder(Palette.line, lineWidth: 0.75))
            .shadow(color: .black.opacity(0.05), radius: 2, y: 1)
        case .primary:
          shape.fill(Palette.primaryBg)
        case .dangerOutline:
          shape.fill(configuration.isPressed ? Palette.dangerTint : Palette.card)
            .overlay(shape.strokeBorder(Palette.dangerBorder, lineWidth: 1))
            .shadow(color: .black.opacity(0.05), radius: 2, y: 1)
        }
      }
      .contentShape(shape)
      .opacity(configuration.isPressed ? (kind == .dangerOutline ? 1 : 0.72) : (isEnabled ? 1 : 0.45))
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }

  private var ink: Color {
    switch kind {
    case .later: Palette.ink2
    case .secondary: Palette.ink
    case .primary: Palette.primaryInk
    case .dangerOutline: Palette.danger
    }
  }
}
