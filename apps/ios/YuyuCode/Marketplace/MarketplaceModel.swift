import SwiftUI
import YuyuKit

/// What a Marketplace row or page shows: a server of the catalog or one Kettu keeps, or a skill.
enum MarketItem: Hashable, Identifiable {
  case server(CatalogServer)
  case kept(MarketServer)
  case skill(CatalogSkill)
  case keptSkill(MarketSkill)

  var id: String {
    switch self {
    case .server(let s): "mcp:\(s.id)"
    case .kept(let s): "mcp:\(s.id)"
    case .skill(let s): "skill:\(s.id)"
    case .keptSkill(let s): "skill:\(s.id)"
    }
  }

  var title: String {
    switch self {
    case .server(let s): s.title
    case .kept(let s): s.title
    case .skill(let s): MarketText.title(s.name)
    case .keptSkill(let s): MarketText.title(s.name)
    }
  }

  var line: String {
    switch self {
    case .server(let s): s.description
    case .kept(let s): s.spec.runs
    case .skill(let s): s.description
    case .keptSkill(let s): s.description
    }
  }

  var official: Bool {
    switch self {
    case .server(let s): s.official
    case .skill(let s): s.official
    case .kept, .keptSkill: false
    }
  }
}

/// Top-level Marketplace segments: Discover and Installed.
enum MarketSpace: Hashable, CaseIterable {
  case discover, installed

  var name: String {
    switch self {
    case .discover: String(localized: "Discover")
    case .installed: String(localized: "Installed")
    }
  }
}

/// Type filter pills on Discover.
enum DiscoverFilter: Hashable, CaseIterable {
  case all, plugins, mcp, skills, workflows, themes

  var name: String {
    switch self {
    case .all: String(localized: "All")
    case .plugins: String(localized: "Plugins")
    case .skills: String(localized: "Skills")
    case .mcp: String(localized: "MCP servers")
    case .workflows: String(localized: "Workflows")
    case .themes: String(localized: "Themes")
    }
  }

  /// Cloud directory `kind` parameter, or nil for All.
  var communityKind: String? {
    switch self {
    case .plugins: "agent-plugin"
    case .skills: "skill"
    case .mcp: "mcp-server"
    case .workflows: "workflow"
    case .themes: "theme"
    case .all: nil
    }
  }
}

/// Deep-link entry target for Marketplace routes across the app.
enum MarketTab: Hashable, CaseIterable {
  case all, plugins, skills, mcp, workflows, themes, installed, installedThemes, published

  var name: String {
    switch self {
    case .all: String(localized: "All")
    case .plugins: String(localized: "Plugins")
    case .skills: String(localized: "Skills")
    case .mcp: String(localized: "MCP servers")
    case .workflows: String(localized: "Workflows")
    case .themes: String(localized: "Themes")
    case .installed: String(localized: "Installed")
    case .installedThemes: String(localized: "Themes")
    case .published: String(localized: "Your page")
    }
  }

  /// Top-level segment for a route; `.mcp` routes from session/agent settings land on Installed.
  var defaultSpace: MarketSpace {
    switch self {
    case .installed, .installedThemes, .mcp: .installed
    case .all, .plugins, .skills, .workflows, .themes, .published: .discover
    }
  }

  /// Initial Discover filter when landing on Discover.
  var defaultDiscoverFilter: DiscoverFilter {
    switch self {
    case .plugins: .plugins
    case .skills: .skills
    case .workflows: .workflows
    case .mcp: .mcp
    case .themes: .themes
    default: .all
    }
  }
}

/// 在宿主机重新打开浏览器 OAuth 授权页的尝试结果。
enum ReopenConnectOutcome: Equatable {
  /// 宿主机已成功再次唤起浏览器。
  case opened
  /// 宿主机不支持 `market.openConnect` 或无法打开浏览器（如无头 daemon），需降级为复制链接。
  case fallbackToCopy
  /// 登录会话已结束或失效（`not_found`），需要重新发起登录。
  case ended
}

/// A Connect under way, completed or failed, as its sheet shows it.
struct ConnectFlow: Equatable {
  enum Phase: Equatable {
    case starting
    case waiting(ConnectStart)
    case ready(account: String?)
    case failed(String)
  }

  var serverId: String
  var title: String
  /// Added by this Connect and hidden from the installed list until it ends.
  var fresh: Bool
  /// Keeps the sheet open in the ready state after sign-in completes.
  var showReady = true
  var phase: Phase
}

/// One host's Marketplace: its catalogs, what Kettu and the agents keep, and the changes made from
/// this iPhone, which go to the host as the desktop makes them.
@Observable
@MainActor
final class MarketplaceModel {
  let host: HostModel

  private(set) var catalog: MarketCatalog?
  private(set) var catalogError: String?
  private(set) var skills: MarketSkills?
  private(set) var skillsError: String?
  private(set) var kept: MarketSettings?
  private let inputNames = MarketInputNames()
  var keys: [String: [String]]? {
    get { inputNames.saved }
    set { inputNames.replace(newValue) }
  }
  /// The keys the computer holds until they are confirmed there, by server; not in `keys`.
  var heldKeys: [String: [String]] { inputNames.held }
  private(set) var connections: [String: MarketConnection] = [:]
  private(set) var status: McpStatus?
  private(set) var search: MarketSearch?
  private(set) var searching = false
  /// What is being installed or changed, by item id.
  var busy: Set<String> = []
  /// Per-channel queued edits for installed plugins, keyed by plugin id and channel id.
  var pluginChannelQueues: [String: PluginSwitchQueue<[String]>] = [:]
  /// Per-plugin queued edits for tool-agent assignment, keyed by plugin id.
  var pluginToolAgentQueues: [String: PluginSwitchQueue<MarketAgents>] = [:]
  /// Plugins whose tool-agent assignment drawer is currently open.
  var openToolAgentsDrawers: Set<String> = []
  @ObservationIgnored var pluginTurns: [String: Task<Void, Never>] = [:]
  var connecting: ConnectFlow?
  @ObservationIgnored private var loginTimeout: Task<Void, Never>?
  @ObservationIgnored private var activeLogin: MarketLogin? {
    willSet {
      activeLogin?.cancel()
      loginTimeout?.cancel()
      loginTimeout = nil
    }
  }
  /// The latest change, for the page's toast.
  var toast: MarketToast?
  var query = ""
  /// Top-level Marketplace segment: Discover or Installed.
  var space: MarketSpace = .discover
  /// Discover type filter pill.
  var discoverFilter: DiscoverFilter = .all
  /// Group reads by skill so an update drops every cached kind and path for that skill.
  var skillFilesCache: [String: [String: SkillFilesResult]] = [:]
  /// Upstream skill update statuses checked on this host, keyed by installed skill id.
  private(set) var skillUpdates: [String: SkillUpdateInfo] = [:]

