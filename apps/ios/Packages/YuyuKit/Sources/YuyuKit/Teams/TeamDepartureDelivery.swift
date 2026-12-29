import Foundation

/// A single slot, never a saved authorization or an acknowledgement.
struct TeamDepartureSlot: Hashable {
  let project: String?
  let device: String
  let epoch: UInt64
}

extension SavedTeam {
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
  /// The caller has just verified the team. For each parked slot, check the current grant,
  /// both devices and the two heads again. Never replay a previous envelope.
  func retryParked(
    _ slots: [TeamDepartureSlot], held: Held, team: TeamRecord, excluding out: [Data],
    covered: inout Set<TeamDepartureSlot>, before deadline: ContinuousClock.Instant? = nil
  ) async throws(TeamObstacle) {
    let name = held.place.team
    for slot in slots where !covered.contains(slot) {
      guard let id = TeamIDs.bytes(slot.device), !out.contains(id),
        let device = team.state.devices[id], !device.revoked, device.kind <= 2
      else { continue }
      let project = slot.project
      guard !held.isPaused(project) else { throw .paused }
      guard let own = held.device, let sender = team.state.devices[own.id], !sender.revoked,
        sender.account == account.bytes, sender.kind <= 2, !isOver, !Task.isCancelled
      else { throw .unreached }
      var api = account.api.forOneSync()
      guard api.canDeliver(name, project: project) else { throw .tooOften }
      let look = Look(api: api, isLast: true)
      let record: TeamRecord
      if let project {
        let listed: [TeamWire.Project]
        do { listed = try await api.projects(name) } catch { throw TeamObstacle(error) }
        guard listed.contains(where: { $0.id == project }) else { throw .unreached }
        guard let area = await bringUp(project, held, team, look, isListed: true) else {
          throw held.isPaused(project) ? .paused : .unreached
        }
        guard !area.effective.pauseWrites else { throw .paused }
        record = area.record
      } else {
        record = team
      }
      let state = record.state
      guard let first = state.firstKey(for: device, team: team.state), slot.epoch >= first else { continue }
      guard let mine = state.firstKey(for: sender, team: team.state),
        mine <= slot.epoch, slot.epoch <= state.epoch, !state.recovering
      else { throw .paused }
      let peer = held.saved[project].backfill?.owes(slot.device, epoch: slot.epoch) == true
      if peer {
        guard let person = device.account, person != sender.account, let grant = state.members[person],
          grant.since < device.added
        else { continue }
      } else {
        guard device.account == account.bytes || team.addition(of: id)?.commit.commit.signer == own.id
        else { throw .unreached }
      }
      guard let batch = try? record.seal(held.keys[project], to: device.keys, epochs: [slot.epoch]),
        batch.count == 1, let pass = await requests.reserve(project == nil ? 5 : 6, before: deadline)
      else { throw .unreached }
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
        // Keep the retry ceiling on disk. A later tap must check the slot again.
        guard case .refused(let reason) = error, reason.status == 409, reason.code == "team_conflict"
        else { throw TeamObstacle(error) }
        covered.insert(slot)
        continue
      }
      guard !isOver else { throw .unreached }
      if peer {
        held.saved[project].backfill?.delivered(batch)
      } else {
        var delivered = held.saved.owed[slot.device]?.delivered ?? [:]
        delivered[project ?? "", default: []].insert(Int(slot.epoch))
        held.saved.owed[slot.device]?.delivered = delivered
      }
      let group = peer ? "" : slot.device
      held.saved[project].deliveryRetries?[group]?.accepted(batch)
      guard saveDelivery(held, look) else { throw .cannotKeep }
      covered.insert(slot)
    }
  }
}
