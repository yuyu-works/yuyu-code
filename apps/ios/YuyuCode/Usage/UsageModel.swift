import SwiftUI
import YuyuKit

/// The page's two parts, which its two tiles switch.
enum UsagePart: Hashable, Sendable { case stats, quota }

/// Repeated links must also reset the selection when the destination is already visible.
struct UsageRequest: Hashable, Sendable {
  let id = UUID()
  let part: UsagePart
}

/// The agents the statistics keep to: one agent on every computer that has it, or the agents
/// signed in to one account.
struct UsageFocus: Hashable {
  var agentId: String
  var tier: String?
  /// The plan account's card, when the agents share one.
  var card: String?
  /// The agents' ids by computer.
  var places: [String: Set<String>]
}

/// What the breakdown lists.
enum UsageGroup: String, CaseIterable { case model, project, agent, type }

/// A plan window the statistics count, from its start to its reset.
struct UsageWindow: Hashable {
  /// The window's id in the account's limits.
  var id: String
  var name: String
  var span: DayRange
}

/// What the page reads from a computer. Answers to another question are not added to these.
struct UsageAsk: Hashable {
  var range: UsageRange
  /// A plan window's span in whole quarter hours, in place of the range.
  var span: DayRange?
  var scope = UsageScope.computer
  var model: String?
  var project: String?

  /// Everything the computer counts in the range.
  var plain: Bool { scope == .computer && model == nil && project == nil }
}

/// One computer's answer: the figures asked for, and what the page shows beside them.
struct UsageReading {
  var ask: UsageAsk
  var page: UsagePage
  /// Every agent's last 53 weeks in the chosen source, unfiltered by model or project, for the tile.
  var base: UsagePage
  /// The same as `page` without the model, for the list of models, and without the project.
  var models: UsagePage?
  var projects: UsagePage?
  /// Yesterday up to the same time of day, for a day that is under way.
  var earlier: UsageSummary?
}

/// The page's filters and figures. Each computer keeps its own usage, so the page reads every one
/// shown and adds the answers up; what the views draw is worked out here, once per change.
@Observable
final class UsagePageModel {
  /// What this device last read of a host, shown while the host is offline.
  struct Saved {
    var reading: UsageReading
    var status: UsageStatus?
    var readAt: Date
    var owner: PairingAccount?
    var access: DeviceCache.UsageAccess?
  }

  /// How the page's own read of an agent's plan limits goes.
  typealias LimitRead = PlanLimitReadTracker.State

  @ObservationIgnored private static var keptRange = UsageRange.days(30)
  @ObservationIgnored private static var keptMetric = UsageMetric.tokens
  @ObservationIgnored private static var keptGroup = UsageGroup.model
  /// Shared across page visits and windows so automatic limit refreshes coalesce, stay
  /// rate-limited per account/agent key, and broadcast completion to every active Usage view.
  @ObservationIgnored private static let sharedReads = PlanLimitReadStore()

  private(set) var range: UsageRange
  private(set) var window: UsageWindow?
  private(set) var scope = UsageScope.computer
  private(set) var metric: UsageMetric
  private(set) var currency: String?
  private(set) var focus: UsageFocus? {
    didSet { updateImporting() }
  }
  private(set) var modelFilter: String?
  private(set) var projectFilter: String?
  var group: UsageGroup { didSet { Self.keptGroup = group } }

  /// The figures as the views draw them; nil until the first computer answered.
  private(set) var board: UsageBoard? {
    didSet { updateImporting() }
  }
  private(set) var tile: UsageTile?
  /// The answers `board` was made of, added up, for the export.
  @ObservationIgnored private(set) var page: UsagePage?
  private(set) var status: UsageStatus?
  private(set) var fromComputer: Bool?
  /// Only the reading row needs to update for every change in the byte counts.
  private(set) var isImporting = false
  private(set) var loading = false
  private(set) var syncing = false
  private(set) var error: String?
  /// Why a filter was taken off again, for a toast.
  var refusal: String?
  /// By `PlanCard.readKey`. Reads directly from the shared observable store so reopened or
  /// parallel Usage views always receive completion updates for in-flight refreshes.
  var limitReads: [String: LimitRead] { Self.sharedReads.states }
  /// Each host's agents with usage, by the host's id.
  private(set) var used: [String: [String]] = [:]
  /// When the newest answer came.
  private(set) var readAt: Date?
  private(set) var showingSaved = false
  private(set) var waiting: [String] = []
  private(set) var failed: [String] = []
  /// The hosts whose figures are not in the sums.
  private(set) var missing: [String] = []