  /// Applies an external route tab to the two-segment layout and sub-filter.
  func apply(_ routeTab: MarketTab) {
    space = routeTab.defaultSpace
    if space == .discover { discoverFilter = routeTab.defaultDiscoverFilter }
  }

  /// What is installed has been read at least once.
  private(set) var keptRead = false
  @ObservationIgnored private var followers = 0
  @ObservationIgnored private var following: Task<Void, Never>?
  @ObservationIgnored private var keyFollowers = 0
  @ObservationIgnored private var keyTask: Task<Void, Never>?

  /// Whether this computer's Marketplace settings are actively kept in sync via `followKept()`.
  var isFollowingKept: Bool { followers > 0 }

  // The Kettu Marketplace and Published, read with the computer's own Kettu account.

  /// The directory's pages read, by kind and query.
  var communityPages: [CommunityScope: CommunityPages] = [:]
  /// Where each item installed from it stands.
  var communityInstalled: CommunityInstalled?
  /// Listings' pages as last read, by listing id.
  var listings: [String: ListingRead] = [:]
  /// Workflow listings' flows as their current versions' files read, by listing id.
  var listingFlows: [String: ListingFlow] = [:]
  var account: MarketAccount? { host.marketAccount }
  var accountState = MarketAccountLoadState()
  var publishedRead = 0
  /// 是否已完成一次账号状态检查，避免未登录时在 Published 持续转圈。
  var accountLoaded: Bool { accountState.loaded }
  /// Last failure from checking the host's Kettu account, if any.
  var accountError: String? { accountState.error }
  var published: MarketPublished?
  var publishedError: String?
  /// A server added by hand and what its sign-in check found, for the sheet that follows Add.
  var added: AddedServer?
  /// Servers added here whose browser sign-in finishes on the computer, by id.
  var addedForComputer: [String] = []

  init(host: HostModel) {
    self.host = host
    host.marketViews.add(self)
  }

  /// Invalidate in-flight responses too, including a previous session for the same email.
  private(set) var accountRevision = 0

  func clearAccountData() {
    accountRevision &+= 1
    accountState = MarketAccountLoadState()
    publishedRead &+= 1
    // The host invalidates this model on disconnect as well as on an account change.
    if activeLogin != nil {
      activeLogin = nil
      connecting?.fresh = false
      connecting?.phase = .failed(String(localized: "The sign-in did not finish."))
    }
    communityPages = [:]
    communityInstalled = nil
    listings = [:]
    listingFlows = [:]
    published = nil
    publishedError = nil
  }

  /// Reads everything at once, then follows the host's changes while the page shows.
  func open(allowPublic: Bool = true) async {
    beginFollowingKeys()
    defer { endFollowingKeys() }
    let events = host.events()
    async let a: Void = allowPublic ? loadCatalog() : ()
    async let b: Void = kettuPlugins.load()
    async let j: Void = kettuPlugins.loadOwn()
    async let c: Void = loadSkills()
    async let d: Void = loadKept()
    async let f: Void = loadConnections()
    async let g: Void = loadStatus()
    async let h: Void = allowPublic ? loadCommunityInstalled() : ()
    async let i: Void = allowPublic ? loadAccount() : ()
    async let k: Void = ThemeStore.shared.refresh(from: host)
    _ = await (a, b, c, d, f, g, h, i, j, k)
    if allowPublic { Task { await checkSkillUpdates() } }
    for await event in events { await take(event, allowPublic: allowPublic) }
  }

  /// Takes what the host says changed.
  private func take(_ event: JSONValue, allowPublic: Bool = true) async {
    if let change = MarketConnectionChange(event: event) {
      if change.updatesConnection { connections[change.serverId] = change.connection }
      if let attempt = activeLogin, let result = attempt.receive(change, from: host.id) {
        finishConnect(result, for: attempt)
      }
      return
    }
    switch event["type"]?.stringValue {
    case "market.publishedChanged":
      guard allowPublic else { return }
      await loadAccount()
      if event["accountChanged"]?.boolValue == true { await loadCommunityInstalled(refresh: true) }
    case "settings.changed":
      if let settings = try? MarketSettings(hostSettings: event["settings"] ?? .null) {
        kept = settings
      }
    default: break
    }
  }

  // MARK: What is installed, for the pages that show every computer's

  /// The computer's model, the same one for every page, so a sign-in or an install under way shows
  /// wherever the item does.
  static func of(_ host: HostModel) -> MarketplaceModel {
    if let model = models.object(forKey: host) { return model }
    let model = MarketplaceModel(host: host)
    models.setObject(model, forKey: host)
    return model
  }

  private static let models = NSMapTable<HostModel, MarketplaceModel>.weakToStrongObjects()

  /// Keeps what the computer has installed current while the calling page shows, without its catalog.
  func followInstalled() async {
    async let a: Void = followKept()
    async let b: Void = kettuPlugins.follow()
    async let c: Void = WorkflowLibrary.of(host).follow()
    _ = await (a, b, c)
  }

  private func followKept() async {
    beginFollowingKeys()
    defer { endFollowingKeys() }
    followers += 1
    if following == nil {
      following = Task { [weak self] in await self?.runKept() }
    }
    // Held until the page goes, which cancels this task.
    while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
    followers -= 1
    if followers == 0 {
      following?.cancel()
      following = nil
    }
  }

  private func runKept() async {
    let updates = host.updates()
    await readKept()
    for await update in updates {
      switch update {
      case .connected, .resumed, .foreground: await readKept()
      case .event(let event): await take(event)
      default: break
      }
    }
  }

  private func readKept() async {
    guard host.state.isConnected else { return }
    async let a: Void = loadKept()
    async let b: Void = loadConnections()
    async let c: Void = loadCommunityInstalled()
    async let d: Void = McpLibrary.of(host).loadChecks()
    async let e: Void = McpLibrary.of(host).loadToolChanges()
    _ = await (a, b, c, d, e)
    keptRead = true
    await checkSkillUpdates()
  }

  func refresh(allowPublic: Bool = true) async {
    async let a: Void = allowPublic ? loadCatalog(refresh: true) : ()
    async let b: Void = kettuPlugins.load()
    async let c: Void = loadSkills(refresh: true)
    async let d: Void = loadKept()
    async let e: Void = loadConnections()
    async let f: Void = allowPublic ? refreshCommunity() : ()
    async let g: Void = allowPublic ? loadAccount() : ()
    async let h: Void = ThemeStore.shared.refresh(from: host)
    async let i: Void = loadKeys()
    _ = await (a, b, c, d, e, f, g, h, i)
  }

