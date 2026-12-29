import Foundation

/// A conflict rejects the entire upload without identifying the full slot. Narrow it on
/// successive verified passes. Only an isolated conflict counts against that device and epoch.
struct TeamDeliveryRetry: Codable, Equatable, Sendable {
  private static let maxAttempts = 3
  private(set) var limit = TeamServer.mostKeys
  private var isolated: [String: Int] = [:]

  func allows(_ device: String, _ epoch: UInt64, retry: Bool) -> Bool {
    let failures = isolated["\(device)/\(epoch)"] ?? 0
    return retry ? (1..<Self.maxAttempts).contains(failures) : failures == 0
  }

  mutating func refused(_ batch: [TeamSealedKey]) {
    if batch.count == 1, let key = batch.first {
      isolated["\(TeamIDs.text(key.device))/\(key.epoch)", default: 0] += 1
      limit = TeamServer.mostKeys
    } else {
      limit = max(1, batch.count / 2)
    }
  }

  mutating func accepted(_ batch: [TeamSealedKey]) {
    limit = TeamServer.mostKeys
    for key in batch { isolated["\(TeamIDs.text(key.device))/\(key.epoch)"] = nil }
  }

  var hasConflicts: Bool { !isolated.isEmpty || limit < TeamServer.mostKeys }

  var parked: [(device: String, epoch: UInt64)] {
    isolated.compactMap { key, failures in
      guard failures >= Self.maxAttempts, let split = key.firstIndex(of: "/"),
        let epoch = UInt64(key[key.index(after: split)...])
      else { return nil }
      return (String(key[..<split]), epoch)
    }
  }
}

/// Progress for one project, saved with its encrypted cache. Only the recipient can read its envelopes.
/// A rotation delivers to every device already enrolled, so only earlier epochs can be missing.
struct TeamProjectBackfill: Codable, Equatable, Sendable {
  private var nextCommit = 0
  private var pending: [String: IndexSet] = [:]

  var isEmpty: Bool { pending.isEmpty }

  func owes(_ device: String, epoch: UInt64) -> Bool {
    pending[device]?.contains(Int(epoch)) == true
  }

  /// A project grant always rotates its key. A later change to the project alone cannot introduce an
  /// uncovered device, so scan just the additions since the last pass.
  mutating func discover(team: TeamRecord, project: TeamRecord, sender: Data) {
    guard nextCommit < team.verified.count else { return }
    for entry in team.verified.dropFirst(nextCommit) where entry.commit.signer != sender {
      for case .addDevice(let person?, let keys, let kind, _, _) in entry.commit.ops {
        // An existing device of the same account handles ordinary additions itself. This phone's own
        // approvals are tracked separately because they can also owe team keys.
        guard kind <= 2, entry.account != person, let grant = project.state.members[person],
          grant.since < entry.commit.seq
        else { continue }
        // Project references move forward. A later rotation may have reached this device before we
        // first see it, without giving it any of the older keys.
        guard let last = project.states.last(where: { ($0.teamHead?.seq ?? .max) < entry.commit.seq }),
          grant.epoch <= last.epoch
        else { continue }
        let id = TeamIDs.text(TeamSuite.deviceID(keys))
        pending[id] = IndexSet(integersIn: Int(grant.epoch)...Int(last.epoch))
      }
    }
    nextCommit = team.verified.count
  }

