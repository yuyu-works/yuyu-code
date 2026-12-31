import CryptoKit
import Foundation

/// A commit that this phone signed and that passed the check everybody else will make of it.
struct TeamDraft: Sendable {
  let signed: TeamSigned
  /// How things stand once it is in the record.
  let state: TeamChainState
  /// The new key for each device that gets it. Empty when the commit brings none.
  let keys: [TeamSealedKey]
}

/// A key of a team or a project, sealed to one device.
struct TeamSealedKey: Sendable {
  let epoch: UInt64
  let device: Data
  let envelope: Data
}

extension TeamRecord {
  /// Signs what comes next in the record.
  ///
  /// - Parameters:
  ///   - ops: what it does, without the new key.
  ///   - rotates: whether everybody who is in it afterwards gets a new key.
  ///   - team: how the team stands that a project's commit refers to.
  ///   - events: what the server asked for and this sees to.
  ///   - anchors: where the projects stand when somebody or a device leaves the team.
  func draft(
    _ ops: [TeamOperation], rotates: Bool, by device: TeamVault.Device, at date: Date, team: TeamChainState? = nil,
    events: [Data] = [], anchors: [TeamAnchor] = []
  ) throws -> TeamDraft {
    guard let head = state.head else { throw TeamProtocolError(.chainConflict) }
    let (scope, epoch) = (state.scope, state.epoch + 1)
    var (ops, key, check) = (ops, Data(), Data())
    defer { TeamSuite.zeroize(&key) }
    if rotates {
      key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
      check = try TeamSuite.keyCheck(scope: scope, epoch: epoch, key: key)
      let after = state.after(ops, since: team?.head?.seq ?? head.seq + 1)
      let recipients = try TeamSuite.recipientsHash(TeamChain.recipientIDs(after, team: team ?? after))
      ops.append(
        scope.project == nil
          ? .rotateTeamKey(epoch: epoch, check: check, recipients: recipients)
          : .rotateProjectKey(epoch: epoch, check: check, recipients: recipients))
    }
    let commit = TeamCommit(
      instance: scope.instance, team: scope.team, project: scope.project, seq: head.seq + 1, previous: head.hash,
      signer: device.id, ops: ops, teamHead: team?.head,
      events: events.sorted { TeamSuite.compareUnsigned($0, $1) < 0 },
      time: UInt64(max(date.timeIntervalSince1970, 0)),
      anchors: anchors.sorted { TeamSuite.compareUnsigned($0.project, $1.project) < 0 })
    let signed = try TeamSuite.signBody(domain: .commit, value: commit.cborValue, seed: device.sign.bytes)
    let next = try TeamChain.apply(state, record: signed, team: team)
    let keys = try (rotates ? next.recipients : []).map { id in
      // Only the recovery key of a project is in the project's own record.
      guard let recipient = (team ?? next).devices[id] ?? next.devices[id] else {
        throw TeamProtocolError(.invalidRecipients)
      }
      let context = TeamEnvelopeContext(scope: scope, epoch: epoch, recipient: id, check: check)
      return TeamSealedKey(
        epoch: epoch, device: id,
        envelope: try TeamEnvelope.seal(context, recipientPublicKey: recipient.keys.kem, key: key))
    }
    return TeamDraft(signed: signed, state: next, keys: keys)
  }

  /// Seals the keys that are here to a device of somebody who may have them, the newest first: that is the one it
  /// can start with.
  ///
  /// - Parameter first: the epoch from which on they may.
  func seal(_ keys: [UInt64: TeamSecret], to device: TeamKeys, from first: UInt64) throws -> [TeamSealedKey] {
    guard first <= state.epoch else { return [] }
    return try seal(keys, to: device, epochs: (first...state.epoch).reversed())
  }

  func seal(_ keys: [UInt64: TeamSecret], to device: TeamKeys, epochs: some Sequence<UInt64>) throws -> [TeamSealedKey]
  {
    let id = TeamSuite.deviceID(device)
    return try epochs.compactMap { epoch in
      guard let key = keys[epoch], let check = keyChecks[epoch] else { return nil }
      let context = TeamEnvelopeContext(scope: state.scope, epoch: epoch, recipient: id, check: check)
      return TeamSealedKey(
        epoch: epoch, device: id,
        envelope: try TeamEnvelope.seal(context, recipientPublicKey: device.kem, key: key.bytes))
    }
  }
}

extension TeamChainState {
  /// The first key that a device's account may have here, nil when it is not in here any more or not yet.
  func firstKey(for device: TeamDevice, team: TeamChainState) -> UInt64? {
    guard let person = device.account, TeamChain.active(self, team: team, account: person) else { return nil }
    return members[person]?.epoch
  }

  /// Who is in it afterwards and with what, which tells who gets the next key. `TeamChain.apply` has the last word on
  /// whether any of this may be done.
  fileprivate func after(_ ops: [TeamOperation], since: UInt64) -> TeamChainState {
    var after = self
    for op in ops {
      switch op {
      case .memberJoin(let account): after.members[account] = TeamMember(role: 2, since: since, epoch: epoch + 1)
      case .projectGrant(let account, let role):
        let before = members[account]
        after.members[account] = TeamMember(
          role: role, since: before?.since ?? since, epoch: before?.epoch ?? epoch + 1)
      case .memberRemove(let account, _), .projectRevoke(let account, _): after.members[account] = nil
      case .addDevice(let account, let keys, let kind, _, _):
        after.devices[TeamSuite.deviceID(keys)] = TeamDevice(
          keys: keys, kind: kind, account: account, added: since, revoked: false)
      case .revokeDevice(let id, _), .revokeProjectRecovery(let id): after.devices[id]?.revoked = true
      default: break
      }
    }
    return after
  }
}