  func loadCatalog(refresh: Bool = false) async {
    do {
      catalog = try await host.client.marketCatalog(refresh: refresh)
      catalogError = nil
    } catch {
      catalogError = error.localizedDescription
    }
  }

  func loadSkills(refresh: Bool = false) async {
    do {
      skills = try await host.client.marketSkills(refresh: refresh)
      skillsError = nil
    } catch {
      skillsError = error.localizedDescription
    }
  }

  func loadKept(batch: MarketFleet.Batch? = nil) async {
    let previous = kept
    let revision = accountRevision
    guard canEditMarketplace, let read = try? await host.client.marketplace(),
      !Task.isCancelled, batch?.current != false, canEditMarketplace, revision == accountRevision, kept == previous
    else { return }
    kept = read
  }

  /// Several pages can show the same computer. Share one subscription, including its initial read.
  private func beginFollowingKeys() {
    keyFollowers += 1
    guard keyTask == nil else { return }
    keys = nil
    keyTask = Task { [weak self] in
      guard let self else { return }
      let updates = host.updates()
      await loadKeys()
      for await update in updates {
        switch update {
        case .connected, .resumed, .foreground: await loadKeys()
        case .event(let event) where event["type"]?.stringValue == "market.keysChanged": await loadKeys()
        default: break
        }
      }
    }
  }

  private func endFollowingKeys() {
    keyFollowers -= 1
    if keyFollowers == 0 {
      keyTask?.cancel()
      keyTask = nil
      keys = nil
    }
  }

  func followKeys() async {
    beginFollowingKeys()
    defer { endFollowingKeys() }
    while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
  }

  private func loadKeys() async {
    guard host.state.isConnected, !Task.isCancelled else { return }
    await inputNames.load(host.client)
  }

  /// The inputs of a kept server the computer has a value for, used or not.
  func savedInputs(_ serverId: String) -> [String] { (keys?[serverId] ?? []) + (heldKeys[serverId] ?? []) }

  private func loadConnections() async {
    let revision = accountRevision
    let attempt = activeLogin
    guard let read = try? await host.client.marketConnections(), accountRevision == revision,
      activeLogin === attempt
    else { return }
    connections = read
  }

  private func loadStatus() async {
    status = try? await host.client.mcpStatus()
  }

  /// Asks the registry once typing rests, for a query of 3 to 100 characters.
  func find() async {
    let text = String(query.trimmingCharacters(in: .whitespaces).prefix(100))
    guard text.count >= 3, space == .discover, discoverFilter == .all || discoverFilter == .mcp else {
      search = nil
      return
    }
    try? await Task.sleep(for: .milliseconds(300))
    guard !Task.isCancelled else { return }
    searching = true
    defer { searching = false }
    search = try? await host.client.marketSearch(text)
  }

  // MARK: What is kept

  /// A server Kettu keeps; one a Connect under way added counts once it connects.
  /// A server's title for the name a workflow gives it, "GitHub" for `github`; the name itself
  /// when neither the computer nor the catalog knows it.
  func serverTitle(_ name: String) -> String {
    if let server = kept?.mcp.first(where: { $0.name == name }) { return server.title }
    let listed = (catalog?.sections ?? []).flatMap(\.items)
    return listed.first { MarketServer.name(for: $0.id, kept: []) == name }?.title ?? name
  }

  func keptServer(_ id: String) -> MarketServer? {
    if let flow = connecting, flow.fresh, flow.serverId == id { return nil }
    return kept?.mcp.first { $0.id == id }
  }

  /// 通过 ID 精确匹配或同源端点指纹匹配已安装的 MCP 服务器，确保 Discover 准确识别已装状态。
  func keptServer(matching server: CatalogServer) -> MarketServer? {
    if let exact = keptServer(server.id) { return exact }
    return keptServer(matchingSpec: server.spec)
  }

  /// 按可选 listingId 与同源端点指纹匹配已安装 MCP 服务器。
  func keptServer(matchingSpec spec: McpSpec, listingId: String? = nil) -> MarketServer? {
    if let listingId, let exact = keptServer(CommunityIds.kept(listingId)) { return exact }
    guard let fp = spec.fingerprint else { return nil }
    return kept?.mcp.first { candidate in
      if let flow = connecting, flow.fresh, flow.serverId == candidate.id { return false }
      return candidate.spec.fingerprint == fp
    }
  }

  func keptSkill(_ id: String) -> MarketSkill? { kept?.skills.first { $0.id == id } }

  func isInstalled(_ item: MarketItem) -> Bool {
    switch item {
    case .server(let s): keptServer(matching: s) != nil
    case .kept: true
    case .skill(let s): keptSkill(s.id) != nil
    case .keptSkill: true
    }
  }

  /// The agents the host lists that a server or skill can be given, as the agent menu lists them.
  var agents: [AgentStatus] { host.setUpAgents.filter { $0.hidden != true && !$0.isOff } }

  /// Pi starts with fixed arguments, so Kettu has nowhere to hand it a skills folder.
  static func takesSkills(_ agentId: String) -> Bool { AgentMark.harness(agentId) != "pi" }

  /// Number of items on Your page that need attention (drafts or refused/held versions).
  var youNeedsAttentionCount: Int {
    guard let published, published.account != nil else { return 0 }
    let drafts = published.drafts.count
    let listingIssues = (published.mine?.listings ?? []).count { listing in
      listing.versions.contains { $0.status == .refused || $0.status == .held }
    }
    return drafts + listingIssues
  }

  /// Checks installed skills for upstream updates on this host.
  func checkSkillUpdates(batch: MarketFleet.Batch? = nil) async {
    let ids = (kept?.skills ?? []).map(\.id)
    guard !ids.isEmpty else {
      skillUpdates = [:]
      return
    }
    if let result = try? await host.client.checkSkillUpdates(ids: ids), batch?.current != false {
      skillUpdates = result.updates
    }
  }

  /// Records or clears the cached update status for one installed skill.
  func setSkillUpdate(_ info: SkillUpdateInfo?, for id: String) {
    if let info {
      skillUpdates[id] = info
    } else {
      skillUpdates.removeValue(forKey: id)
    }
  }

  /// Reads a skill's `SKILL.md` and file list from the host, caching successful reads.
  func loadSkillFiles(id: String, kind: String? = nil, path: String? = nil) async -> SkillFilesResult? {
    let cacheKey = "\(kind ?? ""):\(path ?? "")"
    if let cached = skillFilesCache[id]?[cacheKey] { return cached }
    guard let read = try? await host.client.skillFiles(id: id, kind: kind, path: path) else { return nil }
    skillFilesCache[id, default: [:]][cacheKey] = read
    return read
  }

