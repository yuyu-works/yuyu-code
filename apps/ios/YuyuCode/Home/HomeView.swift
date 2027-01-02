import SwiftUI
import YuyuKit

/// Home: the Bots and the projects of every computer in one list, grouped by computer when there
/// are several. A Bot opens its main chat, a project unfolds its sessions, and the bar over the
/// list picks the computer and leads to usage and search.
struct HomeView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.inSplitLayout) private var inSplitLayout
  @AppStorage("homePinnedBotOrder") private var pinnedBotOrder = ""
  @AppStorage(HomeBotOrder.key) private var botOrder = ""
  @AppStorage(HomeDisplayStorageKeys.listMax) private var maximum = HomeListPlan.defaultMax
  @AppStorage(HomeDisplayStorageKeys.listShort) private var short = HomeListPlan.defaultShort
  @State private var runs = RunLines()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.yuyuProtectedSurface) private var protectedSurface
  @Environment(\.colorScheme) private var colorScheme
  @State private var chatActions = BotChatActions()
  private enum SessionList: Hashable {
    case bot(host: String, id: String, page: BotChatsPage)
    case work(host: String, project: String, row: String)
  }
  @State private var sessionList: SessionList?
  /// Home's reads of running sessions stop while another page covers it, so they do not hold up
  /// the session opened from it.
  @State private var onScreen = false
  /// The list, made apart from the summaries that change under it. It holds still while another
  /// page covers Home, so a session streaming in front does not draw Home again behind it.
  @State private var board = HomeBoard()
  /// The row held and moved while the list is in the order the user gave it.
  @State private var dragging: String?
  /// A computer's heading is in the air.
  @State private var movingComputer = false
  /// Loads unloaded older open chats of Bots expanded inline on Home.
  @State private var botLoader = HomeBotChatLoader()

  /// The computer the list is narrowed to, while it is still paired.
  private var filtered: HostModel? { app.hostFilter.flatMap(app.host) }
  private var hosts: [HostModel] { filtered.map { [$0] } ?? app.hosts }

  var body: some View {
    let (app, hosts, botOrder, pinnedBotOrder) = (app, hosts, botOrder, pinnedBotOrder)
    @Bindable var model = app
    let companyHome = app.showsCompanyHome
    let limits = HomeLimits(maximum: maximum, short: short)
    let canSwitch = UIDevice.current.userInterfaceIdiom == .pad && !companyHome && !app.hosts.isEmpty
    let splitSelection = currentSplitSelection
    let key = HomeBoard.Key(
      app, hosts: hosts, botOrder: botOrder, pinnedBotOrder: pinnedBotOrder, limits: limits,
      activity: canSwitch && app.showHomeActivity, splitSelection: splitSelection)
    let content = board.content(key) { previous in
      if key.activity {
        let live = RunningNowItem.items(in: app)
        return HomeContent(
          runningCount: live.count { $0.group == .running && !$0.host.isCutOff },
          activity: HomeActivity(app, hosts: hosts, live: live))
      }
      return HomeContent.build(
        app, hosts: hosts, botOrder: botOrder, pinnedBotOrder: pinnedBotOrder, limits: limits, previous: previous,
        splitSelection: splitSelection)
    }
    let open = HomeTreeExpansion.resolve(
      projects: content.allProjects.map(\.treeMeta), savedFolds: app.folds.savedStates)
    let followed = onScreen ? followed(content, open: open) : []
    Group {
      if companyHome || (app.hosts.isEmpty && app.showsDamagedPairings) {
        ScrollView {
          if app.showsDamagedPairings {
            DamagedPairingsCard(store: app.knownHosts).id(app.knownHosts.file).padding(.horizontal, 16)
          }
          if companyHome { CompanyHome() }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Palette.app)
      } else if app.hosts.isEmpty {
        HomeNoComputer()
      } else {
        list(content, open: open)
      }
    }
    .fadesInAfterSwitch()
    #if DEBUG
      .modifier(
        BotsGalleryStage(
          showing: Binding(
            get: { nil },
            set: { item in
              if let item { sessionList = .bot(host: item.host.id, id: item.bot.id, page: .chats) }
            })))
    #endif
    .navigationDestination(item: $sessionList) { page in destination(page) }
    .modifier(BotChatAlerts(actions: chatActions))
    .tabTopBar(
      search: companyHome ? .hidden : .app,
      home: companyHome || !app.hosts.isEmpty || (app.teamInstancesEnabled && !app.teams.all.isEmpty),
      running: companyHome || app.hosts.isEmpty ? nil : content.runningCount,
      activity: canSwitch ? $model.showHomeActivity : nil
    )
    .onChange(of: key.activity) {
      dragging = nil
      movingComputer = false
      board.setMoving(false)
    }
    .onChange(of: app.hostFilter) { dragging = nil }
    .onAppear {
      onScreen = true
      board.setCovered(false)
    }
    .onDisappear {
      // Beside a page in a split layout the list stays in view and follows on.
      guard !inSplitLayout else { return }
      onScreen = false
      dragging = nil
      movingComputer = false
      botLoader.cancelAll()
      board.setCovered(true)
    }
    .task(id: onScreen ? runs.key(followed) : nil) {
      if onScreen { await runs.follow(followed) }
    }
    .sheet(isPresented: Binding(get: { app.cleaningBots }, set: { app.cleaningBots = $0 })) {
      IdleBotsSheet(hosts: hosts)
    }
    .fullScreenCover(isPresented: Binding(get: { app.selectingSessions }, set: { app.selectingSessions = $0 })) {
      SelectSessionsPage(hosts: hosts)
    }
    .sheet(
      item: Binding(get: { app.addingProject }, set: { app.addingProject = $0 })
    ) { target in
      if let host = app.host(target.hostId) {
        HostFolderBrowser(
          host: host,
          note: Text(
            "The project stays on \(host.displayName) and is not copied to this \(UIDevice.current.model); the agent reads and writes it there."
          )
        ) { path in
          _ = try await host.client.addProject(path)
        }
      }
    }
  }

  @ViewBuilder private func destination(_ page: SessionList) -> some View {
    switch page {
    case .bot(let hostID, let id, let tab):
      if let host = app.host(hostID) {
        BotChatsDrawer(host: host, botId: id, page: tab) { chat in
          app.open(.botChat(BotChatRoute(hostId: hostID, botId: id, chatId: chat)))
        }
      } else {
        ContentUnavailableView("Bot not found", image: .bot)
      }
    case .work(let hostID, let projectID, let rowID):
      // Home stops rebuilding its board while covered. Follow the host directly on this page.
      if let host = app.host(hostID),
        let project = HomeProject.rows(for: host, shownBotIds: app.shownProjectBotIds).first(where: {
          $0.id == projectID
        }),
        let row = project.rows.first(where: { $0.id == rowID })
      {
        BotWorkSessionsPage(row: row)
      } else {
        ContentUnavailableView("No sessions yet", image: .chat)
      }
    }
  }

  private func list(_ content: HomeContent, open: [String: Bool]) -> some View {
    // Until the sessions came or failed to; what came of the other lists then shows without them.
    let opening = opening
    let grouped = opening == .lists && !content.parts && !(content.isEmpty && app.homeOnly == .all)
    return List {
      notices
      // Under its own heading where the computer has one.
      ForEach(hosts.filter { host in !grouped || !content.groups.contains { $0.host === host } }) { host in
        ListGapNotice(host, named: hosts.count > 1)?.plainRow()
      }
      if opening == .loading {
        HomeLoading()
      } else if opening == .missed {
        ForEach(hosts) { HomeMissedComputer(host: $0, first: $0.id == hosts.first?.id) }
      } else if opening == .deviceOffline {
        EmptyView()
      } else if let activity = content.activity {
        activityRows(activity)
      } else if content.isEmpty && app.homeOnly == .all {
        fresh
      } else {
        if content.isEmpty {
          Text("Nothing here right now").font(Typography.body).foregroundStyle(Palette.ink3)
            .homeRow().plainRow()
        }
        pinned(content, open: open)
        if content.parts {
          parts(content, open: open)
        } else {
          ForEach(content.groups) { group in
            computer(
              group,
              first: group.id == content.groups.first?.id && !content.hasPinned, open: open)
          }
        }
      }
    }
    .environment(\.homeRowFill, rowFill)
    .environment(\.defaultMinListHeaderHeight, 0)
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .environment(\.defaultMinListRowHeight, 1)
    .background {
      ZStack {
        Palette.desk; ThemeBackgroundLayer(region: .window)
      }.ignoresSafeArea()
    }
    .listSectionSpacing(0)
    .contentMargins(.top, 0, for: .scrollContent)
    .contentMargins(.bottom, 24, for: .scrollContent)
    .onScrollPhaseChange { _, phase in board.setMoving(phase != .idle) }
    .id(content.activity != nil)
  }

  /// Resolve the window image once for the list, using the same conditions as ThemeBackgroundLayer.
  private var rowFill: Color {
    let themes = ThemeStore.shared
    let _ = themes.generation
    guard !protectedSurface, !reduceTransparency,
      let background = themes.resolvedBackground(
        for: .window, mode: colorScheme == .dark ? .dark : .light,
        reduceTransparency: reduceTransparency, reduceMotion: reduceMotion),
      let url = themes.cachedAssetURL(for: background.assetPath),
      ThemeBackgroundImageCache.shared.image(at: url, staticOnly: background.staticOnly) != nil
    else { return Palette.desk }
    return .clear
  }

  private var opening: HomeOpening {
    .of(hosts.map { ($0.loaded || $0.gaps[.sessions] != nil, $0.arrival) }, deviceOnline: app.online)
  }

  // MARK: What stands above the list

  @ViewBuilder private var notices: some View {
    if app.showsDamagedPairings {
      DamagedPairingsCard(store: app.knownHosts).id(app.knownHosts.file).padding(.horizontal, 16).padding(.vertical, 6)
        .plainRow()
    }
    if !app.pairingRequests.dismissedCards.isEmpty {
      PendingPairingBanner().padding(.horizontal, 16).padding(.vertical, 6).plainRow()
    }
    if let trouble = app.companyTrouble {
      CompanyTroubleBanner(trouble: trouble).plainRow()
    }
    if let ends = app.companySignInEnds {
      CompanySignInEnds(ends: ends).plainRow()
    }
    if !app.online {
      HomeNotice(icon: .wifiOff, text: Text("Your \(UIDevice.current.model) is offline"), note: asOf).plainRow()
    } else if let filtered, filtered.isOffline, opening != .missed {
      HomeNotice(
        icon: .wifiOff, text: Text(verbatim: filtered.pickerConnection()),
        subtitle: filtered.directOnlyUnreachableShortHint.map { Text(verbatim: $0) },
        button: (Text("Retry"), { filtered.retry() }),
        lines: filtered.isDirectOnlyUnreachable ? 4 : 1
      )
      .plainRow()
    }
    let queuedOfflineShares = app.pendingOfflineBotShares.filter { share in
      hosts.contains { $0.id == share.destination.hostId && $0.supportsPersonalAgent }
    }
    if !queuedOfflineShares.isEmpty {
      let firstHost = app.host(queuedOfflineShares[0].destination.hostId)
      OfflineBotSharesBanner(
        shares: queuedOfflineShares,
        host: firstHost,
        canSendNow: { app.canRetryOfflineBotShare($0) },
        onRetry: { _ = app.retryOfflineBotShare($0) },
        onCancel: { app.cancelOfflineBotShare($0) }
      )
      .padding(.horizontal, 16)
      .padding(.top, 4)
      .padding(.bottom, 6)
      .plainRow()
    }
    if app.homeOnly != .all {
      HomeNotice(
        icon: .filter, text: Text("Filter: \(app.homeOnly.name)"),
        button: (Text("Clear"), { withAnimation(.snappy) { app.homeOnly = .all } })
      )
      .plainRow()
    }
  }

  /// When the lists shown were last current.
  private var asOf: Text? {
    hosts.compactMap(\.cachedAt).max().map {
      Text("As of \(RelativeTime.clock($0.timeIntervalSince1970 * 1000))")
    }
  }

  // MARK: The list

  @ViewBuilder private func activityRows(_ activity: HomeActivity) -> some View {
    HStack(spacing: 6) {
      Text("Activity").font(Typography.scaled(17, .semibold, relativeTo: .body))
      Text(verbatim: String(activity.count)).monospacedDigit().foregroundStyle(Palette.ink3)
      Spacer(minLength: 0)
    }
    .foregroundStyle(Palette.ink)
    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    .homeRow().plainRow()
    if activity.count == 0 {
      HomeNotice(
        icon: .activity, text: Text("Nothing here right now"),
        button: (Text("Projects"), { app.showHomeActivity = false })
      ).plainRow()
    }
    ForEach(activity.groups) { group in
      Section {
        ForEach(group.rows) { row in
          HomeActivityRow(row: row, showComputer: hosts.count > 1, selected: isOpen(row.node))
            .homeListRow()
        }
      } header: {
        header {
          HStack(spacing: 6) {
            group.id.title
            Text(verbatim: String(group.rows.count)).monospacedDigit()
            Spacer(minLength: 0)
          }
          .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
          .homeRow(HomeSize.part)
        }
      }
      .listSectionSeparator(.hidden)
    }
  }

  @ViewBuilder private func pinned(_ content: HomeContent, open: [String: Bool]) -> some View {
    if content.hasPinned {
      let unfolded = !movingComputer && app.folds.isOpen(key: homePinnedFoldKey, defaultOpen: true)
      let several = app.hosts.count > 1 && filtered == nil
      Section {
        if unfolded {
          bots(content.pinnedGlobalBots, pinned: true)
          bots(content.pinnedComputerBots, pinned: true)
          projects(content.pinnedGlobalProjects, open: open, across: several, inPinned: true)
          projects(content.pinnedComputerProjects, open: open, across: several, inPinned: true)
          ForEach(content.pinnedNodes) { node in
            HomeNodeRow(
              node: node, run: node.session.flatMap { runs.line(node.host, $0) }, runs: runs, pinned: true,
              computer: several ? node.host.displayName : nil, selected: isOpen(node)
            ).zIndex(-1)
          }
        }
      } header: {
        header {
          HomePinnedHeader(
            count: content.pinnedCount, folded: !unfolded, byComputer: !content.parts,
            waiting: content.pinnedWaiting, running: content.pinnedRunning
          ) { fold(homePinnedFoldKey, open: !unfolded) }
          .trackHomeAnchor(homePinnedFoldKey, in: app)
          .trackHomeAnchor("home:top", in: app)
        }
      }
      .listSectionSeparator(.hidden)
    }
  }

  @ViewBuilder private func computer(
    _ group: HomeContent.Group, first: Bool, open: [String: Bool]
  ) -> some View {
    let key = homeHostFoldKey(group.host.id)
    // While a computer is moved only the headings stand, close enough to reach.
    let unfolded = !movingComputer && app.folds.isOpen(key: key, defaultOpen: true)
    Section {
      if let notice = ListGapNotice(group.host, lines: nil) {
        notice.fixedSize(horizontal: false, vertical: true).homeCardSurface().homeCardInsets().homeListRow()
      }
      if group.host.signal == .failed {
        HomeNotice(
          icon: .wifiOff, text: Text("Can't connect to this computer", tableName: "Yuyu"),
          subtitle: group.host.directOnlyUnreachableShortHint.map { Text(verbatim: $0) },
          button: (Text("Retry"), { group.host.retry() }), lines: 4
        ).homeCardSurface().homeCardInsets().homeListRow()
      }
      if unfolded {
        bots(group.pinnedBots, pinned: true)
        bots(group.unpinnedBots)
        projects(group.pinnedProjects, open: open, across: false)
        ForEach(group.pinnedNodes) { node in
          HomeNodeRow(
            node: node, run: node.session.flatMap { runs.line(node.host, $0) }, runs: runs, pinned: true,
            selected: isOpen(node))
        }
        projects(group.projects, open: open, across: false)
        if group.bots.isEmpty && group.projects.isEmpty && group.pinnedNodes.isEmpty && group.pinnedProjects.isEmpty
          && !group.hasTopPinned && group.host.state.isConnected
        {
          start(on: group.host)
        }
      }
    } header: {
      header {
        HomeComputerHeader(
          host: group.host, folded: !unfolded, first: first, waiting: group.waiting, running: group.running
        ) {
          fold(key, open: !unfolded)
        }
        .background {
          HomeComputerDrag(
            hostId: group.host.id, enabled: app.homeProjectSort == .custom && app.homeOnly == .all,
            moving: $movingComputer
          ) { moveComputer($0, to: group.host.id) }
        }
      }
    }
    .listSectionSeparator(.hidden)
  }

  @ViewBuilder private func parts(_ content: HomeContent, open: [String: Bool]) -> some View {
    let online = hosts.filter(\.state.isConnected)
    let shownBots = content.bots
    // A computer whose list did not come may well have some.
    let botless = online.first { $0.gaps[.bots] == nil }
    let projectless = online.first { $0.gaps[.projects] == nil }
    if !shownBots.isEmpty || (app.homeOnly == .all && botless != nil) {
      Section {
        if shownBots.isEmpty, let botless { HomeFirstBotRow(host: botless).homeListRow() }
        bots(shownBots)
      } header: {
        header {
          HomePartHeader(
            title: Text("Bots"),
            counts: HomeTitleCounts(
              waiting: shownBots.reduce(0) { $0 + $1.waiting },
              running: shownBots.reduce(0) { $0 + $1.running.total }, live: !online.isEmpty), hosts: online
          ) { host in
            app.open(.newBot(NewBotRoute(hostId: host.id)))
          }
        }
      }
      .listSectionSeparator(.hidden)
    }
    if !content.projects.isEmpty || (app.homeOnly == .all && (projectless != nil || online.isEmpty)) {
      Section {
        projects(content.projects, open: open, across: hosts.count > 1)
        if content.projects.isEmpty, let projectless { HomeFirstProjectRow(host: projectless).homeListRow() }
      } header: {
        header {
          HomePartHeader(
            title: Text("Projects"),
            counts: HomeTitleCounts(
              waiting: content.projects.reduce(0) { $0 + $1.treeWaitingCount },
              running: content.projects.reduce(0) { $0 + $1.treeRunningCount }, live: !online.isEmpty), hosts: online
          ) { host in
            app.addingProject = AddProjectTarget(hostId: host.id)
          }
        }
      }
      .listSectionSeparator(.hidden)
    }
  }

  private func header<C: View>(@ViewBuilder _ content: () -> C) -> some View {
    content()
      .background(Palette.desk)
      .textCase(nil)
      .listRowInsets(EdgeInsets())
  }

  @ViewBuilder private func bots(_ shown: [HomeBotLine], pinned: Bool = false) -> some View {
    ForEach(shown) { line in
      let item = line.item
      let key = item.bot.chatsFoldKey(on: item.host.id)
      let open =
        (!line.preview.rows.isEmpty || line.dispatch.count > 0)
        && app.folds.isOpen(
          key: key, defaultOpen: line.preview.plan.opensByItself)
      HomeBotRow(
        line: line, open: open, toggle: { fold(key, open: !open) },
        place: hosts.count > 1 && app.homeProjectLayout == .flat ? item.host.displayName : nil,
        selected: isOpen(item)
      )
      .opacity(dragging == item.id ? 0.6 : 1)
      .homeDrag(id: item.id, dragging: $dragging, enabled: !item.isPersonal) { source in
        let bots = shown.map(\.item)
        guard bots.contains(where: { $0.id == source }),
          let next = HomeBotOrder.move(source, to: item.id, shown: bots, saved: pinned ? pinnedBotOrder : botOrder)
        else { return }
        withAnimation(.snappy(duration: 0.2)) {
          if pinned { pinnedBotOrder = next } else { botOrder = next }
        }
        if !pinned { HomeBotOrder.send(next, shown: bots) }
      }
      .homeListRow()
      if open {
        HomeBotChats(
          item: item, list: line.preview, dispatch: line.dispatch, workRunning: line.running.work,
          foldKey: key, loader: botLoader,
          fold: { nextOpen, nextShortened in fold(key, open: nextOpen, shortened: nextShortened) },
          setEvery: { every in setEvery(key, every) },
          collapseToNormal: { collapseToNormal(key) },
          showWork: { sessionList = .bot(host: item.host.id, id: item.bot.id, page: .dispatched) },
          actions: chatActions,
          showAll: { sessionList = .bot(host: item.host.id, id: item.bot.id, page: .chats) }
        ) {
          isOpen($0, of: item) || ($0.id == item.bot.defaultChat?.id && isOpen(item))
        }
      }
    }
  }

  private func withFoldTransaction(_ body: () -> Void) {
    var transaction = Transaction(animation: reduceMotion ? nil : .homeFold)
    transaction.disablesAnimations = reduceMotion
    withTransaction(transaction, body)
  }

  private func fold(_ key: String, open: Bool, shortened: Bool? = nil) {
    withFoldTransaction { app.folds.set(key: key, open: open, shortened: shortened) }
  }

  private func setEvery(_ key: String, _ every: Bool) {
    withFoldTransaction { app.folds.setEvery(key: key, every) }
  }

  private func collapseToNormal(_ key: String) {
    withFoldTransaction {
      app.folds.setEvery(key: key, false)
      app.folds.set(key: key, open: true, shortened: false)
    }
  }

  @ViewBuilder private func projects(_ items: [HomeProject], open: [String: Bool], across: Bool, inPinned: Bool = false)
    -> some View
  {
    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
      let unfolded = open[item.foldKey] ?? false
      HomeProjectRow(
        item: item, open: unfolded, place: across ? item.host.displayName : nil, dragging: dragging == item.id,
        joinedAbove: !unfolded && index > 0 && open[items[index - 1].foldKey] != true,
        joinedBelow: !unfolded && index + 1 < items.count && open[items[index + 1].foldKey] != true
      ) {
        fold(item.foldKey, open: !unfolded)
      }
      .homeDrag(id: item.id, dragging: $dragging, enabled: movable(item, across: across)) { source in
        reorder(source, to: item, among: items, across: across, inPinned: inPinned)
      }
      .trackHomeAnchor(item.foldKey, in: app)
      .homeListRow()
      if unfolded {
        WorkflowMovedNotice(item: item).transition(.identity).zIndex(-1)
        let length = app.folds.length(for: item.foldKey)
        let shown = item.visibleRows(app.folds)
        ForEach(shown) { row in
          if row.botId == nil {
            ForEach(row.nodes) { node in
              HomeNodeRow(
                node: node, run: node.session.flatMap { runs.line(item.host, $0) }, runs: runs, selected: isOpen(node)
              )
              .transition(.identity).zIndex(-1)
            }
          } else {
            HomeBotWorkRow(row: row, selected: row.nodes.contains(where: isOpen)) {
              sessionList = .work(host: item.host.id, project: item.id, row: row.id)
            }.transition(.identity).zIndex(-1)
          }
        }
        if let preview = item.preview {
          HomeMoreTail(
            preview: preview,
            length: length,
            allLabel: Text("All \(item.sessionCount) sessions", tableName: "Yuyu"),
            dim: item.host.isOffline,
            visibleCells: shown.reduce(0) { $0 + $1.homeCellCount },
            leading: { WorkflowMovedNotice.rowCount(for: item) },
            expand: { setEvery(item.foldKey, true) },
            collapse: { collapseToNormal(item.foldKey) },
            toggleShort: { fold(item.foldKey, open: true, shortened: length != .shortened) },
            openAll: { item.openProjectPage(in: app) }
          )
        }
      }
    }
  }

  /// A computer with nothing on it yet, among others that have something.
  @ViewBuilder private func start(on host: HostModel) -> some View {
    if host.gaps[.projects] == nil { HomeFirstProjectRow(host: host).homeListRow() }
  }

  /// Nothing on any computer shown yet.
  @ViewBuilder private var fresh: some View {
    let online = hosts.filter(\.state.isConnected)
    if !online.isEmpty {
      if let host = online.first(where: { $0.gaps[.bots] == nil }) {
        Section {
          HomeFirstBotRow(host: host).homeListRow()
        } header: {
          header { HomePartHeader(title: Text("Bots")) }
        }
        .listSectionSeparator(.hidden)
      }
      if let host = online.first(where: { $0.gaps[.projects] == nil }) {
        Section {
          HomeFirstProjectRow(host: host).homeListRow()
        } header: {
          header { HomePartHeader(title: Text("Projects")) }
        }
        .listSectionSeparator(.hidden)
      }
    } else {
      ForEach(hosts) { host in
        HomeComputerHeader(host: host, folded: false, first: host.id == hosts.first?.id, waiting: 0, running: 0) {}
          .homeListRow()
      }
    }
  }

  // MARK: What is open beside the list

  private var currentSplitSelection: HomeSplitSelection? {
    guard inSplitLayout else { return nil }
    if let ref = app.selection {
      return .session(hostId: ref.hostId, sessionId: ref.sessionId)
    }
    switch app.paths[.home]?.first {
    case .session(let ref):
      return .session(hostId: ref.hostId, sessionId: ref.sessionId)
    case .task(let ref):
      return .task(hostId: ref.hostId, taskId: ref.taskId)
    case .botChat(let route):
      return .botChat(hostId: route.hostId, botId: route.botId, chatId: route.chatId)
    default:
      return nil
    }
  }

  private func isOpen(_ node: HomeNode) -> Bool {
    guard inSplitLayout else { return false }
    if let session = node.session {
      let ref = SessionRef(hostId: node.host.id, sessionId: session.id)
      return app.selection == ref || app.paths[.home]?.first == .session(ref)
    }
    if let task = node.task {
      return app.selection == nil && app.paths[.home]?.first == .task(TaskRef(hostId: node.host.id, taskId: task.id))
    }
    return false
  }

  private func isOpen(_ item: HostBot) -> Bool {
    guard inSplitLayout, app.selection == nil else { return false }
    let ref = BotRef(hostId: item.host.id, botId: item.bot.id)
    return app.paths[.home]?.first == .bot(ref)
  }

  private func isOpen(_ chat: BotChat, of item: HostBot) -> Bool {
    guard inSplitLayout, app.selection == nil, case .botChat(let route)? = app.paths[.home]?.first else { return false }
    return route.hostId == item.host.id && route.botId == item.bot.id && route.chatId == chat.id
  }

  // MARK: The user's own order

  private func movable(_ item: HomeProject, across: Bool) -> Bool {
    guard app.homeProjectSort == .custom, app.homeOnly == .all, let project = item.project else { return false }
    return across || (item.host.state.isConnected && project.movable)
  }

  /// Moves a computer to another's place in the order kept on this device.
  private func moveComputer(_ source: String, to target: String) {
    let ids = app.hosts.map(\.id)
    guard let from = ids.firstIndex(of: source), let to = ids.firstIndex(of: target), from != to else { return }
    withAnimation(.snappy(duration: 0.2)) {
      app.moveHosts(from: IndexSet(integer: from), to: to > from ? to + 1 : to)
    }
  }

  /// Moves a project to another's place within the same pin scope: global pinned among global
  /// pinned, computer-pinned among computer-pinned, and unpinned among unpinned. Dragging never
  /// crosses places and never pins or unpins.
  private func reorder(
    _ sourceId: String,
    to target: HomeProject,
    among items: [HomeProject],
    across: Bool,
    inPinned: Bool
  ) {
    guard let from = items.firstIndex(where: { $0.id == sourceId }),
      let to = items.firstIndex(where: { $0.id == target.id }), from != to
    else { return }
    let source = items[from]
    guard source.project != nil, target.project != nil, source.effectivePinScope == target.effectivePinScope else {
      return
    }
    let peers = items.filter { $0.project != nil && $0.effectivePinScope == source.effectivePinScope }
    guard let peerFrom = peers.firstIndex(where: { $0.id == sourceId }),
      let peerTo = peers.firstIndex(where: { $0.id == target.id })
    else { return }
    if across {
      withAnimation(.snappy(duration: 0.2)) {
        let dest = peerTo > peerFrom ? peerTo + 1 : peerTo
        if inPinned {
          app.movePinnedProjects(peers.map(\.id), from: IndexSet(integer: peerFrom), to: dest)
        } else {
          app.moveFlatProjects(peers.map(\.id), from: IndexSet(integer: peerFrom), to: dest)
        }
      }
      return
    }
    guard source.host === target.host, let path = source.project?.path else { return }
    let host = source.host
    if source.isPinned {
      var paths = peers.compactMap { $0.project?.path }
      paths.insert(paths.remove(at: peerFrom), at: peerTo)
      let preserved = (host.noProject?.pinnedProjectOrder ?? []).filter { !paths.contains($0) }
      withAnimation(.snappy(duration: 0.2)) {
        host.setPinnedProjectOrder(paths + preserved)
        HomeBoard.refreshNow()
      }
    } else {
      let next = peerTo < peerFrom ? peerTo : peerTo + 1
      withAnimation(.snappy(duration: 0.2)) {
        host.moveProject(path, before: next < peers.count ? peers[next].project?.path : nil)
        HomeBoard.refreshNow()
      }
    }
  }

  // MARK: What the rows read
  // MARK: What the rows read

  /// The running sessions in view, whose plans their rows show.
  private func followed(_ content: HomeContent, open: [String: Bool]) -> [HomeSession] {
    let rows = content.allProjects.filter { open[$0.foldKey] == true }.flatMap { $0.visibleRows(app.folds) }
      .filter { $0.botId == nil }
    let nodes = content.allPinnedNodes + rows.flatMap(\.nodes)
    var out: [HomeSession] = []
    for node in nodes {
      if let summary = node.session, node.overviewRunning == true {
        out.append((node.host, summary))
      }
      if !node.children.isEmpty && app.folds.isOpen(node) {
        for child in node.children {
          if let summary = child.session, summary.status.isRunning {
            out.append((node.host, summary))
          }
        }
      }
    }
    return out
  }
}

