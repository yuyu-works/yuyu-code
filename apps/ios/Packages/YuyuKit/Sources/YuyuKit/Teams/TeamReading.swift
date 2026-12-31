import Foundation
import os

/// Reading what is in a team, once its record has passed. What does not come stays as it was last known, and what
/// does not pass its check pauses the team or the project that it is in.
extension TeamSync {
  /// The team itself or one of its projects, while it is read.
  private struct Area {
    let held: Held
    let look: Look
    /// Nil for the team itself.
    let project: String?
    let record: TeamRecord
    let reader: TeamReader
    /// What stands of a project's record when nothing counts that somebody signed after they had left.
    let effective: TeamEffectiveResult?

    var team: String { held.saved.detail.id }
    var isStopped: Bool {
      look.api.budget.window.requiresUpdate(team) || look.failed.contains(nil) || look.failed.contains(project)
    }
    var mayDeliver: Bool {
      !isStopped && !held.isPaused(project) && !look.gaps.contains(project)
        && (project == nil || effective?.pauseWrites == false)
    }
  }

  /// - Parameter isFull: also reads what the record tells nothing of when it changes, such as the projects.
  /// - Returns: whether it was read in full, which it also is when the projects are other ones than before.
  func read(_ held: Held, _ record: TeamRecord, _ look: Look, isFull: Bool) async -> Bool {
    let isWanted = isFull && !look.isBrief
    let listed = await readLists(held, record, look, isFull: isWanted)
    let isFull = !look.isBrief && (isWanted || (listed != nil && listed != held.listed))
    guard isFull, !isOver, !requiresUpdate(held.place.team) else { return isFull }
    // Who waits and who was let in shows at once, before all the rest is read.
    save(held)
    held.listed = listed
    if held.device != nil {
      await readContent(held, record, look, projects: listed)
      guard !isOver, !requiresUpdate(held.place.team), !look.failed.contains(nil) else { return isFull }
      (held.unopened, held.saved.detail.lacksOlderContent) = (look.unopened, !look.unopened.isEmpty)
      held.saved.refusedTexts = look.refusedTexts
    }
    if look.isRecheck, !look.gaps.contains(nil), !look.isBehind { held.saved[nil].pause = nil }
    return isFull
  }

  // MARK: - What the server says without proof

  /// Reads what people are called, who asks to be let in and what is still to be done.
  ///
  /// - Returns: the projects this account is in, nil when the list of them did not come.
  private func readLists(_ held: Held, _ record: TeamRecord, _ look: Look, isFull: Bool) async -> [String]? {
    let (api, id) = (look.api, held.saved.detail.id)
    async let someProjects = Result { () async throws(TeamServerError) in try await api.projects(id) }
    async let someRequests = Result { () async throws(TeamServerError) in try await api.requests(id) }
    async let someTasks = Result { () async throws(TeamServerError) in try await api.rekeys(id) }
    async let someMembers =
      isFull ? Result { () async throws(TeamServerError) in try await api.members(id) } : .success([])
    async let someDevices =
      isFull ? Result { () async throws(TeamServerError) in try await api.devices(id) } : .success([])
    let projects = came(await someProjects, look)
    let requests = came(await someRequests, look)
    var invites: [TeamWire.Invite]? = []
    if held.device != nil, Self.role(of: account.bytes, in: record.state).approvesOthers,
      requests?.contains(where: { $0.accountId != account.id }) == true
    {
      invites = came(await Result { () async throws(TeamServerError) in try await api.invites(id) }, look)
    }
    let tasks = came(await someTasks, look)
    let members = isFull ? came(await someMembers, look) : nil
    let devices = isFull ? came(await someDevices, look) : nil
    guard !isOver, !requiresUpdate(id) else { return nil }

    (look.members, look.devices) = (members, devices)
    let state = record.state
    held.saved.detail.role = Self.role(of: account.bytes, in: state)
    for row in members ?? [] {
      held.saved.detail.names[row.accountId] = Self.name(row.displayName) ?? held.saved.detail.names[row.accountId]
    }
    held.saved.detail.people = Self.people(
      in: state, rows: members, before: held.saved.detail.people, me: account.bytes)
    if let tasks { held.renewals = tasks.map(TeamRenewal.init) }
    readOwnDevices(held, record, rows: devices, knowsWhoLeaves: tasks != nil)
    notice(held, record)
    if let requests, held.device != nil { readRequests(requests, invites, held, record) }
    if let tasks {
      for project in held.saved.scopes.keys { held.saved.scopes[project]?.updatingSince = nil }
      for (project, tasks) in Dictionary(grouping: tasks, by: \.projectId) {
        held.saved[project].updatingSince = tasks.compactMap { TeamWire.date($0.createdAt) }.min()
      }
    }
    guard let projects else { return nil }
    if !look.isRestoring, look.listed != nil {
      for project in projects where held.saved[project.id].departure == .pending {
        cancelDeparture(held, project.id)
      }
    }
    held.saved.detail.projectCount = projects.count
    return projects.map(\.id)
  }

