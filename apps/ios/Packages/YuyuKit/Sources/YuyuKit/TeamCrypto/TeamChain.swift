import Foundation

/// Enrolled device or recovery identity tracked in chain state.
public struct TeamDevice: Equatable, Hashable, Sendable {
  public let keys: TeamKeys
  public let kind: UInt64
  public let account: Data?
  public let added: UInt64
  public var revoked: Bool

  public init(keys: TeamKeys, kind: UInt64, account: Data?, added: UInt64, revoked: Bool) {
    self.keys = keys
    self.kind = kind
    self.account = account
    self.added = added
    self.revoked = revoked
  }
}

/// Active member record on a team chain (`since` = `join_seq`) or project chain (`grant_team_seq`).
public struct TeamMember: Equatable, Hashable, Sendable {
  public var role: UInt64
  public let since: UInt64
  public let epoch: UInt64

  public init(role: UInt64, since: UInt64, epoch: UInt64) {
    self.role = role
    self.since = since
    self.epoch = epoch
  }
}

/// Composite key identifying a published control object `(type, object_id)`.
public struct TeamObjectKey: Equatable, Hashable, Sendable {
  public let type: UInt64
  public let id: Data

  public init(type: UInt64, id: Data) {
    self.type = type
    self.id = id
  }
}

/// Latest chain-anchored control object publication record (`op 9` or `op 28`).
public struct TeamPublication: Equatable, Hashable, Sendable {
  public let type: UInt64
  public let id: Data
  public var version: UInt64
  public var digest: Data
  public let signer: Data
  public let previous: TeamHead
  public let team: TeamHead

  public init(
    type: UInt64,
    id: Data,
    version: UInt64,
    digest: Data,
    signer: Data,
    previous: TeamHead,
    team: TeamHead
  ) {
    self.type = type
    self.id = id
    self.version = version
    self.digest = digest
    self.signer = signer
    self.previous = previous
    self.team = team
  }
}

/// Immutable value snapshot derived by replaying a team chain or project chain from genesis.
public struct TeamChainState: Equatable, Sendable {
  public let scope: TeamScope
  public let mode: UInt64
  public var recovery: UInt64
  public var owner: Data?
  public var head: TeamHead?
  public var teamHead: TeamHead?
  public var members: [Data: TeamMember]
  public var devices: [Data: TeamDevice]
  public var recovering: Bool
  public var epoch: UInt64
  public var check: Data?
  public var recipients: [Data]
  public var publications: [TeamObjectKey: TeamPublication]

  public init(
    scope: TeamScope,
    mode: UInt64,
    recovery: UInt64 = 0,
    owner: Data? = nil,
    head: TeamHead? = nil,
    teamHead: TeamHead? = nil,
    members: [Data: TeamMember] = [:],
    devices: [Data: TeamDevice] = [:],
    recovering: Bool = false,
    epoch: UInt64 = 0,
    check: Data? = nil,
    recipients: [Data] = [],
    publications: [TeamObjectKey: TeamPublication] = [:]
  ) {
    self.scope = scope
    self.mode = mode
    self.recovery = recovery
    self.owner = owner
    self.head = head
    self.teamHead = teamHead
    self.members = members
    self.devices = devices
    self.recovering = recovering
    self.epoch = epoch
    self.check = check
    self.recipients = recipients
    self.publications = publications
  }
}

/// Operations evaluated against the section 3.9 owner-disabled allowlist.
public enum TeamOwnerDisabledAction: Equatable, Hashable, Sendable {
  /// Any read-only `GET` endpoint (teams, members, projects, repos, invites, devices, objects).
  case read
  /// Writing type 3 team or project resources under original role permissions.
  case writeResource
  /// Read-only audit export (`POST T/audit/export`) under original role permissions.
  case exportAudit
  /// Reduce-only field-10 automatic rotation (section 6.3).
  case autoRekey
  /// Authorized recovery flow (sections 8.1, 8.2, 8.4).
  case recovery
  /// Dedicated disabled-owner transfer path (section 7.3).
  case disabledOwnerTransfer
  /// `PATCH T/members/{a}` (role change, suspend, remove, restore).
  case modifyTeamMember
  /// Invite creation, deletion, confirmation, preview, claim, or decline.
  case manageInvites
  /// `POST T/projects`.
  case createProject
  /// `PUT/DELETE P/members/{a}`.
  case modifyProjectMember
  /// Publishing control objects of types 1, 2, 4, or 5.
  case publishControlObject
  /// `POST T/transfer` or `POST T/dissolve`.
  case normalTransferOrDissolve
  /// Ordinary member device enrollment approval.
  case approveOrdinaryDevice
}

