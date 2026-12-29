import Foundation

/// A single slot, never a saved authorization or an acknowledgement.
struct TeamDepartureSlot: Hashable, Codable, Sendable {
  let project: String?
  let device: String
  let epoch: UInt64
}

/// Only a request limit can interrupt and resume a sweep. Bind it to this operation and
/// the checked records. Never save a preview, a signed request or a successful receipt here.
struct TeamDepartureProgress: Codable, Equatable, Sendable {
  let teamHead: String
  let leavingProject: String?
  let revoking: Set<Data>
  var checked: [TeamDepartureSlot: String] = [:]
}

extension SavedTeam {
  func resumingDeparture(in project: String? = nil, revoking devices: Set<String> = []) -> Bool {
    guard let prior = departureProgress else { return false }
    return prior.leavingProject == project && Set(prior.revoking.map(TeamIDs.text)) == devices
  }

  func parkedDeliveries(in project: String? = nil) -> [TeamDepartureSlot] {
    var slots: [TeamDepartureSlot] = []
    for (scope, state) in scopes where project == nil || project == scope {
      let id = scope.isEmpty ? nil : scope
      for (group, plan) in state.deliveryRetries ?? [:] {
        for (device, epoch) in plan.parked {
          if group.isEmpty {
            guard state.backfill?.owes(device, epoch: epoch) == true else { continue }
          } else {
            guard group == device, let debt = owed[device], !debt.done.contains(scope),
              debt.delivered?[scope]?.contains(Int(epoch)) != true
            else { continue }
          }
          slots.append(TeamDepartureSlot(project: id, device: device, epoch: epoch))
        }
      }
    }
    return slots
  }
}

extension TeamSync {
  /// Ordinary delivery can still require a full visit. Check the actual grant first, so
  /// epochs that predate the recipient's membership never trigger another full pass.
  func needsDeliveryPass(
    _ held: Held, _ team: TeamRecord, besides slots: [TeamDepartureSlot], excluding devices: Set<String>
  ) async throws(TeamObstacle) -> Bool {
    let parked = Set(slots)
    for (id, debt) in held.saved.owed where !devices.contains(id) {
      guard let bytes = TeamIDs.bytes(id), let device = team.state.devices[bytes], !device.revoked else { continue }
      for project in [nil] + held.saved.detail.projects.map({ Optional($0.id) }) {
        let scope = project ?? ""
        guard !debt.done.contains(scope), !held.keys[project].isEmpty else { continue }
        if let project, held.projects[project] == nil {
          try await restoreGrant(project, held, team)
        }
        let state = project.flatMap { held.projects[$0]?.state } ?? team.state
        guard let first = state.firstKey(for: device, team: team.state) else { continue }
        let delivered = debt.delivered?[scope] ?? []
        for epoch in held.keys[project].keys
        where epoch >= first && epoch <= state.epoch && !delivered.contains(Int(epoch)) {
          if !parked.contains(TeamDepartureSlot(project: project, device: id, epoch: epoch)) { return true }
        }
      }
    }
    return false
  }

  /// Reserve the actual departure before discarding progress. Even if the last upload
  /// used the last request, the next confirmation can then reach the server.
  func retryParked(
    _ slots: [TeamDepartureSlot], held: Held, team: TeamRecord, excluding out: [Data],
    covered: inout Set<TeamDepartureSlot>, leaving project: String? = nil,
    before deadline: ContinuousClock.Instant? = nil
  ) async throws(TeamObstacle) -> TeamRequestBudget.Batch {
    guard let head = team.commits.last?.hash else { throw .unreached }
    var progress = TeamDepartureProgress(teamHead: head, leavingProject: project, revoking: Set(out))
    if let prior = held.saved.departureProgress, prior.teamHead == head,
      prior.leavingProject == project, prior.revoking == progress.revoking
    {
      progress = prior
    }
    do throws(TeamObstacle) {
      for slot in slots where !covered.contains(slot) {
        guard !held.isPaused(slot.project) else { throw .paused }
        let cached = slot.project.flatMap { held.commits.projects[$0]?.last?.hash } ?? head
        if progress.checked[slot] == cached {
          // After a restart the debt check still needs the verified grant for this scope.
          if !out.isEmpty, let id = slot.project, held.projects[id] == nil {
            try await restoreGrant(id, held, team)
          }
          covered.insert(slot)
          continue
        }
        try await retrySlot(slot, held, team, out, before: deadline)
        progress.checked[slot] = slot.project.flatMap { held.commits.projects[$0]?.last?.hash } ?? head
        covered.insert(slot)
      }
      guard !isOver, !Task.isCancelled else { throw .unreached }
      let count = !out.isEmpty ? 2 : project == nil ? 1 : 4
      guard let batch = await requests.reserve(count, before: deadline, wait: false) else { throw .tooOften }
      if held.saved.departureProgress != nil {
        held.saved.departureProgress = nil
        do { try persist(held) } catch {
          requests.window.release(batch.id)
          throw .cannotKeep
        }
      }
      return batch
    } catch {
      if error == .tooOften, !isOver, !Task.isCancelled, !progress.checked.isEmpty {
        held.saved.departureProgress = progress
        do { try persist(held) } catch { throw .cannotKeep }
      }
      throw error
    }
  }

