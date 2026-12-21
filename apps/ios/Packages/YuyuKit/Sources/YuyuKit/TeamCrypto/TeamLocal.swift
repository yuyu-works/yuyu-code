import Foundation

/// Verified historical commit paired with its commit hash and signing account (at signing time).
public struct TeamVerifiedCommit: Equatable, Sendable {
  public let commit: TeamCommit
  public let hash: Data
  public let account: Data?

  public init(commit: TeamCommit, hash: Data, account: Data? = nil) {
    self.commit = commit
    self.hash = hash
    self.account = account
  }
}

/// Deterministic local publication-effectiveness result computed from verified team and project chains.
public struct TeamEffectiveResult: Equatable, Sendable {
  public let marked: Set<UInt64>
  public let unconfirmed: Set<Data>
  public let blocked: Set<Data>
  public let review: Set<Data>
  public let versions: [TeamObjectKey: [UInt64]]
  public let latest: [TeamObjectKey: UInt64]
  public let recovering: Bool
  public var pauseWrites: Bool { !blocked.isEmpty || recovering }
}

/// Monotonicity anchor for an observed object version and its referenced chain heads.
public struct TeamVersionPoint: Equatable, Sendable {
  public let version: UInt64
  public let team: TeamHead
  public let project: TeamHead?

  public init(version: UInt64, team: TeamHead, project: TeamHead? = nil) {
    self.version = version
    self.team = team
    self.project = project
  }
}

/// Recovery mode and optional company fingerprint shown during unanchored method-4 preview.
public struct TeamPreviewSummary: Equatable, Sendable {
  public let recovery: UInt64
  public let fingerprint: String?

  public init(recovery: UInt64, fingerprint: String? = nil) {
    self.recovery = recovery
    self.fingerprint = fingerprint
  }
}

/// Client-side local effectiveness, withdrawal union, version monotonicity, and preview checks.
public enum TeamLocal {
  private struct RevocationRule {
    let seq: UInt64
    let limit: UInt64?
  }

  private struct RevocationKey: Hashable {
    let code: UInt64
    let target: Data
  }

  /// Recomputes locally marked project commits, unconfirmed/blocked members, and effective
  /// control-object versions from verified project and team histories (sections 3.7 and 5.4).
  public static func effective(
    project: [TeamVerifiedCommit], team: [TeamVerifiedCommit]
  ) throws -> TeamEffectiveResult {
    guard let projectID = project.first?.commit.project else {
      throw TeamProtocolError(.chainConflict)
    }

    var revoked: [RevocationKey: [RevocationRule]] = [:]
    for (index, entry) in team.enumerated() {
      let r = entry.commit
      guard r.seq == UInt64(index),
        r.project == nil,
        TeamSuite.constantTimeEqual(r.team, project[0].commit.team),
        TeamSuite.constantTimeEqual(r.instance, project[0].commit.instance)
      else {
        throw TeamProtocolError(.chainConflict)
      }
      let anchor = r.anchors.first { TeamSuite.constantTimeEqual($0.project, projectID) }
      if let anchor {
        guard anchor.head.seq < UInt64(project.count) else {
          throw TeamProtocolError(.syncRequired)
        }
        let row = project[Int(anchor.head.seq)]
        try TeamCBOR.check(
          TeamSuite.constantTimeEqual(anchor.head.hash, row.hash), .chainConflict)
      }
      for op in r.ops {
        switch op {
        case .memberRemove(let target, _):
          let key = RevocationKey(code: 3, target: target)
          revoked[key, default: []].append(RevocationRule(seq: r.seq, limit: anchor?.head.seq))
        case .revokeDevice(let target, _):
          let key = RevocationKey(code: 7, target: target)
          revoked[key, default: []].append(RevocationRule(seq: r.seq, limit: anchor?.head.seq))
        default:
          break
        }
      }
    }

    var members = Set<Data>()
    var unconfirmed = Set<Data>()
    var blocked = Set<Data>()
    var marked = Set<UInt64>()
    var review = Set<Data>()
    var versions: [TeamObjectKey: [UInt64]] = [:]
    var latest: [TeamObjectKey: UInt64] = [:]

    for (index, entry) in project.enumerated() {
      let c = entry.commit
      guard c.seq == UInt64(index),
        let cid = c.project,
        TeamSuite.constantTimeEqual(cid, projectID),
        let teamHead = c.teamHead
      else {
        throw TeamProtocolError(.chainConflict)
      }
      let ref = teamHead.seq
      guard ref < UInt64(team.count) else {
        throw TeamProtocolError(.syncRequired)
      }
      let refRow = team[Int(ref)]
      try TeamCBOR.check(
        TeamSuite.constantTimeEqual(refRow.hash, teamHead.hash), .chainConflict)
      func affected(_ code: UInt64, _ target: Data) -> Bool {
        guard let rules = revoked[RevocationKey(code: code, target: target)] else { return false }
        return rules.contains { rule in
          guard rule.seq > ref else { return false }
          if let limit = rule.limit {
            return c.seq > limit
          }
          return true
        }
      }

      let bad =
        affected(7, c.signer)
        || (entry.account.map { affected(3, $0) || unconfirmed.contains($0) } ?? false)
      if bad {
        marked.insert(UInt64(index))
      }

      for op in c.ops {
        switch op {
        case .publishProjectControl(let type, let target, let version, _):
          let key = TeamObjectKey(type: type, id: target)
          latest[key] = version
          if !bad {
            versions[key] = [version]
          } else if type == 5 {
            versions[key, default: []].append(version)
          }
        case .projectRevoke(let target, _):
          members.remove(target)
          blocked.remove(target)
          unconfirmed.remove(target)
          if bad { review.insert(target) }
        case .projectGenesis(let target):
          members.insert(target)
        case .projectGrant(let target, let role):
          if role == 1 {
            if bad || blocked.contains(target) {
              unconfirmed.insert(target)
            }
          } else {
            unconfirmed.remove(target)
            if bad {
              if members.contains(target) {
                review.insert(target)
              } else {
                blocked.insert(target)
              }
            }
          }
          members.insert(target)
        default:
          break
        }
      }
    }

    // In a verified history only an intermediate recovery batch ends in op 23.
    let recovering = project.last?.commit.ops.last?.code == 23
    return TeamEffectiveResult(
      marked: marked,
      unconfirmed: unconfirmed,
      blocked: blocked,
      review: review,
      versions: versions,
      latest: latest,
      recovering: recovering
    )
  }

