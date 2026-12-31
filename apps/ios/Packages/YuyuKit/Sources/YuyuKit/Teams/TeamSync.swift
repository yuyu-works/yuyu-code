import CryptoKit
import Foundation
import os

/// An account on a server, for its teams.
public struct TeamAccount: Sendable {
  /// The server, as `InstanceStorageScope.instanceKey` names it.
  let server: String
  let id: String
  let bytes: Data
  var api: TeamServer
  var window = TeamRequestWindow()
  var restoreClock = TeamRestoreClock()
  var owner: PairingAccount?
  /// Reads who the server says it is. Nil when it does not answer, or answers as another one.
  let identify: @Sendable () async -> InstanceDiscovery?

  /// Nil for an account that no team can name, and for everybody while teams are switched off, so that nothing is
  /// asked for, kept or shown then.
  public init?(
    server: String, id: String, api: TeamServer, isOn: Bool = YuyuBrand.TEAM_INSTANCES,
    identify: @escaping @Sendable () async -> InstanceDiscovery?
  ) {
    guard isOn, let bytes = TeamIDs.bytes(id.lowercased()) else { return nil }
    self.server = server
    self.id = id.lowercased()
    self.bytes = bytes
    self.api = api
    self.identify = identify
  }
}

/// The teams of one account on one server: in step with the server while it answers, and readable when it does not.
///
/// Nothing is shown, kept or used before it passed its check, and nothing is given up because something did not
/// answer.
public actor TeamSync {
  /// How asking for the account's list of teams went.
  public enum Listing: Sendable {
    case read
    case updateRequired
    /// The server itself says no to it.
    case refused
    case unreached, signInNeeded
  }

  /// What `check(again:)` came to.
  public enum Recheck: Sendable {
    case passed, stillPaused
    case updateRequired
    /// The server does not answer or has less of the record than this phone, which says nothing of the pause.
    case unreached
  }

  /// A team while the app runs. Only the actor touches one.
  final class Held {
    let place: TeamPlace
    let cacheKey: SymmetricKey
    var saved: SavedTeam
    var commits: SavedCommits
    /// What was checked since the app was started. The commits that are saved are checked again before use.
    var record: TeamRecord?
    var projects: [String: TeamRecord] = [:]
    var device: TeamVault.Device?
    var keys: TeamVault.Keys
    /// This phone's request to be let in, while somebody may still approve it.
    var request: TeamVault.Request?
    var invite: TeamVault.Invite?
    /// The devices that are ready to compare digits.
    var offers: [Offer] = []
    /// Whether this phone was let in and only the user's word is missing.
    var awaitsWord = false
    /// The checks that the record was read again for, by their nonces, whether it lets their devices do them or not.
    var strangers: Set<String> = []
    /// The requests that this account may answer, as they were checked in the last look, and the invites they came by.
    var applications: [String: TeamApplication] = [:]
    var invites: [String: TeamWire.Invite] = [:]
    /// Comparing digits with other devices, by their requests.
    var checks: [String: TeamVault.Check]
    /// What came and could not be opened for want of a key.
    var unopened: [String: Unopened] = [:]
    /// The new keys that the server waits for.
    var renewals: [TeamRenewal] = []
    /// Until when this phone leaves a new key to others, after one that it made was not taken. By project, and the team
    /// under an empty name.
    var refrains: [String: ContinuousClock.Instant] = [:]
    /// The projects in the server's list when all of them were last looked at.
    var listed: [String]?
    /// What is on the disk.
    fileprivate var written: (team: SavedTeam?, commits: SavedCommits?)
    var readInFullAt: ContinuousClock.Instant?
    /// Only automatic reads wait. Reopening the app always starts with a fresh look.
    var restoreRetryAt: ContinuousClock.Instant?
    var leaveReview: UUID?
    /// The team uses the empty scope name, just as in SavedTeam.
    var sendingLeave: String?

    /// A device that is ready to compare digits, with its part of them.
    struct Offer {
      var checker: TeamChecker
      var keys: TeamVault.Device.PublicKeys
      var nonce: Data
    }

    struct Unopened {
      /// How many keys there were then.
      var keys: Int
      var at: ContinuousClock.Instant
    }

    fileprivate init(
      place: TeamPlace, cacheKey: SymmetricKey, saved: SavedTeam, commits: SavedCommits, device: TeamVault.Device?,
      keys: TeamVault.Keys, request: TeamVault.Request?, invite: TeamVault.Invite?, checks: [String: TeamVault.Check]
    ) {
      self.place = place
      self.cacheKey = cacheKey
      self.saved = saved
      self.commits = commits
      self.device = device
      self.keys = keys
      self.request = request
      self.invite = invite
      self.checks = checks
    }

    /// Whether something here waits to be checked again, so that nothing new is opened or taken over.
    func isPaused(_ project: String? = nil) -> Bool {
      saved[nil].pause != nil || saved[project].pause != nil
        || saved[nil].departure != nil || saved[project].departure != nil
    }
  }

  /// One look at a team: what it goes by, and what it found.
  final class Look {
    let api: TeamServer
    /// The team in the account's list, nil when it is not in there.
    let listed: TeamWire.Team?
    var isRestoring: Bool { listed?.restoreReplayMode == true }
    /// Checks the records again from their first commit on.
    let isRecheck: Bool
    /// What was still on its way in the looks before this one is not waited for any longer.
    let isLast: Bool
    /// Reads no more than it takes to sign something: the record, and who waits for what.
    let isBrief: Bool
    /// Where something did not come, nil for the team itself.
    private(set) var gaps: Set<String?> = []
    private(set) var isSignedOut = false
    private(set) var isLimited = false
    /// A record refers to more of another one than was read.
    var isBehind = false
    /// A delivery can need another full pass even when all the reads succeeded.
    var retryBackfill = false
    var receiptWriteFailed = false
    /// A newer project head can restart this visit. Leave rejected uploads for the next refresh.
    var deferredUploads: [String: Set<String>] = [:]
    /// The display may fill gaps using the cache. Only a current list can confirm an active account.
    var members: [TeamWire.Member]?
    var devices: [TeamWire.Device]?
    /// What failed a check, nil for the team itself.
    var failed: Set<String?> = []
    /// Texts that were turned down one by one.
    var refusedTexts = 0
    var unopened: [String: Held.Unopened] = [:]

    init(
      api: TeamServer, listed: TeamWire.Team? = nil, isRecheck: Bool = false, isLast: Bool,
      isBrief: Bool = false
    ) {
      self.api = api
      self.listed = listed
      self.isRecheck = isRecheck
      self.isLast = isLast
      self.isBrief = isBrief
    }

    func missed(_ project: String?, _ error: TeamServerError? = nil) {
      gaps.insert(project)
      if error == .signInNeeded { isSignedOut = true }
      if case .refused(let reason) = error, reason.status == 429 { isLimited = true }
    }

    var isWhole: Bool { gaps.isEmpty && failed.isEmpty && !isBehind }
    var reach: TeamReach { isSignedOut ? .signInNeeded : api.hasGivenUp ? .unreached : .current }
  }

  struct Identity: Sendable {
    var instance: Data
    var isHosted: Bool
    var receiptKeys: [Data]
  }

  /// How long a team that is not open is not read in full again unless its record moved, and how long something
  /// that cannot be opened here is not asked for again.
  static let slowPace: Duration = .seconds(600)

  /// All teams, each time something about one of them changed.
  public nonisolated let changes: AsyncStream<[TeamDetail]>
  private nonisolated let publisher: AsyncStream<[TeamDetail]>.Continuation

  let account: TeamAccount
  let vault: TeamVault
  let files: TeamFiles
  let marks: TeamMarks
  let time: SessionTime

  private var identity: Identity?
  /// The teams in the order of the server, nil until the saved ones were looked up.
  private var order: [String]?
  /// What the disk says of whose teams are saved.
  private var indexed: TeamFiles.Index?
  private(set) var teams: [String: Held] = [:]
  private var isPrepared = false
  private(set) var isOver = false
  private var opened: String?
  private var running: Task<Listing, Never>?
  private var next: Task<Listing, Never>?
  private var nextIsTimed = false
  private var turns: [String: [CheckedContinuation<Void, Never>]] = [:]
  nonisolated let requests: TeamRequestBudget
  /// Making new keys, by team.
  var renewing: [String: Task<Void, Never>] = [:]
  private var shown: [TeamDetail] = []

  public init(_ account: TeamAccount) {
    self.init(account, vault: TeamVault(), files: TeamFiles(), marks: .standard, time: SessionTime())
  }

  init(_ account: TeamAccount, vault: TeamVault, files: TeamFiles, marks: TeamMarks, time: SessionTime) {
    var account = account
    let requests = TeamRequestBudget(window: account.window, time: time, owner: account.owner)
    if account.api.firstHostedList?.requiresUpdate == true { account.window.requireUpdate(for: nil) }
    self.requests = requests
    account.api.budget = requests
    self.account = account
    self.vault = vault
    self.files = files
    self.marks = marks
    self.time = time
    (changes, publisher) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
  }

  deinit { publisher.finish() }

  // MARK: - For the app

  /// A list response applies to the whole account. A team response only stops that team's work.
  public nonisolated func requiresUpdate(_ team: String? = nil) -> Bool {
    requests.window.requiresUpdate(team)
  }

  /// What is saved, without asking the server.
  @discardableResult
  public func load() -> [TeamDetail] {
    guard !isOver else { return [] }
    do {
      if order == nil {
        indexed = try files.index(account.server)
        // Whoever was signed in before is not the last one from here on, also when the list does not come.
        try keep(order: indexed?.teams[account.id] ?? [])
      }
    } catch { Logger.teams.error("Could not look up which teams are saved: \(error.localizedDescription)") }
    for id in order ?? [] {
      if let held = try? hold(id), turns[id] == nil { retryDepartures(held) }
    }
    publish()
    return shown
  }

  /// Reads the teams again. What does not come stays as it was last known.
  ///
  /// - Parameter open: the team on the screen, which is read first and in full.
  /// - Parameter timed: a periodic poll, which can skip teams waiting for a restore.
  /// - Returns: how the list of teams came. Until it was read, no teams here does not mean that there are none.
  @discardableResult
  public func refresh(open: String? = nil, timed: Bool = false) async -> Listing {
    guard !Task.isCancelled, !isOver else { return .unreached }
    opened = open
    while let next {
      // An explicit refresh also takes precedence when it joins a queued poll.
      if !timed { nextIsTimed = false }
      let answer = await next.value
      // A new foreground read may have joined a poll that was just stopped.
      if !next.isCancelled || Task.isCancelled || isOver { return answer }
    }
    nextIsTimed = timed
    let before = running
    let one = Task {
      _ = await before?.value
      self.running = self.next
      self.next = nil
      return await self.pass(timed: self.nextIsTimed)
    }
    next = one
    return await withTaskCancellationHandler {
      await one.value
    } onCancel: {
      one.cancel()
    }
  }

  /// Checks a paused team again from its first commit on. It goes on only when all of it passes. Nothing that is saved
  /// is given up for this, and an alarm stands until then.
  public func check(again id: String) async -> Recheck {
    guard !isOver, !Task.isCancelled else { return .unreached }
    guard !requiresUpdate(id) else { return .updateRequired }
    if order == nil { load() }
    let api = account.api.forOneSync()
    let listed: [TeamWire.Team]
    do { listed = try await api.teams() } catch {
      guard !Task.isCancelled else { return .unreached }
      if error == .updateRequired {
        publish()
        return .updateRequired
      }
      show(id, reach: TeamReach(error))
      return .unreached
    }
    return await inTurn(id) {
      guard !isOver, !Task.isCancelled else { return .unreached }
      let look = await visit(id, api, listed, isRecheck: true)
      guard !requiresUpdate(id) else { return .updateRequired }
      guard let held = teams[id], held.saved.scopes.values.contains(where: { $0.pause != nil }) else { return .passed }
      return look.failed.isEmpty && !look.gaps.isEmpty ? .unreached : .stillPaused
    }
  }

  /// The text of a skill or a prompt. Nil when it is not here.
  public func text(of resource: TeamResource.ID, in team: String) -> String? {
    if order == nil { load() }
    guard !isOver, let held = teams[team], held.saved[nil].departure == nil,
      held.saved[resource.project].departure == nil,
      held.saved.detail.resources.contains(where: { $0.id == resource })
    else { return nil }
    return try? files.read(Self.file(of: resource), of: held.place, key: held.cacheKey)
  }

  /// Puts a notice away. It can still be looked up.
  public func dismiss(_ notice: TeamNotice.ID, in team: String) {
    guard let held = teams[team], let index = held.saved.detail.notices.firstIndex(where: { $0.id == notice }) else {
      return
    }
    held.saved.detail.notices[index].isRead = true
    save(held)
  }

  /// Puts it behind that this phone was taken out of a team, so that it can ask to be let in again.
  public func startOver(_ team: String) {
    guard !requiresUpdate(team), let held = teams[team], held.saved.detail.ending?.why == .revoked else { return }
    held.restoreRetryAt = nil
    held.saved = held.saved.startingOver(name: held.saved.detail.name)
    save(held)
  }

  /// Takes a team this account is out of, or never got into, off the list.
  public func remove(_ team: String) async {
    await inTurn(team) {
      guard let held = teams[team], !isOver, held.saved.detail.ending != nil || held.saved.end == .inviteGone else {
        return
      }
      do { try drop(held) } catch {
        Logger.teams.error("Could not take a team off the list: \(error.localizedDescription)")
      }
      publish()
    }
  }

  /// Stops for good, as when somebody else signs in. Nothing is saved after this returned.
  public func end() async {
    isOver = true
    requests.stop()
    publisher.finish()
    stopWaiting()
    _ = await next?.value
    _ = await running?.value
    for work in renewing.values {
      work.cancel()
      await work.value
    }
    for team in Array(turns.keys) { await inTurn(team) {} }
  }

  /// Gives up on what is still on its way from the server, and on the keys that are being made.
  public func stopWaiting() {
    running?.cancel()
    next?.cancel()
    for work in renewing.values { work.cancel() }
  }

  /// Whose teams on a server are saved here: those of the account that was signed in there last.
  public static func lastAccount(on server: String) -> String? { lastAccount(on: server, files: TeamFiles()) }

  static func lastAccount(on server: String, files: TeamFiles) -> String? {
    do {
      guard let index = try files.index(server), index.teams[index.account] != nil else { return nil }
      return index.account
    } catch {
      Logger.teams.error("Could not look up whose teams are saved: \(error.localizedDescription)")
      return nil
    }
  }

  /// Forgets all teams of a server on this phone, whatever account they belong to.
  public static func forget(server: String) throws {
    try forget(server: server, vault: TeamVault(), files: TeamFiles(), marks: .standard)
  }

  static func forget(server: String, vault: TeamVault, files: TeamFiles, marks: TeamMarks) throws {
    // A locked Keychain need not hold up clearing the disk, or the other way around.
    var failure: (any Error)?
    do { try vault.forget(server: server) } catch { failure = error }
    do { try files.forget(server: server) } catch { failure = error }
    marks.remove(server: server)
    if let failure { throw failure }
  }

  // MARK: - One pass

  func waitingForRestore(_ id: String) -> Bool {
    guard let retry = teams[id]?.restoreRetryAt else { return false }
    return time.now() < retry
  }

  public private(set) var listUnavailable = false

  private func pass(timed: Bool) async -> Listing {
    guard !isOver, !Task.isCancelled else { return .unreached }
    load()
    let before = Set(order ?? [])
    guard !requiresUpdate() else { return .updateRequired }
    if timed, !before.isEmpty, before.allSatisfy({ requiresUpdate($0) }) { return .read }
    let api = account.api.forOneSync()
    let listed: [TeamWire.Team]
    do { listed = try await api.teams() } catch {
      guard !Task.isCancelled else { return .unreached }
      if error == .updateRequired {
        publish()
        return .updateRequired
      }
      if case .refused(let reason) = error, reason.status == 404 { listUnavailable = true }
      // Also when the server itself will not say: only a list that was read tells who is not in it.
      for id in order ?? [] { show(id, reach: TeamReach(error)) }
      return switch error {
      case .unreached: .unreached
      case .signInNeeded: .signInNeeded
      case .refused: .refused
      case .updateRequired: .updateRequired
      }
    }
    guard !isOver, !Task.isCancelled, let known = order else { return .unreached }
    // A leave can finish while the list is on its way.
    let removed = before.subtracting(known)
    let ids = listed.map(\.id).filter { !removed.contains($0) && TeamIDs.bytes($0) != nil }
    let all = ids + known.filter { !ids.contains($0) }
    do { try keep(order: all) } catch {
      Logger.teams.error("Could not save which teams there are: \(error.localizedDescription)")
    }
    for id in all.filter({ $0 == opened }) + all.filter({ $0 != opened }) {
      guard !isOver, !Task.isCancelled else { return .unreached }
      await inTurn(id) {
        if Task.isCancelled || requiresUpdate(id) || (timed && waitingForRestore(id)) { return }
        _ = await visit(id, api, listed)
      }
    }
    return .read
  }

  /// Looks at a team until its records agree: a commit made between two requests leaves one of them referring to
  /// more of another than was read.
  func visit(
    _ id: String, _ api: TeamServer, _ listed: [TeamWire.Team], isRecheck: Bool = false, isBrief: Bool = false
  ) async -> Look {
    let row = listed.first { $0.id == id }
    var turn = 1
    var deferred: [String: Set<String>] = [:]
    while true {
      let look = Look(api: api, listed: row, isRecheck: isRecheck, isLast: turn == 3, isBrief: isBrief)
      look.deferredUploads = deferred
      look.retryBackfill = !deferred.isEmpty
      await visit(id, look)
      deferred = look.deferredUploads
      if Task.isCancelled || requiresUpdate(id) { return look }
      if !look.isBehind {
        if let held = teams[id], held.saved[nil].departure == nil, !held.saved.detail.isRestoring {
          await report(held, api)
          if !Task.isCancelled, !requiresUpdate(id), look.gaps.isEmpty { renewLater(held) }
        }
        return look
      }
      turn += 1
    }
  }

  /// Looks at one team: its record first, then this phone's place in it, and last what is in it.
  private func visit(_ id: String, _ look: Look) async {
    guard !requiresUpdate(id) else { return look.missed(nil, .updateRequired) }
    guard !isOver, !Task.isCancelled, teams[id] != nil || order?.contains(id) != false else { return look.missed(nil) }
    let held: Held
    do { held = try hold(id) } catch {
      // Neither the Keychain nor the disk says anything now, so nothing is known of the team.
      Logger.teams.error("Could not read a team: \(error.localizedDescription)")
      return look.missed(nil)
    }
    if let departure = held.saved[nil].departure {
      guard departure == .pending else { return look.missed(nil) }
      if look.listed != nil {
        // The list passed to this turn might have been fetched before the leave.
        guard await stillIn(id, nil) else { return look.missed(nil) }
        cancelDeparture(held, nil)
      }
    }
    if let ending = held.saved.detail.ending {
      if ending.why == .revoked {
        if look.listed == nil { await checkRevokedPhone(held, look) }
        return
      }
      guard let listed = look.listed else { return save(held) }
      held.saved = held.saved.startingOver(name: Self.name(listed.name))
    }
    guard let identity = await identity() else { return show(held, .unreached, look) }
    let before = look.isRecheck ? 0 : held.commits.team.count
    let pulled: (commits: [TeamRecord.Commit], end: TeamWire.Head?)
    do { pulled = try await pull(look.api, id, from: before) } catch {
      if case .refused(let refusal) = error, refusal.status == 409, refusal.code == "restore_replay_mode" {
        // The record can already be unavailable while the account's list still includes the team.
        look.missed(nil)
        held.restoreRetryAt = time.now() + Self.slowPace
        held.saved.missedAt = account.restoreClock.start(held.place, time: time)
        held.saved.detail.name = held.saved.detail.name ?? Self.name(look.listed?.name)
        held.saved.detail.isRestoring = true
        held.saved.detail.reach = .current
        return save(held)
      }
      if error.deniesAccess, look.listed == nil { return await wentMissing(held, identity, look) }
      return show(held, error, look)
    }
    if var invite = held.invite, !invite.isTaken {
      // Nobody else gets to read it, so the server took the invite although its answer never came.
      invite.isTaken = true
      do { try change(held, to: invite) } catch {
        Logger.teams.error("Could not keep an invite: \(error.localizedDescription)")
        return look.missed(nil)
      }
    }

    let scope = TeamScope(instance: identity.instance, team: TeamIDs.bytes(id) ?? Data())
    do {
      let fresh = try TeamRecord(scope: scope, isHosted: identity.isHosted)
      let base = look.isRecheck ? fresh : held.record ?? fresh
      let known = look.isRecheck ? [] : held.commits.team[base.commits.count...]
      let record = try await extend(base, with: known + pulled.commits)
      try Self.check(record.commits, against: pulled.end)
      if look.isRecheck {
        try Self.check(record.commits, goOnFrom: held.commits.team, to: pulled.end)
        guard record.commits.count >= held.commits.team.count else {
          look.missed(nil)
          return show(id, reach: .current)
        }
      }
      held.record = record
      held.commits.team = record.commits
    } catch let error as TeamProtocolError {
      return pause(held, nil, .failed(error.code), look)
    } catch {
      return show(held, .unreached, look)
    }
    guard !isOver, let record = held.record else { return }
    if let device = held.device {
      guard let own = record.state.devices[device.id] else {
        // The keys here prove that the record was longer once. One cut short is no proof of a removal, and these
        // may be the only keys left.
        return pause(held, nil, .deviceMissing, look)
      }
      // Whoever is removed loses all devices with it.
      if own.revoked { return leave(held, Self.ending(of: account.bytes, in: record)) }
    }
    // A server with less of the record than this phone went back to a time before the rest. What it says of the team
    // is from then as well, such as who is in which project, so nothing goes by that until it has caught up.
    let isServerBehind = (pulled.end?.seq ?? -1) < record.commits.count - 1
    let hasUnverifiedHead =
      held.saved.missedAt != nil && (pulled.end == nil || pulled.end?.seq != record.commits.last?.seq)
    if isServerBehind || hasUnverifiedHead {
      look.missed(nil)
      held.saved.detail.reach = .current
      return save(held)
    }
    held.restoreRetryAt = nil
    if let listed = look.listed {
      held.saved.detail.name = Self.name(listed.name) ?? held.saved.detail.name
      held.saved.detail.isRestoring = look.isRestoring
      held.saved.missedAt = nil
      account.restoreClock.clear(held.place)
    } else if held.device == nil {
      // The server knows of the open invite again.
      held.saved.detail.isRestoring = false
    }
    // While it is paused, only its record is read on, to learn whether this phone is still in it.
    if held.isPaused() && !look.isRecheck {
      held.saved.detail.reach = .current
      return save(held)
    }
    await follow(held, record, look)
    guard !isOver, !requiresUpdate(id), !look.isBehind, teams[id] === held else { return }
    guard held.device != nil || look.listed != nil else {
      // Before an open invite is confirmed there is nothing more to read.
      if look.isRecheck, !look.gaps.contains(nil) { held.saved[nil].pause = nil }
      held.saved.detail.reach = look.reach
      return save(held)
    }

    // What a brief look leaves out is made up for in the next one.
    if look.isBrief, !pulled.commits.isEmpty { held.readInFullAt = nil }
    let isDue = held.readInFullAt.map { time.now() - $0 >= Self.slowPace } ?? true
    let isFull = await read(
      held, record, look, isFull: look.isRecheck || opened == id || !pulled.commits.isEmpty || isDue)
    guard !isOver, !requiresUpdate(id), teams[id] === held else { return }
    if isFull {
      held.readInFullAt = look.isWhole && !look.retryBackfill ? time.now() : nil
      if look.isWhole { held.saved.detail.readAt = time.date() }
    }
    held.saved.detail.reach = look.reach
    save(held)
  }

  /// Older servers may only report a restore when asked to create a team. An inconclusive answer protects the cache.
  func isRestoring(_ look: Look) async -> Bool? { look.isRestoring ? true : await look.api.isRestoring() }

  /// The account can still approve another phone. Change the reason only when both checks agree.
  private func checkRevokedPhone(_ held: Held, _ look: Look) async {
    do {
      _ = try await look.api.chain(held.place.team, from: 0)
      guard !Task.isCancelled, held.saved.detail.ending?.why == .revoked else { return }
      held.restoreRetryAt = nil
    } catch {
      guard !Task.isCancelled, held.saved.detail.ending?.why == .revoked else { return }
      if case .refused(let refusal) = error, refusal.status == 409, refusal.code == "restore_replay_mode" {
        held.restoreRetryAt = time.now() + Self.slowPace
        return
      }
      guard error.deniesAccess, let restoring = await isRestoring(look), !isOver, !Task.isCancelled,
        held.saved.detail.ending?.why == .revoked
      else { return }
      held.restoreRetryAt = restoring ? time.now() + Self.slowPace : nil
      if !restoring {
        held.saved.detail.ending?.why = .removed
        save(held)
      }
    }
  }

  /// The server refuses the record of a team, and the account's list does not have it either. That is a removal,
  /// except for the owner, whom nobody can remove, and while the server is being restored from a backup: then it knows
  /// nobody who came after that.
  private func wentMissing(_ held: Held, _ identity: Identity, _ look: Look) async {
    // Both the list and the record may lag behind an approval. Keep this request and its device keys.
    guard held.request?.approval == nil else { return show(held, .unreached, look) }
    let id = held.saved.detail.id
    // Whoever took an open invite is in no list before somebody says yes to them.
    let isGuest =
      held.device == nil
      && (held.invite?.expiresAt != nil && held.invite?.isTaken == true || held.saved.end == .inviteGone)
    if held.device == nil, !isGuest, held.commits.team.isEmpty || held.invite?.isTaken == false {
      // This phone never had anything of it.
      do { try drop(held) } catch { Logger.teams.error("Could not forget a team: \(error.localizedDescription)") }
      return publish()
    }
    var known = held.record
    if known == nil, let team = TeamIDs.bytes(id) {
      do {
        let fresh = try TeamRecord(
          scope: TeamScope(instance: identity.instance, team: team), isHosted: identity.isHosted)
        known = try await extend(fresh, with: held.commits.team)
      } catch is TeamServerError {
        return show(held, .unreached, look)
      } catch { known = nil }
    }
    let owner = known?.state.owner
    let mayBeOut = owner != nil && owner != account.bytes
    let wasIn = held.device != nil || known?.state.members[account.bytes] != nil
    guard let isRestoring = await isRestoring(look) else { return show(held, .unreached, look) }
    guard !isOver, !Task.isCancelled else { return }
    if isRestoring {
      held.saved.missedAt = account.restoreClock.start(held.place, time: time)
    } else {
      held.restoreRetryAt = nil
    }
    // Nothing brings back an invite that was taken after the backup.
    held.saved.detail.isRestoring =
      isRestoring || mayBeOut && wasIn && account.restoreClock.protectsMissingMember(held.place, at: time.now())
    held.saved.detail.reach = .current
    guard !held.saved.detail.isRestoring else { return save(held) }
    if isGuest {
      // Nobody can let the account in any more. It says so until somebody has read it.
      finish(held, .inviteGone)
      do { try change(held, to: nil) } catch {
        Logger.teams.error("Could not forget an invite: \(error.localizedDescription)")
      }
      return
    }
    // The team was dissolved, or the server went back to a time before it. The keys here may be the only ones left.
    guard mayBeOut else { return pause(held, nil, .teamMissing, look) }
    leave(held, .removed)
  }

  /// Forgets a team this account or phone is out of, except for what tells so.
  func leave(_ held: Held, _ why: TeamEnding.Why) {
    guard !isOver else { return }
    let (detail, past) = (held.saved.detail, held.saved.past)
    do {
      // The keys go first, since without them nothing that is left can be opened.
      try vault.forget(held.place)
      try files.forget(held.place)
      marks.remove(held.place)
      account.restoreClock.clear(held.place)
      teams[detail.id] = nil
      let held = try hold(detail.id)
      (held.saved.needsDigits, held.saved.past) = (true, past)
      held.saved.detail.name = detail.name
      held.saved.detail.ending = TeamEnding(why: why, at: time.date())
      save(held)
    } catch {
      // It is looked at again in the next pass, and until then nothing says it is done.
      Logger.teams.error("Could not forget a team: \(error.localizedDescription)")
    }
  }

  /// How an account that is not in a team any more came to be out of it, by the record.
  private static func ending(of account: Data, in record: TeamRecord) -> TeamEnding.Why {
    guard record.state.members[account] == nil else { return .revoked }
    for commit in record.verified.reversed() {
      for case .memberRemove(let removed, let reason) in commit.commit.ops where removed == account {
        // 2 is a suspension by the team and 3 one by the server.
        return reason == 2 || reason == 3 ? .suspended : .removed
      }
    }
    return .removed
  }

  // MARK: - The record

  /// Reads what a record has from commit `start` on. Nothing of it has been checked.
  func pull(_ api: TeamServer, _ team: String, project: String? = nil, from start: Int)
    async throws(TeamServerError) -> (commits: [TeamRecord.Commit], end: TeamWire.Head?)
  {
    try await pull(from: start) { (seq) async throws(TeamServerError) in
      try await api.chain(team, project: project, from: seq)
    }
  }

  func pull(from start: Int, _ page: (Int) async throws(TeamServerError) -> TeamWire.Chain)
    async throws(TeamServerError) -> (commits: [TeamRecord.Commit], end: TeamWire.Head?)
  {
    var commits: [TeamRecord.Commit] = []
    while true {
      let page = try await page(start + commits.count)
      let before = commits.count
      for commit in page.commits where commit.seq >= start + commits.count { commits.append(commit) }
      if !page.hasMore || commits.count == before { return (commits, page.head) }
    }
  }

  /// Checks more commits. A receipt that does not pass is checked with the server's keys as they are now, since it
  /// may have new ones, and a server that does not answer then throws `unreached`.
  func extend(_ record: TeamRecord, with commits: some Sequence<TeamRecord.Commit>, team: TeamRecord? = nil)
    async throws -> TeamRecord
  {
    var longer = record
    do {
      try longer.add(commits, receiptKeys: identity?.receiptKeys ?? [], team: team)
    } catch let error as TeamProtocolError where error.code == .invalidReceipt {
      identity = nil
      guard let identity = await identity() else { throw TeamServerError.unreached }
      longer = record
      try longer.add(commits, receiptKeys: identity.receiptKeys, team: team)
    }
    return longer
  }

  /// A record read again has to be the same as the one here, and to end where the server says it does. One that ends
  /// earlier is only behind, and tells nothing of the rest.
  static func check(
    _ commits: [TeamRecord.Commit], goOnFrom known: [TeamRecord.Commit], to end: TeamWire.Head?
  ) throws {
    guard zip(commits, known).allSatisfy({ $0.hash == $1.hash }), let last = commits.last, last.seq == end?.seq,
      last.hash == end?.hash
    else { throw TeamProtocolError(.chainConflict) }
  }

  /// The server's record may be behind the one here. Up to where it ends, both are the same.
  static func check(_ commits: [TeamRecord.Commit], against end: TeamWire.Head?) throws {
    guard let end, commits.indices.contains(end.seq) else { return }
    guard commits[end.seq].hash == end.hash else { throw TeamProtocolError(.chainConflict) }
  }

  func identity() async -> Identity? {
    if let identity { return identity }
    guard let found = await account.identify(), let instance = TeamIDs.bytes(found.instanceId),
      !found.receiptKeys.isEmpty
    else { return nil }
    identity = Identity(instance: instance, isHosted: found.mode == .hosted, receiptKeys: found.receiptKeys)
    return identity
  }

  // MARK: - Pausing

  /// Stops a team or a project where it is: nothing more of it is opened, and what is saved stays to be read. One
  /// that stands goes on as it is until it is checked again.
  func pause(_ held: Held, _ project: String?, _ reason: TeamPause.Reason, _ look: Look) {
    look.failed.insert(project)
    let pause = TeamPause(reason, since: time.date())
    let standing = held.saved[project].pause
    if standing == nil || (look.isRecheck && standing?.reason != pause.reason) { held.saved[project].pause = pause }
    // One that never came this far is shown too, or it would seem to be on its way.
    if let project, !held.saved.detail.projects.contains(where: { $0.id == project }) {
      held.saved.detail.projects.append(TeamProject(id: project))
    }
    // Having read too little is nothing the server gave that did not pass.
    if case .failed(let code) = reason, code != .syncRequired { raise(code, held, project) }
    Logger.teams.error(
      "Paused a \(project == nil ? "team" : "project", privacy: .public): \(pause.reason, privacy: .public)")
    save(held)
  }

  /// Notes something that was turned down, for the server to be told.
  func raise(_ code: TeamErrorReason, _ held: Held, _ project: String?) {
    let last = (project.map { held.commits.projects[$0] ?? [] } ?? held.commits.team).last
    let alarm = SavedTeam.Alarm(reason: code, seq: last?.seq, hash: last?.hash)
    if !held.saved[project].told.contains(alarm) { held.saved[project].alarms.insert(alarm) }
  }

  /// Tells the server what was turned down, each thing once, and which requests nobody has to see to any more. It may
  /// be the server that is wrong, so nothing depends on its answer.
  func report(_ held: Held, _ api: TeamServer) async {
    for request in held.saved.dropped {
      guard !isOver else { return }
      do { try await api.withdraw(request, in: held.saved.detail.id) } catch {
        guard case .refused(let refusal) = error, refusal.status < 429 else { return }
      }
      held.saved.dropped.remove(request)
      save(held)
    }
    for (key, scope) in held.saved.scopes {
      let project = key.isEmpty ? nil : key
      for alarm in scope.alarms {
        guard !isOver else { return }
        let head = alarm.seq.flatMap { seq in
          alarm.hash.flatMap(TeamWire.bytes).map { TeamHead(seq: UInt64(seq), hash: $0) }
        }
        do {
          try await api.raiseAlarm(held.saved.detail.id, project: project, reason: alarm.reason, head: head)
        } catch {
          guard case .refused(let refusal) = error, refusal.status < 429 else { return }
        }
        held.saved[project].alarms.remove(alarm)
        held.saved[project].told.insert(alarm)
        save(held)
      }
    }
  }

  // MARK: - Keeping

  /// A team, read from the phone the first time. It throws while the Keychain or the disk cannot be read.
  func hold(_ id: String) throws -> Held {
    if let held = teams[id] { return held }
    if !isPrepared {
      try files.beginInstall { try vault.forgetAll() }
      isPrepared = true
    }
    let place = TeamPlace(server: account.server, account: account.id, team: id)
    // Without the key that opens them, files say nothing any more.
    if try vault.read(.cache, of: place, as: TeamSecret.self) == nil { try files.forget(place) }
    let key = try vault.cacheKey(of: place)
    var needsDigits = false
    var saved: SavedTeam?
    // Only rebuild an unfamiliar cache known to have no departure. If the state cannot be
    // opened or its departure is unclear, leave the team hidden and retry on the next load.
    do { saved = try files.read("state", of: place, key: key) } catch TeamFiles.Trouble.unfamiliar {
      needsDigits = true
    }
    var isDamaged = false
    var commits: SavedCommits?
    // What was checked once is what tells a server that went back.
    do { commits = try files.read("record", of: place, key: key) } catch is TeamFiles.Trouble { isDamaged = true }
    let device: TeamVault.Device? = try vault.read(.device, of: place)
    var request: TeamVault.Request? = try vault.read(.request, of: place)
    // The app may have been stopped right after the request was approved or given up.
    if let id = request?.id, device != nil || saved?.closed == id {
      try vault.delete(.request, of: place)
      request = nil
    }
    let held = Held(
      place: place, cacheKey: key, saved: saved ?? SavedTeam(TeamDetail(id: id)), commits: commits ?? SavedCommits(),
      device: device, keys: try vault.read(.keys, of: place) ?? TeamVault.Keys(),
      request: request, invite: try vault.read(.invite, of: place), checks: try vault.read(.checks, of: place) ?? [:])
    held.written = (saved, commits)
    held.saved.detail.reach = .current
    held.saved.detail.phone = device == nil ? .unapproved : .approved
    if device == nil { held.saved.detail.wasApproved = marks.has(place) } else { marks.add(place) }
    if needsDigits { held.saved.needsDigits = true }
    if isDamaged { held.saved[nil].pause = TeamPause(.damaged, since: time.date()) }
    if case .declined? = request?.pendingDecline { finish(held, request?.pendingDecline) }
    fillIn(held)
    if let since = held.saved.missedAt {
      let start = account.restoreClock.resume(place, since: since, time: time)
      if start != since {
        held.saved.missedAt = start
        do { try persist(held) } catch {
          Logger.teams.error("Could not save the restore date: \(error.localizedDescription)")
        }
      }
    }
    teams[id] = held
    return held
  }

  /// Saves what changed and shows it.
  func save(_ held: Held) {
    guard !isOver else { return }
    do { try persist(held) } catch { Logger.teams.error("Could not save a team: \(error.localizedDescription)") }
    publish()
  }

  func persist(_ held: Held) throws {
    fillIn(held)
    if held.written.commits != held.commits {
      try files.write(held.commits, as: "record", of: held.place, key: held.cacheKey)
      held.written.commits = held.commits
    }
    if held.written.team != held.saved {
      try files.write(held.saved, as: "state", of: held.place, key: held.cacheKey)
      held.written.team = held.saved
    }
  }

  private func fillIn(_ held: Held) {
    held.saved.fillIn()
    held.saved.detail.joining = joining(held)
    held.saved.detail.takesDigits = takesDigits(held)
    for index in held.saved.detail.waiting.indices {
      held.saved.detail.waiting[index].check = check(of: held.saved.detail.waiting[index].id, held)
    }
  }

  /// Puts a team on the list before the server has it there.
  ///
  /// - Returns: whether it was not there.
  func add(_ team: String) throws -> Bool {
    if order == nil { load() }
    // Without the ones that are saved the list would lose them.
    guard let order else { throw TeamFiles.Trouble.damaged }
    guard !order.contains(team) else { return false }
    try keep(order: order + [team])
    return true
  }

  /// Forgets a team, and that it was ever here.
  func drop(_ held: Held) throws {
    let id = held.saved.detail.id
    try vault.forget(held.place)
    try files.forget(held.place)
    marks.remove(held.place)
    account.restoreClock.clear(held.place)
    teams[id] = nil
    try keep(order: (order ?? []).filter { $0 != id })
  }

  private func keep(order: [String]) throws {
    guard !isOver else { return }
    self.order = order
    var index = indexed ?? TeamFiles.Index(account: account.id)
    index.account = account.id
    // Those of another account stay, for it to learn what it is out of when it comes back.
    index.teams[account.id] = order.isEmpty ? nil : order
    guard index != indexed, indexed != nil || !order.isEmpty else { return }
    try files.write(index, server: account.server)
    indexed = index
  }

  static let textPrefix = "text-"

  static func file(of resource: TeamResource.ID) -> String {
    textPrefix + resource.digest.map { String(format: "%02x", $0) }.joined()
  }

  // MARK: - Showing

  func show(_ id: String, reach: TeamReach) {
    if requiresUpdate(id) { return publish() }
    guard let held = teams[id] else { return }
    held.saved.detail.reach = reach
    publish()
  }

  /// Shows that a team could not be read, and why. One that was not asked for any more is not out of reach.
  func show(_ held: Held, _ error: TeamServerError, _ look: Look) {
    look.missed(nil, error)
    show(held.saved.detail.id, reach: look.api.isSpent ? .current : TeamReach(error))
  }

  func publish() {
    // Whether the account is in a team is not known before the server has taken its invite.
    let all = (order ?? []).compactMap { id -> TeamDetail? in
      guard let held = teams[id], held.invite?.isTaken != false, var detail = held.visibleDetail else { return nil }
      detail.requiresUpdate = requiresUpdate(id)
      return detail
    }
    guard all != shown, !isOver else { return }
    shown = all
    publisher.yield(all)
  }

  /// A name as the server gives it, which tells people and teams apart and proves nothing.
  static func name(_ text: String?) -> String? {
    text.map(AccountReading.withoutControls).flatMap { $0.isEmpty ? nil : String($0.prefix(100)) }
  }

  // MARK: - Taking turns

  /// Runs one piece of work on a team at a time, in the order they came.
  func inTurn<Result>(_ team: String, _ work: () async -> Result) async -> Result {
    if turns[team] == nil {
      turns[team] = []
    } else {
      await withCheckedContinuation { turns[team]?.append($0) }
    }
    let result = await work()
    // A background write can be the first to learn that this team needs a newer app.
    if requiresUpdate(team) { publish() }
    if turns[team]?.isEmpty == false {
      turns[team]?.removeFirst().resume()
    } else {
      turns[team] = nil
    }
    return result
  }

  /// The same for work that can fail.
  func tryInTurn<Value>(
    _ team: String, _ work: () async throws(TeamObstacle) -> Value
  ) async throws(TeamObstacle) -> Value {
    let result = await inTurn(team) { () async -> Result<Value, TeamObstacle> in
      guard !requiresUpdate(team) else { return .failure(.updateRequired) }
      do throws(TeamObstacle) { return .success(try await work()) } catch {
        return .failure(requiresUpdate(team) && !error.isVerificationFailure ? .updateRequired : error)
      }
    }
    return try result.get()
  }

  /// Does something once more if somebody else changed the team at the same time.
  func tryTwice(_ work: () async throws(TeamObstacle) -> Void) async throws(TeamObstacle) {
    do { try await work() } catch {
      guard error == .overtaken else { throw error }
      try await work()
    }
  }
}