  private func came<Value>(_ result: Result<Value, TeamServerError>, _ look: Look) -> Value? {
    switch result {
    case .success(let value): return value
    case .failure(let error):
      look.missed(nil, error)
      return nil
    }
  }

  static func role(of account: Data, in state: TeamChainState) -> TeamRole {
    state.owner == account ? .owner : state.members[account]?.role == 1 ? .admin : .member
  }

  /// Everybody in the record, and those only the server knows of so far.
  private static func people(
    in state: TeamChainState, rows: [TeamWire.Member]?, before: [TeamPerson], me: Data
  ) -> [TeamPerson] {
    let inRecord = state.members.keys.map(TeamIDs.text).sorted()
    let ids: [String]
    let suspended: Set<String>
    if let rows {
      let removed = Set(rows.filter { $0.status == "removed" }.map(\.accountId))
      let listed = rows.map(\.accountId)
      ids = (listed + inRecord.filter { !listed.contains($0) }).filter { !removed.contains($0) }
      suspended = Set(rows.filter { $0.status == "suspended" || $0.accountStatus == "disabled" }.map(\.accountId))
    } else {
      let kept = before.filter { $0.standing != .active || inRecord.contains($0.id) }.map(\.id)
      ids = kept + inRecord.filter { !kept.contains($0) }
      suspended = Set(before.filter { $0.standing == .suspended }.map(\.id))
    }
    var devices: [Data: Int] = [:]
    for device in state.devices.values where !device.revoked && device.kind <= 2 {
      if let account = device.account { devices[account, default: 0] += 1 }
    }
    let people = ids.compactMap { id -> TeamPerson? in
      guard let account = TeamIDs.bytes(id) else { return nil }
      let count = devices[account] ?? 0
      let isIn = state.members[account] != nil && count > 0
      return TeamPerson(
        id: id, role: role(of: account, in: state),
        standing: suspended.contains(id) ? .suspended : isIn ? .active : .withoutDevice, devices: count,
        isMe: account == me)
    }
    return [.owner, .admin, .member].flatMap { role in people.filter { $0.role == role } }
  }

  /// - Parameters:
  ///   - rows: the server's list, nil when it was not read.
  ///   - knowsWhoLeaves: whether what the server waits for was read.
  private func readOwnDevices(_ held: Held, _ record: TeamRecord, rows: [TeamWire.Device]?, knowsWhoLeaves: Bool) {
    let before = held.saved.detail.devices
    let devices = record.state.devices.compactMap { id, device -> TeamOwnDevice? in
      guard device.account == account.bytes, !device.revoked,
        let kind = TeamDeviceKind(rawValue: Int(device.kind)), let added = record.addition(of: id)?.commit
      else { return nil }
      let name = TeamIDs.text(id)
      let known = before.first { $0.id == name }
      let isLeaving = knowsWhoLeaves ? held.renewals.contains { $0.isFor(id) } : known?.standing == .leaving
      return TeamOwnDevice(
        id: name, kind: kind,
        model: rows == nil ? known?.model : Self.name(rows?.first { $0.deviceId == name }?.deviceModel),
        fingerprint: TeamIdentity.fingerprint(device.keys), approvedAt: added.date,
        approvedBy: added.account == account.bytes ? nil : added.account.map(TeamIDs.text),
        isThis: id == held.device?.id,
        standing: isLeaving ? .leaving : held.saved.past.contains(name) ? .abandoned : .active)
    }
    held.saved.detail.devices = devices.sorted {
      ($0.isThis ? 1 : 0, $0.approvedAt, $0.id) > ($1.isThis ? 1 : 0, $1.approvedAt, $1.id)
    }
  }

  /// Notes what everybody in the team should know of, from when this account came to it.
  private func notice(_ held: Held, _ record: TeamRecord) {
    guard let since = record.state.members[account.bytes]?.since else { return }
    var notices: [TeamNotice] = []
    if let recovery = record.recoveredOwner, recovery.seq > since {
      let what = TeamNotice.What.recoveredOwner(from: TeamIDs.text(recovery.from), to: TeamIDs.text(recovery.to))
      notices.append(TeamNotice(id: "owner-\(recovery.seq)", what: what))
    }
    for (person, seq) in record.replaced.sorted(by: { $0.value < $1.value }) where seq > since {
      guard person != account.bytes else { continue }
      notices.append(TeamNotice(id: "devices-\(seq)", what: .replacedDevices(account: TeamIDs.text(person))))
    }
    let known = Set(held.saved.detail.notices.map(\.id))
    held.saved.detail.notices += notices.filter { !known.contains($0.id) }
  }

  // MARK: - Devices that ask to be let in

