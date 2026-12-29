import Foundation

/// Progress for one project, saved with its encrypted cache. Only the recipient can read its envelopes.
/// A rotation delivers to every device already enrolled, so only earlier epochs can be missing.
struct TeamProjectBackfill: Codable, Equatable, Sendable {
  private var nextCommit = 0
  private var pending: [String: IndexSet] = [:]

  var isEmpty: Bool { pending.isEmpty }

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
    team: TeamRecord, project: TeamRecord, sender: TeamDevice, keys: [UInt64: TeamSecret], look: TeamSync.Look
  ) throws -> [TeamSealedKey] {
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
      let available = epochs.reversed().lazy.map { UInt64($0) }.filter { keys[$0] != nil }
      let portion = available.prefix(TeamServer.mostKeys - batch.count)
      batch += try project.seal(keys, to: device.keys, epochs: portion)
      if batch.count == TeamServer.mostKeys { break }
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
      let batch = try progress.batch(
        team: team, project: project, sender: sender, keys: keys, look: look)
      guard !batch.isEmpty else { return }
      let name = held.saved.detail.id
      // Reading all content can take a while. Check the exact verified heads and pending removals
      // again before sending. The server also checks both records under its write lock.
      guard try await look.api.matches(team, in: name),
        try await look.api.matches(project, in: name, project: id),
        try await look.api.rekeys(name).allSatisfy({ $0.projectId != nil && $0.projectId != id }),
        !isOver, !Task.isCancelled, !held.isPaused(id), requests.isCurrent
      else {
        look.retryBackfill = true
        return
      }
      try await look.api.handOver(batch, from: own.id, in: name, project: id)
      guard !isOver else { return }
      progress.delivered(batch)
      held.saved[id].backfill = progress
      guard saveDelivery(held, look) else { return }
      if !progress.isEmpty && batch.count == TeamServer.mostKeys { look.retryBackfill = true }
    } catch {
      // A network failure or a rekey is not evidence against either record.
      look.retryBackfill = true
    }
  }
}

extension TeamServer {
  fileprivate func matches(_ record: TeamRecord, in team: String, project: String? = nil)
    async throws(TeamServerError) -> Bool
  {
    guard let last = record.commits.last else { return false }
    let page = try await chain(team, project: project, from: record.commits.count)
    return page.commits.isEmpty && !page.hasMore && page.head?.seq == last.seq && page.head?.hash == last.hash
  }
}