// MARK: - What is saved

/// The commits of a team and its projects, as the server gave them.
struct SavedCommits: Codable, Equatable, Sendable {
  var team: [TeamRecord.Commit] = []
  var projects: [String: [TeamRecord.Commit]] = [:]
}

/// What is saved of a team besides its record.
struct SavedTeam: Codable, Equatable, Sendable {
  /// A text as last read, and the versions that it came from.
  struct Kept<Content: Codable & Equatable & Sendable>: Codable, Equatable, Sendable {
    var source: String
    var content: Content
  }

  struct Alarm: Codable, Hashable, Sendable {
    var reason: TeamErrorReason
    /// How far the record had been checked.
    var seq: Int?
    var hash: String?
  }

  /// The highest version seen of an object, and how far the record went for it.
  struct Floor: Codable, Equatable, Sendable {
    var version: UInt64
    var teamSeq: UInt64
    var teamHash: Data
    var projectSeq: UInt64?
    var projectHash: Data?

    init(_ point: TeamVersionPoint) {
      version = point.version
      (teamSeq, teamHash) = (point.team.seq, point.team.hash)
      (projectSeq, projectHash) = (point.project?.seq, point.project?.hash)
    }

    var point: TeamVersionPoint {
      let project = projectSeq.flatMap { seq in projectHash.map { TeamHead(seq: seq, hash: $0) } }
      return TeamVersionPoint(version: version, team: TeamHead(seq: teamSeq, hash: teamHash), project: project)
    }
  }