/// Section 3.9 per-operation allowlist when the team owner account is disabled.
public enum TeamOwnerDisabledPolicy {
  public static func isAllowed(_ action: TeamOwnerDisabledAction) -> Bool {
    switch action {
    case .read, .writeResource, .exportAudit, .autoRekey, .recovery, .disabledOwnerTransfer:
      return true
    case .modifyTeamMember, .manageInvites, .createProject, .modifyProjectMember,
      .publishControlObject, .normalTransferOrDissolve, .approveOrdinaryDevice:
      return false
    }
  }
}

/// Team and project chain replay engine implementing sections 3.1 through 3.8 and section 9.
public enum TeamChain {
  public static func initial(scope: TeamScope, mode: UInt64) throws -> TeamChainState {
    try TeamCBOR.check(mode == 1 || mode == 2)
    _ = try TeamSuite.scopeValues(scope)
    return TeamChainState(scope: scope, mode: mode)
  }

  public static func active(
    _ state: TeamChainState, team: TeamChainState, account: Data
  ) -> Bool {
    guard let m = state.members[account], let tm = team.members[account] else { return false }
    return state.scope.project == nil || tm.since <= m.since
  }

  public static func manager(_ team: TeamChainState, account: Data) -> Bool {
    guard let m = team.members[account] else { return false }
    return team.owner == account || m.role == 1
  }

  public static func lead(
    _ state: TeamChainState, team: TeamChainState, account: Data
  ) -> Bool {
    active(state, team: team, account: account) && state.members[account]?.role == 1
  }

  private static func deviceCount(_ state: TeamChainState, account: Data) -> Int {
    state.devices.values.reduce(0) { acc, d in
      acc + (!d.revoked && d.kind <= 2 && d.account == account ? 1 : 0)
    }
  }

  private static func activeRecovery(_ state: TeamChainState, kind: UInt64) -> TeamDevice? {
    state.devices.values.first { $0.kind == kind && !$0.revoked }
  }

  private static func keyUsed(_ state: TeamChainState, keys: TeamKeys) -> Bool {
    if state.devices[TeamSuite.deviceID(keys)] != nil { return true }
    return state.devices.values.contains {
      TeamSuite.constantTimeEqual($0.keys.sign, keys.sign)
        || TeamSuite.constantTimeEqual($0.keys.kem, keys.kem)
    }
  }

  /// Computes the sorted recipient device ID set for the given scope state.
  public static func recipientIDs(_ state: TeamChainState, team: TeamChainState) -> [Data] {
    var ids: [Data] = []
    for d in team.devices.values where !d.revoked {
      let include: Bool
      if d.kind == 5 {
        include = true
      } else if d.kind == 3 {
        include = state.scope.project == nil
      } else if d.kind <= 2, let account = d.account {
        include = active(state, team: team, account: account)
      } else {
        include = false
      }
      if include {
        ids.append(TeamSuite.deviceID(d.keys))
      }
    }
    if let r = activeRecovery(state, kind: 4) {
      ids.append(TeamSuite.deviceID(r.keys))
    }
    ids.sort { TeamSuite.compareUnsigned($0, $1) < 0 }
    return ids
  }

  /// Verifies that field 12 anchors match the exact set of expected project chain heads.
  public static func checkAnchors(
    _ anchors: [TeamAnchor], expected: [Data: TeamHead]
  ) throws {
    try TeamCBOR.check(anchors.count == expected.count, .chainConflict)
    for anchor in anchors {
      try TeamCBOR.check(
        TeamSuite.headMatches(anchor.head, expected[anchor.project]), .chainConflict)
    }
  }