  /// Takes the requests that prove whose they are and that this account may answer.
  ///
  /// - Parameter invites: the ones nobody confirmed yet, nil when they did not come.
  private func readRequests(
    _ rows: [TeamWire.Request], _ invites: [TeamWire.Invite]?, _ held: Held, _ record: TeamRecord
  ) {
    let state = record.state
    held.saved.refusedRequests = 0
    held.saved.aside.formIntersection(rows.map(\.requestId))
    (held.applications, held.invites) = ([:], [:])
    var waiting: [TeamWaitingDevice] = []
    for row in rows {
      guard let request = TeamApplication(row, in: state.scope) else {
        held.saved.refusedRequests += 1
        continue
      }
      let person = request.account
      let isMine = person == account.bytes
      // Whoever has a device in the team approves their next one with it, and nobody but the owner lets the owner in.
      let theirs = state.devices.values.filter { $0.kind <= 2 && $0.account == person }
      let hasDevice = theirs.contains { !$0.revoked }
      let isMineToAnswer = isMine || (held.saved.detail.role.approvesOthers && !hasDevice && person != state.owner)
      guard isMineToAnswer, !held.saved.aside.contains(row.requestId),
        record.approval(of: request.enrollment.request) == nil
      else { continue }
      if let name = Self.name(row.displayName) { held.saved.detail.names[row.accountId] = name }
      var device = self.waiting(request, row)
      if !isMine {
        device.isReturning = !theirs.isEmpty
        device.invite = request.enrollment.invite == nil ? nil : request.enrollment.mac == nil ? .web : .app
        let before = held.saved.detail.waiting.first { $0.id == row.requestId }
        let open = invites?.first { invite in
          invite.accountId == nil && (invite.id == row.inviteId || invite.claimedBy == row.accountId)
        }
        if let open {
          held.invites[row.requestId] = open
          (device.invite, device.inviter, device.project) = (.open, open.inviterId, open.projectId)
          if let name = Self.name(open.inviterDisplayName) { held.saved.detail.names[open.inviterId] = name }
        } else if invites == nil, let before {
          (device.invite, device.inviter, device.project) = (before.invite, before.inviter, before.project)
        }
      }
      held.applications[row.requestId] = request
      waiting.append(device)
    }
    let ids = Set(waiting.map(\.id))
    held.saved.gone += held.saved.detail.waiting.filter { !ids.contains($0.id) }
    held.saved.detail.waiting = waiting
    forgetChecks(held, except: ids)
    for device in held.saved.gone {
      guard let request = TeamIDs.bytes(device.id), let answer = record.approval(of: request),
        !held.saved.detail.handled.contains(where: { $0.id == device.id })
      else { continue }
      let handled = TeamHandledDevice(
        id: device.id, account: device.account, isMine: device.isMine, kind: device.kind, isApproved: true,
        by: answer.account == account.bytes ? nil : answer.account.map(TeamIDs.text), at: answer.date)
      held.saved.detail.handled = Array(([handled] + held.saved.detail.handled).prefix(Self.mostHandled))
    }
    let handled = Set(held.saved.detail.handled.map(\.id))
    held.saved.gone.removeAll { ids.contains($0.id) || handled.contains($0.id) || $0.expiresAt <= time.date() }
  }

  /// How many requests that somebody saw to are kept.
  static let mostHandled = 20

  /// A device that waits, as its request tells of it.
  func waiting(_ request: TeamApplication, _ row: TeamWire.Request) -> TeamWaitingDevice {
    TeamWaitingDevice(
      id: row.requestId, account: row.accountId, isMine: request.account == account.bytes, kind: request.kind,
      model: Self.name(row.deviceModel), fingerprint: TeamIdentity.fingerprint(request.keys),
      askedAt: request.expiresAt.addingTimeInterval(-48 * 3600), expiresAt: request.expiresAt)
  }

  // MARK: - What the team's keys open

