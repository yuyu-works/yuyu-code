import Foundation
import os

/// An invite into a team, as a link or a code has it. Whoever has it can take it, so printing one shows nothing of it.
public struct TeamInvitation: Hashable, Sendable {
  /// Which server it is for.
  public enum Place: Hashable, Sendable {
    /// The one with this id.
    case server(String)
    /// The one at this address.
    case site(String)
    /// It does not say, so the user has to. A code is never tried on one server after the other.
    case unsaid
  }

  public let place: Place
  let token: String
  private let link: TeamInviteLink

  /// Reads a link from the app, a link to a web page or a code from the app. Nil for anything else, and for half of
  /// one.
  public init?(_ text: String) {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let code: String
    if let native = text.wholeMatch(of: /yuyu:\/\/team\/invite\/([^\/#]+)#(.+)/) {
      let server = String(native.1)
      guard let link = try? TeamIdentity.parseInvite(text, instance: server, directed: true) else { return nil }
      (place, self.link, code) = (.server(server), link, String(native.2))
    } else if let page = URLComponents(string: text), page.scheme != nil {
      // A link to a page has the token alone, since the page is the server's to write.
      guard let origin = Self.origin(of: page), let fragment = page.percentEncodedFragment,
        let link = try? TeamIdentity.parseInviteCode(fragment, directed: false)
      else { return nil }
      (place, self.link, code) = (.site(origin), link, fragment)
    } else {
      // The token alone is what is left of a code that was cut short.
      guard let link = try? TeamIdentity.parseInviteCode(text, directed: true), link.anchor != nil else { return nil }
      (place, self.link, code) = (.unsaid, link, text)
    }
    token = String(code.prefix { $0 != "." })
  }

  /// A fragment pasted without its address cannot tell us which server to ask.
  public static func isIncompleteLink(_ text: String) -> Bool {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.contains("://") { return TeamInvitation(text) == nil }
    let fragment = text.hasPrefix("#") ? String(text.dropFirst()) : text
    return (try? TeamIdentity.parseInviteCode(fragment, directed: false)) != nil
  }

  private static func origin(of page: URLComponents) -> String? {
    guard page.user == nil, page.password == nil, page.query == nil,
      ["/team/invite", "/team/invite/"].contains(page.percentEncodedPath)
    else { return nil }
    return page.url.flatMap { CanonicalOrigin.origin(of: $0, allowLoopbackHTTP: true) }
  }

  var secret: TeamSecret? { link.secret.map(TeamSecret.init) }

  var anchor: TeamVault.Invite.Anchor? { link.anchor.map { TeamVault.Invite.Anchor(seq: $0.seq, hash: $0.hash) } }

  /// Whether a server may see it.
  func isFor(_ instance: Data, at base: URL) -> Bool {
    switch place {
    case .server(let id): TeamIDs.bytes(id) == instance
    case .site(let origin): CanonicalOrigin.origin(of: base, allowLoopbackHTTP: true) == origin
    case .unsaid: true
    }
  }
}

extension TeamInvitation: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "invite" }
  public var debugDescription: String { "invite" }
  public var customMirror: Mirror { Mirror(self, children: []) }
}

/// What an invite is for, to be looked at before it is taken.
public struct TeamPreview: Hashable, Sendable {
  public var team: String
  /// What the server calls it.
  public var name: String?
  /// The account that sent the invite, with the name and the role that go with it.
  public var inviter: String
  public var inviterName: String?
  public var inviterRole: TeamRole?
  /// What the server calls the project that comes with it, which is not its name.
  public var project: String?
  public var recovery: TeamRecovery
  /// Whether the invite names an entry of the record that this was read from. Otherwise it is the server's word, and
  /// the user looks at it again once this phone is approved.
  public var isChecked: Bool
  /// Whether the first to come may take it, and somebody still has to say yes to them.
  public var isOpen: Bool
  public var expiresAt: Date?

  public init(
    team: String, name: String?, inviter: String, inviterName: String? = nil, inviterRole: TeamRole? = nil,
    project: String? = nil, recovery: TeamRecovery, isChecked: Bool, isOpen: Bool = false, expiresAt: Date? = nil
  ) {
    self.team = team
    self.name = name
    self.inviter = inviter
    self.inviterName = inviterName
    self.inviterRole = inviterRole
    self.project = project
    self.recovery = recovery
    self.isChecked = isChecked
    self.isOpen = isOpen
    self.expiresAt = expiresAt
  }
}