  /// Validates an object ID against section 5.7 rules for the given scope state.
  public static func validObjectID(
    _ state: TeamChainState, type: UInt64, id: Data
  ) -> Bool {
    guard (try? TeamSuite.validateUUIDv4(id)) != nil else { return false }
    if type == 3 { return true }
    guard let project = state.scope.project else {
      return type == 5 && TeamSuite.constantTimeEqual(state.scope.team, id)
    }
    if type == 2 {
      return state.publications.values.allSatisfy {
        $0.type != 2 || TeamSuite.constantTimeEqual($0.id, id)
      }
    }
    return (type == 1 || type == 4 || type == 5) && TeamSuite.constantTimeEqual(project, id)
  }

  private static func matchesPattern(_ commit: TeamCommit, _ codes: [UInt64]) -> Bool {
    commit.ops.count == codes.count && zip(commit.ops, codes).allSatisfy { $0.code == $1 }
  }

  private static func resolveSigner(
    _ before: TeamChainState, team: TeamChainState, commit: TeamCommit
  ) throws -> TeamDevice {
    if before.scope.project == nil && before.head == nil {
      guard commit.ops.count >= 4, case .genesis(_, _, let owner) = commit.ops[0] else {
        throw TeamProtocolError(.invalidCommit)
      }
      for op in commit.ops {
        if case .addDevice(let account, let keys, let kind, _, _) = op,
          kind <= 2,
          let account,
          TeamSuite.constantTimeEqual(account, owner),
          TeamSuite.constantTimeEqual(TeamSuite.deviceID(keys), commit.signer)
        {
          return TeamDevice(keys: keys, kind: kind, account: account, added: 0, revoked: false)
        }
      }
      throw TeamProtocolError(.commitForbidden)
    }
    let device = team.devices[commit.signer] ?? before.devices[commit.signer]
    guard let device, !device.revoked else {
      throw TeamProtocolError(.commitForbidden)
    }
    return device
  }

  private static func checkTransfer(
    before: TeamChainState, commit: TeamCommit, signer: TeamDevice
  ) throws {
    guard matchesPattern(commit, [5, 7, 6, 8]),
      case .transferOwner(let newOwner, let acceptDevice, let acceptSig) = commit.ops[0],
      case .revokeDevice(let revokeTarget, let revokeReason) = commit.ops[1],
      case .addDevice(_, let addKeys, let addKind, let addMethod, _) = commit.ops[2]
    else {
      throw TeamProtocolError(.commitForbidden)
    }
    let signerIsOwner = signer.kind <= 2 && signer.account == before.owner
    try TeamCBOR.check(
      (signer.kind == 3 || signer.kind == 5 || signerIsOwner) && newOwner != before.owner,
      .commitForbidden
    )
    guard let oldRecovery = activeRecovery(before, kind: 3),
      let acceptDev = before.devices[acceptDevice],
      let prevHead = before.head,
      TeamSuite.constantTimeEqual(revokeTarget, TeamSuite.deviceID(oldRecovery.keys)),
      revokeReason == 4,
      addKind == 3,
      addMethod == 5,
      !acceptDev.revoked,
      acceptDev.kind <= 2,
      acceptDev.account == newOwner
    else {
      throw TeamProtocolError(.invalidCommit)
    }
    let body = try TeamCBOR.encode(
      TeamCBOR.fields([
        .bytes(before.scope.instance),
        .bytes(before.scope.team),
        .bytes(newOwner),
        .bytes(revokeTarget),
        .bytes(addKeys.sign),
        .bytes(addKeys.kem),
        .bytes(acceptDevice),
        prevHead.cborValue,
      ])
    )
    try TeamCBOR.check(
      TeamSuite.verify(
        publicKey: acceptDev.keys.sign,
        message: TeamSuite.domainMessage("transfer-accept", body),
        signature: acceptSig
      ),
      .invalidSignature
    )
  }