  private func readContent(_ held: Held, _ record: TeamRecord, _ look: Look, projects listed: [String]?) async {
    let teamKeys = await readKeys(held, record, look, project: nil) ?? held.keys[nil]
    let team = Area(
      held: held, look: look, project: nil, record: record,
      reader: TeamReader(record: record, team: nil, keys: teamKeys), effective: nil)
    // Give the team's own keys their turn even when the project list spans several passes.
    await handOver(team)
    await keep(\.withdrawn, .withdrawals, id: record.state.scope.team, team) { try TeamText.withdrawn(in: $0) }

    let known = held.saved.scopes.filter { !$0.key.isEmpty && !$0.value.isLeft }.map(\.key)
    let unlisted = known.filter { listed?.contains($0) != true }.sorted()
    let all = (listed ?? []) + unlisted
    let start = held.saved.nextProject.flatMap { all.firstIndex(of: $0) } ?? 0
    let order = all[start...] + all[..<start]
    let position = Dictionary(all.enumerated().map { ($1, $0) }, uniquingKeysWith: min)
    held.saved.nextProject = nil
    var areas: [Area] = []
    for id in order {
      guard !isOver, !Task.isCancelled, !team.isStopped else { return }
      // Keep room for the next chain, its four delivery requests and a resource
      // listing for each scope already visited. Pages can still cost more than one.
      if look.api.requestsLeft < 1 + TeamServer.deliveryRequests + areas.count + 1 {
        held.saved.nextProject = id
        look.missed(id)
        break
      }
      let isListed = listed?.contains(id) == true
      let area = await readProject(id, held, record, look, isListed: listed == nil || isListed)
      if let area {
        areas.append(area)
        // Scheduling changes the order of reads only, never the visible order.
        held.saved.detail.projects.sort { position[$0.id, default: 0] < position[$1.id, default: 0] }
        if isListed, area.mayDeliver {
          await handOver(area)
          await backfill(held, look, team: record, project: area.record, id: id, keys: area.reader.keys)
        }
      }
      if look.api.isSpent {
        held.saved.nextProject = id
        look.missed(id)
        break
      }
      save(held)
    }
    guard !isOver, !team.isStopped else { return }
    // Only a complete visit can tell us which projects an approval still needs.
    if look.isWhole, !held.saved.owed.isEmpty {
      let scopes = [""] + held.saved.detail.projects.map(\.id)
      held.saved.owed = held.saved.owed.filter { !$0.value.done.isSuperset(of: scopes) }
      save(held)
    }

    // Several projects can use the same version of a skill that the team shares.
    var uses: [TeamText.Use] = []
    for use in held.saved.scopes.values.flatMap({ $0.uses?.content ?? [] })
    where use.version.isTeams && !uses.contains(use) { uses.append(use) }
    await readResources(team, uses: uses)
    for area in areas {
      guard !isOver, !team.isStopped else { return }
      if look.api.requestsLeft == 0 {
        if held.saved.nextProject == nil { held.saved.nextProject = area.project }
        look.missed(area.project)
        break
      }
      await readResources(area, uses: held.saved[area.project].uses?.content.filter { !$0.version.isTeams } ?? [])
      if look.isRecheck, !area.isStopped, !look.gaps.contains(area.project) { held.saved[area.project].pause = nil }
    }
    guard !isOver, !team.isStopped else { return }
    save(held)
    tidy(held)
    for area in [team] + areas { await reseal(area) }
  }

  /// Fetches the keys this account may have and this phone has not, and keeps them before anything is opened.
  private func readKeys(_ held: Held, _ record: TeamRecord, _ look: Look, project: String?) async
    -> [UInt64: TeamSecret]?
  {
    let state = record.state
    var usable = held.keys[project]
    guard let device = held.device, let me = state.members[account.bytes], me.epoch <= state.epoch else {
      return usable
    }
    // A cached project key must still match its verified rotation. Keep the original
    // in the vault until we have opened a replacement, but never pass it on.
    if project != nil {
      for (epoch, key) in usable where epoch >= me.epoch && epoch <= state.epoch {
        guard let check = record.keyChecks[epoch],
          (try? TeamSuite.keyCheck(scope: state.scope, epoch: epoch, key: key.bytes)) == check
        else {
          usable[epoch] = nil
          continue
        }
      }
    }
    guard let first = (me.epoch...state.epoch).first(where: { usable[$0] == nil }) else { return usable }
    var envelopes: [TeamWire.Envelope] = []
    var next: Int? = Int(first)
    do {
      while let epoch = next {
        let page = try await look.api.envelopes(
          held.saved.detail.id, project: project, device: TeamIDs.text(device.id), from: epoch)
        envelopes += page.envelopes
        next = page.nextEpoch.flatMap { $0 > epoch ? $0 : nil }
      }
    } catch {
      look.missed(project, error)
      if error == .updateRequired { return nil }
      // Retain the last readable project. The ordinary rotation still visits later
      // projects and its first unread project takes precedence on the next pass.
      if let project, case .refused(let reason) = error, reason.status == 429 {
        if held.saved.nextProject == nil { held.saved.nextProject = project }
        return nil
      }
    }
    guard !isOver else { return usable }
    let opened = record.openKeys(envelopes, for: device)
    var keys = held.keys
    keys[project].merge(opened.keys) { _, verified in verified }
    if keys != held.keys {
      do { try vault.write(keys, as: .keys, of: held.place) } catch {
        Logger.teams.error("Could not keep a team's keys: \(error.localizedDescription)")
        look.missed(project)
        return usable
      }
      held.keys = keys
    }
    usable.merge(opened.keys) { _, verified in verified }
    if usable[state.epoch] == nil, opened.damaged.contains(state.epoch) {
      pause(held, project, .failed(.invalidEnvelope), look)
    }
    return usable
  }

