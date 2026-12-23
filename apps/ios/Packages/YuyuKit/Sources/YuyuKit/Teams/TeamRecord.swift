import Foundation

/// The checked record of a team or of one of its projects: every commit from the first one on, each of which passed
/// before it got in here.
struct TeamRecord: Sendable {
  /// A commit as the server gave it, to be kept and checked again after the next launch.
  typealias Commit = TeamWire.Commit

  private(set) var commits: [Commit] = []
  private(set) var state: TeamChainState
  private(set) var verified: [TeamVerifiedCommit] = []
  /// How things stood after each commit.
  private(set) var states: [TeamChainState] = []
  /// What tells the right key of an epoch from any other.
  private(set) var keyChecks: [UInt64: Data] = [:]
  /// Every version of a control object the record publishes.
  private(set) var publications: [TeamObjectKey: [UInt64: TeamPublication]] = [:]
  /// Accounts that had all their devices revoked and then came back with a new one that others approved.
  private(set) var replaced: [Data: UInt64] = [:]
  private(set) var recoveredOwner: OwnerRecovery?
  private var emptied: Set<Data> = []

  /// The company used its recovery key to give the team another owner.
  struct OwnerRecovery: Equatable, Sendable {
    var from: Data
    var to: Data
    var seq: UInt64
  }

  init(scope: TeamScope, isHosted: Bool) throws {
    state = try TeamChain.initial(scope: scope, mode: isHosted ? 1 : 2)
  }

  /// Checks the commits that come after the ones in here, and takes each that passes. It throws at the first that
  /// does not, and none after it gets in.
  ///
  /// - Parameters:
  ///   - receiptKeys: the server's keys for its receipts.
  ///   - team: the team's own record, for one of a project. A commit that refers to more of it than was read
  ///     throws `syncRequired`, which is no failed check.
  mutating func add(_ more: some Sequence<Commit>, receiptKeys: [Data], team: TeamRecord? = nil) throws {
    for commit in more { try add(commit, receiptKeys: receiptKeys, team: team) }
  }

  private mutating func add(_ given: Commit, receiptKeys: [Data], team: TeamRecord?) throws {
    guard let body = TeamWire.bytes(given.body), let signature = TeamWire.bytes(given.signature),
      let receipt = TeamWire.bytes(given.receipt), let hash = TeamWire.bytes(given.hash)
    else { throw TeamProtocolError(.invalidFormat) }
    let commit = try TeamCommit.parse(body)
    let own = TeamSuite.commitHash(body)
    guard given.seq == commits.count, commit.seq == UInt64(given.seq), TeamSuite.constantTimeEqual(hash, own) else {
      throw TeamProtocolError(.chainConflict)
    }
    var snapshot: TeamChainState?
    if state.scope.project != nil {
      guard let team, let head = commit.teamHead else { throw TeamProtocolError(.chainConflict) }
      guard head.seq < UInt64(team.states.count) else { throw TeamProtocolError(.syncRequired) }
      snapshot = team.states[Int(head.seq)]
    }
    if case .genesis(_, let recovery, _)? = commit.ops.first, state.mode == 1, recovery == 2 {
      throw TeamProtocolError(.commitForbidden)
    }
    let signer = snapshot?.devices[commit.signer] ?? state.devices[commit.signer]
    let next = try TeamChain.receive(
      state, record: TeamSigned(body: body, signature: signature), receipt: receipt, publicKeys: receiptKeys,
      team: snapshot)
    note(commit, signer: signer, next: next)
    verified.append(
      TeamVerifiedCommit(commit: commit, hash: own, account: signer.flatMap { $0.kind <= 2 ? $0.account : nil }))
    if next.epoch > 0, let check = next.check { keyChecks[next.epoch] = check }
    commits.append(given)
    states.append(next)
    state = next
  }

  private mutating func note(_ commit: TeamCommit, signer: TeamDevice?, next: TeamChainState) {
    for op in commit.ops {
      switch op {
      case .publishTeamControl(let type, let id, let version, _),
        .publishProjectControl(let type, let id, let version, _):
        let key = TeamObjectKey(type: type, id: id)
        if let publication = next.publications[key] { publications[key, default: [:]][version] = publication }
      case .transferOwner(let owner, _, _):
        if signer?.kind == 5, let before = state.owner {
          recoveredOwner = OwnerRecovery(from: before, to: owner, seq: commit.seq)
        }
      case .revokeDevice(let id, _):
        guard let device = state.devices[id], device.kind <= 2, let account = device.account else { continue }
        let isLast = !next.devices.values.contains { !$0.revoked && $0.kind <= 2 && $0.account == account }
        if isLast { emptied.insert(account) }
      case .addDevice(let account?, _, let kind, let method, _):
        // 3, 4 and 5 are approvals by somebody else than the account itself.
        if kind <= 2, method >= 3, emptied.contains(account) { replaced[account] = commit.seq }
      default: break
      }
    }
  }

  /// The commit that let a device in.
  func addition(of device: Data) -> (commit: TeamVerifiedCommit, method: UInt64)? {
    for entry in verified.reversed() {
      for case .addDevice(_, let keys, _, let method, _) in entry.commit.ops where TeamSuite.deviceID(keys) == device {
        return (entry, method)
      }
    }
    return nil
  }
}

/// Ids as the server writes them and as the record holds them.
enum TeamIDs {
  static func bytes(_ id: String) -> Data? {
    guard let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else { return nil }
    return withUnsafeBytes(of: uuid.uuid) { Data($0) }
  }

  static func text(_ bytes: Data) -> String {
    guard bytes.count == 16 else { return "" }
    var uuid = UUID_NULL
    _ = withUnsafeMutableBytes(of: &uuid) { bytes.copyBytes(to: $0) }
    return UUID(uuid: uuid).uuidString.lowercased()
  }
}