  private static func checkSpecial(
    before: TeamChainState, team: TeamChainState, commit: TeamCommit, signer: TeamDevice, empty: Bool
  ) throws {
    if before.scope.project == nil {
      if commit.ops.contains(where: { $0.code == 5 }) {
        try checkTransfer(before: before, commit: commit, signer: signer)
        return
      }
      if signer.kind == 3 {
        let added = commit.ops.contains {
          if case .addDevice(_, _, let kind, _, _) = $0 { return kind <= 2 }
          return false
        }
        let revokedMemberDevice = commit.ops.contains {
          if case .revokeDevice(let target, _) = $0 {
            return (before.devices[target]?.kind ?? 3) <= 2
          }
          return false
        }
        let replacedKind3 = commit.ops.contains {
          if case .addDevice(_, _, let kind, _, _) = $0 { return kind == 3 }
          return false
        }
        try TeamCBOR.check(replacedKind3 && (!revokedMemberDevice || added), .invalidCommit)
        if added {
          for (id, old) in before.devices
          where !old.revoked && old.account == before.owner && old.kind <= 2 {
            let revoked = commit.ops.contains {
              if case .revokeDevice(let target, _) = $0 { return target == id }
              return false
            }
            try TeamCBOR.check(revoked, .invalidCommit)
          }
        }
        try TeamCBOR.check(commit.ops.last?.code == 8, .invalidCommit)
      }
      if signer.kind == 5 {
        try TeamCBOR.check(
          matchesPattern(commit, [8]) || matchesPattern(commit, [7, 6, 8]), .commitForbidden)
      }
      return
    }

    try TeamCBOR.check(signer.kind != 3, .commitForbidden)
    if signer.kind == 4 && !empty {
      let isCustodianLead = signer.account.map { lead(before, team: team, account: $0) } ?? false
      try TeamCBOR.check(
        isCustodianLead && (matchesPattern(commit, [27]) || matchesPattern(commit, [25, 24, 27])),
        .commitForbidden
      )
    }
  }

  /// Validates an empty-project recovery commit. Only an all-op-23 cleanup batch may defer
  /// departed-member checks and rotation; the terminal batch proceeds through normal validation.
  private static func emptyRecovery(
    before: TeamChainState,
    next: inout TeamChainState,
    team: TeamChainState,
    commit: TeamCommit,
    signer: TeamDevice,
    empty: Bool
  ) throws -> Bool {
    let expectedKind: UInt64 = team.recovery == 1 ? 4 : 5
    try TeamCBOR.check(
      empty && signer.kind == expectedKind && commit.events.isEmpty, .commitForbidden)
    let hasBackup = activeRecovery(before, kind: 4) != nil
    let tail = hasBackup ? 3 : 2
    if commit.ops.last?.code == 23 {
      try TeamCBOR.check(before.members.count + tail > TeamCommit.maxOperations, .invalidCommit)
      for op in commit.ops {
        guard case .projectRevoke(let target, _) = op,
          next.members.removeValue(forKey: target) != nil
        else {
          throw TeamProtocolError(.invalidCommit)
        }
      }
      next.recovering = true
      return true
    }
    try TeamCBOR.check(!commit.ops.contains { $0.code == 24 }, .commitForbidden)
    let count = commit.ops.count
    try TeamCBOR.check(
      count == before.members.count + tail
        && commit.ops.dropLast(tail).allSatisfy { $0.code == 23 }
        && commit.ops[count - tail].code == 22
        && (!hasBackup || commit.ops[count - 2].code == 25)
        && commit.ops[count - 1].code == 27,
      .invalidCommit
    )
    next.recovering = false
    return false
  }

