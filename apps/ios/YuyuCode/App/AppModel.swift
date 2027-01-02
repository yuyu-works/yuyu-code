import Network
import Observation
import SwiftUI
import UIKit
import WidgetKit
import YuyuKit
import YuyuP2P
import os

/// A session on one of the hosts, as the list and the navigation name it.
nonisolated struct SessionRef: Hashable, Codable {
  var hostId: String
  var sessionId: String
}

/// A paired desktop host opened in the full-screen Remote Desktop viewer.
struct RemoteDesktopTarget: Identifiable, Hashable {
  var hostId: String
  var id: String { hostId }
}

/// A workflow task on one of the hosts, as the navigation names it.
struct TaskRef: Hashable, Codable {
  var hostId: String
  var taskId: String
}

@Observable
final class AppModel {
  enum Phase { case welcome, main }

  /// App-wide shared domain state and services owned once across all iPadOS/iOS window scenes.
  /// Per-window navigation, layout mode, and modal presentation state live directly on each
  /// scene's `AppModel` instance so side-by-side iPad windows navigate independently.
  @Observable
  fileprivate final class SharedCore {
    var phase: Phase = .welcome
    var allHosts: [HostModel] = []
    var botChatGone: BotChatGone?
    var language = AppLanguage.stored(in: .standard, domain: Bundle.main.bundleIdentifier ?? "") {
      didSet {
        language.store(in: .standard)
        if !isSample { language.storeShared() }
      }
    }
    var languageRevision = 0
    var hostFilter: String? {
      didSet {
        guard !isSample else { return }
        defaults.set(hostFilter, forKey: activeInstance.storageScope.hostFilterDefaultsKey)
      }
    }
    var hostOrder: [String] = [] {
      didSet {
        guard !isSample else { return }
        defaults.set(hostOrder, forKey: activeInstance.storageScope.hostOrderDefaultsKey)
      }
    }
    var homeProjectLayout: HomeProjectLayout =
      UserDefaults.standard.string(forKey: HomeDisplayStorageKeys.projectLayout)
      .flatMap(HomeProjectLayout.init(rawValue:)) ?? .computer
    {
      didSet { defaults.set(homeProjectLayout.rawValue, forKey: HomeDisplayStorageKeys.projectLayout) }
    }
    var homeProjectSort: HomeProjectSort =
      UserDefaults.standard.string(forKey: HomeDisplayStorageKeys.projectSort)
      .flatMap(HomeProjectSort.init(rawValue:)) ?? .custom
    {
      didSet { defaults.set(homeProjectSort.rawValue, forKey: HomeDisplayStorageKeys.projectSort) }
    }
    var homeShowEmptyProjects: Bool =
      UserDefaults.standard.object(forKey: HomeDisplayStorageKeys.showEmptyProjects) as? Bool ?? true
    {
      didSet { defaults.set(homeShowEmptyProjects, forKey: HomeDisplayStorageKeys.showEmptyProjects) }
    }
    var online = true
    var homeFlatProjectOrder: [String] =
      UserDefaults.standard.stringArray(forKey: HomeDisplayStorageKeys.flatProjectOrder) ?? []
    {
      didSet { defaults.set(homeFlatProjectOrder, forKey: HomeDisplayStorageKeys.flatProjectOrder) }
    }
    var homePinnedProjectOrder: [String] =
      UserDefaults.standard.stringArray(forKey: "homePinnedProjectOrder") ?? []
    {
      didSet { defaults.set(homePinnedProjectOrder, forKey: "homePinnedProjectOrder") }
    }
    let folds = HomeFolds()
    let botChatOrders = BotChatOrderStore()
    var addedComputers = 0
    var sample: AppModel?
    let isSample: Bool
    var pairingLinks: PairingLinks
    let lock = AppLock()
    @ObservationIgnored let instanceStore: InstanceStore
    var companyServersEnabled = YuyuBrand.TEAM_INSTANCES
    var activeInstance: ServerInstance
    var instances: [ServerInstance]
    var instancePolicy: InstancePolicy
    let companyWatch = CompanyServerWatch()
    let teams = TeamsModel()
    var ownComputers: [KnownHost] = []
    var ownComputersOpened = true
    var offline = false
    var account: AccountModel
    let overview = OverviewReads()
    var requests = RequestStore()
    let agentInbox = AgentInboxStore()
    @ObservationIgnored let genUiDrafts = GenUiDraftStore()
    let star = StarPrompt()
    let pairingRequests = PairingRequests()
    let fleetUpdates = FleetUpdateModel()
    var pendingOfflineBotShares: [PendingShare] = []
    @ObservationIgnored var botShareToastId: UUID?
    @ObservationIgnored var waitingForNewSession = false
    @ObservationIgnored var inFlightBotShareIds: Set<UUID> = []
    @ObservationIgnored var scheduledBotShareIds: Set<UUID> = []
    @ObservationIgnored var unannouncedBotShareIds: Set<UUID> = []
    @ObservationIgnored var cancelledBotShareIds: Set<UUID> = []
    @ObservationIgnored var botShareBatch = UUID()
    @ObservationIgnored let botShareSerialQueue = PendingShareHostSerialQueue()
    var needsLocalNetworkNote = false
    var chosenDeviceName = UserDefaults.standard.string(forKey: "deviceName") {
      didSet { defaults.set(chosenDeviceName, forKey: "deviceName") }
    }
    var ownRelayDiscoveries: [OwnRelayDiscoverySummary] = []
    var ownRelayDiscoveryRevision = 0
    var localMode = UserDefaults.standard.bool(forKey: "localMode") {
      didSet {
        defaults.set(localMode, forKey: "localMode")
        rootApp?.applyInstancePolicy()
        NotificationsModel.shared.syncAll()
      }
    }
    @ObservationIgnored let defaults = UserDefaults.standard
    var knownHosts: KnownHostStore
    var pairingSaveFailed = false
    @ObservationIgnored var ownRelayDiscoveryStore: OwnRelayDiscoveryStore
    @ObservationIgnored let deviceKeys = DeviceKeyStore.shared
    @ObservationIgnored var peerSystem: LibDataChannelPeerSystem?
    @ObservationIgnored var deviceCache: DeviceCache
    @ObservationIgnored var receivingShares = false
    @ObservationIgnored var receivesSharesAgain = false
    @ObservationIgnored let companyReads = CompanyDiscoveryOrder()
    @ObservationIgnored let voiceInputs = NSHashTable<VoiceInputController>.weakObjects()
    @ObservationIgnored let outgoingDrafts = NSMapTable<NSURL, DraftStore>.strongToWeakObjects()
    var interruptedVoiceRevision = 0
    var newSessionOwner = DraftStore.NewSessionOwner(nil)
    @ObservationIgnored var draftStore: DraftStore
    @ObservationIgnored var followAccountTask: Task<Void, Never>?
    @ObservationIgnored var policyExpiry: Task<Void, Never>?
    @ObservationIgnored var openedShareIds: Set<UUID> = []
    @ObservationIgnored var hasDeferredBotShares = false
    var sharedInboxRevision = 0
    @ObservationIgnored var emptyBotShares: [EmptyBotDraft] = []
    @ObservationIgnored let network = NWPathMonitor()
    @ObservationIgnored var lastNetwork: [String]?
    var networkChanges = 0
    @ObservationIgnored var cellularOnly = false
    var networkCost: ThreadReadAhead.Network?
    @ObservationIgnored var foreground = false
    @ObservationIgnored var backgroundTask = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored let launchDeferral = LaunchDeferral()

    init(sample: Bool = false) {
      isSample = sample
      let services = CloudServices.current
      let store =
        sample
        ? InstanceStore(
          file: FileManager.default.temporaryDirectory.appending(
            path: "yuyu-sample-instances-\(UUID().uuidString).json"),
          officialOrigin: services.account.absoluteString,
          managedConfig: { nil })
        : InstanceStore(officialOrigin: services.account.absoluteString)
      let teamEnabled = YuyuBrand.TEAM_INSTANCES
      if !sample, teamEnabled { store.retryCompanyRemovals() }
      let active =
        teamEnabled
        ? store.activeInstance
        : ServerInstance.official(origin: services.account.absoluteString)
      let visibleInstances = teamEnabled ? store.instances : [active]
      let policy = AppModel.policy(of: active, in: store)
      let scope = active.storageScope
      if !sample, active.isPrivate {
        try? scope.ensurePrivateDirectories()
      }
      if !sample, teamEnabled { AppModel.forgetSignIns(butTo: active, in: store) }

      self.instanceStore = store
      self.companyServersEnabled = teamEnabled
      self.activeInstance = active
      self.instances = visibleInstances
      self.instancePolicy = policy()
      self.knownHosts = KnownHostStore(file: scope.knownHostsFile())
      self.ownRelayDiscoveryStore = OwnRelayDiscoveryStore(namespace: scope.ownRelayKeychainNamespace)
      let cache = DeviceCache(folder: scope.deviceCacheFolder())
      self.deviceCache = cache
      self.hostOrder =
        sample ? [] : (UserDefaults.standard.stringArray(forKey: scope.hostOrderDefaultsKey) ?? [])
      let accountModel = AccountModel(
        services: services,
        instance: active,
        policy: policy,
        managedLockedSHA256: teamEnabled ? store.managedConfig?.lockedCertificateSHA256 : nil,
        sample: sample)
      self.account = accountModel
      let drafts = DraftStore(
        folder: scope.draftsFolder(), voiceAccount: sample ? nil : accountModel.signedInId.read)
      self.draftStore = drafts
      if teamEnabled && !sample { store.trackWrites(for: active, cache: cache, drafts: drafts) }
      self.pairingLinks = PairingLinks(
        isLocked: { [lock] in lock.locked }, account: { [accountModel] in accountModel.pairingAccount },
        mainRelay: services.relay, defaults: defaults)
    }

    struct WindowEntry {
      let id: UUID
      weak var model: AppModel?
    }

    @ObservationIgnored weak var rootApp: AppModel?
    @ObservationIgnored var windows: [WindowEntry] = []
    @ObservationIgnored var foregroundWindowIds: Set<UUID> = []
    @ObservationIgnored var activeSceneIds: Set<UUID> = []
    var activeWindowId: UUID?
    @ObservationIgnored var hasAdoptedInitialNavigation = false

    func registerWindow(_ window: AppModel) {
      windows.removeAll { $0.model == nil || $0.id == window.windowId }
      windows.append(WindowEntry(id: window.windowId, model: window))
      if activeWindowId == nil {
        activeWindowId = window.windowId
      }
    }

    func unregisterWindow(_ id: UUID) {
      windows.removeAll { $0.model == nil || $0.id == id }
      foregroundWindowIds.remove(id)
      activeSceneIds.remove(id)
      if activeWindowId == id {
        activeWindowId =
          windows.last(where: { foregroundWindowIds.contains($0.id) })?.id
          ?? windows.last?.id
      }
    }

    var liveWindows: [AppModel] {
      windows.compactMap(\.model)
    }

    var allModels: [AppModel] {
      if let rootApp { return liveWindows + [rootApp] }
      return liveWindows
    }

    var preferredNavigationWindow: AppModel? {
      let live = liveWindows
      guard !live.isEmpty else { return nil }
      if let activeId = activeWindowId,
        let active = live.first(where: { $0.windowId == activeId }),
        foregroundWindowIds.contains(activeId) || foregroundWindowIds.isEmpty
      {
        return active
      }
      if let fg = live.last(where: { foregroundWindowIds.contains($0.windowId) }) {
        return fg
      }
      if let activeId = activeWindowId,
        let active = live.first(where: { $0.windowId == activeId })
      {
        return active
      }
      return live.last
    }
  }

  /// Stable identifier for this window scene's `AppModel`, used to scope multi-window notifications.
  @ObservationIgnored let windowId = UUID()
  @ObservationIgnored private let core: SharedCore
  /// True only for the single process-level backing `AppModel` created by `YuyuCodeApp`; false for
  /// every per-window scene `AppModel(sharing:)`.
  @ObservationIgnored private let isRootBacking: Bool
  @ObservationIgnored private weak var attachedWindow: UIWindow?

  /// Host models belong to the app backing all windows, including after the first window closes.
  func sharesCore(with other: AppModel?) -> Bool { core === other?.core }

  /// Resolves which `AppModel` owns navigation mutations: each window owns its own state, while
  /// external calls routed through the process-level backing `AppModel` (notifications, Siri
  /// shortcuts, benchmarks) target the currently active window once at least one window exists.
  private var navigationTarget: AppModel {
    if isRootBacking, let active = core.preferredNavigationWindow {
      return active
    }
    return self
  }

  // MARK: - Per-window navigation & presentation backing storage

  private var _selection: SessionRef? {
    didSet { if selection != nil { teams.close() } }
  }
  private var _section: AppSection = .home {
    didSet { if section != .home { teams.close() } }
  }
  private var _paths: [AppSection: [AppRoute]] = [:] {
    didSet { if isSample { keepToSample(oldValue) } }
  }
  private struct PendingMissingHost {
    let hostId: String
    let retry: (AppModel) -> Void
  }

  @ObservationIgnored private var _artifactLink: Task<Void, Never>?
  @ObservationIgnored private var _pendingMissingHost: PendingMissingHost?
  private var _botChatAsked: BotChatAsked?
  private var _pendingExternalBackfill: PendingExternalBackfill?
  @ObservationIgnored private var _listActs = false
  private var _selectingSessions = false
  private var _cleaningBots = false
  private var _homeOnly = HomeOnly.all
  private var _showHomeActivity = false
  private var _addingProject: AddProjectTarget?
  private var _newSessionDraftSlot = 0
  private var _newSession: NewSessionTarget? {
    didSet { if isSample && newSession != nil { turnDown { newSession = nil } } }
  }
  private var _regular = false
  private var _youInList = false
  private var _splitShowsTabRoot = false
  private var _youAsks = 0
  private var _usesSplitSelection = false
  private var _pairing: PairingStart? {
    didSet { if isSample && pairing != nil { leaveSample?(.addComputer) } }
  }
  let shortcutWindow = RemoteDesktopShortcutStore.Window()
  private var _remoteDesktop: RemoteDesktopTarget? {
    didSet { if isSample && remoteDesktop != nil { turnDown { remoteDesktop = nil } } }
  }
  private var _openedPairing: PairingStart?
  private var _marketplaceNotice: String?
  private var _welcomeListing: MarketplaceLink?
  private var _pickingComputer = false
  private var _requestSheet = false
  private let _overviewStore: OverviewStore
  private var _toast: Toast?
  private var _pinning: PinPickerTarget?
  @ObservationIgnored private var _homeOnScreen = false
  @ObservationIgnored private var _homeVisibleAnchors: Set<String> = []
  private var _shared: SharedDestination?

  private(set) var phase: Phase {
    get { core.phase }
    set { core.phase = newValue }
  }
  /// Every host this device knows, those of another account than the one signed in now included.
  private(set) var allHosts: [HostModel] {
    get { core.allHosts }
    set { core.allHosts = newValue }
  }
  /// 当前账号可见的主机列表，按本机自定义主机顺序排列（联动首页、顶栏电脑选择器与电脑列表）。
  var hosts: [HostModel] {
    let signedIn = account.account?.profile.id
    let visible = allHosts.filter { !$0.belongsElsewhere(signedIn: signedIn) }
    return HomeSequenceOrder.ordered(visible, savedOrder: hostOrder, id: \.id)
  }
  /// The hosts kept for another account, folded into one line of Computers.
  var otherAccountHosts: [HostModel] {
    let signedIn = account.account?.profile.id
    return allHosts.filter { $0.belongsElsewhere(signedIn: signedIn) }
  }
  /// The session open beside the list on iPad.
  var selection: SessionRef? {
    get { navigationTarget._selection }
    set { navigationTarget._selection = newValue }
  }
  /// The section in front: the iPhone's tab, the iPad sidebar's choice.
  var section: AppSection {
    get { navigationTarget._section }
    set { navigationTarget._section = newValue }
  }
  /// 每个 Tab 导航栈当前压入的路由序列（iPhone 按 Tab 分栈，iPad 详情列统一使用 `.sessions`）。
  var paths: [AppSection: [AppRoute]] {
    get { navigationTarget._paths }
    set { navigationTarget._paths = newValue }
  }
  /// The artifact link that still waits for its computer. What is opened from outside after it wins over it.
  private var artifactLink: Task<Void, Never>? {
    get { navigationTarget._artifactLink }
    set { navigationTarget._artifactLink = newValue }
  }
  private var pendingMissingHost: PendingMissingHost? {
    get { navigationTarget._pendingMissingHost }
    set { navigationTarget._pendingMissingHost = newValue }
  }
  /// The Bot chat last archived or deleted from its row on Home, for a page that shows it.
  var botChatGone: BotChatGone? {
    get { core.botChatGone }
    set { core.botChatGone = newValue }
  }
  var botChatAsked: BotChatAsked? {
    get { navigationTarget._botChatAsked }
    set { navigationTarget._botChatAsked = newValue }
  }
  /// 冷启动外部入口因缺少本地缓存而暂以单层打开的会话标记，待拉回归属信息后静默补入父级页。
  private var pendingExternalBackfill: PendingExternalBackfill? {
    get { navigationTarget._pendingExternalBackfill }
    set { navigationTarget._pendingExternalBackfill = newValue }
  }