  /// Progress never grants access. Re-evaluate both memberships and both devices on every retry.
  mutating func batch(
    team: TeamRecord, project: TeamRecord, sender: TeamDevice, keys: [UInt64: TeamSecret], look: TeamSync.Look,
    plan: TeamDeliveryRetry, retry: Bool
  ) throws -> [TeamSealedKey] {
    let limit = retry ? 1 : plan.limit
    let state = project.state
    guard let ownFirst = state.firstKey(for: sender, team: team.state) else { return [] }
    var batch: [TeamSealedKey] = []
    for id in pending.keys.sorted() {
      guard let bytes = TeamIDs.bytes(id), let device = team.state.devices[bytes],
        device.kind <= 2, !device.revoked, let person = device.account, person != sender.account,
        let first = state.firstKey(for: device, team: team.state),
        let grant = state.members[person], grant.since < device.added
      else {
        // A later grant starts with a new rotation and cannot inherit work from before a removal.
        pending[id] = nil
        continue
      }
      // A suspension can show up before its signed removal. Wait without treating it as a removal.
      guard look.allowsDelivery(to: device, id: id), var epochs = pending[id] else { continue }
      epochs.remove(integersIn: 0..<Int(max(first, ownFirst)))
      if epochs.isEmpty {
        pending[id] = nil
        continue
      }
      pending[id] = epochs
      let available = epochs.reversed().lazy.map { UInt64($0) }.filter {
        keys[$0] != nil && plan.allows(id, $0, retry: retry)
      }
      batch += try project.seal(keys, to: device.keys, epochs: available.prefix(limit - batch.count))
      if batch.count == limit { break }
    }
    return batch
  }

  mutating func delivered(_ batch: [TeamSealedKey]) {
    for key in batch {
      let id = TeamIDs.text(key.device)
      pending[id]?.remove(Int(key.epoch))
      if pending[id]?.isEmpty == true { pending[id] = nil }
    }
  }
}

extension TeamSync.Look {
  /// The server can report a suspension or revocation before it is signed. Its lists may only narrow
  /// the set of recipients and never supply an identity or public key.
  func allowsDelivery(to device: TeamDevice, id: String) -> Bool {
    guard let account = device.account else { return false }
    let who = TeamIDs.text(account)
    guard let member = members?.first(where: { $0.accountId == who }), member.status == "active",
      member.accountStatus == nil || member.accountStatus == "active",
      let row = devices?.first(where: { $0.deviceId == id }), row.accountId == who,
      row.kind == Int(device.kind), row.revokedSeq == nil, row.revokedAt == nil
    else { return false }
    return true
  }
}

extension TeamSync {
  /// Rebuild a rejected batch from the next pass's records, never from cached envelopes.
  /// The caller checkpoints the success together with its delivery progress.
  func deliver(
    _ batch: [TeamSealedKey], from sender: Data, project: String?, group: String, held: Held, look: Look,
    api: TeamServer
  ) async throws(TeamServerError) -> Bool {
    guard !isOver, !look.receiptWriteFailed else { return false }
    var retries = held.saved[project].deliveryRetries ?? [:]
    var plan = retries[group] ?? TeamDeliveryRetry()
    do {
      try await api.handOver(batch, from: sender, in: held.place.team, project: project)
    } catch {
      look.deferredUploads[project ?? "", default: []].insert(group)
      guard case .refused(let reason) = error, reason.status == 409, reason.code == "team_conflict" else {
        throw error
      }
      plan.refused(batch)
      retries[group] = plan
      held.saved[project].deliveryRetries = retries
      look.retryBackfill = true
      _ = saveDelivery(held, look)
      return false
    }
    guard !isOver else { return false }
    if retries[group] != nil {
      plan.accepted(batch)
      retries[group] = plan.hasConflicts ? plan : nil
      held.saved[project].deliveryRetries = retries.isEmpty ? nil : retries
    }
    return true
  }

  /// A receipt is a checkpoint. Stop sending on a write failure and let the next save
  /// retry the in-memory progress before another batch goes out.
  func saveDelivery(_ held: Held, _ look: Look) -> Bool {
    guard !isOver, !look.receiptWriteFailed else { return false }
    do {
      try persist(held)
      return true
    } catch {
      look.retryBackfill = true
      look.receiptWriteFailed = true
      return false
    }
  }

