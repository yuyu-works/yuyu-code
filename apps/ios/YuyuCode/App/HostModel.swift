import Observation
import SwiftUI
import UIKit
import YuyuKit

/// One host as the device sees it: its connection, its lists and the sessions open on screen.
@Observable
final class HostModel: Identifiable {
  /// The host as the lists show it, its name, system and version as it last said.
  private(set) var info: HostInfo
  let client: HostClient
  let sharedUploads = SharedUploadQueue()
  /// Saves that replace a whole list or object wait here for the one before them.
  let saves = SaveQueue()
  /// How far this device's clock is from the host's, for the times that run since one it sent.
  var clock: HostClock { client.clock }
  /// The sessions the host's clock was asked of since it connected.
  @ObservationIgnored private var clockAsked: Set<String> = []
  @ObservationIgnored private var clockReading: Task<Void, Never>?
  /// The connection to a real host, which follows the app into the background and back.
  let remote: RemoteChannel?
  private(set) var state: ConnectionState = .connecting {
    didSet { if state.isConnected { triedAgain = false } }
  }
  /// The user had an offline host tried again, and it has not answered since.
  private var triedAgain = false
  /// An answer the user waits for is long in coming because of the connection.
  private var answersSlowly = false
  var isSlow: Bool { answersSlowly && state.isConnected }
  /// How the host is reached now, directly or through the relay and which, or why the last try
  /// reached it by no route; nil until the channel first says.
  private(set) var reach: HostReach?
  /// The next round after one that reached the host by no route, until it connects.
  private(set) var nextTry: (attempt: Int, until: Date)?
  /// Whether Home still waits for its first lists.
  private(set) var arrival = HostArrival()
  /// What the host offers beyond the base protocol, from its latest welcome.
  private(set) var features: Set<String> = []
  /// A quiet resume can replace the connection while its state remains connected.
  private(set) var welcomeGeneration = 0
  /// Whether the host lets this device use its terminal, as its owner set it.
  private(set) var terminalAllowed = false
  /// Whether Kettu's cloud services are turned on for this host, read from `settings.get` and kept
  /// current by `settings.changed`; defaults to `true` until a host reports otherwise.
  private(set) var cloudEnabled = true
  private(set) var agentOrder: [String] = []
  private var accountSettings = SessionAccountSettings()
  @ObservationIgnored private var resumedSettingsTask: Task<Void, Never>?
  var settingsRevision: Int { accountSettings.revision }
  var hostSettings: HostSettings? { accountSettings.value }
  var waitingForSettings: Bool { accountSettings.waiting }
  var needsSessionAccountPick: Bool { accountSettings.requiresChoice }
  private var hasCompleteAgentList = false
  var hasLiveSessionAgents: Bool { state.isConnected && !wasRemoved && hasCompleteAgentList }
  private(set) var changingAccount = false
  /// Shared by the Marketplace, task deliveries and pending publish cards on this computer.
  private(set) var marketAccount: MarketAccount?
  @ObservationIgnored private var marketAccountRead: Task<Void, Never>?
  @ObservationIgnored private var requestedMarketAccount = false
  @ObservationIgnored let marketViews = NSHashTable<MarketplaceModel>.weakObjects()
  var canPublishToMarket: Bool { state.isConnected && info.sharedBy == nil && marketAccount?.publishing == true }
  /// Why the host last ended the connection, until it connects again.
  private(set) var closing: ClosingReason?
  /// What the host calls this device.
  private(set) var deviceName: String?
  /// The Kettu account the host is signed in to, and the one it closed this device as not its
  /// own, as the channel last said; both nil for a host of no account.
  private(set) var account: String?
  private(set) var refusedAccount: String?
  /// The host's lists as this device keeps them. Views read the copies of each list below, so a
  /// change to one session's summary redraws only what reads the summaries.
  @ObservationIgnored private var cache = HostCache() {
    didSet {
      if !suppressCachePublish, cacheBatcher.markDirty() { publish() }
    }
  }
  @ObservationIgnored private var suppressCachePublish = false
  @ObservationIgnored private var cacheBatcher = HostCachePublishBatcher()
  /// Account ID whose scoped list cache this host reads and writes (`nil` when signed out).
  @ObservationIgnored private var cacheAccountId: String?
  @ObservationIgnored private var hydrationGeneration = 0
  @ObservationIgnored private var hydrationTask: Task<Void, Never>?
  /// True once initial off-main cache hydration has finished (or no disk cache is attached).
  private(set) var cacheHydrated = true
  private(set) var summaries: [String: SessionSummary] = [:]
  /// The same summaries, each observed on its own, for the rows that show one session's.
  @ObservationIgnored private let summaryById = ObservedByKey<String, SessionSummary>()
  /// The host's workflow tasks; empty on a host from before them.
  private(set) var tasks: [String: TaskSummary] = [:]
  /// What the threads of the sub-sessions on screen say, kept so a row that comes back shows it at once.
  let subSessionDetails = SubSessionDetails()
  /// The host's Bots, dispatch requests, and installed plugin Bot channels; empty on older hosts.
  private(set) var bots: [BotView] = []
  /// A real empty "main" can disappear from the cache before its archive or delete is confirmed.
  var removingEmptyMainChats = Set<String>() {
    didSet {
      if !oldValue.isSubset(of: removingEmptyMainChats) { app?.retryDeferredBotShares() }
    }
  }
  /// Each Bot observed on its own so views reading `bot(_:)` redraw only when that Bot changes.
  @ObservationIgnored private let botById = ObservedByKey<String, BotView>()
  /// Last published Bot snapshot by id, used to diff changed Bots into `botById`.
  @ObservationIgnored private var publishedBotsById: [String: BotView] = [:]
  private(set) var botRequests: [BotRequest] = []
  /// Each request by its id, and by the session that works on it, observed on its own for the
  /// references in a thread.
  @ObservationIgnored private let botRequestById = ObservedByKey<String, BotRequest>()
  @ObservationIgnored private let botRequestBySession = ObservedByKey<String, BotRequest>()
  private(set) var botChannels: [BotChannelView] = []
  /// Monotonic per-Bot avatar cache version observed by views and widget face sync.
  private(set) var botAvatarVersions: [String: Int] = [:]
  /// Designated Personal Agent Bot ID reported by this host (nil when unset or unsupported).
  private(set) var personalBotId: String?
  /// Routing mode for the Personal Agent (`auto` or `confirm`).
  private(set) var botRoutingMode: BotRoutingMode = .auto
  /// The order the host keeps of its Bots by ID. Nil where this device's own stands: on a host
  /// from before it kept one, and after a move here until the host has taken it.
  private(set) var botOrder: [String]?
  /// A move of its Bots here that the host has not taken yet, which outlasts a launch.
  @ObservationIgnored private var botOrderUnsent = false {
    didSet {
      guard botOrderUnsent != oldValue else { return }
      HomeBotOrder.setUnsent(botOrderUnsent, for: id)
      publish()
    }
  }
  /// The last order on its way to the host; the answer to an earlier one is out of date.
  @ObservationIgnored private var botOrderSend: UUID?
  /// Bots pinned on this host (`BotGroupsState.pins`), kept beside the Bots' definitions.
  private(set) var botPins: [String: BotPin] = [:]
  /// True when the host advertises global sidebar pin support (`NoProject.sidebarPins == true`).
  var supportsSidebarPins: Bool { connectionRecovery.supportsSidebarPins }
  /// 按 Bot ID 索引的外部会话待确认记忆提议缓存。
  private(set) var botMemoryProposals: [String: [BotMemoryProposal]] = [:]
  /// 跨机目标主机与托管项目快照缓存（来自 `bots.listTargets`）。
  private(set) var botTargets: [BotHostTarget] = []
  /// Confirmed two-way pairing map (`device.id -> device.twoWayHostId`) from `remote.status` / `remote.changed`.
  private(set) var pairedDeviceHostIds: [String: String] = [:]
  /// 宿主机上托管的 SSH 服务器列表缓存（来自 `sshVault.get`）。
  private(set) var sshServers: [ManagedSshServer] = []
  /// 宿主机当前活跃的托管 SSH 会话租约列表与 ID 集合（来自 `ssh.leases` 事件与 `ssh.listLeases` 按需拉取）。
  private(set) var sshLeases: [SshAccessLease] = []
  private(set) var activeSshLeaseIds: Set<String> = []
  @ObservationIgnored private var hasLoadedHostSshLeases = false
  @ObservationIgnored private var loadedSshLeaseSessions: Set<String> = []
  /// Home's tree, built whole when a session moves in it or the tasks change, and otherwise only
  /// the parents whose sessions changed are built again.
  private(set) var cachedHomeTree: [HomeNode] = []
  /// The same parents by Home's groups, in the order each shows.
  private(set) var homeGroups = HomeGroups()
  /// Home's Needs you parents, updated only when they change so request reads and the request bar
  /// ignore updates to unrelated sessions.
  private(set) var cachedNeedsYou: [HomeNode] = []
  /// Incremented only when any session's `acpSessionId` is added, removed, or changed.
  private(set) var acpSessionIdGeneration = 0
  private(set) var homeIndex = HomeTreeIndex()
  @ObservationIgnored var workflowSnapshots: [String: TaskView] = [:]
  @ObservationIgnored private var workflowNotes: [String: WorkflowNote] = [:]
  /// Workflows asked to stop whose answer has not come.
  private(set) var stoppingWorkflows: Set<String> = []
  /// What the computer said of conversations workflows started from that the lists do not hold.
  var askedSessions: [String: AskedSession] = [:]
  @ObservationIgnored private var homeTotals = HomeTotals()
  /// The cache's revision of the summaries last published.
  @ObservationIgnored private var summaryRevision = 0
  /// Monotonic counters guarding snapshot-to-summary reconciliation against newer live events.
  @ObservationIgnored private var summaryMutationSeq = 0
  @ObservationIgnored private var summaryBaselineSeq = 0
  @ObservationIgnored private var summaryMutationById: [String: Int] = [:]
  /// The requests Home's parents hold, as a scalar the notifications' tidying follows without
  /// reading every summary.
  private(set) var cachedNeedsYouCount = 0
  /// Moves on whenever the requests its sessions wait with may be others, so they are read again.
  private(set) var requestRounds = RequestRounds()
  /// 等待权限审批的可见会话数，供会话返回键徽标读取而不订阅整个 summaries 字典。
  private(set) var cachedPermissionCount = 0
  /// 按项目维度统计的等待权限审批可见会话数（nil 表示无项目），供项目页返回键角标扣减本页计数。
  private(set) var cachedPermissionCountByProject: [String?: Int] = [:]
  private(set) var cachedOverviewBadge = 0
  private(set) var cachedReadyCount = 0
  /// 当前宿主机上处于等待用户审批的 Bot 对话会话（`bot_main`，含已上报的 `bot_work_request` 与授权请求）。
  private(set) var waitingBotMainSessions: [SessionSummary] = []
  private(set) var projects: [Project] = []
  /// The No project group's orders; nil until a host that keeps them has said.
  private(set) var noProject: NoProject?
  private(set) var agents: [AgentStatus] = []
  private(set) var agentOptions: [AgentOptions] = []
  /// Host model providers (`providers.list`), kept fresh on connect and `providers.changed`.
  private(set) var providers: [HostModelProvider] = []
  @ObservationIgnored private var balanceFailures = UsageBalanceFailures()
  /// Per-agent model provider bindings and defaults (`agentProviders.listAll`).
  private(set) var agentProviders: [String: AgentProvidersConfig] = [:]
  @ObservationIgnored private var agentProviderWrites = 0
  /// This connection's prepared session, which New session shows the options of.
  private(set) var prepared: SessionSummary?
  /// The lists read at least once, from the host or from what this device saved of it.
  private(set) var known: Set<HostList> = []
  /// The sessions are among them.
  var loaded: Bool { known.contains(.sessions) }
  private(set) var boardListReady = false
  /// What could not be read of the lists on this connection. The computer is connected all the
  /// same, and what was read before stays.
  private(set) var gaps: [HostList: HostListGap] = [:]
  /// The lists are being read, on a new connection or because the user asked for the missing ones.
  private(set) var readingLists = false
  /// When the lists shown were last current, while they are not live: the time they were saved,
  /// for lists drawn from this device's cache, or when the connection dropped. Nil once the host
  /// has sent them on this connection.
  private(set) var cachedAt: Date?
  /// The last request from the list that failed, for an alert.
  var actionError: String?
  /// Whether its GitHub CLI can star Kettu's repository and whether it is starred; nil until asked.
  var star: GitHubStarState?
  /// Latest remote desktop capability and runtime status reported by this host; nil until probed.
  private(set) var remoteDesktopStatus: RemoteDesktopHostStatus?
  private(set) var desktopStopping = false
  private var desktopStatusGeneration: Int?
  var currentDesktopDisplays: [RemoteDesktopDisplay] {
    desktopStatusGeneration == welcomeGeneration ? remoteDesktopStatus?.displays ?? [] : []
  }
  /// True when the host responded that remote desktop is unsupported (older host or headless daemon).
  private(set) var remoteDesktopUnsupported = false
  /// The other clients that have a session this device watches in front, by session, as the host
  /// last said; the host's own window and other devices, never this one.
  private(set) var viewers: [String: [SessionViewer]] = [:]
  private(set) var appIssue: HostAppIssue?
  /// Open desktop browser tabs reported to the host for watched sessions.
  @ObservationIgnored let browserTabs = SessionBrowserTabs()
  @ObservationIgnored let screens: SessionScreens
  /// 按页面 token 管理前台 Bot 可见性声明与 `bots.show` 串行上报。
  @ObservationIgnored let botScreens: BotScreens
  /// Ref-counts active device list views and syncs `devices.watchList` / `devices.unwatchList`.
  @ObservationIgnored let deviceListWatcher: MobileDeviceListWatcher
  /// The app it belongs to, for what the other computers know, such as an account's newest limits.
  @ObservationIgnored weak var app: AppModel?
  /// 已创建的管理模型缓存，用于在不触发懒初始化的前提下同步连接状态变更。
  @ObservationIgnored private var createdAdmin: HostAdminModel?
  /// What the owner manages on the host, read once a page first asks.
  var admin: HostAdminModel {
    if let createdAdmin { return createdAdmin }
    let model = HostAdminModel(host: self)
    createdAdmin = model
    return model
  }
  /// 仅在管理模型已初始化时返回，供高频状态查询（如列表与连接信号）避免无谓创建。
  var adminIfCreated: HostAdminModel? { createdAdmin }
  /// 主机当前是否处于更新重启安装流程中（超时后自动恢复常规连接判定）。
  var isRestartingForUpdate: Bool {
    guard let admin = createdAdmin, admin.isRestartingForUpdate else { return false }
    return !admin.updateTracker.isRestartTimedOut()
  }
  /// The pull requests and issues its replies name.
  @ObservationIgnored private(set) lazy var references = GitHubReferences(host: self)
  /// Pending copies belong to this computer, even when the import page is closed.
  @ObservationIgnored private(set) lazy var sessionImports = SessionImportState(
    client: client, hostId: id, cache: deviceCache
  ) { [weak self] in
    guard let self, self.state.isConnected else { return nil }
    return self.welcomeGeneration
  }
  /// The titles of the artifacts its replies link to by address alone.
  @ObservationIgnored private(set) lazy var artifactTitles = ArtifactTitles(client: client)
  /// The sessions and Bot requests its threads can name.
  @ObservationIgnored private(set) lazy var threadRefs = ThreadRefDirectory(host: self)
  /// Its load, while something on screen follows it.
  @ObservationIgnored private(set) lazy var load = HostLoadModel(host: self)
  @ObservationIgnored private var createdBotSpends: BotSpendStore?
  /// Shared per-Bot daily spend cache and poller while any Bot page on this host is in front.
  var botSpends: BotSpendStore {
    if let createdBotSpends { return createdBotSpends }
    let store = BotSpendStore(host: self)
    createdBotSpends = store
    return store
  }

  @ObservationIgnored private var sessionModels: [String: SessionModel] = [:]
  /// The sessions whose screens were in front last, the latest last: their threads stay when no
  /// screen shows them, so going back to one draws it at once.
  @ObservationIgnored private var recentSessions: [String] = []
  /// How many sessions keep their threads once left, besides those a screen holds.
  static let keptThreads = 5
  /// The host's summaries say when a running turn started and how far its plan got, so Home reads
  /// no session's thread for them.
  private(set) var reportsRunState = false
  @ObservationIgnored private var task: Task<Void, Never>?
  /// Active full reload triggered by a non-resumed connection; cancelled when a newer connect or disconnect occurs.
  @ObservationIgnored private var reloadTask: Task<Void, Never>?
  /// Non-Home secondary RPCs (Inbox, Settings, Providers, Remote status) running after Phase 1 makes Home fresh.
  @ObservationIgnored private var secondaryReloadTask: Task<Void, Never>?
  private enum WelcomeRefresh {
    case reload(Int)
    case resume
  }
  @ObservationIgnored private var deferredWelcome: WelcomeRefresh?
  /// Lightweight coalesced `sessions.list` refresh used on foreground return, resumed reconnect, or global resync.
  @ObservationIgnored private var sessionsRefreshTask: Task<Void, Never>?
  @ObservationIgnored private var sessionsRefreshPending = false
  @ObservationIgnored private var boardListRecovery = BoardListRecovery()
  @ObservationIgnored private var boardListRetry: Task<Void, Never>?
  @ObservationIgnored private var sessionsRefreshForceFull = false
  /// Coordinates displayed connection state, monotonic reload generations, and retry recovery.
  private var connectionRecovery = HostConnectionRecovery()
  var boardConnecting: Bool {
    connectionRecovery.boardConnecting(
      signalBusy: signal.isBusy, restarting: isRestartingForUpdate, closing: closing)
  }
  /// Coalesces deferred off-screen thread release onto the next main-actor turn.
  @ObservationIgnored private var pendingReleaseThreads = false
  /// Background sign-in for a previously paired computer.
  @ObservationIgnored private var daemonBackfillTask: Task<Void, Never>?
  @ObservationIgnored private var lastDaemonAttempt: (owner: PairingAccount, snapshot: DaemonAttachSnapshot)?
  @ObservationIgnored private var listeners: [UUID: AsyncStream<JSONValue>.Continuation] = [:]
  @ObservationIgnored private var followers: [UUID: AsyncStream<HostUpdate>.Continuation] = [:]
  @ObservationIgnored private var terminalFeed: AsyncStream<ChannelMessage>.Continuation?
  @ObservationIgnored private var deviceFeed: AsyncStream<ChannelMessage>.Continuation?
  @ObservationIgnored private var remoteDesktopFeeds: [UUID: AsyncStream<ChannelMessage>.Continuation] = [:]
  /// Where the lists and threads are saved; nil once the host is removed, so nothing is saved again.
  @ObservationIgnored private(set) var deviceCache: DeviceCache?
  @ObservationIgnored var savedUsage: UsagePageModel.Saved?

  private(set) var usageRevision = 0

  func forgetUsage() {
    savedUsage = nil
    usageRevision += 1
  }

  /// Keep the pre-upgrade registrations apart from cache writes triggered by reconnecting.
  @ObservationIgnored private(set) var previousShareAgents: (savedAt: Date, agents: [AgentStatus])?
  /// Saves the threads of the sessions likely to be opened next, while the user waits for nothing.
  @ObservationIgnored private var readAhead: ThreadReadAhead?
  /// The channel of `client`, which knows what the user waits for.
  @ObservationIgnored private let asking: AskingChannel
  /// A missing summary alone cannot tell a pending alert whether its session was deleted.
  private(set) var deletedSessions: Set<String> = []
  /// Where its sessions' drafts are kept; nil once the host is removed, like the cache.
  @ObservationIgnored private var drafts: DraftStore?
  /// The editor's unsaved files, which outlive the pages that edit them.
  @ObservationIgnored private let fileDrafts = FileDrafts()
  /// Fallback GenUI draft store used only when a host runs outside an `AppModel`.
  @ObservationIgnored private let localGenUiDrafts = GenUiDraftStore()
  /// Shared in-memory GenUI draft coordinator for this host's sessions.
  var genUiDrafts: GenUiDraftStore { app?.genUiDrafts ?? localGenUiDrafts }
  /// Notes written for tasks' waiting steps, and the steps whose answer is on its way.
  var taskDrafts: [String: String] = [:]
  /// What was typed in the Commit and Create pull request sheets, until the write it was for goes through.
  var gitDrafts: [String: GitMessage] = [:]
  var taskSends: Set<String> = []
  /// The lists went stale only because the connection dropped, so a resumed session makes them
  /// live again.
  @ObservationIgnored private var listsDropped = false
  /// 本次运行周期是否已与主机完成至少一次在线会话列表同步（冷启动仅从磁盘恢复时为 false，确保首次传 since=0 拉全量基线）。
  @ObservationIgnored private var hasLiveSessionSync = false
  /// True once `bots.list` has succeeded on the current connection (false when only restored from
  /// disk cache or while disconnected/reloading).
  private var hasLiveBotsSync = false
  private(set) var botListFailed = false
  /// The host kept the session through the drop: the next connection reads nothing again.
  @ObservationIgnored private var resuming = false
  /// Attachment records of messages dropped while the host was away, removed once it is back.
  @ObservationIgnored private var unusedAttachments: [String] = []

  var id: String { info.id }

  /// True when the host is connected and its live Bot list has been fetched without errors.
  var botsLoadedLive: Bool { state.isConnected && hasLiveBotsSync && gaps[.bots] == nil }

  /// Binary values cross the connection, so the composer can upload pictures and files.
  var carriesBytes: Bool { features.contains(ByteStreams.feature) }

  /// True when the connected host advertises Phase 1 Personal Agent support (`personal-agent-v1`).
  var supportsPersonalAgent: Bool { features.contains(personalAgentV1Feature) }

  /// The host's designated Personal Agent Bot when supported and present.
  var personalBot: BotView? {
    guard supportsPersonalAgent, let id = personalBotId else { return nil }
    return bot(id)
  }

  /// True when `botId` is this host's active Personal Agent and the host supports `personal-agent-v1`.
  func isPersonalBot(_ botId: String) -> Bool {
    supportsPersonalAgent && personalBotId == botId
  }