private struct HomeRowFillKey: EnvironmentKey {
  static let defaultValue = Color.clear
}

extension EnvironmentValues {
  var homeRowFill: Color {
    get { self[HomeRowFillKey.self] }
    set { self[HomeRowFillKey.self] = newValue }
  }
}

private struct HomeListRow: ViewModifier {
  @Environment(\.homeRowFill) private var fill

  func body(content: Content) -> some View {
    content.listRowSeparator(.hidden).listRowInsets(EdgeInsets()).listRowBackground(fill)
  }
}

extension View {
  /// Cover fading rows through the gaps between cards. Shared rows stay clear outside Home.
  func homeListRow() -> some View {
    modifier(HomeListRow())
  }

  /// Lets a row be held and moved among the others in the user's own order. `onReorder` gets the
  /// moved row's id each time it passes this one.
  fileprivate func homeDrag(
    id: String, dragging: Binding<String?>, enabled: Bool = true, onReorder: @escaping (String) -> Void
  ) -> some View {
    modifier(HomeDrag(id: id, dragging: dragging, enabled: enabled, onReorder: onReorder))
  }
}

private struct HomeDrag: ViewModifier {
  let id: String
  @Binding var dragging: String?
  let enabled: Bool
  let onReorder: (String) -> Void

  func body(content: Content) -> some View {
    if enabled {
      content
        .onDrag {
          dragging = id
          return NSItemProvider(object: id as NSString)
        }
        .onDrop(of: [.plainText], delegate: HomeDrop(id: id, dragging: $dragging, onReorder: onReorder))
    } else {
      content
    }
  }
}

private struct HomeDrop: DropDelegate {
  let id: String
  @Binding var dragging: String?
  let onReorder: (String) -> Void

  func dropEntered(info: DropInfo) {
    guard let source = dragging, source != id else { return }
    onReorder(source)
  }

  func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .move) }

  func performDrop(info: DropInfo) -> Bool {
    dragging = nil
    return true
  }
}

extension View {
  /// Tracks whether a Home section heading or project row is currently on screen, so pin actions
  /// know when the row's new place is out of view and show a toast with Undo.
  fileprivate func trackHomeAnchor(_ key: String?, in app: AppModel) -> some View {
    onAppear {
      if let key { app.homeVisibleAnchors.insert(key) }
    }
    .onDisappear {
      if let key { app.homeVisibleAnchors.remove(key) }
    }
  }
}