  @ObservationIgnored private var hosts: [HostModel] = []
  @ObservationIgnored private var readings: [String: UsageReading] = [:]
  @ObservationIgnored private var statuses: [String: UsageStatus] = [:]
  @ObservationIgnored private var active = false
  @ObservationIgnored private var owner: PairingAccount?
  private struct Connection: Equatable {
    let host: ObjectIdentifier
    let revision: Int
  }
  @ObservationIgnored private var connected: [String: Connection] = [:]
  /// Includes offline computers, whose records can also be cleared while the page is open.
  @ObservationIgnored private var boardRecords: [String: Connection] = [:]
  @ObservationIgnored private var savedDates: [String: Date] = [:]
  @ObservationIgnored private var pace: [String: UsageReadPace] = [:]
  @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private var readers: [String: Task<Void, Never>] = [:]
  private struct Query: Equatable {
    var ask: UsageAsk
    var today: Double
  }
  @ObservationIgnored private var queries: [String: Query] = [:]
  @ObservationIgnored private var failures: [String: String] = [:]
  /// Per host: the range catching up last read it for, so it does so once per range.
  @ObservationIgnored private var caughtUp: [String: DayRange] = [:]
  @ObservationIgnored private var latest: String?
  @ObservationIgnored private let starts = UsageLogStarts()
  @ObservationIgnored private var syncs: [String: UUID] = [:]
  /// The connected hosts whose plan limits were asked while the page shows.
  @ObservationIgnored private var limitsAsked: Set<String> = []
  @ObservationIgnored private var expired = ExpiredPlanReads()

  init() {
    range = Self.keptRange
    metric = Self.keptMetric
    group = Self.keptGroup
  }

  private var ask: UsageAsk {
    UsageAsk(range: range, span: window?.span.quarters, scope: scope, model: modelFilter, project: projectFilter)
  }

  var readingLimits: Bool { limitReads.values.contains(.reading) }
  private var refreshing = false
  var busy: Bool { readingLimits || syncing || refreshing }
  /// The figures still answer the filters of a moment ago.
  private(set) var behind = false
  var canExport: Bool { !behind && board?.empty == false && page != nil }
  var neverCounted: Bool {
    UsagePageMerge.neverCounted(first: board?.first, plain: board?.ask.plain, focused: focus != nil)
  }
  var importing: ScanProgress? { status?.importing(neverCounted: neverCounted) }

  // MARK: Filters

  func showRecentCost() {
    let previous = ask
    resetFiltersForHostChange()
    range = .days(30)
    Self.keptRange = range
    metric = .cost
    Self.keptMetric = metric
    if previous == ask { draw() } else { load() }
  }

  func choose(range next: UsageRange) {
    guard next != range || window != nil else { return }
    window = nil
    range = next
    Self.keptRange = next
    load()
  }

  func choose(window next: UsageWindow?) {
    guard next != window else { return }
    window = next
    if next == nil { range = .days(30) }
    load()
  }

  func choose(scope next: UsageScope) {
    guard next != scope else { return }
    scope = next
    load()
  }

  func choose(metric next: UsageMetric) {
    guard next != metric else { return }
    metric = next
    Self.keptMetric = next
    draw()
  }

  func choose(currency next: String?) {
    guard next != currency else { return }
    currency = next
    draw()
  }

  /// Keeps the figures to `next`, everything with nil.
  func choose(focus next: UsageFocus?) {
    guard next != focus else { return }
    focus = next
    let reread = window != nil || modelFilter != nil
    if window != nil {
      window = nil
      range = .days(30)
    }
    modelFilter = nil
    if reread { load() } else { draw() }
  }

  /// Keeps every chart to one model, or takes the filter off when it is that one already.
  func choose(model next: String?) {
    modelFilter = next == modelFilter ? nil : next
    load()
  }

  func choose(project next: String?) {
    projectFilter = next == projectFilter ? nil : next
    load()
  }

  /// Clears host-scoped filters when the selected computer scope changes so filters bound to one
  /// host cannot zero out statistics on another host or drop hosts from All computers.
  func resetFiltersForHostChange() {
    focus = nil
    window = nil
    modelFilter = nil
    projectFilter = nil
  }

  // MARK: Reading

  func pause() {
    active = false
    starts.stopAll()
    syncs.removeAll()
    syncing = false
    for reader in readers.values { reader.cancel() }
    for timer in timers.values { timer.cancel() }
    readers = [:]
    timers = [:]
    pace = [:]
    connected = [:]
    queries = [:]
    loading = false
  }

  /// A connection change restarts the SwiftUI task for the whole page. Keep the other
  /// computers' reads and deadlines, even if the list was reordered.
  func open(_ hosts: [HostModel]) async {
    guard !Task.isCancelled else { return }
    let account = hosts.first?.app?.account.pairingAccount
    let switched = owner !== account
    if switched { pause() }
    owner = account
    let live = hosts.filter { $0.state.isConnected }
    let next = Dictionary(
      uniqueKeysWithValues: live.map {
        ($0.id, Connection(host: ObjectIdentifier($0), revision: $0.usageRevision))
      })
    let joining = live.filter { connected[$0.id] != next[$0.id] }
    for id in connected.keys where connected[id] != next[id] {
      starts.stop(id)
      syncs[id] = nil
      readers.removeValue(forKey: id)?.cancel()
      timers.removeValue(forKey: id)?.cancel()
      pace[id] = nil
      queries[id] = nil
    }
    let scopeChanged = Set(self.hosts.map(\.id)) != Set(hosts.map(\.id))
    if (switched || scopeChanged) && !self.hosts.isEmpty { resetFiltersForHostChange() }
    if switched || scopeChanged || !active || connected.contains(where: { next[$0.key] != $0.value }) {
      board = nil
      tile = nil
      page = nil
      used = [:]
      missing = []
      readAt = nil
    }
    self.hosts = hosts
    active = true
    syncing = !syncs.isEmpty
    loading = !readers.isEmpty
    let continuing = Set(live.filter { connected[$0.id] == next[$0.id] }.map(\.id))
    connected = next
    readings = readings.filter { continuing.contains($0.key) && savedDates[$0.key] == nil }
    statuses = statuses.filter { continuing.contains($0.key) }
    failures = failures.filter { continuing.contains($0.key) }
    savedDates = [:]
    caughtUp = [:]
    if let latest, !continuing.contains(latest) { self.latest = nil }
    var restore: [HostModel] = []
    for host in hosts where readings[host.id] == nil {
      if let saved = saved(on: host) {
        display(saved, on: host)
      } else if host.deviceCache != nil {
        restore.append(host)
      }
    }
    show()
    for host in live where readings[host.id]?.ask != ask || !continuing.contains(host.id) {
      read(host)
    }
    for host in live { start(host) }
    await withTaskGroup(of: Void.self) { group in
      for host in restore { group.addTask { await self.restore(host) } }
      if !joining.isEmpty { group.addTask { await QuotaSources.shared.read(joining) } }
      for host in live { group.addTask { await self.follow(host) } }
    }
  }

