import Foundation
import Observation
import YuyuKit

/// The teams of whoever is signed in to the server in use: which there are, which one is on the screen, and when the
/// server is asked for them. `TeamSync` reads and checks them.
@Observable
final class TeamsModel {
  /// The teams on the server in use.
  private(set) var all: [TeamDetail] = []
  /// What is saved of the teams on the other servers, by the server's ID.
  private(set) var elsewhere: [String: [TeamDetail]] = [:]
  /// Whether the server said which teams there are.
  private(set) var isListed = false
  /// The list itself needs a newer client. Keep the last known teams and stop polling.
  private(set) var listNeedsUpdate = false
  /// How many attempts in a row got nothing.
  private(set) var failures = 0
  /// The attempt in progress has gone on for ten seconds.
  private(set) var isSlow = false
  /// What covers the screen for a team.
  var flow: TeamFlow? {
    didSet {
      if flow == nil {
        if !hostedVisible, app?.companyServersEnabled == false, isFollowing { hideHosted() }
        openNextInvite()
      }
    }
  }
  /// An invite that was opened while something else covered the screen.
  @ObservationIgnored var nextInvite: String?
  /// When somebody was asked to see to a request, by the request.
  var reminders: [String: Date] = [:]
  /// Whether the teams of whoever is signed in can be asked for.
  private(set) var isReady = false
  /// The team that was opened last on the server in use, kept for the next launch.
  private var chosen: String?
  /// The records that do not match which the user has read of and gone on from.
  private var passed: Set<TeamPause> = []

  @ObservationIgnored weak var app: AppModel?
  /// Whose teams these are.
  @ObservationIgnored private let following = TeamFollowing()
  @ObservationIgnored private var sync: TeamSync?
  /// One sync ends before the next begins, since both could write the same files.
  @ObservationIgnored private var change: Task<Void, Never>?
  @ObservationIgnored private var changes = 0
  @ObservationIgnored private var loop: Task<Void, Never>?
  @ObservationIgnored private var pausing: Task<Void, Never>?
  @ObservationIgnored private var rechecks: [UUID: Task<TeamSync.Recheck, Never>] = [:]
  @ObservationIgnored private var late: Task<Void, Never>?
  private let defaults = UserDefaults.standard

  /// Whether there are teams to follow at all.
  private var isOn: Bool {
    #if DEBUG
      if staged != nil { return false }
    #endif
    return app.map { $0.teamInstancesEnabled && !$0.isSample } ?? false
  }

  // MARK: - What the screens show

  /// The team on the screen in place of the computers: the one that was opened, from the first frame on, or the first
  /// one on a server that has no computers.
  var shown: TeamDetail? {
    guard let app, app.teamInstancesEnabled, !app.isSample else { return nil }
    if let chosen {
      if let known = team(chosen) { return known }
      var placeholder = TeamDetail(id: chosen)
      placeholder.requiresUpdate = listNeedsUpdate
      return placeholder
    }
    return app.showsCompanyHome ? all.first : nil
  }

  /// Whether it can be said that there are no teams. A server older than teams answers no different from a gateway, so
  /// one that is fine otherwise is taken for that after a second attempt.
  var isSettled: Bool { isListed || failures > 1 }

  func team(_ id: String) -> TeamDetail? { all.first { $0.id == id } }

  /// The teams on a server as far as they are known here.
  func on(_ server: ServerInstance) -> [TeamDetail] {
    server.id == app?.activeInstance.id ? all : elsewhere[server.id] ?? []
  }

  func isShown(_ team: TeamDetail, on server: ServerInstance) -> Bool {
    server.id == app?.activeInstance.id && shown?.id == team.id
  }

  /// The devices that wait for the user in the teams on the server in use, the latest first. A team that can only be
  /// read for now has none to see to.
  var waiting: [TeamRequest<TeamWaitingDevice>] {
    guard isOn else { return [] }
    return all.filter { !$0.requiresUpdate && $0.pause == nil && $0.ending == nil }
      .flatMap { team in team.waiting.map { TeamRequest(team: team, device: $0) } }
      .filter { $0.device.expiresAt > .now }
      .sorted { $0.device.askedAt > $1.device.askedAt }
  }

  /// What became of the devices that did wait, the latest first.
  var handled: [TeamRequest<TeamHandledDevice>] {
    guard isOn else { return [] }
    return all.flatMap { team in team.handled.map { TeamRequest(team: team, device: $0) } }
      .sorted { $0.device.at > $1.device.at }
  }