  /// 判断 Kettu 内置 Skill 当前是否处于启用状态。
  func isBuiltInSkillOn(_ skill: BuiltInSkill) -> Bool {
    if let off = kept?.disabledBuiltinSkills { return !off.contains(skill.name) }
    return skill.isEnabled
  }

  /// Toggles a built-in Kettu skill by name and updates the host settings and local snapshot.
  func setBuiltInSkill(name: String, on: Bool) async {
    do {
      try await host.saves.run("market/builtin-skills") { [self] in
        guard !host.wasRemoved, host.app?.lock.locked != true else { throw CancellationError() }
        try await saveBuiltInSkill(name: name, on: on)
      }
    } catch {
      show(String(localized: "Couldn't change \(name): \(error.localizedDescription)"), ok: false)
    }
  }

  private func saveBuiltInSkill(name: String, on: Bool) async throws {
    var off: Set<String>
    if let keptOff = kept?.disabledBuiltinSkills {
      off = Set(keptOff)
    } else {
      off = Set((skills?.builtIn ?? []).filter { !$0.isEnabled }.map(\.name))
    }
    if on { off.remove(name) } else { off.insert(name) }
    let updated = try await host.client.setDisabledBuiltinSkills(off.sorted())
    kept = updated
    let resolvedOff = Set(updated.disabledBuiltinSkills ?? [])
    if var currentSkills = skills, var builtIn = currentSkills.builtIn {
      for idx in builtIn.indices {
        builtIn[idx].enabled = !resolvedOff.contains(builtIn[idx].name)
      }
      currentSkills.builtIn = builtIn
      skills = currentSkills
    }
  }

  /// Toggles a single built-in Kettu skill.
  func setBuiltInSkill(_ skill: BuiltInSkill, on: Bool) async {
    await setBuiltInSkill(name: skill.name, on: on)
  }

  /// External agent skills discovered on disk that are not yet in Kettu's managed skill library.
  var ownSkillsNotKept: [AgentOwnSkill] {
    let keptNames = Set((kept?.skills ?? []).map { $0.name.lowercased() })
    var seenPaths: Set<String> = []
    return (skills?.own ?? []).filter { skill in
      guard skill.plugin == nil else { return false }
      guard !keptNames.contains(skill.name.lowercased()) else { return false }
      return seenPaths.insert(skill.path).inserted
    }
  }

  /// IDs of installed items eligible for batch update on this host.
  func pendingUpdateSelection(includeThemes: Bool = true) -> MarketPendingUpdates.Selection {
    MarketPendingUpdates.selection(
      plugins: kettuPlugins.installed,
      skills: kept?.skills ?? [],
      skillUpdates: skillUpdates,
      workflows: WorkflowLibrary.of(host).entries,
      themes: ThemeStore.shared.installed,
      standings: communityInstalled?.standings ?? [:],
      includeThemes: includeThemes)
  }

  /// Names of installed items that have an upstream update available on this host.
  func pendingUpdateNames(for selection: MarketPendingUpdates.Selection) -> [String] {
    MarketPendingUpdates.names(
      plugins: kettuPlugins.installed,
      pluginName: { pluginName($0) },
      skills: kept?.skills ?? [],
      skillName: { MarketText.title($0.name) },
      skillUpdates: skillUpdates,
      servers: kept?.mcp ?? [],
      workflows: WorkflowLibrary.of(host).entries,
      workflowName: { $0.shownName },
      themes: ThemeStore.shared.installed,
      standings: communityInstalled?.standings ?? [:], planned: selection)
  }

  func updateAll(
    _ initial: MarketPendingUpdates.Selection, batch: MarketFleet.Batch
  ) async -> MarketUpdateBatchSummary? {
    let startRevision = batch.expectedAccountRevision
    let items = initial.orderedItems
    var outcomes: [MarketUpdateOutcome] = []

    for (index, item) in items.enumerated() {
      if accountRevision != startRevision || !batch.current {
        outcomes.append(contentsOf: repeatElement(.failed, count: items.count - index))
        break
      }
      switch item {
      case .plugin(let pluginId):
        guard let plugin = kettuPlugins.plugin(pluginId) else {
          if communityInstalled == nil { outcomes.append(.failed) }
          continue
        }
        if plugin.held != nil {
          outcomes.append(.needsConfirmation)
          continue
        }
        guard case .kettu(let listingId) = plugin.source else { continue }
        switch MarketPendingUpdates.batchDecision(
          standings: communityInstalled?.standings, listingId: listingId, installedVersion: plugin.contents.version)
        {
        case .fail:
          outcomes.append(.failed)
          continue
        case .skip:
          continue
        case .run:
          break
        }
        guard !busy.contains(Self.pluginBusy(pluginId)), !busy.contains("community:\(listingId)") else { continue }
        outcomes.append(await checkPluginUpdate(plugin, announce: false, batch: batch))

      case .skill(let skillId):
        if let listingId = CommunityIds.listing(of: skillId) {
          guard let skill = keptSkill(skillId) else {
            if communityInstalled == nil { outcomes.append(.failed) }
            continue
          }
          switch MarketPendingUpdates.batchDecision(
            standings: communityInstalled?.standings, listingId: listingId, installedVersion: skill.version)
          {
          case .fail:
            outcomes.append(.failed)
            continue
          case .skip:
            continue
          case .run:
            break
          }
          guard !busy.contains("community:\(listingId)"),
            !busy.contains("skill:\(skill.id)"),
            !busy.contains("check:skill:\(skill.id)")
          else { continue }
          outcomes.append(await updateCommunitySkill(skill, announce: false, batch: batch))
        } else {
          guard let skill = keptSkill(skillId), skillUpdates[skill.id]?.hasUpdate == true else { continue }
          let key = "skill:\(skill.id)"
          guard !busy.contains(key), !busy.contains("check:skill:\(skill.id)") else { continue }
          busy.insert(key)
          do {
            let before = try? await host.client.skillFiles(id: skill.id, kind: "installed")
            guard batch.current, keptSkill(skill.id) == skill else { throw CancellationError() }
            let reloaded: MarketSkill
            switch skill.source {
            case "catalog": reloaded = try await host.client.addSkill(.catalog(id: skill.id))
            case "github": reloaded = try await host.client.addSkill(.github(url: skill.origin))
            default: reloaded = try await host.client.reloadSkill(skill.id)
            }
            guard batch.current, reloaded.id == skill.id else { throw CancellationError() }
            var changed = reloaded.version != nil && reloaded.version != skill.version
            if !changed, let before {
              let after = try await host.client.skillFiles(id: skill.id, kind: "installed")
              guard batch.current else { throw CancellationError() }
              changed = before.skillMd != after.skillMd || before.files != after.files
            }
            // The initial upstream check can still be holding up settings notifications.
            try await editSkillsByID(batch: batch, refreshSettings: true) { skills in
              guard let current = skills.first(where: { $0.id == skill.id }),
                current.source == skill.source, current.origin == skill.origin,
                current.version == skill.version || current.version == reloaded.version
              else { return [] }
              var updated = reloaded
              updated.on = current.on
              updated.agents = current.agents
              updated.projects = current.projects
              updated.displayName = current.displayName
              return [updated]
            }
            skillFilesCache[skill.id] = nil
            outcomes.append(changed ? .updated : .noUpdate)
          } catch {
            outcomes.append(.failed)
          }
          busy.remove(key)
        }

      case .workflow(let workflowId):
        guard let entry = WorkflowLibrary.of(host).entry(workflowId) else {
          if communityInstalled == nil { outcomes.append(.failed) }
          continue
        }
        guard entry.pending == nil, case .community(let listingId, let version, _, _)? = entry.origin else {
          continue
        }
        switch MarketPendingUpdates.batchDecision(
          standings: communityInstalled?.standings, listingId: listingId, installedVersion: version)
        {
        case .fail:
          outcomes.append(.failed)
          continue
        case .skip:
          continue
        case .run:
          break
        }
        guard !busy.contains("community:\(listingId)") else { continue }
        if let updated = await addCommunityWorkflow(
          listingId, name: entry.shownName, update: true, announce: false, batch: batch)
        {
          outcomes.append(MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: version, after: updated))
        } else {
          outcomes.append(.failed)
        }

      case .theme(let themeId):
        guard let theme = ThemeStore.shared.installed.first(where: { $0.id == themeId }),
          let market = theme.marketplace
        else {
          if communityInstalled == nil { outcomes.append(.failed) }
          continue
        }
        switch MarketPendingUpdates.batchDecision(
          standings: communityInstalled?.standings, listingId: market.listingId, installedVersion: market.version)
        {
        case .fail:
          outcomes.append(.failed)
          continue
        case .skip:
          continue
        case .run:
          break
        }
        guard !busy.contains("community:\(market.listingId)"),
          ThemeStore.shared.installingListingId != market.listingId
        else { continue }
        let wasActive = ThemeStore.shared.selectedId == theme.id
        do {
          let response = try await ThemeStore.shared.installMarketplace(
            listingId: market.listingId, on: host, update: true, use: wasActive, isCurrent: { batch.current })
          outcomes.append(MarketUpdateOutcome.forThemeUpdate(status: response.status))
        } catch {
          outcomes.append(.failed)
        }
      }
    }

