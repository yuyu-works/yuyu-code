import Foundation

/// Project chain anchor carried in field 12 of a team revocation commit (`op 3` or `op 7`).
public struct TeamAnchor: Equatable, Hashable, Sendable {
  public let project: Data
  public let head: TeamHead

  public init(project: Data, head: TeamHead) {
    self.project = project
    self.head = head
  }

  public var cborValue: TeamCBORValue {
    .array([.bytes(project), .uint(head.seq), .bytes(head.hash)])
  }
}

/// Typed team chain or project chain operation (codes 1..9 and 21..28).
public enum TeamOperation: Equatable, Hashable, Sendable {
  case genesis(mode: UInt64, recovery: UInt64, owner: Data)
  case memberJoin(account: Data)
  case memberRemove(account: Data, reason: UInt64)
  case memberRole(account: Data, role: UInt64)
  case transferOwner(newOwner: Data, acceptDevice: Data, acceptSignature: Data)
  case addDevice(account: Data?, keys: TeamKeys, kind: UInt64, method: UInt64, request: Data?)
  case revokeDevice(device: Data, reason: UInt64)
  case rotateTeamKey(epoch: UInt64, check: Data, recipients: Data)
  case publishTeamControl(type: UInt64, id: Data, version: UInt64, digest: Data)

  case projectGenesis(creator: Data)
  case projectGrant(account: Data, role: UInt64)
  case projectRevoke(account: Data, reason: UInt64)
  case addProjectRecovery(keys: TeamKeys, custodian: Data)
  case revokeProjectRecovery(device: Data)
  case rotateProjectKey(epoch: UInt64, check: Data, recipients: Data)
  case publishProjectControl(type: UInt64, id: Data, version: UInt64, digest: Data)

  public var code: UInt64 {
    switch self {
    case .genesis: 1
    case .memberJoin: 2
    case .memberRemove: 3
    case .memberRole: 4
    case .transferOwner: 5
    case .addDevice: 6
    case .revokeDevice: 7
    case .rotateTeamKey: 8
    case .publishTeamControl: 9
    case .projectGenesis: 21
    case .projectGrant: 22
    case .projectRevoke: 23
    case .addProjectRecovery: 24
    case .revokeProjectRecovery: 25
    case .rotateProjectKey: 27
    case .publishProjectControl: 28
    }
  }

  public var cborValue: TeamCBORValue {
    switch self {
    case .genesis(let mode, let recovery, let owner):
      return TeamCBOR.fields([.uint(1), .uint(mode), .uint(recovery), .bytes(owner)])
    case .memberJoin(let account):
      return TeamCBOR.fields([.uint(2), .bytes(account)])
    case .memberRemove(let account, let reason):
      return TeamCBOR.fields([.uint(3), .bytes(account), .uint(reason)])
    case .memberRole(let account, let role):
      return TeamCBOR.fields([.uint(4), .bytes(account), .uint(role)])
    case .transferOwner(let newOwner, let acceptDevice, let acceptSignature):
      return TeamCBOR.fields([
        .uint(5), .bytes(newOwner), .bytes(acceptDevice), .bytes(acceptSignature),
      ])
    case .addDevice(let account, let keys, let kind, let method, let request):
      return TeamCBOR.fields([
        .uint(6),
        account.map { .bytes($0) },
        .bytes(keys.sign),
        .bytes(keys.kem),
        .uint(kind),
        .uint(method),
        request.map { .bytes($0) },
      ])
    case .revokeDevice(let device, let reason):
      return TeamCBOR.fields([.uint(7), .bytes(device), .uint(reason)])
    case .rotateTeamKey(let epoch, let check, let recipients):
      return TeamCBOR.fields([.uint(8), .uint(epoch), .bytes(check), .bytes(recipients)])
    case .publishTeamControl(let type, let id, let version, let digest):
      return TeamCBOR.fields([.uint(9), .uint(type), .bytes(id), .uint(version), .bytes(digest)])
    case .projectGenesis(let creator):
      return TeamCBOR.fields([.uint(21), .bytes(creator)])
    case .projectGrant(let account, let role):
      return TeamCBOR.fields([.uint(22), .bytes(account), .uint(role)])
    case .projectRevoke(let account, let reason):
      return TeamCBOR.fields([.uint(23), .bytes(account), .uint(reason)])
    case .addProjectRecovery(let keys, let custodian):
      return TeamCBOR.fields([.uint(24), .bytes(keys.sign), .bytes(keys.kem), .bytes(custodian)])
    case .revokeProjectRecovery(let device):
      return TeamCBOR.fields([.uint(25), .bytes(device)])
    case .rotateProjectKey(let epoch, let check, let recipients):
      return TeamCBOR.fields([.uint(27), .uint(epoch), .bytes(check), .bytes(recipients)])
    case .publishProjectControl(let type, let id, let version, let digest):
      return TeamCBOR.fields([.uint(28), .uint(type), .bytes(id), .uint(version), .bytes(digest)])
    }
  }
}