  /// Another team that has a device of the user's of this kind too, once theirs is out of one. It has to be taken out
  /// of each.
  func alsoIn(_ kind: TeamDeviceKind, besides team: String, isThis: Bool = false) -> TeamDetail? {
    all.first { other in
      other.id != team && other.ending == nil && other.phone == .approved
        && other.devices.contains { $0.kind == kind && $0.standing == .active && $0.isThis == isThis }
    }
  }

  /// Whether the page that stops at a record which does not match comes first.
  func stops(at team: TeamDetail) -> Bool {
    guard let pause = team.pause, pause.isConflict else { return false }
    return !passed.contains(pause)
  }

  func pass(_ pause: TeamPause) { passed.insert(pause) }

  // MARK: - Opening and leaving

  /// Shows a team. One on another server puts that server in use.
  func open(_ team: String, on server: ServerInstance) {
    guard let app else { return }
    guard server.id == app.activeInstance.id else {
      defaults.set(team, forKey: server.storageScope.openTeamDefaultsKey)
      return app.useServer(server.id)
    }
    app.selection = nil
    app.section = .home
    app.popToRoot()
    choose(team)
    restart()
  }

  /// Shows the computers again, where there are any.
  func close() {
    guard let app, chosen != nil, !app.showsCompanyHome else { return }
    app.paths[.home]?.removeAll { if case .team = $0 { true } else { false } }
    choose(nil)
  }

  private func choose(_ team: String?) {
    if chosen != team {
      sync?.discardLeave()
      chosen = team
    }
    guard let key = app?.activeInstance.storageScope.openTeamDefaultsKey else { return }
    defaults.set(team, forKey: key)
  }

  // MARK: - Whose teams

  /// Another server is in use. The team that was open there shows at once, and what is saved of it as soon as it is read.
  func serverChanged() {
    guard isOn, let app else { return }
    following.reset()
    all = []
    chosen = defaults.string(forKey: app.activeInstance.storageScope.openTeamDefaultsKey)
    replace(with: nil)
  }

  private var allowedID: String?
  @ObservationIgnored private var owner: PairingAccount?
  @ObservationIgnored private var probe: Task<Void, Never>?
  @ObservationIgnored private var recoveredDuringProbe = false
  @ObservationIgnored private let gate = HostedTeamGate()
  @ObservationIgnored private var isFollowing = false

  var hostedVisible: Bool {
    guard let app, let allowedID, app.account.account?.profile.id.lowercased() == allowedID else { return false }
    return owner === app.account.pairingAccount && owner?.isCurrent == true
  }

  func foregrounded() {
    guard let app else { return }
    if app.companyServersEnabled { restart() }
    else { follow(app.account.status, foreground: true) }
  }

  /// Follows whoever is signed in to the server in use, or was last: what is saved of their teams stays readable.
  func follow(_ status: AccountStatus, foreground: Bool = false) {
    guard let app, !app.isSample else { return }
    if app.companyServersEnabled {
      if isOn { attach(status) }
      return
    }
    guard YuyuBrand.HOSTED_TEAMS, app.activeInstance.isOfficial, status != .signingIn else { return }
    let account = app.account
    let current = account.pairingAccount
    let id = status.account?.profile.id.lowercased()
    guard HostedTeamGate.matches(current, id) else { return }
    if owner !== current {
      listNeedsUpdate = false
      probe?.cancel()
      probe = nil
      _ = gate.begin(nil)
      // Keep an invite across first sign-in and cancelled retries, never across a previous user's session.
      if let owner, HostedTeamGate.wasSignedIn(owner) {
        nextInvite = nil
        hideHosted()
        flow = nil
      }
      owner = current
    } else if !foreground { return }
    guard app.isInFront, !listNeedsUpdate else { return }
    guard let id, probe == nil, gate.begin(id) else {
      if foreground && hostedVisible && probe == nil { go(after: gate.resumeDelay(hasTeams: !all.isEmpty)) }
      return
    }
    // Once allowed, the normal list refresh itself checks for withdrawal.
    if hostedVisible && isFollowing {
      go(after: all.isEmpty ? 0 : gate.resumeDelay(hasTeams: true))
      return
    }
    recoveredDuringProbe = false
    probe = Task { [weak self] in
      let answer = await account.hostedListing(id)
      guard let self, !Task.isCancelled, self.owner === current, current.isCurrent else { return }
      self.probe = nil
      let key = "hostedTeams." + id
      let allowed = self.gate.finish(id, answer: answer, cached: self.defaults.bool(forKey: key)) { value in
        if value { self.defaults.set(true, forKey: key) } else { self.defaults.removeObject(forKey: key) }
      }
      if answer.requiresUpdate, self.isFollowing || !allowed {
        self.following.apply(answer, for: current)
        self.blockList()
      }
      guard allowed else {
        if self.recoveredDuringProbe, !answer.requiresUpdate { self.foregrounded() }
        return
      }
      self.allowedID = id
      self.attach(status, first: answer)
    }
  }

