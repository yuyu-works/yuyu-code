import Foundation

/// A team as this phone knows it, to be shown. Roles, projects and who has which device come from the checked
/// record. Names of people and of the team are the server's word and prove nothing.
public struct TeamDetail: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var name: String?
  public var role: TeamRole = .member
  /// When all of it was last read.
  public var readAt: Date?
  public var phone: TeamPhone = .unapproved
  /// This phone, or the one that it took the place of, was approved before, and its keys are gone.
  public var wasApproved = false
  /// Nil while this phone has not asked to be let in, and once it is.
  public var joining: TeamJoining?
  /// This phone gets in by comparing digits only, and shows no code to scan.
  public var takesDigits = false
  public var projects: [TeamProject] = []
  /// How many projects there are, which is known before their names are.
  public var projectCount = 0
  /// What the server calls people, by account, also those who have left.
  public var names: [String: String] = [:]
  public var people: [TeamPerson] = []
  /// Devices that ask to be let in and that this account may approve.
  public var waiting: [TeamWaitingDevice] = []
  /// Requests somebody already saw to, the latest first.
  public var handled: [TeamHandledDevice] = []
  /// This account's devices in the team.
  public var devices: [TeamOwnDevice] = []
  public var resources: [TeamResource] = []
  public var notices: [TeamNotice] = []
  /// The company is putting a backup of its server back.
  public var isRestoring = false
  /// Since when the team waits for new keys, after somebody or a device has left.
  public var updatingSince: Date?
  /// How much of what came was turned down.
  public var unverified = 0
  /// Some older content cannot be opened here yet.
  public var lacksOlderContent = false
  public var pause: TeamPause?
  public var ending: TeamEnding?
  public var reach: TeamReach = .current
  /// Set on the visible snapshot only. The next launch reads the same checked cache.
  public var requiresUpdate = false

  public init(id: String, name: String? = nil) {
    self.id = id
    self.name = name
  }

  /// All that is written down: not `joining`, which has digits in it and is put together from the phone's request, nor
  /// `takesDigits`, which is kept next to it.
  private enum CodingKeys: CodingKey {
    case id, name, role, readAt, phone, wasApproved, projects, projectCount, names, people, waiting, handled, devices
    case resources, notices, isRestoring, updatingSince, unverified, lacksOlderContent, pause, ending, reach
  }
}

public enum TeamRole: String, Codable, Sendable {
  case owner, admin, member

  /// Whether they let new members in.
  public var approvesOthers: Bool { self != .member }
}

/// Where this phone stands in a team.
public enum TeamPhone: String, Codable, Sendable {
  case unapproved
  case approved
}

/// How the last attempt to read a team went.
public enum TeamReach: String, Codable, Sendable {
  case current
  case unreached
  case signInNeeded
}

public struct TeamProject: Codable, Hashable, Identifiable, Sendable {
  public struct Member: Codable, Hashable, Sendable {
    public var account: String
    public var isLead: Bool
  }

  public struct Repository: Codable, Hashable, Sendable {
    public var url: String
    public var name: String?
    public var branch: String?
  }

  public var id: String
  /// Nil until its key is here.
  public var name: String?
  public var members: [Member] = []
  public var isLead = false
  public var repository: Repository?
  /// Whether it is known if there is a repository, and which.
  public var knowsRepository = false
  /// The versions of skills and prompts it uses. Nil while that is not known.
  public var uses: [TeamResource.ID]?
  public var key: Key = .here
  public var updatingSince: Date?
  public var pause: TeamPause?

  public enum Key: String, Codable, Sendable {
    case here
    /// Nobody handed it over yet.
    case awaited
    /// What came does not open.
    case damaged
  }

  public init(id: String) { self.id = id }
}

public struct TeamPerson: Codable, Hashable, Identifiable, Sendable {
  public enum Standing: String, Codable, Sendable {
    case active
    /// None of their devices is in the team.
    case withoutDevice
    case suspended
  }

