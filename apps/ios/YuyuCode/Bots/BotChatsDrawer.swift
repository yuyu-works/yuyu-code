import SwiftUI
import YuyuKit

nonisolated enum BotChatsPage: String, Identifiable, Hashable, Sendable {
  case chats, dispatched, archived
  var id: String { rawValue }
}

struct BotChatsDrawer: View {
  let host: HostModel
  let botId: String
  let current: String?
  let start: (() -> Void)?
  let open: (String) -> Void
  @Environment(AppModel.self) private var app
  @State private var actions = BotChatActions()
  @State private var page: BotChatsPage
  @State private var query = ""
  @State private var selecting = false
  @State private var chosen: Set<String> = []
  @State private var deleting: [BotChatTarget]?
  @State private var attempt = 0
  @State private var loading = false
  @State private var failed = false
  @State private var expansion = SessionListExpansionState<ExpansionScope, BotListGroup>()

  private nonisolated struct ExpansionScope: Hashable, Sendable {
    let hostId: String
    let botId: String
    let page: BotChatsPage
  }

  private struct ExpansionSync: Equatable {
    let scope: ExpansionScope
    let slots: [SessionListGroupSlot<BotListGroup>]
    let searching: Bool
  }

  private struct Load: Equatable {
    let host: ObjectIdentifier
    let connection: Int
    let account: String?
    let store: ObjectIdentifier
    let botId: String
    let createdAt: Double
    let page: BotChatsPage
    let active: Bool
    let attempt: Int
  }

  init(
    host: HostModel, botId: String, page: BotChatsPage = .chats, current: String? = nil, start: (() -> Void)? = nil,
    open: @escaping (String) -> Void
  ) {
    self.host = host
    self.botId = botId
    self.current = current
    self.start = start
    self.open = open
    _page = State(initialValue: page)
    #if DEBUG
      if botId == "b-many" {
        if BotsGallery.show == "sent" { _page = State(initialValue: .dispatched) }
        if BotsGallery.show == "archived" { _page = State(initialValue: .archived) }
        if BotsGallery.show == "pick" {
          _selecting = State(initialValue: true)
          _chosen = State(initialValue: Set([6, 9, 12, 13].map { "c-many-\($0)" }))
        }
      }
    #endif
  }

  private var online: Bool { host.botsLoadedLive && app.host(host.id) === host && !app.lock.locked }

  private func resetSelection() {
    deleting = nil
    actions = BotChatActions()
    finish([])
  }