/// Coming to a team by an invite.
extension TeamSync {
  /// Whether an invite is for this server, which gets to see nothing of it by that.
  public func isFor(_ invitation: TeamInvitation) async throws(TeamObstacle) -> Bool {
    guard !isOver, let identity = await identity() else { throw .unreached }
    return invitation.isFor(identity.instance, at: account.api.base)
  }

  /// Reads what an invite is for. It is not taken by that, and nothing of it is kept.
  public func preview(_ invitation: TeamInvitation) async throws(TeamObstacle) -> TeamPreview {
    let identity = try await server(for: invitation)
    let api = account.api.forOneSync()
    let told: TeamWire.Preview
    let pulled: (commits: [TeamRecord.Commit], end: TeamWire.Head?)
    do {
      told = try await api.preview(invitation.token)
      pulled = try await pull(from: 0) { (seq) async throws(TeamServerError) in
        try await api.chain(for: invitation.token, from: seq, in: told.teamId)
      }
    } catch { throw TeamObstacle(error) }
    guard let team = TeamIDs.bytes(told.teamId) else { throw .refused }
    let record: TeamRecord
    do {
      let fresh = try TeamRecord(
        scope: TeamScope(instance: identity.instance, team: team), isHosted: identity.isHosted)
      record = try await extend(fresh, with: pulled.commits)
      try Self.check(record.commits, goOnFrom: [], to: pulled.end)
    } catch is TeamServerError {
      throw .unreached
    } catch {
      Logger.teams.error("An invite's team did not pass: \(String(describing: error), privacy: .public)")
      throw .badRecord
    }
    // Only an invite to one account names an entry: somebody else could pass an open one on with another in it.
    if let anchor = invitation.anchor, told.requiresConfirmation || !record.has(anchor) { throw .anotherTeam }
    let inviter = TeamIDs.bytes(told.inviterId).flatMap { record.state.members[$0] == nil ? nil : $0 }
    return TeamPreview(
      team: told.teamId, name: Self.name(told.name), inviter: told.inviterId,
      inviterName: Self.name(told.inviterDisplayName),
      inviterRole: inviter.map { Self.role(of: $0, in: record.state) },
      project: Self.name(told.projectCode), recovery: record.recovery, isChecked: invitation.anchor != nil,
      isOpen: told.requiresConfirmation, expiresAt: TeamWire.date(told.expiresAt))
  }

  /// Takes an invite, and asks at once for this phone to be let into the team.
  ///
  /// It is safe to do this again when no answer came. An invite works once, and it comes out whether it did.
  ///
  /// - Parameters:
  ///   - preview: what the user was shown of it.
  ///   - model: what kind of phone this is, for people to tell it by.
  public func join(
    _ invitation: TeamInvitation, as preview: TeamPreview, model: String? = nil
  ) async throws(TeamObstacle) {
    _ = try await server(for: invitation)
    try await tryInTurn(preview.team) { () async throws(TeamObstacle) in
      let api = account.api.forOneSync()
      var held = try open(preview.team)
      if held.device != nil || held.request != nil || held.invite?.isTaken == true {
        // It may be out of that team since the last look, and is on its way into it otherwise.
        let look = await visit(preview.team, api, try await list(api), isBrief: true)
        guard !look.gaps.contains(nil) else { throw look.isSignedOut ? .signInNeeded : .unreached }
        held = try open(preview.team)
      }
      guard held.device == nil, held.request == nil else { return }
      guard !held.isPaused() else { throw .paused }
      if case .declined? = held.saved.end {
        // The old invite still lets this account read the team. Only a successful
        // claim identifies another invitation, never a membership read or a timeout.
        try await take(invitation, preview, held, api, afterDecline: true)
      } else if held.invite?.isTaken != true {
        try await take(invitation, preview, held, api)
      }
      try await begin(held, model: model)
      try await send(held, api)
      await look(at: preview.team, api)
    }
  }