  public var id: String
  public var role: TeamRole
  public var standing: Standing
  public var devices: Int
  public var isMe: Bool
}

public enum TeamDeviceKind: Int, Codable, Sendable {
  case computer = 1
  case phone = 2
}

public struct TeamWaitingDevice: Codable, Hashable, Identifiable, Sendable {
  /// How somebody new comes to the team.
  public enum Invite: String, Codable, Sendable {
    case app, web
    /// One that the first to come may take.
    case open
  }

  /// The request.
  public var id: String
  public var account: String
  public var isMine: Bool
  public var kind: TeamDeviceKind
  public var model: String?
  public var invite: Invite?
  /// Who sent the invite, as far as the server says.
  public var inviter: String?
  /// The project that they get with the team.
  public var project: String?
  /// They were in the team before, and all devices they had in it were revoked.
  public var isReturning = false
  public var fingerprint: String
  public var askedAt: Date
  public var expiresAt: Date
  /// How far this phone is with comparing digits. Nil when it has not begun.
  public var check: TeamCheck?

  /// All but `check`, which has digits in it and is put together from what this phone keeps of it.
  private enum CodingKeys: CodingKey {
    case id, account, isMine, kind, model, invite, inviter, project, isReturning, fingerprint, askedAt, expiresAt
  }

  /// Whether it is still the one that somebody looked at, by all that an approval gives away.
  func isAsSeen(_ seen: TeamWaitingDevice) -> Bool {
    id == seen.id && account == seen.account && kind == seen.kind && fingerprint == seen.fingerprint
  }
}

public struct TeamHandledDevice: Codable, Hashable, Identifiable, Sendable {
  /// The request.
  public var id: String
  public var account: String
  public var isMine: Bool
  public var kind: TeamDeviceKind
  public var isApproved: Bool
  /// The account that approved it, when it was not this one.
  public var by: String?
  public var at: Date
}

public struct TeamOwnDevice: Codable, Hashable, Identifiable, Sendable {
  /// What there is to say of one besides that it is in the record.
  public enum Standing: String, Codable, Sendable {
    case active
    /// The server lets it do nothing more. A device that is left still has to take it out of the record.
    case leaving
    /// It was this phone, which has thrown its keys away since.
    case abandoned
  }

  public var id: String
  public var kind: TeamDeviceKind
  public var model: String?
  public var fingerprint: String
  public var approvedAt: Date
  /// The account that approved it, when it was not this one.
  public var approvedBy: String?
  public var isThis: Bool
  public var standing: Standing = .active
}

/// A version of a skill or a prompt.
public struct TeamResource: Codable, Hashable, Identifiable, Sendable {
  public struct ID: Codable, Hashable, Sendable {
    public var resource: String
    /// Nil for one the whole team shares.
    public var project: String?
    public var version: Int
    var digest: Data
  }

  public enum Kind: Int, Codable, Sendable {
    case skill = 1
    case prompt = 2
  }

  public var id: ID
  public var kind: Kind
  public var name: String
  public var summary: String?
  public var isWithdrawn = false
}

/// Something that happened in a team and that its members should know of.
public struct TeamNotice: Codable, Hashable, Identifiable, Sendable {
  public enum What: Codable, Hashable, Sendable {
    /// All devices of an account were replaced.
    case replacedDevices(account: String)
    /// The company gave the team another owner.
    case recoveredOwner(from: String, to: String)
  }

  public var id: String
  public var what: What
  /// Whether somebody here has seen it.
  public var isRead = false
}

/// Why a team or a project can only be read for now: something the server gave did not pass a check here.
public struct TeamPause: Codable, Hashable, Sendable {
  public var reason: String
  public var since: Date
  /// The server's record is another one than this phone has checked before.
  public var isConflict: Bool
  /// A key came that does not open. Another one settles it.
  public var isDamagedKey: Bool { reason == TeamErrorReason.invalidEnvelope.rawValue }