  private func saved(on host: HostModel) -> Saved? {
    guard let saved = host.savedUsage, saved.owner === owner, saved.owner?.isCurrent != false,
      saved.access?.isCurrent != false
    else { return nil }
    return saved
  }

  private func display(_ saved: Saved, on host: HostModel) {
    guard ask.plain, ask.span == nil else { return }
    if matches(saved.reading) {
      readings[host.id] = saved.reading
    } else {
      let calendar = UsageCalendar()
      guard !hosts.contains(where: \.state.isConnected),
        let page = saved.reading.base.offlineSlice(for: range, today: calendar.day(of: Self.now), calendar: calendar)
      else { return }
      readings[host.id] = UsageReading(ask: ask, page: page, base: page)
    }
    savedDates[host.id] = saved.readAt
    statuses[host.id] = statuses[host.id] ?? saved.status
  }

  private func restore(_ host: HostModel) async {
    guard let owner, let access = host.deviceCache?.usage(on: host.id, owner: owner), let figures = await access.load(),
      !Task.isCancelled, shows(host), access.isCurrent, readings[host.id] == nil
    else { return }
    let calendar = UsageCalendar()
    guard let page = figures.page(for: range, today: calendar.day(of: Self.now), calendar: calendar) else { return }
    if let newer = saved(on: host), newer.readAt >= figures.readAt {
      display(newer, on: host)
      show()
      return
    }
    let saved = Saved(
      reading: UsageReading(ask: UsageAsk(range: range), page: page, base: page), status: nil,
      readAt: figures.readAt, owner: owner, access: access)
    host.savedUsage = saved
    display(saved, on: host)
    show()
  }

  private func start(_ host: HostModel) {
    guard shows(host), host.isInFront else { return }
    starts.start(host.id) { [weak self] in
      guard let self else { return }
      await self.readStatus(host)
      await self.sync(host)
    }
  }

  private func follow(_ host: HostModel) async {
    for await update in host.updates() {
      // A closed page's stream still hands over what it holds; none of it is read.
      guard !Task.isCancelled, shows(host) else { return }
      // Each host's follower hears the app come back; one of them reads for them all.
      if case .foreground = update {
        if pace[host.id]?.startedReading != true {
          read(host)
          start(host)
        }
        if host.id == hosts.first(where: \.state.isConnected)?.id { Task { await readAgain() } }
      }
      guard case .event(let event) = update else { continue }
      switch event["type"]?.stringValue {
      case "usage.changed":
        pace[host.id, default: UsageReadPace()].changed()
        scheduleChange(host)
      case "usage.status":
        guard let status = try? event["status"]?.decode(as: UsageStatus.self) else { continue }
        statuses[host.id] = status
        showStatus()
      case "usage.externalQuotasChanged": await QuotaSources.shared.read([host], bypassCooldown: true)
      default: break
      }
    }
  }

  private func shows(_ host: HostModel) -> Bool {
    active && owner?.isCurrent != false && !host.wasRemoved && hosts.contains { $0 === host }
      && host.app?.allHosts.contains { $0 === host } == true
  }

  private func scheduleChange(_ host: HostModel) {
    let id = host.id
    guard timers[id] == nil, shows(host), host.state.isConnected,
      let delay = pace[id]?.delay(foreground: host.isInFront, reading: readers[id] != nil || syncs[id] != nil)
    else { return }
    if delay == .zero {
      read(host)
      return
    }
    timers[id] = Task {
      do { try await Task.sleep(for: delay) } catch { return }
      guard !Task.isCancelled else { return }
      timers[id] = nil
      scheduleChange(host)
    }
  }

