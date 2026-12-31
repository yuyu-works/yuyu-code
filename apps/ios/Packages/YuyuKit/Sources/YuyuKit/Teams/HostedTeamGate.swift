import Foundation
import Synchronization

/// Only a positive answer needs storage. A missing value and a refusal have the same effect.
@MainActor
public final class HostedTeamGate {
  private var account: String?
  private var last: TimeInterval?
  public init() {}

  public static func matches(_ owner: PairingAccount, _ id: String?) -> Bool {
    owner.isCurrent && owner.id?.lowercased() == id
  }

  public static func acceptsInvite(signedIn: Bool) -> Bool { YuyuBrand.HOSTED_TEAMS && signedIn }

  public func begin(
    _ id: String?, enabled: Bool = YuyuBrand.HOSTED_TEAMS,
    now: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) -> Bool {
    if account != id { account = id; last = nil }
    guard enabled, id != nil, last.map({ now - $0 >= 1800 }) ?? true else { return false }
    last = now
    return true
  }

  public func finish(
    _ id: String, answer: HostedTeamListing, cached: Bool, remember: (Bool) -> Void
  ) -> Bool {
    guard account == id else { return false }
    if let allowed = answer.allowed, cached != allowed { remember(allowed) }
    return answer.allowed ?? cached
  }
}

/// The first sync uses the reply that opened the team section, without a second GET.
public final class HostedTeamListing: Sendable {
  let allowed: Bool?
  private let first: Mutex<[TeamWire.Team]?>

  init(_ allowed: Bool?, teams: [TeamWire.Team]? = nil) {
    self.allowed = allowed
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