    guard batch.current else { return nil }
    await checkSkillUpdates(batch: batch)
    guard batch.current else { return nil }
    await loadCommunityInstalled(refresh: true, batch: batch)
    return batch.current ? MarketUpdateOutcome.batchSummary(outcomes) : nil
  }

  func updateAllMessage(for summary: MarketUpdateBatchSummary) -> String {
    func segment(_ text: String.LocalizationValue) -> String {
      String(
        localized: text, table: "Yuyu",
        bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale
      ).cjkSpaced
    }
    var parts: [String] = []
    if summary.updated > 0 { parts.append(segment("\(summary.updated) updated")) }
    if summary.needsConfirmation > 0 { parts.append(segment("\(summary.needsConfirmation) need your approval")) }
    if summary.failed > 0 { parts.append(segment("\(summary.failed) failed")) }
    let separator = ShownLanguage.locale.language.languageCode == .chinese ? "，" : ", "
    return parts.joined(separator: separator)
  }

  /// Imports an external agent skill into Kettu's managed library via `market.importExternalSkill`,
  /// falling back to `market.addSkill` on older hosts.
  func importExternalSkill(
    _ skill: AgentOwnSkill, agents: MarketAgents = .all, conflict: ExternalSkillConflictStrategy = .check,
    newName: String? = nil
  ) async -> ExternalSkillImportResult? {
    let key = "own-skill:\(skill.path)"
    guard !busy.contains(key) else { return nil }
    busy.insert(key)
    defer { busy.remove(key) }
    do {
      let result = try await host.client.importExternalSkill(
        path: skill.path, agents: agents, conflict: conflict, newName: newName)
      if case .imported = result {
        await loadKept()
        await loadSkills()
      }
      return result
    } catch {
      let ok = await installSkill(.local(path: skill.path), agents: agents, key: "fallback-\(key)")
      if ok, let keptSkill = kept?.skills.first(where: { $0.name.caseInsensitiveCompare(skill.name) == .orderedSame }) {
        return .imported(skill: keptSkill, replacedId: nil)
      }
      return nil
    }
  }

  /// 一键将外部 Agent 目录中发现的 Skill 导入到 Kettu 统一库。
  @discardableResult
  func importOwnSkill(_ skill: AgentOwnSkill) async -> Bool {
    if case .imported? = await importExternalSkill(skill, agents: .all, conflict: .rename) {
      return true
    }
    return false
  }

  // MARK: Servers

  var canEditMarketplace: Bool { !host.wasRemoved && host.app?.lock.locked != true }

  /// Prefer a settings change received during the read over the reply.
  private func settingsForEdit(batch: MarketFleet.Batch? = nil, refresh: Bool = false) async throws -> MarketSettings {
    guard canEditMarketplace, batch?.current != false else { throw CancellationError() }
    if !refresh, isFollowingKept, let kept { return kept }
    let previous = kept
    let read = try await host.client.marketplace()
    guard canEditMarketplace, batch?.current != false else { throw CancellationError() }
    if let kept, kept != previous { return kept }
    kept = read
    return read
  }

  func putServers(_ put: [MarketServer] = [], remove: [String] = []) async throws {
    _ = try await editServersByID(put: { _ in put }, remove: remove)
  }

  @discardableResult
  func editServersByID(
    localBundle: Bool = false,
    put: @escaping @MainActor ([MarketServer]) -> [MarketServer], remove: [String] = []
  ) async throws -> MarketSettings {
    let revision = accountRevision
    var saved: MarketSettings?
    try await host.saves.run("market/servers") { [self] in
      let current: MarketSettings
      if localBundle {
        guard canEditMarketplace else { throw CancellationError() }
        current = try await host.client.marketplace()
      } else {
        current = try await settingsForEdit()
      }
      guard canEditMarketplace && accountRevision == revision else { throw CancellationError() }
      let changed = put(current.mcp)
      guard !changed.isEmpty || !remove.isEmpty else { throw CancellationError() }
      let canWrite: @MainActor @Sendable () -> Bool = {
        self.canEditMarketplace && self.accountRevision == revision
      }
      if localBundle, let entry = changed.first {
        saved = try await host.client.registerLocalBundle(entry, in: current, canWrite: canWrite)
      } else {
        saved = try await host.client.editMarketServers(put: changed, remove: remove, canWrite: canWrite)
      }
      guard canWrite() else { throw CancellationError() }
      kept = saved
    }
    guard let saved, accountRevision == revision else { throw CancellationError() }
    return saved
  }

  func putSkills(_ put: [MarketSkill] = [], remove: [String] = []) async throws {
    try await editSkillsByID(put: { _ in put }, remove: remove)
  }

  func editSkillsByID(
    batch: MarketFleet.Batch? = nil, refreshSettings: Bool = false,
    put: @escaping @MainActor ([MarketSkill]) -> [MarketSkill], remove: [String] = []
  ) async throws {
    let revision = batch?.expectedAccountRevision ?? accountRevision
    try await host.saves.run("market/skills") { [self] in
      let current = try await settingsForEdit(batch: batch, refresh: refreshSettings)
      guard batch?.current != false else { throw CancellationError() }
      var changed = put(current.skills)
      // A new version from the catalog has no project scope. Only the computer edits that scope.
      for index in changed.indices {
        let id = changed[index].id
        if let existing = current.skills.first(where: { $0.id == id }) {
          changed[index].projects = existing.projects
        }
      }
      guard !changed.isEmpty || !remove.isEmpty else { throw CancellationError() }
      let saved = try await host.client.editMarketSkills(put: changed, remove: remove) {
        self.canEditMarketplace && self.accountRevision == revision && batch?.current != false
      }
      guard batch?.current != false else { throw CancellationError() }
      kept = saved
    }
  }

  func show(
    _ text: String, ok: Bool = true, waiting: Bool = false, actionTitle: String? = nil,
    action: (@MainActor () -> Void)? = nil
  ) {
    toast = MarketToast(text: text, ok: ok, waiting: waiting, actionTitle: actionTitle, action: action)
  }

  /// Glass confirmation toast after one-tap install with an optional Change button.
  func showInstalled(_ name: String, agents: MarketAgents, onChange: (@MainActor () -> Void)? = nil) {
    let audience: String =
      switch agents {
      case .all: String(localized: "all your agents can use it")
      case .some(let ids):
        ids.isEmpty
          ? String(localized: "no agents selected")
          : String(localized: "\(ids.map(host.agentName).formatted(.list(type: .and))) can use it")
      }
    toast = MarketToast(
      title: String(localized: "\(name) is installed"),
      subtitle: audience,
      text: String(localized: "\(name) is installed · \(audience)"),
      ok: true,
      actionTitle: onChange == nil ? nil : String(localized: "Change"),
      action: onChange)
  }

  /// "Notion is ready for every agent", or for the ones chosen.
  func ready(_ name: String, _ agents: MarketAgents, onChange: (@MainActor () -> Void)? = nil) {
    showInstalled(name, agents: agents, onChange: onChange)
  }

  /// Kettu keeps the catalog server for `agents`, then its values go to the host's key store.
  @discardableResult
  func installServer(
    _ server: CatalogServer, agents: MarketAgents, values: [String: String], announce: Bool = true,
    onFailure: ((String, Bool) -> Void)? = nil,
    onChange: (@MainActor () -> Void)? = nil
  ) async -> Bool {
    guard !busy.contains(server.id) else { return false }
    busy.insert(server.id)
    defer { busy.remove(server.id) }
    var replacing = false
    let registered: MarketSettings
    do {
      registered = try await editServersByID(localBundle: server.source == "manual") { list in
        replacing = server.source == "manual" && list.contains { $0.id == server.id }
        return [server.installEntry(in: list, agents: agents)]
      }
    } catch {
      let unsupported = server.source == "manual"
        && (error as? HostRequestError)?.message.contains("must be manual: and a UUID") == true
      let message = unsupported
        ? String(localized: "Update Kettu on \(host.displayName) to use this.")
        : String(localized: "Couldn't install \(server.title): \(error.localizedDescription)")
      if let onFailure { onFailure(message, unsupported) } else { show(message, ok: false) }
      return false
    }
    let filled = values.filter { !$0.value.isEmpty }
    if !filled.isEmpty {
      do {
        keys = try await host.client.setMarketKeys(
          serverId: server.id, values: filled,
          expectedTargetVersion: server.source == "manual" ? registered.mcpKeyTargetVersions[server.id] : nil)
      } catch {
        keys = nil
        if server.source == "manual", let onFailure {
          let retry = String(localized: "Try again")
          onFailure(String(localized: "\(server.title) is installed, but its keys weren't saved: \(retry)"), false)
          return false
        }
        show(
          String(localized: "\(server.title) is installed, but its keys weren't saved: \(error.localizedDescription)"),
          ok: false)
        return true
      }
    }
    if announce {
      if replacing {
        show(String(localized: "\(server.title) updated to \(server.version)."))
      } else {
        ready(server.title, agents, onChange: onChange)
      }
    }
    return true
  }

  /// A menu can outlive the server it showed. Keep the target with the form until it closes.
  func keysSheet(_ server: MarketServer) -> MarketSheet? {
    guard let kept, kept.mcp.contains(server) else {
      show(yuyuText("This request changed. Review it and confirm again."), ok: false)
      return nil
    }
    return .keys(server, targetVersion: kept.mcpKeyTargetVersions[server.id])
  }

  /// Sends the values typed for a kept server's inputs to the host's key store; the rest stay.
  func changeKeys(_ server: MarketServer, values: [String: String], targetVersion: String?) async throws {
    guard !values.isEmpty, !busy.contains(server.id) else { throw CancellationError() }
    busy.insert(server.id)
    defer { busy.remove(server.id) }
    do {
      keys = try await host.client.setMarketKeys(
        serverId: server.id, values: values, expectedTargetVersion: targetVersion)
      show(String(localized: "Saved \(server.title)'s keys on \(host.displayName)."))
    } catch let error as HostRequestError where error.code == "invalid_params" {
      await loadKept()
      throw error
    }
  }

  /// Keeps a server whose sign-in opens a browser, which only the computer can finish, so the page
  /// says it waits there until it connects.
  func keepForComputer(_ server: CatalogServer, agents: MarketAgents) async {
    if keptServer(server.id) == nil {
      guard await installServer(server, agents: agents, values: [:], announce: false) else { return }
    }
    if !addedForComputer.contains(server.id) { addedForComputer.append(server.id) }
  }

  /// Opens the install sheet for an OAuth server so the user confirms agents and computer first.
  func connect(_ server: CatalogServer) -> MarketSheet? {
    .install(.server(server))
  }

  /// The servers added here that still wait for their sign-in on the computer.
  var finishingOnComputer: [String] {
    addedForComputer.filter { id in
      guard keptServer(id) != nil else { return false }
      if case .connected? = connections[id] { return false }
      return true
    }
  }

  func changeServer(_ id: String, _ change: @escaping @MainActor (inout MarketServer) -> Void) async {
    guard let title = keptServer(id)?.title else { return }
    do {
      // By id, so a change made at the same time on the computer or another device is kept.
      try await editServersByID(put: { servers in
        guard var server = servers.first(where: { $0.id == id }) else { return [] }
        change(&server)
        return [server]
      })
    } catch {
      show(String(localized: "Couldn't change \(title): \(error.localizedDescription)"), ok: false)
    }
  }

  /// 仅更新单个 MCP 服务器的 `terminal` 开关字段并无损保留其余字段；若旧版宿主（< v0.1.57）拒绝该字段，提示升级且不破坏配置。
  @discardableResult
  func setServerTerminal(_ id: String, on: Bool) async -> Bool {
    guard let title = keptServer(id)?.title else { return false }
    do {
      try await editServersByID(put: { servers in
        guard var server = servers.first(where: { $0.id == id }) else { return [] }
        server.terminal = on
        return [server]
      })
      return true
    } catch let error as HostRequestError where error.rejectsMarketServerTerminal {
      show(
        String(localized: "Update Kettu on \(host.displayName) to control terminal sync per server."),
        ok: false)
      return false
    } catch {
      show(String(localized: "Couldn't change \(title): \(error.localizedDescription)"), ok: false)
      return false
    }
  }

  func uninstallServer(_ server: MarketServer) async {
    do {
      try await putServers(remove: [server.id])
      show(String(localized: "\(server.title) uninstalled."))
    } catch {
      show(String(localized: "Couldn't change \(server.title): \(error.localizedDescription)"), ok: false)
    }
  }

  // MARK: Connecting

  /// Connects a server that signs in with OAuth; a catalog server is installed for `agents` first,
  /// since connecting is installing. GitHub's device code needs no callback, so it finishes here;
  /// a browser sign-in waits for the computer's loopback callback and updates once signed in.
  func connect(
    _ server: CatalogServer?, kept keptOne: MarketServer?, agents: MarketAgents, showReady: Bool = true
  ) async {
    guard let id = server?.id ?? keptOne?.id, let title = server?.title ?? keptOne?.title else { return }
    if let flow = connecting, flow.serverId == id, flow.phase == .starting { return }
    let attempt = MarketLogin(hostId: host.id, serverId: id)
    let revision = accountRevision
    activeLogin = attempt
    connecting = ConnectFlow(serverId: id, title: title, fresh: false, showReady: showReady, phase: .starting)
    if let server, keptServer(id) == nil {
      do {
        try await host.saves.run("market/servers") { [self] in
          guard activeLogin === attempt, !host.wasRemoved, host.app?.lock.locked != true else {
            throw CancellationError()
          }
          let current = try await host.client.marketplace()
          guard activeLogin === attempt, !host.wasRemoved, host.app?.lock.locked != true else {
            throw CancellationError()
          }
          if current.mcp.contains(where: { $0.id == id }) {
            kept = current
          } else {
            let entry = MarketServer(
              id: id, name: MarketServer.name(for: id, kept: current.mcp), title: title, source: server.source,
              version: server.version, spec: server.spec, agents: agents, on: true)
            let saved = try await host.client.editMarketServers(put: [entry]) {
              self.activeLogin === attempt && self.canEditMarketplace && self.accountRevision == revision
            }
            guard revision == accountRevision else { return }
            guard activeLogin === attempt else {
              if activeLogin == nil, saved.mcp.contains(entry) {
                kept = saved
                showUnsigned(id, title)
              }
              return
            }
            kept = saved
            connecting?.fresh = true
          }
        }
        guard activeLogin === attempt else { return }
        guard !host.wasRemoved, host.app?.lock.locked != true else {
          throw CancellationError()
        }
      } catch {
        return fail(attempt, error.localizedDescription)
      }
    }
    let openOnHost = (server?.spec.oauthFlow ?? keptOne?.spec.oauthFlow) != "device"
    let start: ConnectStart
    attempt.begin()
    do {
      start = try await host.client.marketConnect(serverId: id, openOnHost: openOnHost)
    } catch {
      return fail(attempt, error.localizedDescription)
    }
    guard revision == accountRevision, host.id == attempt.hostId else { return }
    guard activeLogin === attempt else {
      if !start.loginId.isEmpty { try? await host.client.cancelConnect(start.loginId) }
      return
    }
    connecting?.phase = .waiting(start)
    if let result = attempt.started(start) {
      return finishConnect(result, for: attempt)
    }
    loginTimeout = Task { [weak self, weak attempt, loginId = start.loginId] in
      do { try await Task.sleep(for: .seconds(300)) } catch { return }
      guard let self, let attempt, self.activeLogin === attempt else { return }
      self.loginTimeout = nil
      self.fail(attempt, String(localized: "It timed out before the sign-in finished."))
      if !loginId.isEmpty, self.accountRevision == revision {
        try? await self.host.client.cancelConnect(loginId)
      }
    }
  }

  private func finishConnect(_ change: MarketConnectionChange, for attempt: MarketLogin) {
    guard activeLogin === attempt, let flow = connecting else { return }
    if change.signedIn, case .connected(let account) = change.connection {
      connections[change.serverId] = change.connection
      activeLogin = nil
      if flow.showReady {
        connecting = ConnectFlow(
          serverId: flow.serverId, title: flow.title, fresh: false, showReady: true, phase: .ready(account: account))
      } else {
        connecting = nil
        let server = keptServer(flow.serverId)
        ready(flow.title, server?.agents ?? .all)
      }
    } else {
      let why: String =
        switch change.connection {
        case .error(let message, _): message
        case .needsReconnect(let reason): reason
        default: change.error ?? String(localized: "The sign-in did not finish.")
        }
      fail(attempt, change.error ?? why)
    }
  }

  private func fail(_ attempt: MarketLogin, _ why: String) {
    guard activeLogin === attempt, let flow = connecting else { return }
    activeLogin = nil
    connecting = ConnectFlow(
      serverId: flow.serverId, title: flow.title, fresh: false, showReady: flow.showReady, phase: .failed(why))
    if flow.fresh { showUnsigned(flow.serverId, flow.title) }
  }

  private func showUnsigned(_ id: String, _ title: String) {
    if case .connected? = connections[id] { return }
    show(String(localized: "Added \(title). Not signed in yet."), ok: false)
  }

  /// 通知宿主机重新在本地浏览器中打开进行中的 OAuth 授权页；无头宿主或旧版宿主优雅降级为复制链接。
  func openConnectOnHost(loginId: String) async -> ReopenConnectOutcome {
    guard let attempt = activeLogin, case .waiting(let start)? = connecting?.phase, start.loginId == loginId else {
      return .ended
    }
    guard !loginId.isEmpty else { return .fallbackToCopy }
    do {
      let result = try await host.client.marketOpenConnect(loginId: loginId)
      guard activeLogin === attempt else { return .ended }
      return result.opened ? .opened : .fallbackToCopy
    } catch {
      guard activeLogin === attempt else { return .ended }
      if (error as? HostRequestError)?.code == "not_found" {
        fail(attempt, String(localized: "This sign-in expired. Try again."))
        return .ended
      }
      return .fallbackToCopy
    }
  }

  /// Stops only this sign-in, even when its start reply is still pending.
  func cancelConnect(serverId: String) {
    guard let flow = connecting, flow.serverId == serverId else { return }
    let revision = accountRevision
    activeLogin = nil
    connecting = nil
    if flow.fresh { showUnsigned(serverId, flow.title) }
    guard case .waiting(let start) = flow.phase, !start.loginId.isEmpty else { return }
    Task {
      guard revision == accountRevision else { return }
      try? await host.client.cancelConnect(start.loginId)
    }
  }

  func disconnect(_ server: MarketServer) async {
    if activeLogin?.serverId == server.id {
      activeLogin = nil
      connecting = nil
    }
    let revision = accountRevision
    do {
      try await host.client.disconnectServer(server.id)
      guard revision == accountRevision, activeLogin?.serverId != server.id else { return }
      connections[server.id] = .disconnected
      show(String(localized: "Disconnected from \(server.title)."))
    } catch {
      guard revision == accountRevision, activeLogin?.serverId != server.id else { return }
      show(String(localized: "Couldn't disconnect \(server.title): \(error.localizedDescription)"), ok: false)
    }
  }

  // MARK: Skills

  @discardableResult
  func installSkill(
    _ source: SkillSource, agents: MarketAgents, key: String, onChange: (@MainActor () -> Void)? = nil
  ) async -> Bool {
    guard !busy.contains(key) else { return false }
    busy.insert(key)
    defer { busy.remove(key) }
    do {
      var skill = try await host.client.addSkill(source)
      skill.agents = agents
      skill.on = true
      try await putSkills([skill])
      ready(MarketText.title(skill.name), agents, onChange: onChange)
      return true
    } catch {
      show(String(localized: "Couldn't add the skill: \(error.localizedDescription)"), ok: false)
      return false
    }
  }

  func changeSkill(_ id: String, _ change: @escaping @MainActor (inout MarketSkill) -> Void) async {
    guard let name = kept?.skills.first(where: { $0.id == id })?.name else { return }
    do {
      try await editSkillsByID { skills in
        guard var skill = skills.first(where: { $0.id == id }) else { return [] }
        change(&skill)
        return [skill]
      }
    } catch {
      show(String(localized: "Couldn't change \(MarketText.title(name)): \(error.localizedDescription)"), ok: false)
    }
  }

  func removeSkill(_ skill: MarketSkill) async {
    do {
      try await putSkills(remove: [skill.id])
      show(String(localized: "\(MarketText.title(skill.name)) removed."))
    } catch {
      show(
        String(localized: "Couldn't change \(MarketText.title(skill.name)): \(error.localizedDescription)"), ok: false)
    }
  }
}