  /// Brings the record of a project up to date. Nil when that is not possible now.
  func bringUp(
    _ id: String, _ held: Held, _ team: TeamRecord, _ look: Look, isListed: Bool
  ) async -> (record: TeamRecord, effective: TeamEffectiveResult)? {
    guard held.saved[id].departure == nil, look.isRecheck || held.saved[id].pause == nil,
      let bytes = TeamIDs.bytes(id)
    else { return nil }
    let known = held.commits.projects[id] ?? []
    let pulled: (commits: [TeamRecord.Commit], end: TeamWire.Head?)
    do {
      pulled = try await pull(look.api, held.saved.detail.id, project: id, from: look.isRecheck ? 0 : known.count)
    } catch {
      if error.deniesAccess, !isListed { leave(id, held, look) } else { look.missed(id, error) }
      return nil
    }
    let record: TeamRecord
    let effective: TeamEffectiveResult
    do {
      var scope = team.state.scope
      scope = TeamScope(instance: scope.instance, team: scope.team, project: bytes)
      let fresh = try TeamRecord(scope: scope, isHosted: team.state.mode == 1)
      let base = look.isRecheck ? fresh : held.projects[id] ?? fresh
      let rest = look.isRecheck ? [] : known[base.commits.count...]
      record = try await extend(base, with: rest + pulled.commits, team: team)
      try Self.check(record.commits, against: pulled.end)
      if look.isRecheck {
        try Self.check(record.commits, goOnFrom: known, to: pulled.end)
        guard record.commits.count >= known.count else {
          look.missed(id)
          return nil
        }
      }
      effective = try TeamLocal.effective(project: record.verified, team: team.verified)
    } catch let error as TeamProtocolError {
      if error.code == .syncRequired { fellBehind(held, id, look) } else { pause(held, id, .failed(error.code), look) }
      return nil
    } catch {
      look.missed(id, .unreached)
      return nil
    }
    guard !isOver else { return nil }
    held.projects[id] = record
    held.commits.projects[id] = record.commits
    return (record, effective)
  }

  /// Brings the record of a project up to date and reads what it names. Nil when that is not possible now.
  private func readProject(
    _ id: String, _ held: Held, _ team: TeamRecord, _ look: Look, isListed: Bool
  ) async -> Area? {
    guard let bytes = TeamIDs.bytes(id),
      let (record, effective) = await bringUp(id, held, team, look, isListed: isListed)
    else { return nil }
    guard TeamChain.active(record.state, team: team.state, account: account.bytes) else {
      if !isListed { leave(id, held, look) }
      return nil
    }
    held.saved[id].isLeft = false

    guard let projectKeys = await readKeys(held, record, look, project: id) else { return nil }
    let area = Area(
      held: held, look: look, project: id, record: record,
      reader: TeamReader(record: record, team: team, keys: projectKeys), effective: effective)
    describe(area, team)
    await keep(\.about, .project, id: bytes, area) { try $0.last.map { try TeamText.Project($0.payload) } }
    let repository = record.state.publications.keys.first { $0.type == TeamObjectKind.repository.rawValue }?.id
    await keep(\.repository, .repository, id: repository, area) { payloads in
      try repository.flatMap { id in try payloads.last.map { try TeamText.Repository(id: id, $0.payload) } }
    }
    await keep(\.uses, .activations, id: bytes, area) { try $0.last.map { try TeamText.Use.all(in: $0.payload) } ?? [] }
    await keep(\.withdrawn, .withdrawals, id: bytes, area) { try TeamText.withdrawn(in: $0) }
    guard !isOver, !requiresUpdate(held.place.team) else { return nil }
    describe(area, team)
    return area.isStopped ? nil : area
  }

  /// What the record of a project tells of it.
  private func describe(_ area: Area, _ team: TeamRecord) {
    guard let id = area.project else { return }
    let (held, state) = (area.held, area.record.state)
    let members = state.members.filter { TeamChain.active(state, team: team.state, account: $0.key) }
      .map { (id: TeamIDs.text($0.key), member: $0.value) }
      .sorted { ($0.member.role, $0.member.since, $0.id) < ($1.member.role, $1.member.since, $1.id) }
    var project = held.saved.detail.projects.first { $0.id == id } ?? TeamProject(id: id)
    project.members = members.map { TeamProject.Member(account: $0.id, isLead: $0.member.role == 1) }
    project.isLead = TeamChain.lead(state, team: team.state, account: account.bytes)
    let isHere = area.reader.keys[state.epoch] != nil
    project.key = isHere ? .here : area.isStopped ? .damaged : .awaited
    if let index = held.saved.detail.projects.firstIndex(where: { $0.id == id }) {
      held.saved.detail.projects[index] = project
    } else {
      held.saved.detail.projects.append(project)
    }
  }

  /// Forgets a project that this account is not in any more. What was checked of its record stays, so that a server
  /// that goes back is still told. Somebody who led it keeps its keys, since they may be the only ones left.
  private func leave(_ id: String, _ held: Held, _ look: Look) {
    // A server that gets its backup back may only have to be given the project again.
    guard !held.saved.detail.isRestoring, look.listed != nil else { return look.missed(id) }
    let wasLead = held.saved.detail.projects.first { $0.id == id }?.isLead ?? true
    if !wasLead, held.keys.projects[id] != nil {
      var keys = held.keys
      keys.projects[id] = nil
      do { try vault.write(keys, as: .keys, of: held.place) } catch {
        Logger.teams.error("Could not forget a project's keys: \(error.localizedDescription)")
        return look.missed(id)
      }
      held.keys = keys
    }
    forgetProject(id, held)
  }