/// Decoded team or project chain commit body (section 3.1).
public struct TeamCommit: Equatable, Hashable, Sendable {
  /// Maximum operations permitted in a single commit.
  public static let maxOperations = 64
  /// Maximum server event IDs permitted in field 10.
  public static let maxEvents = 64

  public let instance: Data
  public let team: Data
  public let project: Data?
  public let seq: UInt64
  public let previous: Data?
  public let signer: Data
  public let ops: [TeamOperation]
  public let teamHead: TeamHead?
  public let events: [Data]
  public let time: UInt64
  public let anchors: [TeamAnchor]

  public var scope: TeamScope {
    TeamScope(instance: instance, team: team, project: project)
  }

  public init(
    instance: Data,
    team: Data,
    project: Data? = nil,
    seq: UInt64,
    previous: Data? = nil,
    signer: Data,
    ops: [TeamOperation],
    teamHead: TeamHead? = nil,
    events: [Data] = [],
    time: UInt64,
    anchors: [TeamAnchor] = []
  ) {
    self.instance = instance
    self.team = team
    self.project = project
    self.seq = seq
    self.previous = previous
    self.signer = signer
    self.ops = ops
    self.teamHead = teamHead
    self.events = events
    self.time = time
    self.anchors = anchors
  }

  public var cborValue: TeamCBORValue {
    TeamCBOR.fields([
      .uint(1),
      .uint(project == nil ? 1 : 2),
      .bytes(instance),
      .bytes(team),
      project.map { .bytes($0) },
      .uint(seq),
      previous.map { .bytes($0) },
      .bytes(signer),
      .array(ops.map(\.cborValue)),
      teamHead?.cborValue,
      events.isEmpty ? nil : .array(events.map { .bytes($0) }),
      .uint(time),
      anchors.isEmpty ? nil : .array(anchors.map(\.cborValue)),
    ])
  }

  /// Strictly decodes and structurally validates a canonical CBOR commit body.
  public static func parse(_ raw: Data) throws -> TeamCommit {
    let m = try TeamCBOR.map(
      try TeamCBOR.decode(raw),
      required: [0, 1, 2, 3, 5, 7, 8, 11],
      optional: [4, 6, 9, 10, 12]
    )
    try TeamCBOR.check(try TeamCBOR.uint(m[0]) == 1)
    let isProject = try TeamCBOR.uint(m[1], min: 1, max: 2) == 2
    let seq = try TeamCBOR.uint(m[5])
    try TeamCBOR.check(
      (m[4] != nil) == isProject && (m[9] != nil) == isProject && (m[6] != nil) == (seq > 0))
    let ops = try TeamCBOR.list(m[8], min: 1, max: maxOperations).map(parseOperation)
    try TeamCBOR.check(ops.allSatisfy { ($0.code >= 21) == isProject })

    let events: [Data]
    if let rawEvents = m[10] {
      events = try TeamCBOR.list(rawEvents, min: 1, max: maxEvents).map {
        try TeamCBOR.bytes($0, size: 16)
      }
      try checkStrictlyAscending(events)
    } else {
      events = []
    }

    var anchors: [TeamAnchor] = []
    if let rawAnchors = m[12] {
      try TeamCBOR.check(!isProject && ops.contains { $0.code == 3 || $0.code == 7 })
      for row in try TeamCBOR.list(rawAnchors, min: 1) {
        let items = try TeamCBOR.list(row, min: 3, max: 3)
        let projectID = try TeamCBOR.bytes(items[0], size: 16)
        let anchorHead = TeamHead(
          seq: try TeamCBOR.uint(items[1]),
          hash: try TeamCBOR.bytes(items[2], size: 32)
        )
        anchors.append(TeamAnchor(project: projectID, head: anchorHead))
      }
      try checkStrictlyAscending(anchors.map(\.project))
    }

    return TeamCommit(
      instance: try TeamCBOR.bytes(m[2], size: 16),
      team: try TeamCBOR.bytes(m[3], size: 16),
      project: isProject ? try TeamCBOR.bytes(m[4], size: 16) : nil,
      seq: seq,
      previous: seq > 0 ? try TeamCBOR.bytes(m[6], size: 32) : nil,
      signer: try TeamCBOR.bytes(m[7], size: 16),
      ops: ops,
      teamHead: isProject ? try TeamSuite.parseHead(m[9]) : nil,
      events: events,
      time: try TeamCBOR.uint(m[11]),
      anchors: anchors
    )
  }

  private static func checkStrictlyAscending(_ ids: [Data]) throws {
    guard ids.count > 1 else { return }
    for i in 1..<ids.count {
      try TeamCBOR.check(TeamSuite.compareUnsigned(ids[i - 1], ids[i]) < 0)
    }
  }