extension MarketplaceModel {
  /// The host's Kettu plugins, which the composer and New session read as well.
  var kettuPlugins: HostPlugins { HostPlugins.of(host) }

  /// An item's tile, with a remote server's site icon once read.
  func art(_ item: MarketItem) -> MarketTileArt {
    .of(item, site: siteURL(item).flatMap { SiteIcons.shared.icon(for: $0) })
  }

  /// The address a remote server connects to, whose site's icon stands in for a mark.
  func siteURL(_ item: MarketItem) -> URL? {
    let spec: McpSpec? =
      switch item {
      case .server(let server): BrandMark.named(server.brand) == nil ? server.spec : nil
      case .kept(let kept): BrandMark.named(kept.name) == nil ? kept.spec : nil
      default: nil
      }
    return spec?.url.flatMap(URL.init(string:))
  }

  /// A row's facts after its kind: who publishes it and how many installed it.
  func facts(_ item: MarketItem) -> [Text] {
    switch item {
    case .server(let server):
      return server.publisher.isEmpty ? [] : [Text(verbatim: server.publisher)]
    case .kept(let kept):
      return [Text(verbatim: kept.spec.runs)]
    case .skill(let skill):
      return [Text(verbatim: skill.publisher)]
    case .keptSkill(let skill):
      return [Text(verbatim: skill.origin)]
    }
  }
}