  func forgetProject(_ id: String, _ held: Held) {
    var left = SavedTeam.Scope()
    (left.floors, left.alarms, left.told) = (held.saved[id].floors, held.saved[id].alarms, held.saved[id].told)
    left.isLeft = true
    held.saved[id] = left
    held.saved.detail.projects.removeAll { $0.id == id }
  }

  /// A record refers to more of another one than was read. That comes from a commit made in between, and the next
  /// look has it. When it never comes, the server keeps it back.
  private func fellBehind(_ held: Held, _ project: String?, _ look: Look) {
    look.missed(project)
    if look.isLast { pause(held, project, .failed(.syncRequired), look) } else { look.isBehind = true }
  }

  // MARK: - Published texts

  /// Reads a published text when the record names another version than the one that is kept.
  ///
  /// - Parameter read: makes sense of the versions in force, the oldest first. There are none when nothing is
  ///   published.
  private func keep<Content>(
    _ path: WritableKeyPath<SavedTeam.Scope, SavedTeam.Kept<Content>?>, _ kind: TeamObjectKind, id: Data?,
    _ area: Area, read: ([(version: UInt64, payload: TeamCBORValue)]) throws -> Content
  ) async {
    guard !isOver, !area.isStopped else { return }
    let published = id.flatMap { area.record.published(kind, id: $0, effective: area.effective) }
    let source = published?.source ?? ""
    guard area.held.saved[area.project][keyPath: path]?.source != source else { return }
    var payloads: [(version: UInt64, payload: TeamCBORValue)] = []
    if let published {
      guard let opened = await open(published, kind, area) else { return }
      payloads = opened
    }
    guard !isOver else { return }
    do {
      area.held.saved[area.project][keyPath: path] = SavedTeam.Kept(source: source, content: try read(payloads))
    } catch { pause(area.held, area.project, .failed(.invalidObject), area.look) }
  }

  /// Fetches the versions of a published text that are in force and opens them. Nil when not all of them came, passed
  /// and could be opened.
  private func open(
    _ published: TeamRecord.Published, _ kind: TeamObjectKind, _ area: Area
  ) async -> [(version: UInt64, payload: TeamCBORValue)]? {
    let look = area.look
    let id = TeamIDs.text(published.key.id)
    let name = "\(kind.rawValue)/\(id)/\(published.source)"
    guard isWorthOpening(name, area) else { return nil }
    var payloads: [(version: UInt64, payload: TeamCBORValue)] = []
    var isOpen = true
    let versions = TeamLocal.requiredVersions(selected: published.inForce, latest: published.latest.version)
    for version in versions.sorted() {
      let object: TeamWire.Object
      do {
        object = try await look.api.object(
          area.team, project: area.project, kind: kind, id: id, version: Int(version))
      } catch {
        // Whoever has just lost access is told the same, and then of the record as well.
        if error.deniesAccess, await isReadable(area) {
          pause(area.held, area.project, .failed(.invalidObject), look)
        } else {
          look.missed(area.project, error)
        }
        return nil
      }
      guard !isOver else { return nil }
      do {
        let opened = try area.reader.open(object, published.key, version: version)
        guard published.inForce.contains(version) else { continue }
        if let payload = opened.payload { payloads.append((version, payload)) } else { isOpen = false }
      } catch {
        // The record names this very version, so none that refers to more of the record is right.
        let code = (error as? TeamProtocolError)?.code ?? .invalidObject
        pause(area.held, area.project, .failed(code == .syncRequired ? .invalidObject : code), look)
        return nil
      }
    }
    if !isOpen { noteUnopened(name, area) }
    return isOpen ? payloads : nil
  }

  private func isReadable(_ area: Area) async -> Bool {
    let page = try? await area.look.api.chain(area.team, project: area.project, from: area.record.commits.count)
    return page != nil
  }

  /// Something that could not be opened is worth another try once there are more keys. Without new ones it is tried
  /// now and then only, since somebody may have sealed it again for the keys that are here.
  private func isWorthOpening(_ name: String, _ area: Area) -> Bool {
    guard !area.reader.keys.isEmpty else { return false }
    let name = "\(area.project ?? "")/\(name)"
    guard let before = area.held.unopened[name], before.keys == area.reader.keys.count,
      time.now() - before.at < Self.slowPace
    else { return true }
    area.look.unopened[name] = before
    return false
  }

  private func noteUnopened(_ name: String, _ area: Area) {
    area.look.unopened["\(area.project ?? "")/\(name)"] = Held.Unopened(
      keys: area.reader.keys.count, at: time.now())
  }

  // MARK: - For whoever was let in here