  /// 判断指定会话当前是否正等待冷启动异步补栈，避免常规会话订阅无关列表状态。
  func hasPendingExternalBackfill(hostId: String, sessionId: String) -> Bool {
    pendingExternalBackfill?.hostId == hostId && pendingExternalBackfill?.sessionId == sessionId
  }
  /// The language chosen for Kettu, which the whole interface is drawn again in when it changes.
  var language: AppLanguage {
    get { core.language }
    set { core.language = newValue }
  }
  /// The language currently shown on screen, following the example's choice while Example mode is active.
  var effectiveLanguage: AppLanguage { sample?.language ?? language }
  /// Incremented after `ShownLanguage.show(_:)` completes so `AppGroupSync` rewrites pre-rendered
  /// widget strings in the new language without racing the fade animation.
  private(set) var languageRevision: Int {
    get { core.languageRevision }
    set { core.languageRevision = newValue }
  }
  /// The computer the tabs' lists are filtered to; nil, the default, shows every computer. Kept
  /// per server instance across launches.
  var hostFilter: String? {
    get { core.hostFilter }
    set { core.hostFilter = newValue }
  }
  /// 本机保存的主机自定义顺序（仅影响当前实例下的展示顺序，不回写远端主机）。
  var hostOrder: [String] {
    get { core.hostOrder }
    set { core.hostOrder = newValue }
  }
  /// Home lists projects as a tree their sessions open in, so a session opened from outside goes
  /// back to Home with its project open rather than to a project's page.
  let homeProjectStyle = HomeProjectStyle.tree
  /// 首页项目布局偏好：按电脑分组（默认）或平铺列表。
  var homeProjectLayout: HomeProjectLayout {
    get { core.homeProjectLayout }
    set { core.homeProjectLayout = newValue }
  }
  /// 首页项目排序偏好：自定义拖拽（默认）、最近活跃或按名称。
  var homeProjectSort: HomeProjectSort {
    get { core.homeProjectSort }
    set { core.homeProjectSort = newValue }
  }
  /// 首页是否显示尚无任何会话的空项目（默认开启）。
  var homeShowEmptyProjects: Bool {
    get { core.homeShowEmptyProjects }
    set { core.homeShowEmptyProjects = newValue }
  }
  /// The list beside the page was touched last, so what opens next takes the page's place.
  var listActs: Bool {
    get { navigationTarget._listActs }
    set { navigationTarget._listActs = newValue }
  }
  /// Home's sessions are being chosen, to act on many at once.
  var selectingSessions: Bool {
    get { navigationTarget._selectingSessions }
    set { navigationTarget._selectingSessions = newValue }
  }
  /// The Bots nobody uses are being gone through.
  var cleaningBots: Bool {
    get { navigationTarget._cleaningBots }
    set { navigationTarget._cleaningBots = newValue }
  }
  /// This device has a network at all.
  private(set) var online: Bool {
    get { core.online }
    set { core.online = newValue }
  }
  /// What Home is narrowed to, until Kettu starts again.
  var homeOnly: HomeOnly {
    get { navigationTarget._homeOnly }
    set { navigationTarget._homeOnly = newValue }
  }
  /// Keep the iPad's list choice when the sidebar becomes a drawer or closes.
  var showHomeActivity: Bool {
    get { navigationTarget._showHomeActivity }
    set { navigationTarget._showHomeActivity = newValue }
  }
  /// The computer a project is being opened on, over the page in front.
  var addingProject: AddProjectTarget? {
    get { navigationTarget._addingProject }
    set { navigationTarget._addingProject = newValue }
  }
  /// 平铺模式下本机保存的跨主机项目自定义拖拽顺序（key 为 `hostId/projectPath` 或 `hostId/:none`）。
  var homeFlatProjectOrder: [String] {
    get { core.homeFlatProjectOrder }
    set { core.homeFlatProjectOrder = newValue }
  }
  /// Local drag order for cross-computer projects inside Home's Pinned section (keys are `hostId/projectPath`).
  var homePinnedProjectOrder: [String] {
    get { core.homePinnedProjectOrder }
    set { core.homePinnedProjectOrder = newValue }
  }
  /// Which parents on Home are folded, as the user left them.
  var folds: HomeFolds { core.folds }
  var botChatOrders: BotChatOrderStore { core.botChatOrders }
  /// New session while it is open as the iPad's sheet; the iPhone pushes it as a page.
  var newSession: NewSessionTarget? {
    get { navigationTarget._newSession }
    set { navigationTarget._newSession = newValue }
  }
  /// The first window keeps the existing on-disk draft. Concurrent windows use separate slots.
  var newSessionDraftSlot: Int { navigationTarget._newSessionDraftSlot }
  var newSessionOwner: DraftStore.NewSessionOwner { core.newSessionOwner }
  @ObservationIgnored var newSessionEditor: (id: UUID, save: () -> Void)?

  var hasOpenNewSessionInAnyWindow: Bool {
    core.allModels.contains { window in
      if window._newSession != nil { return true }
      if case .newSession? = window._shared { return true }
      return window._paths.values.contains { path in
        path.contains { if case .newSession = $0 { true } else { false } }
      }
    }
  }

  /// The iPad's layout, where every page is pushed on the detail column.
  private(set) var regular: Bool {
    get { navigationTarget._regular }
    set { navigationTarget._regular = newValue }
  }
  /// You stands in the list's place beside the page, which its rows open.
  var youInList: Bool {
    get { navigationTarget._youInList }
    set { navigationTarget._youInList = newValue }
  }
  /// A tab's root is on screen in the iPad's layout, beside the page or in its place. `SplitMain`
  /// keeps it, since it knows which columns there is room for.
  var splitShowsTabRoot: Bool {
    get { navigationTarget._splitShowsTabRoot }
    set { navigationTarget._splitShowsTabRoot = newValue }
  }
  /// Counts each time You is asked for there, so a list put aside comes back for it.
  private(set) var youAsks: Int {
    get { navigationTarget._youAsks }
    set { navigationTarget._youAsks = newValue }
  }
  /// True when `SplitMain` is wide enough (`>= 820pt`) to dock two columns and present sessions
  /// via `selection` beside the sidebar rather than pushing `.session` onto `paths[.home]`.
  var usesSplitSelection: Bool {
    get { navigationTarget._usesSplitSelection }
    set { navigationTarget._usesSplitSelection = newValue }
  }
  /// The pairing page over the tabs, when it is open.
  var pairing: PairingStart? {
    get { navigationTarget._pairing }
    set { navigationTarget._pairing = newValue }
  }
  /// Counts the computers added, as Done on the page that says so is tapped, so the page the scanner
  /// was opened from can close too.
  var addedComputers: Int {
    get { core.addedComputers }
    set { core.addedComputers = newValue }
  }
  /// The full-screen Remote Desktop viewer over the tabs, when it is open.
  var remoteDesktop: RemoteDesktopTarget? {
    get { navigationTarget._remoteDesktop }
    set { navigationTarget._remoteDesktop = newValue }
  }
  /// The built-in example while it shows in place of the welcome page: a model of its own, so this
  /// one, with what it keeps, syncs and connects to, has no part in it.
  private(set) var sample: AppModel? {
    get { core.sample }
    set { core.sample = newValue }
  }
  /// Whether this is the example's model.
  var isSample: Bool { core.isSample }
  /// Closes the example, from a page of it.
  @ObservationIgnored private(set) var leaveSample: ((SampleExit) -> Void)?
  /// The height of the buttons or the composer under the example's session in front, which its
  /// toast sits above.
  var sampleDockHeight: CGFloat = 0
  /// A pairing link another app opened Kettu with, until the welcome page or the tabs open it.
  var openedPairing: PairingStart? {
    get { navigationTarget._openedPairing }
    set { navigationTarget._openedPairing = newValue }
  }
  var marketplaceNotice: String? {
    get { navigationTarget._marketplaceNotice }
    set { navigationTarget._marketplaceNotice = newValue }
  }
  private var welcomeListing: MarketplaceLink? {
    get { navigationTarget._welcomeListing }
    set { navigationTarget._welcomeListing = newValue }
  }
  private(set) var pairingLinks: PairingLinks {
    get { core.pairingLinks }
    set { core.pairingLinks = newValue }
  }
  /// Face ID before Kettu shows, when the user turned it on.
  var lock: AppLock { core.lock }
  /// Configured server instances (official hosted + added company servers) and active policy.
  var instanceStore: InstanceStore { core.instanceStore }
  var companyReads: CompanyDiscoveryOrder { core.companyReads }

  func beginCompanyRead(_ origin: String) -> CompanyDiscoveryOrder.Request {
    companyReads.begin(origin: origin, owner: activeInstance.origin == origin ? account.pairingAccount : nil)
  }
  /// Feature gate keeping team/company server entry points hidden until enabled.
  var teamInstancesEnabled: Bool {
    companyServersEnabled || teams.hostedVisible
  }

  private(set) var companyServersEnabled: Bool {
    get { core.companyServersEnabled }
    set { core.companyServersEnabled = newValue }
  }
  private(set) var activeInstance: ServerInstance {
    get { core.activeInstance }
    set { core.activeInstance = newValue }
  }
  private(set) var instances: [ServerInstance] {
    get { core.instances }
    set { core.instances = newValue }
  }
  private(set) var instancePolicy: InstancePolicy {
    get { core.instancePolicy }
    set { core.instancePolicy = newValue }
  }
  /// Whether the company server in use answers, with the certificate the user trusted.
  var companyWatch: CompanyServerWatch { core.companyWatch }
  /// The teams on the servers, and the one that shows in place of the computers.
  var teams: TeamsModel { core.teams }
  /// The computer picker, which a notification of one of the user's own computers opens too while a company server
  /// is in use.
  var pickingComputer: Bool {
    get { navigationTarget._pickingComputer }
    set { navigationTarget._pickingComputer = newValue }
  }
  /// The user's own computers while a company server is in use, as they were left on the official service.
  private(set) var ownComputers: [KnownHost] {
    get { core.ownComputers }
    set { core.ownComputers = newValue }
  }
  /// This device has no network at all.
  private(set) var offline: Bool {
    get { core.offline }
    set { core.offline = newValue }
  }
  /// The active instance's account (isolated Keychain and storage per server instance).
  private(set) var account: AccountModel {
    get { core.account }
    set { core.account = newValue }
  }
  /// What the Overview read of its sessions and tasks, kept while it is closed.
  var overview: OverviewReads { core.overview }
  var overviewStore: OverviewStore { navigationTarget._overviewStore }
  /// Non-blocking Agent Inbox messages across all paired computers (`agentInbox.*`).
  var agentInbox: AgentInboxStore { core.agentInbox }
  /// The requests waiting on every computer, which the request bar shows on each tab root.
  /// Both windows see the same requests, pending answers and drafts. Only the presenting
  /// window owns the drawer. The read coordinator stays active while any drawer is visible.
  var requests: RequestStore { core.requests }
  var requestSheet: Bool {
    get { navigationTarget._requestSheet }
    set {
      navigationTarget._requestSheet = newValue
      requests.sheet = core.allModels.contains { $0._requestSheet }
    }
  }
  var genUiDrafts: GenUiDraftStore { core.genUiDrafts }
  /// Starring Kettu on GitHub, and when to ask.
  var star: StarPrompt { core.star }
  /// Requests of the account to join one of these computers, which this iPhone answers too.
  var pairingRequests: PairingRequests { core.pairingRequests }
  /// Coordinates one-click updates across all paired computers from this device.
  var fleetUpdates: FleetUpdateModel { core.fleetUpdates }
  /// The note at the bottom of the screen, such as an archive the user can still undo.
  var toast: Toast? {
    get { navigationTarget._toast }
    set { navigationTarget._toast = newValue }
  }
  /// The item whose pin place picker is open from a swipe or button.
  var pinning: PinPickerTarget? {
    get { navigationTarget._pinning }
    set { navigationTarget._pinning = newValue }
  }
  /// Whether Home's list is currently visible on screen (not covered by a pushed page).
  var homeOnScreen: Bool {
    get { navigationTarget._homeOnScreen }
    set { navigationTarget._homeOnScreen = newValue }
  }
  /// Section headers and project rows currently visible in Home's list, used to decide whether a
  /// pin's new place is out of view and needs a toast with Undo.
  var homeVisibleAnchors: Set<String> {
    get { navigationTarget._homeVisibleAnchors }
    set { navigationTarget._homeVisibleAnchors = newValue }
  }
  /// Where something shared from another app went, for the navigation to open and then clear.
  var shared: SharedDestination? {
    get { navigationTarget._shared }
    set { navigationTarget._shared = newValue }
  }
  /// Bot shares queued locally while their destination computer was offline.
  var pendingOfflineBotShares: [PendingShare] {
    get { core.pendingOfflineBotShares }
    set { core.pendingOfflineBotShares = newValue }
  }
  var botShareToastId: UUID? {
    get { core.botShareToastId }
    set { core.botShareToastId = newValue }
  }
  /// Recheck the inbox after the active New session composer releases its draft.
  var waitingForNewSession: Bool {
    get { core.waitingForNewSession }
    set { core.waitingForNewSession = newValue }
  }
  /// Bot shares actively reading attachments or calling `bots.sendMain`/`bots.sendChat`.
  var inFlightBotShareIds: Set<UUID> {
    get { core.inFlightBotShareIds }
    set { core.inFlightBotShareIds = newValue }
  }
  /// Bot shares currently queued in the per-host serial sender (waiting or in-flight).
  var scheduledBotShareIds: Set<UUID> {
    get { core.scheduledBotShareIds }
    set { core.scheduledBotShareIds = newValue }
  }
  /// Bot shares queued before it was known whether their computer is offline, which the user has not
  /// been told of yet.
  var unannouncedBotShareIds: Set<UUID> {
    get { core.unannouncedBotShareIds }
    set { core.unannouncedBotShareIds = newValue }
  }
  /// Share IDs explicitly cancelled by the user so late callbacks never resurrect them.
  var cancelledBotShareIds: Set<UUID> {
    get { core.cancelledBotShareIds }
    set { core.cancelledBotShareIds = newValue }
  }
  /// Identifies the waiting operations still owned by the serial queues.
  var botShareBatch: UUID {
    get { core.botShareBatch }
    set { core.botShareBatch = newValue }
  }
  /// Per-host FIFO queue serializing offline Bot share deliveries.
  var botShareSerialQueue: PendingShareHostSerialQueue { core.botShareSerialQueue }

  /// The explanation before the first direct connection, which comes before the system's own
  /// local network prompt.
  private(set) var needsLocalNetworkNote: Bool {
    get { core.needsLocalNetworkNote }
    set { core.needsLocalNetworkNote = newValue }
  }
  /// The name chosen in Settings for this device on the hosts it pairs with from now on; nil for
  /// the suggested one.
  var chosenDeviceName: String? {
    get { core.chosenDeviceName }
    set { core.chosenDeviceName = newValue }
  }
  /// Non-sensitive summaries of saved self-hosted relay discovery entries (keys stay isolated in Keychain).
  private(set) var ownRelayDiscoveries: [OwnRelayDiscoverySummary] {
    get { core.ownRelayDiscoveries }
    set { core.ownRelayDiscoveries = newValue }
  }
  /// Primary saved self-hosted discovery summary for compatibility.
  var ownRelayDiscovery: OwnRelayDiscoverySummary? { ownRelayDiscoveries.first }
  /// Revision counter incremented whenever saved self-hosted discovery entries change.
  private(set) var ownRelayDiscoveryRevision: Int {
    get { core.ownRelayDiscoveryRevision }
    set { core.ownRelayDiscoveryRevision = newValue }
  }
  /// Local, chosen in the onboarding: this device goes through none of Kettu's servers, so it
  /// signs in to no account and gives its hosts no push target. Signing in ends it.
  var localMode: Bool {
    get { core.localMode }
    set { core.localMode = newValue }
  }

  private var defaults: UserDefaults { core.defaults }
  private(set) var knownHosts: KnownHostStore {
    get { core.knownHosts }
    set { core.knownHosts = newValue }
  }
  var pairingSaveFailed: Bool {
    get { core.pairingSaveFailed }
    set { core.pairingSaveFailed = newValue }
  }
  var knownHostsIssue: KnownHostStore.Issue? { isSample ? nil : knownHosts.issue }
  private(set) var ownRelayDiscoveryStore: OwnRelayDiscoveryStore {
    get { core.ownRelayDiscoveryStore }
    set { core.ownRelayDiscoveryStore = newValue }
  }
  private var deviceKeys: DeviceKeyStore { core.deviceKeys }
  private var peerSystem: LibDataChannelPeerSystem? {
    get { core.peerSystem }
    set { core.peerSystem = newValue }
  }
  private(set) var deviceCache: DeviceCache {
    get { core.deviceCache }
    set { core.deviceCache = newValue }
  }
  /// A read of what was shared is under way, and whether to read once more after it, for a share that
  /// came meanwhile.
  var receivingShares: Bool {
    get { core.receivingShares }
    set { core.receivingShares = newValue }
  }
  var receivesSharesAgain: Bool {
    get { core.receivesSharesAgain }
    set { core.receivesSharesAgain = newValue }
  }
  private(set) var draftStore: DraftStore {
    get { core.draftStore }
    set { core.draftStore = newValue }
  }
  private var followAccountTask: Task<Void, Never>? {
    get { core.followAccountTask }
    set { core.followAccountTask = newValue }
  }
  var interruptedVoiceRevision: Int {
    get { core.interruptedVoiceRevision }
    set { core.interruptedVoiceRevision = newValue }
  }
  var voiceInputs: NSHashTable<VoiceInputController> { core.voiceInputs }
  private var outgoingDrafts: NSMapTable<NSURL, DraftStore> { core.outgoingDrafts }
  /// Waits for the server's or device management's rules to run out.
  private var policyExpiry: Task<Void, Never>? {
    get { core.policyExpiry }
    set { core.policyExpiry = newValue }
  }
  var openedShareIds: Set<UUID> {
    get { core.openedShareIds }
    set { core.openedShareIds = newValue }
  }
  var hasDeferredBotShares: Bool {
    get { core.hasDeferredBotShares }
    set { core.hasDeferredBotShares = newValue }
  }
  /// Bumped when shares for an empty Bot chat arrive so an open `BotChatView` applies them at once.
  var sharedInboxRevision: Int {
    get { core.sharedInboxRevision }
    set { core.sharedInboxRevision = newValue }
  }
  var emptyBotShares: [EmptyBotDraft] {
    get { core.emptyBotShares }
    set { core.emptyBotShares = newValue }
  }

  func retryDeferredBotShares() {
    guard hasDeferredBotShares else { return }
    hasDeferredBotShares = false
    receiveShares()
  }
  private var network: NWPathMonitor { core.network }
  /// The interfaces and gateways of the last network path, empty while there is none.
  private var lastNetwork: [String]? {
    get { core.lastNetwork }
    set { core.lastNetwork = newValue }
  }
  /// How often this iPhone went on to another network, or off the one it was on.
  private(set) var networkChanges: Int {
    get { core.networkChanges }
    set { core.networkChanges = newValue }
  }
  /// 当前是否仅处于蜂窝移动网络（无 Wi-Fi/有线且无 VPN），用于跳过局域网私有直连地址。
  private var cellularOnly: Bool {
    get { core.cellularOnly }
    set { core.cellularOnly = newValue }
  }
  /// Sample the live path at video open and again when its acknowledgement arrives.
  var desktopVideoNetwork: RemoteDesktopBinarySession.NetworkCost {
    let monitor = core.network
    return {
      let path = monitor.currentPath
      return (path.isExpensive, path.isConstrained)
    }
  }

  /// What the network costs, by which the hosts read sessions ahead; nil until the system says.
  private(set) var networkCost: ThreadReadAhead.Network? {
    get { core.networkCost }
    set { core.networkCost = newValue }
  }
  /// Off until the scene first says the app is in front, so a launch in the background, as for a
  /// push or a notification's action, reaches no host of its own accord.
  private(set) var foreground: Bool {
    get { core.foreground }
    set { core.foreground = newValue }
  }
  /// The time iOS gives the app after it leaves the foreground, held until it runs out or the app is back.
  private var backgroundTask: UIBackgroundTaskIdentifier {
    get { core.backgroundTask }
    set { core.backgroundTask = newValue }
  }
  /// Visible `SessionScreen` instances ordered by most recent appearance so Live Activities follow
  /// the session the user is viewing when moving to the background.
  @ObservationIgnored private var sessionFocusStack: [(screen: UUID, ref: SessionRef)] = []

  /// The session currently on screen, if any.
  var focusedSession: SessionRef? { navigationTarget.sessionFocusStack.last?.ref }

  /// Records that `screen` is showing `ref` in the window and refreshes the Live Activity immediately.
  func sessionFocused(_ screen: UUID, ref: SessionRef) {
    let before = focusedSession
    sessionFocusStack.removeAll { $0.screen == screen }
    sessionFocusStack.append((screen: screen, ref: ref))
    if focusedSession != before, foreground {
      NotificationsModel.shared.syncLiveActivitiesNow(force: true)
    }
  }

  /// Updates an already-visible `screen` when its session identity changes in place.
  func sessionRefChanged(_ screen: UUID, ref: SessionRef) {
    guard let index = sessionFocusStack.firstIndex(where: { $0.screen == screen }) else { return }
    let before = focusedSession
    sessionFocusStack[index].ref = ref
    if focusedSession != before, foreground {
      NotificationsModel.shared.syncLiveActivitiesNow(force: true)
    }
  }