  private func restoreGrant(_ id: String, _ held: Held, _ team: TeamRecord) async throws(TeamObstacle) {
    guard let bytes = TeamIDs.bytes(id), let commits = held.commits.projects[id] else { throw .unreached }
    let scope = TeamScope(instance: team.state.scope.instance, team: team.state.scope.team, project: bytes)
    do {
      let fresh = try TeamRecord(scope: scope, isHosted: team.state.mode == 1)
      held.projects[id] = try await extend(fresh, with: commits, team: team)
    } catch { throw .unreached }
  }

  /// Recheck the grant, both devices and both heads for each new slot. Never replay an envelope.
  private func retrySlot(
    _ slot: TeamDepartureSlot, _ held: Held, _ team: TeamRecord, _ out: [Data],
    before deadline: ContinuousClock.Instant?
  ) async throws(TeamObstacle) {
    let name = held.place.team
    guard let id = TeamIDs.bytes(slot.device), !out.contains(id),
      let device = team.state.devices[id], !device.revoked, device.kind <= 2
    else { return }
    let project = slot.project
    guard !held.isPaused(project) else { throw .paused }
    guard let own = held.device, let sender = team.state.devices[own.id], !sender.revoked,
      sender.account == account.bytes, sender.kind <= 2, !isOver, !Task.isCancelled
    else { throw .unreached }
    var api = account.api.forOneSync(waitForBudget: false)
    guard api.canDeliver(name, project: project) else { throw .tooOften }
    let look = Look(api: api, isLast: true)
    let record: TeamRecord
    if let project {
      let listed: [TeamWire.Project]
      do { listed = try await api.projects(name) } catch { throw TeamObstacle(error) }
      guard listed.contains(where: { $0.id == project }) else { throw .unreached }
      guard let area = await bringUp(project, held, team, look, isListed: true) else {
        if look.isLimited { throw .tooOften }
        throw held.isPaused(project) ? .paused : .unreached
      }
      guard !area.effective.pauseWrites else { throw .paused }
      record = area.record
    } else {
      record = team
    }
    let state = record.state
    guard let first = state.firstKey(for: device, team: team.state), slot.epoch >= first else { return }
    guard let mine = state.firstKey(for: sender, team: team.state),
      mine <= slot.epoch, slot.epoch <= state.epoch, !state.recovering
    else { throw .paused }
    let peer = held.saved[project].backfill?.owes(slot.device, epoch: slot.epoch) == true
    if peer {
      guard let person = device.account, person != sender.account, let grant = state.members[person],
        grant.since < device.added
      else { return }
    } else {
      guard device.account == account.bytes || team.addition(of: id)?.commit.commit.signer == own.id
      else { throw .unreached }
    }
    guard let batch = try? record.seal(held.keys[project], to: device.keys, epochs: [slot.epoch]),
      batch.count == 1
    else { throw .unreached }
    guard let pass = await requests.reserve(project == nil ? 5 : 6, before: deadline, wait: false)
    else { throw .tooOften }
    defer { requests.window.release(pass.id) }
    api.finalPass = pass
    let ready: Bool
    do throws(TeamServerError) {
      look.members = try await api.members(name)
      look.devices = try await api.devices(name)
      guard look.allowsDelivery(to: sender, id: TeamIDs.text(own.id)),
        look.allowsDelivery(to: device, id: slot.device),
        try await api.matches(team, in: name)
      else { throw .unreached }
      if let project {
        guard try await api.matches(record, in: name, project: project) else { throw .unreached }
      }
      ready = try await api.rekeys(name).allSatisfy { $0.projectId != nil && $0.projectId != project }
    } catch { throw TeamObstacle(error) }
    guard ready else { throw .updating }
    guard !held.isPaused(project) else { throw .paused }
    guard !isOver, !Task.isCancelled else { throw .unreached }
    do {
      try await api.handOver(batch, from: own.id, in: name, project: project)
    } catch {
      // Only a fresh, isolated conflict at the delivery endpoint covers this departure.
      // The retry ceiling stays in place for future departures.
      guard case .refused(let reason) = error, reason.status == 409, reason.code == "team_conflict"
      else { throw TeamObstacle(error) }
      return
    }
    guard !isOver else { throw .unreached }
    if peer {
      held.saved[project].backfill?.delivered(batch)
    } else {
      var delivered = held.saved.owed[slot.device]?.delivered ?? [:]
      let scope = project ?? ""
      delivered[scope, default: []].insert(Int(slot.epoch))
      if IndexSet(integersIn: Int(first)...Int(state.epoch)).isSubset(of: delivered[scope] ?? []) {
        delivered[scope] = nil
        held.saved.owed[slot.device]?.done.insert(scope)
      }
      held.saved.owed[slot.device]?.delivered = delivered.isEmpty ? nil : delivered
    }
    let group = peer ? "" : slot.device
    held.saved[project].deliveryRetries?[group]?.accepted(batch)
    guard saveDelivery(held, look) else { throw .cannotKeep }
  }
}