  private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    Group {
      if let bot = host.bot(botId) {
        list(HostBot(host: host, bot: bot))
      } else {
        ContentUnavailableView("Bot not found", image: .bot)
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .navigationBarBackButtonHidden(selecting)
    .modifier(BotChatAlerts(actions: actions))
    .onChange(of: ObjectIdentifier(host)) { resetSelection() }
    .onChange(of: host.bot(botId)?.createdAt) { resetSelection() }
    .onChange(of: botId) { resetSelection() }
    .onChange(of: app.account.signedInId.value) { resetSelection() }
    .onChange(of: ObjectIdentifier(app.draftStore)) { resetSelection() }
    .onChange(of: host.welcomeGeneration) { resetSelection() }
    .onChange(of: page) { _, _ in
      query = ""
      finish([])
    }
  }

  private func list(_ item: HostBot) -> some View {
    let list = BotChatList(item.bot, on: host)
    let archived = item.bot.allChats.filter(\.archived).sorted { $0.updatedAt > $1.updatedAt }
    let emptyArchive = page == .archived && archived.isEmpty
    let all = page == .chats ? list.chats : archived
    let away = item.bot.archivedChatCount
    let total = page == .chats ? item.bot.openChatCount : away
    let more = page != .dispatched && item.bot.chatCursor(archived: page == .archived) != nil
    let load = Load(
      host: ObjectIdentifier(host), connection: host.welcomeGeneration, account: app.account.signedInId.value,
      store: ObjectIdentifier(app.draftStore), botId: botId, createdAt: item.bot.createdAt, page: page,
      active: more && online && !actions.busy, attempt: attempt)
    let words = words
    let shown = all.filter { chat in
      words.isEmpty || chat.shownTitle(in: item.bot, on: host).localizedCaseInsensitiveContains(words)
        || (chat.id == list.mainId && String(localized: "Main chat").localizedCaseInsensitiveContains(words))
    }
    let work = page == .dispatched ? BotDispatchSession.sessions(for: item, in: app) : []
    let dispatched = page == .dispatched ? work.count : HomeDispatch.collect(in: app, listed: [])[item.id]?.count ?? 0
    let matches = work.filter { $0.matches(words) }
    let ids = page == .dispatched ? matches.filter(\.selectable).map(\.id) : shown.map(\.id)
    let picked = shown.filter { chosen.contains($0.id) }
    let offlineHosts = page == .dispatched ? offlineTargets(work) : []
    let scope = ExpansionScope(hostId: host.id, botId: botId, page: page)
    let allExpanded = !words.isEmpty || selecting
    let workPlan: BotListPlan<BotDispatchSession>? =
      page == .dispatched
      ? BotListPlan(
        matches,
        status: { ($0.waiting, $0.running, $0.time) },
        project: { .init(host: $0.host.id, path: $0.path, name: $0.project) })
      : nil
    let chatPlan: BotListPlan<BotChat>? =
      page == .chats ? BotListPlan(shown, main: list.mainId, status: chatStatus) : nil
    let slots = workPlan?.slots ?? chatPlan?.slots ?? []
    let openGroups = expansion.visibleExpanded(for: slots, scope: scope, searching: allExpanded)
    let beforeCard: Bool =
      switch page {
      case .dispatched:
        offlineHosts.isEmpty && !matches.isEmpty
          && (workPlan?.startsWithCard(open: openGroups, expanded: allExpanded) ?? false)
      case .archived:
        !emptyArchive && !shown.isEmpty
      case .chats:
        !shown.isEmpty && (chatPlan?.startsWithCard(open: openGroups, expanded: allExpanded) ?? false)
      }
    let sync = ExpansionSync(scope: scope, slots: slots, searching: allExpanded)
    return List {
      if !online { SessionListOffline(host: host) }
      if !selecting {
        tabs(item.bot.openChatCount, dispatched, item.bot.archivedChatCount)
        if !emptyArchive {
          SessionListSearch(
            query: $query, prompt: prompt(chats: all.count, sessions: dispatched), beforeCard: beforeCard)
        }
      }
      if page == .dispatched {
        ForEach(offlineHosts, id: \.id) { SessionListOffline(host: $0) }
        if matches.isEmpty {
          empty
        } else if let workPlan {
          BotWorkSessionList(
            item: item, rows: matches, plan: workPlan, byProject: true,
            expanded: allExpanded, openGroups: openGroups,
            toggle: { expansion.toggle($0, scope: scope, groups: slots, searching: allExpanded) },
            selecting: selecting, chosen: $chosen
          )
        }
      } else if emptyArchive {
        ContentUnavailableView("Nothing here yet", image: .archive).plainRow()
      } else if shown.isEmpty {
        empty
      } else if page == .archived {
        ForEach(shown) { chat in
          row(BotChatTarget(item: item, chat: chat), main: false)
        }
        FormFootnoteMark { Text("What was learned in them stays in the shared memory.") }
          .padding(.horizontal, 20).plainRow()
      } else if let chatPlan {
        BotListSections(
          plan: chatPlan, expanded: allExpanded, openGroups: openGroups,
          toggle: { expansion.toggle($0, scope: scope, groups: slots, searching: allExpanded) }
        ) { chat in
          row(BotChatTarget(item: item, chat: chat), main: chat.id == list.mainId)
        }
      }
      if more {
        HStack {
          Text("\(all.count) of \(total) chats listed", tableName: "Yuyu")
          if loading {
            ProgressView()
          } else if failed {
            Button("Retry") { attempt += 1 }.disabled(!load.active)
          } else {
            Button("Load more") { attempt += 1 }.disabled(!load.active)
          }
        }
      }
    }
    .sessionCardList()
    .onChange(of: sync, initial: true) { _, next in
      expansion.sync(scope: next.scope, groups: next.slots, searching: next.searching)
    }
    .toolbar { bar(item, ids: ids) }
    .yuyuAnchoredBottomBar(extraBottomMargin: 24, ignoresKeyboardOnContent: false) {
      if selecting {
        if page == .dispatched {
          workControls(matches.filter { $0.selectable && chosen.contains($0.id) })
        } else {
          controls(picked, of: item)
        }
      } else {
        BotListNewChat(item: item, enabled: !actions.busy, start: start)
      }
    }
    .task(id: load) {
      failed = false
      loading = load.active
      guard load.active else { return }
      do {
        try await host.loadBotChats(BotChatContext(item), archived: load.page == .archived)
      } catch {
        guard !Task.isCancelled else { return }
        failed = true
      }
      if !Task.isCancelled { loading = false }
    }
    .onChange(of: ids) { _, ids in
      if !actions.busy { chosen.formIntersection(ids) }
    }
    .onChange(of: shown) { old, new in
      guard !actions.busy else { return }
      let previous = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
      chosen.formIntersection(new.filter { previous[$0.id] == nil || previous[$0.id] == $0 }.map(\.id))
      if let deleting, !deleting.allSatisfy({ new.contains($0.chat) }) { self.deleting = nil }
    }
    .alert(
      Text("Delete \(deleting?.count ?? 0) chats?", tableName: "Yuyu"),
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting
    ) { targets in
      Button("Delete permanently", role: .destructive) {
        actions.perform(.delete, targets: targets, in: app, finished: finishBatch)
      }.disabled(!online)
      if targets.first?.chat.archived == false {
        Button("Archive instead") {
          actions.perform(.archive, targets: targets, in: app, finished: finishBatch)
        }.disabled(!online)
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("They are deleted from the computer with everything in them. This cannot be undone.")
    }
  }

  private var insets: EdgeInsets { EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14) }

  private func offlineTargets(_ work: [BotDispatchSession]) -> [HostModel] {
    let targets = Set(work.map(\.host.id))
    return app.hosts.filter { $0 !== host && targets.contains($0.id) && !$0.state.isConnected }
  }

  private func chatStatus(_ chat: BotChat) -> (waiting: Bool, running: Bool, time: Double) {
    let summary = chat.sessionId.flatMap { host.summary($0) }
    return (
      summary.map(OverviewRunningNowLogic.sessionWaits) == true,
      summary.map(OverviewRunningNowLogic.sessionWorks) == true, summary?.updatedAt ?? chat.updatedAt
    )
  }

  private func tabs(_ chats: Int, _ work: Int, _ archived: Int) -> some View {
    Segmented(selection: $page, options: [.chats, .dispatched, .archived], track: Palette.selected, height: 36) { tab in
      HStack(spacing: 5) {
        switch tab {
        case .chats: Text("Chats")
        case .dispatched: Text("Dispatched", tableName: "Yuyu")
        case .archived: Text("Archived")
        }
        let count = tab == .chats ? chats : tab == .dispatched ? work : archived
        Text(count, format: .number).fontWeight(.regular).foregroundStyle(Palette.ink3).monospacedDigit()
      }
      .font(Typography.scaled(14, .medium, relativeTo: .subheadline, maximumPointSize: 18))
      .lineLimit(1).minimumScaleFactor(0.7).accessibilityElement(children: .combine)
    }
    .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 10).plainRow()
  }