  /// Applies a signed commit to a verified state snapshot, returning the next snapshot.
  /// For project chains, `team` must be the verified team snapshot referenced by field 9.
  public static func apply(
    _ before: TeamChainState, record: TeamSigned, team: TeamChainState? = nil
  ) throws -> TeamChainState {
    let c = try TeamCommit.parse(record.body)
    let isProject = before.scope.project != nil

    let seqValid: Bool
    if let head = before.head {
      seqValid =
        head.seq < TeamCBOR.maxUint && c.seq == head.seq + 1
        && c.previous.map { TeamSuite.constantTimeEqual(head.hash, $0) } == true
    } else {
      seqValid = c.seq == 0
    }
    try TeamCBOR.check(TeamSuite.sameScope(before.scope, c.scope) && seqValid, .chainConflict)

    let t: TeamChainState
    if isProject {
      guard let teamRef = team,
        teamRef.scope.project == nil,
        TeamSuite.constantTimeEqual(teamRef.scope.team, before.scope.team),
        TeamSuite.constantTimeEqual(teamRef.scope.instance, before.scope.instance),
        let refHead = c.teamHead,
        TeamSuite.headMatches(refHead, teamRef.head),
        before.teamHead == nil || refHead.seq >= before.teamHead!.seq
      else {
        throw TeamProtocolError(.chainConflict)
      }
      t = teamRef
    } else {
      t = before
    }

    let d = try resolveSigner(before, team: t, commit: c)
    try TeamCBOR.check(
      TeamSuite.verify(
        publicKey: d.keys.sign,
        message: TeamSuite.domainMessage("commit", record.body),
        signature: record.signature
      ),
      .invalidSignature
    )

    var next = before
    next.teamHead = c.teamHead

    let auto = !c.events.isEmpty
    let user = d.kind <= 2
    let isOwner = user && d.account == t.owner
    let isAdmin = user && (d.account.map { manager(t, account: $0) } ?? false)
    let isLead = user && (d.account.map { lead(before, team: t, account: $0) } ?? false)

    let activeAccounts = before.members.keys.filter { active(before, team: t, account: $0) }
    let empty = activeAccounts.isEmpty
    let leaderless = !activeAccounts.contains { lead(before, team: t, account: $0) }
    let since = c.teamHead?.seq ?? c.seq

    var rotate = false
    var rotated = false

    if auto {
      let signerActive = d.account.map { active(before, team: t, account: $0) } ?? false
      try TeamCBOR.check(user && signerActive, .commitForbidden)
    }

    if c.seq == 0 {
      if isProject {
        guard case .projectGenesis(let creator) = c.ops[0],
          isAdmin,
          creator == d.account,
          matchesPattern(c, [21, 27]) || matchesPattern(c, [21, 24, 27])
        else {
          throw TeamProtocolError(.invalidCommit)
        }
      } else {
        guard case .genesis(let mode, let rec, let owner) = c.ops[0],
          mode == next.mode,
          !(mode == 1 && rec == 2),
          c.ops.count == Int(3 + rec),
          c.ops.last?.code == 8
        else {
          throw TeamProtocolError(.invalidCommit)
        }
        for op in c.ops[1..<(c.ops.count - 1)] {
          guard case .addDevice(_, _, _, let method, _) = op, method == 0 else {
            throw TeamProtocolError(.invalidCommit)
          }
        }
        next.owner = owner
        next.recovery = rec
      }
    } else if isProject && c.seq == 1 {
      guard c.ops.count == 1, case .publishProjectControl(let type, _, _, _) = c.ops[0], type == 1
      else {
        throw TeamProtocolError(.invalidCommit)
      }
    }

    if isProject && c.seq > 1 && (before.recovering || (empty && (d.kind == 4 || d.kind == 5))) {
      if try emptyRecovery(before: before, next: &next, team: t, commit: c, signer: d, empty: empty) {
        next.head = TeamHead(seq: c.seq, hash: TeamSuite.commitHash(record.body))
        return next
      }
    }

    try checkSpecial(before: before, team: t, commit: c, signer: d, empty: empty)

    for (index, op) in c.ops.enumerated() {
      if auto {
        try TeamCBOR.check([3, 7, 8, 23, 25, 27].contains(op.code), .invalidCommit)
      }
      if c.seq == 0 {
        try TeamCBOR.check([1, 6, 8, 21, 24, 27].contains(op.code), .invalidCommit)
      }

      switch op {
      case .genesis(_, _, let owner):
        try TeamCBOR.check(c.seq == 0 && index == 0, .invalidCommit)
        next.members[owner] = TeamMember(role: 1, since: since, epoch: 1)
        rotate = true

      case .projectGenesis(let creator):
        try TeamCBOR.check(c.seq == 0 && index == 0, .invalidCommit)
        next.members[creator] = TeamMember(role: 1, since: since, epoch: 1)
        rotate = true

      case .memberJoin(let account):
        try TeamCBOR.check(isAdmin && next.members[account] == nil, .commitForbidden)
        next.members[account] = TeamMember(role: 2, since: since, epoch: before.epoch + 1)
        rotate = true

      case .memberRemove(let account, _):
        let allowed =
          isOwner || (isAdmin && before.members[account]?.role == 2) || auto
        try TeamCBOR.check(
          next.members[account] != nil && account != before.owner && allowed, .commitForbidden)
        next.members.removeValue(forKey: account)
        rotate = true

      case .memberRole(let account, let role):
        guard isOwner, var member = next.members[account], account != before.owner,
          member.role != role
        else {
          throw TeamProtocolError(.commitForbidden)
        }
        member.role = role
        next.members[account] = member
        if role == 2 { rotate = true }

      case .transferOwner(let newOwner, _, _):
        guard var targetMember = next.members[newOwner],
          let oldOwner = before.owner,
          var oldOwnerMember = next.members[oldOwner]
        else {
          throw TeamProtocolError(.invalidCommit)
        }
        oldOwnerMember.role = 2
        next.members[oldOwner] = oldOwnerMember
        targetMember.role = 1
        next.members[newOwner] = targetMember
        next.owner = newOwner
        rotate = true

      case .addDevice(let account, let keys, let kind, let method, _):
        try TeamCBOR.check(!keyUsed(next, keys: keys), .invalidCommit)
        if kind <= 2 {
          guard let account, next.members[account] != nil,
            deviceCount(next, account: account) < 20
          else {
            throw TeamProtocolError(.invalidCommit)
          }
          if c.seq == 0 {
            try TeamCBOR.check(
              method == 0 && account == next.owner
                && TeamSuite.constantTimeEqual(TeamSuite.deviceID(keys), c.signer),
              .invalidCommit
            )
          } else if deviceCount(before, account: account) > 0 && user {
            try TeamCBOR.check(
              d.account == account && (method == 1 || method == 2), .commitForbidden)
          } else if account == before.owner {
            try TeamCBOR.check(d.kind == 3 && method == 5, .commitForbidden)
          } else {
            try TeamCBOR.check(
              isAdmin && (method == 4 || (before.members[account] == nil && method == 3)),
              .commitForbidden
            )
          }
        } else {
          try TeamCBOR.check(activeRecovery(next, kind: kind) == nil, .invalidCommit)
          if c.seq == 0 {
            try TeamCBOR.check(method == 0, .invalidCommit)
          } else {
            let canReplaceTeam = isOwner || d.kind == 3 || (d.kind == 5 && c.ops[0].code == 5)
            try TeamCBOR.check(
              method == 5 && (kind == 3 ? canReplaceTeam : d.kind == 5), .commitForbidden)
          }
        }
        next.devices[TeamSuite.deviceID(keys)] = TeamDevice(
          keys: keys, kind: kind, account: account, added: c.seq, revoked: false)

      case .revokeDevice(let deviceID, _):
        guard var target = before.devices[deviceID], next.devices[deviceID]?.revoked == false else {
          throw TeamProtocolError(.invalidCommit)
        }
        let allowed: Bool
        if auto {
          allowed = target.kind <= 2 && target.account != before.owner
        } else if target.kind == 3 {
          allowed = isOwner || d.kind == 3 || (d.kind == 5 && c.ops[0].code == 5)
        } else if target.kind == 5 {
          allowed = d.kind == 5
        } else if user {
          let targetAccount = target.account
          let targetIsOrdinaryMember =
            targetAccount.flatMap { before.members[$0]?.role } == 2
          allowed = d.account == targetAccount || isOwner || (isAdmin && targetIsOrdinaryMember)
        } else {
          allowed = d.kind == 3 && target.account == before.owner
        }
        try TeamCBOR.check(allowed, .commitForbidden)
        target.revoked = true
        next.devices[deviceID] = target
        rotate = true

      case .projectGrant(let account, let role):
        guard let teamMember = t.members[account] else {
          throw TeamProtocolError(.invalidCommit)
        }
        let existing = next.members[account]
        if let existing {
          try TeamCBOR.check(teamMember.since <= existing.since && existing.role != role, .invalidCommit)
        }
        let canAppoint =
          leaderless && role == 1
          && ((isOwner && existing != nil) || d.kind == 5
            || (d.kind == 4 && empty && t.recovery == 1))
        try TeamCBOR.check(isLead || canAppoint, .commitForbidden)
        next.members[account] = TeamMember(
          role: role,
          since: existing?.since ?? since,
          epoch: existing?.epoch ?? (before.epoch + 1)
        )
        if existing == nil || role == 2 { rotate = true }

      case .projectRevoke(let account, _):
        let canRemove =
          auto || (isLead && account != d.account)
          || ((d.kind == 5 || (d.kind == 4 && empty)) && !active(before, team: t, account: account))
        try TeamCBOR.check(next.members[account] != nil && canRemove, .commitForbidden)
        next.members.removeValue(forKey: account)
        rotate = true

      case .addProjectRecovery(let keys, let custodian):
        try TeamCBOR.check(
          activeRecovery(next, kind: 4) == nil && !keyUsed(next, keys: keys)
            && !keyUsed(t, keys: keys),
          .invalidCommit
        )
        try TeamCBOR.check(
          (isLead || c.seq == 0 || d.kind == 4) && d.account == custodian, .commitForbidden)
        next.devices[TeamSuite.deviceID(keys)] = TeamDevice(
          keys: keys, kind: 4, account: custodian, added: c.seq, revoked: false)
        rotate = true

      case .revokeProjectRecovery(let deviceID):
        guard var old = before.devices[deviceID], next.devices[deviceID]?.revoked == false else {
          throw TeamProtocolError(.invalidCommit)
        }
        let oldAccount = old.account
        let custodianWasLead = oldAccount.map { lead(before, team: t, account: $0) } ?? false
        if auto {
          let removedInSameCommit =
            oldAccount.map { acc in
              c.ops.contains {
                if case .projectRevoke(let target, _) = $0 { return target == acc }
                return false
              }
            } ?? false
          try TeamCBOR.check(!custodianWasLead || removedInSameCommit, .commitForbidden)
        } else if d.kind == 5 {
          try TeamCBOR.check(!custodianWasLead, .commitForbidden)
        } else {
          try TeamCBOR.check(d.kind == 4 || isLead, .commitForbidden)
        }
        old.revoked = true
        next.devices[deviceID] = old
        rotate = true

      case .rotateTeamKey(let epoch, let check, let recipients),
        .rotateProjectKey(let epoch, let check, let recipients):
        try TeamCBOR.check(index == c.ops.count - 1, .invalidCommit)
        try TeamCBOR.check(
          before.epoch < TeamCBOR.maxUint && epoch == before.epoch + 1, .staleEpoch)
        if isProject && user && c.seq > 0 {
          let signerActive = d.account.map { active(before, team: t, account: $0) } ?? false
          try TeamCBOR.check(signerActive, .commitForbidden)
        }
        let ids = recipientIDs(next, team: isProject ? t : next)
        let computed = try TeamSuite.recipientsHash(ids)
        try TeamCBOR.check(TeamSuite.constantTimeEqual(computed, recipients), .invalidRecipients)
        next.recipients = ids
        next.epoch = epoch
        next.check = check
        rotated = true

      case .publishTeamControl(let type, let id, let version, let digest),
        .publishProjectControl(let type, let id, let version, let digest):
        try TeamCBOR.check(c.seq > 0 && (isProject ? isLead : isAdmin), .commitForbidden)
        try TeamCBOR.check(
          c.ops.last?.code != (isProject ? 27 : 8) && validObjectID(next, type: type, id: id),
          .invalidCommit
        )
        let key = TeamObjectKey(type: type, id: id)
        let previousVersion = next.publications[key]?.version ?? 0
        try TeamCBOR.check(
          previousVersion < TeamCBOR.maxUint && version == previousVersion + 1, .invalidCommit)
        guard let prevHead = before.head else {
          throw TeamProtocolError(.invalidCommit)
        }
        next.publications[key] = TeamPublication(
          type: type,
          id: id,
          version: version,
          digest: digest,
          signer: c.signer,
          previous: prevHead,
          team: c.teamHead ?? prevHead
        )
      }
    }

    if isProject {
      for account in next.members.keys {
        try TeamCBOR.check(active(next, team: t, account: account), .invalidCommit)
      }
      let hasLead = next.members.keys.contains { lead(next, team: t, account: $0) }
      try TeamCBOR.check(auto || next.members.isEmpty || hasLead, .invalidCommit)
      if let rec = activeRecovery(next, kind: 4) {
        let custodianIsLead = rec.account.map { lead(next, team: t, account: $0) } ?? false
        try TeamCBOR.check(custodianIsLead, .invalidCommit)
      }
      if before.recipients.contains(where: { t.devices[$0]?.revoked == true }) {
        rotate = true
      }
    } else {
      let ownerActive = next.owner.flatMap { next.members[$0] } != nil
      let hasKind3 = activeRecovery(next, kind: 3) != nil
      let hasKind5 = activeRecovery(next, kind: 5) != nil
      try TeamCBOR.check(
        ownerActive && hasKind3 && (hasKind5 == (next.recovery == 2)), .invalidCommit)
      for dev in next.devices.values where dev.kind <= 2 && !dev.revoked {
        let memberActive = dev.account.flatMap { next.members[$0] } != nil
        try TeamCBOR.check(memberActive, .invalidCommit)
      }
    }

    try TeamCBOR.check(!rotate || rotated, .staleEpoch)
    next.head = TeamHead(seq: c.seq, hash: TeamSuite.commitHash(record.body))
    return next
  }