  /// Removes `screen` from the visible focus stack when it leaves the window.
  func sessionUnfocused(_ screen: UUID) {
    let before = focusedSession
    sessionFocusStack.removeAll { $0.screen == screen }
    if focusedSession != before, foreground {
      NotificationsModel.shared.syncLiveActivitiesNow(force: true)
    }
  }

  /// Defers non-first-frame services until after the first frame commits (with a bounded fallback
  /// timer for background push wakes where no window renders).
  private func scheduleDeferredLaunchWork() {
    let deferral = core.launchDeferral
    deferral.enqueue { [weak self] in
      guard let self else { return }
      Typography.registerDeferredFonts { @MainActor in
        ThemeStore.shared.notifyFontsRegistered()
      }
      ThemeStore.shared.finishDeferredBoot()
      self.deviceCache.removeLegacyUnscopedLists()
      self.loadOwnRelayDiscoveriesAsync()
      NotificationsModel.shared.startDeferredServices()
      CrashReports.shared.start()
      MetricReports.shared.start()
      Task { [weak self] in await self?.syncAppGroup() }
    }
    LaunchSignposts.shared.afterFirstFrame { [weak self] in
      self?.core.launchDeferral.markFirstFrameRendered()
    }
    deferral.armFallback()
  }

  /// Loads saved self-hosted relay discovery summaries off the main thread so Keychain XPC never
  /// blocks the first frame; discards stale results if the store changed or the server switched.
  private func loadOwnRelayDiscoveriesAsync() {
    let store = ownRelayDiscoveryStore
    let instanceId = activeInstance.id
    let revision = ownRelayDiscoveryRevision
    Task.detached(priority: .utility) { [weak self] in
      let loaded = (try? store.list()) ?? []
      await MainActor.run {
        guard let self, self.activeInstance.id == instanceId, self.ownRelayDiscoveryRevision == revision else { return }
        self.ownRelayDiscoveries = loaded
      }
    }
  }

  /// What this device says it is in each hello.
  private var client: ClientInfo {
    ClientInfo(
      version: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0",
      platform: UIDevice.current.canonicalPlatform)
  }