  /// Turns an invite down, so that nobody can take it any more.
  public func decline(_ invitation: TeamInvitation) async throws(TeamObstacle) {
    _ = try await server(for: invitation)
    do { try await account.api.forOneSync().turnDown(invitation.token) } catch {
      // One that is over needs no turning down.
      guard error.deniesAccess else { throw TeamObstacle(error) }
    }
  }

  /// The server that an invite is for. No other one gets to see it.
  private func server(for invitation: TeamInvitation) async throws(TeamObstacle) -> Identity {
    guard !isOver, let identity = await identity() else { throw .unreached }
    guard invitation.isFor(identity.instance, at: account.api.base) else { throw .refused }
    return identity
  }

  /// Has the server take an invite. What it says of the team is kept before that, since the app may be stopped before
  /// it is known whether the server did.
  private func take(
    _ invitation: TeamInvitation, _ preview: TeamPreview, _ held: Held, _ api: TeamServer,
    afterDecline: Bool = false
  ) async throws(TeamObstacle) {
    let before = held.invite
    let isNew: Bool
    do {
      try change(
        held,
        to: TeamVault.Invite(
          secret: invitation.secret, anchor: invitation.anchor,
          preview: invitation.anchor == nil ? preview.recovery : nil, inviter: preview.inviter,
          expiresAt: preview.isOpen ? preview.expiresAt : nil))
      do { isNew = try add(preview.team) } catch {
        try change(held, to: before)
        throw error
      }
    } catch {
      Logger.teams.error("Could not keep an invite: \(error.localizedDescription)")
      throw .cannotKeep
    }
    var taken = held.invite
    do {
      taken?.id = try await claim(invitation.token, in: preview.team)
    } catch {
      // Without an answer the server may well have taken it, and the next look at the team tells.
      guard case .refused(let refusal) = error else { throw TeamObstacle(error) }
      // Or it had, when it was asked before and that answer got lost.
      let isIn = !afterDecline && before != nil && refusal.deniesAccess ? try await isIn(preview.team, api) : false
      guard isIn else {
        do { if isNew { try drop(held) } else { try change(held, to: before) } } catch {
          Logger.teams.error("Could not forget an invite: \(error.localizedDescription)")
        }
        throw TeamObstacle(error)
      }
    }
    guard !isOver else { throw .unreached }
    taken?.isTaken = true
    do { try change(held, to: taken) } catch {
      if afterDecline { throw .cannotKeep }
      // The request goes out without it then, or cannot be kept either.
      Logger.teams.error("Could not keep an invite: \(error.localizedDescription)")
    }
    if held.saved.detail.ending != nil { held.saved = held.saved.startingOver(name: nil) }
    if afterDecline, let id = taken?.id, id != (held.saved.declinedInvite ?? before?.id) {
      // Keep the scan restriction. Only this newly claimed invite supplies its own proof.
      held.saved.end = nil
      held.saved.declinedInvite = nil
    }
    held.saved.detail.name = preview.name
    held.saved.detail.names[preview.inviter] = preview.inviterName
    save(held)
  }

  /// - Returns: the invite's id.
  private func claim(_ token: String, in team: String) async throws(TeamServerError) -> String {
    var isAgain = false
    while true {
      do throws(TeamServerError) { return try await account.api.forOneSync().claim(token, in: team).inviteId } catch {
        guard case .refused(let refusal) = error, refusal.isBusy, !isAgain else { throw error }
        isAgain = true
        try? await time.sleep(time.now() + .seconds(1))
      }
    }
  }

  /// Whether the account can read the record of a team, which only somebody can who is in it or took an invite.
  private func isIn(_ team: String, _ api: TeamServer) async throws(TeamObstacle) -> Bool {
    do {
      _ = try await api.chain(team, from: 0)
      return true
    } catch {
      guard error.deniesAccess else { throw TeamObstacle(error) }
      return false
    }
  }

  /// Changes what is kept of the invite that the account came by.
  func change(_ held: Held, to invite: TeamVault.Invite?) throws {
    guard !isOver, invite != held.invite else { return }
    if let invite {
      try vault.write(invite, as: .invite, of: held.place)
    } else {
      try vault.delete(.invite, of: held.place)
    }
    held.invite = invite
  }
}