  /// Whether the host advertises `queue-reorder`, allowing queued messages to be reordered.
  var supportsQueueReorder: Bool { QueueReorder.isSupported(features: features) }

  /// Whether this phone may drive the host's browser. Without it, tabs can only be watched.
  var supportsBrowserControl: Bool { features.contains(browserControlFeature) }

  /// Whether synced items and key transfers can be approved from this phone.
  var supportsSyncApprovals: Bool { features.contains(syncApprovalsFeature) }

  /// Whether the host keeps the chats of a Bot that moves away. An older one deletes them.
  var keepsMovedBotChats: Bool { features.contains(botMoveKeepsChatsFeature) }

  /// Whether the host advertises `bot-work-spend` (`Bot.work` and `bots.spend`).
  var supportsBotWorkSpend: Bool { BotWorkModel.isSupported(features: features) }

  /// Live agent order synced from settings, falling back to admin settings when already loaded.
  var effectiveAgentOrder: [String] {
    agentOrder.isEmpty ? (adminIfCreated?.settings?.agentOrder ?? []) : agentOrder
  }

  /// Where terminal requests go: the host's own channel.
  var terminalChannel: any HostChannel { client.channel }

  /// The connection states and terminal events, for the host's one terminal model.
  func terminalMessages() -> AsyncStream<ChannelMessage> {
    let (stream, continuation) = AsyncStream<ChannelMessage>.makeStream()
    terminalFeed?.finish()
    terminalFeed = continuation
    continuation.yield(.state(state))
    return stream
  }

  /// The connection states and the device host's events, for the host's one mobile devices model.
  func deviceMessages() -> AsyncStream<ChannelMessage> {
    let (stream, continuation) = AsyncStream<ChannelMessage>.makeStream()
    deviceFeed?.finish()
    deviceFeed = continuation
    continuation.yield(.state(state))
    return stream
  }