  /// Read again: the plan limits, the other sources and the agents' logs.
  func refresh() async {
    guard active, !refreshing else { return }
    refreshing = true
    defer { refreshing = false }
    let live = hosts.filter { $0.state.isConnected }
    let failedProviders = await withTaskGroup(of: [String].self) { group in
      for host in live where !host.providers.isEmpty {
        group.addTask { await self.refreshBalances(host) }
      }
      group.addTask {
        await self.readLimits(live, force: true)
        return []
      }
      group.addTask {
        await QuotaSources.shared.read(live, again: true)
        return []
      }
      for host in live {
        group.addTask {
          await self.sync(host, refresh: true)
          return []
        }
      }
      var failures = Set<String>()
      for await names in group { failures.formUnion(names) }
      return failures.sorted()
    }
    guard !Task.isCancelled, !failedProviders.isEmpty, live.allSatisfy({ shows($0) }) else { return }
    let names = failedProviders.formatted(.list(type: .and).locale(ShownLanguage.locale))
    refusal = String(localized: "Couldn’t refresh balances for \(names)", table: "Yuyu")
  }

  private func refreshBalances(_ host: HostModel) async -> [String] {
    var failed: [String] = []
    for provider in host.providers where !provider.isLocal && !provider.disabled && provider.balanceSpec != nil {
      guard !Task.isCancelled, shows(host) else { return [] }
      if !(await host.refreshUsageBalance(provider)) { failed.append(provider.name) }
    }
    return failed
  }

  @discardableResult
  private func readStatus(_ host: HostModel) async -> Bool {
    guard let status = try? await host.client.usageStatus(), !Task.isCancelled, shows(host) else { return false }
    statuses[host.id] = status
    showStatus()
    return true
  }

  @ObservationIgnored private var visibleCards = Set<String>()

  func markVisible(_ id: String, _ visible: Bool) {
    if visible { visibleCards.insert(id) } else { visibleCards.remove(id) }
  }

  /// Asks for the plan limits once the computers said which agents they have. The page opens again
  /// each time a connection comes or goes; only a computer new to it is asked then.
  func openLimits(_ hosts: [HostModel]) async {
    let live = Self.readable(hosts)
    limitsAsked.formIntersection(live.map(\.id))
    await readLimits(live.filter { limitsAsked.insert($0.id).inserted })
  }

  /// The next time the page shows, it asks every computer again (subject to the automatic
  /// cooldown) and drops stale failure indicators from the prior visit.
  func leftPage() {
    pause()
    limitsAsked = []
    Self.sharedReads.clearFailures()
  }

  /// Reads again what may have changed while it was not looked at: after the app or the quota came
  /// back to the front. Automatic refreshes coalesce and stay throttled per account/host.
  func readAgain() async {
    let live = Self.readable(hosts)
    let connected = hosts.filter { $0.state.isConnected }
    async let sources: Void = QuotaSources.shared.read(connected)
    await readLimits(live, quiet: true)
    await sources
  }

  /// Reads the accounts with a window that reset since it was read. Bypasses the automatic
  /// cooldown so a window resetting right after an earlier refresh still triggers once.
  func readExpired(_ cards: [ExpiredPlanReads.Card], of board: [QuotaCard]) async {
    let due = expired.due(cards)
    guard !due.isEmpty else { return }
    let places = board.filter { due.contains($0.id) }.flatMap(\.card.places)
    await readLimits(Self.readable(hosts), quiet: true, bypassCooldown: true) { host, agent in
      places.contains { $0.hostId == host && $0.agentId == agent }
    }
  }

  /// Quietly refreshes one agent's plan limits for surfaces outside Usage (such as Session info),
  /// sharing the same in-flight coalescing and cooldown gate.
  static func refreshLimitsIfDue(for agent: AgentStatus, on host: HostModel) async {
    guard host.state.isConnected else { return }
    let key: String =
      if agent.providers == nil, let account = host.app?.planReadings.accountKey(of: agent) {
        PlanCard.accountPrefix + account
      } else {
        PlanCard.readKey(host.id, agent.id)
      }
    guard !sharedReads.start([key], force: false, quiet: true).isEmpty else { return }
    let ok = (try? await host.client.refreshLimits(agent.id)) != nil
    sharedReads.finish(key, ok: ok, quiet: true, cancelled: Task.isCancelled)
  }

  private static func readable(_ hosts: [HostModel]) -> [HostModel] {
    hosts.filter { $0.state.isConnected && $0.known.contains(.agents) }
  }

  /// Asks one account's agents for its limits again.
  func retry(_ card: PlanCard) async {
    let places = card.places.map { ($0.hostId, $0.agentId) }
    await readLimits(hosts.filter { $0.state.isConnected }, force: true) { host, agent in
      places.contains { $0.0 == host && $0.1 == agent }
    }
  }