  init(_ reason: Reason, since: Date) {
    self.reason = reason.text
    self.since = since
    isConflict =
      switch reason {
      case .failed(let code): code == .chainConflict
      case .teamMissing, .deviceMissing: true
      case .damaged: false
      }
  }

  enum Reason: Equatable, Sendable {
    case failed(TeamErrorReason)
    /// The server says there is no such team, to its owner.
    case teamMissing
    /// This phone was approved, and the record does not say so any more.
    case deviceMissing
    /// What is saved here does not open.
    case damaged

    var text: String {
      switch self {
      case .failed(let code): code.rawValue
      case .teamMissing: "team_missing"
      case .deviceMissing: "device_missing"
      case .damaged: "state_damaged"
      }
    }
  }
}

/// How this phone came to be out of a team. Its keys and all it had saved of the team are gone then.
public struct TeamEnding: Codable, Hashable, Sendable {
  public enum Why: String, Codable, Sendable {
    case removed, suspended
    /// Only this phone, or all devices of the account.
    case revoked
  }

  public var why: Why
  public var at: Date
}

// MARK: - The most pressing state

extension TeamDetail {
  /// The one thing to say of a team where there is room for one, the most pressing first.
  public enum Standing: Equatable, Sendable {
    case unreached, signInNeeded, ended, paused, unapproved, updateRequired
    case devicesWaiting(Int)
    case normal
  }

  public var standing: Standing {
    if requiresUpdate { return pause == nil ? .updateRequired : .paused }
    switch reach {
    case .unreached: return .unreached
    case .signInNeeded: return .signInNeeded
    case .current: break
    }
    if ending != nil { return .ended }
    if pause != nil { return .paused }
    if phone == .unapproved { return .unapproved }
    return waiting.isEmpty ? .normal : .devicesWaiting(waiting.count)
  }

  /// Who can let this phone in, as far as the record tells.
  public enum WayIn: Equatable, Sendable {
    /// Another device of this account, which is the only one that may.
    case ownPhone, ownComputer
    /// The owner or an admin, as this account has no device in the team.
    case others
    /// The same, once the devices are taken out that nobody has any more.
    case lostDevices
    /// Nobody, since nobody lets the owner in. It takes a computer and the recovery code.
    case recoveryCode
  }

  public var wayIn: WayIn {
    let mine = devices.filter { !$0.isThis && $0.standing != .leaving }
    let usable = mine.filter { $0.standing == .active }
    if usable.contains(where: { $0.kind == .phone }) { return .ownPhone }
    if !usable.isEmpty { return .ownComputer }
    if role == .owner { return .recoveryCode }
    return mine.isEmpty ? .others : .lostDevices
  }

  /// What to send to IT about a pause of the team or one of its projects: when, which team and what for, and nothing
  /// else.
  public func details(of pause: TeamPause) -> String {
    ["Time: \(pause.since.ISO8601Format())", "Team: \(id)", "Reason: \(pause.reason)"].joined(separator: "\n")
  }

  public var onlyMemberIsMe: Bool { people.count == 1 && people.first?.isMe == true }

  public func person(_ account: String) -> TeamPerson? { people.first { $0.id == account } }

  /// Whether a device waits for somebody who leads the project that comes with it, which this account does not.
  public func needsLead(_ device: TeamWaitingDevice) -> Bool {
    device.project.map { id in projects.first { $0.id == id }?.isLead != true } ?? false
  }

  /// The versions of skills and prompts that a project uses and that are here. Nil while it is not known which.
  public func resources(in project: TeamProject) -> [TeamResource]? {
    project.uses.map { uses in resources.filter { uses.contains($0.id) } }
  }

  /// The newest version of each skill and prompt that was not withdrawn.
  public var newestResources: [TeamResource] {
    var newest: [String: Int] = [:]
    let current = resources.filter { !$0.isWithdrawn }
    for id in current.map(\.id) { newest[id.resource] = max(newest[id.resource] ?? 0, id.version) }
    return current.filter { newest[$0.id.resource] == $0.id.version }
  }
}
