import SwiftUI
import YuyuKit

/// The four tabs, on iPhone and at the foot of the list on iPad: Home, Library, Routines and
/// Computers. You is pushed from the account's picture and Usage from the button on Home's bar.
enum AppSection: Hashable, CaseIterable {
  case home, inbox, library, computers

  /// Maps to YuyuKit's pure external navigation tab enum.
  var externalTab: ExternalNavTab {
    switch self {
    case .home: .home
    case .inbox: .inbox
    case .library: .library
    case .computers: .computers
    }
  }

  init(_ externalTab: ExternalNavTab) {
    switch externalTab {
    case .home: self = .home
    case .inbox: self = .inbox
    case .library: self = .library
    case .computers: self = .computers
    }
  }
}

/// A page any section's stack can push.
enum AppRoute: Hashable {
  case session(SessionRef)
  /// A session's side-panel page (files, changes, sub-sessions, board, etc.) pushed on the root stack.
  case sessionPanel(SessionRef, SessionPanel)
  /// Any Workbench panel (including Browser, Computer, Swarm, Plugin panels, focused Terminal/Devices).
  case workbenchPanel(SessionRef, WorkbenchPanel)
  /// A workflow task's page.
  case task(TaskRef)
  /// A Bot, open on its main chat.
  case bot(BotRef)
  /// What a Bot is and can do: its tasks, memory, files and settings, from its picture. Opened from
  /// a chat it has that chat's session, whose terminals it leads to.
  case botAbout(BotRef, chatSessionId: String?)
  /// The terminals of a Bot's chat, from the Bot's overview.
  case botTerminals(SessionRef)
  /// A specific chat (main, parallel, or channel) of a Bot.
  case botChat(BotChatRoute)
  /// A Bot's three-tab work panel (Tasks / Memory / Space).
  case botPanel(BotPanelRoute)
  /// One job of a Bot's tasks, pushed from a reference to it.
  case botTask(hostId: String, botId: String, requestId: String)
  /// A Bot's five-tab settings page.
  case botSettings(BotSettingsRoute)
  /// Push-style full-page New Bot flow (with optional proposal prefill).
  case newBot(NewBotRoute)
  /// The document a task's round handed in, to read and review over the task's page.
  case taskDocument(TaskRef, roundId: String, toReview: Bool = false)
  case search
  /// Unified Inbox (blocking requests + non-blocking Agent messages + Running now).
  case overview
  /// Pushed reading & answering detail page for an Inbox item.
  case inboxDetail(InboxDetailRoute)
  /// Pushed Overview detail page for a workflow task, session, or routine.
  case overviewDetail(OverviewDetailRoute)
  case newSession(NewSessionTarget)
  /// A notice opens its own event even when another report sorts first.
  case phoneReport(noticeID: String?)
  /// New sub-session, under that session.
  case newSubSession(SessionRef)
  case hosts
  /// Adding a computer: the account's, by a code or a link, or over SSH.
  case addComputer
  /// 自建中继免账号发现与配对页面。
  case ownRelayDiscovery
  case host(String)
  /// The computers kept for another account than the one signed in now.
  case otherAccountHosts
  /// Every project on a computer.
  case hostProjects(String)
  case hostSessions(String, filter: HostSessionFilter)
  case hostSettings(String)
  case hostSharing(String)
  /// A host's archived sessions.
  case archivedSessions(String)
  /// A page under a host's Manage.
  case manage(String, HostPage)
  /// A page of a team: a project, its people, its skills and prompts, or the user's devices.
  case team(TeamRoute)
  /// What a host notifies this device about.
  case hostNotifications(String)
  /// A host's load, live while the page shows.
  case hostLoad(String)
  /// A host's terminals, outside any project.
  case hostTerminal(String)
  /// A host's files, from its home folder or the one named.
  case hostFiles(String, path: String?)
  /// The simulators, emulators and phones on a host.
  case hostDevices(String)
  /// How this device reaches every computer.
  case network
  /// Kettu's and the agents' updates on every computer.
  case updates
  /// A project on a host, with what the desktop's project menu does.
  case project(hostId: String, path: String)
  /// A project's worktree settings pushed directly from Home's project menu.
  case projectWorktreeSettings(hostId: String, path: String)
  /// A project's terminal pushed directly from Home's project menu.
  case projectTerminal(hostId: String, path: String, repo: Bool)
  /// A project's (or No project's) archived sessions pushed directly from Home's project menu.
  case projectArchived(hostId: String, path: String?, repo: Bool)
  /// A computer's sessions outside any project.
  case noProject(hostId: String)
  /// Every artifact, from the Library.
  case artifacts
  /// Recently deleted artifacts, optionally narrowed to a host or project scope.
  case recentlyDeletedArtifacts(hostId: String?, scope: ArtifactsView.Scope?)
  /// Every workflow task, from the Library.
  case workflowTasks
  case routines(hostId: String?)
  /// A routine's run, its session under the run's banner.
  case routineRun(RoutineRunRef)
  /// A single routine's page pushed directly from a session entry.
  case routine(hostId: String, routineId: String)
  /// New routine, on a computer or with an example filled in.
  case newRoutine(hostId: String?, example: RoutineExample?)
  /// Usage of every computer, or of one and an agent's account on it.
  case usage(hostId: String?, agent: String? = nil, request: UsageRequest? = nil)
  /// One computer's Marketplace, or every computer's without one.
  case marketplace(hostId: String?, tab: MarketTab, link: MarketplaceLink? = nil)
  /// A plugin's single home page in a host's Marketplace.
  case plugin(hostId: String, pluginId: String)
  /// A library MCP server's page in a host's Marketplace.
  case mcpServer(hostId: String, serverId: String)
  /// A workflow's page in a host's Marketplace.
  case workflow(hostId: String, workflowId: String)
  /// An artifact, opening one of its sheets when it says.
  case artifact(
    hostId: String,
    id: String,
    sheet: ViewerSheet?,
    place: ArtifactLink.Place? = nil,
    deliverable: DeliverableArtifactContext? = nil
  )
  /// You, from the account's picture.
  case settings
  /// A page under You.
  case you(YouPage)
  /// A step of adding a company server.
  case addServer(AddServerPage)
  case language