  /// Asks for the plan limits' current use; they arrive in the agents' status. An account is read
  /// once, through the first of its computers that manages to, an agent that runs before one only
  /// installed; what cannot be told to be one account is read on each computer. `force` skips both
  /// local and host cooldowns. A `quiet` read shows no progress and no failure, and like every read
  /// not forced leaves out what is being read already or was just refreshed.
  private func readLimits(
    _ hosts: [HostModel], force: Bool = false, quiet: Bool = false, bypassCooldown: Bool = false,
    only: (String, String) -> Bool = { _, _ in true }
  ) async {
    var indices: [String: Int] = [:]
    var accounts: [(key: String, through: [(running: Bool, client: HostClient, agentId: String)])] = []
    let identities =
      hosts.first?.app?.planReadings.accounts ?? AccountKeys(hosts.flatMap(\.agents).map(\.accountIdentity))
    for host in hosts {
      for agent in host.agents.listedAgents where only(host.id, agent.id) {
        if agent.providers != nil {
          accounts.append((PlanCard.readKey(host.id, agent.id), [(true, host.client, agent.id)]))
        } else if let account = identities.key(of: agent.accountIdentity),
          agent.state == "ready" || agent.state == "available",
          !agent.limits.isEmpty || agent.capabilities?.reports == true
        {
          let key = PlanCard.accountPrefix + account
          let way = (running: agent.state == "ready", client: host.client, agentId: agent.id)
          if let index = indices[key] {
            accounts[index].through.append(way)
          } else {
            indices[key] = accounts.count
            accounts.append((key, [way]))
          }
        } else if agent.state == "ready" && !agent.limits.isEmpty {
          accounts.append((PlanCard.readKey(host.id, agent.id), [(true, host.client, agent.id)]))
        }
      }
    }
    let started = Set(
      Self.sharedReads.start(
        accounts.map(\.key), force: force, quiet: quiet, bypassCooldown: bypassCooldown))
    accounts.removeAll { !started.contains($0.key) }
    guard !accounts.isEmpty else { return }
    await Task.yield()
    await withTaskGroup(of: (String, Bool).self) { group in
      // Put visible accounts into the next available slot without adding another request.
      let queue = accounts
      let byKey = Dictionary(queue.enumerated().map { ($0.element.key, $0.offset) }, uniquingKeysWith: { a, _ in a })
      var pending = Set(queue.indices)
      var cursor = 0
      var active = 0
      while !pending.isEmpty || active > 0 {
        while active < 8 && !pending.isEmpty {
          let visible = visibleCards.lazy.compactMap { byKey[$0] }.first { pending.contains($0) }
          while cursor < queue.count && !pending.contains(cursor) { cursor += 1 }
          let index = visible ?? cursor
          pending.remove(index)
          let account = queue[index]
          active += 1
          let ways = account.through.filter(\.running) + account.through.filter { !$0.running }
          group.addTask {
            for way in ways where !Task.isCancelled {
              if (try? await way.client.refreshLimits(way.agentId, force: force)) != nil { return (account.key, true) }
            }
            return (account.key, false)
          }
        }
        if let (key, ok) = await group.next() {
          active -= 1
          Self.sharedReads.finish(key, ok: ok, quiet: quiet, cancelled: Task.isCancelled)
        }
      }
    }
  }

  /// Turns on counting from the agents' own logs on a computer, then reads them.
  func countLogs(on host: HostModel) async {
    do {
      _ = try await host.client.updateHostSettings(HostSettingsPatch().usageFromComputer(true))
      await readStatus(host)
      await sync(host, refresh: true)
    } catch {
      refusal = error.localizedDescription
    }
  }

  /// Reads the figures for the filters: from the hosts online, else from what was last read.
  func load() {
    guard active else { return }
    caughtUp = [:]
    readings = readings.filter { matches($0.value) }
    savedDates = savedDates.filter { readings[$0.key] != nil }
    if let latest, readings[latest] == nil { self.latest = nil }
    for host in hosts where readings[host.id] == nil {
      if let saved = saved(on: host) {
        display(saved, on: host)
      } else if ask.plain, ask.span == nil, host.deviceCache != nil {
        // The first open may have asked for a different range while offline.
        Task { await restore(host) }
      }
    }
    for host in hosts where host.state.isConnected { read(host) }
    show()
  }

  /// A matching request covers another tap. A new filter or day supersedes a slow response.
  private func read(_ host: HostModel) {
    guard host.state.isConnected, shows(host), host.isInFront else { return }
    let query = Query(ask: ask, today: UsageCalendar().day(of: Self.now))
    guard queries[host.id] != query else { return }
    readers[host.id]?.cancel()
    queries[host.id] = query
    timers.removeValue(forKey: host.id)?.cancel()
    pace[host.id, default: UsageReadPace()].started()
    failures[host.id] = nil
    loading = true
    readers[host.id] = Task {
      if !Task.isCancelled, shows(host), host.isInFront { await readOnce(host) }
      guard !Task.isCancelled else { return }
      readers[host.id] = nil
      queries[host.id] = nil
      loading = !readers.isEmpty
      show()
      catchUp()
      scheduleChange(host)
    }
  }

  /// All time starts at the first day with usage on any host, so a host read before another moved
  /// it reads again, once for each range it is behind.
  private func catchUp() {
    guard window == nil, range == .all else { return }
    let calendar = UsageCalendar()
    let wanted = calendar.range(range, today: calendar.day(of: Self.now), first: earliest)
    for host in hosts
    where host.state.isConnected && readers[host.id] == nil && failures[host.id] == nil
      && savedDates[host.id] == nil && caughtUp[host.id] != wanted
      && readings[host.id].map({ $0.ask == ask && $0.page.range != wanted }) == true
    {
      caughtUp[host.id] = wanted
      read(host)
    }
  }

  private static var now: Double { Date.now.timeIntervalSince1970 * 1000 }