  private func prompt(chats: Int, sessions: Int) -> Text {
    switch page {
    case .chats: Text("Search \(chats) chats", tableName: "Yuyu")
    case .dispatched: Text("Search ^[\(sessions) session](inflect: true)")
    case .archived: Text("Search \(chats) archived chats", tableName: "Yuyu")
    }
  }

  private var empty: some View {
    Group {
      if !words.isEmpty {
        ContentUnavailableView.search(text: words)
      } else if page == .dispatched {
        ContentUnavailableView {
          Label {
            Text("No dispatched sessions", tableName: "Yuyu")
          } icon: {
            Image(icon: .bot)
          }
        }
      } else {
        ContentUnavailableView("Empty", image: .chat)
      }
    }.plainRow()
  }

  @ToolbarContentBuilder private func bar(_ item: HostBot, ids: [String]) -> some ToolbarContent {
    if selecting {
      ToolbarItem(placement: .topBarLeading) {
        Button("Cancel") { finish([]) }.disabled(actions.busy)
      }
    }
    ToolbarItem(placement: .principal) {
      if selecting {
        if page == .dispatched {
          Text("\(chosen.count) selected")
        } else {
          Text("\(chosen.count) chats selected", tableName: "Yuyu")
        }
      } else {
        BotListTitle(item: item)
      }
    }
    ToolbarItem(placement: .topBarTrailing) {
      let whole = !ids.isEmpty && chosen.isSuperset(of: ids)
      Button {
        if selecting {
          chosen = whole ? [] : Set(ids)
        } else {
          selecting = true
        }
      } label: {
        Group {
          if !selecting { Text("Select") } else if whole { Text("Select none") } else { Text("Select all") }
        }
        .lineLimit(1).minimumScaleFactor(0.75)
      }
      .disabled(!online || ids.isEmpty || actions.busy)
    }
  }

