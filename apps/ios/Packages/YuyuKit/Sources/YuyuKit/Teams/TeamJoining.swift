import Foundation

/// How far this phone is on its way into a team. The team's record lets it in, and the user where digits have to be
/// compared. What the server says of the request decides neither.
public struct TeamJoining: Equatable, Sendable {
  public var step: Step
  /// The request, for as long as somebody may still approve it.
  public var request: Request?
  /// The account that sent the invite which this one came by.
  public var inviter: String?

  public init(step: Step, request: Request? = nil, inviter: String? = nil) {
    (self.step, self.request, self.inviter) = (step, request, inviter)
  }

  public struct Request: Equatable, Identifiable, Sendable {
    public var id: String
    /// This phone's.
    public var fingerprint: String
    /// Nil until the server said that it has the request.
    public var expiresAt: Date?
    /// Whether another phone of the account can scan it.
    public var isScannable: Bool
    /// Whether one tap is enough for whoever sent the invite, on the computer they sent it from. Where neither of
    /// these holds, digits have to be compared.
    public var isByInvite: Bool
    public var followsDecline: Bool

    public init(
      id: String, fingerprint: String, expiresAt: Date?, isScannable: Bool, isByInvite: Bool,
      followsDecline: Bool = false
    ) {
      self.followsDecline = followsDecline
      (self.id, self.fingerprint, self.expiresAt) = (id, fingerprint, expiresAt)
      (self.isScannable, self.isByInvite) = (isScannable, isByInvite)
    }
  }

  public enum Step: Equatable, Sendable {
    /// Nobody sees to it yet.
    case waiting
    /// These devices are ready to compare digits. The user picks one, and never another for the same request.
    case offered([TeamChecker])
    /// One was picked, and the server has not got this phone's part of the digits yet.
    case revealing(TeamChecker)
    /// The digits to compare. Once the user said that they are the same, only the approval may still be missing.
    case comparing(TeamChecker, TeamDigits, isConfirmed: Bool)
    /// It was let in, and nothing of the team is opened before the user has looked at what team this is.
    case reviewing(TeamFacts, isConfirmed: Bool)
    case over(End)
  }

  /// How a request ended with this phone not let in.
  public enum End: Codable, Hashable, Sendable {
    case expired
    /// The time to compare digits was up.
    case timedOut
    /// Nil when the server does not say by whom.
    case declined(by: String?)
    /// The invite that the account came by expired or was taken back.
    case inviteGone
    /// The user said that the digits are not the same.
    case mismatch
    /// Nothing shows that the device that approved this phone is the one that scanned it or compared digits with it.
    case unproven
    /// The team is not what it was said to be before the account joined.
    case changed(from: TeamRecovery, to: TeamRecovery)
  }
}

/// A device that is ready to compare digits with this phone.
public struct TeamChecker: Hashable, Identifiable, Sendable {
  /// The device.
  public var id: String
  public var account: String
  public var isMine: Bool
  public var kind: TeamDeviceKind
  public var fingerprint: String
  /// Until when it can approve this phone.
  public var expiresAt: Date

  public init(
    id: String, account: String, isMine: Bool, kind: TeamDeviceKind, fingerprint: String, expiresAt: Date
  ) {
    (self.id, self.account, self.isMine) = (id, account, isMine)
    (self.kind, self.fingerprint, self.expiresAt) = (kind, fingerprint, expiresAt)
  }
}

/// Three groups of five digits for two devices to compare. Printing them shows none.
public struct TeamDigits: Hashable, Sendable {
  public let groups: [String]

  /// - Parameter code: the groups with a space between them.
  public init(_ code: String) { groups = code.split(separator: " ").map(String.init) }
}

extension TeamDigits: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "digits" }
  public var debugDescription: String { "digits" }
  public var customMirror: Mirror { Mirror(self, children: []) }
}