  /// Reads one host's figures and shows them as soon as they are here. An answer to filters
  /// changed meanwhile is dropped and the host read again.
  private func readOnce(_ host: HostModel) async {
    let access = owner.flatMap { host.deviceCache?.usage(on: host.id, owner: $0) }
    let ask = ask
    do {
      let reading = try await Self.read(host.client, ask, first: earliest) { daily in
        guard !Task.isCancelled, shows(host), access?.isCurrent != false, ask == self.ask else { return }
        readings[host.id] = UsageReading(ask: ask, page: daily, base: daily)
        savedDates[host.id] = nil
        latest = host.id
        readAt = .now
        show()
      }
      guard !Task.isCancelled, shows(host), access?.isCurrent != false else { return }
      guard ask == self.ask else { return }
      guard reading.page.summary.keeps(model: ask.model, project: ask.project) else {
        // Its Kettu does not know the filter and answered with everything.
        modelFilter = nil
        projectFilter = nil
        refusal = String(localized: "Update Kettu on \(host.displayName) to look at one model or project.")
        load()
        return
      }
      if reading.page.summary.days.isEmpty {
        // A temporarily unavailable database also returns an empty summary.
        if ask.plain, ask.span == nil, statuses[host.id] == nil || saved(on: host) != nil {
          let confirmed = await readStatus(host)
          guard !Task.isCancelled, shows(host), ask == self.ask, access?.isCurrent != false else { return }
          if !confirmed, saved(on: host) != nil {
            failures[host.id] = String(localized: "Couldn’t read usage")
            return
          }
        }
        if statuses[host.id]?.unavailable == true {
          failures[host.id] = String(localized: "Couldn’t read usage")
          return
        }
      }
      readings[host.id] = reading
      savedDates[host.id] = nil
      failures[host.id] = nil
      latest = host.id
      let date = Date.now
      readAt = date
      if ask.plain, ask.span == nil, !reading.page.summary.days.isEmpty || statuses[host.id]?.unavailable == false {
        host.savedUsage = Saved(reading: reading, status: statuses[host.id], readAt: date, owner: owner, access: access)
        access?.save(reading.page, at: date, allTime: ask.range == .all)
      }
    } catch {
      guard !Task.isCancelled, shows(host), ask == self.ask else { return }
      failures[host.id] = error.localizedDescription
    }
  }

  private static func read(
    _ client: HostClient, _ ask: UsageAsk, first known: Double?, onDaily: (UsagePage) -> Void
  ) async throws -> UsageReading {
    let calendar = UsageCalendar()
    let now = Self.now
    let today = calendar.day(of: now)
    let heat = calendar.heatmapRange(today: today)
    var first = known
    while true {
      let range = ask.span ?? calendar.range(ask.range, today: today, first: first)
      let compared = ask.span == nil ? UsageBoard.before(ask.range, range, calendar) : nil
      // The activity always shows the last 53 weeks, whatever the range.
      let from = min(calendar.day(of: range.from), heat.from, compared?.from ?? .infinity)
      let starts = calendar.dayStarts(DayRange(from: from, to: max(heat.to, ask.span == nil ? range.to : 0)))
      let clock = ask.span == nil ? calendar.clockRange(range) : range
      let request = ClockRequest(
        from: clock.from, to: clock.to, zones: calendar.clockZones(from: clock.from, to: clock.to))
      let summary = try await client.usageSummary(
        dayStarts: starts, from: range.from, to: range.to, scope: ask.scope, clock: request, model: ask.model,
        project: ask.project)
      try Task.checkCancellation()
      // This host's first day with usage is known only from its answer.
      let seen = [first, summary.first].compactMap(\.self).filter(\.isFinite).min()
      if ask.span == nil, seen != first, calendar.range(ask.range, today: today, first: seen).from != range.from {
        first = seen
        continue
      }
      func page(_ summary: UsageSummary, hours: UsagePage.HourlySummary? = nil) -> UsagePage {
        UsagePage(
          calendar: calendar, today: today, starts: starts, range: range, summary: summary, hours: hours, clock: clock)
      }
      /// The same range with other filters, or by other periods; nil when nothing asks for it.
      @Sendable func more(_ starts: [Double]?, _ model: String?, _ project: String?, _ scope: UsageScope) async throws
        -> UsageSummary?
      {
        guard let starts else { return nil }
        return try await client.usageSummary(
          dayStarts: starts, from: range.from, to: range.to, scope: scope, model: model, project: project)
      }
      let fine = UsageBoard.fineStarts(ask, range, today: today, calendar)
      let dailyFirst = fine != nil && ask.plain && ask.span == nil && !summary.days.isEmpty
      if dailyFirst {
        var daily = page(summary)
        daily.readingHours = true
        onDaily(daily)
      }
      let plan = UsagePageMerge.AuxiliaryPlan(scope: ask.scope, model: ask.model, project: ask.project)
      async let hours = more(fine, ask.model, ask.project, ask.scope)
      async let base = more(plan.needsBase ? starts : nil, nil, nil, plan.baseScope)
      async let models = more(plan.needsModels ? starts : nil, nil, ask.project, ask.scope)
      async let projects = more(plan.needsProjects ? starts : nil, ask.model, nil, ask.scope)
      async let earlier = Self.yesterday(client, ask, today: today, now: now, calendar)
      let fineSummary: UsageSummary?
      do {
        fineSummary = try await hours
      } catch {
        guard dailyFirst else { throw error }
        try Task.checkCancellation()
        fineSummary = nil
      }
      let main = page(
        summary, hours: fine.flatMap { starts in fineSummary.map { .init(starts: starts, summary: $0) } })
      let wide = try await base.map { page($0) } ?? main
      let (modelRows, projectRows) = try await (models, projects)
      return await UsageReading(
        ask: ask, page: main, base: wide, models: plan.reuseBaseForModels ? wide : modelRows.map { page($0) },
        projects: plan.reuseBaseForProjects ? wide : projectRows.map { page($0) }, earlier: earlier)
    }
  }