  private static func parseOperation(_ value: TeamCBORValue) throws -> TeamOperation {
    guard case .map(let m) = value else {
      throw TeamProtocolError(.invalidFormat)
    }
    let code = try TeamCBOR.uint(m[0])
    switch code {
    case 1:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3])
      return .genesis(
        mode: try TeamCBOR.uint(m[1], min: 1, max: 2),
        recovery: try TeamCBOR.uint(m[2], min: 1, max: 2),
        owner: try TeamCBOR.bytes(m[3], size: 16)
      )
    case 2:
      _ = try TeamCBOR.map(value, required: [0, 1])
      return .memberJoin(account: try TeamCBOR.bytes(m[1], size: 16))
    case 3:
      _ = try TeamCBOR.map(value, required: [0, 1, 2])
      return .memberRemove(
        account: try TeamCBOR.bytes(m[1], size: 16),
        reason: try TeamCBOR.uint(m[2], min: 1, max: 4)
      )
    case 4:
      _ = try TeamCBOR.map(value, required: [0, 1, 2])
      return .memberRole(
        account: try TeamCBOR.bytes(m[1], size: 16),
        role: try TeamCBOR.uint(m[2], min: 1, max: 2)
      )
    case 5:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3])
      return .transferOwner(
        newOwner: try TeamCBOR.bytes(m[1], size: 16),
        acceptDevice: try TeamCBOR.bytes(m[2], size: 16),
        acceptSignature: try TeamCBOR.bytes(m[3], size: 64)
      )
    case 6:
      let kind = try TeamCBOR.uint(m[4], min: 1, max: 5)
      let method = try TeamCBOR.uint(m[5], min: 0, max: 5)
      try TeamCBOR.check(kind != 4 && (kind <= 2 || method == 0 || method == 5))
      var required: [UInt8] = [0, 2, 3, 4, 5]
      if kind <= 2 {
        required.append(1)
        if method != 0 {
          required.append(6)
        }
      }
      _ = try TeamCBOR.map(value, required: required)
      let keys = try TeamSuite.validateKeys(sign: m[2], kem: m[3])
      return .addDevice(
        account: kind <= 2 ? try TeamCBOR.bytes(m[1], size: 16) : nil,
        keys: keys,
        kind: kind,
        method: method,
        request: m[6] != nil ? try TeamSuite.uuid(m[6]) : nil
      )
    case 7:
      _ = try TeamCBOR.map(value, required: [0, 1, 2])
      return .revokeDevice(
        device: try TeamCBOR.bytes(m[1], size: 16),
        reason: try TeamCBOR.uint(m[2], min: 1, max: 5)
      )
    case 8:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3])
      return .rotateTeamKey(
        epoch: try TeamCBOR.uint(m[1], min: 1),
        check: try TeamCBOR.bytes(m[2], size: 32),
        recipients: try TeamCBOR.bytes(m[3], size: 32)
      )
    case 9:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3, 4])
      let type = try TeamCBOR.uint(m[1], min: 1, max: 5)
      try TeamCBOR.check(type == 5)
      return .publishTeamControl(
        type: type,
        id: try TeamCBOR.bytes(m[2], size: 16),
        version: try TeamCBOR.uint(m[3], min: 1),
        digest: try TeamCBOR.bytes(m[4], size: 32)
      )
    case 21:
      _ = try TeamCBOR.map(value, required: [0, 1])
      return .projectGenesis(creator: try TeamCBOR.bytes(m[1], size: 16))
    case 22:
      _ = try TeamCBOR.map(value, required: [0, 1, 2])
      return .projectGrant(
        account: try TeamCBOR.bytes(m[1], size: 16),
        role: try TeamCBOR.uint(m[2], min: 1, max: 2)
      )
    case 23:
      _ = try TeamCBOR.map(value, required: [0, 1, 2])
      return .projectRevoke(
        account: try TeamCBOR.bytes(m[1], size: 16),
        reason: try TeamCBOR.uint(m[2], min: 1, max: 4)
      )
    case 24:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3])
      return .addProjectRecovery(
        keys: try TeamSuite.validateKeys(sign: m[1], kem: m[2]),
        custodian: try TeamCBOR.bytes(m[3], size: 16)
      )
    case 25:
      _ = try TeamCBOR.map(value, required: [0, 1])
      return .revokeProjectRecovery(device: try TeamCBOR.bytes(m[1], size: 16))
    case 27:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3])
      return .rotateProjectKey(
        epoch: try TeamCBOR.uint(m[1], min: 1),
        check: try TeamCBOR.bytes(m[2], size: 32),
        recipients: try TeamCBOR.bytes(m[3], size: 32)
      )
    case 28:
      _ = try TeamCBOR.map(value, required: [0, 1, 2, 3, 4])
      let type = try TeamCBOR.uint(m[1], min: 1, max: 5)
      try TeamCBOR.check(type != 3)
      return .publishProjectControl(
        type: type,
        id: try TeamCBOR.bytes(m[2], size: 16),
        version: try TeamCBOR.uint(m[3], min: 1),
        digest: try TeamCBOR.bytes(m[4], size: 32)
      )
    default:
      throw TeamProtocolError(.invalidFormat)
    }
  }
}
