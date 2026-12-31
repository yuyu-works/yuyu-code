import Foundation

/// The active sign-in and the owner of the readable cache can change independently.
@MainActor
public final class TeamFollowing {
  public enum Change {
    case ignore, restart
    case replace(TeamSync?, clear: Bool)
  }

  private struct Scope: Hashable {
    let server: String
    let id: String
  }

  private var source: (owner: PairingAccount, scope: Scope?, sync: TeamSync?)?
  private var windows: [Scope: TeamRequestWindow] = [:]
  private let restoreClock = TeamRestoreClock()
  private let makeSync: (TeamAccount) -> TeamSync

  public init() { makeSync = { TeamSync($0) } }

  init(makeSync: @escaping (TeamAccount) -> TeamSync) { self.makeSync = makeSync }

  public func reset() {
    // The model drains the old sync asynchronously. Close its send gate immediately.
    source?.sync?.requests.stop()
    source = nil
  }

  public func isSignedIn(as owner: PairingAccount, id: String) -> Bool {
    owner === source?.owner && owner.isCurrent && owner.id?.lowercased() == id.lowercased()
  }

  /// An explicit invite can open a sync before the hosted list has answered.
  public func apply(_ listing: HostedTeamListing, for owner: PairingAccount) {
    guard listing.requiresUpdate, owner === source?.owner, owner.isCurrent else { return }
    source?.sync?.requests.window.requireUpdate(for: nil)
  }

  /// Looking up an inactive server shares the same clock as opening its teams.
  public func savedTeams(of account: TeamAccount) async -> [TeamDetail] {
    var account = account
    account.restoreClock = restoreClock
    let sync = makeSync(account)
    let saved = await sync.load()
    await sync.end()
    return saved
  }

  public func follow(
    _ status: AccountStatus, owner: PairingAccount, server: String, lastAccount: () -> String?,
    account: (String) -> TeamAccount?
  ) -> Change {
    // A newer status can be queued while the app is still handling the previous one.
    let signedIn = status.account?.profile.id.lowercased()
    guard status != .signingIn, owner.isCurrent, owner.id?.lowercased() == signedIn else { return .ignore }
    let scope = (signedIn ?? lastAccount()?.lowercased()).map { Scope(server: server, id: $0) }
    if let source, source.owner === owner, source.scope == scope { return .restart }
    let clear = scope == nil || (source?.scope != nil && source?.scope != scope)
    reset()
    var next: TeamSync?
    if let scope, var team = account(scope.id), team.server == server, team.id == scope.id {
      team.owner = owner
      team.restoreClock = restoreClock
      team.window = windows[scope] ?? team.window
      team.window.follow(owner)
      windows[scope] = team.window
      next = makeSync(team)
    }
    source = (owner, scope, next)
    return .replace(next, clear: clear)
  }
}