  /// Yesterday until this time of day, which today is compared with.
  private static func yesterday(
    _ client: HostClient, _ ask: UsageAsk, today: Double, now: Double, _ calendar: UsageCalendar
  ) async -> UsageSummary? {
    guard ask.span == nil, ask.range == .days(1) else { return nil }
    let from = calendar.add(days: -1, to: today)
    let to = from + ((now - today) / 900_000).rounded() * 900_000
    guard to > from else { return nil }
    return try? await client.usageSummary(
      dayStarts: [from, to], from: from, to: to, scope: ask.scope, model: ask.model, project: ask.project)
  }

  private func sync(_ host: HostModel, refresh: Bool = false) async {
    guard !Task.isCancelled, shows(host), host.isInFront else { return }
    guard host.state.isConnected, statuses[host.id]?.fromComputer == true, syncs[host.id] == nil else {
      if refresh { read(host) }
      return
    }
    let token = UUID()
    syncs[host.id] = token
    syncing = true
    defer {
      if syncs[host.id] == token {
        syncs[host.id] = nil
        syncing = !syncs.isEmpty
        if refresh && !Task.isCancelled { read(host) }
        scheduleChange(host)
      }
    }
    try? await host.client.syncUsage()
    if !Task.isCancelled, shows(host), host.isInFront { await readStatus(host) }
  }

  private var earliest: Double? { readings.values.compactMap(\.base.summary.first).min() }

  private func matches(_ reading: UsageReading) -> Bool {
    guard reading.ask == ask else { return false }
    if let span = ask.span { return reading.page.range == span }
    let calendar = UsageCalendar()
    return reading.page.range
      == calendar.range(range, today: calendar.day(of: Self.now), first: reading.page.range.from)
  }

  // MARK: Drawing

  /// Works the figures out again and says what failed when no host online could be read.
  private func show() {
    let live = hosts.filter { $0.state.isConnected }
    error =
      !live.isEmpty && live.allSatisfy { failures[$0.id] != nil }
      ? live.compactMap { failures[$0.id] }.first : nil
    draw()
  }

  /// What the computers say of their logs, which comes many times a second while they are read. None
  /// of the figures come from it, so they are left as they are.
  private func showStatus() {
    let slots = hosts.map { UsageHostSlot(id: $0.id, isConnected: $0.state.isConnected) }
    let next = UsagePageMerge.merge(hosts: slots, pages: [:], statuses: statuses, latest: nil).status
    guard next != status else { return }
    status = next
    if fromComputer != next?.fromComputer { fromComputer = next?.fromComputer }
    updateImporting()
  }

  private func updateImporting() {
    if isImporting != (importing != nil) { isImporting.toggle() }
  }