  /// Hands the keys that are here over to devices that this phone let in. It is tried again until each of them has all
  /// that its account may have.
  private func handOver(_ area: Area) async {
    let (held, look, project) = (area.held, area.look, area.project)
    guard !held.saved.owed.isEmpty, let own = held.device, let team = held.record,
      area.mayDeliver, look.listed != nil, !look.isRestoring, !look.isBehind, !look.gaps.contains(nil),
      !held.renewals.contains(where: { $0.project == nil || $0.project == project }),
      let sender = team.state.devices[own.id], look.allowsDelivery(to: sender, id: TeamIDs.text(own.id))
    else { return }
    for (id, owed) in held.saved.owed where !owed.done.contains(project ?? "") {
      let bytes = TeamIDs.bytes(id) ?? Data()
      let known = team.state.devices[bytes]
      guard let device = known, !device.revoked,
        device.account == account.bytes || team.addition(of: bytes)?.commit.commit.signer == own.id
      else {
        // It may be in the record a little later. One that was taken out again gets nothing.
        if known != nil || owed.until <= time.date() { held.saved.owed[id] = nil }
        continue
      }
      guard !isOver, !look.receiptWriteFailed else { return }
      guard look.allowsDelivery(to: device, id: id) else { continue }
      let state = area.record.state
      // Whoever is not in a project gets a key of their own once they are.
      if let first = state.firstKey(for: device, team: team.state) {
        guard first <= state.epoch else { continue }
        let scope = area.project ?? ""
        var delivered = held.saved.owed[id]?.delivered ?? [:]
        let needed = IndexSet(integersIn: Int(first)...Int(state.epoch))
        let remaining = needed.subtracting(delivered[scope] ?? [])
        let plan = held.saved[area.project].deliveryRetries?[id] ?? TeamDeliveryRetry()
        let epochs = remaining.reversed().map { UInt64($0) }.filter { area.reader.keys[$0] != nil }
        var sending = epochs.filter { plan.allows(id, $0, retry: false) }
        if sending.isEmpty, let retry = epochs.first(where: { plan.allows(id, $0, retry: true) }) {
          sending = [retry]
        }
        guard let keys = try? area.record.seal(area.reader.keys, to: device.keys, epochs: sending) else { continue }
        do throws(TeamServerError) {
          for batch in keys.batches(of: plan.limit) {
            guard
              try await checkedDelivery(
                batch, from: own.id, group: id, held: held, look: look, team: team,
                project: project == nil ? nil : area.record, id: project)
            else { break }
            for key in batch { delivered[scope, default: []].insert(Int(key.epoch)) }
            held.saved.owed[id]?.delivered = delivered
            guard saveDelivery(held, look) else { return }
          }
          guard needed.isSubset(of: delivered[scope] ?? []) else {
            if !sending.isEmpty { look.retryBackfill = true }
            continue
          }
          delivered[scope] = nil
          held.saved.owed[id]?.delivered = delivered.isEmpty ? nil : delivered
        } catch {
          look.retryBackfill = true
          Logger.teams.error("Could not hand keys over: \(String(describing: error), privacy: .public)")
          continue
        }
      }
      held.saved.owed[id]?.done.insert(project ?? "")
    }
    save(held)
  }

  /// Seals the published texts again for the newest key, so that somebody new can read them who has none of the older
  /// ones.
  private func reseal(_ area: Area) async {
    let (held, look, project, state) = (area.held, area.look, area.project, area.record.state)
    guard !isOver, !area.isStopped, held.saved[project].mustReseal, let own = held.device else { return }
    let mayDoSo =
      area.reader.team.map { TeamChain.lead(state, team: $0.state, account: account.bytes) }
      ?? TeamChain.manager(state, account: account.bytes)
    if mayDoSo {
      guard area.reader.keys[state.epoch] != nil else { return }
      var copies: [TeamSigned] = []
      for key in state.publications.keys {
        guard let kind = TeamObjectKind(rawValue: key.type),
          let published = area.record.published(kind, id: key.id, effective: area.effective)
        else { continue }
        for version in TeamLocal.requiredVersions(selected: published.inForce, latest: published.latest.version) {
          do {
            let object = try await look.api.object(
              area.team, project: project, kind: kind, id: TeamIDs.text(key.id), version: Int(version))
            if let copy = try area.reader.seal(object, key, version: version, by: own) { copies.append(copy) }
          } catch { return Logger.teams.error("Could not seal a text again: \(error.localizedDescription)") }
        }
      }
      do throws(TeamServerError) {
        for batch in copies.batches(of: TeamServer.mostCopies) {
          try await look.api.keep(batch, in: area.team, project: project)
        }
      } catch {
        return Logger.teams.error("Could not keep texts sealed again: \(String(describing: error), privacy: .public)")
      }
    }
    guard !isOver else { return }
    held.saved[project].mustReseal = false
    save(held)
  }

  // MARK: - Skills and prompts