  /// Reserve the last head checks, rekey check and upload together. Leave enough room
  /// after a team batch to start at least one project and check both of its heads.
  func checkedDelivery(
    _ batch: [TeamSealedKey], from sender: Data, group: String, held: Held, look: Look, team: TeamRecord,
    project: TeamRecord?, id: String?
  ) async throws(TeamServerError) -> Bool {
    let name = held.place.team
    let count = TeamServer.deliveryRequests - (id == nil ? 1 : 0)
    let keep = id == nil ? TeamServer.deliveryRequests + 3 : 0
    guard look.deferredUploads[id ?? ""]?.contains(group) != true,
      look.api.canDeliver(name, project: id), look.api.requestsLeft >= count + keep,
      saveDelivery(held, look),
      let reservation = await requests.reserve(count, forSync: true, wait: look.api.waitForBudget)
    else {
      look.retryBackfill = true
      return false
    }
    defer { requests.window.release(reservation.id) }
    var api = look.api
    api.finalPass = reservation
    guard try await api.matches(team, in: name) else {
      look.retryBackfill = true
      return false
    }
    if let project, try await api.matches(project, in: name, project: id) == false {
      look.retryBackfill = true
      return false
    }
    guard try await api.rekeys(name).allSatisfy({ $0.projectId != nil && $0.projectId != id }),
      !isOver, !Task.isCancelled, !held.isPaused(id), requests.isCurrent
    else {
      look.retryBackfill = true
      return false
    }
    return try await deliver(batch, from: sender, project: id, group: group, held: held, look: look, api: api)
  }

  /// One bounded batch per project per pass. Failed writes are retried by a fresh read, never by
  /// resending a sealed request after a wait.
  func backfill(
    _ held: Held, _ look: Look, team: TeamRecord, project: TeamRecord, id: String, keys: [UInt64: TeamSecret]
  ) async {
    guard !look.receiptWriteFailed else { return }
    guard look.listed != nil, !look.isRestoring, !look.isBehind, !look.gaps.contains(nil),
      !look.gaps.contains(id), !held.isPaused(id),
      let own = held.device, let sender = team.state.devices[own.id], !sender.revoked, sender.kind <= 2,
      sender.account == account.bytes
    else { return }
    var progress = held.saved[id].backfill ?? TeamProjectBackfill()
    progress.discover(team: team, project: project, sender: own.id)
    defer { if !isOver { held.saved[id].backfill = progress } }
    guard !progress.isEmpty else { return }
    // A project rotation can finish without a team commit. Revisit this project on the next pass
    // even if the team and the project list have not changed.
    guard !project.state.recovering, !held.renewals.contains(where: { $0.project == nil || $0.project == id }),
      look.allowsDelivery(to: sender, id: TeamIDs.text(own.id))
    else {
      look.retryBackfill = true
      return
    }
    do {
      let plan = held.saved[id].deliveryRetries?[""] ?? TeamDeliveryRetry()
      var batch = try progress.batch(
        team: team, project: project, sender: sender, keys: keys, look: look, plan: plan, retry: false)
      if batch.isEmpty, plan.hasConflicts {
        batch = try progress.batch(
          team: team, project: project, sender: sender, keys: keys, look: look, plan: plan, retry: true)
      }
      guard !batch.isEmpty else { return }
      guard
        try await checkedDelivery(
          batch, from: own.id, group: "", held: held, look: look, team: team, project: project, id: id)
      else { return }
      progress.delivered(batch)
      held.saved[id].backfill = progress
      guard saveDelivery(held, look) else { return }
      if !progress.isEmpty && (batch.count == plan.limit || plan.hasConflicts) { look.retryBackfill = true }
    } catch {
      // A network failure or a rekey is not evidence against either record.
      look.retryBackfill = true
    }
  }
}

extension TeamServer {
  static let deliveryRequests = 4

  func matches(_ record: TeamRecord, in team: String, project: String? = nil)
    async throws(TeamServerError) -> Bool
  {
    guard let last = record.commits.last else { return false }
    let page = try await chain(team, project: project, from: record.commits.count)
    return page.commits.isEmpty && !page.hasMore && page.head?.seq == last.seq && page.head?.hash == last.hash
  }
}