  private func row(_ target: BotChatTarget, main: Bool) -> some View {
    Group {
      if selecting {
        BotListPick(id: target.chat.id, chosen: $chosen) { label(target, main: main) }
          .disabled(!online || actions.busy)
      } else if target.chat.archived {
        archivedRow(target)
      } else {
        openButton(target, main: main)
          .buttonStyle(HomeCardPressStyle())
          .homeCardSurface(dim: host.isOffline)
          .modifier(BotChatRowActions(target: target, actions: actions))
      }
    }
    .homeCardInsets()
    .plainRow()
  }

  private func label(_ target: BotChatTarget, main: Bool) -> some View {
    let chat = target.chat
    let summary = chat.sessionId.flatMap { host.summary($0) }
    let status = HomeCardStatus(chat: chat, summary: summary, live: online)
    return HomeCardLabel(
      mark: chat.homeMark(in: target.bot, summary: summary),
      title: main ? Text("Main chat") : Text(verbatim: chat.shownTitle(in: target.bot, on: host)),
      detail: status.line(), end: status.end, unread: status.unread)
  }

  private func openButton(_ target: BotChatTarget, main: Bool) -> some View {
    Button {
      guard target.item.currentHomeBot(in: app) != nil else { return }
      if target.chat.id != current { open(target.chat.id) }
    } label: {
      HStack {
        label(target, main: main)
        if target.chat.id == current { Image(icon: .check).accessibilityHidden(true) }
      }
    }
    .accessibilityAddTraits(target.chat.id == current ? .isSelected : [])
    .accessibilityElement(children: .combine)
  }