  /// A page a row of You opens.
  var isUnderYou: Bool {
    switch self {
    case .you, .language, .phoneReport: true
    default: false
    }
  }

  /// The Bot's chat page this route opens. No chat id means the main chat.
  var botPage: (ref: BotRef, chatId: String?, draftQuote: String?, revealRequestId: String?)? {
    switch self {
    case .bot(let ref): (ref, nil, nil, nil)
    case .botChat(let route):
      (BotRef(hostId: route.hostId, botId: route.botId), route.chatId, route.draftQuote, route.revealRequestId)
    default: nil
    }
  }

  /// What keeps a page beside the list the same page: the chats of one Bot share one, which switches
  /// between them. A quote to write under gets a page of its own.
  var pageIdentity: AppRoute {
    if let page = botPage, page.draftQuote == nil, page.revealRequestId == nil { return .bot(page.ref) }
    return self
  }

  /// 转换为供 YuyuKit 导航规划器检查的抽象路由节点。
  var externalRoute: ExternalNavRoute {
    switch self {
    case .project(let hostId, let path): .project(hostId: hostId, path: path)
    case .noProject(let hostId): .noProject(hostId: hostId)
    case .session(let ref): .session(hostId: ref.hostId, sessionId: ref.sessionId)
    case .task(let ref): .task(hostId: ref.hostId, taskId: ref.taskId)
    case .bot(let ref): .bot(hostId: ref.hostId, botId: ref.botId)
    case .botChat(let route): .botChat(hostId: route.hostId, botId: route.botId, chatId: route.chatId)
    case .routines(let hostId): .routines(hostId: hostId)
    case .routine(let hostId, let routineId): .routine(hostId: hostId, routineId: routineId)
    case .routineRun(let ref): .routineRun(hostId: ref.hostId, sessionId: ref.sessionId)
    default: .other
    }
  }

  /// Maps this route to YuyuKit's Artifact -> Session navigation planner route.
  var artifactNavigationRoute: ArtifactNavigationRoute {
    switch self {
    case .session(let ref): .session(hostId: ref.hostId, sessionId: ref.sessionId)
    case .bot(let ref): .bot(hostId: ref.hostId, botId: ref.botId)
    case .botChat(let route): .botChat(hostId: route.hostId, botId: route.botId, chatId: route.chatId)
    default: .other
    }
  }