  /// Reads the newest version of each skill and prompt, and next to them the versions in use.
  private func readResources(_ area: Area, uses: [TeamText.Use]) async {
    guard !isOver, !area.isStopped, !area.reader.keys.isEmpty else { return }
    let (held, look, project) = (area.held, area.look, area.project)
    let rows: [TeamWire.Resource]
    do { rows = try await look.api.resources(area.team, project: project) } catch {
      return look.missed(project, error)
    }
    guard !isOver else { return }
    let texts = Set((try? files.names(of: held.place)) ?? [])
    var now: [TeamResource] = []
    for row in rows {
      let kept = held.saved[project].resources.filter { $0.id.resource == row.id }
      let isOlder = held.saved[project].floors[row.id].map { UInt64(max(row.version, 0)) < $0.version } ?? false
      if !isOlder, let same = kept.first(where: { $0.id.version == row.version }),
        texts.contains(Self.file(of: same.id))
      {
        now.append(same)
        continue
      }
      let read = await readResource(row.id, listed: row.version, area)
      guard !isOver, !area.isStopped else { return }
      if let resource = read ?? kept.max(by: { $0.id.version < $1.id.version }) { now.append(resource) }
    }
    for use in uses {
      func isIt(_ resource: TeamResource) -> Bool {
        TeamText.Version(resource.id) == use.version && resource.id.digest == use.digest
      }
      guard !now.contains(where: isIt) else { continue }
      if let kept = held.saved[project].resources.first(where: isIt), texts.contains(Self.file(of: kept.id)) {
        now.append(kept)
      } else if let read = await readResource(use.version.resource, use: use, listed: use.version.version, area) {
        now.append(read)
      }
      guard !isOver, !area.isStopped else { return }
    }
    held.saved[project].resources = now
  }

  /// Reads one version of a skill or a prompt, the newest unless it is one in use, and keeps its text. Nil when it did
  /// not come, does not open or must not be used.
  private func readResource(
    _ id: String, use: TeamText.Use? = nil, listed: Int, _ area: Area
  ) async -> TeamResource? {
    let (held, look, project) = (area.held, area.look, area.project)
    let name = "\(TeamObjectKind.resource.rawValue)/\(id)/\(listed)"
    guard let bytes = TeamIDs.bytes(id), isWorthOpening(name, area) else { return nil }
    let key = TeamObjectKey(type: TeamObjectKind.resource.rawValue, id: bytes)
    // A cache on the way can answer with an old version once. A server that keeps doing so went back.
    for turn in 1...2 {
      let object: TeamWire.Object
      do {
        object = try await look.api.object(
          area.team, project: project, kind: .resource, id: id, version: use?.version.version)
      } catch {
        // One that was taken away since the list came is not missing.
        if !error.deniesAccess { look.missed(project, error) }
        return nil
      }
      guard !isOver else { return nil }
      do {
        let opened = try area.reader.open(object, key, version: use.map { UInt64($0.version.version) })
        if use == nil {
          if let floor = held.saved[project].floors[id] {
            do { try TeamLocal.checkVersion(before: floor.point, after: opened.point) } catch  where turn == 1 {
              continue
            }
          }
          held.saved[project].floors[id] = SavedTeam.Floor(opened.point)
        }
        guard use == nil || use?.digest == opened.digest else {
          // It is signed by somebody who may, and still not the text the project goes by.
          look.refusedTexts += 1
          return nil
        }
        guard let payload = opened.payload else {
          noteUnopened(name, area)
          return nil
        }
        let text = try TeamText.Resource(payload)
        let place = TeamResource.ID(
          resource: id, project: project, version: Int(opened.point.version), digest: opened.digest)
        do { try files.write(text.text, as: Self.file(of: place), of: held.place, key: held.cacheKey) } catch {
          Logger.teams.error("Could not save a text of a team: \(error.localizedDescription)")
          look.missed(project)
          return nil
        }
        return TeamResource(
          id: place, kind: text.kind, name: Self.name(text.name) ?? "", summary: text.summary)
      } catch {
        let code = (error as? TeamProtocolError)?.code ?? .invalidObject
        if code == .syncRequired {
          fellBehind(held, project, look)
        } else {
          pause(held, project, .failed(code), look)
        }
        return nil
      }
    }
    return nil
  }

  /// Deletes the texts nothing refers to any more.
  private func tidy(_ held: Held) {
    let used = Set(held.saved.scopes.values.flatMap { $0.resources.map { Self.file(of: $0.id) } })
    do {
      for name in try files.names(of: held.place) where name.hasPrefix(Self.textPrefix) && !used.contains(name) {
        try files.delete(name, of: held.place)
      }
    } catch { Logger.teams.error("Could not tidy up after a team: \(error.localizedDescription)") }
  }
}

extension Array {
  fileprivate func batches(of most: Int) -> [[Element]] {
    stride(from: 0, to: count, by: most).map { Array(self[$0..<Swift.min($0 + most, count)]) }
  }
}

extension Result where Failure == TeamServerError, Success: Sendable {
  fileprivate init(_ read: @Sendable () async throws(TeamServerError) -> Success) async {
    do { self = .success(try await read()) } catch { self = .failure(error) }
  }
}
