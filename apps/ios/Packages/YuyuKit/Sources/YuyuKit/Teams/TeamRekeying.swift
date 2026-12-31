import Foundation
import os

/// A new key that the server waits for, and what for.
struct TeamRenewal: Sendable {
  enum Cause: Sendable {
    /// Somebody is out, for a reason that the record of the team and those of its projects each have a number for.
    case person(Data, inTeam: UInt64, inProject: UInt64)
    case device(Data)
    /// Nobody is out, and there is to be another key.
    case age
    /// None that this version of the app knows.
    case unknown
  }

  let id: Data?
  /// Nil for the team itself.
  let project: String?
  let cause: Cause
  let anchors: [TeamAnchor]

  init(_ task: TeamWire.Rekey) {
    let (person, device) = (task.targetAccountId.flatMap(TeamIDs.bytes), task.targetDeviceId.flatMap(TeamIDs.bytes))
    let anchors = (task.projectAnchors ?? []).map(TeamAnchor.init)
    let known: Cause? =
      switch task.reason {
      case "member_removed": person.map { .person($0, inTeam: 1, inProject: 2) }
      case "member_suspended": person.map { .person($0, inTeam: 2, inProject: 2) }
      case "account_disabled": person.map { .person($0, inTeam: 3, inProject: 3) }
      case "account_erased": person.map { .person($0, inTeam: 4, inProject: 4) }
      case "project_member_removed" where task.projectId != nil: person.map { .person($0, inTeam: 1, inProject: 1) }
      case "device_revoked": device.map { .device($0) }
      case "company_key_rotated" where task.projectId != nil: .age
      case "wrap_limit", "restore": .age
      default: nil
      }
    id = TeamIDs.bytes(task.id)
    project = task.projectId
    cause = id == nil || anchors.contains(nil) ? .unknown : known ?? .unknown
    self.anchors = anchors.compactMap { $0 }
  }

  /// Whether it is there to take a device out of the team.
  func isFor(_ device: Data) -> Bool {
    if case .device(device) = cause { project == nil } else { false }
  }
}

extension TeamAnchor {
  init?(_ anchor: TeamWire.Anchor) {
    guard let project = TeamIDs.bytes(anchor.projectId), let seq = UInt64(exactly: anchor.seq),
      let hash = TeamWire.bytes(anchor.hash)
    else { return nil }
    self.init(project: project, head: TeamHead(seq: seq, hash: hash))
  }
}

/// New keys for a team and its projects. Once somebody or a device is out, one of the devices that are left makes a key
/// that they do not get, and that can be this phone. Nobody has to say yes to that, so it signs nothing that would give
/// anybody more than they had.
extension TeamSync {
  /// How many keys this phone makes in a row, and how many reasons for one go into a commit.
  private static let (mostRenewals, mostReasons) = (12, 62)