  /// The session this route displays, used to pop open pages across windows after deletion.
  var deletedSessionRef: SessionRef? {
    switch self {
    case .session(let ref), .sessionPanel(let ref, _), .workbenchPanel(let ref, _),
      .botTerminals(let ref), .newSubSession(let ref):
      return ref
    case .routineRun(let ref):
      return SessionRef(hostId: ref.hostId, sessionId: ref.sessionId)
    case .overviewDetail(.session(let hostId, let sessionId)):
      return SessionRef(hostId: hostId, sessionId: sessionId)
    default:
      return nil
    }
  }

  /// The computer this route depends on when visible only in `app.hosts`, or `nil` for app-wide
  /// pages and `.host(_)` (which renders `HostOtherAccountView` for other-account computers).
  var filteredHostId: String? {
    switch self {
    case .session(let ref), .sessionPanel(let ref, _), .workbenchPanel(let ref, _),
      .botTerminals(let ref), .newSubSession(let ref):
      return ref.hostId
    case .task(let ref), .taskDocument(let ref, _, _):
      return ref.hostId
    case .bot(let ref), .botAbout(let ref, _):
      return ref.hostId
    case .botChat(let route):
      return route.hostId
    case .botPanel(let route):
      return route.hostId
    case .botTask(let hostId, _, _):
      return hostId
    case .botSettings(let route):
      return route.hostId
    case .newBot(let route):
      return route.hostId
    case .inboxDetail(let route):
      switch route {
      case .pendingSummary(let hostId, _), .sender(let hostId, _), .message(let hostId, _, _, _):
        return hostId
      }
    case .overviewDetail(let route):
      return route.hostId
    case .hostProjects(let id), .hostSessions(let id, _), .hostSettings(let id), .hostSharing(let id),
      .archivedSessions(let id), .manage(let id, _), .hostNotifications(let id), .hostLoad(let id),
      .hostTerminal(let id), .hostFiles(let id, _), .hostDevices(let id):
      return id
    case .project(let hostId, _), .projectWorktreeSettings(let hostId, _),
      .projectTerminal(let hostId, _, _), .projectArchived(let hostId, _, _),
      .noProject(let hostId), .routine(let hostId, _), .plugin(let hostId, _),
      .mcpServer(let hostId, _), .workflow(let hostId, _), .artifact(let hostId, _, _, _, _):
      return hostId
    case .routineRun(let ref):
      return ref.hostId
    case .recentlyDeletedArtifacts(let hostId, let scope):
      if let hostId {
        return hostId
      }
      if case .project(let scopeHostId, _)? = scope {
        return scopeHostId
      }
      return nil
    case .routines(let hostId), .newRoutine(let hostId, _), .usage(let hostId, _, _),
      .marketplace(let hostId, _, _):
      return hostId
    case .search, .overview, .newSession, .phoneReport, .hosts, .addComputer, .ownRelayDiscovery,
      .host, .otherAccountHosts, .team, .network, .updates, .artifacts, .workflowTasks,
      .settings, .you, .addServer, .language:
      return nil
    }
  }
}