  init(sample: Bool = false) {
    core = SharedCore(sample: sample)
    isRootBacking = true
    _overviewStore = OverviewStore()
    core.rootApp = self
    pairingRequests.app = self
    companyWatch.app = self
    teams.app = self
    agentInbox.app = self
    // The example follows no account, network or notification, and keeps nothing.
    if sample { return }
    peerSystem = LibDataChannelPeerSystem { [weak self] in
      guard let self else { return [] }
      return await self.currentStunServers()
    }
    LegacyDefaults.remove(from: defaults)
    ShownLanguage.show(language.localization)
    language.storeShared()
    if defaults.bool(forKey: "welcomeFinished") { phase = .main }
    readOwnComputers()
    teams.serverChanged()
    startKnownHosts()
    // A launch before the first unlock could not read the known hosts.
    // Nor the sign-in and the settings.
    NotificationCenter.default.addObserver(
      forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.readAgain() }
    }
    followAccount()
    followNetwork()
    NotificationsModel.shared.attach(self)
    applyInstancePolicy()
    followPolicyExpiry()
    scheduleDeferredLaunchWork()
    NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        self?.allHosts.forEach { $0.client.artifactCache.clearMemory() }
        ArtifactThumbnails.shared.trimMemory()
        self?.allHosts.forEach { $0.releaseThreads(all: true) }
        ConversationItem.trimMemory()
        MarkdownText.trimMemory()
        BlockRenderer.shared.trimMemory()
        ProjectIconImageCache.trimMemory()
        MediaLoading.trimMemory()
        SwarmSessionModel.trimMemory()
        DraftAttachmentPreviewRegistry.shared.handleMemoryWarning()
      }
    }
  }

  /// Creates a per-window `AppModel` sharing `root`'s hosts, connections, account, and stores
  /// while keeping navigation stacks, split selection, and modal sheets isolated per scene.
  init(sharing root: AppModel, draftSlot: Int? = nil) {
    core = root.core
    isRootBacking = false
    // Adopt navigation staged at launch only once. Other windows share the send queue, not the UI.
    _overviewStore =
      root.core.hasAdoptedInitialNavigation
      ? OverviewStore(sharing: root._overviewStore) : root._overviewStore
    if !core.hasAdoptedInitialNavigation {
      core.hasAdoptedInitialNavigation = true
      _requestSheet = root._requestSheet
      root._requestSheet = false
      _marketplaceNotice = root._marketplaceNotice
      _welcomeListing = root._welcomeListing
      _pairing = root._pairing
      _selection = root._selection
      _section = root._section
      _paths = root._paths
      _botChatAsked = root._botChatAsked
      _pendingExternalBackfill = root._pendingExternalBackfill
      _pendingMissingHost = root._pendingMissingHost
      _youInList = root._youInList
      _openedPairing = root._openedPairing
      _toast = root._toast
      _shared = root._shared
      root._marketplaceNotice = nil
      root._welcomeListing = nil
      root._pairing = nil
      root._selection = nil
      root._section = .home
      root._paths = [:]
      root._botChatAsked = nil
      root._pendingExternalBackfill = nil
      root._pendingMissingHost = nil
      root._youInList = false
      root._openedPairing = nil
      root._toast = nil
      root._shared = nil
    }
    let occupied = Set(core.liveWindows.map(\._newSessionDraftSlot))
    if let draftSlot, draftSlot >= 0, !occupied.contains(draftSlot) {
      _newSessionDraftSlot = draftSlot
    } else {
      while occupied.contains(_newSessionDraftSlot) { _newSessionDraftSlot += 1 }
    }
    core.registerWindow(self)
  }

  isolated deinit {
    guard !isRootBacking else { return }
    core.unregisterWindow(windowId)
    if _requestSheet { core.requests.sheet = core.liveWindows.contains { $0._requestSheet } }
    if core.foreground && core.foregroundWindowIds.isEmpty {
      let hasOtherForegroundScene = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .contains { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
      if !hasOtherForegroundScene {
        core.rootApp?.setForeground(false)
      }
    }
  }

  /// Records the `UIWindow` hosting this window scene's `AppModel`.
  func attachWindow(_ window: UIWindow?) {
    attachedWindow = window
    if window?.isKeyWindow == true {
      markWindowActive()
    }
  }

  /// Marks this window as the active navigation/shortcut target across side-by-side iPad windows.
  func markWindowActive() {
    guard !isRootBacking, core.activeWindowId != windowId else { return }
    core.activeWindowId = windowId
  }

  private func markWindowActiveIfForeground() {
    guard !isRootBacking else { return }
    if attachedWindow == nil || attachedWindow?.windowScene?.activationState == .foregroundActive {
      core.activeWindowId = windowId
    }
  }

  /// True when this window should handle global (window-unscoped) hardware keyboard shortcuts.
  var isActiveNavigationWindow: Bool {
    if isRootBacking { return true }
    let live = core.liveWindows
    if live.count <= 1 { return true }
    return core.preferredNavigationWindow?.windowId == windowId
  }

  /// Dismisses active text-input focus within this window without disturbing sibling iPad windows.
  private func resignKeyboardInWindow() {
    if let window = attachedWindow {
      window.endEditing(true)
    } else {
      UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
  }

  /// Dismisses presented sheets in the navigation target's window so links opened from a sheet
  /// make way without closing sheets in sibling iPad windows.
  func dismissSheetsInWindow() {
    let targetWindow =
      navigationTarget.attachedWindow
      ?? UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }?
      .keyWindow
    guard let root = targetWindow?.rootViewController, root.presentedViewController != nil else { return }
    root.dismiss(animated: true)
  }

  /// Clears matching split-view session selections and non-Home split-root sessions across every
  /// open window (e.g. after archiving a session or removing a paired computer).
  private func clearSelectionAcrossWindows(matching predicate: (SessionRef) -> Bool) {
    for window in core.allModels {
      if let selected = window._selection, predicate(selected) {
        window._selection = nil
      }
      guard window._usesSplitSelection, let path = window._paths[.home], !path.isEmpty else { continue }
      let trimmed = TabletSplitLayout.strippingClearedRootSession(
        from: path,
        matching: predicate,
        rootSession: {
          if case .session(let ref) = $0 { return ref }
          return nil
        },
        panelSession: {
          switch $0 {
          case .sessionPanel(let ref, _), .workbenchPanel(let ref, _): return ref
          default: return nil
          }
        })
      if trimmed.count != path.count {
        window._paths[.home] = trimmed
      }
    }
  }

  /// Reads the rules for a server as they are at each call, since one can run out and device management can
  /// change them while the app runs. Device management has a say only where company servers are offered.
  static func policy(of instance: ServerInstance, in store: InstanceStore) -> @Sendable () -> InstancePolicy {
    let version = AboutView.version.isEmpty ? "1.0.0" : AboutView.version
    return {
      // What the server last said of itself, which can be newer than what the account began with.
      let saved = store.companyInstances.first { $0.id == instance.id }
      return InstancePolicy.evaluate(
        instance: saved ?? instance, appVersion: version, managed: YuyuBrand.TEAM_INSTANCES ? store.managedConfig : nil,
        certificateChanged: store.isDistrusted(id: instance.id))
    }
  }

  /// Reads the rules of the server in use again: back in front, or once one of them has run out.
  func refreshInstancePolicy() {
    guard companyServersEnabled, !isSample else { return }
    if instanceStore.reloadManagedConfig() {
      // Device management may have closed the server in use, or changed what its account runs with.
      activateInstance(instanceStore.activeInstance)
      return
    }
    followPolicyExpiry()
    let before = instancePolicy
    let now = Self.policy(of: activeInstance, in: instanceStore)()
    guard now != before else { return }
    instancePolicy = now
    applyInstancePolicy()
    if now.allowsOfficialRelay != before.allowsOfficialRelay {
      allHosts.forEach { host in Task { await host.remote?.relayChanged() } }
    }
    if activeInstance.isPrivate,
      now.hasServerRelayList != before.hasServerRelayList || now.allowedRelayOrigins != before.allowedRelayOrigins
        || now.blockingReasons != before.blockingReasons
    {
      // Latch withdrawals before another discovery can restore the list, even for pending pairings.
      account.relayAccess.recheckCompanyRelays()
      pairingLinks.accountChanged()
      allHosts.forEach { host in Task { await host.remote?.companyRelaysChanged() } }
    }
  }

  /// Applies the end of a policy the moment it comes, while the app stays open.
  private func followPolicyExpiry() {
    policyExpiry?.cancel()
    policyExpiry = nil
    guard companyServersEnabled, !isSample else { return }
    let ends = [activeInstance.policyExpiresAt, instanceStore.managedConfig?.expiresAt].compactMap(\.self)
    guard let next = ends.filter({ $0 > .now }).min() else { return }
    policyExpiry = Task { [weak self = core.rootApp ?? self] in
      try? await Task.sleep(for: .seconds(next.timeIntervalSinceNow + 1))
      guard !Task.isCancelled else { return }
      self?.refreshInstancePolicy()
    }
  }

  /// Returns STUN servers only when the active instance policy allows official relay egress.
  private func currentStunServers() async -> [String] {
    guard instancePolicy.allowsOfficialRelay else { return [] }
    return await account.regions.stunServers()
  }

  /// Enforces the active server instance's policy across site icons, marketplace icons, avatars,
  /// vendor APNs registration, and official relays. On first launch before an instance is chosen
  /// (`phase == .welcome`), keeps all official background egress turned off.
  func applyInstancePolicy() {
    guard !isSample else { return }
    let policy = instancePolicy
    let activeInMain = phase == .main
    InstanceAvatarGate.shared.update(instance: activeInstance, policy: policy)
    LinkConfirmation.shared.update(instance: activeInstance, policy: policy)
    SiteIcons.shared.paused = !activeInMain || !policy.allowsPublicSiteIcons
    MarketRemoteIconStore.shared.remoteFetchAllowed = activeInMain && policy.allowsPublicMarketplace
    NotificationsModel.shared.updatePolicy(allowsVendorPush: activeInMain && !localMode && policy.allowsVendorPush)
    let relayActive = activeInMain && policy.allowsOfficialRelay && account.isSignedIn && account.relayOn
    Task { [regions = account.regions] in
      await regions.setActive(relayActive)
    }
  }

  /// Switches to another configured server instance, tearing down active connections, clearing all
  /// in-memory caches and credentials, and reloading strictly from the target instance's isolated stores.
  @discardableResult
  func switchInstance(to id: String) throws -> ServerInstance {
    guard !isSample else { throw InstanceStoreError.notFound }
    guard id != activeInstance.id else { return activeInstance }
    let next = try instanceStore.select(id: id)
    activateInstance(next)
    return next
  }

  /// Keeps a company server the user trusted, without using it yet.
  func saveCompanyServer(
    discovery: InstanceDiscovery, origin: String, pinnedCertificate: PinnedCertificate?,
    request: CompanyDiscoveryOrder.Request
  ) throws -> ServerInstance {
    guard companyServersEnabled, !isSample else { throw InstanceStoreError.notFound }
    instanceStore.retryCompanyRemovals()
    guard
      let saved = try companyReads.accept(
        request,
        save: {
          try instanceStore.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: pinnedCertificate)
        })
    else {
      guard
        let current = instanceStore.companyInstances.first(where: {
          $0.origin == origin && $0.instanceId == discovery.instanceId && $0.pinnedCertificate == pinnedCertificate
        })
      else { throw InstanceStoreError.notFound }
      return current
    }
    companyServerRead(saved)
    return saved
  }

  /// The account of a saved server that is not in use, to sign in to it first.
  func account(of server: ServerInstance) -> AccountModel {
    let model = AccountModel(
      services: .current, instance: server, policy: Self.policy(of: server, in: instanceStore),
      managedLockedSHA256: instanceStore.managedConfig?.lockedCertificateSHA256)
    followSignInDiscovery(of: model)
    return model
  }

  /// Install the verified policy before sign-in can start hosts, including on an inactive server.
  private func followSignInDiscovery(of model: AccountModel) {
    guard model.isPrivateInstance else { return }
    let reads = companyReads
    model.prepareSignInDiscovery = { [weak self, weak model, server = model.instance] in
      let request = reads.begin(origin: server.origin, owner: model?.pairingAccount)
      return { [weak self] discovery in
        guard let self, let current = instanceStore.companyInstances.first(where: { $0.id == server.id }),
          current.origin == server.origin, current.pinnedCertificate == server.pinnedCertificate,
          !instanceStore.isDistrusted(id: server.id)
        else { throw SignInCancelled() }
        if let saved = try reads.accept(
          request,
          save: {
            try instanceStore.upsertCompany(
              discovery: discovery, origin: current.origin, pinnedCertificate: current.pinnedCertificate)
          })
        {
          companyServerRead(saved)
        }
      }
    }
  }

  /// Uses a server once its sign-in is done.
  func useSignedInServer(_ id: String) throws {
    activateInstance(try instanceStore.select(id: id))
  }

  /// Takes what a saved server said of itself. The one in use keeps running unless its account runs with
  /// something new.
  func companyServerRead(_ saved: ServerInstance) {
    let before = activeInstance
    guard before.id == saved.id else {
      instances = instanceStore.instances
      return
    }
    let certificate = \ServerInstance.pinnedCertificate?.sha256Fingerprint
    if before.storageScope != saved.storageScope || before.endpoints != saved.endpoints
      || before.identityProviders != saved.identityProviders
      || before[keyPath: certificate] != saved[keyPath: certificate]
    {
      activateInstance(saved, keepsPages: true)
      return
    }
    activeInstance = saved
    instances = instanceStore.instances
    refreshInstancePolicy()
  }

  /// Replaces a company server's pinned certificate after the user checked the new one.
  func updateCompanyServerPin(_ pin: PinnedCertificate, for instanceId: String) throws {
    guard !isSample else { throw InstanceStoreError.notFound }
    companyServerRead(try instanceStore.updatePinnedCertificate(pin, for: instanceId))
  }

  func removalOwner(of server: ServerInstance) -> PairingAccount? {
    activeInstance.id == server.id ? account.pairingAccount : nil
  }

  /// Removes a saved company server and purges its isolated Keychain credentials and disk caches.
  func removeCompanyServer(_ confirmed: CompanyRemoval) throws {
    guard companyServersEnabled, !isSample else { throw InstanceStoreError.notFound }
    let id = confirmed.server.id
    let wasActive = activeInstance.id == id
    let activeHostIds: Set<String> = wasActive ? Set(allHosts.map(\.id)) : []
    let removed = try instanceStore.removeCompany(
      confirmed, owner: removalOwner(of: confirmed.server), activeHostIds: activeHostIds)
    if wasActive {
      activateInstance(instanceStore.activeInstance, discardingCurrent: true)
    } else {
      instances = instanceStore.instances
      // Usually there is none, since leaving a server signs out there.
      let left = account(of: removed)
      left.leaveServer()
      left.stop()
    }
    // Close the in-memory session, too. The queued cleanup checks the Keychain once all writers have stopped.
    try? AccountStore(scope: removed.storageScope).remove()
    teams.forget(removed, in: instanceStore)
  }

  /// Leaves no sign-in to any company server but the one in use on this device, as after that server moved.
  private static func forgetSignIns(butTo server: ServerInstance, in store: InstanceStore) {
    if store.knowsActiveInstance { AccountStore.removeOthers(than: server.storageScope) }
  }

  /// Replaces active runtime account, stores, hosts, and caches when switching or refreshing an instance.
  /// Leaving a company server revokes its short-lived server session and clears its local credential so
  /// returning later never displays a stale signed-in state; leaving Official preserves the personal account.
  /// - Parameter keepsPages: for the server in use going on with something new, so the page that changed it stays.
  private func activateInstance(
    _ next: ServerInstance, keepsPages: Bool = false, discardingCurrent: Bool = false
  ) {
    overviewStore.discardPendingAnswers()
    overview.clear()
    core.requests = RequestStore()
    let previousInstance = activeInstance
    let previousAccount = account
    // A background notification may share the personal sign-in. Only switching servers ends its cloud speech.
    if companyServersEnabled && (previousInstance.isPrivate || next.isPrivate) {
      // Hand back the visible words before the old hosts stop or their drafts are flushed.
      for input in voiceInputs.allObjects { input.interrupt(switching: true, discarding: discardingCurrent) }
      previousAccount.pairingAccount.endCloudVoice()
    }
    let previousHosts = allHosts
    let previousCache = deviceCache
    if !discardingCurrent { saveNewSessionEditors() }
    let previousDrafts = draftStore
    if !discardingCurrent { outgoingDrafts.setObject(previousDrafts, forKey: previousDrafts.folder as NSURL) }
    shared = nil
    openedShareIds.removeAll()
    emptyBotShares.removeAll()
    pendingOfflineBotShares.removeAll()
    waitingForNewSession = false
    unannouncedBotShareIds.removeAll()
    hasDeferredBotShares = false
    botShareBatch = UUID()
    scheduledBotShareIds.formIntersection(inFlightBotShareIds)

    genUiDrafts.clearAll()
    followAccountTask?.cancel()
    followAccountTask = nil
    interruptPairing()
    if !discardingCurrent {
      previousCache.settleAll()
    }
    for host in previousHosts {
      agentInbox.removeHost(host.id)
      SwarmSessionModel.removeHost(host.id)
      SwarmUiState.shared.removeHost(host.id)
      host.stop()
    }
    allHosts = []
    for window in core.allModels {
      window._artifactLink?.cancel()
      window._requestSheet = false
      window._overviewStore.reviewQueueSheet = false
      window._overviewStore.exitEditMode()
      window._shared = nil
      window._selection = nil
      if !keepsPages { window._paths = [:] }
      window._remoteDesktop = nil
      window._newSession = nil
      window._pendingExternalBackfill = nil
      window._pendingMissingHost = nil
      window.sessionFocusStack.removeAll()
    }
    if discardingCurrent {
      // The registry retired the stores. Their queues drain before shared caches are cleared.
      previousHosts.forEach { $0.discardCaches(deleteSharedDiskCaches: false) }
    } else {
      previousCache.flush()
      previousDrafts.flush()
    }
    previousAccount.pairingAccount.clearRelayCredentials()
    previousAccount.stop()
    // The same server at another address keeps its id, but not its sign-in.
    let isLeaving = previousInstance.isPrivate && previousInstance.storageScope != next.storageScope
    // Rules of device management that make no sense say nothing about that.
    if isLeaving && instanceStore.knowsActiveInstance {
      previousCache.removeUsage()
      previousAccount.leaveServer()
    }
    Self.forgetSignIns(butTo: next, in: instanceStore)
    NotificationsModel.shared.resetForInstanceSwitch()
    ArtifactThumbnails.shared.trimMemory()
    MarketRemoteIconStore.shared.clearMemory()
    Task { await SiteIcons.shared.clear() }

    let nextPolicy = Self.policy(of: next, in: instanceStore)
    let scope = next.storageScope
    if next.isPrivate {
      try? scope.ensurePrivateDirectories()
    }
    let services = CloudServices.current

    activeInstance = next
    instances = instanceStore.instances
    instancePolicy = nextPolicy()
    followPolicyExpiry()
    pairingSaveFailed = false
    knownHosts = KnownHostStore(file: scope.knownHostsFile())
    ownRelayDiscoveryStore = OwnRelayDiscoveryStore(namespace: scope.ownRelayKeychainNamespace)
    deviceCache = DeviceCache(folder: scope.deviceCacheFolder())
    ownRelayDiscoveries = (try? ownRelayDiscoveryStore.list()) ?? []
    ownRelayDiscoveryRevision += 1
    hostFilter = defaults.string(forKey: scope.hostFilterDefaultsKey)
    hostOrder = defaults.stringArray(forKey: scope.hostOrderDefaultsKey) ?? []

    let nextAccount = AccountModel(
      services: services,
      instance: next,
      policy: nextPolicy,
      managedLockedSHA256: instanceStore.managedConfig?.lockedCertificateSHA256,
      sample: false)
    account = nextAccount
    let folder = scope.draftsFolder()
    draftStore = DraftStore(
      folder: folder, voiceAccount: nextAccount.signedInId.read,
      resumingVoiceFrom: outgoingDrafts.object(forKey: folder as NSURL))
    if companyServersEnabled { instanceStore.trackWrites(for: next, cache: deviceCache, drafts: draftStore) }
    nextAccount.setForeground(foreground)
    pairingLinks = PairingLinks(
      isLocked: { [lock] in lock.locked }, account: { [nextAccount] in nextAccount.pairingAccount },
      mainRelay: services.relay, defaults: defaults)

    applyInstancePolicy()
    readOwnComputers()
    if previousInstance.storageScope != next.storageScope { teams.serverChanged() }
    startKnownHosts()
    startHosts()
    followAccount()
    // One that answered just now, as while it was added, needs no wait to show.
    companyWatch.follow(answered: next.lastVerifiedAt.map { Date.now.timeIntervalSince($0) < 30 } ?? false)
  }

  private func readOwnComputers() {
    guard activeInstance.isPrivate else {
      ownComputers = []
      core.ownComputersOpened = true
      return
    }
    let scope = InstanceStorageScope(instance: .official())
    let store = KnownHostStore(file: scope.knownHostsFile())
    core.ownComputersOpened = store.readout != .unavailable
    var hosts = store.hosts
    do {
      let signedIn = try AccountStore(scope: scope).signedInId()
      hosts.removeAll { $0.belongsElsewhere(signedIn: signedIn) }
    } catch {
      // A sign-in that cannot be read says nothing of whose computers these are, so all of them stay.
      Logger.server.error("Could not read the personal sign-in: \(error.localizedDescription)")
    }
    let order = defaults.stringArray(forKey: scope.hostOrderDefaultsKey) ?? []
    ownComputers = HomeSequenceOrder.ordered(hosts, savedOrder: order, id: \.id)
  }

  #if DEBUG
    /// Stages example server instances for preview galleries and simulator screenshots.
    func stageGalleryInstances(_ list: [ServerInstance], activeId: String, ownComputers: [KnownHost] = []) {
      self.ownComputers = ownComputers
      core.ownComputersOpened = true
      companyServersEnabled = true
      instances = list
      if let active = list.first(where: { $0.id == activeId }) ?? list.first {
        activeInstance = active
        instancePolicy = InstancePolicy.evaluate(
          instance: active, appVersion: AboutView.version.isEmpty ? "1.0.0" : AboutView.version)
        if active.isPrivate { allHosts = [] }
      }
    }
  #endif

  /// A connection of its own to a known host that saves nothing, as to answer a notification in
  /// the background.
  func channel(to host: KnownHost) -> RemoteChannel {
    let deviceKeys = deviceKeys
    return RemoteChannel(
      host: host, client: client, deviceKey: { try deviceKeys.key() }, relay: account.relayAccess,
      account: account.signedInId.read, cellularOnly: cellularOnly)
  }

  func interruptPairing() {
    pairingLinks.interrupt()
    for window in core.allModels {
      window._openedPairing = nil
      window._pairing = nil
    }
  }

  private func saveNewSessionEditors() {
    for window in core.allModels {
      window.newSessionEditor?.save()
      window.newSessionEditor = nil
    }
  }

  func claimNewSessionDrafts() {
    guard newSessionOwner.id != nil, newSessionOwner.id == account.status.account?.profile.id else { return }
    let editing = core.allModels.compactMap { $0.newSessionEditor == nil ? nil : $0.newSessionDraftSlot }
    _ = draftStore.selectNewSessionOwner(
      account.status, replacing: newSessionOwner, hosts: knownHosts, excluding: Set(editing))
  }

  /// Reads the account at launch once the app is in front, and once signed in tries every host
  /// again at once, the relay now within reach.
  private func followAccount() {
    // The account watcher must outlive the window that switched servers.
    if !isRootBacking, let root = core.rootApp { return root.followAccount() }
    followSignInDiscovery(of: account)
    followAccountTask?.cancel()
    let statuses = account.statuses()
    let initialAccountId = account.signedInId.value
    if botChatOrders.handleAccountChange(initialAccountId) {
      folds.clearAllEvery()
    }
    core.newSessionOwner = DraftStore.NewSessionOwner(initialAccountId)
    claimNewSessionDrafts()
    followAccountTask = Task { [weak self] in
      var signedIn: Bool?
      var accountId = initialAccountId
      for await status in statuses {
        guard let self, !Task.isCancelled else { return }
        let id = status.account?.profile.id
        if status != .signingIn, id == account.signedInId.value, id != newSessionOwner.id {
          let store = draftStore
          saveNewSessionEditors()
          if newSessionOwner.id == nil {
            await store.flushAndWait()
          } else {
            store.flush()
          }
          guard !Task.isCancelled, store === draftStore else { return }
          core.newSessionOwner = store.selectNewSessionOwner(status, replacing: newSessionOwner, hosts: knownHosts)
        }
        if status != .signingIn, id != accountId {
          overviewStore.discardPendingAnswers()
          overview.clear()
        }
        if status != .signingIn, accountId != nil, id != accountId {
          NotificationsModel.shared.clearSubscriptionAlerts()
          deviceCache.removeUsage()
          for host in allHosts { host.savedUsage = nil }
        }
        pairingLinks.accountChanged()
        teams.follow(status)
        let now = status.account != nil
        if now && localMode { localMode = false }
        let relayAllowed = instancePolicy.allowsOfficialRelay && phase == .main
        await account.regions.setActive(now && account.relayOn && relayAllowed)
        guard !Task.isCancelled else { return }
        if signedIn == false && now { allHosts.forEach { host in Task { await host.remote?.retry() } } }
        // Hosts of another account than this one end their connections; the others are tried again.
        if status != .signingIn && id != accountId {
          let previousAccountId = accountId
          if botChatOrders.handleAccountChange(id) {
            folds.clearAllEvery()
          }
          var filteredHostIds: Set<String> = []
          var pendingAccountUpdates: [(host: HostModel, wasConnected: Bool, clearGeneration: Int)] = []
          for host in allHosts {
            host.isolateHeldShares(for: id)
            let wasConnected = host.state.isConnected
            let shouldHydrate = !host.belongsElsewhere(signedIn: id) && !wasConnected
            let clearGeneration = host.resetForAccountChange(to: id, hydrate: shouldHydrate)
            pendingAccountUpdates.append((host, wasConnected, clearGeneration))
            agentInbox.clearPendingReads(hostId: host.id)
            if host.belongsElsewhere(signedIn: id) {
              agentInbox.removeHost(host.id)
              filteredHostIds.insert(host.id)
            }
          }
          // Purge the previous account's cached lists only after every host has switched off
          // `previousAccountId`, so events arriving during the await above cannot write them back.
          if let previousAccountId {
            deviceCache.removeLists(accountId: previousAccountId)
          }
          if !filteredHostIds.isEmpty {
            pruneFilteredHostNavigation(for: filteredHostIds)
          }
          // What was queued while signed out waits for a computer this iPhone keeps after signing in.
          if previousAccountId != nil { prunePendingSharesForAccountChange(activeAccountId: id) }
          accountId = id
          for (host, wasConnected, clearGeneration) in pendingAccountUpdates {
            Task {
              await host.remote?.accountChanged()
              host.completeAccountChange(
                for: id,
                wasConnected: wasConnected,
                clearGeneration: clearGeneration
              )
            }
          }
        }
        if now && instancePolicy.allowsOfficialDomains {
          allHosts.forEach { $0.maybeBackfillDaemonAccount() }
        }
        // In the background the first return to the foreground reads it.
        if signedIn == nil && now && foreground { await account.refresh() }
        if foreground, status != .signingIn, signedIn != now { receiveShares() }
        signedIn = now
      }
    }
  }

  /// Clears local navigation state (split selection, pushed stacks, host filter, and host-scoped
  /// modals/focus) pointing at computers filtered out for another account, without touching drafts
  /// or account data.
  func pruneFilteredHostNavigation(for filteredHostIds: Set<String>) {
    guard !filteredHostIds.isEmpty else { return }
    var nextHostFilter = hostFilter
    let beforeFocus = focusedSession
    for window in core.allModels {
      let result = FilteredHostNavigation.prune(
        selection: window._selection,
        paths: window._paths,
        section: window._section,
        homeSection: .home,
        hostFilter: nextHostFilter,
        filteredHostIds: filteredHostIds,
        selectionHostId: { $0.hostId },
        routeHostId: { $0.filteredHostId }
      )
      nextHostFilter = result.hostFilter
      if result.selection != window._selection {
        window._selection = result.selection
      }
      if result.paths != window._paths {
        window._paths = result.paths
      }
      if result.section != window._section {
        window._section = result.section
      }
      if let target = window._remoteDesktop, filteredHostIds.contains(target.hostId) {
        window._remoteDesktop = nil
      }
      if let target = window._addingProject, filteredHostIds.contains(target.hostId) {
        window._addingProject = nil
      }
      if let target = window._pinning, filteredHostIds.contains(target.host.id) {
        window._pinning = nil
      }
      if let asked = window._botChatAsked, filteredHostIds.contains(asked.chat.hostId) {
        window._botChatAsked = nil
      }
      if let backfill = window._pendingExternalBackfill, filteredHostIds.contains(backfill.hostId) {
        window._pendingExternalBackfill = nil
      }
      window.sessionFocusStack.removeAll { filteredHostIds.contains($0.ref.hostId) }
    }
    if nextHostFilter != hostFilter {
      hostFilter = nextHostFilter
    }
    if focusedSession != beforeFocus, foreground {
      NotificationsModel.shared.syncLiveActivitiesNow(force: true)
    }
  }

  /// Clears split selections and pops navigation stacks pointing at deleted sessions across every open window.
  func pruneDeletedSessionNavigation(hostId: String, sessionIds: Set<String>) {
    guard !sessionIds.isEmpty else { return }
    let deletedRefs = Set(sessionIds.map { SessionRef(hostId: hostId, sessionId: $0) })
    let beforeFocus = focusedSession
    for window in core.allModels {
      let result = DeletedSessionNavigation.prune(
        selection: window._selection,
        paths: window._paths,
        deletedSessions: deletedRefs,
        routeSession: { $0.deletedSessionRef }
      )
      if result.selection != window._selection {
        window._selection = result.selection
      }
      if result.paths != window._paths {
        window._paths = result.paths
      }
      window.sessionFocusStack.removeAll { deletedRefs.contains($0.ref) }
    }
    if focusedSession != beforeFocus, foreground {
      NotificationsModel.shared.syncLiveActivitiesNow(force: true)
    }
  }

  /// Turns the Kettu relay on or off on this iPhone: the regions stop being timed while off, and
  /// each host leaves the official relay or tries it again.
  func setRelay(_ on: Bool) {
    guard account.relayOn != on else { return }
    account.relayOn = on
    if !on { account.pairingAccount.clearRelayCredentials() }
    let active = instancePolicy.allowsOfficialRelay && phase == .main && account.isSignedIn && on
    Task { await account.regions.setActive(active) }
    allHosts.forEach { host in Task { await host.remote?.relayChanged() } }
  }

  /// Updates the user's preferred relay selection across official regions and owner-hosted relays.
  func setPreferredRelay(_ preference: RelayPreference) {
    guard account.preferredRelay != preference else { return }
    account.preferredRelay = preference
  }

  /// Registers all paired host own-relay endpoints with the region service for latency probing.
  func syncOwnRelays() {
    let endpoints = allHosts.flatMap(\.ownRelayEndpoints)
    Task { await account.regions.registerOwnRelays(endpoints) }
  }

  /// Refreshes latency measurements across all official regions and known owner-hosted relays.
  func refreshRelaySpeeds() async {
    let endpoints = allHosts.flatMap(\.ownRelayEndpoints)
    await account.regions.registerOwnRelays(endpoints)
    await account.regions.measureAll()
  }

  /// Once this iPhone's network changes, as when it joins or leaves a Wi-Fi, its cellular network
  /// changes or a VPN goes on or off, each host compares its paths again.
  private func followNetwork() {
    network.pathUpdateHandler = { [weak self] path in
      MainActor.assumeIsolated { self?.networkChanged(path) }
    }
    network.start(queue: .main)
  }

  private func networkChanged(_ path: NWPath) {
    if online != (path.status != .unsatisfied) { online = path.status != .unsatisfied }
    let cellular = Self.isCellularOnly(path)
    cellularOnly = cellular
    DeviceNetwork.current = Self.deviceNetwork(path)
    let nowOffline = path.status == .unsatisfied
    let availabilityChanged = offline != nowOffline
    if availabilityChanged { offline = nowOffline }
    let cost = ThreadReadAhead.Network(isExpensive: path.isExpensive, isConstrained: path.isConstrained)
    if networkCost != cost {
      networkCost = cost
      allHosts.forEach { $0.networkChanged(costOnly: true) }
    }
    let now =
      path.status == .satisfied ? path.availableInterfaces.map(\.name) + path.gateways.map(\.debugDescription) : []
    defer { lastNetwork = now }
    if availabilityChanged || lastNetwork.map({ $0 != now }) == true {
      companyWatch.restart(refreshingTeams: true)
      if nowOffline { teams.pause() } else { teams.reconnected() }
    }
    // 首次拿到网络路径仅同步“仅蜂窝”标志，不额外触发重连；后续路径改变才通知各主机切网验证与并行重拨。
    guard let lastNetwork else {
      allHosts.forEach { host in Task { await host.remote?.setCellularOnly(cellular) } }
      return
    }
    guard now != lastNetwork else { return }
    networkChanges += 1
    if path.status == .satisfied {
      Task { [regions = account.regions] in await regions.networkChanged() }
    }
    if !nowOffline { Task { [account] in await account.wake() } }
    allHosts.forEach { host in Task { await host.remote?.networkChanged(cellularOnly: cellular) } }
    allHosts.forEach { $0.networkChanged(costOnly: false) }
  }

  /// 判断当前系统网络路径是否仅为蜂窝移动网络（无 Wi-Fi、无有线网且无 VPN 隧道接口）。
  private static func isCellularOnly(_ path: NWPath) -> Bool {
    guard path.status == .satisfied else { return false }
    guard path.usesInterfaceType(.cellular) || path.isExpensive else { return false }
    if path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) { return false }
    // iOS 上 Tailscale / WireGuard / OpenVPN / IPSec 等 VPN 隧道通常使用 `.other` 或 `utun`/`ipsec`/`ppp` 接口。
    if path.usesInterfaceType(.other) { return false }
    return !path.availableInterfaces.contains(where: isTunnel)
  }

  private static func isTunnel(_ interface: NWInterface) -> Bool {
    interface.type == .other || interface.name.hasPrefix("utun") || interface.name.hasPrefix("ipsec")
      || interface.name.hasPrefix("ppp")
  }

  private static func deviceNetwork(_ path: NWPath) -> DeviceNetwork {
    guard path.status == .satisfied else { return DeviceNetwork(link: .none) }
    let link: DeviceNetwork.Link =
      switch path.availableInterfaces.first(where: { !isTunnel($0) })?.type {
      case .wifi: .wifi
      case .cellular: .cellular
      case .wiredEthernet: .wired
      default: .other
      }
    return DeviceNetwork(link: link, isThroughVPN: path.availableInterfaces.contains(where: isTunnel))
  }

  /// Makes the hosts this device knows, which connect once the app is in front, after the local
  /// network note the first time.
  private func startKnownHosts() {
    #if DEBUG
      if DemoGallery.isOn {
        allHosts = DemoGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        DemoGallery.stage(self)
        return
      }
      if WelcomeGallery.isOn {
        allHosts = WelcomeGallery.hosts()
        allHosts.forEach { $0.app = self }
        WelcomeGallery.stage(self)
        return
      }
      if PairingGallery.isOn {
        allHosts = PairingGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        PairingGallery.stage(self)
        return
      }
      if MarketplaceGallery.isOn {
        allHosts = MarketplaceGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        MarketplaceGallery.open(in: self)
        return
      }
      if AgentsGallery.isOn {
        allHosts = AgentsGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        AgentsGallery.stage(self)
        return
      }
      if BotsGallery.isOn {
        allHosts = BotsGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        return
      }
      if PersonalAgentGallery.isOn {
        allHosts = PersonalAgentGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        PersonalAgentGallery.stage(self)
        return
      }
      if ReferenceGallery.isOn {
        allHosts = ReferenceGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        ReferenceGallery.stage(self)
        return
      }
      if SubagentGallery.isOn {
        allHosts = SubagentGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        SubagentGallery.stage(self)
        return
      }
      if SwarmGallery.isOn {
        allHosts = SwarmGallery.hosts()
        allHosts.forEach { $0.app = self }
        phase = .main
        SwarmGallery.stage(self)
        return
      }
      if ComputersGallery.isOn || HomeGallery.isOn || UsageGallery.isOn || FlowGallery.isOn || ArtifactsGallery.isOn
        || RoutinesGallery.isOn || PanelGallery.isOn || YouGallery.isOn
      {
        allHosts =
          YouGallery.isOn
          ? YouGallery.hosts()
          : PanelGallery.isOn
            ? PanelGallery.hosts(accountId: account.signedInId.value)
            : RoutinesGallery.isOn
              ? RoutinesGallery.hosts()
              : ArtifactsGallery.isOn
                ? ArtifactsGallery.hosts()
                : UsageGallery.isOn
                  ? UsageGallery.hosts()
                  : FlowGallery.isOn
                    ? FlowGallery.hosts() : HomeGallery.isOn ? HomeGallery.hosts() : ComputersGallery.hosts()
        if UsageGallery.isOn { paths[.home] = [.usage(hostId: nil)] }
        if ArtifactsGallery.isOn { section = .library }
        allHosts.forEach { $0.app = self }
        if SessionBench.isLaunch {
          let activeAccountId = account.signedInId.value
          allHosts.forEach { $0.hydrateCachedLists(accountId: activeAccountId) }
        }
        phase = .main
        if RoutinesGallery.isOn {
          section = .library
          paths[.home] = [.routines(hostId: nil)]
        }
        if HomeGallery.isOn { HomeGallery.stage(self) }
        if FlowGallery.isOn { FlowGallery.stage(self) }
        if YouGallery.isOn { YouGallery.stage(self) }
        if SessionBench.isOn { SessionBench.shared.start(in: self) }
        return
      }
    #endif
    // Said on the tabs, also when no computer could be read.
    if knownHostsIssue != nil { phase = .main }
    addKnownHosts()
  }

  /// Makes a host for each known one that has none yet.
  private func addKnownHosts() {
    var seenIds = Set(allHosts.map(\.id))
    let known = knownHosts.hosts.filter { seenIds.insert($0.id).inserted }
    guard !known.isEmpty else { return }
    let deviceKeys = deviceKeys
    let activeAccountId = account.signedInId.value
    let created = known.map { host in
      let channel = RemoteChannel(
        host: host, client: client, deviceKey: { try deviceKeys.key() }, store: knownHosts,
        relay: account.relayAccess, account: account.signedInId.read, cellularOnly: cellularOnly, peers: peerSystem)
      let model = HostModel(
        info: host.info, channel: channel, deviceName: host.deviceName, deviceCache: deviceCache,
        drafts: draftStore, accountId: activeAccountId)
      model.app = core.rootApp ?? self
      model.remember(host)
      return model
    }
    allHosts += created
    // Hydrate cached lists off the main thread only for hosts visible under the current account.
    for model in created {
      if !model.belongsElsewhere(signedIn: activeAccountId) {
        model.hydrateCachedLists(accountId: activeAccountId)
      }
    }
    // The computer chosen last time, while this device still shows it for the signed-in account.
    if let id = defaults.string(forKey: activeInstance.storageScope.hostFilterDefaultsKey),
      hosts.contains(where: { $0.id == id })
    {
      hostFilter = id
    }
    let filteredHostIds = Set(otherAccountHosts.map(\.id))
    if !filteredHostIds.isEmpty {
      pruneFilteredHostNavigation(for: filteredHostIds)
    }
    syncOwnRelays()
    phase = .main
    if !localNetworkNoteShown { needsLocalNetworkNote = true }
  }

  /// Reads the known hosts again after the whole file could not be read.
  func readKnownHosts() {
    guard case .file = knownHostsIssue else { return }
    knownHosts.reload()
    if case .file = knownHostsIssue { return }
    addKnownHosts()
    startHosts()
    NotificationsModel.shared.syncAll()
    resolvePendingMissingHost()
  }

  /// Reads again what a launch before the first unlock could not, once the device is unlocked or
  /// the app is in front, should the notice of the unlock have been missed.
  private func readAgain() {
    readKnownHosts()
    claimNewSessionDrafts()
    #if DEBUG
      if WelcomeGallery.isOn { return }
    #endif
    guard !isSample, sample == nil, !companyServersEnabled || instanceStore.knowsActiveInstance else { return }
    #if DEBUG
      if !YouGallery.isOn { readOwnComputers() }
    #else
      readOwnComputers()
    #endif
    resolvePendingMissingHost()
    if !localMode && !account.isSignedIn && defaults.bool(forKey: "localMode") { localMode = true }
    if phase == .welcome && defaults.bool(forKey: "welcomeFinished") {
      phase = .main
      applyInstancePolicy()
    }
    Task { [account] in
      guard await account.readStored(), self.account === account, sample == nil else { return }
      phase = .main
      applyInstancePolicy()
      if foreground { await account.refresh() }
    }
  }

  /// Starts a new file of known hosts in place of one that does not decode, or takes the old one
  /// up again if it decodes by now.
  func startOverKnownHosts(confirmed snapshot: KnownHostStore.Recovery) throws {
    try knownHosts.startOver(confirmed: snapshot)
    addKnownHosts()
    startHosts()
    // The extensions keep the keys of the computers known now, and none when starting empty.
    NotificationsModel.shared.flushPushHosts()
    NotificationsModel.shared.syncAll()
    resolvePendingMissingHost()
    // With nothing left to list, the app starts over at the welcome page, as on first launch.
    if allHosts.isEmpty && !account.isSignedIn && knownHostsIssue == nil {
      defaults.set(false, forKey: "welcomeFinished")
      phase = .welcome
    }
  }

  /// Removes the records of computers that could not be read.
  func removeUnreadableHosts(confirmed snapshot: KnownHostStore.Recovery) throws {
    try knownHosts.discardDamaged(confirmed: snapshot)
  }

  func retryPairings() {
    knownHosts.open()
    restorePairedComputers()
  }

  var showsDamagedPairings: Bool { !isSample && knownHosts.readout.needsAttention }

  func restorePairedComputers() {
    guard knownHosts.readout.opened else { return }
    addKnownHosts()
    #if DEBUG
      if !YouGallery.isOn { readOwnComputers() }
    #else
      readOwnComputers()
    #endif
    startHosts()
    NotificationsModel.shared.flushPushHosts()
    NotificationsModel.shared.syncAll()
    resolvePendingMissingHost()
  }

  func continueAfterLocalNetworkNote() {
    defaults.set(true, forKey: "localNetworkNoteShown")
    needsLocalNetworkNote = false
    startHosts()
  }

  /// Whether the local network note was shown, which it is once, before the first direct connection.
  var localNetworkNoteShown: Bool { defaults.bool(forKey: "localNetworkNoteShown") }

  func markLocalNetworkNoteShown() {
    defaults.set(true, forKey: "localNetworkNoteShown")
  }

  /// The name this device gives a host it pairs with: the one chosen in Settings, else the
  /// suggested one.
  var deviceName: String { chosenDeviceName ?? suggestedDeviceName }

  /// The account's name with the model, as "Amigoer's iPhone", or the model alone: iOS gives apps
  /// the user's own name for the device only with an entitlement.
  var suggestedDeviceName: String {
    let model = UIDevice.current.model
    guard let name = account.account?.profile.name else { return model }
    return String(localized: "\(name)'s \(model)")
  }

  /// A link keeps its welcome in memory until the pairing page takes ownership.
  func pairingChannel(_ code: PairingCode, link: PairingStart? = nil) -> RemoteChannel {
    let deviceKeys = deviceKeys
    return RemoteChannel(
      pairing: code, device: PairingDevice(name: deviceName, model: UIDevice.current.model), client: client,
      deviceKey: { try deviceKeys.key() }, store: knownHosts, link: link, relay: account.relayAccess,
      account: account.signedInId.read, cellularOnly: cellularOnly, peers: peerSystem)
  }

  /// 为未登录 daemon 代签发并挂载账号凭证的执行结果。
  enum DaemonAttachOutcome {
    case notNeeded
    case attached
    case deviceLimit(devices: Int?, maxDevices: Int?)
    case issue(PairingError)
    case otherAccount
    case failed
  }

  /// 判断当前客户端是否需要为目标未登录 daemon 代签发账号并纳入设备额度（纯自建中继或私有实例豁免）。
  func needsDaemonAccountAttach(_ snapshot: DaemonAttachSnapshot?) -> Bool {
    guard !localMode, instancePolicy.allowsOfficialDomains, account.isSignedIn, let snapshot else { return false }
    guard snapshot.account == nil else { return false }
    guard snapshot.features.contains(accountAttachFeature) else { return false }
    guard let daemon = snapshot.daemon, !daemon.ownRelayOnly else { return false }
    return true
  }

  func attachDaemonAccount(
    on channel: RemoteChannel, owner: PairingAccount, snapshot: DaemonAttachSnapshot, mode: DaemonDelegationMode,
    isAuthorized: @MainActor @Sendable () -> Bool, commit: () throws -> Bool = { true }
  ) async -> DaemonAttachOutcome {
    guard needsDaemonAccountAttach(snapshot), !lock.locked, owner.isCurrent, isAuthorized() else { return .failed }
    do {
      let result = try await account.attachDaemonAccount(
        on: channel, owner: owner, snapshot: snapshot, mode: mode,
        isAuthorized: {
          !Task.isCancelled && owner.isCurrent && !self.lock.locked && self.needsDaemonAccountAttach(snapshot)
            && isAuthorized()
        }, commit: commit)
      switch result.status {
      case .attached:
        Task { if owner.isCurrent { await account.refresh() } }
        return .attached
      case .alreadySignedIn:
        return .notNeeded
      case .unsupported:
        return .issue(.updateRequired)
      case .otherAccount:
        return .otherAccount
      }
    } catch PairingError.storage {
      return .issue(.storage)
    } catch let error as AccountServiceError where error.code == "device_limit" {
      return .deviceLimit(devices: error.devices, maxDevices: error.maxDevices)
    } catch let error as AccountServiceError where error.status == 409 {
      return .issue(error.code == "device_conflict" && error.reason == "request_revoked" ? .requestRevoked : .conflict)
    } catch let error as AccountServiceError where error.status == 404 || error.status == 405 {
      return .issue(.updateRequired)
    } catch let error as AccountServiceError where error.status == 401 || error.status == 403 {
      return .issue(.authentication)
    } catch is AccountNotSignedIn {
      return .issue(.authentication)
    } catch {
      return .failed
    }
  }

  /// Adds the host a pairing channel was welcomed by, in place of the one with its key, and goes on
  /// on that channel.
  func added(_ host: KnownHost, on channel: RemoteChannel) -> HostModel {
    if let old = allHosts.first(where: { $0.id == host.id }) {
      old.stop()
      allHosts.removeAll { $0.id == old.id }
    }
    let model = HostModel(
      info: host.info, channel: channel, deviceName: host.deviceName, deviceCache: deviceCache,
      drafts: draftStore, accountId: account.signedInId.value)
    model.app = core.rootApp ?? self
    model.remember(host)
    allHosts.append(model)
    // Pairing again replaces a record that could not be read.
    syncOwnRelays()
    model.start()
    model.setForeground(foreground)
    return model
  }

  /// The account's computers the relay lists, the ones this device has among them.
  /// Queries `main` plus active verified regional nodes (including SPKI-pinned bare-IP nodes)
  /// and automatically heals offline already-paired hosts whose public key matches.
  func accountHosts() async -> AccountHosts {
    #if DEBUG
      if PairingGallery.isOn { return .listed(PairingGallery.listed) }
    #endif
    guard instancePolicy.allowsOfficialRelay else { return .unavailable }
    let access = account.relayAccess
    guard account.relayOn else { return .unavailable }
    let owner = account.pairingAccount
    let regions = account.regions
    let (token, endpoints) = await regions.discoveryCredentials(owner: owner)
    guard access.allowed(), owner === account.pairingAccount, owner.isCurrent else { return .unavailable }
    let result = await Discovery.accountHosts(
      endpoints: endpoints, token: token, signedIn: account.signedInId.value != nil, paired: [], regions: regions,
      owner: owner, allowed: access.allowed)
    guard access.allowed(), owner === account.pairingAccount, owner.isCurrent else { return .unavailable }
    if case .listed(let discovered) = result {
      await healOfflineHosts(from: discovered)
    }
    return result
  }

  /// Auto-heals already-paired offline hosts discovered under the current account by updating
  /// their stored official relay metadata, seeding verified regional endpoints, and waking them.
  private func healOfflineHosts(from discovered: [AccountHost]) async {
    guard !discovered.isEmpty else { return }
    let main = account.services.relay
    let byHostId = Dictionary(
      discovered.map { (KnownHost.deviceId($0.publicKey), $0) },
      uniquingKeysWith: { first, _ in first })
    for host in allHosts where host.state != .connected {
      guard let match = byHostId[host.id], let remote = host.remote else { continue }
      await remote.healDiscoveredRelay(from: match, main: main)
    }
  }

  /// Every computer of the account with its state: the relay's list and the account's clients
  /// read at once; nil when the account's clients could not be read.
  func accountComputers() async -> (rows: [AccountComputer], relay: AccountHosts)? {
    async let listing = accountHosts()
    async let reading = account.clients()
    let relay = await listing
    guard let clients = try? await reading else { return nil }
    let listed: [AccountHost]? = if case .listed(let hosts) = relay { hosts } else { nil }
    var known = knownHosts.hosts
    #if DEBUG
      // A gallery's hosts are drawn from fixtures, not kept.
      if PairingGallery.isOn {
        known = PairingGallery.known
      } else if known.isEmpty {
        known = allHosts.map { KnownHost(name: $0.info.name, publicKey: Data($0.id.utf8), addresses: []) }
      }
    #endif
    return (
      AccountComputer.merge(listed: listed, clients: clients, known: known, account: account.signedInId.value), relay
    )
  }

  /// Saves or updates the primary self-hosted relay discovery link (keys stay isolated in Keychain).
  func saveOwnRelayDiscovery(_ link: OwnRelay.Link) throws {
    _ = try ownRelayDiscoveryStore.save(link)
    ownRelayDiscoveries = (try? ownRelayDiscoveryStore.list()) ?? []
    ownRelayDiscoveryRevision += 1
  }

  /// Adds a new self-hosted relay discovery entry to Keychain (up to 8 entries, isolated per-relay keys).
  @discardableResult
  func addOwnRelayDiscovery(_ link: OwnRelay.Link, alias: String? = nil) throws -> OwnRelayDiscoverySummary {
    let added = try ownRelayDiscoveryStore.add(link, alias: alias)
    ownRelayDiscoveries = (try? ownRelayDiscoveryStore.list()) ?? []
    ownRelayDiscoveryRevision += 1
    return added
  }

  /// Updates an existing self-hosted relay discovery entry by `id`.
  @discardableResult
  func updateOwnRelayDiscovery(
    id: String,
    link: OwnRelay.Link? = nil,
    alias: String?? = nil
  ) throws -> OwnRelayDiscoverySummary {
    let updated = try ownRelayDiscoveryStore.update(id: id, link: link, alias: alias)
    ownRelayDiscoveries = (try? ownRelayDiscoveryStore.list()) ?? []
    ownRelayDiscoveryRevision += 1
    return updated
  }

  /// Removes a single saved self-hosted relay discovery entry and deletes its isolated Keychain key.
  func removeOwnRelayDiscovery(id: String) {
    try? ownRelayDiscoveryStore.remove(id: id)
    ownRelayDiscoveries = (try? ownRelayDiscoveryStore.list()) ?? []
    ownRelayDiscoveryRevision += 1
  }

  /// Clears all saved self-hosted relay discovery entries from Keychain.
  func clearOwnRelayDiscovery() {
    try? ownRelayDiscoveryStore.clearAll()
    ownRelayDiscoveries = []
    ownRelayDiscoveryRevision += 1
  }

  /// Queries all saved self-hosted discovery relays independently (sending each relay ONLY its own
  /// access key) and deduplicates discovered hosts by `relayId`.
  func multiOwnRelayHosts(includePaired: Bool = false) async -> MultiOwnRelayHosts {
    let saved = (try? ownRelayDiscoveryStore.links()) ?? []
    guard !saved.isEmpty else { return MultiOwnRelayHosts() }
    let paired: Set<Data> =
      includePaired ? [] : Set(knownHosts.hosts.filter { !$0.wasRemoved }.map(\.publicKey))
    let checkRelay = account.checkRelay
    return await Discovery.ownRelayHosts(links: saved.map(\.link), paired: paired) { relay, url, key in
      try checkRelay(url)
      return try await Discovery.fetchEndpoint(relay, url, key)
    }
  }

  /// Queries saved self-hosted discovery relays and returns the aggregated `OwnRelayHosts` summary.
  func ownRelayHosts(includePaired: Bool = false) async -> OwnRelayHosts {
    let multi = await multiOwnRelayHosts(includePaired: includePaired)
    return multi.summary
  }

  /// Pairs with one of the account's computers through the relay, comparing a code; the computer
  /// is kept once its owner adds this device. With `group`, its code is one of several shown as one.
  /// 同样支持自建中继免账号发现来源（未登录时 `client.account == nil`）。
  func accountPairing(_ host: AccountHost, group: PairGroup? = nil) -> AccountPairing {
    let deviceKeys = deviceKeys
    var client = client
    client.account = account.signedInId.value
    return AccountPairing(
      host: host, group: group, device: PairingDevice(name: deviceName, model: UIDevice.current.model),
      client: client, deviceKey: { try deviceKeys.key() }, store: knownHosts, relay: account.relayAccess)
  }

  /// Do not expose a welcome as an added computer until the reviewed write succeeds.
  func acceptPairingStep(_ step: AccountPairing.Step, review: PairingLinks.ComputerReview) -> AccountPairing.Step? {
    guard case .added(let known) = step else { return step }
    do {
      guard try review.accept(known, store: knownHosts) else {
        review.cancel()
        return nil
      }
      return step
    } catch TransportError.closed {
      return .failed(.unreachable)
    } catch {
      pairingSaveFailed = true
      return .failed(KnownHostStore.isOutOfSpace(error) ? .outOfSpace : .storage)
    }
  }

  /// Connects to a computer an account pairing added, in place of one with its key.
  @discardableResult
  func added(_ host: KnownHost) -> HostModel {
    let deviceKeys = deviceKeys
    let channel = RemoteChannel(
      host: host, client: client, deviceKey: { try deviceKeys.key() }, store: knownHosts, relay: account.relayAccess,
      account: account.signedInId.read, cellularOnly: cellularOnly, peers: peerSystem)
    return added(host, on: channel)
  }

  /// Shows the hosts once a pairing that started on the welcome page is done.
  func showHosts() {
    if !hosts.isEmpty { finishWelcome() }
  }

  // MARK: The example

  /// Whether the welcome page offers the example: only before a first computer. Who finished the
  /// welcome pages once, and removed every computer since, is not offered it.
  var offersSample: Bool {
    phase == .welcome && allHosts.isEmpty && defaults.object(forKey: "welcomeFinished") == nil
      && knownHosts.hosts.isEmpty
  }

  /// Opens the example over the welcome page, with the settings as they are now kept to put back.
  func enterSample() {
    guard sample == nil, offersSample else { return }
    SampleDefaults().keep()
    let sample = AppModel(sample: true)
    sample.language = language
    sample.leaveSample = { [weak self = core.rootApp ?? self] in self?.exitSample(to: $0) }
    let refused: @Sendable () async -> Void = { [weak sample] in await sample?.turnDown() }
    sample.allHosts = [
      HostModel(info: Sample.mac, channel: SampleChannel.mac(refused: refused)),
      HostModel(info: Sample.pc, channel: SampleChannel.pc(refused: refused)),
    ]
    sample.phase = .main
    sample.foreground = foreground
    sample.allHosts.forEach {
      $0.app = sample
      $0.start()
    }
    SiteIcons.shared.paused = true
    Task { [regions = account.regions] in await regions.setForeground(false) }
    self.sample = sample
  }

  /// Re-localizes the example's hosts and channels in place so computer names, session titles and
  /// built-in entries follow the newly shown language without resetting in-session interactions.
  func reloadSampleForLanguage() {
    guard let sample else { return }
    for host in sample.allHosts {
      let nextInfo = host.id == Sample.mac.id ? Sample.mac : Sample.pc
      host.reloadSampleLocalization(info: nextInfo)
    }
  }

  /// Synchronizes notifications, widgets, Control Center controls, Live Activities, or Example
  /// mode data right after `ShownLanguage.show(_:)` has switched the active locale.
  func didApplyShownLanguage() {
    if sample != nil {
      reloadSampleForLanguage()
      return
    }
    language.storeShared()
    languageRevision &+= 1
    NotificationsModel.shared.refreshCategories()
    WidgetCenter.shared.reloadAllTimelines()
    if #available(iOS 18.0, *) {
      ControlCenter.shared.reloadAllControls()
    }
    NotificationsModel.shared.syncLiveActivitiesNow(force: true)
  }

  /// Closes the example for the welcome page, or for the step of it that does what was asked.
  func exitSample(to exit: SampleExit = .welcome) {
    guard let sample else { return }
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    sample.allHosts.forEach { $0.stop() }
    self.sample = nil
    SampleDefaults().restore()
    SiteIcons.shared.paused = false
    Task { [regions = account.regions, foreground] in await regions.setForeground(foreground) }
    switch exit {
    case .welcome: break
    case .addComputer: defaults.set("welcome,choose", forKey: "onboardingSteps")
    case .signIn:
      localMode = false
      defaults.set("welcome,choose,signIn", forKey: "onboardingSteps")
      defaults.set(OnboardingWay.account.rawValue, forKey: "onboardingWay")
    case .link(let url):
      if !openMarketplaceLink(url) { openPairing(url) }
    }
  }

  /// Says that the example cannot do what was tapped, and undoes it.
  func turnDown(_ undo: () -> Void = {}) {
    undo()
    // Over the toast there would be nothing to read: a sheet it came from closes.
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
      scene.keyWindow?.rootViewController?.dismiss(animated: true)
    }
    toast = Toast(
      message: String(localized: "Not available in the example", table: "Yuyu"),
      action: String(localized: "Exit the example", table: "Yuyu")
    ) { [weak self] in self?.leaveSample?(.welcome) }
  }

  /// Keeps the example to the pages it has something to show on.
  private func keepToSample(_ before: [AppSection: [AppRoute]]) {
    for (section, path) in paths {
      guard let exit = path.lazy.compactMap(\.sampleAnswer).first else { continue }
      paths[section] = before[section]
      switch exit {
      case .leave(let exit): leaveSample?(exit)
      case .turnDown: turnDown()
      }
      return
    }
  }

  /// Leaves the welcome pages for the tabs, with or without a host, where the next launch opens too.
  func finishWelcome() {
    do {
      try instanceStore.markInitialSelection()
    } catch {
      if companyServersEnabled && instanceStore.isRecoveryBlocked {
        toast = Toast(message: yuyuText("Couldn’t switch. Try again."), action: String(localized: "OK")) {}
        return
      }
    }
    defaults.set(true, forKey: "welcomeFinished")
    phase = .main
    if let welcomeListing {
      self.welcomeListing = nil
      showListing(welcomeListing)
    }
    applyInstancePolicy()
    companyWatch.restart(refreshingTeams: true)
    teams.restart()
  }

  /// Connects to every host not yet connecting, once the app is in front and the local network
  /// note was shown.
  private func startHosts() {
    guard foreground, localNetworkNoteShown else { return }
    allHosts.forEach { $0.start() }
  }

  /// Whether the hosts are being dialed: in front, past the local network note. Not observed.
  var dialsHosts: Bool { foreground && localNetworkNoteShown }

  var isInFront: Bool { foreground }

  /// Tracks foreground state across all open window scenes so closing or backgrounding one iPad
  /// window never drops host connections while another window remains in the foreground.
  func scenePhaseChanged(from old: ScenePhase, to new: ScenePhase) {
    guard !isRootBacking else {
      setForeground(new != .background)
      return
    }
    if new == .active {
      core.activeSceneIds.insert(windowId)
    } else {
      core.activeSceneIds.remove(windowId)
    }
    pairingLinks.suspended = core.activeSceneIds.isEmpty
    if core.activeSceneIds.isEmpty {
      if old == .active && new != .active {
        genUiDrafts.flushAll()
        NotificationsModel.shared.syncLiveActivitiesNow(force: true)
        overviewStore.flushOnLeavingForeground()
      }
      if (old == .active && pairingLinks.hasTarget) || new == .background { interruptPairing() }
    }
    if new == .background {
      core.foregroundWindowIds.remove(windowId)
    } else {
      core.foregroundWindowIds.insert(windowId)
      if new == .active {
        core.activeWindowId = windowId
      }
    }
    let anyForeground = !core.foregroundWindowIds.isEmpty
    if anyForeground != foreground {
      core.rootApp?.setForeground(anyForeground)
    } else if new == .active && old != .active && foreground {
      core.rootApp?.receiveShares()
    }
  }

  /// In the background a dropped connection waits for the foreground before it is made again.
  func setForeground(_ foreground: Bool) {
    guard self.foreground != foreground else { return }
    self.foreground = foreground
    overviewStore.handleForegroundChange(foreground, in: self)
    // First of all, so that a company sign-in is renewed before anything asks the server.
    account.setForeground(foreground)
    if foreground {
      refreshInstancePolicy()
      companyWatch.restart(refreshingTeams: true)
      teams.foregrounded()
    } else {
      companyWatch.stop()
      teams.pause()
    }
    // While iOS still runs the app after it leaves, the hosts hear the background pace and their
    // pings are answered, so a quick switch keeps the connections.
    if foreground { endBackgroundTask() } else { holdBackgroundTask() }
    // Written before the app is suspended; back in front, what a locked phone refused is tried again.
    deviceCache.flush()
    draftStore.flush()
    if !foreground {
      genUiDrafts.flushAll()
      // Flush host signing keys, ensure dedicated Live Activity key, write the final local Live
      // Activity snapshot, and lock local writes BEFORE informing hosts that the app entered the
      // background so incoming APNs handover updates never race local writes.
      NotificationsModel.shared.prepareForBackground()
    }
    allHosts.forEach { $0.setForeground(foreground) }
    sample?.foreground = foreground
    sample?.allHosts.forEach { $0.setForeground(foreground) }
    // Nothing is read or timed behind the example or while official relay egress is disabled.
    let reads = foreground && sample == nil && phase == .main && instancePolicy.allowsOfficialRelay
    Task { [regions = account.regions] in await regions.setForeground(reads) }
    if foreground {
      allHosts.forEach { $0.requestsMayDiffer() }
      readAgain()
      startHosts()
      receiveShares()
      if account.isSignedIn && sample == nil { Task { await account.refresh() } }
      Task.detached(priority: .utility) { DeviceKeyStore.shared.ensureSharedKeychain() }
      Task { await NotificationsModel.shared.cameForward() }
      NotificationsModel.shared.syncLiveActivitiesNow(force: false)
    }
  }

  private func holdBackgroundTask() {
    guard backgroundTask == .invalid else { return }
    backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Keep connections") { [weak self] in
      self?.endBackgroundTask()
    }
  }

  private func endBackgroundTask() {
    guard backgroundTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(backgroundTask)
    backgroundTask = .invalid
  }

  static var computerNotPairedMessage: String {
    String(localized: "This phone is not paired with that computer.", table: "Yuyu")
  }

  func host(_ id: String) -> HostModel? { hosts.first { $0.info.id == id } }

  /// Where a step's session lives: `taskHost` for a local step, the paired computer for a remote
  /// step, or nil when this phone is not paired with that computer.
  func stepHost(otherHostId: String?, from taskHost: HostModel) -> HostModel? {
    guard let otherHostId, !otherHostId.isEmpty, otherHostId != taskHost.id else { return taskHost }
    return host(otherHostId)
  }

  func stepHost(for sessionId: String, in view: TaskView?, summary: TaskSummary? = nil, from taskHost: HostModel)
    -> HostModel?
  {
    let other = view?.otherHost(of: sessionId) ?? summary?.otherHost(of: sessionId)
    return stepHost(otherHostId: other, from: taskHost)
  }

  func showComputerNotPaired() {
    toast = Toast(message: Self.computerNotPairedMessage, action: String(localized: "OK")) {}
  }

  /// Returns the host only if it is still paired to this device as a recognizable Bot home host.
  func pairedBotHomeHost(_ id: String) -> HostModel? {
    host(id).flatMap { $0.isPairedBotHomeHost ? $0 : nil }
  }

  /// The Bots of all paired computers whose work sessions show in projects unless a session says
  /// otherwise.
  var shownProjectBotIds: Set<String> {
    var ids: Set<String> = []
    for host in hosts {
      for bot in host.bots where bot.showsWorkInProjects {
        ids.insert(bot.id)
      }
    }
    return ids
  }

  /// Builds per-host ownership snapshots for `BotHomeHost.resolve`.
  func botHomeHostSnapshots() -> [BotHomeHostSnapshot] {
    hosts.compactMap { h in
      guard h.isPairedBotHomeHost else { return nil }
      return BotHomeHostSnapshot(
        hostId: h.id,
        pairedDeviceHostIds: h.pairedDeviceHostIds,
        botIds: Set(h.bots.map(\.id)),
        botRequestIds: Set(h.botRequests.map(\.id)),
        workBotRefs: h.summaries.values.compactMap { $0.origin == .botWork ? $0.bot : nil }
      )
    }
  }

  /// Resolves the owning computer host ID for a Bot session running on `sessionHostId`.
  func resolveBotHomeHost(
    for ref: BotSessionRef,
    on sessionHostId: String,
    snapshots: [BotHomeHostSnapshot]? = nil
  ) -> String {
    BotHomeHost.resolve(sessionHostId: sessionHostId, bot: ref) {
      snapshots ?? botHomeHostSnapshots()
    }
  }

  /// Resolves the owning computer host ID using a caller-supplied lazy snapshot cache so loops
  /// build host snapshots at most once per pass (and zero times when every row is same-host).
  func resolveBotHomeHost(
    for ref: BotSessionRef,
    on sessionHostId: String,
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> String {
    BotHomeHost.resolve(sessionHostId: sessionHostId, bot: ref, hosts: snapshotsProvider)
  }

  /// Resolves the owning Bot and its home host for a session's Bot metadata without ever falling
  /// back to a synced Bot with the same ID on another computer when the sender is unrecognized.
  func resolveBot(
    for ref: BotSessionRef,
    fallbackHost: HostModel,
    snapshots: [BotHomeHostSnapshot]? = nil
  ) -> (bot: BotView, host: HostModel)? {
    let homeId = resolveBotHomeHost(for: ref, on: fallbackHost.id, snapshots: snapshots)
    guard let home = pairedBotHomeHost(homeId), let bot = home.bot(ref.botId) else { return nil }
    return (bot, home)
  }

  /// Resolves the Bot chat route for a `bot_main` session when the Bot and its matching chat
  /// exist; returns nil otherwise without falling back to the Bot's default chat.
  func botChatRoute(for session: SessionSummary?, on host: HostModel) -> BotChatRoute? {
    guard let session, session.isBotMain, let owner = session.bot,
      let found = resolveBot(for: owner, fallbackHost: host),
      let chat = found.bot.chats?.first(where: { $0.sessionId == session.id })
    else { return nil }
    return BotChatRoute(hostId: found.host.id, botId: found.bot.id, chatId: chat.id)
  }

  /// Opens a session's matched Bot chat when it is a `bot_main` conversation, otherwise opens
  /// the session itself.
  func openSessionOrBotChat(
    _ sessionId: String,
    on host: HostModel,
    summary: SessionSummary? = nil,
    regular: Bool = false,
    inPlace: Bool = false
  ) {
    if let route = botChatRoute(for: summary ?? host.summary(sessionId), on: host) {
      if inPlace {
        openInPlace(.botChat(route))
      } else {
        open(.botChat(route))
      }
    } else if inPlace {
      let ref = SessionRef(hostId: host.id, sessionId: sessionId)
      prefetch(ref)
      openInPlace(.session(ref))
    } else {
      open(SessionRef(hostId: host.id, sessionId: sessionId), regular: regular)
    }
  }

  /// Opens a Bot work session on its executing computer, or alerts when that computer is unpaired.
  func openBotWorkSession(
    _ sessionId: String?,
    targetHostId: String?,
    fallbackHost: HostModel,
    regular: Bool = false
  ) {
    switch BotWorkSessionTarget.resolve(
      sessionId: sessionId,
      targetHostId: targetHostId,
      fallbackHostId: fallbackHost.id,
      isPaired: { host($0) != nil })
    {
    case .open(let hostId, let id):
      open(SessionRef(hostId: hostId, sessionId: id), regular: regular)
    case .computerNotPaired:
      showComputerNotPaired()
    case nil:
      break
    }
  }

  /// Resolves whether a Bot sender's Inbox row or "Full session" opens a Bot page or its session.
  func inboxBotTarget(for thread: InboxSenderThread) -> InboxBotTarget {
    let host = host(thread.hostId)
    return thread.botTarget(
      summary: host?.summary(thread.latest.sessionId),
      bot: host?.bot(thread.sender.id)
    ) { ref in
      guard let host else { return nil }
      return resolveBot(for: ref, fallbackHost: host)?.host.id
    }
  }

  /// 在首页编辑电脑顺序时重排当前可见主机，同时保留其他账号主机的原槽位。
  func moveHosts(from source: IndexSet, to destination: Int) {
    let shownIds = hosts.map(\.id)
    hostOrder = HomeSequenceOrder.move(from: source, to: destination, shownIds: shownIds, savedOrder: hostOrder)
  }

  /// Moves one computer to another's slot in `hostOrder`.
  func moveHost(_ sourceId: String, to targetId: String) {
    let ids = hosts.map(\.id)
    guard let from = ids.firstIndex(of: sourceId), let to = ids.firstIndex(of: targetId), from != to else { return }
    moveHosts(from: IndexSet(integer: from), to: to > from ? to + 1 : to)
  }

  /// 在首页平铺模式编辑顺序时跨主机重排项目并写入本机持久化顺序。
  func moveFlatProjects(_ shownIds: [String], from source: IndexSet, to destination: Int) {
    homeFlatProjectOrder = HomeSequenceOrder.move(
      from: source, to: destination, shownIds: shownIds, savedOrder: homeFlatProjectOrder
    )
  }

  /// Reorders cross-computer projects within Home's Pinned section and persists the local order.
  func movePinnedProjects(_ shownIds: [String], from source: IndexSet, to destination: Int) {
    homePinnedProjectOrder = HomeSequenceOrder.move(
      from: source, to: destination, shownIds: shownIds, savedOrder: homePinnedProjectOrder
    )
  }

  /// This device's id on every host, which the hosts derive from its key.
  var deviceId: String? {
    isSample ? Sample.deviceId : (try? deviceKeys.key()).map { KnownHost.deviceId($0.publicKey) }
  }

  /// The stack that pages are pushed on: shared by `TabsMain`'s outer `NavigationStack` on iPhone
  /// and `SplitMain`'s detail column on iPad.
  private var stack: AppSection { .home }

  /// The pages on that stack, for a flow that puts its steps on it.
  var stackPath: Binding<[AppRoute]> {
    let stack = stack
    return Binding { [weak self] in
      self?.paths[stack] ?? []
    } set: { [weak self] in
      self?.paths[stack] = $0
    }
  }

  /// Enter the same Overview tab from buttons, old links and notifications.
  func showOverview(_ side: OverviewSide = .overview) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.showOverview(side)
      return
    }
    markWindowActiveIfForeground()
    artifactLink?.cancel()
    resignKeyboardInWindow()
    teams.close()
    selection = nil
    youInList = false
    requestSheet = false
    overviewStore.reviewQueueSheet = false
    overviewStore.exitEditMode()
    overviewStore.side = side
    if teams.shown != nil {
      // Team-only servers have a navigation stack but no computer tabs.
      pendingExternalBackfill = nil
      paths[.home] = [.overview]
    } else {
      section = .inbox
      popToRoot()
    }
  }

  /// Opens a page: over the one in front, or in its place when it is opened from the list beside it.
  func open(_ route: AppRoute) {
    if route == .overview { return showOverview() }
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.open(route)
      return
    }
    markWindowActiveIfForeground()
    if regular && (listActs || route == .settings) {
      openInPlace(route)
      return
    }
    pendingExternalBackfill = nil
    // Dismiss any active keyboard before pushing so it does not linger over the pushed screen
    // or collide with SwiftUI keyboard safe-area layout when popping back.
    resignKeyboardInWindow()
    paths[stack, default: []].append(route)
  }

  /// Takes the page in front away.
  func goBack() {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.goBack()
      return
    }
    markWindowActiveIfForeground()
    guard var path = paths[stack], !path.isEmpty else { return }
    path.removeLast()
    paths[stack] = path
  }

  /// Closes a page. What it waited for can come once it was left or covered: the page in front then stays.
  func closePage(_ page: AppRoute) {
    guard var path = paths[stack], let index = path.lastIndex(of: page) else { return }
    path.remove(at: index)
    paths[stack] = path
  }

  /// Opens what a page made in its place. Once the user has gone elsewhere, the page only closes.
  func finishPage(_ page: AppRoute, open: () -> Void) {
    if paths[stack]?.last == page { open() } else { closePage(page) }
  }

  /// Goes back from a page of a Bot's overview to the chat under the overview.
  func goBackToBotChat() {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.goBackToBotChat()
      return
    }
    let path = paths[stack] ?? []
    let about = path.lastIndex { if case .botAbout = $0 { true } else { false } }
    guard let about else { return goBack() }
    paths[stack] = Array(path.prefix(about))
  }

  /// Opens a page beside the list in place of the one there. Without a list it goes over the page in
  /// front.
  func openInPlace(_ route: AppRoute) {
    if route == .overview { return showOverview() }
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openInPlace(route)
      return
    }
    markWindowActiveIfForeground()
    guard regular else { return open(route) }
    if route == .settings {
      youInList = true
      youAsks += 1
      return
    }
    pendingExternalBackfill = nil
    resignKeyboardInWindow()
    if usesSplitSelection, section == .home, case .session(let ref) = route {
      paths[stack] = []
      selection = ref
    } else if case .artifact = route {
      // An artifact fills the window: it goes over the page in front, which going back shows again.
      paths[stack, default: []].append(route)
    } else {
      selection = nil
      paths[stack] = [route]
    }
    if let page = route.botPage {
      let chatId = page.chatId ?? host(page.ref.hostId)?.bot(page.ref.botId)?.defaultChat?.id ?? "main"
      botChatAsked = BotChatAsked(
        chat: BotFirstMessageTarget(hostId: page.ref.hostId, botId: page.ref.botId, chatId: chatId))
    }
  }

  /// Puts a page in the place of the one in front, such as what a form just made.
  func replaceTop(_ route: AppRoute) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.replaceTop(route)
      return
    }
    var path = paths[stack] ?? []
    if !path.isEmpty { path.removeLast() }
    paths[stack] = path + [route]
  }

  /// Pops the stack in front to its root.
  func popToRoot() {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.popToRoot()
      return
    }
    pendingExternalBackfill = nil
    paths[stack] = []
  }

  /// 判断当前前端导航栈中紧邻栈顶之下的上一级页面是否为指定路由，用于避免重复压栈。
  func isDirectlyBelowCurrent(_ route: AppRoute) -> Bool {
    guard let path = paths[stack], path.count >= 2 else { return false }
    return path[path.count - 2] == route
  }

  /// Whether `ref` is already present on the active navigation stack or as the split detail root.
  func hasInNavigationStack(_ ref: SessionRef) -> Bool {
    if isRootBacking, let active = core.preferredNavigationWindow {
      return active.hasInNavigationStack(ref)
    }
    if usesSplitSelection, selection == ref { return true }
    return (paths[stack] ?? []).contains(.session(ref))
  }

  /// Returns to a workflow's originating conversation: pops back when it is already on the
  /// navigation stack or split detail root, otherwise opens it directly.
  func returnToOriginSession(_ ref: SessionRef) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.returnToOriginSession(ref)
      return
    }
    markWindowActiveIfForeground()
    resignKeyboardInWindow()
    if usesSplitSelection, selection == ref {
      paths[stack] = []
      return
    }
    let path = paths[stack] ?? []
    if let idx = path.lastIndex(of: .session(ref)) {
      paths[stack] = Array(path.prefix(through: idx))
      return
    }
    prefetch(ref)
    if usesSplitSelection {
      paths[stack] = []
      selection = ref
    } else {
      open(.session(ref))
    }
  }

  /// Opens New session as a page of the stack in front, in place of one already on top.
  func startNewSession(_ target: NewSessionTarget = NewSessionTarget()) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.startNewSession(target)
      return
    }
    if case .newSession? = paths[stack]?.last { paths[stack]?.removeLast() }
    var target = target
    target.owner = newSessionOwner
    open(.newSession(target))
  }

  /// Opens the session New session started, in place of New session itself.
  func openStarted(_ ref: SessionRef) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openStarted(ref)
      return
    }
    pendingExternalBackfill = nil
    prefetch(ref)
    if regular, (paths[stack] ?? []).count <= 1 {
      openInPlace(.session(ref))
    } else {
      replaceTop(.session(ref))
    }
  }

  /// Opens a session.
  func open(_ ref: SessionRef, regular: Bool = false) {
    prefetch(ref)
    open(.session(ref))
  }

  /// Navigates from an artifact screen to its session through the single root NavigationStack
  /// path instead of registering nested `.navigationDestination(item:)` modifiers. Pops back when
  /// the target session (or Bot main chat) already sits directly underneath on the stack or as the
  /// split-view selection.
  func openSessionFromArtifact(hostId: String, sessionId: String, hasBackButton: Bool = true) {
    guard let host = host(hostId) else { return }
    let summary = host.summary(sessionId)
    let isBotMain = summary?.isBotMain == true
    let resolvedBot = isBotMain ? summary?.bot.flatMap { resolveBot(for: $0, fallbackHost: host) } : nil
    let matchedChat = resolvedBot?.bot.chat(forSessionId: sessionId)
    let defaultChatId = resolvedBot?.bot.defaultChat?.id
    let isDefaultChat = matchedChat != nil && matchedChat?.id == defaultChatId
    let target = ArtifactSessionNavigation.resolveTarget(
      hostId: hostId,
      sessionId: sessionId,
      isBotMain: isBotMain,
      botHomeHostId: resolvedBot?.host.id ?? summary?.bot?.homeHostId,
      botId: resolvedBot?.bot.id ?? summary?.bot?.botId,
      botChatId: matchedChat?.id,
      isDefaultBotChat: isDefaultChat
    )
    let currentPath = (paths[stack] ?? []).map(\.artifactNavigationRoute)
    let splitSelection = selection.map { ($0.hostId, $0.sessionId) }
    switch ArtifactSessionNavigation.plan(
      target: target,
      currentPath: currentPath,
      splitSelection: splitSelection,
      defaultBotChatId: defaultChatId,
      hasBackButton: hasBackButton
    ) {
    case .popBack:
      goBack()
    case .push(.session(let targetHostId, let targetSessionId)):
      open(SessionRef(hostId: targetHostId, sessionId: targetSessionId))
    case .push(.bot(let homeHostId, let botId)):
      prefetch(SessionRef(hostId: hostId, sessionId: sessionId))
      open(.bot(BotRef(hostId: homeHostId, botId: botId)))
    case .push(.botChat(let homeHostId, let botId, let chatId)):
      prefetch(SessionRef(hostId: hostId, sessionId: sessionId))
      open(.botChat(BotChatRoute(hostId: homeHostId, botId: botId, chatId: chatId)))
    }
  }

  /// Preserves the active screen across live compact <-> regular transitions (such as folding or
  /// unfolding iPhone Duo or resizing an iPad split window) so open sessions and pushed routes
  /// never drop back to root.
  func adaptNavigation(toRegular nextRegular: Bool) {
    guard regular != nextRegular else { return }
    regular = nextRegular
    moveYou()
    if !nextRegular {
      // Regular -> Compact (folding): move the selected session onto the shared compact
      // NavigationStack so TabsMain opens on the exact same screen.
      adaptSplitSelection(enabled: false)
    }
  }

  /// Moves You between the shared stack and the list, with the page it opened: under that page on a
  /// compact width, in the list beside it on a regular one.
  private func moveYou() {
    let path = paths[stack] ?? []
    if regular {
      guard path.first == .settings else { return }
      paths[stack] = Array(path.dropFirst())
      youInList = true
    } else if youInList {
      youInList = false
      if selection == nil, path.first?.isUnderYou ?? true { paths[stack] = [.settings] + path }
    }
  }

  /// Updates whether `SplitMain` can dock two columns, promoting a single root-level
  /// pushed session into `selection` when entering 2-column mode and demoting `selection` onto
  /// `paths[.home]` when narrowing to single-column regular mode.
  func adaptSplitSelection(enabled: Bool) {
    let changed = usesSplitSelection != enabled
    usesSplitSelection = enabled
    if enabled {
      guard changed else { return }
      if section == .home {
        if let stack = paths[.home], stack.count == 1, case .session(let ref) = stack[0] {
          selection = ref
          paths[.home] = []
        }
      } else if !(paths[.home]?.isEmpty ?? true) {
        selection = nil
      }
    } else if let ref = selection {
      selection = nil
      let existing = paths[.home] ?? []
      paths[.home] = [.session(ref)] + existing
      section = .home
    }
  }

  /// Asks the host for a session as soon as it is tapped, before its screen is laid out.
  func prefetch(_ ref: SessionRef) {
    star.countOpen()
    host(ref.hostId)?.session(ref.sessionId).prefetch()
  }

  /// Opens a task's page on the stack in front.
  func open(_ task: TaskRef) {
    open(.task(task))
  }

  /// Opens a Bot's main coordinator chat on the stack in front.
  func open(_ bot: BotRef) {
    open(.bot(bot))
  }

  /// Opens the document a round of a task handed in, for review, over the page in front.
  func openDocument(of task: TaskRef, roundId: String, toReview: Bool = false) {
    open(.taskDocument(task, roundId: roundId, toReview: toReview))
  }

  /// Opens the artifact of a link on a page of `host`, which alone may have it, once that is connected.
  func openArtifact(_ link: ArtifactLink, on host: HostModel?) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openArtifact(link, on: host)
      return
    }
    guard let host else {
      toast = Toast(message: String(localized: "Could not open this artifact"), action: String(localized: "Close")) {}
      return
    }
    guard host.state.isConnected else { return follow(link, only: host.id) }
    artifactLink?.cancel()
    open(.artifact(hostId: host.id, id: link.id, sheet: nil, place: link.place))
  }

  /// Opens the artifact of a link once a computer that has it is connected, and says when that takes time or fails.
  /// A link that still waits gives way to the next. `only` is the computer whose page has the link; one from
  /// elsewhere is looked for on each, the computer in front first.
  private func follow(_ link: ArtifactLink, only: String? = nil) {
    artifactLink?.cancel()
    let first =
      only ?? focusedSession?.hostId ?? selection?.hostId ?? hostFilter ?? (hosts.count == 1 ? hosts.first?.id : nil)
    // It goes when the wait ends, which is well before its own time.
    let opening = Toast(
      message: String(localized: "Opening artifact…", table: "Yuyu"), action: String(localized: "Cancel"), seconds: 60
    ) { [weak self] in self?.artifactLink?.cancel() }
    let search = ArtifactLinkSearch(only: only, first: first) { [weak self] in
      var computers: [ArtifactLinkSearch.Computer] = []
      for host in self?.hosts ?? [] { computers.append(.init(id: host.id, standing: await host.linkStanding)) }
      return computers
    } has: { [weak self] id in
      guard let host = self?.host(id) else { throw CancellationError() }
      return try await host.hasArtifact(link.id)
    } onWait: { [weak self] in
      self?.toast = opening
    }
    artifactLink = Task {
      let outcome = try? await search.run()
      // Another note may have taken its place.
      if toast?.id == opening.id { toast = nil }
      if let outcome { show(outcome, of: link, only: only, first: first) }
    }
  }

  private func show(_ outcome: ArtifactLinkSearch.Outcome, of link: ArtifactLink, only: String?, first: String?) {
    let name = { (id: String) in self.host(id)?.displayName ?? "" }
    let note: String
    switch outcome {
    case .found(let id):
      if let first, id != first {
        let message = String(localized: "Opened artifact from \(name(id))", table: "Yuyu")
        toast = Toast(message: message, action: String(localized: "Close")) {}
      }
      return open(.artifact(hostId: id, id: link.id, sheet: nil, place: link.place))
    case .offline(let id):
      host(id)?.actionError = String(localized: "\(name(id)) is offline.")
      return
    case .unanswered(let ids):
      let message =
        ids.count == 1
        ? String(localized: "Can't open this artifact yet. \(name(ids[0])) hasn't answered.", table: "Yuyu")
        : String(localized: "Can't open this artifact yet. Some computers haven't answered.", table: "Yuyu")
      toast = Toast(message: message, action: String(localized: "Try again"), seconds: 8) { [weak self] in
        // After this note is gone, or it would take the next one with it.
        Task { self?.retry(link, only: only) }
      }
      return
    case .noComputers:
      note = String(localized: "Could not open this artifact")
    case .allOffline:
      note = String(localized: "All computers are offline. Connect a computer to open this artifact.", table: "Yuyu")
    case .missing(let id?):
      note = String(
        localized: "Artifact not found on \(name(id)). It may have been deleted or created on another computer.",
        table: "Yuyu")
    case .missing(nil):
      note = String(
        localized: "Artifact not found. It may have been deleted or created on another computer.", table: "Yuyu")
    case .missingWithOffline:
      note = String(
        localized: "Artifact not found on connected computers. Some computers are offline.", table: "Yuyu")
    }
    toast = Toast(message: note, action: String(localized: "Close")) {}
  }

  private func retry(_ link: ArtifactLink, only: String?) {
    // By itself the app waits longer each time before it dials a computer again.
    for host in hosts where !host.state.isConnected { host.retry() }
    follow(link, only: only)
  }

  func openMarketplaceLink(_ url: URL) -> Bool {
    guard MarketplaceLink.recognizes(url) else { return false }
    let link = MarketplaceLink(url)
    if phase == .welcome {
      welcomeListing = link
      marketplaceNotice =
        link == nil
        ? String(localized: "Invalid Marketplace link. Check the author and listing name.", table: "Yuyu")
        : String(localized: "Connect a computer to open this Marketplace listing.", table: "Yuyu")
    } else if let link {
      showListing(link)
    } else {
      let message = String(localized: "Invalid Marketplace link. Check the author and listing name.", table: "Yuyu")
      toast = Toast(message: message, action: String(localized: "Close")) {}
    }
    return true
  }

  private func showListing(_ link: MarketplaceLink) {
    pendingExternalBackfill = nil
    teams.close()
    section = .home
    selection = nil
    paths[.home] = [.marketplace(hostId: nil, tab: .all, link: link)]
  }

  /// 处理来自小组件、灵动岛或推送通知的深链：`kettu://usage?host=<id>`、
  /// `kettu://session?host=<id>&id=<id>`、`kettu://task?host=<id>&id=<id>`、`kettu://routines?host=<id>`、
  /// `kettu://bot?host=<id>&id=<id>`、`kettu://project?host=<id>&path=<path>` 或配对链接。
  func handle(_ url: URL, regular: Bool) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.handle(url, regular: active.usesSplitSelection)
      return
    }
    markWindowActiveIfForeground()
    if isSample {
      leaveSample?(.link(url))
      return
    }
    artifactLink?.cancel()
    pendingMissingHost = nil
    if openMarketplaceLink(url) { return }
    if let address = ArtifactLink.address(from: url) {
      if let link = ArtifactLink(address) { return follow(link) }
      let message = String(localized: "Invalid artifact link.", table: "Yuyu")
      toast = Toast(message: message, action: String(localized: "Close")) {}
      return
    }
    if openInvite(url) || openPairing(url) { return }
    guard url.scheme == YuyuBrand.urlScheme, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return }
    let query = Dictionary(
      (parts.queryItems ?? []).compactMap { item in item.value.map { (item.name, $0) } },
      uniquingKeysWith: { a, _ in a })
    switch url.host() {
    case "home":
      teams.close()
      section = .home
      popToRoot()
    case "inbox", "overview":
      let side: OverviewSide = url.host() == "inbox" ? .inbox : .overview
      switch OverviewLink(side: side, query: query) {
      case .root(let side): showOverview(side)
      case .message(let host, let item, let session):
        openExternalInboxItem(hostId: host, itemId: item, sessionId: session)
      case .workflow(let host, let id): openOverviewDetail(.workflow(hostId: host, taskId: id))
      case .routine(let host, let id): openOverviewDetail(.routine(hostId: host, routineId: id))
      case .session(let host, let id): openOverviewDetail(.session(hostId: host, sessionId: id))
      }
    case "usage":
      openExternalUsage(hostId: query["host"])
    case "routines":
      openExternalRoutines(hostId: query["host"])
    case "session":
      guard let hostId = query["host"], let id = query["id"] else { return }
      openExternalSession(
        hostId: hostId,
        sessionId: id,
        regular: regular,
        hintRoutine: query["kind"] == "routine",
        revealRequestId: query["request"]
      )
    case "bot-deliverable":
      guard let hostId = query["host"] else { return }
      guard let targetHost = host(hostId) else {
        return offerOwnComputer(hostId) { $0.handle(url, regular: $0.usesSplitSelection) }
      }
      let requestId = query["request"]
      if let sessionId = query["session"], !sessionId.isEmpty {
        openExternalSession(
          hostId: hostId,
          sessionId: sessionId,
          regular: regular,
          hintRoutine: false,
          revealRequestId: requestId
        )
      } else if let botId = query["bot"], !botId.isEmpty {
        let chatId = targetHost.bot(botId)?.defaultChat?.id ?? "main"
        open(.botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: chatId, revealRequestId: requestId)))
      }
      if let artifactId = query["artifact"], !artifactId.isEmpty {
        let context: DeliverableArtifactContext? =
          targetHost.supportsPersonalAgent
          ? DeliverableArtifactContext(
            sourceHostId: query["sourceHost"],
            sessionId: query["session"],
            assistantBotId: query["bot"] ?? targetHost.personalBotId,
            title: query["title"],
            version: query["version"].flatMap(Int.init),
            kind: nil
          )
          : nil
        open(.artifact(hostId: hostId, id: artifactId, sheet: nil, place: nil, deliverable: context))
      }
    case "task":
      guard let hostId = query["host"], let id = query["id"] else { return }
      openExternalTask(hostId: hostId, taskId: id, regular: regular)
    case "bot":
      guard let hostId = query["host"], let id = query["id"] else { return }
      openExternalBot(BotRef(hostId: hostId, botId: id), writes: query["write"] != nil)
    case "project":
      guard let hostId = query["host"], let path = query["path"] else { return }
      guard host(hostId) != nil else {
        return offerOwnComputer(hostId) { $0.handle(url, regular: $0.usesSplitSelection) }
      }
      teams.close()
      section = .home
      selection = nil
      paths[.home] = [.project(hostId: hostId, path: path)]
    case "new-session":
      teams.close()
      section = .home
      startNewSession(
        NewSessionTarget(hostId: query["host"].flatMap { host($0)?.id }, projectPath: query["path"]))
    default: break
    }
  }

  /// Handles an external link or notification whose target computer is not among visible hosts.
  private func offerOwnComputer(_ hostId: String, retry: @escaping (AppModel) -> Void) {
    switch MissingComputerDisposition.resolve(
      hostId: hostId,
      ownComputerIds: Set(ownComputers.map(\.id)),
      otherAccountHostIds: Set(otherAccountHosts.map(\.id)),
      knownHostsOpened: knownHosts.readout.opened,
      ownComputersOpened: !activeInstance.isPrivate || core.ownComputersOpened)
    {
    case .pickOwnComputer:
      pickingComputer = true
    case .otherAccount:
      toast = Toast(message: ClosingReason.otherAccount.notice, action: String(localized: "OK")) {}
    case .waitForReadout:
      pendingMissingHost = PendingMissingHost(hostId: hostId, retry: retry)
    case .notPaired:
      showComputerNotPaired()
    }
  }

  private func resolvePendingMissingHost() {
    guard knownHosts.readout.opened, !activeInstance.isPrivate || core.ownComputersOpened else { return }
    for window in core.allModels {
      guard let pending = window._pendingMissingHost else { continue }
      window._pendingMissingHost = nil
      pending.retry(window)
    }
  }

  private func openOverviewDetail(_ route: OverviewDetailRoute) {
    pendingMissingHost = nil
    guard pairedBotHomeHost(route.hostId) != nil else {
      return offerOwnComputer(route.hostId) { $0.openOverviewDetail(route) }
    }
    showOverview()
    open(.overviewDetail(route))
  }

  /// A cold launch can precede the inbox snapshot. Preserve both identifiers until it arrives.
  func openExternalInboxItem(hostId: String, itemId: String, sessionId: String?) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openExternalInboxItem(hostId: hostId, itemId: itemId, sessionId: sessionId)
      return
    }
    pendingMissingHost = nil
    guard pairedBotHomeHost(hostId) != nil else {
      return offerOwnComputer(hostId) { $0.openExternalInboxItem(hostId: hostId, itemId: itemId, sessionId: sessionId) }
    }
    let item = agentInbox.item(hostId: hostId, itemId: itemId)?.item
    if let sessionId, let item, item.sessionId != sessionId {
      return openExternalSession(hostId: hostId, sessionId: sessionId, regular: usesSplitSelection)
    }
    showOverview(.inbox)
    paths[stack] = [.inboxDetail(.message(hostId: hostId, itemId: itemId, sessionId: sessionId ?? item?.sessionId))]
  }

  /// 外部入口（通知、灵动岛、小组件、分享）打开会话：按归属合成容器返回栈并保留热启动上下文。
  func openExternalSession(
    hostId: String,
    sessionId: String,
    regular: Bool,
    hintRoutine: Bool = false,
    revealRequestId: String? = nil
  ) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openExternalSession(
        hostId: hostId, sessionId: sessionId, regular: active.usesSplitSelection, hintRoutine: hintRoutine,
        revealRequestId: revealRequestId)
      return
    }
    artifactLink?.cancel()
    pendingMissingHost = nil
    guard let host = host(hostId) else {
      return offerOwnComputer(hostId) {
        $0.openExternalSession(
          hostId: hostId, sessionId: sessionId, regular: $0.usesSplitSelection,
          hintRoutine: hintRoutine, revealRequestId: revealRequestId)
      }
    }
    teams.close()
    let ref = SessionRef(hostId: hostId, sessionId: sessionId)
    prefetch(ref)
    if let revealRequestId, !revealRequestId.isEmpty {
      host.session(sessionId).revealDeliverable(requestId: revealRequestId)
    }
    let context = externalSessionContext(host: host, sessionId: sessionId)

    if regular && usesSplitSelection {
      pendingExternalBackfill = nil
      if let context, context.origin == .botMain, let botId = context.botId, context.botKnown {
        let homeId = context.botHomeHostId ?? hostId
        section = .home
        selection = nil
        let botRoute = AppRoute.bot(BotRef(hostId: homeId, botId: botId))
        if let chatId = context.botChatId, !chatId.isEmpty {
          paths[.home] = [botRoute, .botChat(BotChatRoute(hostId: homeId, botId: botId, chatId: chatId))]
        } else {
          paths[.home] = [botRoute]
        }
        return
      }
      section = .home
      paths[.home] = []
      selection = ref
      return
    }

    if let foldKey = ExternalNavigationPlanner.projectFoldKeyToExpand(
      context: context, projectStyle: homeProjectStyle)
    {
      folds.set(key: foldKey, open: true)
    }

    let action = ExternalNavigationPlanner.planSession(
      currentTab: section.externalTab,
      currentStacks: externalStacks(),
      hostId: hostId,
      sessionId: sessionId,
      context: context,
      hintRoutine: hintRoutine,
      projectStyle: homeProjectStyle)
    applyExternalNavigation(action, backfillSession: (hostId: hostId, sessionId: sessionId))
  }

  /// Opens a Bot's chat over Home from outside the app, its composer in focus when `writes`. `text`
  /// goes into the first message of a Bot nobody wrote to yet.
  func openExternalBot(_ ref: BotRef, text: String? = nil, writes: Bool = false) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openExternalBot(ref, text: text, writes: writes)
      return
    }
    artifactLink?.cancel()
    pendingMissingHost = nil
    guard let host = host(ref.hostId) else {
      return offerOwnComputer(ref.hostId) { $0.openExternalBot(ref, text: text, writes: writes) }
    }
    teams.close()
    section = .home
    selection = nil
    let chat = host.bot(ref.botId)?.defaultChat
    if let text, !text.isEmpty {
      paths[.home] = [
        .botChat(BotChatRoute(hostId: ref.hostId, botId: ref.botId, chatId: chat?.id ?? "main", draftQuote: text))
      ]
    } else {
      paths[.home] = [.bot(ref)]
    }
    if writes, let sessionId = host.bot(ref.botId)?.mainSessionId ?? chat?.sessionId {
      host.session(sessionId).focusComposer = true
    }
  }

  /// 外部入口打开 Workflow 任务页：已知所属项目时将项目页合成在返回栈下方。
  func openExternalTask(hostId: String, taskId: String, regular: Bool) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openExternalTask(hostId: hostId, taskId: taskId, regular: active.usesSplitSelection)
      return
    }
    artifactLink?.cancel()
    pendingMissingHost = nil
    guard let host = host(hostId) else {
      return offerOwnComputer(hostId) {
        $0.openExternalTask(hostId: hostId, taskId: taskId, regular: $0.usesSplitSelection)
      }
    }
    teams.close()
    if regular && usesSplitSelection {
      pendingExternalBackfill = nil
      section = .home
      selection = nil
      paths[.home] = [.task(TaskRef(hostId: hostId, taskId: taskId))]
      return
    }

    let projectPath = host.tasks[taskId]?.projectPath
    let projectKnown = projectPath.map { isActiveProject(host: host, path: $0) } ?? false
    let action = ExternalNavigationPlanner.planTask(
      currentTab: section.externalTab,
      currentStacks: externalStacks(),
      hostId: hostId,
      taskId: taskId,
      projectPath: projectPath,
      projectKnown: projectKnown)
    applyExternalNavigation(action, backfillSession: nil)
  }

  /// Usage has its own computer selector. A subscription alert always opens its
  /// verified sender, even when Home shows all computers or the same computer.
  func openExternalUsage(hostId: String?, scopeToSender: Bool = false, agent: String? = nil) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openExternalUsage(hostId: hostId, scopeToSender: scopeToSender, agent: agent)
      return
    }
    artifactLink?.cancel()
    pendingMissingHost = nil
    pendingExternalBackfill = nil
    let scoped = ExternalNavigationPlanner.needsHostScopedPush(
      targetHostId: hostId, currentHostFilter: hostFilter)
    section = .home
    if selection != nil { selection = nil }
    paths[.home] = [
      .usage(hostId: scopeToSender || scoped ? hostId : nil, agent: agent, request: UsageRequest(part: .quota))
    ]
  }

  /// Push a scoped page only when the computer filter would hide the requested routine.
  func openExternalRoutines(hostId: String?) {
    if isRootBacking, let active = core.preferredNavigationWindow {
      active.openExternalRoutines(hostId: hostId)
      return
    }
    artifactLink?.cancel()
    pendingMissingHost = nil
    pendingExternalBackfill = nil
    let needsScopedPush = ExternalNavigationPlanner.needsHostScopedPush(
      targetHostId: hostId, currentHostFilter: hostFilter)
    section = .library
    if selection != nil { selection = nil }
    paths[.home] = [.routines(hostId: needsScopedPush ? hostId : nil)]
  }

  /// Cold-launch backfill: once a session's summary arrives, inserts its parent container pages.
  func backfillExternalSessionIfNeeded(hostId: String, sessionId: String, sessionView: SessionView? = nil) {
    guard !usesSplitSelection,
      let pending = pendingExternalBackfill,
      pending.hostId == hostId,
      pending.sessionId == sessionId
    else { return }
    guard section == pending.section, let host = host(hostId) else {
      pendingExternalBackfill = nil
      return
    }
    let currentStack = paths[.home] ?? []
    let canBackfillRoutinePlaceholder = section == .library && currentStack.count == 2
    guard currentStack.count == 1 || canBackfillRoutinePlaceholder else {
      pendingExternalBackfill = nil
      return
    }
    guard let context = externalSessionContext(host: host, sessionId: sessionId, sessionView: sessionView) else {
      return
    }
    if let foldKey = ExternalNavigationPlanner.projectFoldKeyToExpand(
      context: context, projectStyle: homeProjectStyle)
    {
      folds.set(key: foldKey, open: true)
    }
    guard
      let planned = ExternalNavigationPlanner.backfillSession(
        tab: pending.section.externalTab,
        currentStack: currentStack.map(\.externalRoute),
        context: context,
        projectStyle: homeProjectStyle)
    else {
      // 若已拿到完整摘要仍无需补栈（如项目已删除或跨 Tab 属于 Routine），停止等待避免重复计算。
      if host.summaries[sessionId] != nil,
        context.origin != .routine || context.routineId != nil
      {
        pendingExternalBackfill = nil
      }
      return
    }

    let parentRoutes = planned.dropLast().compactMap(appRoute(for:))
    guard !parentRoutes.isEmpty, let leaf = currentStack.last else {
      pendingExternalBackfill = nil
      return
    }
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction) {
      paths[.home] = parentRoutes + [leaf]
    }
    pendingExternalBackfill = nil
  }

  private struct PendingExternalBackfill: Equatable {
    var section: AppSection
    var hostId: String
    var sessionId: String
  }

  private func applyExternalNavigation(
    _ action: ExternalNavigationAction,
    backfillSession: (hostId: String, sessionId: String)?
  ) {
    switch action {
    case .keepCurrent:
      return
    case .replace(let tab, let plannedStack, let needsBackfill):
      resignKeyboardInWindow()
      let targetSection = AppSection(tab)
      let existingStack = section == targetSection ? (paths[.home] ?? []) : []
      let resolved = resolveAppRoutes(plannedStack, preservingFrom: existingStack)
      section = targetSection
      paths[.home] = resolved
      if needsBackfill, let backfillSession {
        pendingExternalBackfill = PendingExternalBackfill(
          section: targetSection, hostId: backfillSession.hostId, sessionId: backfillSession.sessionId)
      } else {
        pendingExternalBackfill = nil
      }
    }
  }

  private func externalStacks() -> [ExternalNavTab: [ExternalNavRoute]] {
    [section.externalTab: (paths[.home] ?? []).map(\.externalRoute)]
  }

  /// 将纯逻辑规划结果还原为真实 `AppRoute` 数组，并无损保留与现有栈重合的前缀节点。
  private func resolveAppRoutes(_ planned: [ExternalNavRoute], preservingFrom existing: [AppRoute]) -> [AppRoute] {
    var prefixCount = 0
    let limit = min(planned.count, existing.count)
    while prefixCount < limit, existing[prefixCount].externalRoute == planned[prefixCount] {
      prefixCount += 1
    }
    let preserved = Array(existing.prefix(prefixCount))
    let appended = planned.dropFirst(prefixCount).compactMap(appRoute(for:))
    return preserved + appended
  }

  private func appRoute(for route: ExternalNavRoute) -> AppRoute? {
    switch route {
    case .project(let hostId, let path):
      .project(hostId: hostId, path: path)
    case .noProject(let hostId):
      .noProject(hostId: hostId)
    case .session(let hostId, let sessionId):
      .session(SessionRef(hostId: hostId, sessionId: sessionId))
    case .task(let hostId, let taskId):
      .task(TaskRef(hostId: hostId, taskId: taskId))
    case .bot(let hostId, let botId):
      .bot(BotRef(hostId: hostId, botId: botId))
    case .botChat(let hostId, let botId, let chatId):
      .botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: chatId))
    case .routines(let hostId):
      .routines(hostId: hostId)
    case .routine(let hostId, let routineId):
      .routine(hostId: hostId, routineId: routineId)
    case .routineRun(let hostId, let sessionId):
      routineRunRef(hostId: hostId, sessionId: sessionId).map(AppRoute.routineRun)
        ?? .session(SessionRef(hostId: hostId, sessionId: sessionId))
    case .other:
      nil
    }
  }

  private func isActiveProject(host: HostModel, path: String) -> Bool {
    guard !path.isEmpty else { return false }
    return host.projects.contains { $0.path == path && $0.archivedAt == nil }
  }

  /// 从主机缓存摘要或会话详情提取外部路由所需的归属上下文。
  private func externalSessionContext(
    host: HostModel,
    sessionId: String,
    sessionView: SessionView? = nil
  ) -> ExternalSessionContext? {
    let summary = host.summaries[sessionId]
    guard summary != nil || sessionView != nil else { return nil }
    let origin = summary?.origin ?? sessionView?.origin ?? .user
    let projectPath = summary?.projectPath ?? sessionView?.projectPath ?? ""
    let projectKnown = isActiveProject(host: host, path: projectPath)
    // 仅有 SessionView 且未命中项目列表时，无法判断是否为 scratch 无项目会话，暂等摘要同步后再补栈。
    if summary == nil, (origin == .user || origin == .subagent), !projectKnown {
      return nil
    }
    let botRef = summary?.bot ?? sessionView?.bot
    let botId = botRef?.botId
    let resolvedBotHomeId = botRef.map { resolveBotHomeHost(for: $0, on: host.id) } ?? host.id
    let botHomeHostId = botRef != nil ? resolvedBotHomeId : nil
    let resolvedBot = botId.flatMap { self.pairedBotHomeHost(resolvedBotHomeId)?.bot($0) }
    let botKnown = resolvedBot != nil
    // The Bot's own page is its main chat, so only another chat goes on top of it.
    let botChat = origin == .botMain ? resolvedBot?.chat(forSessionId: sessionId) : nil
    let botChatId = botChat?.id == resolvedBot?.defaultChat?.id ? nil : botChat?.id
    let routineId = sessionView?.routine?.routineId ?? routineMatch(hostId: host.id, sessionId: sessionId)?.routine.id
    return ExternalSessionContext(
      hostId: host.id,
      sessionId: sessionId,
      origin: origin,
      projectPath: projectPath,
      scratch: summary?.scratch ?? false,
      parentId: summary?.parentId ?? sessionView?.parentId,
      taskId: summary?.task?.taskId,
      botId: botId,
      botHomeHostId: botHomeHostId,
      botChatId: botChatId,
      routineId: routineId,
      projectKnown: projectKnown,
      botKnown: botKnown)
  }

  /// 在已拉取的例行任务列表中反查与某运行会话匹配的 Routine 与 RoutineRun。
  private func routineMatch(hostId: String, sessionId: String) -> (routine: Routine, run: RoutineRun)? {
    guard let routines = requests.routines.lists[hostId]?.routines else { return nil }
    for routine in routines {
      if let active = routine.activeRun, active.sessionId == sessionId {
        return (routine, active)
      }
      if let last = routine.lastRun, last.sessionId == sessionId {
        return (routine, last)
      }
    }
    return nil
  }

  private func routineRunRef(hostId: String, sessionId: String) -> RoutineRunRef? {
    guard let host = host(hostId), let match = routineMatch(hostId: hostId, sessionId: sessionId) else { return nil }
    return RoutineRunRef(host: host, routine: match.routine, run: match.run, sessionId: sessionId)
  }

  /// Both the welcome page and the tabs defer any pairing work until the link is reviewed.
  @discardableResult
  func openPairing(_ url: URL) -> Bool {
    guard let request = pairingLinks.open(url) else { return false }
    openedPairing = request
    return true
  }

  /// Stops reaching a host and forgets it on this device; on the host only the notifications to
  /// this device stop. With no host left and no account, the app starts over at the welcome page,
  /// as on first launch.
  func remove(_ host: HostModel) {
    if isSample { return turnDown() }
    if let signer = knownHosts.hosts.first(where: { $0.id == host.id })?.signingId {
      NotificationsModel.shared.clearSubscriptionAlerts(signedBy: signer)
    }
    // Retire the stored pairing before waiting for notification deregistration.
    if host.remote != nil {
      do {
        try knownHosts.remove(host.id)
      } catch {
        // It comes back on the next launch; there is nothing on screen to retry from.
        Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "hosts").error(
          "Could not forget a host")
      }
    }
    // The host stops notifying this device first, while it can still be told.
    overviewStore.discardPendingAnswers(hostId: host.id)
    overview.clear(hostId: host.id)
    Task {
      await NotificationsModel.shared.forget(host)
      host.stop()
    }
    host.deleteCache()
    prunePendingShares(forHost: host.id)
    agentInbox.removeHost(host.id)
    genUiDrafts.removeHost(host.id)
    SwarmSessionModel.removeHost(host.id)
    SwarmUiState.shared.removeHost(host.id)
    allHosts.removeAll { $0.id == host.id }
    let removedId = host.id
    let remainingOwnRelays = allHosts.flatMap(\.ownRelayEndpoints)
    Task {
      await account.regions.removeHost(removedId)
      await account.regions.registerOwnRelays(remainingOwnRelays)
    }
    clearSelectionAcrossWindows { $0.hostId == host.id }
    if hostFilter == host.id { hostFilter = nil }
    hostOrder = HomeSequenceOrder.removing(host.id, from: hostOrder)
    let prefix = "\(host.id)/"
    if homeFlatProjectOrder.contains(where: { $0.hasPrefix(prefix) }) {
      homeFlatProjectOrder.removeAll { $0.hasPrefix(prefix) }
    }
    if homePinnedProjectOrder.contains(where: { $0.hasPrefix(prefix) }) {
      homePinnedProjectOrder.removeAll { $0.hasPrefix(prefix) }
    }
    folds.clearEvery(hostId: host.id)
    botChatOrders.removeHost(host.id)
    let beforeFocus = focusedSession
    for window in core.allModels {
      window.sessionFocusStack.removeAll { $0.ref.hostId == host.id }
    }
    if focusedSession != beforeFocus, foreground {
      NotificationsModel.shared.syncLiveActivitiesNow(force: true)
    }
    if allHosts.isEmpty && !account.isSignedIn && !knownHosts.readout.needsAttention {
      defaults.set(false, forKey: "welcomeFinished")
      phase = .welcome
    }
  }

  /// Archives a session, closes it if it is open, and offers to undo for a few seconds; with
  /// `subSessions` false what hangs under it stays in the list. Archiving clears any pin and
  /// Undo restores the pin with the place it had.
  func archive(_ host: HostModel, _ summary: SessionSummary, subSessions: Bool = true) {
    if isSample { return turnDown() }
    let target = navigationTarget
    let previousPin = summary.effectivePinScope
    let note = Toast(message: String(localized: "Archived \u{201C}\(summary.shownTitle)\u{201D}")) {
      host.unarchive(summary.id, restorePin: previousPin)
    }
    host.archive(summary.id, subSessions: subSessions) { [weak target] in
      if target?.toast?.id == note.id { target?.toast = nil }
    }
    let archived = SessionRef(hostId: host.id, sessionId: summary.id)
    clearSelectionAcrossWindows { $0 == archived }
    target.toast = note
  }
}

extension UIDevice {
  /// Canonical OS platform string reported in remote hellos, account client registration, and
  /// problem reports (e.g. `"iOS 27.3"` or `"iPadOS 27.3"`).
  var canonicalPlatform: String {
    DevicePlatform.appleClient(
      systemName: systemName, systemVersion: systemVersion, isPad: userInterfaceIdiom == .pad)
  }
}

extension KnownHost {
  /// The host as the lists show it; the protocol does not say whether a Mac is a laptop.
  var info: HostInfo {
    let system = platform.map(DevicePlatform.name).flatMap { $0.isEmpty ? nil : $0 }
    let isLinux = platform.flatMap(DevicePlatform.family) == .linux
    let main = CloudServices.current.relay
    return HostInfo(
      id: id, name: name, kind: isLinux ? .server : .desktop, system: system, version: version,
      ownRelay: relay?.ownEndpoint(main: main)?.url)
  }
}

/// A short note at the bottom of the screen, with an action that undoes what it reports.
struct Toast: Identifiable {
  let id = UUID()
  let message: String
  /// The action's name; Undo unless it says.
  var action: String?
  /// How long it stays.
  var seconds: Double = 5
  let undo: () -> Void
}