  /// An explicit invitation can be previewed without starting the periodic team reader.
  func prepareInvite() {
    guard let app, !app.companyServersEnabled, !isFollowing, !listNeedsUpdate, app.account.isSignedIn else { return }
    follow(app.account.status)
    guard owner === app.account.pairingAccount else { return }
    attach(app.account.status)
  }

  func joined() {
    guard let app, !app.companyServersEnabled, let id = app.account.account?.profile.id.lowercased(),
      owner === app.account.pairingAccount, owner?.isCurrent == true else { return }
    probe?.cancel()
    probe = nil
    allowedID = id
    defaults.set(true, forKey: "hostedTeams." + id)
    restart()
  }

  private func hideHosted() {
    allowedID = nil
    guard isFollowing else { return }
    isFollowing = false
    following.reset()
    all = []
    chosen = nil
    passed = []
    reminders = [:]
    app?.paths[.home]?.removeAll { if case .team = $0 { true } else { false } }
    replace(with: nil)
  }

  private func attach(_ status: AccountStatus, first: HostedTeamListing? = nil) {
    guard let app else { return }
    let account = app.account
    isFollowing = true
    let server = account.scope.instanceKey
    switch following.follow(
      status, owner: account.pairingAccount, server: server,
      lastAccount: { TeamSync.lastAccount(on: server) },
      account: { account.teamAccount($0, hosted: !app.companyServersEnabled, first: first) }
    ) {
    case .ignore: return
    case .restart:
      // A profile update on the same sign-in can come from the very check we just started.
      if loop == nil { restart() }
    case .replace(let next, let clear):
      if clear {
        all = []
        choose(nil)
      }
      replace(with: next)
    }
  }

  private func replace(with next: TeamSync?) {
    stop()
    // An invite goes on with whoever signs in.
    if case .invite = flow {} else if flow != nil { flow = nil }
    let last = sync
    sync = nil
    isReady = false
    isListed = false
    listNeedsUpdate = false
    failures = 0
    changes += 1
    change = Task { [weak self, before = change, turn = changes] in
      await before?.value
      await last?.end()
      guard let self, turn == changes else { return }
      if let next { await begin(next) }
      await readElsewhere()
    }
  }

  private func begin(_ sync: TeamSync) async {
    self.sync = sync
    take(await sync.load(), from: sync)
    guard sync === self.sync else { return }
    isReady = true
    Task { [weak self] in
      for await teams in sync.changes { self?.take(teams, from: sync) }
    }
    restart()
  }

  private func take(_ teams: [TeamDetail], from sync: TeamSync) {
    guard sync === self.sync else { return }
    if all != teams { all = teams }
    if sync.requiresUpdate() { blockList() }
  }

  private func blockList() {
    for index in all.indices where !all[index].requiresUpdate { all[index].requiresUpdate = true }
    guard !listNeedsUpdate else { return }
    listNeedsUpdate = true
    if all.isEmpty, flow == nil, app?.showsCompanyHome != true { flow = .updateRequired }
  }

  /// Reads what is saved of the teams on the servers that are not in use. Nothing is asked of those.
  private func readElsewhere() async {
    guard let app else { return }
    var found: [String: [TeamDetail]] = [:]
    for server in app.instances where server.id != app.activeInstance.id {
      let scope = server.storageScope
      let nobody = TeamServer(
        base: server.originURL, fetch: { _ in throw URLError(.cancelled) }, access: { _ in .unavailable })
      guard let id = TeamSync.lastAccount(on: scope.instanceKey),
        let account = TeamAccount(server: scope.instanceKey, id: id, api: nobody, identify: { nil })
      else { continue }
      let isSignedIn = (try? AccountStore(scope: scope).signedInId())?.lowercased() == id
      found[server.id] = await following.savedTeams(of: account).map { saved in
        var team = saved
        team.reach = isSignedIn ? .current : .signInNeeded
        // Whether they still wait is not known.
        team.waiting = []
        return team
      }
    }
    if elsewhere != found { elsewhere = found }
  }