  /// Applies a commit and verifies its server receipt (section 3.7 step 6 & section 9).
  public static func receive(
    _ before: TeamChainState,
    record: TeamSigned,
    receipt: Data,
    publicKeys: [Data],
    team: TeamChainState? = nil
  ) throws -> TeamChainState {
    let next = try apply(before, record: record, team: team)
    guard let head = next.head else {
      throw TeamProtocolError(.invalidReceipt)
    }
    try TeamSuite.verifyReceipt(
      scope: next.scope, head: head, signature: receipt, publicKeys: publicKeys)
    return next
  }

  /// Validates a restore-replay candidate commit under section 9 maintenance-mode rules.
  public static func replay(
    maintenance: Bool,
    state: TeamChainState?,
    record: TeamSigned,
    receipt: Data,
    publicKeys: [Data],
    storedHash: Data? = nil,
    team: TeamChainState? = nil
  ) throws -> TeamChainState {
    guard maintenance, let state, let currentHead = state.head else {
      throw TeamProtocolError(.commitForbidden)
    }
    let commit = try TeamCommit.parse(record.body)
    try TeamCBOR.check(TeamSuite.sameScope(state.scope, commit.scope), .invalidFormat)
    let hash = TeamSuite.commitHash(record.body)
    try TeamSuite.verifyReceipt(
      scope: state.scope,
      head: TeamHead(seq: commit.seq, hash: hash),
      signature: receipt,
      publicKeys: publicKeys
    )
    if let storedHash {
      try TeamCBOR.check(
        TeamSuite.constantTimeEqual(storedHash, hash) && commit.seq <= currentHead.seq,
        .chainConflict
      )
      return state
    }
    return try apply(state, record: record, team: team)
  }

  /// Verifies that an envelope map covers the exact current recipient set with 80-byte envelopes.
  public static func checkEnvelopes(
    _ state: TeamChainState, envelopes: [Data: Data]
  ) throws {
    try TeamCBOR.check(state.recipients.count == envelopes.count, .invalidRecipients)
    for id in state.recipients {
      try TeamCBOR.check(envelopes[id]?.count == 80, .invalidRecipients)
    }
  }
}
