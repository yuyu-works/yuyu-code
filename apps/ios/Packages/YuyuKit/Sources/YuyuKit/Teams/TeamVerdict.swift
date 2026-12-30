import Foundation

/// What a team's record says of this phone's request, and whether it is to be believed.
///
/// The server hands out the record and could have written another one, so it takes something that did not come from
/// the server: the entry that an invite named, the answer to the code this phone showed, or digits that the user
/// compared.
enum TeamVerdict: Equatable {
  struct Signer: Equatable {
    var device: String
    var keys: TeamKeys
  }

  /// Nobody let this phone in so far.
  case none
  /// It was let in and taken out again.
  case revoked
  /// A device says that it scanned this phone. Whether it answered the code is still to be looked up.
  case scanned(by: Signer)
  /// It is let in as soon as the user says that the digits are the same.
  case unconfirmed
  /// It is let in as soon as the user says that this is the team they meant.
  case unreviewed(TeamFacts)
  case good
  case refused(TeamErrorReason)
  /// The team is not what the user was told before they joined.
  case changed(from: TeamRecovery, to: TeamRecovery)
}

extension TeamRecord {
  func verdict(
    on request: TeamVault.Request, of account: Data, invite: TeamVault.Invite?
  ) -> TeamVerdict {
    guard let device = state.devices[request.device.id] else { return .none }
    if device.revoked { return .revoked }
    if let anchor = invite?.anchor, !has(anchor) { return .refused(.chainConflict) }
    guard device.account == account, device.kind == UInt64(TeamDeviceKind.phone.rawValue),
      let (entry, method) = addition(of: request.device.id), let id = Int(exactly: entry.commit.seq),
      let signer = states[id].devices[entry.commit.signer]
    else { return .refused(.invalidSignature) }
    if method == 1 {
      return .scanned(by: TeamVerdict.Signer(device: TeamIDs.text(entry.commit.signer), keys: signer.keys))
    }
    // A retry can retain the anchor for checking the record without proving the link in this request.
    let isByInvite = method == 3
    if isByInvite && (!request.isByInvite || invite?.anchor == nil) { return .refused(.invalidSignature) }
    if let check = request.check {
      guard check.device == TeamIDs.text(entry.commit.signer),
        TeamSuite.constantTimeEqual(check.keys.sign, signer.keys.sign)
      else { return .refused(.invalidSignature) }
      guard isByInvite || check.isConfirmed else { return .unconfirmed }
    } else if !isByInvite {
      return .refused(.invalidSignature)
    }
    // A device of the account's own says enough about the team, and so does what an invite named.
    guard method == 4, invite?.anchor == nil else { return .good }
    if let before = invite?.preview, before != recovery { return .changed(from: before, to: recovery) }
    let facts = facts(approver: signer, wasPreviewed: invite?.preview != nil)
    return request.reviewed == facts ? .good : .unreviewed(facts)
  }

  /// Whether the entry that an invite names is in here.
  func has(_ anchor: TeamVault.Invite.Anchor) -> Bool {
    let named = verified.first { $0.commit.seq == anchor.seq }
    return named.map { TeamSuite.constantTimeEqual($0.hash, anchor.hash) } ?? false
  }

  /// Who can open the team's content besides its members' devices.
  var recovery: TeamRecovery {
    let company = state.devices.values.first { $0.kind == 5 && !$0.revoked }
    return TeamRecovery(
      isByCompany: state.recovery == 2, fingerprint: company.map { TeamIdentity.fingerprint($0.keys) })
  }

  private func facts(approver: TeamDevice, wasPreviewed: Bool) -> TeamFacts {
    TeamFacts(
      owner: state.owner.map(TeamIDs.text) ?? "", approver: approver.account.map(TeamIDs.text) ?? "",
      recovery: recovery, wasPreviewed: wasPreviewed)
  }
}
