import Foundation
import Synchronization

/// Only a positive answer needs storage. A missing value and a refusal have the same effect.
@MainActor
public final class HostedTeamGate {
  private var account: String?
  private var last: TimeInterval?
  private var started: TimeInterval?
  private var requiresUpdate = false
  public init() {}

  public static func matches(_ owner: PairingAccount, _ id: String?) -> Bool {
    owner.isCurrent && owner.id?.lowercased() == id
  }

  /// Only a link can open the invitation flow before sign-in. No team store is opened by this check.
  public static func acceptsInvite(_ text: String) -> Bool {
    YuyuBrand.HOSTED_TEAMS && text.contains("://") && TeamInvitation(text) != nil
  }

  public enum Input: Equatable { case invite, approval }

  /// A deliberate paste on Add Computer follows the same rules as a scan. An invitation can
  /// start sign-in, but a device approval requires access to teams on this account.
  public static func input(_ text: String, enabled: Bool, sample: Bool) -> Input? {
    guard !sample else { return nil }
    if enabled, TeamSync.isApprovalCode(text) { return .approval }
    return acceptsInvite(text) ? .invite : nil
  }

  public enum InviteStep: Equatable { case signIn, load, unsupported }

  /// A native link names a server by ID. Only the official service may resolve it in hosted mode.
  public static func inviteStep(signedIn: Bool, needsSignIn: Bool, official: Bool?) -> InviteStep {
    if official == false { return .unsupported }
    return signedIn && !needsSignIn ? .load : .signIn
  }

  public static func wasSignedIn(_ owner: PairingAccount) -> Bool { owner.id != nil }

  private var lastRead: TimeInterval?

  public func didRead(now: TimeInterval = ProcessInfo.processInfo.systemUptime) { lastRead = now }

  public func resumeDelay(
    hasTeams: Bool, now: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) -> TimeInterval {
    guard hasTeams else { return 600 }
    guard let lastRead else { return 0 }
    return max(0, 60 - (now - lastRead))
  }

  public func begin(
    _ id: String?, enabled: Bool = YuyuBrand.HOSTED_TEAMS,
    now: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) -> Bool {
    if account != id { account = id; last = nil; lastRead = nil; requiresUpdate = false }
    guard enabled, id != nil, !requiresUpdate, last.map({ now - $0 >= 1800 }) ?? true else { return false }
    started = now
    return true
  }

  public func finish(
    _ id: String, answer: HostedTeamListing, cached: Bool, remember: (Bool) -> Void
  ) -> Bool {
    guard account == id else { return false }
    if answer.requiresUpdate { requiresUpdate = true }
    if answer.allowed != nil { last = started }
    if let allowed = answer.allowed, cached != allowed { remember(allowed) }
    return answer.allowed ?? cached
  }
}

/// The first sync uses the reply that opened the team section, without a second GET.
public final class HostedTeamListing: Sendable {
  let allowed: Bool?
  public let requiresUpdate: Bool
  private let first: Mutex<[TeamWire.Team]?>

  init(_ allowed: Bool?, teams: [TeamWire.Team]? = nil, requiresUpdate: Bool = false) {
    self.allowed = allowed
    self.requiresUpdate = requiresUpdate
    first = Mutex(teams)
  }

  func take() -> [TeamWire.Team]? {
    first.withLock { list in
      defer { list = nil }
      return list
    }
  }
}

extension TeamServer {
  public func hostedListing() async -> HostedTeamListing {
    do {
      let answer: TeamWire.Teams = try await send("GET", "/api/v1/teams", retryUnauthorized: false, hostedProbe: true)
      return HostedTeamListing(true, teams: answer.teams)
    } catch {
      if error == .updateRequired { return HostedTeamListing(nil, requiresUpdate: true) }
      if case .refused(let reason) = error, reason.status == 404 { return HostedTeamListing(false) }
      return HostedTeamListing(nil)
    }
  }

  public func withHostedListing(_ listing: HostedTeamListing?) -> Self {
    var copy = self
    copy.firstHostedList = listing
    return copy
  }
}