  /// What belongs to the team as a whole, or to one project.
  struct Scope: Codable, Equatable, Sendable {
    enum Departure: String, Codable, Sendable { case pending, confirmed }
    var departure: Departure?
    var pause: TeamPause?
    /// What the server is still to be told.
    var alarms: Set<Alarm> = []
    var told: Set<Alarm> = []
    /// By skill or prompt.
    var floors: [String: Floor] = [:]
    var about: Kept<TeamText.Project?>?
    var repository: Kept<TeamText.Repository?>?
    var uses: Kept<[TeamText.Use]>?
    var withdrawn: Kept<[TeamText.Version]>?
    var resources: [TeamResource] = []
    var updatingSince: Date?
    /// This account is not in the project any more, and its content is gone from here.
    var isLeft = false
    /// Somebody new was let in here, who can read the published texts once they are sealed for the newest key.
    var mustReseal = false
    /// Optional for caches from before project peers helped returning members.
    var backfill: TeamProjectBackfill?
    /// Peer batches use the empty name. An approver sends to one named device at a time.
    var deliveryRetries: [String: TeamDeliveryRetry]?
  }

  /// A device that this phone let in and that is still to get keys, which nobody else will hand over.
  struct Owed: Codable, Equatable, Sendable {
    /// Until when somebody could let it in. It is noted before the server is told, and may never have come to that.
    var until: Date
    /// Where it has all of them: the projects, and the team under an empty name.
    var done: Set<String> = []
    /// A partially supplied scope may have more epochs than fit in one upload.
    var delivered: [String: IndexSet]?
  }