/// What the page's toast says, whether it went well, and an optional quick action such as Change.
struct MarketToast: Equatable, Identifiable {
  let id = UUID()
  var title: String?
  var subtitle: String?
  let text: String
  let ok: Bool
  /// Done on its side, but waiting for something such as a review.
  var waiting = false
  var actionTitle: String?
  var action: (@MainActor () -> Void)?

  static func == (lhs: MarketToast, rhs: MarketToast) -> Bool {
    lhs.id == rhs.id && lhs.title == rhs.title && lhs.subtitle == rhs.subtitle && lhs.text == rhs.text
      && lhs.ok == rhs.ok && lhs.waiting == rhs.waiting && lhs.actionTitle == rhs.actionTitle
  }
}

/// Names as the desktop shows them.
enum MarketText {
  private static let cased: [String: String] = [
    "ai": "AI", "api": "API", "aws": "AWS", "claude": "Claude", "codex": "Codex", "css": "CSS", "docx": "DOCX",
    "github": "GitHub", "gitlab": "GitLab", "html": "HTML", "ios": "iOS", "json": "JSON", "lsp": "LSP", "mcp": "MCP",
    "md": "MD", "pdf": "PDF", "pptx": "PPTX", "pr": "PR", "sdk": "SDK", "sql": "SQL", "ui": "UI", "url": "URL",
    "xlsx": "XLSX",
  ]

  /// A name to show for a slug such as `code-review` (Code review); other names stay as they are.
  static func title(_ name: String) -> String {
    guard name.wholeMatch(of: /[a-z0-9][a-z0-9._-]*/) != nil else { return name }
    let words = name.split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init)
    return words.enumerated().map { index, word in
      cased[word] ?? (index == 0 ? word.prefix(1).uppercased() + word.dropFirst() : word)
    }
    .joined(separator: " ")
  }

  /// "48K installs", or "1 install".
  static func installs(_ count: Int) -> Text {
    count < 1000
      ? Text("\(count) installs")
      : Text("\(count.formatted(.number.notation(.compactName))) installs")
  }
}