  /// Returns the deduplicated list of versions the caller must fetch and verify (including `latest`).
  public static func requiredVersions(selected: [UInt64], latest: UInt64) -> [UInt64] {
    var seen = Set<UInt64>()
    var out: [UInt64] = []
    for version in [latest] + selected {
      if seen.insert(version).inserted {
        out.append(version)
      }
    }
    return out
  }

  private struct WithdrawalEntryKey: Hashable {
    let resourceID: Data
    let scopeKind: UInt64
    let version: UInt64
  }

  /// Computes the strict union of type-5 withdrawal entries across selected versions (section 5.4).
  /// Action 2 (stop running) dominates action 1 (forbid new starts).
  public static func mergeWithdrawals(
    selected: [UInt64], rows: [UInt64: [TeamCBORValue]]
  ) throws -> [[TeamCBORValue]] {
    var order: [WithdrawalEntryKey] = []
    var union: [WithdrawalEntryKey: [TeamCBORValue]] = [:]
    for version in selected {
      guard let entries = rows[version] else {
        throw TeamProtocolError(.invalidObject)
      }
      for item in entries {
        let row = try TeamCBOR.list(item, min: 5, max: 5)
        let resourceID = try TeamCBOR.bytes(row[0], size: 16)
        let scopeKind = try TeamCBOR.uint(row[1], min: 1, max: 2)
        let resourceVersion = try TeamCBOR.uint(row[2], min: 1)
        _ = try TeamCBOR.uint(row[3], min: 1, max: 4)
        let action = try TeamCBOR.uint(row[4], min: 1, max: 2)
        let key = WithdrawalEntryKey(
          resourceID: resourceID, scopeKind: scopeKind, version: resourceVersion)
        if union[key] == nil {
          order.append(key)
          union[key] = row
        } else if action == 2 {
          union[key] = row
        }
      }
    }
    return order.compactMap { union[$0] }
  }

  /// Verifies that a higher or equal object version does not reference an older chain head.
  public static func checkVersion(
    before: TeamVersionPoint, after: TeamVersionPoint
  ) throws {
    func ordered(_ a: TeamHead, _ b: TeamHead) -> Bool {
      a.seq < b.seq || TeamSuite.headMatches(a, b)
    }
    let projectValid: Bool
    if let beforeProject = before.project {
      projectValid = after.project.map { ordered(beforeProject, $0) } ?? false
    } else {
      projectValid = after.project == nil
    }
    try TeamCBOR.check(
      after.version >= before.version && ordered(before.team, after.team) && projectValid,
      .chainConflict
    )
  }

  /// Compares unanchored method-4 preview data against the verified anchored chain (section 4.4).
  public static func confirmPreview(
    preview: TeamPreviewSummary, actual: TeamPreviewSummary, confirmed: Bool
  ) throws {
    try TeamCBOR.check(
      preview.recovery == actual.recovery && preview.fingerprint == actual.fingerprint,
      .chainConflict
    )
    try TeamCBOR.check(confirmed, .commitForbidden)
  }
}