/// The whole window: the tabs with pages pushed over them, or, where there is room, the tabs as a
/// list beside the page.
struct MainView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.horizontalSizeClass) private var sizeClass
  @State private var hasSyncedSizeClass = false
  @State private var bars = BottomBars()
  @Environment(\.scenePhase) private var scenePhase

  private var showCrashNotice: Bool {
    guard !app.isSample, !app.lock.locked, scenePhase == .active, app.toast == nil,
      !app.requestSheet, !app.overviewStore.reviewQueueSheet, !app.pickingComputer, app.pairingRequests.front == nil,
      app.pairing == nil, app.remoteDesktop == nil, app.teams.flow == nil, app.newSession == nil,
      !app.needsLocalNetworkNote, !app.pairingLinks.needsDeviceReview
    else { return false }
    if case .phoneReport = app.paths[.home]?.last { return false }
    return CrashReports.shared.store.notice
  }

  private static let workbenchGridBuilder = TabletWorkbenchGridBuilder { session, onSelect in
    AnyView(TabletSessionWorkbenchGrid(session: session, onSelectPanel: onSelect))
  }

  var body: some View {
    @Bindable var app = app
    @Bindable var overviewStore = app.overviewStore
    let connectedHostIds = Set(app.hosts.filter { $0.state.isConnected }.map(\.id))
    Group {
      if let team = app.teams.shown {
        TeamMain(team: team)
      } else if sizeClass == .regular {
        TabletWorkbenchHost(gridBuilder: Self.workbenchGridBuilder) {
          SplitMain()
        }
        .environment(\.inSplitLayout, true)
      } else {
        TabsMain()
      }
    }
    .measuresWindowBottom(bars)
    .overlay(alignment: .bottom) {
      if showCrashNotice, let event = CrashReports.shared.store.noticeDraft {
        CrashNotice(event: event)
          .id(event.id)
          .onAppear { CrashReports.shared.store.presented(for: event.id) }
          .padding(.horizontal, 16)
          .aboveTabBar(otherwise: 24)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .animation(.snappy, value: showCrashNotice)
    .overlay(alignment: .bottom) {
      if let toast = app.toast {
        ToastView(toast: toast) { app.toast = nil }
          .aboveTabBar(otherwise: app.sampleToastInset ?? 96)
          .transition(.move(edge: .bottom).combined(with: .opacity))
          .id(toast.id)
      }
    }
    .animation(.snappy, value: app.toast?.id)
    .environment(bars)
    .popHost()
    .coversVoiceInput(
      app.requestSheet || overviewStore.reviewQueueSheet || app.pickingComputer || app.pinning != nil
        || app.pairingRequests.front != nil
        || app.pairing != nil || app.teams.flow != nil || app.remoteDesktop != nil
        || app.pairingLinks.needsDeviceReview
        || app.hosts.contains { $0.actionError != nil }
    )
    .drawer(isPresented: $app.requestSheet) { NeedDrawer() }
    .drawer(isPresented: $app.pickingComputer) { ComputerDrawer() }
    .drawer(isPresented: $overviewStore.reviewQueueSheet) { OverviewWaitingReviewDrawer() }
    .drawer(item: $app.pinning) { PinPlaceDrawer(target: $0) }
    .modifier(RequestReads())
    .pairingRequestSheet(app.pairingRequests)
    .modifier(PairingCover(request: $app.pairing, added: { app.addedComputers += 1 }) { app.pairing = nil })
    .modifier(
      TeamCover(isScanning: app.pairing != nil) { AddServerFlow.open(in: app, address: $0, finished: $1) }
    )
    .fullScreenCover(item: $app.remoteDesktop) { target in
      if let host = app.host(target.hostId) {
        RemoteDesktopView(host: host, shortcutWindow: app.shortcutWindow) { app.remoteDesktop = nil }
          .id(host.id)
          .progressViewStyle(.dots)
      }
    }
    .onOpenURL { app.handle($0, regular: app.usesSplitSelection) }
    .onChange(of: app.openedPairing?.id, initial: true) { showOpenedPairing() }
    .onChange(of: app.lock.locked) { showOpenedPairing() }
    .onChange(of: sizeClass, initial: true) {
      let isRegular = sizeClass == .regular
      if hasSyncedSizeClass {
        app.adaptNavigation(toRegular: isRegular)
        OrientationLock.refreshSupportedOrientations()
      } else {
        hasSyncedSizeClass = true
        app.adaptNavigation(toRegular: isRegular)
        if !isRegular { app.adaptSplitSelection(enabled: false) }
      }
    }
    .onChange(of: sharedKey, initial: true) { openShared() }
    .onChange(of: connectedHostIds) { oldIds, newIds in
      let dropped = oldIds.subtracting(newIds)
      for hostId in dropped {
        app.overviewStore.handleHostDisconnected(hostId: hostId)
      }
    }
    .alert(
      "Could not send",
      isPresented: Binding(
        get: { app.isActiveNavigationWindow && !app.overviewStore.sendFailureAlert.isEmpty },
        set: { if !$0 { app.overviewStore.clearSendFailureAlert() } }
      )
    ) {
      Button("OK", role: .cancel) {
        app.overviewStore.clearSendFailureAlert()
      }
    } message: {
      let lines = app.overviewStore.sendFailureAlert.map { failure in
        let reason = failure.reason.trimmingCharacters(in: .whitespacesAndNewlines)
        return reason.isEmpty
          ? "\(failure.title) (\(failure.actionLabel))"
          : "\(failure.title) (\(failure.actionLabel)): \(reason)"
      }.joined(separator: "\n")
      Text(
        "These items were returned to Needs you:\n\(lines)"
      )
    }
    .alert(
      "Something went wrong",
      isPresented: Binding(
        get: { app.hosts.contains { $0.actionError != nil } }, set: { _ in app.hosts.forEach { $0.actionError = nil } })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(app.hosts.compactMap(\.actionError).first ?? "")
    }
  }
}

extension MainView {
  /// Changes with each share the inbox hands over.
  private var sharedKey: String? {
    switch app.shared {
    case .session(let ref): "session:\(ref.hostId)/\(ref.sessionId)"
    case .newSession(let share): "new:\(share.id)"
    case .bot(let share): "bot:\(share.id)"
    case nil: nil
    }
  }

  /// Opens the pairing page for a link another app opened, in place of one already open, and
  /// not before Kettu is unlocked.
  private func showOpenedPairing() {
    guard let request = app.openedPairing, !app.lock.locked else { return }
    app.openedPairing = nil
    app.pairing = request
  }

  /// Opens where something shared from another app went: its session, or New session filled in.
  private func openShared() {
    guard let shared = app.shared else { return }
    app.shared = nil
    switch shared {
    case .session(let ref):
      app.openExternalSession(hostId: ref.hostId, sessionId: ref.sessionId, regular: app.usesSplitSelection)
    case .newSession(let share):
      app.startNewSession(
        NewSessionTarget(
          hostId: share.hostId, projectPath: share.projectPath, agentId: share.agentId,
          shareId: share.id))
    case .bot(let share):
      app.open(
        .botChat(
          BotChatRoute(hostId: share.hostId, botId: share.botId, chatId: share.chatId)
        )
      )
    }
  }
}

/// A local draft is available even when iOS has not supplied a diagnostic.
private struct CrashNotice: View {
  let event: CrashReportStore.Draft
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(alignment: .top, spacing: 11) {
      Tile(icon: .alert, tone: .warn, size: .small)
      VStack(alignment: .leading, spacing: 2) {
        Group {
          if event.activity == nil {
            Text("iOS recorded an app crash", tableName: "Yuyu")
          } else {
            Text("Your last activity may have been interrupted", tableName: "Yuyu")
          }
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(Palette.ink)
        .fixedSize(horizontal: false, vertical: true)
        Text("A draft is ready on this device. Review it before sending or exporting.", tableName: "Yuyu")
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
        Button("Report a problem") {
          app.open(.phoneReport(noticeID: event.id))
        }
        .font(.subheadline.weight(.medium))
        .foregroundStyle(Palette.primaryInk)
        .buttonStyle(.plain)
        .padding(.top, 2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Button {
        CrashReports.shared.store.closeNotice(for: event.id)
      } label: {
        Image(icon: .close)
          .font(.system(size: 16))
          .foregroundStyle(Palette.ink3)
          .frame(width: 44, height: 44)
          .contentShape(Circle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Close")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .yuyuGlass(in: RoundedRectangle(cornerRadius: 20, style: .continuous), fallback: .tray)
  }
}

/// A section's navigation stack, with the pages every section can push; a pushed page covers the
/// tab bar.
struct SectionStack<Root: View>: View {
  let section: AppSection
  @ViewBuilder let root: () -> Root
  @Environment(AppModel.self) private var app

  var body: some View {
    NavigationStack(path: Binding(get: { app.paths[section] ?? [] }, set: { app.paths[section] = $0 })) {
      root().navigationDestination(for: AppRoute.self) { route in
        RouteView(route: route).toolbarVisibility(.hidden, for: .tabBar)
      }
    }
    .tint(Palette.control)
  }
}

/// The page a route names.
struct RouteView: View {
  let route: AppRoute
  @Environment(AppModel.self) private var app

  var body: some View { page.id(ownPage) }

  /// A link can put another session or task where one is on screen. Named by what it shows, such a
  /// page is then a new one that reads it, not the old one with its state.
  private var ownPage: AppRoute? {
    switch route {
    case .session, .task, .routine, .routineRun: route
    default: nil
    }
  }

  @ViewBuilder private var page: some View {
    switch route {
    case .session(let ref):
      if let host = app.host(ref.hostId) { SessionScreen(model: host.session(ref.sessionId)) }
    case .sessionPanel(let ref, let panel):
      if let host = app.host(ref.hostId) { SessionPanelPage(panel: panel, session: host.session(ref.sessionId)) }
    case .workbenchPanel(let ref, let panel):
      if let host = app.host(ref.hostId) {
        SessionPanelPage(
          workbench: panel,
          session: host.session(ref.sessionId),
          onOpenMemberSession: { memberSessionId in
            app.open(.session(SessionRef(hostId: host.id, sessionId: memberSessionId)))
          }
        )
      }
    case .task(let ref):
      if let host = app.host(ref.hostId) { TaskScreen(host: host, taskId: ref.taskId) }
    // One case for both, so that a page told of another chat of its Bot is still the same page.
    case .bot, .botChat:
      if let page = route.botPage, let host = app.host(page.ref.hostId) {
        BotChatView(
          host: host, botId: page.ref.botId,
          chatId: page.chatId ?? host.bot(page.ref.botId)?.defaultChat?.id ?? "main",
          draftQuote: page.draftQuote, revealRequestId: page.revealRequestId)
      }
    case .botAbout(let ref, let chatSessionId):
      if let host = app.host(ref.hostId) {
        let chat = host.bot(ref.botId)?.chat(forSessionId: chatSessionId)
        BotAboutView(host: host, botId: ref.botId, chatSessionId: chat?.sessionId)
      }
    case .botTerminals(let ref):
      if let host = app.host(ref.hostId), host.state.isConnected, host.terminalAllowed,
        !ref.sessionId.isEmpty, host.bots.contains(where: { $0.chat(forSessionId: ref.sessionId) != nil })
      {
        SurfacesPage(session: host.session(ref.sessionId), initialFocus: .chatTerminals)
          .toolbarVisibility(.hidden, for: .tabBar)
      }
    case .botPanel(let route):
      if let host = app.host(route.hostId) {
        BotWorkPage(host: host, botId: route.botId, tab: route.tab)
      }
    case .botTask(let hostId, let botId, let requestId):
      if let host = app.host(hostId), let bot = host.bot(botId) {
        BotTaskDetailView(host: host, bot: bot, requestId: requestId)
      }
    case .botSettings(let route):
      if let host = app.host(route.hostId) {
        BotSettingsPage(host: host, botId: route.botId, page: route.tab)
      }
    case .newBot(let route):
      NewBotPage(hostId: route.hostId, prefill: route.prefill)
    case .taskDocument(let ref, let roundId, let toReview):
      if let host = app.host(ref.hostId) {
        TaskDocumentScreen(host: host, taskId: ref.taskId, roundId: roundId, toReview: toReview)
      }
    case .search: SearchView()
    case .overview:
      OverviewTabRootView()
        .safeAreaInset(edge: .bottom) { OverviewBottomAccessoryButton().padding(.horizontal, 16) }
    case .inboxDetail(let route): InboxDetailPage(initialRoute: route)
    case .overviewDetail(let route): OverviewDetailPage(route: route)
    case .newSession(let target):
      let owner = app.newSessionOwner
      NewSessionView(target: target.owner === owner ? target : NewSessionTarget(id: target.id), openedAccount: owner)
        .id(ObjectIdentifier(owner))
        .progressViewStyle(.dots)
    case .phoneReport(let noticeID):
      PhoneReportPage(noticeID: noticeID, notes: app.account.reportNotes)
        .id(ObjectIdentifier(app.account.reportNotes))
    case .newSubSession(let parent):
      if let host = app.host(parent.hostId) { NewSubSessionPage(host: host, parentId: parent.sessionId) }
    case .hosts: ComputersTab()
    case .addComputer: AddComputerPage()
    case .ownRelayDiscovery: OwnRelayDiscoveryView()
    case .host(let id):
      // A host of another account opens too, to say so.
      if let host = app.host(id) ?? app.otherAccountHosts.first(where: { $0.id == id }) { HostView(host: host) }
    case .otherAccountHosts: OtherAccountHostsPage()
    case .hostProjects(let id):
      if let host = app.host(id) { HostProjectsPage(host: host) }
    case .hostSessions(let id, let filter): SessionListView(hostId: id, filter: filter)
    case .hostSettings(let id):
      if let host = app.host(id) { GeneralSettingsPage(host: host) }
    case .hostSharing(let id):
      if let host = app.host(id) { SharingSettingsPage(host: host) }
    case .archivedSessions(let id):
      if let host = app.host(id) { ArchivedSessionsView(host: host) }
    case .manage(let id, let page):
      if let host = app.host(id) { HostManagePage(host: host, page: page) }
    case .team(let route): TeamPage(route: route)
    case .hostNotifications(let id):
      if let host = app.host(id) { HostNotificationsPage(host: host) }
    case .hostLoad(let id):
      if let host = app.host(id) { HostLoadPage(host: host) }
    case .hostTerminal(let id):
      if let host = app.host(id) { HostTerminalPage(host: host) }
    case .hostFiles(let id, let path):
      if let host = app.host(id) { HostFileBrowserPage(host: host, start: path) }
    case .hostDevices(let id):
      if let host = app.host(id) { HostDevicesPage(host: host) }
    case .network: NetworkPage()
    case .updates: UpdatesPage()
    case .project(let hostId, let path):
      if let host = app.host(hostId) { ProjectPage(host: host, path: path) }
    case .projectWorktreeSettings(let hostId, let path):
      if let host = app.host(hostId), let project = host.project(path) {
        WorktreeSettingsPage(host: host, project: project)
      }
    case .projectTerminal(let hostId, let path, let repo):
      if let host = app.host(hostId) { TerminalPage(host: host, cwd: path, repo: repo) }
    case .projectArchived(let hostId, let path, let repo):
      if let host = app.host(hostId) {
        ArchivedSessionsView(host: host, project: path, repo: repo, noProject: path == nil)
      }
    case .noProject(let hostId):
      if let host = app.host(hostId) { NoProjectPage(host: host) }
    case .artifacts: ArtifactsView()
    case .recentlyDeletedArtifacts(let hostId, let scope):
      RecentlyDeletedView(hostId: hostId, scope: scope)
    case .workflowTasks: WorkflowTasksPage()
    case .routines(let hostId):
      if RoutineCards.isOn { RoutineCardList(hostId: hostId) } else { RoutinesView(hostId: hostId) }
    case .newRoutine(let hostId, let example): NewRoutinePage(hostId: hostId, example: example)
    case .routineRun(let ref):
      if let host = app.host(ref.hostId) { RoutineRunScreen(ref: ref, host: host) }
    case .routine(let hostId, let routineId):
      if let host = app.host(hostId) {
        if RoutineCards.isOn {
          RoutineCardPage(host: host, routineId: routineId)
        } else {
          RoutinePage(host: host, routineId: routineId)
        }
      }
    case .usage(let hostId, let agent, let request):
      UsageView(hostId: hostId, agent: agent, initial: request?.part).id(request?.id)
    case .marketplace(let hostId, let tab, let link): MarketplaceView(hostId: hostId, tab: tab, link: link)
    case .plugin(let hostId, let pluginId):
      if let host = app.host(hostId) { PluginRouteView(host: host, pluginId: pluginId) }
    case .mcpServer(let hostId, let serverId):
      if let host = app.host(hostId) { McpServerRoute(host: host, serverId: serverId) }
    case .workflow(let hostId, let workflowId):
      if let host = app.host(hostId) { WorkflowPage(host: host, workflowId: workflowId) }
    case .artifact(let hostId, let id, let sheet, let place, let deliverable):
      if let host = app.host(hostId) {
        ArtifactViewer(host: host, id: id, opening: sheet, place: place, deliverable: deliverable)
      }
    case .settings: YouView()
    case .you(let page): page.view
    case .addServer(let page): AddServerView(page: page)
    case .language: LanguageView()
    }
  }
}