  /// Takes this phone out of the teams on a server that is about to go, where that can still be asked for it. It
  /// takes a few seconds at most.
  func leave(_ server: ServerInstance, then remove: () throws -> Void) async rethrows {
    guard server.id == app?.activeInstance.id, let sync, all.contains(where: { $0.phone == .approved }) else {
      return try remove()
    }
    stop()
    await sync.revokeThisPhone()
    do { try remove() } catch {
      // Only restart what this removal paused. A different account has its own loop.
      if self.sync === sync { restart() }
      throw error
    }
  }

  /// The registry already remembers the removal. Finish after the last sync and any read of saved teams.
  func forget(_ server: ServerInstance, in store: InstanceStore) {
    elsewhere[server.id] = nil
    change = Task { [weak self, before = change] in
      await before?.value
      self?.elsewhere[server.id] = nil
      await Task.detached(priority: .utility) {
        store.retryCompanyRemovals(afterClosing: server)
      }.value
    }
  }

  // MARK: - Asking the server

  private var canRead: Bool {
    guard let app else { return false }
    return isOn && app.isInFront && app.online && app.phase == .main && sync != nil
  }

  func reconnected() {
    guard let app, !app.companyServersEnabled, !hostedVisible else { restart(); return }
    if probe != nil {
      recoveredDuringProbe = true
    } else {
      foregrounded()
    }
  }

  /// Asks now, then again: each minute while there are teams, sooner after a failure.
  func restart() { go(after: 0) }

  func stop() {
    loop?.cancel()
    loop = nil
    late?.cancel()
    isSlow = false
  }

  /// Stop delayed renewals and individual checks too. A new foreground read waits for this stop only.
  func pause() {
    stop()
    for check in rechecks.values { check.cancel() }
    if let sync {
      pausing = Task { [pausing] in
        await pausing?.value
        await sync.stopWaiting()
      }
    }
  }

  /// Asks for a pull on the page, which goes on until the answer is there.
  func refresh() async {
    stop()
    guard canRead, !listNeedsUpdate else { return }
    // A pull is stopped by the same background and network changes as a poll.
    let pull = Task { [weak self] in
      guard let wait = await self?.look(), !Task.isCancelled else { return }
      self?.go(after: wait)
    }
    loop = pull
    await pull.value
  }

  private func go(after wait: Double) {
    stop()
    guard canRead, !listNeedsUpdate, all.isEmpty || all.contains(where: { !$0.requiresUpdate }) else { return }
    loop = Task { [weak self] in
      var next: Double? = wait
      while let wait = next {
        if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
        guard !Task.isCancelled, self?.canRead == true else { return }
        next = await self?.look(timed: wait > 0)
        if Task.isCancelled { return }
      }
    }
  }

  /// One attempt; how long to wait for the next, or nil when another took its place.
  private func look(timed: Bool = false) async -> Double? {
    await pausing?.value
    guard !Task.isCancelled, canRead, let sync else { return nil }
    late = Task { [weak self] in
      if (try? await Task.sleep(for: .seconds(10))) != nil { self?.isSlow = true }
    }
    gate.didRead()
    let listing = await sync.refresh(open: shown?.id, timed: timed)
    guard !Task.isCancelled, canRead, sync === self.sync else { return nil }
    if case .refused = listing, let id = allowedID, await sync.listUnavailable,
      sync === self.sync, hostedVisible {
      defaults.removeObject(forKey: "hostedTeams." + id)
      hideHosted()
      return nil
    }
    let teams = await sync.load()
    guard !Task.isCancelled, canRead, sync === self.sync else { return nil }
    late?.cancel()
    isSlow = false
    take(teams, from: sync)
    switch listing {
    case .updateRequired:
      failures = 0
      return nil
    case .unreached:
      failures += 1
      let waits: [Double] = [5, 15, 30, 60, 300, 600]
      return waits[min(failures, all.isEmpty ? 6 : 4) - 1]
    case .read:
      if let chosen, team(chosen) == nil { choose(nil) }
      isListed = true
    case .refused: isListed = true
    case .signInNeeded: break
    }
    failures = 0
    if !all.isEmpty, all.allSatisfy(\.requiresUpdate) { return nil }
    return all.isEmpty ? 600 : 60
  }

  // MARK: - What the user does

  /// Offline teams may belong to the last sign-in. Never confirm for a different account or server.
  var leaveSync: TeamSync? {
    guard isOn, isReady, let app, let id = app.account.account?.profile.id,
      following.isSignedIn(as: app.account.pairingAccount, id: id)
    else { return nil }
    return sync
  }