  /// Has another key made when the one that came does not open. Nobody else has to do anything about it.
  ///
  /// - Parameter project: nil for the key of the team itself.
  public func replaceKey(of project: String? = nil, in team: String) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      try await tryTwice { () async throws(TeamObstacle) in try await makeKey(for: project, team) }
    }
  }

  private func makeKey(for project: String?, _ team: String) async throws(TeamObstacle) {
    let api = account.api.forOneSync()
    let listed = try await list(api)
    let look = await visit(team, api, listed, isRecheck: true)
    guard !isOver, let held = teams[team], held.saved.detail.ending == nil else { throw .gone }
    guard project == nil || !held.isPaused() else { throw .paused }
    // A good one may have come in the meantime.
    guard let pause = held.saved[project].pause else { return }
    guard look.gaps.isEmpty, let own = held.device, let record = held.record else {
      throw look.isSignedOut ? .signInNeeded : .unreached
    }
    guard pause.isDamagedKey, let theirs = project.map({ held.projects[$0] }) ?? record else { throw .paused }
    let draft: TeamDraft
    let tasks = reasons(held, project)
    do {
      draft = try theirs.renewal(
        tasks, team: project == nil ? nil : record.state, by: own, at: time.date())
    } catch { throw refused(error) }
    do {
      try await api.append(draft, to: team, project: project, for: tasks.isEmpty ? .replaceKey : .fulfillTask)
    } catch { throw TeamObstacle(error) }
    _ = await visit(team, account.api.forOneSync(), listed, isRecheck: true)
  }

  /// Makes the keys that a team waits for a little later. By then a computer has mostly done so.
  func renewLater(_ held: Held) {
    let id = held.saved.detail.id
    guard renewing[id] == nil, next(held) != nil else { return }
    renewing[id] = Task {
      try? await time.sleep(time.now() + .seconds(8 + 12 * time.random()))
      if !Task.isCancelled { await renew(id) }
      renewing[id] = nil
    }
  }

  private func renew(_ id: String) async {
    for _ in 0..<Self.mostRenewals {
      guard !isOver, await inTurn(id, { await renewOnce(id) }) else { break }
    }
    guard !isOver else { return }
    // Whoever made the keys, what they open can be read now.
    await inTurn(id) {
      guard !requiresUpdate(id), !waitingForRestore(id) else { return }
      let api = account.api.forOneSync()
      if let listed = try? await api.teams() { _ = await visit(id, api, listed) }
    }
  }

  /// Makes one key.
  ///
  /// - Returns: whether to go on with the next.
  private func renewOnce(_ id: String) async -> Bool {
    guard !requiresUpdate(id), !waitingForRestore(id) else { return false }
    let api = account.api.forOneSync()
    guard let (held, record) = try? await current(id, api), let own = held.device, let (project, reasons) = next(held)
    else { return false }
    let draft: TeamDraft
    do {
      if let project {
        let look = Look(api: api, isLast: false)
        guard let (theirs, _) = await bringUp(project, held, record, look, isListed: true) else {
          return look.isBehind || look.failed.contains(project)
        }
        draft = try theirs.renewal(reasons, team: record.state, by: own, at: time.date())
      } else {
        // Everybody goes by these from now on when they judge what somebody signed who is out.
        guard reasons.flatMap(\.anchors).allSatisfy({ agrees($0, held) }) else {
          throw TeamProtocolError(.chainConflict)
        }
        draft = try record.renewal(reasons, by: own, at: time.date())
      }
    } catch {
      Logger.teams.error("Could not sign a new key: \(String(describing: error), privacy: .public)")
      guard project == nil, let code = (error as? TeamProtocolError)?.code,
        [.commitForbidden, .chainConflict].contains(code)
      else {
        refrain(held, project)
        return true
      }
      // It would take the owner or a recovery key out, or name another record of a project than the one here.
      await mistrust(held, api, code)
      return false
    }
    do { try await api.append(draft, to: id, project: project, for: .fulfillTask) } catch {
      guard case .refused(let refusal) = error else { return false }
      // Somebody was faster, and what is left to do shows in the next look.
      if refusal.code != "chain_conflict" { refrain(held, project) }
    }
    return true
  }

  /// What this phone can do next: one reason for a new key of the team, or all of those for a new key of a project. Nil
  /// when there is nothing, or only something for others.
  private func next(_ held: Held) -> (project: String?, reasons: [TeamRenewal])? {
    guard held.device != nil, !held.saved.detail.isRestoring else { return nil }
    // The projects go by the record of the team, so that comes first.
    let isTeams = held.renewals.contains { $0.project == nil }
    for project in isTeams ? [nil] : held.saved.detail.projects.map({ Optional($0.id) }) {
      guard !held.isPaused(project), held.refrains[project ?? ""].map({ $0 <= time.now() }) ?? true else { continue }
      let reasons = reasons(held, project)
      if !reasons.isEmpty { return (project, reasons) }
    }
    return nil
  }

  /// The reasons for a new key that go into one commit of this phone's.
  private func reasons(_ held: Held, _ project: String?) -> [TeamRenewal] {
    let all = held.renewals.filter { $0.project == project }
    // Whoever is out signs nothing more.
    guard !all.contains(where: { isAboutThisPhone($0, held) }) else { return [] }
    let known = all.filter { if case .unknown = $0.cause { false } else { true } }
    return Array(known.prefix(project == nil ? 1 : Self.mostReasons))
  }

  private func isAboutThisPhone(_ renewal: TeamRenewal, _ held: Held) -> Bool {
    switch renewal.cause {
    case .person(let person, _, _): person == account.bytes
    case .device(let device): device == held.device?.id
    case .age, .unknown: false
    }
  }

  private func refrain(_ held: Held, _ project: String?) {
    held.refrains[project ?? ""] = time.now() + Self.slowPace
  }

  /// Whether a project stands where this phone last saw it, or further on.
  func agrees(_ anchor: TeamAnchor, _ held: Held) -> Bool {
    guard let last = held.commits.projects[TeamIDs.text(anchor.project)]?.last else { return true }
    return anchor.head.seq > UInt64(last.seq)
      || anchor.head.seq == UInt64(last.seq) && anchor.head.hash == TeamWire.bytes(last.hash)
  }
}

extension TeamRecord {
  /// Signs a new key that goes to everybody who is left.
  ///
  /// - Parameter team: how the team stands, for a project's key.
  fileprivate func renewal(
    _ reasons: [TeamRenewal], team: TeamChainState? = nil, by device: TeamVault.Device, at date: Date
  ) throws -> TeamDraft {
    try draft(
      team == nil ? reasons.flatMap(departures) : projectDepartures(for: reasons), rotates: true, by: device, at: date,
      team: team, events: reasons.compactMap(\.id), anchors: reasons.flatMap(\.anchors))
  }

  /// What the team's record is to say of whoever is out.
  private func departures(for reason: TeamRenewal) -> [TeamOperation] {
    switch reason.cause {
    case .person(let person, let code, _):
      let devices = state.devices.filter { !$0.value.revoked && $0.value.kind <= 2 && $0.value.account == person }
      return [.memberRemove(account: person, reason: code)]
        + devices.keys.map { .revokeDevice(device: $0, reason: 2) }
    case .device(let device): return [.revokeDevice(device: device, reason: 1)]
    case .age, .unknown: return []
    }
  }

  /// What a project's record is to say of them. The team's own has their devices.
  private func projectDepartures(for reasons: [TeamRenewal]) -> [TeamOperation] {
    var codes: [Data: UInt64] = [:]
    for case .person(let person, _, let code) in reasons.map(\.cause) { codes[person] = codes[person] ?? code }
    var ops = codes.map { TeamOperation.projectRevoke(account: $0.key, reason: $0.value) }
    // Whoever keeps the project's recovery key takes it along.
    for (id, key) in state.devices where key.kind == 4 && !key.revoked && key.account.map({ codes[$0] != nil }) == true
    {
      ops.append(.revokeProjectRecovery(device: id))
    }
    return ops
  }
}