/// How far this phone is with comparing digits with a device that waits.
public enum TeamCheck: Hashable, Sendable {
  /// The other device does not show its digits yet. Nil while the server has not said until when there is time.
  case started(until: Date?)
  /// It shows them, and somebody reads them out.
  case ready(TeamExpectedDigits, until: Date)
  /// The time was up, or this phone cannot go on with it. It takes a new request.
  case over
}

/// The digits that the other device has to show. They tell only whether some are the right ones, so that nobody reads
/// them off the wrong screen.
public struct TeamExpectedDigits: Hashable, Sendable {
  let code: String

  public init(code: String) { self.code = code }

  /// Whether the group at a place, of three, is the right one.
  public func matches(_ group: String, at place: Int) -> Bool {
    let groups = code.split(separator: " ").map(String.init)
    return groups.indices.contains(place) && groups[place] == group
  }
}

extension TeamExpectedDigits: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "digits" }
  public var debugDescription: String { "digits" }
  public var customMirror: Mirror { Mirror(self, children: []) }
}

/// Who can open what is in a team, besides its members' devices.
public struct TeamRecovery: Codable, Hashable, Sendable {
  public var isByCompany: Bool
  /// Of the company's recovery key.
  public var fingerprint: String?

  public init(isByCompany: Bool, fingerprint: String? = nil) {
    self.isByCompany = isByCompany
    self.fingerprint = fingerprint
  }
}

/// What a team is by its checked record, for somebody who could not check it when they joined.
public struct TeamFacts: Codable, Hashable, Sendable {
  /// Their accounts.
  public var owner: String
  public var approver: String
  public var recovery: TeamRecovery
  /// Whether the user was told the same before they joined, when nothing of it could be checked.
  public var wasPreviewed: Bool

  public init(owner: String, approver: String, recovery: TeamRecovery, wasPreviewed: Bool) {
    self.owner = owner
    self.approver = approver
    self.recovery = recovery
    self.wasPreviewed = wasPreviewed
  }
}

/// Why something that the user asked for did not happen.
public enum TeamObstacle: Error, Hashable, Sendable {
  case unreached, signInNeeded
  case updateRequired
  /// This phone cannot keep keys right now.
  case cannotKeep
  /// As many devices of the account wait as may at a time.
  case tooManyWaiting
  /// The account has as many devices in the team as it may.
  case tooManyDevices
  case tooOften
  /// The company is putting a backup of its server back.
  case restoring
  /// What it was for is not there any more.
  case gone
  /// Something of the team did not pass its check, so nothing goes on before that is settled.
  case paused
  /// The server says no, and nothing better can be said of why.
  case refused

  // These two stop an invite before it is taken.

  /// It names another record than the server has for the team.
  case anotherTeam
  /// The record that the server has for the team does not pass its check.
  case badRecord

  // The rest is for letting others in and for taking devices out.

  /// It takes a sign-in from just now.
  case signInAgain
  /// The team is getting new keys. It can go on as soon as that is done.
  case updating
  /// Somebody else changed the team at the same time, twice.
  case overtaken
  /// Something else comes with the request now than the user saw.
  case changed
  /// The server has another request under this name than the user saw or scanned, so the team is paused.
  case differs
  /// The digits are not the same.
  case mismatch
  /// The time to compare digits was up, or this phone cannot go on with it.
  case checkOver
  /// Digits are being compared with that device, so its code will not do any more.
  case checkStarted
  /// This phone has read the code of that device before, so it cannot compare digits with it.
  case answeredCode
  /// Somebody else compares digits with that device. Nil for another device of this account's.
  case checkedElsewhere(by: String?)
  /// Somebody was faster. Nil for another device of this account's.
  case approvedAlready(by: String?)
  /// It is not up to this account any more.
  case notAllowed
  /// A project comes with the request, so it takes somebody who leads that. Names who sent the invite.
  case needsLead(by: String?)

  public var isVerificationFailure: Bool {
    switch self {
    case .paused, .differs, .mismatch, .anotherTeam, .badRecord: true
    default: false
    }
  }
}