  func finishLeaving(_ team: String, project: String?, from sender: TeamSync, message: String) async {
    guard sender === leaveSync else { return }
    // Stop copies before load can retry cleanup. A navigation already in flight can still finish during the wait.
    closePages(in: team, project: project)
    let current = await sender.load()
    guard sender === leaveSync, let app else { return }
    take(current, from: sender)
    if chosen == team, self.team(team) == nil { choose(nil) }
    closePages(in: team, project: project)
    app.toast = Toast(message: message, action: String(localized: "OK")) {}
    restart()
  }

  func closePages(in team: String, project: String? = nil) {
    guard let app, var path = app.paths[.home] else { return }
    let count = path.count
    path.removeAll {
      guard case .team(let route) = $0 else { return false }
      return route.isIn(team, project: project)
    }
    if path.count != count { app.paths[.home] = path }
  }

  /// A read during the leave request can return nil even if the server then refuses the leave.
  private(set) var resourceRetry = 0

  func retryResourceRead(in team: String, project: String?, from sender: TeamSync) {
    guard sender === leaveSync, case .team(let route) = app?.paths[.home]?.last,
      case .resource = route.page, route.isIn(team, project: project)
    else { return }
    resourceRetry += 1
  }

  /// The text of a skill or a prompt. Nil when it is not on this device.
  func text(of resource: TeamResource.ID, in team: String) async -> String? {
    #if DEBUG
      if let staged { return staged(resource) }
    #endif
    guard let sync else { return nil }
    let text = await sync.text(of: resource, in: team)
    return sync === self.sync ? text : nil
  }

  /// Checks a paused team again from the start of its record.
  func check(again team: String) async -> TeamSync.Recheck {
    guard canRead, let sync else { return .unreached }
    let id = UUID()
    let check = Task { [pausing] in
      await pausing?.value
      return await sync.check(again: team)
    }
    rechecks[id] = check
    defer { rechecks[id] = nil }
    let came = await check.value
    guard !check.isCancelled, sync === self.sync else { return .unreached }
    take(await sync.load(), from: sync)
    return came
  }

  /// Does something with the teams on the server in use. What came of it shows by the time this returns.
  func run<Outcome>(
    _ work: (TeamSync) async throws(TeamObstacle) -> Outcome
  ) async throws(TeamObstacle) -> Outcome {
    guard !listNeedsUpdate else { throw .updateRequired }
    guard let sync else { throw .unreached }
    let outcome: Result<Outcome, TeamObstacle>
    do throws(TeamObstacle) { outcome = .success(try await work(sync)) } catch { outcome = .failure(error) }
    take(await sync.load(), from: sync)
    return try outcome.get()
  }

  private func openNextInvite() {
    guard let invite = nextInvite else { return }
    nextInvite = nil
    // The cover closes before it opens again.
    Task { [weak app] in
      try? await Task.sleep(for: .seconds(0.6))
      if let app, app.teams.flow == nil { app.openInvite(invite) }
    }
  }

  /// Asks for this phone to be let into a team again that it was taken out of.
  func startOver(_ team: String) {
    guard let sync else { return }
    Task {
      await sync.startOver(team)
      take(await sync.load(), from: sync)
      guard sync === self.sync, let current = self.team(team), current.ending == nil else { return }
      app?.join(team)
    }
  }

  func dismiss(_ notice: TeamNotice, in team: String) {
    Task { [sync] in await sync?.dismiss(notice.id, in: team) }
  }

  /// Takes a team this account is out of off the list, and shows the computers again.
  func remove(_ team: String) {
    guard let sync else { return }
    Task {
      await sync.remove(team)
      take(await sync.load(), from: sync)
      if chosen == team { choose(nil) }
    }
  }

  #if DEBUG
    /// The texts of a gallery's skills and prompts. Nothing is asked of a server while it shows.
    @ObservationIgnored private var staged: ((TeamResource.ID) -> String?)?

    func stage(
      _ teams: [TeamDetail], open: String? = nil, elsewhere: [String: [TeamDetail]] = [:], isListed: Bool = true,
      isSlow: Bool = false, texts: @escaping (TeamResource.ID) -> String? = { _ in nil }
    ) {
      stop()
      staged = texts
      all = teams
      chosen = open
      self.elsewhere = elsewhere
      self.isListed = isListed
      self.isSlow = isSlow
    }
  #endif
}

/// A device that asked to be let in to one of the teams.
struct TeamRequest<Device: Identifiable>: Identifiable where Device.ID == String {
  let team: TeamDetail
  let device: Device

  var id: String { "\(team.id)/\(device.id)" }
}