  private func draw() {
    let slots = hosts.map { UsageHostSlot(id: $0.id, isConnected: $0.state.isConnected) }
    let ask = ask
    let focus = focus
    let current = readings.filter { matches($0.value) && (focus == nil || !$0.value.page.isPreview) }
    let fresh = current.filter { savedDates[$0.key] == nil }
    let newest = latest.flatMap { fresh[$0] == nil ? nil : $0 } ?? fresh.keys.first
    waiting = hosts.filter {
      $0.state.isConnected && fresh[$0.id] == nil && failures[$0.id] == nil
    }.map(\.displayName)
    failed = hosts.filter { failures[$0.id] != nil }.map(\.displayName)
    func merge(_ keep: (String, UsageReading) -> UsagePage?) -> UsagePageMerge.Result {
      var pages: [String: UsagePage] = [:]
      for (id, reading) in current { pages[id] = keep(id, reading) }
      return UsagePageMerge.merge(
        hosts: slots, pages: pages, statuses: statuses, latest: newest, failed: Set(failures.keys))
    }
    let all = merge { $1.base }
    showStatus()
    showingSaved = !current.isEmpty && fresh.isEmpty
    if showingSaved { readAt = current.keys.compactMap { savedDates[$0] }.max() }
    if current.isEmpty { readAt = nil }
    let records = Dictionary(
      uniqueKeysWithValues: hosts.map {
        ($0.id, Connection(host: ObjectIdentifier($0), revision: $0.usageRevision))
      })
    let sameRecords = boardRecords == records && owner?.isCurrent != false
    if !current.isEmpty, used != all.used { used = all.used }
    if current.isEmpty, !sameRecords, !used.isEmpty { used = [:] }
    if let board {
      let today = UsageCalendar().day(of: Self.now)
      // Switching back before a reply can match the board's filters without
      // having any current reading, especially for a model or project.
      if UsagePageMerge.keepPrevious(
        changed: behind || board.ask != ask, reading: queries.values.contains(Query(ask: ask, today: today)),
        hasCurrent: !current.isEmpty,
        sameRecords: sameRecords, previousDay: board.today, today: today, preview: board.isPreview,
        focused: focus != nil)
      {
        // Keep the display in place without letting export use the old answers.
        behind = true
        page = nil
        if !UsagePageMerge.keepPreviousTile(previousScope: board.ask.scope, nextScope: ask.scope) {
          tile = nil
        }
        return
      }
    }
    behind = false
    let names = UsageNames(hosts: hosts)
    func own(_ id: String, _ page: UsagePage?) -> UsagePage? {
      guard var page, let focus else { return page }
      let ids = focus.places[id] ?? []
      page.summary = page.summary.only(ids)
      if let hours = page.hours { page.hours = .init(starts: hours.starts, summary: hours.summary.only(ids)) }
      return page
    }
    tile = all.page.map { UsageTile($0, now: Self.now) }
    guard let rawPage = merge({ own($0, $1.page) }).page, let rawWide = merge({ $1.page }).page else {
      board = nil
      self.page = nil
      missing = []
      return
    }
    self.page = rawPage.exportable ? rawPage : nil
    let currencies = rawPage.summary.currencyTotals(agent: nil).pricedCurrencies.map(\.currency)
    let activeCurrency = currency.flatMap { currencies.contains($0) ? $0 : nil } ?? currencies.first ?? "USD"
    let rawModels = ask.model == nil ? nil : merge { own($0, $1.models) }.page
    let rawProjects = ask.project == nil ? nil : merge { own($0, $1.projects) }.page
    let counted = current.filter {
      all.used[$0.key] != nil && $0.value.page.range == rawPage.range && $0.value.page.starts == rawPage.starts
    }
    missing = hosts.filter { counted[$0.id] == nil && !$0.state.isConnected }
      .map(\.displayName)
    let earlier = counted.compactMap { id, reading in
      reading.earlier.map { summary in focus.map { summary.only($0.places[id] ?? []) } ?? summary }
    }
    let mergedEarlier = earlier.isEmpty ? nil : UsagePageMerge.sum(earlier)
    let metricPage = rawPage.selectingCost(activeCurrency)
    let metricWide = rawWide.selectingCost(activeCurrency)
    let metricModels = rawModels?.selectingCost(activeCurrency)
    let metricProjects = rawProjects?.selectingCost(activeCurrency)
    let metricEarlier = mergedEarlier?.selectingCost(activeCurrency)
    boardRecords = records
    board = UsageBoard(
      ask: ask, page: metricPage, wide: metricWide, models: metricModels, projects: metricProjects,
      earlier: metricEarlier, focus: focus, metric: metric, names: names, now: Self.now,
      rawPage: rawPage, rawWide: rawWide, rawModels: rawModels, rawProjects: rawProjects,
      currencies: currencies, currency: activeCurrency)
  }
}

/// The agents and projects of the computers shown, by name.
struct UsageNames {
  let hosts: [HostModel]
  /// Every agent, in the computers' own order.
  let order: [String]

  let aliases: [String: String]?
  private let focus: UsageFocus?
  private let keys: AccountKeys?
  var hidden: Bool { aliases != nil }

  init(hosts: [HostModel], aliases: [String: String]? = nil, keys: AccountKeys? = nil, focus: UsageFocus? = nil) {
    self.keys = keys
    self.aliases = aliases
    self.focus = focus
    self.hosts = hosts
    var seen: Set<String> = []
    order = hosts.flatMap { $0.agents.map(\.id) }.filter { seen.insert($0).inserted }
  }

  func agentName(_ id: String) -> String {
    if id.isEmpty { return String(localized: "All agents") }
    if let aliases {
      if let focus, let key = focus.card, focus.places.values.contains(where: { $0.contains(id) }),
        let label = aliases[key]
      {
        return label
      }
      for host in hosts {
        if let agent = host.agents.first(where: { $0.id == id }) {
          let key = keys?.key(of: agent.accountIdentity).map { PlanCard.accountPrefix + $0 }
          if let label = aliases[key ?? PlanCard.readKey(host.id, id)] { return label }
        }
      }
      return aliases["history/" + id] ?? String(localized: "Agent")
    }
    return (hosts.first { host in host.agents.contains { $0.id == id } } ?? hosts.first)?.agentName(id) ?? id
  }

  func exportId(_ id: String) -> String { hidden ? agentName(id) : id }

  /// Host errors can repeat a sign-in verbatim. Only show the app's own text in private mode.
  func failure(_ detail: String) -> String { hidden ? String(localized: "Couldn’t read usage") : detail }

  /// A project path can include the same email or nickname as a sign-in.
  func safe(_ value: String) -> String {
    guard hidden else { return value }
    if value.contains("@") { return "…" }
    let components = value.split(separator: "/")
    for host in hosts {
      for agent in host.agents where agent.name != agent.harnessName && !agent.name.isEmpty {
        if components.contains(where: { $0 == agent.name }) { return "…" }
      }
    }
    return value
  }

  func projectName(_ path: String) -> String {
    safe((hosts.first { host in host.projects.contains { $0.path == path } } ?? hosts.first)?.projectName(path) ?? path)
  }
}