  var detail: TeamDetail
  /// Devices that waited and do not any more, until the record says who let them in or their time is up.
  var gone: [TeamWaitingDevice] = []
  /// When the server was last being restored and did not have this account in the team.
  var missedAt: Date?
  /// How many requests, and how many texts, were turned down one by one.
  var refusedRequests = 0
  var refusedTexts = 0
  /// By project, and the team under an empty name.
  var scopes: [String: Scope] = [:]
  /// First project still to read. A stable id survives changes to the server's list and restarts.
  var nextProject: String?
  /// A bounded departure may need several request windows. This is never a delivery receipt.
  var departureProgress: TeamDepartureProgress?
  /// This phone is let in by digits only, and shows no code to scan. That goes with the team alone, not with keys.
  var needsDigits = false
  /// How this phone's last request ended.
  var end: TeamJoining.End?
  /// The last request that is over.
  var closed: String?
  /// Only a claim for a different invite can start a new application after a decline.
  var declinedInvite: String?
  /// What the user has to look at before this phone takes its place in the team.
  var facts: TeamFacts?
  /// Requests of this phone that were given up here, for the server to be told.
  var dropped: Set<String> = []
  /// Requests that this phone cannot compare digits for any more. They still wait, for somebody else.
  var aside: Set<String> = []
  /// By device.
  var owed: [String: Owed] = [:]
  /// What this phone was in requests that are over. Its keys are gone, even if somebody let one of these in.
  var past: Set<String> = []