  /// Connection states and `remoteDesktop.*` events for an active remote desktop viewer.
  func remoteDesktopMessages() -> AsyncStream<ChannelMessage> {
    let (stream, continuation) = AsyncStream<ChannelMessage>.makeStream()
    let token = UUID()
    remoteDesktopFeeds[token] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.remoteDesktopFeeds[token] = nil }
    }
    continuation.yield(.state(state))
    return stream
  }

  /// Refreshes remote desktop capability and permission status from the host when connected.
  func refreshRemoteDesktopStatus() async {
    guard state.isConnected else { return }
    let generation = welcomeGeneration
    do {
      let status = try await RemoteDesktopClient(channel: client.channel).status()
      var next = RemoteDesktopStatusState(
        status: remoteDesktopStatus, unsupported: remoteDesktopUnsupported, generation: desktopStatusGeneration)
      guard next.apply(status: status, forGeneration: generation, currentGeneration: welcomeGeneration) else { return }
      desktopStatusGeneration = next.generation
      remoteDesktopStatus = next.status
      remoteDesktopUnsupported = next.unsupported
    } catch let error as HostRequestError where error.isUnsupportedMethod || error.code == "forbidden" {
      var next = RemoteDesktopStatusState(
        status: remoteDesktopStatus, unsupported: remoteDesktopUnsupported, generation: desktopStatusGeneration)
      guard next.markUnsupported(forGeneration: generation, currentGeneration: welcomeGeneration) else { return }
      desktopStatusGeneration = next.generation
      remoteDesktopStatus = next.status
      remoteDesktopUnsupported = next.unsupported
    } catch {
      // Preserve last known status on transient network errors.
    }
  }

  /// The requests of `sessionId`, or of every session, may be others than those read before.
  func requestsMayDiffer(_ sessionId: String? = nil) { cache.requestsMayDiffer(sessionId) }

  private static func publish(
    _ next: [String: BotRequest], before: [String: BotRequest], into slots: ObservedByKey<String, BotRequest>
  ) {
    for id in Set(before.keys).union(next.keys) where before[id] != next[id] { slots[id] = next[id] }
  }

  /// Reads the host's clock from a running session when nothing opened since it connected said it,
  /// as while only the lists show. A host whose lists do not say how sessions run has its running
  /// ones read anyway, by `RunLines`.
  private func readClock() {
    guard clockReading == nil, state.isConnected, reportsRunState, !clock.isFresh,
      let running = summaries.values.first(where: { $0.status.isRunning && !clockAsked.contains($0.id) })
    else { return }
    sampleClock(running.id)
  }

  func readLaterClock() {
    guard state.isConnected, clockReading == nil, let inbox = app?.agentInbox.state,
      let session = clock.laterSession(in: inbox, hostId: id, connection: welcomeGeneration)
    else { return }
    sampleClock(session)
  }

  private func sampleClock(_ session: String) {
    clockAsked.insert(session)
    clockReading = Task {
      try? await client.readClock(session)
      clockReading = nil
    }
  }

  /// Coalesces multiple `cache` mutations inside `body` into a single `publish()` pass.
  private func batchCache(_ body: () -> Void) {
    cacheBatcher.begin()
    defer {
      if cacheBatcher.end() { publish() }
    }
    body()
  }

  /// Copies each list that changed out of the cache, and hands each open session its own summary.
  private func publish() {
    var moved = false
    var touched: Set<String> = []
    if cache.summaryRevision != summaryRevision {
      // Only the sessions the cache says changed are compared, unless any may have or the cache was reset.
      let changed = summaryRevision < cache.summaryRevision ? cache.changedSessions(since: summaryRevision) : nil
      summaryRevision = cache.summaryRevision
      let before = summaries
      summaries = cache.summaries
      var waitingBotMainTouched = false
      var acpSessionIdTouched = false
      for id in changed ?? Set(before.keys).union(summaries.keys) where before[id] != summaries[id] {
        summaryById.updateIfTracked(id, to: summaries[id])
        touched.insert(id)
        if WaitingBotMainSessions.matches(before[id]) || WaitingBotMainSessions.matches(summaries[id]) {
          waitingBotMainTouched = true
        }
        if before[id]?.acpSessionId != summaries[id]?.acpSessionId { acpSessionIdTouched = true }
        if HomeTreeIndex.moves(before[id], summaries[id]) { moved = true }
        if let old = before[id], let new = summaries[id] { readAhead?.changed(from: old, to: new) }
      }
      if waitingBotMainTouched {
        let nextWaiting = WaitingBotMainSessions.list(in: summaries)
        if waitingBotMainSessions != nextWaiting { waitingBotMainSessions = nextWaiting }
      }
      if acpSessionIdTouched { acpSessionIdGeneration += 1 }
      if changed == nil {
        summaryMutationSeq += 1
        summaryBaselineSeq = summaryMutationSeq
        summaryMutationById.removeAll()
      } else if !touched.isEmpty {
        summaryMutationSeq += 1
        for id in touched { summaryMutationById[id] = summaryMutationSeq }
      }
      if !touched.isEmpty {
        for model in sessionModels.values { model.summaryChanged(summaries[model.id]) }
        countPermissions(touched, before: before, whole: moved)
        readAhead?.update()
        readClock()
      }
    }
    if tasks != cache.tasks {
      tasks = cache.tasks
      workflowSnapshots = workflowSnapshots.filter { tasks[$0.key] != nil }
      moved = true
    }
    if publishedBotsById != cache.bots {
      let before = publishedBotsById
      publishedBotsById = cache.bots
      for botId in Set(before.keys).union(publishedBotsById.keys)
      where before[botId] != publishedBotsById[botId] {
        let oldBot = before[botId]
        let newBot = publishedBotsById[botId]
        botById[botId] = newBot
        syncBotAvatarCache(botId: botId, before: oldBot, after: newBot)
      }
      let nextBots = BotView.homeOrdered(Array(publishedBotsById.values))
      if bots != nextBots {
        bots = nextBots
        app?.retryDeferredBotShares()
      }
    }
    let nextBotRequests = cache.botRequests.values.sorted { $0.updatedAt > $1.updatedAt }
    if botRequests != nextBotRequests {
      let before = botRequests
      botRequests = nextBotRequests
      let index = { (requests: [BotRequest]) in Dictionary(requests.map { ($0.id, $0) }) { first, _ in first } }
      Self.publish(index(nextBotRequests), before: index(before), into: botRequestById)
      Self.publish(
        ThreadRefs.workBySession(nextBotRequests), before: ThreadRefs.workBySession(before), into: botRequestBySession)
      sessionModels.values.forEach { $0.resolveDeliverableRevealIfReady() }
    }
    if botChannels != cache.botChannels { botChannels = cache.botChannels }
    if personalBotId != cache.personalBotId { personalBotId = cache.personalBotId }
    if botRoutingMode != cache.botRoutingMode { botRoutingMode = cache.botRoutingMode }
    let nextBotOrder = botOrderUnsent ? nil : cache.botOrder
    if botOrder != nextBotOrder { botOrder = nextBotOrder }
    if botPins != cache.botPins { botPins = cache.botPins }
    if botMemoryProposals != cache.botMemoryProposals { botMemoryProposals = cache.botMemoryProposals }
    if projects != cache.projects {
      projects = cache.projects
      if !tasks.isEmpty { moved = true }
    }
    if moved {
      buildHomeTreeWhole()
    } else if !touched.isEmpty {
      buildHomeParents(of: touched)
    }
    if requestRounds != cache.requestRounds { requestRounds = cache.requestRounds }
    if noProject != cache.noProject { noProject = cache.noProject }
    if agents != cache.agents { agents = cache.agents }
    if agentOptions != cache.agentOptions { agentOptions = cache.agentOptions }
    if prepared != cache.prepared { prepared = cache.prepared }
    if known != cache.known { known = cache.known }
    if boardListReady != cache.boardListReady { boardListReady = cache.boardListReady }
  }

  /// The visible sessions that wait for a permission: counted again whole when a session moved,
  /// else only the sessions that changed are counted again, which keep their place.
  private func countPermissions(_ ids: Set<String>, before: [String: SessionSummary], whole: Bool) {
    var count = cachedPermissionCount
    var byProject = cachedPermissionCountByProject
    if whole {
      count = 0
      byProject = [:]
      for summary in visibleSessions where summary.attention == .permission {
        count += 1
        let key: String? = summary.scratch ? nil : summary.projectPath
        byProject[key, default: 0] += 1
      }
    } else {
      for id in ids {
        if let old = before[id], Self.isVisible(old), old.attention == .permission {
          count -= 1
          let key: String? = old.scratch ? nil : old.projectPath
          let next = (byProject[key] ?? 0) - 1
          if next > 0 { byProject[key] = next } else { byProject.removeValue(forKey: key) }
        }
        if let new = summaries[id], Self.isVisible(new), new.attention == .permission {
          count += 1
          let key: String? = new.scratch ? nil : new.projectPath
          byProject[key, default: 0] += 1
        }
      }
      count = max(0, count)
    }
    if cachedPermissionCount != count { cachedPermissionCount = count }
    if cachedPermissionCountByProject != byProject { cachedPermissionCountByProject = byProject }
  }

  /// 指定项目（nil 表示无项目）中当前等待权限审批的可见会话数。
  func cachedPermissionCount(inProject path: String?) -> Int {
    cachedPermissionCountByProject[path] ?? 0
  }

  private static func isVisible(_ summary: SessionSummary) -> Bool {
    summary.archivedAt == nil && summary.parentId == nil && (summary.origin == .user || summary.origin == .subagent)
  }

  private func buildHomeTreeWhole() {
    let (nodes, index) = buildHomeTree()
    if homeIndex != index { homeIndex = index }
    cachedHomeTree = nodes
    let groups = HomeGroups(nodes)
    homeGroups = groups
    if cachedNeedsYou != groups.needsYou { cachedNeedsYou = groups.needsYou }
    setHomeTotals(HomeTotals(nodes))
  }

  /// Builds again only the parents the sessions `ids` show under, each moved within its group.
  private func buildHomeParents(of ids: Set<String>) {
    let parents = Set(ids.compactMap { homeIndex.parents[$0] })
    guard !parents.isEmpty else { return }
    var nodes = cachedHomeTree
    var groups = homeGroups
    var totals = homeTotals
    var changed = false
    for parentId in parents {
      guard let place = homeIndex.places[parentId], place < nodes.count else { continue }
      let old = nodes[place]
      guard let new = rebuilt(old, homeIndex) else { return buildHomeTreeWhole() }
      guard new != old else { continue }
      nodes[place] = new
      groups.replace(old, with: new)
      totals.replace(old, with: new)
      changed = true
    }
    guard changed else { return }
    cachedHomeTree = nodes
    homeGroups = groups
    if cachedNeedsYou != groups.needsYou { cachedNeedsYou = groups.needsYou }
    setHomeTotals(totals)
  }

  private func setHomeTotals(_ totals: HomeTotals) {
    homeTotals = totals
    refreshHomeTotals()
  }

  /// Publishes the totals only when they change, so what follows them is not drawn again for
  /// nothing.
  private func refreshHomeTotals() {
    if cachedNeedsYouCount != homeTotals.needsYou { cachedNeedsYouCount = homeTotals.needsYou }
    if cachedOverviewBadge != homeTotals.overview { cachedOverviewBadge = homeTotals.overview }
    if cachedReadyCount != homeTotals.ready { cachedReadyCount = homeTotals.ready }
  }

  /// The prepared session as the host answered with it, should its event not have come yet, for
  /// the start `key` names: the computer, agent and folder.
  func hold(prepared summary: SessionSummary, for key: String) {
    cache.apply(.sessionSummary(summary))
    preparedKey = key
  }

  /// The start the prepared session held is for.
  @ObservationIgnored private var preparedKey: String?
  /// How many New session pages want a prepared session for each start. The host answers every
  /// request for the same start with the same session, so it goes only once no page wants it.
  @ObservationIgnored private var preparedClaims: [String: Int] = [:]

  func claimPrepared(_ key: String) { preparedClaims[key, default: 0] += 1 }

  /// Whether a page besides the asking one wants a prepared session for `key`.
  func preparedClaimedByOthers(_ key: String) -> Bool { preparedClaims[key, default: 0] > 1 }

  /// A page no longer wants a prepared session for `key`; the one held for it goes once none does.
  func releasePrepared(_ key: String) {
    let left = preparedClaims[key, default: 1] - 1
    preparedClaims[key] = left > 0 ? left : nil
    guard left <= 0, preparedKey == key, let held = prepared else { return }
    preparedKey = nil
    Task { try? await client.discardSession(held.id) }
  }
  /// The host removed this device; it can be paired again or removed here too.
  var wasRemoved: Bool { closing == .removed }

  /// Whether this computer is still paired to this device as a recognizable Bot home host.
  var isPairedBotHomeHost: Bool {
    BotHomeHost.isPairedBotHomeHost(closing: closing, wasRemoved: wasRemoved)
  }

  /// One session's summary, which a view that reads it here is drawn again for only when that
  /// summary changes, where reading `summaries` draws it again on any session's change.
  func summary(_ id: String) -> SessionSummary? {
    summaryById.value(for: id) { cache.summaries[id] }
  }

  /// Maps requested `acpSessionId` values to matching session IDs without observing the whole
  /// `summaries` dictionary; callers subscribe to `acpSessionIdGeneration` instead.
  func sessionIds(matchingAcpSessionIds conversationIds: Set<String>) -> [String: String] {
    guard !conversationIds.isEmpty else { return [:] }
    var out: [String: String] = [:]
    for summary in cache.summaries.values {
      guard let acp = summary.acpSessionId, conversationIds.contains(acp), out[acp] == nil else { continue }
      out[acp] = summary.id
      if out.count == conversationIds.count { break }
    }
    return out
  }

  /// An agent by the name the host gives it, or "the agent" when the host lists none by its id.
  func agentName(_ agentId: String?) -> String {
    agents.first { $0.id == agentId }?.name ?? cache.agentName(agentId)
  }

  /// The harness an agent runs, as the host names it: Claude Code for `claude-code~work` too.
  func harnessName(_ agentId: String?) -> String {
    AgentHarnessNaming.resolve(agentId: agentId, agents: agents, fallbackAgentName: agentName)
  }

  /// "Lin's Mac mini" for a teammate's host.
  var displayName: String {
    info.sharedBy.map { String(localized: "\($0)'s \(info.name)") } ?? info.name
  }

  init(
    info: HostInfo, channel: any HostChannel, deviceName: String? = nil, deviceCache: DeviceCache? = nil,
    drafts: DraftStore? = nil, accountId: String? = nil
  ) {
    self.info = info
    let artifactCache = ArtifactCache(diskFolder: deviceCache != nil ? ArtifactCache.diskFolder(for: info.id) : nil)
    let pictures = PictureCache(diskFolder: deviceCache != nil ? PictureCache.diskFolder(for: info.id) : nil)
    let asking = AskingChannel(channel)
    client = HostClient(channel: asking, artifactCache: artifactCache, pictures: pictures)
    screens = SessionScreens(client: client)
    botScreens = BotScreens(client: client)
    deviceListWatcher = MobileDeviceListWatcher(devices: MobileDeviceClient(channel: channel))
    remote = channel as? RemoteChannel
    self.asking = asking
    self.deviceName = deviceName
    self.deviceCache = deviceCache
    self.drafts = drafts
    self.cacheAccountId = accountId
    self.cacheHydrated = true
    botOrderUnsent = HomeBotOrder.isUnsent(for: info.id)
    screens.onUnwatch = { [weak self] sessionId in
      self?.sessionModels[sessionId]?.unwatched()
      self?.scheduleReleaseThreads()
    }
    botScreens.onShowSettled = { [weak self] token, succeeded in
      self?.cache.settleBotUnreadClear(token: token, succeeded: succeeded)
    }
    botScreens.onChatMarkReadSettled = { [weak self] token, sessionId, succeeded in
      self?.cache.settleBotUnreadChat(token: token, sessionId: sessionId, succeeded: succeeded)
    }
    asking.onSlow { [weak self] in self?.answersSlowly = $0 }
    readAhead = threadReadAhead(over: channel)
    asking.onWait { [weak self] in self?.app?.allHosts.forEach { $0.readAhead?.update() } }
  }

  /// Hydrates this host's cached lists off the main thread for `accountId`, skipping disk I/O,
  /// JSON decoding, and tree construction before the first frame.
  func hydrateCachedLists(accountId: String?) {
    cacheAccountId = accountId
    hydrationTask?.cancel()
    hydrationTask = nil
    hydrationGeneration += 1
    let generation = hydrationGeneration
    guard let store = deviceCache, !wasRemoved else {
      cacheHydrated = true
      return
    }
    cacheHydrated = false
    let hostId = id
    hydrationTask = Task.detached(priority: .userInitiated) { [weak self] in
      let loaded = await store.loadListsAsync(hostId, accountId: accountId)
      guard !Task.isCancelled else { return }
      let prepared = loaded.map { HostCacheHydration.prepare($0, accountId: accountId) }
      guard !Task.isCancelled else { return }
      await MainActor.run {
        guard let self, self.hydrationGeneration == generation else { return }
        self.hydrationTask = nil
        if let prepared,
          HostCacheHydration.shouldApply(
            loadedAccountId: prepared.accountId,
            currentAccountId: self.cacheAccountId,
            hasLiveData: self.hasLiveSessionSync || (self.loaded && self.cachedAt == nil),
            isReloadingLists: self.reloadTask != nil || self.readingLists || self.sessionsRefreshTask != nil,
            hostRemoved: self.wasRemoved || self.deviceCache == nil,
            belongsElsewhere: self.belongsElsewhere(signedIn: self.cacheAccountId)
          )
        {
          self.applyPreparedCache(prepared)
        }
        self.cacheHydrated = true
        if self.app?.hosts.allSatisfy(\.cacheHydrated) ?? true {
          HomeBoard.refreshNow()
        }
      }
    }
  }

  /// Applies pre-built off-main cache hydration results directly without rebuilding `HomeTree`.
  private func applyPreparedCache(_ hydrated: PreparedHostLists) {
    suppressCachePublish = true
    cache = hydrated.cache
    suppressCachePublish = false

    summaryRevision = hydrated.cache.summaryRevision
    summaries = hydrated.cache.summaries
    summaryById.updateAllTracked { hydrated.cache.summaries[$0] }
    if waitingBotMainSessions != hydrated.waitingBotMainSessions {
      waitingBotMainSessions = hydrated.waitingBotMainSessions
    }
    if hydrated.cache.summaries.values.contains(where: { $0.acpSessionId != nil }) {
      acpSessionIdGeneration += 1
    }
    summaryMutationSeq += 1
    summaryBaselineSeq = summaryMutationSeq
    summaryMutationById.removeAll()
    for model in sessionModels.values { model.summaryChanged(summaries[model.id]) }
    if cachedPermissionCount != hydrated.permissionCount { cachedPermissionCount = hydrated.permissionCount }
    if cachedPermissionCountByProject != hydrated.permissionCountByProject {
      cachedPermissionCountByProject = hydrated.permissionCountByProject
    }
    tasks = hydrated.cache.tasks
    publishedBotsById = hydrated.cache.bots
    botById.updateAllTracked { hydrated.cache.bots[$0] }
    for (botId, newBot) in hydrated.cache.bots {
      syncBotAvatarCache(botId: botId, before: nil, after: newBot)
    }
    if bots != hydrated.orderedBots {
      bots = hydrated.orderedBots
      app?.retryDeferredBotShares()
    }
    if botRequests != hydrated.sortedBotRequests {
      let before = botRequests
      botRequests = hydrated.sortedBotRequests
      let index = { (requests: [BotRequest]) in Dictionary(requests.map { ($0.id, $0) }) { first, _ in first } }
      Self.publish(index(hydrated.sortedBotRequests), before: index(before), into: botRequestById)
      Self.publish(
        ThreadRefs.workBySession(hydrated.sortedBotRequests), before: ThreadRefs.workBySession(before),
        into: botRequestBySession)
    }
    if botChannels != hydrated.cache.botChannels { botChannels = hydrated.cache.botChannels }
    if personalBotId != hydrated.cache.personalBotId { personalBotId = hydrated.cache.personalBotId }
    if botRoutingMode != hydrated.cache.botRoutingMode { botRoutingMode = hydrated.cache.botRoutingMode }
    let nextBotOrder = botOrderUnsent ? nil : hydrated.cache.botOrder
    if botOrder != nextBotOrder { botOrder = nextBotOrder }
    if botPins != hydrated.cache.botPins { botPins = hydrated.cache.botPins }
    if botMemoryProposals != hydrated.cache.botMemoryProposals { botMemoryProposals = hydrated.cache.botMemoryProposals }
    if projects != hydrated.cache.projects { projects = hydrated.cache.projects }
    if homeIndex != hydrated.treeIndex { homeIndex = hydrated.treeIndex }
    let nodes = hydrated.treeNodes.map { HomeNode(host: self, core: $0) }
    cachedHomeTree = nodes
    let groups = HomeGroups(nodes)
    homeGroups = groups
    if cachedNeedsYou != groups.needsYou { cachedNeedsYou = groups.needsYou }
    setHomeTotals(HomeTotals(nodes))
    if requestRounds != hydrated.cache.requestRounds { requestRounds = hydrated.cache.requestRounds }
    if noProject != hydrated.cache.noProject { noProject = hydrated.cache.noProject }
    if agents != hydrated.cache.agents { agents = hydrated.cache.agents }
    if agentOptions != hydrated.cache.agentOptions { agentOptions = hydrated.cache.agentOptions }
    if prepared != hydrated.cache.prepared { prepared = hydrated.cache.prepared }
    if known != hydrated.cache.known { known = hydrated.cache.known }
    if boardListReady != hydrated.cache.boardListReady { boardListReady = hydrated.cache.boardListReady }
    cachedAt = hydrated.cached.savedAt
    if hydrated.cached.known?.contains(.agents) != false {
      previousShareAgents = (hydrated.cached.savedAt, hydrated.cached.agents)
    }
    // Its assistant stays marked and first until the computer says what it has.
    if hydrated.cached.personalAgent == true && features.isEmpty {
      features = [personalAgentV1Feature]
    }
  }

  /// Clears in-memory lists and invalidates any in-flight reload when the signed-in account
  /// changes or signs out. Hydrates from the new account's scoped cache only when `hydrate` is
  /// true (offline hosts); still-connected hosts reload live after `remote.accountChanged()`.
  @discardableResult
  func resetForAccountChange(to accountId: String?, hydrate: Bool) -> Int {
    hydrationTask?.cancel()
    hydrationTask = nil
    hydrationGeneration += 1
    cacheAccountId = accountId
    deferredWelcome = nil
    reloadTask?.cancel()
    reloadTask = nil
    secondaryReloadTask?.cancel()
    secondaryReloadTask = nil
    cancelSessionsRefresh()
    readingLists = false
    connectionRecovery.invalidateInFlightReload()
    clearCachedListsInMemory()
    if hydrate {
      hydrateCachedLists(accountId: accountId)
    } else {
      cacheHydrated = true
    }
    HomeBoard.refreshNow()
    return connectionRecovery.reloadGeneration
  }

  /// Finishes account-change recovery after `remote.accountChanged()` settles. If a direct or
  /// self-hosted relay connection stayed up and this host remains visible under `accountId`,
  /// requests a full in-place reload; if the connection dropped meanwhile, hydrates any scoped
  /// cache for `accountId`.
  func completeAccountChange(for accountId: String?, wasConnected: Bool, clearGeneration: Int) {
    guard cacheAccountId == accountId, !wasRemoved, !belongsElsewhere(signedIn: accountId) else { return }
    guard wasConnected else { return }
    if state.isConnected {
      guard connectionRecovery.reloadGeneration == clearGeneration else { return }
      if let generation = connectionRecovery.requestReload() {
        if remote != nil && app?.foreground == false {
          deferredWelcome = .reload(generation)
        } else {
          startReload(generation: generation, inPlace: true)
        }
      }
    } else {
      hydrateCachedLists(accountId: accountId)
    }
  }

  private func clearCachedListsInMemory() {
    hasLiveSessionSync = false
    hasLiveBotsSync = false
    hasCompleteAgentList = false
    botListFailed = false
    gaps = [:]
    previousShareAgents = nil
    cachedAt = nil
    listsDropped = false
    if !state.isConnected { features = [] }
    cache = HostCache()
  }

  /// Reads beside `client`, whose requests are what the user waits for.
  private func threadReadAhead(over channel: any HostChannel) -> ThreadReadAhead? {
    #if DEBUG
      // The benches count what a host is asked and what the cache writes.
      if SessionBench.isOn { return nil }
    #endif
    guard let deviceCache else { return nil }
    let client = HostClient(channel: channel)
    return ThreadReadAhead(of: id, into: deviceCache, for: self) { try await client.snapshot($0) }
  }

  /// The thread this device saved of a session, to draw while the host is not connected.
  func cachedThread(_ sessionId: String) -> CachedThread? {
    #if DEBUG
      let started = ContinuousClock.now
      defer { SessionBench.savedReadMs = (ContinuousClock.now - started) / .milliseconds(1) }
    #endif
    return deviceCache?.thread(sessionId, on: id)
  }

  /// Saves the session's thread as it is when the cache writes, so a thread that changes with every
  /// batch of patches is not copied for each. One archived or deleted by then keeps no copy.
  func saveThread(of session: SessionModel) {
    deviceCache?.save(threadOf: session.id, on: id) { [weak self, weak session] in
      guard let self, let session, !isArchived(session.id),
        !deletedSessions.contains(session.id) || summary(session.id) != nil
      else { return nil }
      return session.thread
    }
  }

  private func deleteSavedThreads(of sessionIds: Set<String>) {
    if !sessionIds.isEmpty { deletedSessions.formUnion(sessionIds) }
    deviceCache?.remove(sessionIds, on: id)
  }

  /// The session is about to let its thread go: a save still waiting is written as it is now.
  func settleThread(of session: SessionModel) {
    deviceCache?.settle(threadOf: session.id, on: id)
  }

  /// Stops every pending or future cache write for this host when its server is removed.
  /// Pass `deleteSharedDiskCaches: false` when another remaining server still knows this host.
  func discardCaches(deleteSharedDiskCaches: Bool = true) {
    hydrationTask?.cancel()
    hydrationTask = nil
    hydrationGeneration += 1
    cacheHydrated = true
    savedUsage = nil
    readAhead?.stop()
    readAhead = nil
    previousShareAgents = nil
    deviceCache = nil
    drafts = nil
    client.artifactCache.discard(deleteDisk: deleteSharedDiskCaches)
    client.pictures.discard(deleteDisk: deleteSharedDiskCaches)
  }

  /// Deletes what this device saved of the host, its sessions' drafts included, and saves nothing
  /// of it from now on.
  func deleteCache() {
    hydrationTask?.cancel()
    hydrationTask = nil
    hydrationGeneration += 1
    cacheHydrated = true
    savedUsage = nil
    cache.resetSessionsRevision()
    hasLiveSessionSync = false
    readAhead?.stop()
    readAhead = nil
    hasLiveBotsSync = false
    deviceCache?.remove(id)
    previousShareAgents = nil
    deviceCache = nil
    drafts?.remove(host: id)
    drafts = nil
    botOrderUnsent = false
    fileDrafts.removeAll()
    gitDrafts.removeAll()
    genUiDrafts.removeHost(id)
    client.artifactCache.clearAll()
    client.pictures.clearAll()
  }

  /// Deletes the pictures that only sessions the computer deleted since it was heard used.
  private func forgetPictures(of deleted: Set<String>, explicitlyRemoved: Set<String>) {
    let missingFromList = deleted.subtracting(explicitlyRemoved)
    genUiDrafts.removeSessions(missingFromList, hostId: id)
    client.pictures.forget(sessions: missingFromList)
    client.pictures.forget(sessions: explicitlyRemoved)
  }

  /// Removes a deleted session's unsent pictures before its saved draft is discarded.
  private func discardDrafts(of sessionIds: Set<String>) {
    genUiDrafts.removeSessions(sessionIds, hostId: id)
    for sessionId in sessionIds {
      discardWorkflowNote("overview/session/\(sessionId)")
      discardWorkflowNote("sub-session/\(sessionId)")
      if let draft = drafts?.draft(sessionId, on: id) { client.pictures.removed(draft: draft) }
      drafts?.remove(sessionId, on: id)
    }
  }

  /// The file's unsaved edits, kept from an editor that went away without the user closing it.
  func fileDraft(_ projectPath: String, path: String) -> FileDraft? {
    fileDrafts.draft(path, in: projectPath, on: id, store: drafts)
  }

  /// The unsaved edits to bring back over the file as just read, dropping those it already holds.
  func unsavedFileDraft(_ projectPath: String, path: String, current: String) -> FileDraft? {
    fileDrafts.unsaved(path, in: projectPath, on: id, current: current, store: drafts)
  }

  func keepFileDraft(_ draft: FileDraft, saved: String, projectPath: String, path: String) {
    fileDrafts.keep(draft, saved: saved, path: path, in: projectPath, on: id, store: drafts)
  }

  func removeFileDraft(_ projectPath: String, path: String) {
    fileDrafts.remove(path, in: projectPath, on: id, store: drafts)
  }

  func fileSaved(_ sent: String, version: String?, projectPath: String, path: String) {
    fileDrafts.saved(sent, version: version, path: path, in: projectPath, on: id, store: drafts)
  }

  /// The session's draft as this device kept it.
  func savedDraft(_ sessionId: String, opening: Bool = false) -> SessionDraft? {
    drafts?.draft(sessionId, on: id, opening: opening)
  }

  func isolateHeldShares(for accountId: String?) {
    for model in sessionModels.values { model.isolateHeldShares(for: accountId) }
  }

  func keepDraft(_ draft: SessionDraft, for sessionId: String, immediate: Bool = false) {
    drafts?.save(draft, for: sessionId, on: id, immediate: immediate)
  }

  func saveAndFlushDraft(_ draft: SessionDraft, for sessionId: String) async -> Bool {
    guard !wasRemoved, let store = drafts,
      await store.saveAndFlush(draft, for: sessionId, on: id)
    else { return false }
    return !wasRemoved && drafts === store
  }

  /// Removes the records of a message that will not go, now or once the host is back.
  func removeAttachments(_ ids: [String]) {
    unusedAttachments += ids
    if state.isConnected { removeUnusedAttachments() }
  }

  private func removeUnusedAttachments() {
    guard !unusedAttachments.isEmpty else { return }
    let ids = unusedAttachments
    unusedAttachments = []
    let client = client
    Task {
      for id in ids {
        do {
          try await client.removeAttachment(id)
        } catch let error as HostRequestError where ["offline", "host_restarted", "timeout"].contains(error.code) {
          // Tried again on the next connection.
          unusedAttachments.append(id)
        } catch {
          // Gone already, or kept until the host drops unsent records with age.
        }
      }
    }
  }

  /// Only lists the host sent are saved, not saved ones with events on top.
  private func saveLists() {
    guard loaded, cachedAt == nil else { return }
    deviceCache?.save(cache.cached(personalAgent: supportsPersonalAgent), for: id, accountId: cacheAccountId)
  }

  /// What is shown stops being live, and carries the time it was last current until the host sends
  /// it again.
  private func dropped() {
    let now = Date.now
    if loaded && cachedAt == nil {
      cachedAt = now
      listsDropped = true
    }
    sessionModels.values.forEach { $0.dropped(at: now) }
  }

  /// The host kept the session through the drop and sends what it missed: what was live is live
  /// again, with nothing read or watched again.
  private func resumed() {
    resuming = true
    if listsDropped {
      cachedAt = nil
      listsDropped = false
    }
    sessionModels.values.forEach { $0.resumed() }
  }

  /// The host's id on the relay, which a group's requests name it by.
  private(set) var relayId: String?
  /// Last `HostRelay` remembered from `KnownHost`, classified dynamically against verified official origins.
  private(set) var knownRelay: HostRelay?
  /// Per-host relay route override (`follow`, `auto`, `prefer:*`, or legacy `own`/`official`).
  private(set) var relayRoutePreference: RelayRoutePreference = .follow
  /// Direct LAN/VPN addresses last reported by this host.
  private(set) var directAddresses: [DirectAddress] = []
  /// Whether this host has loaded at least one stored `KnownHost` record.
  private(set) var hasKnownHostRecord = false

  /// All owner-hosted relay endpoints configured by this host in priority order.
  var ownRelayEndpoints: [OwnRelayEndpoint] {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    let officialOrigins = app?.account.regionStatus.snapshot.officialOrigins ?? []
    return knownRelay?.ownEndpoints(main: main, officialOrigins: officialOrigins) ?? []
  }

  /// Primary owner-hosted relay endpoint configured by this host, if any.
  var ownRelayEndpoint: OwnRelayEndpoint? {
    ownRelayEndpoints.first
  }

  /// Normalized owner-hosted relay origin for this host, never matching a verified official relay.
  var ownRelayOrigin: String? {
    if knownRelay != nil { return ownRelayEndpoint?.url }
    guard let raw = info.ownRelay else { return nil }
    let normalized = Relay.origin(of: raw) ?? raw
    let officialOrigins = app?.account.regionStatus.snapshot.officialOrigins ?? []
    return officialOrigins.contains(normalized) ? nil : raw
  }

  /// Whether this host can also be reached over cloud Kettu relays (Official Pro or Community Pool).
  var usesKettuRelay: Bool {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    let officialOrigins = app?.account.regionStatus.snapshot.officialOrigins ?? []
    if let groups = knownRelay?.groups {
      return !groups.isEmpty
    }
    return knownRelay?.usesOfficialRelay(main: main, officialOrigins: officialOrigins) ?? false
  }

  /// Whether both a cloud Kettu relay and an owner-hosted relay are available for this host.
  var isDualRelay: Bool { !ownRelayEndpoints.isEmpty && usesKettuRelay }

  /// Effective client-side relay chain and routing mode for this host.
  var relayChain: (mode: RelayRoutingMode, slots: [RelayUIModel.HostChainSlot]) {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    let snapshot = app?.account.regionStatus.snapshot ?? RelayRegionService.Snapshot()
    return RelayUIModel.buildHostRelayChain(
      hostRelay: knownRelay, regions: snapshot, routePreference: relayRoutePreference, main: main)
  }

  /// Whether this host offers multiple relay tiers/endpoints to choose or fail over between.
  var hasMultipleRelays: Bool {
    relayChain.slots.count >= 2 || isDualRelay || (knownRelay?.hasMultiRelayMetadata == true)
  }

  /// Classification of this host's active connection route, including failover status and RD gate.
  var activeRouteInfo: RelayUIModel.HostActiveRoute {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    let snapshot = app?.account.regionStatus.snapshot ?? RelayRegionService.Snapshot()
    return RelayUIModel.classifyHostActiveRoute(
      reach: reach, hostRelay: knownRelay, regions: snapshot, routePreference: relayRoutePreference, main: main)
  }

  /// Permitted Remote Desktop relay fallback chain (self-hosted & Official Pro ONLY).
  var remoteDesktopRelayChain: [RelayUIModel.HostChainSlot] {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    let snapshot = app?.account.regionStatus.snapshot ?? RelayRegionService.Snapshot()
    return RelayUIModel.hostRemoteDesktopPath(
      hostRelay: knownRelay, regions: snapshot, routePreference: relayRoutePreference, main: main)
  }

  /// Whether the active control lane is on a relay tier blocked for Remote Desktop
  /// (Community Sponsored Pool or primary fallback main relay).
  var isOnBlockedRdRelay: Bool {
    activeRouteInfo.isBlockedForRd
  }

  /// Keeps which account the host belongs to, its relay id, and dual-relay endpoints from KnownHost.
  func remember(_ known: KnownHost) {
    if !hasKnownHostRecord { hasKnownHostRecord = true }
    if account != known.account {
      if account != nil { previousShareAgents = nil }
      account = known.account
      // A sign-in can arrive on its own, without another welcome or connection change.
      invalidateSessionList()
      hasLiveBotsSync = false
      hasCompleteAgentList = false
    }
    if refusedAccount != known.refusedAccount { refusedAccount = known.refusedAccount }
    if relayId != known.relay?.id { relayId = known.relay?.id }
    if knownRelay != known.relay { knownRelay = known.relay }
    let endpoint = ownRelayEndpoint
    let route =
      !YuyuBrand.PRO_RELAY && known.relayRoutePreference == .preferOfficial ? .follow : known.relayRoutePreference
    if relayRoutePreference != route { relayRoutePreference = route }
    if directAddresses != known.addresses { directAddresses = known.addresses }
    if info.ownRelay != endpoint?.url { info.ownRelay = endpoint?.url }
  }

  /// Updates this host's per-host relay route preference (`auto`, `own`, or `official`).
  func setRelayRoutePreference(_ preference: RelayRoutePreference) {
    guard let remote, relayRoutePreference != preference else { return }
    relayRoutePreference = preference
    Task { await remote.setRelayRoutePreference(preference) }
  }

  /// Localized display label for an official relay origin (`"Main relay"`, region name, or `nil`
  /// when a non-main official node has no name yet), never exposing raw hostnames or IPs.
  func officialRelayRegionLabel(
    for origin: String,
    region: String? = nil,
    regionNames: [String: String] = [:]
  ) -> String? {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    if let status = app?.account.regionStatus {
      return status.regionLabel(origin, main: main, fallbackRegion: region, fallbackNames: regionNames)
    }
    let normalized = Relay.origin(of: origin) ?? origin
    let normalizedMain = Relay.origin(of: main) ?? main
    if normalized == normalizedMain { return String(localized: "Main relay") }
    if let region, RelayRegionStatus.isSafeRegionLabel(region) {
      let safeNames = regionNames.filter { RelayRegionStatus.isSafeRegionLabel($0.value) }
      let lang = ShownLanguage.code ?? Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first
      return RelayRegions.localizedName(fallback: region, names: safeNames, language: lang)
    }
    if let code = Relay.region(of: normalized, main: normalizedMain) {
      return String(localized: "Region \(code.uppercased())")
    }
    return nil
  }

  /// Localized display name for an official relay origin, falling back to safe reach metadata or a
  /// generic official label (never `"Main relay"` for non-main nodes, never raw hostnames or IPs).
  func officialRelayRegionName(
    for origin: String,
    region: String? = nil,
    regionNames: [String: String] = [:]
  ) -> String {
    officialRelayRegionLabel(for: origin, region: region, regionNames: regionNames)
      ?? String(localized: "Official relay")
  }

  /// Privacy-safe localized description of how this device currently reaches the host.
  var reachLabel: String? {
    switch activeRouteInfo.kind {
    case .direct(let address):
      return String(localized: "Direct · \(address.host)")
    case .ownRelay(_, let label, _):
      return String(localized: "Own relay · \(label)")
    case .officialRelay(let origin, let region, let regionNames):
      if let label = officialRelayRegionLabel(for: origin, region: region, regionNames: regionNames) {
        return String(localized: "Official relay · \(label)")
      }
      return String(localized: "Official relay")
    case .communityRelay(let origin, let region, let regionNames):
      if let main = app?.account.services.relay,
        let sponsor = app?.account.regionStatus.sponsorLabel(origin, main: main, region: region, names: regionNames)
      {
        return sponsor
      }
      if let label = officialRelayRegionLabel(for: origin, region: region, regionNames: regionNames) {
        return String(localized: "Community pool · \(label)")
      }
      return String(localized: "Community pool")
    case .mainRelay:
      return String(localized: "Main relay")
    case .disconnected:
      return nil
    }
  }

  /// Whether the host belongs to another account than `signedIn`, so it is folded away.
  func belongsElsewhere(signedIn: String?) -> Bool {
    var known = KnownHost(name: info.name, publicKey: Data(), addresses: [])
    known.account = account
    known.refusedAccount = refusedAccount
    return known.belongsElsewhere(signedIn: signedIn)
  }

  /// Asks the host to call this device `name`; `deviceName` changes once the host says so.
  func rename(_ name: String) async throws {
    guard let remote else { return }
    try await remote.rename(name)
  }

  /// True only when this computer's stored record has direct addresses with no usable relay and it
  /// is currently unreachable without a more specific closing or relay reason.
  var isDirectOnlyUnreachable: Bool {
    let main = app?.account.services.relay ?? CloudServices.current.relay
    let officialOrigins = app?.account.regionStatus.snapshot.officialOrigins ?? []
    return HostRelay.isDirectOnlyUnreachable(
      hasKnownRecord: hasKnownHostRecord,
      hasRemoteChannel: remote != nil,
      state: state,
      reach: reach,
      closing: closing,
      wasRemoved: wasRemoved,
      isRestartingForUpdate: isRestartingForUpdate,
      directAddressCount: directAddresses.count,
      hostRelay: knownRelay,
      fallbackOwnRelay: info.ownRelay,
      main: main,
      officialOrigins: officialOrigins)
  }

  /// Short direct-only unreachable hint for Home notices and compact status lines; nil in every other state.
  var directOnlyUnreachableShortHint: String? {
    guard isDirectOnlyUnreachable else { return nil }
    if UIDevice.current.userInterfaceIdiom == .pad {
      return String(localized: "Its relay is off, so this device needs to be on the same Wi-Fi.", table: "Yuyu")
    }
    return String(localized: "Its relay is off, so your phone needs to be on the same Wi-Fi.", table: "Yuyu")
  }

  /// Long direct-only unreachable hint for the computer, connection, and relay pages; nil otherwise.
  var directOnlyUnreachableLongHint: String? {
    guard isDirectOnlyUnreachable else { return nil }
    if UIDevice.current.userInterfaceIdiom == .pad {
      return String(
        localized:
          "Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
        table: "Yuyu")
    }
    return String(
      localized:
        "Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
      table: "Yuyu")
  }

  /// What the host's status line says instead of the connection state: why the host closed, why
  /// the relay did not reach it, or that a host reached only directly cannot be reached.
  var notice: String? {
    if let closing, state != .connected { return closing.notice }
    if state == .unreachable && remote != nil {
      if case .missed(let relay?) = reach {
        let usesOfficial = usesKettuRelay && (app?.account.isSignedIn ?? true) && (app?.account.relayOn ?? true)
        return relay.notice(ownRelay: ownRelayOrigin, usesKettu: usesOfficial)
      }
      return directOnlyUnreachableShortHint ?? String(localized: "Can't reach this computer")
    }
    return nil
  }

  /// The name of the relay its owner runs, as "relay.example.com", when the host is on one.
  var ownRelayName: String? { ownRelayOrigin.map(OwnRelay.name) }

  /// The connection state, or the notice in its place.
  var statusLabel: String { notice ?? state.label }

  /// How the computer stands for a link that needs it.
  var linkStanding: ArtifactLinkSearch.Standing {
    get async {
      if state.isConnected { return .connected }
      let timeToDial = await remote?.timeToDial
      return .init(state, timeToDial: timeToDial, closing: closing, isRestarting: isRestartingForUpdate)
    }
  }

  /// Whether it has an artifact, one in Recently deleted included.
  func hasArtifact(_ id: String) async throws -> Bool {
    if try await client.artifacts().contains(where: { $0.id == id }) { return true }
    return try await client.artifacts(deleted: true).contains { $0.id == id }
  }

  /// Offline, also while the user has it tried again: what is shown of it stays this device's copy
  /// instead of flashing by.
  var isCutOff: Bool { isOffline || triedAgain && signal.isBusy }

  /// Tries to connect at once instead of at the end of the wait.
  func retry() {
    nextTry = nil
    if isOffline { triedAgain = true }
    switch connectionRecovery.retry(hasRemote: remote != nil, forceReconnect: isRestartingForUpdate) {
    case .none:
      retryMissingSessionList(manual: true)
      if state.isConnected && needsSessionAccountPick { readResumedSettings() }
      return
    case .retryTransport:
      guard let remote else { return }
      // A channel the host closed for good makes no more rounds.
      if closing?.reconnects ?? true { arrival.retried() }
      Task { await remote.retry() }
    case .reconnectTransport:
      guard let remote else { return }
      Task { await remote.reconnect() }
    case .reloadInPlace(let generation):
      startReload(generation: generation, inPlace: true)
    }
  }

  func setForeground(_ foreground: Bool) {
    if !foreground { resetBoardListRetry() }
    if foreground {
      if MediaLoading.invalidateHost(hostId: id, minInterval: .seconds(5)) {
        sessionModels.values.forEach { $0.bumpMediaGeneration() }
      }
      followers.values.forEach { $0.yield(.foreground) }
      if state == .connected {
        if let deferredWelcome {
          refreshAfterWelcome(deferredWelcome)
        } else {
          scheduleSessionsRefresh(forceFull: false)
        }
      }
    }
    references.setForeground(foreground)
    readAhead?.update()
    guard let remote else { return }
    if foreground && !belongsElsewhere(signedIn: app?.account.account?.profile.id) {
      connectionRecovery.returnedToForeground()
    }
    Task { await remote.setForeground(foreground) }
  }

  /// This device's network changed, or only what it costs.
  func networkChanged(costOnly: Bool) {
    if costOnly { readAhead?.update() } else { readAhead?.networkChanged() }
  }

  /// Starts following the connection; once only, so starting a host already started does nothing.
  func start() {
    guard task == nil else { return }
    // In batches, so the backlog of a suspended or busy app costs the screens one update.
    let messages = client.channel.messages().batched()
    task = Task { [weak self] in
      for await arrived in messages {
        guard let self else { return }
        self.handle(arrived)
        // The host sends a session's patches every 16 ms; those that come meanwhile, of any
        // session, are applied together, so the screen redraws at most once a frame for them.
        if arrived.contains(where: Self.carriesPatches) { try? await Task.sleep(for: .milliseconds(16)) }
      }
    }
  }

  func stop() {
    if app?.allHosts.contains(where: { $0 === self }) == true {
      app?.agentInbox.clearPendingReads(hostId: id)
    }
    task?.cancel()
    task = nil
    readAhead?.stop()
    readAhead = nil
    hydrationTask?.cancel()
    hydrationTask = nil
    hydrationGeneration += 1
    createdBotSpends?.stopAll()
    screens.disconnected()
    connectionRecovery.stop()
    resumedSettingsTask?.cancel()
    reloadTask?.cancel()
    reloadTask = nil
    secondaryReloadTask?.cancel()
    secondaryReloadTask = nil
    cancelSessionsRefresh()
    cache.markSessionsNeedSync()
    sessionModels.values.forEach { $0.cancelOpening() }
    daemonBackfillTask?.cancel()
    daemonBackfillTask = nil
    browserTabs.clear()
    terminalFeed?.finish()
    deviceFeed?.finish()
    remoteDesktopFeeds.values.forEach { $0.finish() }
    remoteDesktopFeeds.removeAll()
    if let remote { Task { await remote.stop() } }
  }

  /// Neither reconnecting after a lost receipt nor switching accounts on an old
  /// welcome is fresh approval to issue another credential.
  func maybeBackfillDaemonAccount() {
    guard let remote, let app, state == .connected, !app.lock.locked, app.account.isSignedIn,
      daemonBackfillTask == nil
    else { return }
    let owner = app.account.pairingAccount
    daemonBackfillTask = Task { [weak self] in
      defer { if !Task.isCancelled { self?.daemonBackfillTask = nil } }
      guard let snapshot = await remote.latestAttachSnapshot, let self, !Task.isCancelled,
        owner.isCurrent, state == .connected, lastDaemonAttempt?.owner !== owner,
        lastDaemonAttempt?.snapshot != snapshot,
        app.needsDaemonAccountAttach(snapshot)
      else { return }
      lastDaemonAttempt = (owner, snapshot)
      _ = await app.attachDaemonAccount(
        on: remote, owner: owner, snapshot: snapshot, mode: .existing,
        isAuthorized: { [weak self] in
          app.sharesCore(with: self?.app) && self?.remote === remote && self?.state == .connected
            && self?.lastDaemonAttempt?.owner === owner && self?.lastDaemonAttempt?.snapshot == snapshot
        })
    }
  }

  /// Top-level sessions that are not archived; sub-agents open from their parent's card, a
  /// routine's runs from its page and a task's steps from the task.
  var visibleSessions: [SessionSummary] {
    summaries.values.filter {
      $0.archivedAt == nil && $0.parentId == nil && ($0.origin == .user || $0.origin == .subagent)
    }
  }

  /// Every session the user started that is not archived, sub-sessions they forked included; the
  /// agents' own sub-agent sessions and routine runs are listed under their parents and routines.
  /// A session whose parent is archived left with it, though only the parent carries `archivedAt`.
  var userSessions: [SessionSummary] {
    summaries.values.filter { $0.origin == .user && !isArchived($0.id) }
  }

  /// Reads a task's step sessions into the lists, which leave them out.
  func loadTaskSessions(_ taskId: String) async {
    guard let sessions = try? await client.taskSessions(taskId) else { return }
    cache.add(sessions: sessions)
    saveLists()
  }

  func project(_ path: String) -> Project? {
    if let exact = projects.first(where: { $0.path == path }) {
      return exact
    }
    let normalized = SessionLocationInfo.normalizePath(path)
    guard !normalized.isEmpty else { return nil }
    return projects.first { SessionLocationInfo.normalizePath($0.path) == normalized }
  }

  func projectIcon(_ path: String) -> ProjectIcon? {
    project(path)?.icon
  }

  func projectName(_ path: String) -> String {
    if let named = project(path)?.name, !named.isEmpty {
      return named
    }
    return SessionLocationInfo.lastPathComponent(path)
  }

  /// Puts a project just before `before`, or last with nil, at once here and then on the host,
  /// which lists them again in that order; a refusal puts back the host's order.
  func moveProject(_ path: String, before: String?) {
    guard cache.moveProject(path, before: before) else { return }
    Task {
      do {
        try await client.moveProject(path, before: before)
      } catch {
        actionError = words(for: error)
        if let projects = try? await client.projects() { cache.load(projects: projects) }
      }
      saveLists()
    }
  }

  /// Puts the host's Bots in `ids` order, which Home already shows and this device saved, on the
  /// host, which tells the other devices. A host that is away takes it once it is back.
  func setBotOrder(_ ids: [String]) {
    if cachedAt == nil, cache.botOrder == nil { return }
    botOrderUnsent = true
    sendBotOrder(ids)
  }

  /// Follows the order the host sent with its Bots: sends again a move it has not taken, and hands
  /// over this device's own order while the host has none.
  private func settleBotOrder() {
    let ids = HomeBotOrder.own(self)
    guard let kept = cache.botOrder, !ids.isEmpty else {
      botOrderUnsent = false
      return
    }
    guard botOrderSend == nil else { return }
    if botOrderUnsent {
      sendBotOrder(ids)
    } else if kept.isEmpty, ids != HomeBotOrder.own(self, saved: "") {
      sendBotOrder(ids, ifUnset: true)
    }
  }

  private func sendBotOrder(_ ids: [String], ifUnset: Bool = false) {
    guard state.isConnected else { return }
    let send = UUID()
    botOrderSend = send
    Task {
      do {
        let order = try await client.setBotOrder(ids, ifUnset: ifUnset)
        guard botOrderSend == send else { return }
        botOrderSend = nil
        cache.load(botOrder: order)
        botOrderUnsent = false
        saveLists()
      } catch {
        guard botOrderSend == send else { return }
        botOrderSend = nil
        // Without an answer it stays unsent, and goes again with the host's next list.
        let code = (error as? HostRequestError)?.code ?? ""
        if ["offline", "host_restarted", "timeout"].contains(code) { return }
        botOrderUnsent = false
        guard !ifUnset else { return }
        actionError = words(for: error)
        await refreshBots()
      }
    }
  }

  /// Reorders pinned projects at once here and then on the host; a refusal puts back the previous
  /// order without clobbering concurrent pin or capability fields on `noProject`.
  func setPinnedProjectOrder(_ order: [String]) {
    let previousOrder = cache.noProject?.pinnedProjectOrder
    guard cache.setPinnedProjectOrder(order) else { return }
    Task {
      do {
        try await client.setPinnedProjectOrder(order)
      } catch {
        actionError = words(for: error)
        cache.restorePinnedProjectOrder(previousOrder, ifOrder: order)
        HomeBoard.refreshNow()
      }
      saveLists()
    }
  }

  /// Optimistically updates a project's session sort/order and writes `projects.setSessionSort`;
  /// rolls back and reports the error on refusal.
  func setSessionSort(
    _ sort: SessionSort,
    for group: SessionSortGroup,
    order: [String]? = nil,
    onSuccess: (@MainActor () -> Void)? = nil,
    onFailure: (@MainActor () -> Void)? = nil
  ) {
    let previous = cache.setSessionSort(sort, order: order, for: group)
    HomeBoard.refreshNow()
    Task {
      do {
        try await client.setSessionSort(sort, for: group, order: order)
        onSuccess?()
      } catch {
        actionError = words(for: error)
        if let previous {
          cache.restoreSessionSort(
            previous.sort, order: previous.order, for: group, ifSort: sort, ifOrder: order)
        }
        onFailure?()
        HomeBoard.refreshNow()
      }
      saveLists()
    }
  }

  /// Updates a project's custom icon (or resets it to the default folder when `icon` is `nil`) on
  /// the host and refreshes the local cache immediately.
  @discardableResult
  func updateProjectIcon(_ path: String, icon: ProjectIcon?) async throws -> Project {
    let updated = try await client.updateProject(path, icon: .set(icon))
    cache.upsert(project: updated)
    publish()
    saveLists()
    return updated
  }

  /// Syncs `sessionId`'s reported desktop browser tabs once per connection if not already known.
  func ensureBrowserTabs(for sessionId: String) async {
    guard state.isConnected else { return }
    await browserTabs.ensureLoaded(sessionId, using: client)
  }

  /// Fetches `sessionId`'s latest reported desktop browser tabs from the host.
  @discardableResult
  func refreshBrowserTabs(for sessionId: String) async -> [SessionBrowserTab] {
    guard state.isConnected else { return [] }
    return await browserTabs.load(sessionId, using: client)
  }

  /// A session's thread when this device already holds it, without reading it.
  func loadedThread(_ id: String) -> ThreadState? { sessionModels[id]?.thread }

  func session(_ id: String) -> SessionModel {
    if let model = sessionModels[id] { return model }
    let model = SessionModel(host: self, id: id)
    sessionModels[id] = model
    return model
  }

  /// What is typed to a workflow's steps and has not gone, one for all its pages.
  func workflowNote(_ taskId: String) -> WorkflowNote {
    if let note = workflowNotes[taskId] { return note }
    let note = WorkflowNote(to: taskId, on: id) { [weak self] in self?.drafts }
    workflowNotes[taskId] = note
    return note
  }

  private func discardWorkflowNote(_ key: String) {
    workflowNotes[key] = nil
    drafts?.remove(WorkflowNote.key(key), on: id)
  }

  /// Stops a workflow; false when it was asked to already and has not answered.
  func stopWorkflow(_ taskId: String) async throws -> Bool {
    try await stopWorkflowView(taskId) != nil
  }

  func stopWorkflowView(_ taskId: String) async throws -> TaskView? {
    guard stoppingWorkflows.insert(taskId).inserted else { return nil }
    defer { stoppingWorkflows.remove(taskId) }
    return try await client.cancelTask(taskId)
  }

  /// A screen showed the session or left it, which makes it the latest; the threads of sessions
  /// left before the last few go on the next main-actor turn.
  func screenChanged(_ sessionId: String) {
    updateBoardListRetry()
    recentSessions.removeAll { $0 == sessionId }
    recentSessions.append(sessionId)
    if recentSessions.count > Self.keptThreads { recentSessions.removeFirst(recentSessions.count - Self.keptThreads) }
    scheduleReleaseThreads()
  }

  /// Coalesces off-screen thread releases onto the next main-actor turn so UI transitions never
  /// synchronously mutate unrelated `@Observable` session models inside SwiftUI/UIKit layout passes.
  func scheduleReleaseThreads() {
    guard !pendingReleaseThreads else { return }
    pendingReleaseThreads = true
    Task { [weak self] in
      guard let self else { return }
      self.pendingReleaseThreads = false
      self.releaseThreads()
    }
  }

  /// Lets go of the threads of the sessions no screen holds and the host does not send, but those
  /// of the last few left unless `all`, as under memory pressure. Going back to one draws the copy
  /// saved on this device, then reads the host's.
  func releaseThreads(all: Bool = false) {
    let kept = all ? [] : Set(recentSessions)
    for (id, model) in sessionModels where !kept.contains(id) && !screens.isOnScreen(id) && !screens.isWatched(id) {
      model.releaseThread()
    }
  }

  /// Refreshes an Example-mode host's localized name and re-localizes its `SampleChannel`
  /// without discarding answered permissions or sent messages.
  func reloadSampleLocalization(info nextInfo: HostInfo) {
    info = nextInfo
    (client.channel as? SampleChannel)?.reloadLocalization()
    for model in sessionModels.values {
      model.unwatched()
      model.releaseThread()
    }
  }

  // MARK: Session actions the list and the session menu share

  private func run(_ action: @escaping () async throws -> Void) {
    Task {
      do { try await action() } catch { actionError = words(for: error) }
    }
  }

  /// Optimistically pins or unpins a session, rolling back with an error alert if the host refuses.
  func pinSession(_ id: String, to scope: PinScope?, failed: @escaping () -> Void = {}) {
    let appliedAt = scope != nil ? clock.hostMs() : nil
    let previous = cache.setSessionPin(id, pinnedAt: appliedAt, pinScope: scope)
    Task {
      do {
        let supported = supportsSidebarPins
        let legacyScratch = !supported && summary(id)?.scratch == true
        if legacyScratch && scope == .project {
          throw HostRequestError(code: "unsupported", message: "Host does not support No project pins.")
        }
        try await client.pin(
          id, pinned: scope != nil, scope: legacyScratch && scope == .global ? nil : scope, sidebarPins: supported)
        saveLists()
      } catch {
        if let previous {
          withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .snappy(duration: 0.28)) {
            cache.restoreSessionPin(id, previous: previous, ifTimestamp: appliedAt)
            HomeBoard.refreshNow()
          }
        }
        actionError = words(for: error)
        failed()
      }
    }
  }

  /// Optimistically pins or unpins a workflow task, rolling back with an error alert if the host refuses.
  func pinTask(_ id: String, to scope: PinScope?, failed: @escaping () -> Void = {}) {
    let appliedAt = scope != nil ? clock.hostMs() : nil
    let previous = cache.setTaskPin(id, pinnedAt: appliedAt, pinScope: scope)
    Task {
      do {
        let updated = try await client.updateTask(
          id, pinned: scope != nil, pinScope: scope, sidebarPins: supportsSidebarPins)
        cache.apply(.taskChanged(updated.summary))
        saveLists()
      } catch {
        if let previous {
          withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .snappy(duration: 0.28)) {
            cache.restoreTaskPin(id, previous: previous, ifTimestamp: appliedAt)
            HomeBoard.refreshNow()
          }
        }
        actionError = words(for: error)
        failed()
      }
    }
  }

  /// Optimistically pins or unpins a project (or No project when `path == nil`), rolling back on refusal.
  func pinProject(_ path: String?, to scope: PinScope?, failed: @escaping () -> Void = {}) {
    let appliedAt = scope != nil ? clock.hostMs() : nil
    let previous = cache.setProjectPin(path, pinnedAt: appliedAt, pinScope: scope)
    Task {
      do {
        try await client.pinProject(path, pinned: scope != nil, scope: scope, sidebarPins: supportsSidebarPins)
        saveLists()
      } catch {
        if let previous {
          withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .snappy(duration: 0.28)) {
            cache.restoreProjectPin(path, previous: previous, ifTimestamp: appliedAt)
            HomeBoard.refreshNow()
          }
        }
        actionError = words(for: error)
        failed()
      }
    }
  }

  /// Optimistically pins or unpins a Bot (`bots.pin`), rolling back on refusal.
  /// Never calls `bots.pin` on a host without `sidebarPins`.
  func pinBot(_ botId: String, to scope: PinScope?, failed: @escaping () -> Void = {}) {
    guard supportsSidebarPins else {
      failed()
      return
    }
    let appliedAt = scope != nil ? clock.hostMs() : nil
    let nextPin = appliedAt.map { BotPin(pinnedAt: $0, pinScope: scope == .sidebar ? .sidebar : nil) }
    let previous = cache.setBotPin(botId, pin: nextPin)
    Task {
      do {
        try await client.pinBot(botId, pinned: scope != nil, scope: scope, sidebarPins: supportsSidebarPins)
        saveLists()
      } catch {
        withAnimation(UIAccessibility.isReduceMotionEnabled ? nil : .snappy(duration: 0.28)) {
          cache.restoreBotPin(botId, previous: previous, ifTimestamp: appliedAt)
          HomeBoard.refreshNow()
        }
        actionError = words(for: error)
        failed()
      }
    }
  }

  /// Archives a session, its row leaving the lists at once; a failure brings it back and calls `failed`.
  func archive(_ id: String, subSessions: Bool = true, failed: @escaping () -> Void = {}) {
    let at = Date.now.timeIntervalSince1970 * 1000
    cache.archiveNow(id, subSessions: subSessions, at: at)
    Task {
      do {
        try await client.archive(id, subSessions: subSessions)
        cache.archiveSettled(id, at: at, archived: true)
      } catch {
        cache.archiveSettled(id, at: at, archived: false)
        actionError = words(for: error)
        failed()
      }
    }
  }

  /// Unarchives a session, and when `restorePin` is given restores the pin it carried before archiving.
  func unarchive(_ id: String, restorePin: PinScope? = nil) {
    let scratch = summary(id)?.scratch ?? false
    run {
      try await self.client.unarchive(id)
      guard let restorePin else { return }
      let supportsSidebar = self.supportsSidebarPins
      if restorePin == .sidebar && !supportsSidebar { return }
      let scope: PinScope? = scratch && !supportsSidebar ? nil : restorePin
      try await self.client.pin(id, pinned: true, scope: scope, sidebarPins: supportsSidebar)
    }
  }

  /// Updates local task cache immediately after a task mutation RPC (`tasks.cancel` / `tasks.update`).
  func applyTaskSummary(_ summary: TaskSummary) {
    cache.apply(.taskChanged(summary))
    HomeBoard.refreshNow()
  }

  /// A worktree receipt can confirm deletion before the task event reaches this device.
  func applyTaskRemoval(_ taskId: String) {
    handle(.event(["type": "task.removed", "taskId": .string(taskId)]))
  }

  /// Archives a workflow task optimistically (clearing any pin) and rolls back on failure.
  func archiveTask(_ id: String, failed: @escaping () -> Void = {}) {
    let at = Date.now.timeIntervalSince1970 * 1000
    let previous = cache.setTaskArchived(id, archivedAt: at)
    Task {
      do {
        let updated = try await client.updateTask(id, archived: true)
        cache.apply(.taskChanged(updated.summary))
        saveLists()
      } catch {
        if let previous {
          cache.apply(.taskChanged(previous))
          HomeBoard.refreshNow()
        }
        actionError = words(for: error)
        failed()
      }
    }
  }

  /// Unarchives a workflow task and restores its previous pin place when given.
  func unarchiveTask(_ id: String, restorePin: PinScope? = nil) {
    run {
      let restored = try await self.client.updateTask(id, archived: false)
      self.cache.apply(.taskChanged(restored.summary))
      guard let restorePin else {
        self.saveLists()
        return
      }
      let supportsSidebar = self.supportsSidebarPins
      if restorePin == .sidebar && !supportsSidebar {
        self.saveLists()
        return
      }
      let scope: PinScope? = supportsSidebar ? restorePin : (restorePin == .project ? nil : .global)
      let pinned = try await self.client.updateTask(
        id, pinned: true, pinScope: scope, sidebarPins: supportsSidebar)
      self.cache.apply(.taskChanged(pinned.summary))
      self.saveLists()
    }
  }
  /// 立即乐观删除会话及其后代会话（详情页等非列表场景使用）；若主机删除失败则自动恢复。
  func delete(_ id: String) {
    let at = Date.now.timeIntervalSince1970 * 1000
    let removed = cache.deleteNow(id, at: at)
    Task {
      do {
        try await self.client.delete(id)
        self.settleDeleteSession(id, at: at, deleted: true, removedIds: removed)
      } catch {
        self.settleDeleteSession(id, at: at, deleted: false, removedIds: removed)
        self.actionError = self.words(for: error)
      }
    }
  }

  // MARK: - 粒子消散三阶段删除事务（供 DustCoordinator 编排）

  func holdDeleteSession(_ id: String, at token: Double) -> Set<String> {
    cache.holdDelete(id, at: token)
  }

  func commitDeleteSession(_ id: String, at token: Double) -> Set<String> {
    cache.commitDelete(id, at: token)
  }

  func deleteSessionNow(_ id: String, at token: Double) -> Set<String> {
    cache.deleteNow(id, at: token)
  }

  func settleDeleteSession(_ id: String, at token: Double, deleted: Bool, removedIds: Set<String>) {
    cache.deleteSettled(id, at: token, deleted: deleted)
    if deleted {
      let sessionIds = removedIds.union([id])
      deleteSavedThreads(of: sessionIds)
      discardDrafts(of: sessionIds)
      client.pictures.forget(sessions: sessionIds)
      app?.pruneDeletedSessionNavigation(hostId: self.id, sessionIds: sessionIds)
    }
  }

  func holdDeleteTask(_ id: String, at token: Double) -> Set<String> {
    cache.holdDeleteTask(id, at: token)
  }

  func commitDeleteTask(_ id: String, at token: Double) -> Set<String> {
    cache.commitDeleteTask(id, at: token)
  }

  func deleteTaskNow(_ id: String, at token: Double) -> Set<String> {
    cache.deleteTaskNow(id, at: token)
  }

  func settleDeleteTask(_ taskId: String, at token: Double, deleted: Bool) {
    let deletedStepIds = genUiDrafts.settleDeleteTask(
      taskId, at: token, deleted: deleted, in: &cache, hostId: self.id)
    if deleted {
      client.pictures.forget(sessions: deletedStepIds)
    }
  }

  /// When a session left the list, on its own or with a parent; nil while it is in the list.
  func archivedAt(_ id: String) -> Double? {
    var seen: Set<String> = []
    var current = summary(id)
    while let summary = current, seen.insert(summary.id).inserted {
      if let at = summary.archivedAt { return at }
      current = summary.parentId.flatMap { self.summary($0) }
    }
    return nil
  }

  /// Archived itself or below a parent that is, as the host decides: a sub-session leaves with its tree.
  func isArchived(_ id: String) -> Bool {
    archivedAt(id) != nil
  }

  /// Returns the archived project that owns `summary`, or nil when the session is scratch or in an
  /// active project. Sessions in an archived project stay read-only until the project is restored.
  func archivedProject(for summary: SessionSummary?) -> Project? {
    guard let summary, !summary.scratch else { return nil }
    return archivedProject(at: summary.projectPath)
  }

  /// Returns the archived project at `path` on this host, or nil when active or not in the list.
  func archivedProject(at path: String?) -> Project? {
    guard let path, !path.isEmpty else { return nil }
    return projects.first { $0.path == path && $0.archivedAt != nil }
  }

  /// Restores an archived project on its host (`projects.unarchive`).
  func unarchiveProject(_ path: String) {
    Task {
      do {
        _ = try await self.client.unarchiveProject(path)
      } catch {
        self.actionError = self.words(for: error)
      }
    }
  }

  /// Archived sessions, latest first: top-level user sessions and archived `bot_work` sessions
  /// (shown with a Bot badge), excluding `bot_main` and sub-agents.
  var archivedSessions: [SessionSummary] {
    summaries.values.filter {
      $0.isVisibleInArchive && !($0.parentId.map(isArchived) ?? false)
    }
    .sorted { ($0.archivedAt ?? 0) > ($1.archivedAt ?? 0) }
  }

  // MARK: Bots

  func bot(_ id: String) -> BotView? {
    botById[id]
  }

  /// The agent a routine's next run uses, its Bot's while it follows the Bot.
  func runAgentId(_ routine: Routine) -> String { routine.runAgentId(bot: routine.botId.flatMap(bot)) }

  func botRequest(_ id: String) -> BotRequest? { botRequestById[id] }

  /// The request the session works on.
  func botRequest(ofSession sessionId: String) -> BotRequest? { botRequestBySession[sessionId] }

  func requests(forBot botId: String) -> [BotRequest] {
    botRequests.filter { $0.botId == botId }
  }

  /// The jobs `bot` handed to other Bots, by where each one stands.
  func handedOut(by bot: BotView) -> BotHandoffSections {
    BotHandoffSections.build(for: bot, requests: botRequests)
  }

  /// What one of them opens: the chat that asks its question while it waits for the user, else the Bot doing it.
  func route(toHandedOut row: BotHandoffSections.Row) -> AppRoute {
    let worker = row.handoff.toBotId
    guard row.state.status == .waitingUser, !row.isCutOff, let bot = bot(worker) else {
      return .bot(BotRef(hostId: id, botId: worker))
    }
    let asking = BotWorkApprovalTarget.resolve(bot: bot, request: row.state.request, bots: bots)
    return .botChat(BotChatRoute(hostId: id, botId: asking.botId, chatId: asking.chatId))
  }

  /// Installed plugin channels explicitly bound and enabled on `botId`.
  func boundChannels(forBot botId: String) -> [BotChannelView] {
    guard let bot = bot(botId) else { return [] }
    return botChannels.filter { bot.binding(for: $0.channelKey)?.enabled == true }
  }

  /// Resolves the dynamic channel badge label (`channelShortLabel ?? channelTitle`) for a Bot work
  /// session by looking up its matching request record.
  func botSourceLabel(for summary: SessionSummary) -> String? {
    guard let ref = summary.bot else { return nil }
    let matched = botRequests.first {
      (ref.requestId != nil && $0.id == ref.requestId) || $0.sessionId == summary.id
    }
    return matched?.source.badgeLabel
  }

  func waitingBotWorkCount(for botId: String) -> Int {
    let waitingMain = summaries.values.reduce(0) { total, summary in
      guard summary.archivedAt == nil, summary.origin == .botMain, summary.bot?.botId == botId, summary.waits else {
        return total
      }
      return total + max(1, summary.permissionCount)
    }
    return BotRequest.waitingWorkCount(for: botId, requests: botRequests, bots: bots, chatCount: waitingMain)
  }

  /// Refreshes cached start options for every agent on this host.
  @discardableResult
  func refreshAgentOptions() async -> Bool {
    guard state.isConnected, let options = try? await client.agentOptions() else { return false }
    for item in options { cache.apply(.agentOptions(item)) }
    saveLists()
    return true
  }

  /// 主动拉取主机最新智能体列表并写入缓存，作为重命名等管理操作后事件广播的兜底同步。
  func refreshAgents() async {
    let revision = cache.accountRevision
    let connection = welcomeGeneration
    guard state.isConnected, let latest = try? await client.agents(), state.isConnected,
      connection == welcomeGeneration, cache.loadAgents(latest, askedAt: revision)
    else { return }
    hasCompleteAgentList = true
    saveLists()
  }

  /// Use the event-reconciled list even before the next view publication.
  func shareBot(_ id: String) -> BotView? { botsLoadedLive ? cache.bots[id] : nil }

  private func reconcileBotShares() {
    guard botsLoadedLive, !wasRemoved, app?.host(id) === self else { return }
    for model in sessionModels.values where model.session?.origin == .botMain { model.sendHeld() }
    app?.prunePendingSharesForMissingBots(hostId: id, validBotIds: Set(cache.bots.keys))
    app?.receiveShares()
  }

  private func refreshBotsAfterWelcome() {
    guard !readingLists, cache.botListReadDue else { return }
    Task { [weak self] in
      guard let self, self.state.isConnected, !self.readingLists, self.cache.botListReadDue else { return }
      await self.refreshBots()
    }
  }

  func refreshBots() async {
    let connection = welcomeGeneration
    let askedAt = cache.botChatsTaken
    let botsAskEpoch = cache.listAsked(.bots, reset: false)
    var botsAnswered = false
    defer { if !botsAnswered { cache.listFailed(.bots, epoch: botsAskEpoch) } }
    async let listTask = try? client.bots()
    async let targetsTask = try? client.botTargets()
    let groupsTask: BotGroupsState? = supportsSidebarPins ? (try? await client.botGroups()) : nil
    if let list = await listTask, list.hasSnapshot {
      guard !Task.isCancelled, connection == welcomeGeneration, state.isConnected,
        cache.isPendingList(.bots, epoch: botsAskEpoch)
      else { return }
      botsAnswered = true
      cache.load(bots: list, askedAt: askedAt)
      gaps[.bots] = nil
      hasLiveBotsSync = true
      botListFailed = false
      if let groupsTask { cache.load(botPins: groupsTask.pins) }
      saveLists()
      settleBotOrder()
      reconcileBotShares()
      app?.botChatOrders.pruneBots(hostId: id, keeping: Set(bots.map(\.id)))
    } else if connection == welcomeGeneration, state.isConnected, !botsLoadedLive,
      cache.isPendingList(.bots, epoch: botsAskEpoch)
    {
      botListFailed = true
    }
    if let targets = await targetsTask, !targets.isEmpty || botTargets.isEmpty {
      botTargets = targets
    }
  }

  /// 刷新当前宿主机可见的本地及配对电脑项目目标缓存。
  func refreshBotTargets() async {
    guard let targets = try? await client.botTargets() else { return }
    botTargets = targets
  }

  /// 刷新当前宿主机的 Kettu 托管 SSH 服务器列表缓存。
  func refreshSshServers() async {
    guard state.isConnected, let vault = try? await client.sshVault() else { return }
    sshServers = vault.activeServers
  }

  /// 判断指定租约 ID 当前是否仍处于活跃状态（供 `SshAccessLine` 控制「撤销」按钮显示）。
  func isSshLeaseActive(_ leaseId: String) -> Bool {
    activeSshLeaseIds.contains(leaseId)
  }

  /// 查看包含已授予 SSH 访问租约的会话时，按需向宿主机拉取一次该会话的活跃租约列表。
  func ensureSshLeasesLoaded(for sessionId: String) async {
    guard state.isConnected, !hasLoadedHostSshLeases, !loadedSshLeaseSessions.contains(sessionId) else { return }
    loadedSshLeaseSessions.insert(sessionId)
    do {
      let fetched = try await client.listSshLeases(sessionId: sessionId)
      guard !hasLoadedHostSshLeases else { return }
      // 按会话合并租约，保留其他会话已拉取到的活跃租约，同时替换本会话的快照。
      var merged = sshLeases.filter { $0.sessionId != sessionId }
      merged.append(contentsOf: fetched)
      sshLeases = merged
      activeSshLeaseIds = Set(merged.map(\.id))
    } catch {
      loadedSshLeaseSessions.remove(sessionId)
    }
  }

  /// 撤销指定的托管 SSH 会话租约，并立即在本地乐观移除活跃标记。
  @discardableResult
  func revokeSshLease(_ leaseId: String) async throws -> Int {
    let revoked = try await client.revokeSshLease(leaseId: leaseId)
    if activeSshLeaseIds.contains(leaseId) {
      activeSshLeaseIds.remove(leaseId)
      sshLeases.removeAll { $0.id == leaseId }
    }
    return revoked
  }

  /// 应用主机实时广播的活跃 SSH 租约全量列表（`ssh.leases` 事件）。
  private func applySshLeases(_ leases: [SshAccessLease]) {
    sshLeases = leases
    activeSshLeaseIds = Set(leases.map(\.id))
    hasLoadedHostSshLeases = true
  }

  /// 断线或非恢复态重连时重置本地 SSH 租约缓存，避免展示过期的撤销按钮。
  private func clearSshLeases() {
    if !sshLeases.isEmpty { sshLeases = [] }
    if !activeSshLeaseIds.isEmpty { activeSshLeaseIds = [] }
    hasLoadedHostSshLeases = false
    loadedSshLeaseSessions.removeAll()
  }

  /// 可用于驱动 Bot 协调器对话的 Agent 列表（已注册、可启动、未隐藏且支持 HTTP MCP）。
  var botAgentChoices: [AgentStatus] {
    agents.menuAgents.filter { $0.capabilities?.mcpHttp != false }
  }

  /// Registers a screen viewing a Bot chat and optimistically clears unread state for that chat alone.
  func botAppear(_ screen: UUID, botId: String, chatSessionId: String? = nil) {
    if let token = botScreens.appear(screen, botId: botId, chatSessionId: chatSessionId) {
      clearBotUnreadOptimistically(botId, chatSessionId: chatSessionId, pendingToken: token)
    }
  }

  /// Releases a screen's Bot visibility claim and updates optimistic unread state if another screen surfaces.
  func botDisappear(_ screen: UUID) {
    if let token = botScreens.disappear(screen), let active = botScreens.active {
      clearBotUnreadOptimistically(active.botId, chatSessionId: active.chatSessionId, pendingToken: token)
    }
  }

  /// Optimistically clears unread state for the active visible Bot chat after reconnect or resume.
  private func clearUnreadForVisibleBots(pendingToken: Int?) {
    guard state.isConnected, let active = botScreens.active else { return }
    clearBotUnreadOptimistically(active.botId, chatSessionId: active.chatSessionId, pendingToken: pendingToken)
  }

  /// Clears unread state for the viewed chat only and updates the Bot badge from remaining unread chats.
  private func clearBotUnreadOptimistically(_ botId: String, chatSessionId: String?, pendingToken: Int?) {
    clearBotUnreadOptimistically(
      botId,
      chatSessionIds: chatSessionId.map { [$0] } ?? [],
      pendingToken: pendingToken
    )
  }

  /// Clears unread state for a set of Bot chats and updates the Bot badge from remaining unread chats.
  private func clearBotUnreadOptimistically(
    _ botId: String,
    chatSessionIds: [String],
    pendingToken: Int?,
    waitingForShow: Bool = true,
    tracksIndividualSessions: Bool = false
  ) {
    let hasUnreadChat = chatSessionIds.contains { cache.summaries[$0]?.attention == .unread }
    guard cache.bots[botId]?.unread == true || hasUnreadChat || pendingToken != nil else { return }
    cache.clearBotUnread(
      botId,
      chatSessionIds: chatSessionIds,
      pendingToken: pendingToken,
      waitingForShow: waitingForShow,
      tracksIndividualSessions: tracksIndividualSessions
    )
  }

  /// Marks a Bot and all of its unread open chats as read: keeps `bots.show` for the Bot's own
  /// unread/failure flags, clears each unread open chat via `sessions.markUnread`, and rolls back
  /// any individual chat that fails.
  func markBotSeen(_ botId: String) {
    guard state.isConnected else { return }
    let unreadSessionIds = cache.unreadOpenChatSessionIds(for: botId)
    guard let pending = botScreens.markSeen(botId, chatSessionIds: unreadSessionIds) else { return }
    clearBotUnreadOptimistically(
      botId,
      chatSessionIds: unreadSessionIds,
      pendingToken: pending.token,
      waitingForShow: pending.waitingForShow,
      tracksIndividualSessions: !unreadSessionIds.isEmpty
    )
  }

  /// 刷新单个 Bot 最新视图。
  func refreshBot(_ botId: String) async {
    let askedAt = cache.botChatsTaken
    guard state.isConnected, let fresh = try? await client.bot(botId) else { return }
    cache.applyBotSnapshot(fresh, askedAt: askedAt)
    saveLists()
  }

  /// 导出 Bot 完整归档压缩包（.zip）。
  func exportBot(_ botId: String) async throws -> BotExportResult {
    try await client.exportBot(botId)
  }

  /// 迁移 Bot 到另一台已配对的主电脑。
  func moveBotHome(_ botId: String, toHostId hostId: String) async throws {
    try await client.moveBotHome(botId, hostId: hostId)
    cache.apply(.botRemoved(botId: botId))
    app?.botChatOrders.set(nil, hostId: id, botId: botId)
    AvatarImageStore.shared.forgetBot(hostId: id, botId: botId)
    botAvatarVersions[botId, default: 0] &+= 1
    saveLists()
  }

  /// 忽略一批 30 天闲置 Bot 的提醒。
  func dismissIdleBots(_ botIds: [String]) async {
    do {
      _ = try await client.dismissIdleBots(botIds)
      await refreshBots()
    } catch {
      actionError = words(for: error)
    }
  }

  /// 上传自定义头像图片，并刷新头像缓存。
  func uploadBotAvatar(
    _ botId: String, mimeType: String, dataBase64: String, crop: BotAvatar.Crop? = nil
  ) async throws -> BotView {
    let updated = try await client.uploadBotAvatar(
      botId: botId, mimeType: mimeType, dataBase64: dataBase64, crop: crop)
    if case .image(let file, _) = updated.avatar, !file.isEmpty,
      let raw = Data(base64Encoded: dataBase64, options: .ignoreUnknownCharacters),
      BotAvatar.isContent(raw, of: file)
    {
      let version = AvatarKey.botVersion(updatedAt: updated.updatedAt)
      let maxPixelSize =
        crop == nil ? AvatarImageDecoder.defaultMaxPixelSize : AvatarImageDecoder.maxZoomedPixelSize
      await AvatarImageStore.shared.store(
        raw,
        for: .bot(hostId: id, botId: botId, file: file, version: version),
        maxPixelSize: maxPixelSize,
        pruneSiblingBotVersions: true)
    } else {
      AvatarImageStore.shared.forgetBot(hostId: id, botId: botId)
    }
    botAvatarVersions[botId, default: 0] &+= 1
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 校验本地或远端普通文件夹路径是否安全有效。
  func checkBotFolder(hostId: String?, path: String) async throws -> BotCheckFolderResult {
    try await client.checkBotFolder(hostId: hostId, path: path)
  }

  // MARK: Bot 多对话

  /// Limit a single opening to a bounded run of pages, even with a moving or broken host.
  func loadBotChats(_ context: BotChatContext, archived: Bool) async throws {
    try await BotChatPageLoader.load(
      archived: archived,
      liveBot: { context.item.host === self ? context.live : nil },
      taken: { self.cache.botChatsTaken },
      fetch: { botId, before in
        try await self.client.botChats(botId, archived: archived, before: before)
      },
      append: { result, botId, before, askedAt in
        self.cache.appendBotChats(result, to: botId, archived: archived, before: before, askedAt: askedAt)
      }
    )
  }

  /// 在主对话之外开启一条并行对话（或复用已有的空对话）。
  func newBotChat(_ botId: String) async throws -> BotNewChatResult {
    let result = try await client.newBotChat(botId)
    cache.applyNewBotChat(result)
    saveLists()
    return result
  }

  /// 向指定 Bot 对话发送消息；首条消息可选携带启动 Agent/模型/推理强度。
  func sendBotChat(
    botId: String, chatId: String, text: String, content: [UserContent]? = nil, start: BotChatStart? = nil,
    requestId: String? = nil
  ) async throws -> BotSendMainResult {
    let result = try await client.sendBotChat(
      botId: botId, chatId: chatId, text: text, content: content, start: start, requestId: requestId)
    applyBotSend(result)
    return result
  }

  func ownsBotSend(_ gate: ShareRequestGate?) -> Bool {
    guard let gate else { return true }
    return !wasRemoved && app?.ownsShareRequest(gate) == true
  }

  private func applyBotSend(_ result: BotSendMainResult) {
    guard ownsBotSend(ShareRequestGate.current) else { return }
    cache.applyBotAnswer(result.bot)
    saveLists()
  }

  /// Archives a Bot chat, shown so before the host answers; a refusal brings that chat back.
  func archiveBotChat(botId: String, chatId: String) async throws -> BotView {
    cache.markBotChat(chatId, of: botId, archived: true)
    do {
      let updated = try await client.archiveBotChat(botId: botId, chatId: chatId)
      cache.settleBotChat(chatId, of: botId, archived: true, answer: updated)
      saveLists()
      return updated
    } catch {
      cache.settleBotChat(chatId, of: botId, archived: true, answer: nil)
      throw error
    }
  }

  /// Restores an archived Bot chat, shown so before the host answers; a refusal archives it again.
  func restoreBotChat(botId: String, chatId: String) async throws -> BotView {
    cache.markBotChat(chatId, of: botId, archived: false)
    do {
      let updated = try await client.restoreBotChat(botId: botId, chatId: chatId)
      cache.settleBotChat(chatId, of: botId, archived: false, answer: updated)
      saveLists()
      return updated
    } catch {
      cache.settleBotChat(chatId, of: botId, archived: false, answer: nil)
      throw error
    }
  }

  /// 永久删除一条 Bot 对话及其底层会话。
  func deleteBotChat(botId: String, chatId: String) async throws -> BotView {
    let updated = try await client.deleteBotChat(botId: botId, chatId: chatId)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 重命名指定 Bot 对话。
  func renameBotChat(botId: String, chatId: String, title: String) async throws -> BotView {
    let updated = try await client.renameBotChat(botId: botId, chatId: chatId, title: title)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 将指定个人对话设为当前默认对话。
  func setBotDefaultChat(botId: String, chatId: String) async throws -> BotView {
    let updated = try await client.setBotDefaultChat(botId: botId, chatId: chatId)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 单独设置某条对话的权限级别。
  func setBotChatLevel(botId: String, chatId: String, level: BotGrantLevel) async throws -> BotView {
    let updated = try await client.setBotChatLevel(botId: botId, chatId: chatId, level: level)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  // MARK: Bot 空间与外部记忆提议

  /// 获取 Bot 空间三分区清单（Notes / From you / Temp）。
  func botSpaceList(_ botId: String) async throws -> BotSpaceList {
    try await client.botSpaceList(botId)
  }

  /// 上传文件到 Bot 空间的 From you 分区。
  func botSpaceAdd(botId: String, name: String, bytes: Data) async throws -> BotWorkspaceEntry {
    try await client.botSpaceAdd(botId: botId, name: name, bytes: bytes)
  }

  /// 拉取某只 Bot 待主人确认的外部记忆提议。
  func refreshBotMemoryProposals(_ botId: String) async {
    guard state.isConnected, let list = try? await client.botMemoryProposals(botId) else { return }
    cache.load(botMemoryProposals: list, for: botId)
  }

  /// 同意或忽略一条外部记忆提议。
  func answerBotMemoryProposal(botId: String, proposal: BotMemoryProposal, remember: Bool) async throws {
    try await client.answerBotMemoryProposal(
      botId: botId, sessionId: proposal.sessionId, entryId: proposal.entryId, remember: remember,
      digest: proposal.digest)
    let remaining = (botMemoryProposals[botId] ?? []).filter { $0.id != proposal.id }
    cache.load(botMemoryProposals: remaining, for: botId)
  }

  // MARK: Bot 交付、队列与只读工作会话操作

  /// The user's answer on a delivery card. `inspected` is what they were shown before a discard,
  /// only when that loses work.
  func botDeliveryAction(
    requestId: String, action: BotDeliveryAction, inspected: WorktreeInspection? = nil
  ) async throws -> BotRequest {
    let updated = try await client.botDeliveryAction(requestId: requestId, action: action, inspected: inspected)
    cache.apply(.botRequest(updated))
    saveLists()
    return updated
  }

  /// 将等待离线电脑的任务改派到另一台电脑。
  func moveBotRequest(requestId: String, hostId: String?) async throws -> BotRequest {
    let updated = try await client.moveBotRequest(requestId: requestId, hostId: hostId)
    cache.apply(.botRequest(updated))
    saveLists()
    return updated
  }

  /// 将排队中的任务提到队列最前。
  func moveBotRequestToFront(requestId: String) async throws -> BotRequest {
    let updated = try await client.moveBotRequestToFront(requestId: requestId)
    cache.apply(.botRequest(updated))
    saveLists()
    return updated
  }

  /// 停止只读工作会话并将其完整复制为我的普通项目会话。
  func copyBotWorkAsMySession(_ sessionId: String) async throws -> BotCopiedSessionResult {
    let result = try await client.copyBotWorkAsMySession(sessionId)
    await refreshBots()
    return result
  }

  // MARK: 一对一渠道与 Webhook

  /// 为单个 Bot 连接独立的一对一外部渠道凭据。
  func connectBotChannel(
    botId: String, channelKey: String, credentials: [String: String]
  ) async throws -> BotView {
    let updated = try await client.connectBotChannel(
      botId: botId, channelKey: channelKey, credentials: credentials)
    cache.applyBotAnswer(updated)
    await refreshBotChannels()
    return updated
  }

  /// 断开并忘掉单个 Bot 在一对一外部渠道的凭据。
  func disconnectBotChannel(botId: String, channelKey: String) async throws -> BotView {
    let updated = try await client.disconnectBotChannel(botId: botId, channelKey: channelKey)
    cache.applyBotAnswer(updated)
    await refreshBotChannels()
    return updated
  }

  /// 解绑某个已配对的主人账号。
  func unbindBotChannelOwner(botId: String, channelKey: String, ownerId: String) async throws {
    try await client.unbindBotChannelOwner(botId: botId, channelKey: channelKey, ownerId: ownerId)
    await refreshBotChannels()
  }

  /// 同意或拒绝群聊加入申请。
  func answerBotChannelGroup(botId: String, channelKey: String, chatId: String, join: Bool) async throws {
    try await client.answerBotChannelGroup(botId: botId, channelKey: channelKey, chatId: chatId, join: join)
    await refreshBotChannels()
  }

  /// 从已接群聊名单中移除群聊。
  func removeBotChannelGroup(botId: String, channelKey: String, chatId: String) async throws {
    try await client.removeBotChannelGroup(botId: botId, channelKey: channelKey, chatId: chatId)
    await refreshBotChannels()
  }

  /// 审核发送或留在 Kettu 内的待确认群回帖。
  func answerBotChannelReply(
    botId: String, replyId: String, sendToChannel: Bool, text: String? = nil
  ) async throws -> BotView {
    let updated = try await client.answerBotChannelReply(
      botId: botId, replyId: replyId, sendToChannel: sendToChannel, text: text)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 新建 Webhook 入口并返回一次性签名密钥。
  func createBotWebhook(botId: String, webhook: BotWebhookInput) async throws -> BotWebhookSecretResult {
    let result = try await client.createBotWebhook(botId: botId, webhook: webhook)
    cache.applyBotAnswer(result.bot)
    saveLists()
    return result
  }

  /// 更新已有 Webhook 入口。
  func updateBotWebhook(botId: String, webhookId: String, changes: BotWebhookInput) async throws -> BotView {
    let updated = try await client.updateBotWebhook(botId: botId, webhookId: webhookId, changes: changes)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 轮换 Webhook 签名密钥并返回新的一次性密钥。
  func rotateBotWebhook(botId: String, webhookId: String) async throws -> BotWebhookSecretResult {
    let result = try await client.rotateBotWebhook(botId: botId, webhookId: webhookId)
    cache.applyBotAnswer(result.bot)
    saveLists()
    return result
  }

  /// 删除指定 Webhook 入口。
  func removeBotWebhook(botId: String, webhookId: String) async throws -> BotView {
    let updated = try await client.removeBotWebhook(botId: botId, webhookId: webhookId)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 在宿主机上创建新 Bot，并立即同步到本地缓存。
  func createBot(_ draft: BotDraft) async throws -> BotView {
    let created = try await client.createBot(draft)
    cache.applyBotAnswer(created)
    saveLists()
    return created
  }

  /// 增量更新 Bot 配置、受管项目、权限上限或 ROLE.md，并刷新本地状态。
  func updateBot(_ botId: String, changes: BotChanges, baseGrants: [BotGrant]? = nil) async throws -> BotView {
    let updated = try await client.updateBot(botId, changes: changes, baseGrants: baseGrants)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// 删除指定 Bot，并从本地缓存与请求台账中移除。
  func deleteBot(_ botId: String, keepSessions: Bool = true) async throws {
    let connection = welcomeGeneration
    try await client.deleteBot(botId, keepSessions: keepSessions)
    guard connection == welcomeGeneration, !wasRemoved else { return }
    cache.apply(.botRemoved(botId: botId))
    app?.botChatOrders.set(nil, hostId: id, botId: botId)
    AvatarImageStore.shared.forgetBot(hostId: id, botId: botId)
    botAvatarVersions[botId, default: 0] &+= 1
    app?.prunePendingShares(forHost: id, botId: botId)
    saveLists()
  }

  /// 重置 Bot 的主对话线程并同步新状态。
  func resetBotMain(_ botId: String) async throws -> BotView {
    let updated = try await client.resetBotMain(botId)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  /// Designates or clears this host's Personal Agent Bot and optionally updates its routing mode.
  @discardableResult
  func setPersonalBot(_ botId: String?, routingMode: BotRoutingMode? = nil) async throws -> BotPersonalState {
    try PersonalAgentHelpers.requirePersonalAgentCapability(supportsPersonalAgent)
    let result = try await client.setPersonalBot(botId, routingMode: routingMode)
    cache.applyPersonalBotState(result)
    saveLists()
    return result
  }

  /// Reassigns a Bot work request or handoff to another Bot or to self.
  @discardableResult
  func reassignBotWork(_ params: BotReassignParams) async throws -> BotReassignResult {
    try PersonalAgentHelpers.requirePersonalAgentCapability(supportsPersonalAgent)
    let result = try await client.reassignBotWork(params)
    if let request = result.request {
      cache.apply(.botRequest(request))
    }
    if result.handoff != nil {
      await refreshBots()
    }
    saveLists()
    return result
  }

  /// 列出 Bot 专属隔离工作域中的目录与文件。
  func botWorkspaceList(_ botId: String, path: String? = nil) async throws -> BotWorkspaceList {
    try await client.botWorkspaceList(botId, path: path)
  }

  /// 读取 Bot 工作域中的文本文件内容。
  func botWorkspaceRead(_ botId: String, path: String) async throws -> BotWorkspaceFileContent {
    try await client.botWorkspaceRead(botId, path: path)
  }

  /// 清理 Bot 工作域中的临时文件或指定子路径，返回已移除数量。
  func botWorkspaceClean(_ botId: String, path: String? = nil) async throws -> Int {
    try await client.botWorkspaceClean(botId, path: path)
  }

  /// 请求宿主机在本地文件管理器中展示 Bot 工作域路径。
  func botWorkspaceReveal(_ botId: String, path: String? = nil) async throws -> Bool {
    try await client.botWorkspaceReveal(botId, path: path)
  }

  func refreshBotChannels() async {
    guard let channels = try? await client.botChannels() else { return }
    cache.load(botChannels: channels)
    saveLists()
  }

  func configureBotChannel(_ channelKey: String, config: BotChannelConfigPatch) async throws -> BotChannelView {
    let updated = try await client.configureBotChannel(channelKey, config: config)
    cache.upsert(botChannel: updated)
    saveLists()
    return updated
  }

  func bindBotChannel(botId: String, channelKey: String, binding: BotChannelBindingPatch) async throws -> BotView {
    let updated = try await client.bindBotChannel(botId: botId, channelKey: channelKey, binding: binding)
    cache.applyBotAnswer(updated)
    saveLists()
    return updated
  }

  func testBotChannel(_ channelKey: String, botId: String? = nil) async throws -> BotChannelTestResult {
    try await client.testBotChannel(channelKey, botId: botId)
  }

  func startBotChannelPairing(_ channelKey: String, botId: String? = nil) async throws -> BotPairingCode {
    let code = try await client.startBotChannelPairing(channelKey, botId: botId)
    if botId == nil, var existing = cache.botChannels.first(where: { $0.channelKey == channelKey }) {
      existing.pairingCode = code
      cache.upsert(botChannel: existing)
    } else if botId != nil {
      await refreshBotChannels()
    }
    return code
  }

  func setBotPaused(_ botId: String, paused: Bool) {
    run {
      let updated = try await self.client.setBotPaused(botId, paused: paused)
      self.cache.applyBotAnswer(updated)
      self.saveLists()
    }
  }

  func sendBotMain(
    botId: String, text: String, content: [UserContent]? = nil,
    sourceSessionId: String? = nil, sourceHostId: String? = nil, start: BotChatStart? = nil
  ) async throws -> BotSendMainResult {
    let result = try await client.sendBotMain(
      botId: botId, text: text, content: content,
      sourceSessionId: sourceSessionId, sourceHostId: sourceHostId, start: start)
    applyBotSend(result)
    return result
  }

  /// Answers a Bot just-in-time target authorization request (`sessions.answerBotTargetAccess`).
  func answerBotTargetAccess(
    _ sessionId: String, entryId: String, decision: BotTargetAccessDecision,
    projectMode: BotHostProjectMode? = nil, projectPaths: [String]? = nil, level: BotGrantLevel? = nil,
    registerProject: Bool? = nil, reviewed: BotTargetAccessEntry, preview: BotTargetGrantPreview?
  ) async throws {
    try await client.answerBotTargetAccess(
      sessionId, entryId: entryId, decision: decision,
      projectMode: projectMode, projectPaths: projectPaths, level: level,
      registerProject: registerProject, reviewed: reviewed, preview: preview)
  }

  /// Dispatches a Bot work session to the Home Host or an authorized paired remote computer.
  func dispatchBot(_ params: BotDispatchParams) async throws -> BotRequest {
    let request = try await client.dispatchBot(params)
    cache.apply(.botRequest(request))
    saveLists()
    return request
  }

  /// Detaches a Bot work session on this host and throws on failure so callers can show inline errors.
  func detachBotSessionThrowing(_ sessionId: String) async throws -> Bool {
    let ok = try await client.detachBotSession(sessionId)
    if ok { await refreshBots() }
    return ok
  }

  func detachBotSession(_ sessionId: String) async -> Bool {
    do {
      return try await detachBotSessionThrowing(sessionId)
    } catch {
      actionError = words(for: error)
      return false
    }
  }

  /// Retries an offline-queued or failed Bot dispatch request, or resumes one a restart interrupted, and returns the updated request.
  func retryBotRequest(_ requestId: String) async throws -> BotRequest {
    let updated = try await client.retryPendingBotRequest(requestId)
    cache.apply(.botRequest(updated))
    saveLists()
    return updated
  }

  @ObservationIgnored private var retryingBotRequests: Set<String> = []

  /// A second tap while the first is on its way does nothing: the computer would refuse it.
  func retryPendingBotRequest(_ requestId: String) async {
    guard retryingBotRequests.insert(requestId).inserted else { return }
    defer { retryingBotRequests.remove(requestId) }
    do {
      if let routineId = botRequest(requestId)?.interruptedRoutineId {
        _ = try await client.runNow(routineId)
      } else {
        _ = try await retryBotRequest(requestId)
      }
    } catch {
      actionError = botWords(for: error)
    }
  }

  func cancelBotRequest(_ requestId: String) async {
    do {
      let updated = try await client.cancelBotRequest(requestId)
      cache.apply(.botRequest(updated))
    } catch {
      actionError = botWords(for: error)
    }
  }

  func archiveDoneBotRequests(_ botId: String) async {
    do {
      _ = try await client.archiveDoneBotRequests(botId)
      await refreshBots()
    } catch {
      actionError = words(for: error)
    }
  }

  /// Dismisses specific finished or approval-timed-out requests from the Tasks panel and updates cache in place.
  @discardableResult
  func archiveBotRequests(_ requestIds: [String]) async throws -> [BotRequest] {
    guard !requestIds.isEmpty else { return [] }
    let updated = try await client.archiveBotRequests(requestIds)
    for request in updated {
      cache.apply(.botRequest(request))
    }
    if !updated.isEmpty { saveLists() }
    return updated
  }

  /// Restores previously dismissed requests back to the Tasks panel (e.g. via Undo toast).
  @discardableResult
  func unarchiveBotRequests(_ requestIds: [String]) async throws -> [BotRequest] {
    guard !requestIds.isEmpty else { return [] }
    let updated = try await client.unarchiveBotRequests(requestIds)
    for request in updated {
      cache.apply(.botRequest(request))
    }
    if !updated.isEmpty { saveLists() }
    return updated
  }

  /// Keeps cached Bot photos and avatar pack pictures synchronized with `.botChanged`, `.botRemoved`,
  /// and full `bots.list` refreshes, including format switches (`avatar.png` -> `avatar.jpg`),
  /// fixed-name overwrites (`avatar.<ext>`), and initial `version: nil` -> `updatedAt` transitions.
  private func syncBotAvatarCache(botId: String, before: BotView?, after: BotView?) {
    let oldFile = before?.avatar.primaryAssetFile
    guard let after, let newFile = after.avatar.primaryAssetFile else {
      if after == nil || oldFile != nil {
        AvatarImageStore.shared.forgetBot(hostId: id, botId: botId)
        botAvatarVersions[botId, default: 0] &+= 1
      }
      return
    }
    if let before, oldFile != nil, before.avatar == after.avatar, before.updatedAt == after.updatedAt { return }
    let version = AvatarKey.botVersion(updatedAt: after.updatedAt)
    let key = AvatarKey.bot(hostId: id, botId: botId, file: newFile, version: version)
    guard !AvatarImageStore.shared.hasFreshMemoryImage(for: key) else { return }
    if before != nil, oldFile == nil {
      AvatarImageStore.shared.forgetBot(hostId: id, botId: botId)
    } else {
      AvatarImageStore.shared.refreshBot(hostId: id, botId: botId, file: newFile, version: version)
    }
    botAvatarVersions[botId, default: 0] &+= 1
  }

  private func botAvatarKey(_ botId: String, file: String?) -> AvatarKey? {
    guard let bot = bot(botId) else { return nil }
    guard let resolvedFile = file ?? bot.avatar.primaryAssetFile else { return nil }
    let version = AvatarKey.botVersion(updatedAt: bot.updatedAt)
    return .bot(hostId: id, botId: botId, file: resolvedFile, version: version)
  }

  /// Returns a synchronously cached Bot avatar image for `(botId, file)`, if already decoded.
  func cachedBotAvatarImage(_ botId: String, file: String? = nil) -> UIImage? {
    guard let key = botAvatarKey(botId, file: file) else { return nil }
    if case .ready(let image) = AvatarImageStore.shared.phase(for: key) { return image }
    return nil
  }

  /// Monotonic per-Bot avatar cache version used by views to reload after host-side avatar edits.
  func botAvatarVersion(_ botId: String) -> Int {
    botAvatarVersions[botId] ?? 0
  }

  /// Loads and caches a custom uploaded or installed pack Bot avatar image via `AvatarImageStore`,
  /// decoding raster images natively and rasterizing SVG pack assets off-screen.
  func botAvatarImage(_ botId: String, file: String? = nil) async -> UIImage? {
    guard let key = botAvatarKey(botId, file: file) else { return nil }
    if case .ready(let image) = AvatarImageStore.shared.phase(for: key) { return image }
    let expected = file ?? bot(botId)?.avatar.primaryAssetFile
    let packFile: String? =
      if case .pack = bot(botId)?.avatar { file ?? bot(botId)?.avatar.primaryAssetFile } else { nil }
    await AvatarImageStore.shared.loadCustom(
      for: key,
      canFetch: state.isConnected,
      fetch: { [weak self] in
        guard let self else { return .failure }
        return await self.readBotAvatarResult(botId, packFile: packFile, expected: expected)
      })
    if case .ready(let image) = AvatarImageStore.shared.phase(for: key) { return image }
    return nil
  }

  /// Fetches raw image bytes for a Bot's uploaded photo, or for `file` of its avatar pack, via
  /// `bots.readAvatar`. A pack's SVG comes back drawn as a PNG, so the avatar cache holds only bitmaps.
  func readBotAvatarResult(_ botId: String, packFile file: String? = nil, expected: String?) async -> AvatarFetchResult
  {
    guard state.isConnected else { return .failure }
    do {
      guard let dataUrl = try await client.readBotAvatar(botId, file: file) else { return .missing }
      guard !wasRemoved, let expected, bot(botId)?.avatar.assetFiles.contains(expected) == true else { return .failure }
      if file != nil, let asset = BotAvatarAssetData.parse(dataURL: dataUrl), let svg = asset.svgMarkup {
        guard BotAvatar.isContent(asset.data, of: expected) else { return .failure }
        guard let drawn = await BlockRenderer.shared.renderSvg(svg)?.image.pngData() else { return .failure }
        return .image(drawn)
      }
      guard let data = AvatarCache<UIImage>.dataURLImageData(from: dataUrl) else { return .missing }
      guard BotAvatar.isContent(data, of: expected) else { return .failure }
      return .image(data)
    } catch {
      return .failure
    }
  }
  func markUnread(_ id: String, _ unread: Bool) { run { try await self.client.markUnread(id, unread: unread) } }

  /// Forks a session and returns the new one's id; from `entryId`, a reply's last agent message, up
  /// to the end of that reply's turn.
  func fork(_ id: String, entryId: String? = nil) async -> String? {
    do { return try await client.fork(id, entryId: entryId).id } catch {
      actionError = words(for: error)
      return nil
    }
  }

  /// Handles what arrived in order, each session's consecutive patch batches applied together.
  private func handle(_ messages: [ChannelMessage]) {
    var run: [PatchBatch] = []
    for message in messages {
      if let batch = Self.patches(in: message) {
        if let sessionId = run.first?.sessionId, sessionId != batch.sessionId {
          receive(run)
          run = []
        }
        run.append(batch)
        continue
      }
      receive(run)
      run = []
      handle(message)
    }
    receive(run)
  }

  private func receive(_ run: [PatchBatch]) {
    guard let sessionId = run.first?.sessionId else { return }
    sessionModels[sessionId]?.receive(run)
  }

  private static func carriesPatches(_ message: ChannelMessage) -> Bool {
    if case .event(let json) = message { json["type"]?.stringValue == "session.patches" } else { false }
  }

  private static func patches(in message: ChannelMessage) -> PatchBatch? {
    guard case .event(let json) = message, json["type"]?.stringValue == "session.patches",
      case .sessionPatches(let batch)? = try? HostEvent(json: json)
    else { return nil }
    return batch
  }

  private func handle(_ message: ChannelMessage) {
    switch message {
    case .state(let state):
      if self.state == .connected && state != .connected {
        dropped()
        if app?.host(id) === self { app?.agentInbox.cancelMarkAllRead(hostId: id) }
        app?.pairingRequests.dropped(id)
        for view in marketViews.allObjects { view.keys = nil }
        clearMarketAccount()
      }
      let reloadGeneration = connectionRecovery.channelStateChanged(state, resuming: resuming)
      if state != .connected {
        deferredWelcome = nil
        resumedSettingsTask?.cancel()
        accountSettings.disconnected()
        reloadTask?.cancel()
        reloadTask = nil
        secondaryReloadTask?.cancel()
        secondaryReloadTask = nil
        cancelSessionsRefresh()
        cache.markSessionsNeedSync()
        readingLists = false
        gaps = gaps.filter { $0.key == .sessions }
        botListFailed = false
        viewers = [:]
        browserTabs.clear()
        clearSshLeases()
        screens.disconnected()
        readAhead?.disconnected()
        botScreens.disconnected()
        deviceListWatcher.disconnected()
        daemonBackfillTask?.cancel()
        daemonBackfillTask = nil
        hasLiveBotsSync = false
      }
      self.state = connectionRecovery.displayedState
      arrival.stateChanged(state)
      createdAdmin?.connectionChanged(connected: state == .connected)
      genUiDrafts.setHostOnline(id, online: state == .connected)
      terminalFeed?.yield(.state(state))
      deviceFeed?.yield(.state(state))
      remoteDesktopFeeds.values.forEach { $0.yield(.state(state)) }
      // Trying again after the computer closed the connection: why it did may be settled by now.
      if state == .connecting { closing = nil }
      if state == .connected {
        LaunchSignposts.shared.markHostConnected()
        desktopStopping = false
        closing = nil
        nextTry = nil
        clock.reconnected()
        clockAsked = []
        readLaterClock()
        requestsMayDiffer()
        followers.values.forEach { $0.yield(resuming ? .resumed : .connected) }
        references.connected()
        load.connected()
        createdBotSpends?.connectionChanged()
        removeUnusedAttachments()
        app?.pairingRequests.connected(self)
        if !resuming {
          appIssue = nil
          hasCompleteAgentList = false
          readAhead?.connected()
          cache.reconnected()
          browserTabs.clear()
          clearSshLeases()
          client.invalidateArtifactLists()
          MediaLoading.invalidateHost(hostId: id)
          sessionModels.values.forEach { $0.bumpMediaGeneration() }
          let showToken = botScreens.reconnected()
          deviceListWatcher.reconnected()
          clearUnreadForVisibleBots(pendingToken: showToken)
        } else {
          screens.resumed()
          sessionModels.values.forEach { $0.retryPendingResync() }
          if MediaLoading.invalidateHost(hostId: id, minInterval: .seconds(5)) {
            sessionModels.values.forEach { $0.bumpMediaGeneration() }
          }
          let showToken = botScreens.resumed()
          deviceListWatcher.resumed()
          clearUnreadForVisibleBots(pendingToken: showToken)
          let visible = screens.sessionIds
          if !visible.isEmpty {
            Task { [weak self] in
              guard let self else { return }
              for sessionId in visible {
                await self.ensureBrowserTabs(for: sessionId)
              }
            }
          }
        }
        artifactTitles.changed()
        let refresh = reloadGeneration.map(WelcomeRefresh.reload) ?? .resume
        // A dial started in front can finish after the scene went away.
        if remote != nil && app?.foreground == false {
          deferredWelcome = refresh
        } else {
          refreshAfterWelcome(refresh)
        }
        maybeBackfillDaemonAccount()
        resuming = false
        sessionModels.values.forEach { $0.sendHeld() }
        app?.flushOfflineBotShares(for: id)
      } else {
        createdBotSpends?.connectionChanged()
        app?.announceQueuedBotShares(for: id)
      }
    case .reach(let reach):
      self.reach = reach
    case .waiting(let attempt, let until):
      nextTry = (attempt, until)
      arrival.roundMissed()
      connectionRecovery.roundMissed()
    case .resumed:
      resumed()
      terminalFeed?.yield(.resumed)
      deviceFeed?.yield(.resumed)
      remoteDesktopFeeds.values.forEach { $0.yield(.resumed) }
    case .resync(let sessionId, let seq):
      if let sessionId, !sessionId.isEmpty, let seq, seq >= 0 {
        sessionModels[sessionId]?.resync(through: seq)
      } else {
        screens.releaseKept()
        for id in screens.sessionIds { sessionModels[id]?.resync() }
        invalidateSessionList()
      }
    case .features(let features):
      // Quiet resumes and route changes deliver a welcome without a connection state change.
      welcomeGeneration += 1
      cache.botListWelcome()
      hasLiveBotsSync = false
      botListFailed = false
      if app?.host(id) === self { app?.agentInbox.cancelMarkAllRead(hostId: id) }
      connectionRecovery.resetSidebarPins()
      self.features = features
      createdBotSpends?.connectionChanged()
      if state.isConnected {
        desktopStopping = false
        remoteDesktopFeeds.values.forEach { $0.yield(.features(features)) }
        refreshSidebarPins()
        refreshBotsAfterWelcome()
        readLaterClock()
        if !connectionRecovery.needsReload {
          readResumedSettings()
          app?.agentInbox.refreshDeferredReads(on: self)
        }
        screens.resumed()
        scheduleSessionsRefresh(forceFull: false)
      }
    case .terminal(let allowed):
      terminalAllowed = allowed
      terminalFeed?.yield(.terminal(allowed: allowed))
    case .terminalsRestarted(let ids):
      terminalFeed?.yield(.terminalsRestarted(ids))
    case .answered(let mark):
      if app?.host(id) === self { app?.agentInbox.markAllReadAnswered(hostId: id, mark: mark) }
      terminalFeed?.yield(.answered(mark))
    case .closing(let reason):
      closing = reason
      if reason == .stopping { desktopStopping = true }
      if !BotHomeHost.isPairedBotHomeHost(closing: reason) {
        pairedDeviceHostIds = [:]
      }
      arrival.roundMissed()
      connectionRecovery.roundMissed()
      cache.closed(reason)
      if reason == .otherAccount {
        hydrationTask?.cancel()
        hydrationTask = nil
        hydrationGeneration += 1
        cacheHydrated = true
        clearCachedListsInMemory()
        app?.prunePendingShares(forHost: id)
        if belongsElsewhere(signedIn: app?.account.account?.profile.id) {
          app?.pruneFilteredHostNavigation(for: [id])
        }
        HomeBoard.refreshNow()
      }
      if reason.forgetsDevice {
        browserTabs.clear()
        remoteDesktopStatus = nil
        remoteDesktopUnsupported = false
        sessionModels.values.forEach { $0.forget(because: reason) }
        sessionModels = [:]
        cachedAt = nil
        deleteCache()
        app?.prunePendingShares(forHost: id)
      }
    case .deviceName(let name):
      deviceName = name
    case .host(let known):
      var updated = known.info
      updated.sharedBy = info.sharedBy
      info = updated
      remember(known)
      if belongsElsewhere(signedIn: app?.account.account?.profile.id) {
        app?.pruneFilteredHostNavigation(for: [id])
      }
      app?.syncOwnRelays()
    case .event(let json):
      let type = json["type"]?.stringValue ?? ""
      if type.hasPrefix("terminal.") {
        terminalFeed?.yield(.event(json))
        return
      }
      if MobileDeviceEvent.isDeviceEvent(type) {
        if type == "devices.restarted" {
          deviceListWatcher.onDevicesRestarted()
        }
        deviceFeed?.yield(.event(json))
        return
      }
      if RemoteDesktopEvent.isRemoteDesktopEvent(type) {
        if type == "remoteDesktop.status",
          case .status(let status)? = try? RemoteDesktopEvent(json: json)
        {
          desktopStatusGeneration = welcomeGeneration
          remoteDesktopStatus = status
          remoteDesktopUnsupported = !status.supported
        }
        remoteDesktopFeeds.values.forEach { $0.yield(.event(json)) }
        return
      }
      // A host with no sessions at its last reload says so with its first summary.
      if !reportsRunState, json["summary"]?["turnStartedAt"] != nil { reportsRunState = true }
      guard let event = try? HostEvent(json: json) else { return }
      switch event {
      case .sessionPatches(let batch): receive([batch])
      case .sshLeases(let leases): applySshLeases(leases)
      case .agentInboxChanged(let change):
        if app?.host(id) === self {
          app?.agentInbox.applyEvent(hostId: id, event: change)
        }
      case .providersChanged:
        Task { await self.refreshProviders() }
        listeners.values.forEach { $0.yield(json) }
        followers.values.forEach { $0.yield(.event(json)) }
      case .agentProvidersChanged:
        Task { await self.refreshAgentProviders() }
        listeners.values.forEach { $0.yield(json) }
        followers.values.forEach { $0.yield(.event(json)) }
      case .other(_, let json):
        if type == "market.publishedChanged" {
          if json["accountChanged"]?.boolValue == true { clearMarketAccount() }
          if requestedMarketAccount { Task { await refreshMarketAccount() } }
        }
        if let artifactEvent = ArtifactEvent(json: json) {
          switch artifactEvent {
          case .changed, .version:
            client.invalidateArtifactLists()
            artifactTitles.changed()
          case .activity, .comments: break
          }
        }
        if let event = HostAdminEvent(json: json) {
          switch event {
          case .settingsChanged(let settings):
            acceptSettings(settings)
          case .remoteChanged(let status): applyRemoteStatus(status)
          default: break
          }
          app?.pairingRequests.receive(event, from: self)
        }
        if type == "host.app" { appIssue = HostAppIssue(event: json) }
        if let (sessionId, list) = SessionViewer.event(json) { viewers[sessionId] = list.isEmpty ? nil : list }
        browserTabs.handleEvent(json)
        if type == "sshVault.changed",
          let snap = try? (json["snapshot"] ?? .null).decode(as: SshVaultSnapshot.self)
        {
          sshServers = snap.activeServers
        }
        if let state = GitHubStarState(event: json) { star = state }
        references.receive(json)
        load.receive(json)
        listeners.values.forEach { $0.yield(json) }
        followers.values.forEach { $0.yield(.event(json)) }
      default:
        let beforeEvent = cache.summaries
        cache.apply(event)
        saveLists()
        // A task's page reads its whole view from the event, of which the list keeps the summary.
        switch event {
        case .taskChanged: listeners.values.forEach { $0.yield(json) }
        case .taskRemoved(let taskId):
          let deletedByTask = genUiDrafts.removeTaskStepSessionsDeleted(
            in: cache, since: beforeEvent, hostId: id)
          client.pictures.forget(sessions: deletedByTask)
          discardWorkflowNote(taskId)
          discardWorkflowNote("overview/task/\(taskId)")
          listeners.values.forEach { $0.yield(json) }
        case .sessionSummary(let summary, _):
          if summary.archivedAt != nil { readAhead?.tidy() }
        case .sessionRemoved(let sessionId, _):
          deleteSavedThreads(of: [sessionId])
          viewers[sessionId] = nil
          browserTabs.forget(sessionId)
          MediaLoading.forgetSession(hostId: id, sessionId: sessionId)
          discardDrafts(of: [sessionId])
          client.pictures.forget(sessions: [sessionId])
          app?.pruneDeletedSessionNavigation(hostId: id, sessionIds: [sessionId])
        case .botRemoved(let botId):
          app?.botChatOrders.set(nil, hostId: id, botId: botId)
          AvatarImageStore.shared.forgetBot(hostId: id, botId: botId)
          botAvatarVersions[botId, default: 0] &+= 1
          app?.prunePendingShares(forHost: id, botId: botId)
        case .botTargetsChanged:
          Task { await self.refreshBotTargets() }
        case .botOrderChanged:
          if botOrderUnsent { settleBotOrder() }
        // It carries all of them.
        case .projectsChanged(_, let noProject):
          gaps[.projects] = nil
          if let noProject {
            connectionRecovery.recordSidebarPins(
              noProject.supportsSidebarPins, revision: connectionRecovery.pinRevision)
          }
        default: break
        }
      }
    }
  }

  /// The host's events that the lists above do not read, for a screen to follow while it is open.
  func events() -> AsyncStream<JSONValue> {
    let (stream, continuation) = AsyncStream<JSONValue>.makeStream()
    let id = UUID()
    listeners[id] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.listeners[id] = nil }
    }
    return stream
  }

  /// The events `events()` gives, with each connection and each return to the foreground, when a
  /// screen asks the host again for what it forgot or never reports.
  func updates() -> AsyncStream<HostUpdate> {
    let (stream, continuation) = AsyncStream<HostUpdate>.makeStream()
    let id = UUID()
    followers[id] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.followers[id] = nil }
    }
    return stream
  }

  /// Updates confirmed two-way paired device -> host ID links from `remote.status` / `remote.changed`.
  func applyRemoteStatus(_ status: RemoteAccessStatus) {
    let links = BotHomeHost.pairedDeviceHostIds(from: status.devices)
    if pairedDeviceHostIds != links { pairedDeviceHostIds = links }
  }

  private func refreshAfterWelcome(_ refresh: WelcomeRefresh) {
    deferredWelcome = nil
    switch refresh {
    case .reload(let generation):
      startReload(generation: generation)
    case .resume:
      refreshSidebarPins()
      readResumedSettings()
      app?.agentInbox.refreshDeferredReads(on: self)
      scheduleSessionsRefresh(forceFull: false)
      if !botsLoadedLive { Task { [weak self] in await self?.refreshBots() } }
      if botOrderUnsent { settleBotOrder() }
      if let secondaryGeneration = connectionRecovery.resumedSecondaryReloadGeneration() {
        startSecondaryReload(generation: secondaryGeneration)
      }
    }
  }

  private func readResumedSettings() {
    guard waitingForSettings || needsSessionAccountPick else { return }
    resumedSettingsTask?.cancel()
    let connection = welcomeGeneration
    resumedSettingsTask = Task { [weak self, accountSettings, client] in
      guard !Task.isCancelled, let read = await accountSettings.readAfterResume(on: client, connection: connection),
        let self, !Task.isCancelled, self.state.isConnected, !self.wasRemoved,
        self.accountSettings.finish(read, connection: self.welcomeGeneration)
      else { return }
      if let settings = self.hostSettings { self.applySettingsMetadata(settings) }
      // Retry the first failed read once, without putting the composer back into its waiting state.
      if accountSettings.waiting && self.needsSessionAccountPick { self.readResumedSettings() }
    }
  }

  func acceptSettings(_ settings: HostSettings, askedAt: Int? = nil) {
    guard state.isConnected, accountSettings.accept(settings, askedAt: askedAt) else { return }
    applySettingsMetadata(settings)
  }

  private func applySettingsMetadata(_ settings: HostSettings) {
    setCloudEnabled(settings.cloudEnabled)
    agentOrder = settings.agentOrder ?? []
  }

  var sessionDefault: String? { hostSettings?.sessionDefault(in: agents) }

  func canUseForSessions(_ status: AgentStatus) -> Bool {
    hostSettings?.general.supportsDefaultAgent == true && status.eligibleForDefault
      && hostSettings?.disabledAgents.contains(status.id) == false
  }

  var canManageAccounts: Bool {
    state.isConnected && !wasRemoved && hostSettings != nil && !changingAccount && info.sharedBy == nil
  }

  func changeAccount(_ change: AccountChange, confirmed: [AgentStatus] = []) async throws {
    let failed = HostRequestError(code: "unavailable", message: String(localized: "Couldn't change it"))
    guard canManageAccounts else { throw failed }
    changingAccount = true
    defer { changingAccount = false }
    let generation = welcomeGeneration
    let page = app?.stackPath.wrappedValue.last
    let section = app?.section
    @MainActor func current() -> Bool {
      state.isConnected && !wasRemoved && generation == welcomeGeneration && app?.host(id) === self
        && page == app?.stackPath.wrappedValue.last && section == app?.section
    }
    if !confirmed.isEmpty {
      let fresh = try await client.agents()
      guard current(), change.accepts(confirmed, in: fresh) else { throw failed }
    }
    let revision = settingsRevision
    let latest = try await client.hostSettings()
    guard current(), revision == settingsRevision, change.accepts(confirmed, in: agents) else { throw failed }
    acceptSettings(latest)
    var expectedLoginId: String?
    switch change {
    case .use(let id):
      if let id, !agents.contains(where: { $0.id == id && canUseForSessions($0) }) { throw failed }
    case .useLast:
      break
    case .disableGroup(let ids):
      guard Set(confirmed.map(\.id)) == Set(ids) else { throw failed }
      let registered = agents.filter { $0.registered != false }.map(\.id)
      guard !ids.isEmpty, ids.allSatisfy(registered.contains) else { throw failed }
    case .disabled(let id, _), .remove(let id):
      guard confirmed.count == 1, confirmed.first?.id == id else { throw failed }
      if case .remove = change {
        expectedLoginId = confirmed.first?.sessionLoginID
        guard expectedLoginId != nil else { throw failed }
      }
    }
    let asked = settingsRevision
    let reply: HostSettings
    do {
      reply = try await client.changeAccount(
        change,
        stillCurrent: { [self] in
          current() && asked == settingsRevision && change.accepts(confirmed, in: agents)
        }, from: latest, expectedLoginId: expectedLoginId
      ) { [self] removed in
        cache.invalidateRegistration(removed)
        saveLists()
      }
    } catch let error as HostRequestError where expectedLoginId != nil && error.code == "stale" {
      // A resumed connection has a new generation. Refresh the account before another confirmation.
      if !wasRemoved, app?.host(id) === self { await refreshAgents() }
      throw error
    } catch {
      if case .disabled(_, false) = change, (error as? HostRequestError)?.code == "stale",
        state.isConnected, !wasRemoved, app?.host(id) === self
      {
        let connection = welcomeGeneration
        let revision = settingsRevision
        if let read = try? await client.hostSettings(), connection == welcomeGeneration {
          acceptSettings(read, askedAt: revision)
        }
        await refreshAgents()
      } else if current(), let read = try? await client.hostSettings(), current() {
        acceptSettings(read, askedAt: asked)
        let accountsAt = cache.accountRevision
        if let fresh = try? await client.agents(), current(), cache.loadAgents(fresh, askedAt: accountsAt) {
          saveLists()
        }
      }
      throw error
    }
    guard current() else { throw failed }
    acceptSettings(reply, askedAt: asked)
    guard let actual = hostSettings, change.matches(actual) else { throw failed }
    if case .use(let id) = change {
      guard sessionDefault == id else { throw failed }
      return
    }
    if case .useLast = change {
      guard sessionDefault == nil else { throw failed }
      return
    }
    let accountsAt = cache.accountRevision
    let list = try await client.agents()
    guard current(), let confirmed = hostSettings, change.matches(confirmed) else { throw failed }
    if case .remove(let removed) = change,
      list.contains(where: { $0.id == removed && $0.registered != false })
    {
      throw failed
    }
    guard cache.loadAgents(list, askedAt: accountsAt) else { throw failed }
    saveLists()
  }

  /// Updates cached host cloud availability from a settings read or live `settings.changed` event.
  func setCloudEnabled(_ enabled: Bool) {
    if cloudEnabled != enabled { cloudEnabled = enabled }
  }

  /// Refreshes the host's read-only `cloud.enabled` flag when connected.
  func refreshCloudEnabled() async {
    guard state.isConnected, let enabled = try? await client.cloudEnabled() else { return }
    setCloudEnabled(enabled)
  }

  func clearMarketAccount() {
    marketAccountRead?.cancel()
    marketAccountRead = nil
    marketAccount = nil
    for view in marketViews.allObjects { view.clearAccountData() }
  }

  /// Read only on demand. A response from before a disconnect or account change must not restore access.
  func refreshMarketAccount() async {
    guard state.isConnected, info.sharedBy == nil else { return }
    requestedMarketAccount = true
    if let marketAccountRead {
      await marketAccountRead.value
      return
    }
    let read = Task {
      let account = await client.marketPublishingAccount()
      guard !Task.isCancelled else { return }
      if let current = marketAccount, current != account { clearMarketAccount() }
      marketAccount = account
      marketAccountRead = nil
    }
    marketAccountRead = read
    await read.value
  }

  /// A push or a provider edit can replace the reading while the request is in flight.
  func refreshUsageBalance(_ provider: HostModelProvider) async -> Bool {
    let generation = welcomeGeneration
    guard state.isConnected else { return false }
    let answer = try? await client.refreshProviderBalance(provider.id)
    guard !Task.isCancelled, !wasRemoved, generation == welcomeGeneration,
      let index = providers.firstIndex(where: { $0.id == provider.id })
    else { return false }
    let reading = UsagePageRules.refreshedBalance(answer, previous: provider.balance)
    if providers[index] == provider {
      balanceFailures.record(reading, for: provider.id)
      providers[index].balance = reading
    }
    return reading.error?.isEmpty != false
  }

  /// Refreshes cached model providers from `providers.list`.
  func refreshProviders() async {
    guard state.isConnected, let loaded = try? await client.listProviders() else { return }
    providers = balanceFailures.applying(to: loaded, replacing: providers)
  }

  /// Refreshes cached agent-provider bindings from `agentProviders.listAll`.
  func refreshAgentProviders() async {
    let writes = agentProviderWrites
    guard state.isConnected, let loaded = try? await client.listAllAgentProviders() else { return }
    acceptAgentProviders(loaded, since: writes)
  }

  private func acceptAgentProviders(_ loaded: [String: AgentProvidersConfig], since writes: Int) {
    // A list requested before Undo can still contain the switched default. Read again
    // so other agents' binding changes in that list are not lost either.
    if writes == agentProviderWrites {
      agentProviders = loaded
    } else {
      Task { await refreshAgentProviders() }
    }
  }

  /// Returns a cached model provider by ID.
  func provider(id providerId: String) -> HostModelProvider? {
    providers.first { $0.id == providerId }
  }

  /// Formats a stored model value (official id or `kettu-provider:...`) for display.
  func formatModelChoiceLabel(
    agentId: String,
    model rawValue: String?,
    includeProvider: Bool = true
  ) -> String? {
    AgentProviderRouting.formatModelChoiceLabel(
      agentId: agentId,
      rawValue: rawValue,
      agentOptions: agentOptions,
      providers: providers,
      includeProvider: includeProvider
    )
  }

  /// Formats a stored reasoning-effort value for display using agent options or provider metadata.
  func formatEffortChoiceLabel(
    agentId: String,
    model: String?,
    effort: String?
  ) -> String? {
    AgentProviderRouting.formatEffortChoiceLabel(
      agentId: agentId,
      modelRawValue: model,
      effortRawValue: effort,
      agentOptions: agentOptions,
      providers: providers
    )
  }

  /// Replaces embedded `kettu-provider:<id>/<model>` tokens in user-facing diagnostic text.
  func formatProviderChoicesInText(_ text: String, includeProvider: Bool = true) -> String {
    AgentProviderRouting.formatProviderChoicesInText(
      text,
      providers: providers,
      includeProvider: includeProvider
    )
  }

  /// Builds selectable model choices including bound provider models, official models (when enabled),
  /// and a fallback entry for the currently stored model when its provider was deleted or unbound.
  func modelPickerChoices(for agentId: String, currentModel: String?) -> [ConfigOption.Choice] {
    AgentProviderRouting.selectableModelChoices(
      agentId: agentId,
      agentOptions: agentOptions,
      providers: providers,
      config: agentProviderConfig(for: agentId),
      currentValue: currentModel
    )
  }

  /// Resolves the selectable reasoning-effort option for either a provider model or an official model.
  func selectableEffortOption(agentId: String, model: String?) -> ConfigOption? {
    AgentProviderRouting.selectableEffortOption(
      agentId: agentId,
      model: model,
      agentOptions: agentOptions,
      providers: providers
    )
  }

  /// Returns the cached provider bindings and default selection for one agent.
  func agentProviderConfig(for agentId: String) -> AgentProvidersConfig {
    agentProviders[agentId] ?? AgentProvidersConfig()
  }

  /// Whether official/native models are disabled for this provider-capable agent.
  func isOfficialDisabled(for agentId: String) -> Bool {
    AgentProviderRouting.supportsModelProviders(agentId)
      && agentProviderConfig(for: agentId).isOfficialDisabled
  }

  /// Whether this agent has at least one usable bound custom model provider.
  func hasUsableBoundProvider(for agentId: String) -> Bool {
    AgentProviderRouting.hasUsableBoundProvider(
      agentId: agentId,
      config: agentProviderConfig(for: agentId),
      providers: providers
    )
  }

  /// Whether starting a session with `status` is blocked by official sign-in.
  /// Provider-only agents (with official disabled or a usable bound provider) bypass official sign-in blocks.
  func requiresOfficialSignIn(_ status: AgentStatus) -> Bool {
    guard status.signIn == "required", !status.isOff else { return false }
    if isOfficialDisabled(for: status.id) { return false }
    if hasUsableBoundProvider(for: status.id) { return false }
    return true
  }

  /// Resolves the bound custom providers for an agent, preserving binding order and skipping unavailable routes.
  func boundProviders(for agentId: String) -> [(
    provider: HostModelProvider, protocol: ProviderProtocol, mainModel: String
  )] {
    AgentProviderRouting.boundProviders(
      for: agentId,
      config: agentProviderConfig(for: agentId),
      providers: providers
    )
  }

  /// Resolves the agent's default provider selection for new sessions, or nil when official is default.
  /// When official models are disabled, falls back to the first usable bound provider and never returns official.
  func defaultProviderView(for agentId: String) -> SessionProviderView? {
    AgentProviderRouting.resolveDefaultProvider(
      agentId: agentId,
      config: agentProviderConfig(for: agentId),
      providers: providers
    )
  }

  /// An agent's options as they show while `provider` serves its model.
  func served(
    _ options: [ConfigOption], by provider: SessionProviderView?, agentId: String, picks: [String: ConfigValue],
    reportedOn session: SessionProviderView? = nil
  ) -> [ConfigOption] {
    guard let provider else { return options }
    return options.served(
      by: provider, agentId: agentId, record: self.provider(id: provider.providerId),
      levels: agentOptions.first { $0.agentId == agentId }?.levels, picks: picks, reportedOn: session)
  }

  /// What a session with the agent would start with, from `provider` when one serves its model.
  func startOptions(
    of agentId: String, picks: [String: ConfigValue], provider: SessionProviderView?
  ) -> [ConfigOption] {
    let own = agentOptions.first { $0.agentId == agentId }?.startConfig(picks: picks) ?? []
    return served(own, by: provider, agentId: agentId, picks: picks)
  }

  /// Persists the agent's default model/provider selection on the host (best-effort).
  @discardableResult
  func rememberAgentModelSelection(
    agentId: String, choice: AgentDefaultProviderChoice, replacing prior: ProviderDefaultChange? = nil
  ) -> ProviderDefaultChange? {
    if choice.kind == .official, isOfficialDisabled(for: agentId) { return nil }
    return ProviderDefaultChange(
      client: client, agentId: agentId, previous: agentProviders[agentId]?.defaultSelection, choice: choice,
      replacing: prior
    ) { [weak self] in
      self?.agentProviderWrites += 1
      self?.agentProviders[agentId] = $0
    }
  }

  /// Current mutation version of `sessionId`'s summary, used to guard snapshot reconciliation.
  func summaryVersion(for sessionId: String) -> Int {
    max(summaryBaselineSeq, summaryMutationById[sessionId] ?? 0)
  }

  /// Reconciles the cached summary for `view.id` from a freshly opened live snapshot when no newer
  /// summary event touched that session while loading.
  func reconcileSessionSummary(from view: SessionView, expectedVersion: Int) {
    guard state == .connected, summaryVersion(for: view.id) == expectedVersion else { return }
    if cache.reconcileSummary(from: view) {
      saveLists()
    }
  }

  /// Resumes and route changes can skip the full list reload.
  private func refreshSidebarPins() {
    let revision = connectionRecovery.pinRevision
    Task { [weak self] in
      guard let self, revision == connectionRecovery.pinRevision,
        let value = try? await client.noProject()
      else { return }
      if connectionRecovery.recordSidebarPins(value.supportsSidebarPins, revision: revision) {
        cache.load(noProject: value)
      }
    }
  }

  private func cancelSessionsRefresh() {
    resetBoardListRetry()
    sessionsRefreshTask?.cancel()
    sessionsRefreshTask = nil
    sessionsRefreshPending = false
    sessionsRefreshForceFull = false
  }

  private func resetBoardListRetry() {
    boardListRetry?.cancel()
    boardListRetry = nil
    boardListRecovery = BoardListRecovery()
  }

  /// An online reset always owns a replacement read. Offline hosts read on connection.
  private func invalidateSessionList() {
    cache.resetSessionsRevision()
    hasLiveSessionSync = false
    note([:], of: [.sessions])
    resetBoardListRetry()
    scheduleSessionsRefresh(forceFull: true)
  }

  /// A screen can take over a tap's claim without the host ever losing its last screen.
  /// Only a real appearance or Home's Retry can start another round after exhaustion.
  func retryMissingSessionList(manual: Bool = false) {
    guard state.isConnected, app?.foreground != false, gaps[.sessions] != nil,
      reloadTask == nil, sessionsRefreshTask == nil, manual || boardListRetry == nil
    else { return }
    resetBoardListRetry()
    scheduleSessionsRefresh(forceFull: true)
  }

  private func updateBoardListRetry() {
    let visible = state == .connected && app?.foreground != false && !screens.sessionIds.isEmpty
    let missing = !boardListReady || gaps[.sessions] != nil
    if !visible || !missing {
      boardListRetry?.cancel()
      boardListRetry = nil
    }
    let busy = sessionsRefreshTask != nil || reloadTask != nil || boardListRetry != nil
    guard let delay = boardListRecovery.nextRead(visible: visible, missing: missing, busy: busy) else { return }
    if delay == .zero {
      scheduleSessionsRefresh(forceFull: true)
      return
    }
    boardListRetry = Task { [weak self] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled, let self else { return }
      self.boardListRetry = nil
      guard self.sessionsRefreshTask == nil, self.reloadTask == nil, !self.screens.sessionIds.isEmpty,
        !self.boardListReady || self.gaps[.sessions] != nil
      else { return }
      self.scheduleSessionsRefresh(forceFull: true)
    }
  }

  /// Schedules a coalesced `sessions.list` sync (delta when supported, or full after a global
  /// `resync`), deferring cleanly while a full `reload()` is in flight.
  private func scheduleSessionsRefresh(forceFull: Bool) {
    guard state == .connected else { return }
    if forceFull { sessionsRefreshForceFull = true }
    if reloadTask != nil || sessionsRefreshTask != nil {
      sessionsRefreshPending = true
      return
    }
    sessionsRefreshTask = Task { [weak self] in
      guard let self else { return }
      while !Task.isCancelled, self.state == .connected {
        await self.refreshSessionsOnce()
        guard self.sessionsRefreshPending else { break }
      }
      guard !Task.isCancelled else { return }
      self.sessionsRefreshTask = nil
      self.updateBoardListRetry()
    }
    updateBoardListRetry()
  }

  /// Both readers consume everything requested before they start. An invalidation
  /// during the await supersedes this token and queues one more full read.
  private func beginSessionsSync() -> SessionsSyncToken {
    let forceFull = sessionsRefreshForceFull || !hasLiveSessionSync
    sessionsRefreshPending = false
    sessionsRefreshForceFull = false
    return cache.beginSessionsSync(supportsDelta: features.contains(sessionListDeltaFeature), forceFull: forceFull)
  }

  private func applySessionList(_ sync: SessionListSync, token: SessionsSyncToken, clearPrepared: Bool) -> Bool {
    let before = cache.summaries
    guard cache.finishSessionsSync(token, sync: sync, clearPrepared: clearPrepared) else { return false }
    hasLiveSessionSync = sync.failure == nil && cache.boardListReady
    if hasLiveSessionSync {
      note([:], of: [.sessions])
    } else {
      note([.sessions: sync.failure == nil ? .whole : .part], of: [.sessions])
    }
    let removed = sync.explicitlyRemovedSessionIds
    let deleted = removed.union(cache.deletedSessions(since: before))
    if !deleted.isEmpty { deletedSessions.formUnion(deleted) }
    discardDrafts(of: removed)
    forgetPictures(of: deleted, explicitlyRemoved: removed)
    if sync.runState {
      reportsRunState = true
    } else if sync.delta?.full != false {
      reportsRunState = false
    }
    return true
  }

  private func refreshSessionsOnce() async {
    let syncToken = beginSessionsSync()
    do {
      let synced = try await client.sessionsSync(since: syncToken.since)
      guard !Task.isCancelled, state == .connected else {
        cache.cancelSessionsSync(syncToken)
        return
      }
      let before = cache.summaries
      if applySessionList(synced, token: syncToken, clearPrepared: false) {
        if hasLiveSessionSync { cachedAt = nil }
        saveLists()
        deleteSavedThreads(of: cache.deletedSessions(since: before))
        readAhead?.synced()
      }
    } catch {
      guard state.isConnected, cache.cancelSessionsSync(syncToken, error: error), !Task.isCancelled,
        !(error is CancellationError), (error as? HostRequestError)?.isConnectionLost != true,
        !boardListReady || gaps[.sessions] != nil
      else { return }
      hasLiveSessionSync = false
      note([.sessions: .whole], of: [.sessions])
    }
  }

  /// Reads the lists for `generation`, cancelling any superseded reload first. In place is on the
  /// connection there is, whose open sessions go on as they are.
  private func startReload(generation: Int, inPlace: Bool = false) {
    cancelSessionsRefresh()
    reloadTask?.cancel()
    secondaryReloadTask?.cancel()
    secondaryReloadTask = nil
    readingLists = true
    // Now, not in the task: the connection's first events may be right behind it.
    app?.agentInbox.beginFullReload(on: self)
    cache.sessionsAsked()
    reloadTask = Task { [weak self] in
      guard let self else { return }
      if inPlace {
        await self.readLists(generation: generation, inPlace: true)
      } else {
        // Let a visible thread start downloading first, without tying list recovery to a stalled open.
        let delay = Task { try? await Task.sleep(for: .milliseconds(150)) }
        let screensBack = Task {
          defer { delay.cancel() }
          await self.reopenScreens(generation: generation)
        }
        await withTaskCancellationHandler {
          if !self.screens.sessionIds.isEmpty { _ = await delay.value }
          if !Task.isCancelled, self.connectionRecovery.isCurrentReload(generation) {
            await self.readLists(generation: generation, inPlace: false)
          }
          await screensBack.value
        } onCancel: {
          delay.cancel()
          screensBack.cancel()
        }
      }
      guard self.connectionRecovery.reloadGeneration == generation else { return }
      self.reloadTask = nil
      self.readingLists = false
      self.refreshBotsAfterWelcome()
      if self.sessionsRefreshPending, self.state == .connected {
        self.scheduleSessionsRefresh(forceFull: self.sessionsRefreshForceFull)
      } else {
        self.updateBoardListRetry()
      }
    }
    updateBoardListRetry()
  }

  /// Reads Home-critical lists concurrently in a single round, publishes them in one coalesced
  /// batch so Home becomes fresh immediately, and then fetches secondary non-Home RPCs (Inbox,
  /// Settings, Providers, Remote status, Remote Desktop) in the background.
  private func readLists(generation: Int, inPlace: Bool) async {
    defer {
      if connectionRecovery.isCurrentReload(generation), !cache.botListReadDue { botListFailed = !botsLoadedLive }
    }
    let wasFresh = loaded && cachedAt == nil
    let syncToken = beginSessionsSync()
    var accountsAt = cache.accountRevision
    var accountConnection = welcomeGeneration
    var botsConnection = welcomeGeneration
    var botsAskedAt = cache.botChatsTaken
    let tasksAskEpoch = cache.listAsked(.tasks, reset: !inPlace)
    var botsAskEpoch = cache.listAsked(.bots, reset: false)
    let pinRevision = connectionRecovery.pinRevision
    var tasksAnswered = false
    var botsAnswered = false
    defer {
      if !tasksAnswered { cache.listFailed(.tasks, epoch: tasksAskEpoch) }
      if !botsAnswered { cache.listFailed(.bots, epoch: botsAskEpoch) }
    }

    // Phase 1: Issue all Home-critical list RPCs concurrently in one round.
    async let listsRead = client.lists(since: syncToken.since)
    async let workRead = client.work()
    async let noProjectRead = try? client.noProject()
    var (lists, work, noProject) = await (listsRead, workRead, noProjectRead)
    guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else {
      cache.cancelSessionsSync(syncToken)
      return
    }

    // A quiet resume changes the welcome without starting a new reload. Keep the other
    // replies and catch up once per outstanding read, even if several welcomes arrived.
    while accountConnection != welcomeGeneration {
      accountConnection = welcomeGeneration
      accountsAt = cache.accountRevision
      lists.agents = await client.agentListResult()
      guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else {
        cache.cancelSessionsSync(syncToken)
        return
      }
    }

    let acceptedNoProject =
      if let noProject {
        connectionRecovery.recordSidebarPins(noProject.supportsSidebarPins, revision: pinRevision)
      } else {
        false
      }
    var loadedBotGroups: BotGroupsState?
    var botGroupsRevision: Int?
    if supportsSidebarPins {
      let groupsRevision = connectionRecovery.pinRevision
      botGroupsRevision = groupsRevision
      loadedBotGroups = try? await client.botGroups()
      guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else {
        cache.cancelSessionsSync(syncToken)
        return
      }
    }

    // A welcome can also arrive while waiting for Bot pins. End the old event buffer
    // before asking again, without dropping events for any overlapping refresh.
    while botsConnection != welcomeGeneration {
      cache.listFailed(.bots, epoch: botsAskEpoch)
      botsConnection = welcomeGeneration
      botsAskedAt = cache.botChatsTaken
      botsAskEpoch = cache.listAsked(.bots, reset: false)
      work.bots = await client.botListResult()
      guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else {
        cache.cancelSessionsSync(syncToken)
        return
      }
    }

    var sessionsRead = false
    var deletedSessions: Set<String> = []
    var sessionsFailedWhole = false

    // Apply all Phase 1 list updates in one batched publish so HomeTree builds once per connect.
    batchCache {
      // The host drops a connection's prepared session with the connection.
      if !inPlace {
        cache.dropPrepared()
        hasLiveBotsSync = false
      }
      let beforeSessions = cache.summaries
      if case .success(let sessions) = lists.sessions {
        sessionsRead = applySessionList(sessions, token: syncToken, clearPrepared: !inPlace)
        if sessionsRead { deletedSessions = cache.deletedSessions(since: beforeSessions) }
      } else if case .failure(let error) = lists.sessions,
        cache.cancelSessionsSync(syncToken, error: lists.isInterrupted ? nil : error), !lists.isInterrupted
      {
        hasLiveSessionSync = false
        sessionsFailedWhole = true
      }
      var metadataLists = lists
      metadataLists.sessions = .failure(CancellationError())
      // Apply agents separately so a rejected or partial list cannot certify a single account.
      metadataLists.agents = .failure(CancellationError())
      cache.load(metadataLists)
      if case .success(let items) = lists.agents {
        let current = items.filled { id in cache.agents.first { $0.id == id } }
        if cache.loadAgents(current, askedAt: accountsAt) { hasCompleteAgentList = items.failure == nil }
      } else {
        hasCompleteAgentList = false
      }

      if !lists.isInterrupted {
        if case .success(let tasks) = work.tasks {
          tasksAnswered = true
          let beforeTasks = cache.summaries
          cache.load(tasks: tasks)
          let deletedByTasks = genUiDrafts.removeTaskStepSessionsDeleted(
            in: cache, since: beforeTasks, hostId: id)
          client.pictures.forget(sessions: deletedByTasks)
          deletedSessions.formUnion(deletedByTasks)
        }
        if let noProject, acceptedNoProject {
          cache.load(noProject: noProject)
        }
        if let loadedBotGroups, botGroupsRevision == connectionRecovery.pinRevision {
          cache.load(botPins: loadedBotGroups.pins)
        }
        if case .success(let bots) = work.bots, bots.hasSnapshot, cache.isPendingList(.bots, epoch: botsAskEpoch) {
          botsAnswered = true
          cache.load(bots: bots, askedAt: botsAskedAt)
          hasLiveBotsSync = true
        } else {
          hasLiveBotsSync = false
        }
      }
    }

    if sessionsFailedWhole {
      note([.sessions: .whole], of: [.sessions])
    }
    // Read again once the connection is back.
    guard !lists.isInterrupted else { return }
    note(lists.gaps, of: [.projects, .agents, .agentOptions])
    guard !work.isInterrupted else { return }
    note(work.gaps, of: [.tasks, .bots])
    if botsAnswered {
      reconcileBotShares()
      app?.botChatOrders.pruneBots(hostId: id, keeping: Set(bots.map(\.id)))
    }
    if gaps.isEmpty {
      connectionRecovery.reloadSucceeded(generation: generation)
    } else {
      connectionRecovery.reloadFailed(generation: generation)
    }
    // Sessions that did not come are still the ones saved or last live, with their time.
    if sessionsRead { cachedAt = nil }
    listsDropped = false
    if !wasFresh && loaded && cachedAt == nil {
      HomeBoard.refreshNow()
    }
    saveLists()
    deleteSavedThreads(of: deletedSessions)
    readAhead?.synced()
    if case .success = work.bots { settleBotOrder() }
    app?.flushOfflineBotShares(for: id)
    readClock()

    // Phase 2: Fetch non-Home secondary state concurrently in the background without holding up Home.
    startSecondaryReload(generation: generation)
  }

  private func startSecondaryReload(generation: Int) {
    secondaryReloadTask?.cancel()
    secondaryReloadTask = Task { [weak self] in
      await self?.readSecondaryLists(generation: generation)
    }
  }

  /// Fetches non-Home host metadata (Agent Inbox, host settings, Bot targets, model providers,
  /// remote access status, and remote desktop status) after Home-critical lists have settled.
  private func readSecondaryLists(generation: Int) async {
    guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else { return }
    let settingsAskedAt = settingsRevision
    let providerWrites = agentProviderWrites
    async let targetsList = try? client.botTargets()
    async let hostSettings = client.sessionSettingsRead()
    async let inboxList: Void = refreshOverviewMessages()
    async let providersList = try? client.listProviders()
    async let agentProvidersMap = try? client.listAllAgentProviders()
    async let remoteStatusRead = try? client.remoteStatus()
    async let rdStatusTask: Void = refreshRemoteDesktopStatus()
    let (targets, settings, _, loadedProviders, loadedAgentProviders, remoteStatus, _) = await (
      targetsList, hostSettings, inboxList, providersList, agentProvidersMap, remoteStatusRead, rdStatusTask
    )
    guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else { return }
    if let targets { botTargets = targets }
    if settingsAskedAt == settingsRevision {
      if let full = settings.snapshot?.settings {
        acceptSettings(full)
      } else {
        accountSettings.accept(nil, unsupported: settings.unsupported)
        if needsSessionAccountPick { readResumedSettings() }
        if let settings = settings.snapshot {
          setCloudEnabled(settings.cloudEnabled)
          agentOrder = settings.agentOrder
        }
      }
    }
    if let loadedProviders { providers = balanceFailures.applying(to: loadedProviders, replacing: providers) }
    if let loadedAgentProviders { acceptAgentProviders(loadedAgentProviders, since: providerWrites) }
    if let remoteStatus { applyRemoteStatus(remoteStatus) }
    connectionRecovery.secondaryReloadSucceeded(generation: generation)
    if connectionRecovery.reloadGeneration == generation {
      secondaryReloadTask = nil
    }
  }

  /// What a read of the `lists` left missing, in place of what was missing of them.
  private func note(_ found: [HostList: HostListGap], of lists: [HostList]) {
    var next = gaps
    for list in lists { next[list] = found[list] }
    if gaps != next { gaps = next }
  }

  /// Each session on screen is watched and read again, all in one round trip, the host hears which
  /// are in front, and each catches up on what it missed meanwhile.
  private func reopenScreens(generation: Int) async {
    guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else { return }
    let visible = screens.sessionIds
    for (id, model) in sessionModels where !visible.contains(id) {
      model.unwatched()
    }
    let reopening = visible.compactMap { sessionModels[$0] }
    for model in reopening { model.reconnecting() }
    let snapshots = await screens.reconnected()
    guard !Task.isCancelled, connectionRecovery.isCurrentReload(generation) else { return }
    let tasks = reopening.map { model in
      let snapshot = snapshots[model.id]
      return Task { await model.reopened(snapshot) }
    }
    for task in tasks { await task.value }
  }
}

extension HostModel: ThreadReadAheadSource {
  var isInFront: Bool { app?.isInFront ?? false }
  /// On any computer: they share this device's network.
  var isAwaited: Bool { app?.allHosts.contains { $0.asking.isAwaited } ?? false }
  var network: ThreadReadAhead.Network? { app?.networkCost }
  func follows(_ sessionId: String) -> Bool { screens.isOnScreen(sessionId) || screens.isWatched(sessionId) }
  /// Going back to one left before draws the thread in memory first, which is now the older one.
  func didReadAhead(_ sessionId: String) {
    if !follows(sessionId) { sessionModels[sessionId]?.releaseThread() }
  }
}

extension ClosingReason {
  /// What the device shows for the reason, with what to do next.
  var notice: String {
    switch self {
    case .updateClient: String(localized: "Update this app to connect")
    case .updateHost: String(localized: "Update Kettu on this computer to connect")
    case .invalid: String(localized: "This computer ended the connection")
    case .removed: String(localized: "This device was removed from this computer")
    case .rejected: String(localized: "This computer didn't add this device")
    case .remoteOff: String(localized: "Remote access is off on this computer")
    case .stopping: String(localized: "Kettu is quitting or restarting on this computer")
    case .unavailable: String(localized: "This computer can't run sessions right now")
    case .otherAccount:
      String(localized: "This computer belongs to another Kettu account. Sign in with that account to use it.")
    }
  }
}

extension HostModel {
  func refreshOverviewMessages() async {
    await app?.agentInbox.refresh(hosts: [self])
  }
}
