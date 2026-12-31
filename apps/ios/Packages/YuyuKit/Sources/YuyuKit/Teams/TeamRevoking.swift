import Foundation
import os

/// Taking devices of this account out of a team for good: one that is lost, one that was replaced, or this phone.
extension TeamSync {
  /// Takes devices of this account out of a team. A phone that is in it signs that, and everybody who is left gets a
  /// new key. One that is not has the server shut them out, which a device that is left makes final later.
  ///
  /// It is safe to do this again when no answer came. While the team is getting new keys it throws `updating`, and is
  /// to be tried again every few seconds.
  public func revoke(_ devices: Set<TeamOwnDevice.ID>, in team: String) async throws(TeamObstacle) {
    try await tryInTurn(team) { () async throws(TeamObstacle) in
      // A chain race may repeat the removal, but a single tap retries each parked slot only once.
      var covered = Set<TeamDepartureSlot>()
      try await tryTwice { () async throws(TeamObstacle) in try await takeOut(devices, team, covered: &covered) }
    }
  }

  /// Takes this phone out of all its teams, for a user who removes the server from it. What a slow server has not
  /// heard of within `limit` is left at that.
  public func revokeThisPhone(within limit: Duration = .seconds(10)) async {
    let own = teams.compactMapValues { $0.device.map { TeamIDs.text($0.id) } }
    let work = Task {
      await withTaskGroup { group in
        for (team, device) in own { group.addTask { try? await self.revoke([device], in: team) } }
      }
    }
    let clock = Task {
      guard (try? await time.sleep(time.now() + limit)) != nil else { return }
      work.cancel()
      stopWaiting()
    }
    await work.value
    clock.cancel()
  }

  private func takeOut(
    _ devices: Set<TeamOwnDevice.ID>, _ team: String, covered: inout Set<TeamDepartureSlot>
  ) async throws(TeamObstacle) {
    let isThis = teams[team]?.device.map { devices.contains(TeamIDs.text($0.id)) } ?? false
    let parked = isThis ? teams[team]?.saved.parkedDeliveries() ?? [] : []
    let retrying = !parked.isEmpty || teams[team]?.saved.resumingDeparture(revoking: devices) == true
    var api = account.api.forOneSync(waitForBudget: !retrying)
    let (held, record): (Held, TeamRecord)
    do {
      var verified: (held: Held, record: TeamRecord)?
      if isThis, let known = teams[team], !known.saved.owed.isEmpty {
        if retrying {
          let fresh = try await current(team, api)
          let owes = try await needsDeliveryPass(fresh.held, fresh.record, besides: parked, excluding: devices)
          if !owes {
            verified = fresh
          }
        }
        // Only ordinary debts require a full visit. Leave the minute available for parked slots.
        if verified == nil {
          known.readInFullAt = nil
          await look(at: team, account.api.forOneSync(waitForBudget: !retrying))
        }
      }
      if let verified { (held, record) = verified } else { (held, record) = try await current(team, api) }
    } catch {
      // It went through the last time, and only the answer got lost.
      if isThis, teams[team]?.saved.detail.ending?.why == .revoked { return }
      throw error
    }
    let out = record.state.devices.filter { id, device in
      device.account == account.bytes && !device.revoked && devices.contains(TeamIDs.text(id))
    }.map(\.key)
    guard !out.isEmpty else { return }
    guard let own = held.device else { return try await shutOut(out, held, api) }
    defer { if let batch = api.finalPass { requests.window.release(batch.id) } }
    if out.contains(own.id) {
      let slots = held.saved.parkedDeliveries()
      if retrying || !slots.isEmpty {
        api.finalPass = try await retryParked(slots, held: held, team: record, excluding: out, covered: &covered)
      }
      if let debt = debt(held, record, besides: out, covered: covered) { throw debt }
    }

    let anchors: [TeamAnchor]
    do { anchors = try await api.anchors(of: out, in: team) } catch { throw TeamObstacle(error) }
    guard anchors.allSatisfy({ agrees($0, held) }) else {
      await mistrust(held, api, .chainConflict)
      throw .paused
    }
    let draft: TeamDraft
    do {
      draft = try record.draft(
        out.map { .revokeDevice(device: $0, reason: 1) }, rotates: true, by: own, at: time.date(), anchors: anchors)
    } catch { throw refused(error) }
    do { try await api.append(draft, to: team, for: .revokeDevice) } catch { throw TeamObstacle(error) }
    if out.contains(own.id) { leave(held, .revoked) } else { _ = try? await current(team, account.api.forOneSync()) }
  }

  /// What keeps this phone in the team for now: a device that it let in lacks keys that are here, and nobody else
  /// hands them over.
  private func debt(
    _ held: Held, _ record: TeamRecord, besides out: [Data], covered: Set<TeamDepartureSlot>
  ) -> TeamObstacle? {
    for (id, owed) in held.saved.owed {
      guard let id = TeamIDs.bytes(id), !out.contains(id), let device = record.state.devices[id], !device.revoked
      else { continue }
      for project in [nil] + held.saved.detail.projects.map({ Optional($0.id) })
      where !owed.done.contains(project ?? "") {
        let state = project.map { held.projects[$0]?.state } ?? record.state
        if let state, state.firstKey(for: device, team: record.state) == nil { continue }
        guard let newest = held.keys[project].keys.max(), newest >= state?.epoch ?? 0 else { continue }
        if held.isPaused(project) { return .paused }
        // Only this departure may count an isolated full slot alongside actual receipts.
        if let state, let first = state.firstKey(for: device, team: record.state), first <= state.epoch {
          let receipts = owed.delivered?[project ?? ""] ?? []
          let deviceID = TeamIDs.text(id)
          if (first...state.epoch).allSatisfy({
            receipts.contains(Int($0))
              || covered.contains(TeamDepartureSlot(project: project, device: deviceID, epoch: $0))
          }) {
            continue
          }
        }
        return .unreached
      }
    }
    return nil
  }

  /// Has the server let devices do nothing more. That takes no key, but a sign-in from just now.
  private func shutOut(_ devices: [Data], _ held: Held, _ api: TeamServer) async throws(TeamObstacle) {
    let team = held.saved.detail.id
    for device in devices {
      do { try await api.shutOut(device, in: team) } catch {
        guard case .refused(let refusal) = error else { throw TeamObstacle(error) }
        switch refusal.code {
        // By now it is out for good.
        case "team_conflict": break
        // A sign-in that had a device here does nothing more either once that one is out.
        case "reauth_required", "device_not_allowed": throw .signInAgain
        default: throw obstacle(error)
        }
      }
    }
    _ = try? await current(team, account.api.forOneSync())
  }
}