  private func archivedRow(_ target: BotChatTarget) -> some View {
    HStack(spacing: 10) {
      openButton(target, main: false)
        .buttonStyle(HomeTitlePressStyle())
      Button("Restore") { actions.restore(target) }
        .buttonStyle(.secondary(.small))
        .disabled(!online || actions.busy)
    }
    .padding(.trailing, 13)
    .homeCardSurface(dim: host.isOffline)
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if online && !actions.busy {
        HomeSwipeButton(.delete) { actions.deleting = target }
      }
    }
    .contextMenu {
      Button {
        actions.restore(target)
      } label: {
        Label("Restore", image: .undo)
      }
      .disabled(!online || actions.busy)
      Button(role: .destructive) {
        actions.deleting = target
      } label: {
        Label("Delete…", image: .trash)
      }
      .destructiveMenuIcon()
      .disabled(!online || actions.busy)
    }
    .accessibilityAction(named: Text("Delete…")) {
      if online && !actions.busy { actions.deleting = target }
    }
  }

  private func workControls(_ picked: [BotDispatchSession]) -> some View {
    let nodes = picked.compactMap(\.node)
    let groups = Dictionary(grouping: nodes, by: \.host.id)
    let finished: [HomeSession] = groups.flatMap { id, members -> [HomeSession] in
      guard let host = members.first?.host else { return [] }
      let row = HomeRow(id: id, botId: botId, nodes: members)
      return row.finished(in: app).map { (host, $0) }
    }
    return HStack(spacing: 0) {
      control("Mark as read", icon: .checkDouble) {
        for node in nodes where node.unseen && node.host.state.isConnected {
          node.host.markUnread(node.parentId, false)
        }
        finish([])
      }.disabled(!nodes.contains(where: \.unseen))
      control("Archive", icon: .archiveBox) {
        for (host, session) in finished {
          host.archive(session.id)
          if app.selection == SessionRef(hostId: host.id, sessionId: session.id) { app.selection = nil }
        }
        app.toast = Toast(message: String(localized: "Archived \(finished.count) sessions")) {
          for (host, session) in finished { host.unarchive(session.id) }
        }
        finish([])
      }
      .disabled(finished.isEmpty || finished.count != nodes.count)
    }
    .disabled(!online)
    .frame(minHeight: 58)
    .yuyuGlass(in: Capsule(), fallback: .tray)
    .padding(.horizontal, 21)
    .padding(.bottom, 8)
  }

  private func controls(_ picked: [BotChat], of item: HostBot) -> some View {
    let canRemove = picked.contains { BotChatTarget(item: item, chat: $0).canRemove }
    return HStack(spacing: 0) {
      if page == .chats {
        control("Mark as read", icon: .checkDouble) { perform(.read, picked, of: item) }
          .disabled(!picked.contains { $0.sessionId?.isEmpty == false })
        control("Archive", icon: .archiveBox) { perform(.archive, picked, of: item) }
          .disabled(!canRemove)
      } else {
        control("Restore", icon: .undo) { perform(.restore, picked, of: item) }
      }
      control("Delete", icon: .trash, danger: true) { deleting = picked.map { BotChatTarget(item: item, chat: $0) } }
        .disabled(!canRemove)
    }
    .disabled(picked.isEmpty || !online || actions.busy)
    .frame(minHeight: 58)
    .yuyuGlass(in: Capsule(), fallback: .tray)
    .padding(.horizontal, 21)
    .padding(.bottom, 8)
  }

  private func control(
    _ title: LocalizedStringKey, icon: ImageResource, danger: Bool = false, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 7) {
          Image(icon: icon).font(Typography.icon(18))
          Text(title).font(Typography.scaled(15, .medium, relativeTo: .subheadline))
        }.fixedSize()
        Image(icon: icon).font(Typography.icon(20))
      }
      .foregroundStyle(danger ? Palette.dangerStrong : Palette.ink)
      .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(title))
  }

  private func perform(_ operation: BotChatActions.Batch, _ chats: [BotChat], of item: HostBot) {
    actions.perform(operation, on: chats, of: item, in: app, finished: finishBatch)
  }

  // A previous Bot can still be live when its batch fails. Never select its IDs in the new drawer.
  private var finishBatch: (Set<String>) -> Void {
    { [batch = actions] failed in
      guard batch === self.actions else { return }
      self.finish(failed)
    }
  }

  private func finish(_ failed: Set<String>) {
    chosen = failed
    selecting = !failed.isEmpty
  }
}