  init(_ detail: TeamDetail) { self.detail = detail }

  /// What is left once somebody has read that they, or this phone, were taken out of the team.
  func startingOver(name: String?) -> SavedTeam {
    var fresh = SavedTeam(TeamDetail(id: detail.id, name: name))
    (fresh.needsDigits, fresh.dropped, fresh.past) = (needsDigits, dropped, past)
    return fresh
  }

  subscript(project: String?) -> Scope {
    get { scopes[project ?? ""] ?? Scope() }
    set { scopes[project ?? ""] = newValue }
  }

  /// Puts together what is shown of the team from what is kept of it and of each project.
  mutating func fillIn() {
    let team = self[nil]
    (detail.pause, detail.updatingSince) = (team.pause, team.updatingSince)
    detail.unverified = refusedRequests + refusedTexts
    let teams = team.withdrawn.map { Set($0.content) }
    detail.resources = team.resources.map { $0.marked(teams) }
    for index in detail.projects.indices {
      let id = detail.projects[index].id
      let scope = self[id]
      // It takes both lists to know what is withdrawn.
      let withdrawn = teams.flatMap { teams in scope.withdrawn.map { teams.union($0.content) } }
      detail.projects[index].name = TeamSync.name(scope.about?.content?.name)
      detail.projects[index].repository = scope.repository?.content.map {
        TeamProject.Repository(url: $0.url, name: TeamSync.name($0.name), branch: $0.branch)
      }
      detail.projects[index].knowsRepository = scope.repository != nil
      detail.projects[index].uses = scope.uses.flatMap { uses in
        withdrawn.map { withdrawn in
          uses.content.filter { !withdrawn.contains($0.version) }.map { $0.id(in: id) }
        }
      }
      (detail.projects[index].pause, detail.projects[index].updatingSince) = (scope.pause, scope.updatingSince)
      detail.resources += scope.resources.map { $0.marked(withdrawn) }
    }
  }
}

extension TeamResource {
  fileprivate func marked(_ withdrawn: Set<TeamText.Version>?) -> TeamResource {
    var marked = self
    marked.isWithdrawn = withdrawn?.contains(TeamText.Version(id)) ?? false
    return marked
  }
}

extension TeamErrorReason: Codable {}

extension TeamReach {
  init(_ error: TeamServerError) { self = error == .signInNeeded ? .signInNeeded : .unreached }
}

extension Logger {
  static let teams = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "teams")
}
