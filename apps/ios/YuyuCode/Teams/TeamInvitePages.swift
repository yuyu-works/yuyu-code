import AuthenticationServices
import Observation
import SwiftUI
import YuyuKit
import os

// An invite to a team, as whoever got it sees it: which server it is from, signing in there, what it is for, and
// whether they take it. Nothing is asked of a server but the one in use, and nothing changes before they do.

/// An invite and how far the user got with it.
@Observable
final class TeamInvite {
  enum Page {
    /// Nothing is filled in yet.
    case paste
    /// What was filled in is no invite, or half of one.
    case unread(isLink: Bool)
    /// A code does not say which server it is from.
    case whichServer
    /// It is from a server that is not on this phone. Without an address it may be the official service's too, where
    /// that is an option.
    case newServer(origin: String?, official: Official?)
    /// It is the official service's, while a company server is in use.
    case elsewhere
    case unsupported
    case blocked
    case signIn(ServerInstance)
    case loading
    case preview(TeamPreview)
    /// This account is in the team already.
    case member(TeamDetail)
    case declined(team: String)
    case stopped(TeamObstacle)
  }

  /// How to get to the official service from here.
  enum Official { case signIn, switchBack }

  /// As typed, pasted or opened.
  var text: String
  private(set) var isBusy = false
  /// The server does not answer, and what the user asked for goes on once it does.
  private(set) var isHeldUp = false
  /// Why the last sign-in did not finish.
  private(set) var trouble: TeamTrouble?
  private var invitation: TeamInvitation?
  private var isUnread = false
  /// The server that the user says a code is from.
  private var chosen: ServerInstance.ID?
  /// Whether the official service says that an invite for a server unknown here is for it.
  private var isOfficials: Bool?
  private var preview: TeamPreview?
  private var declined: String?
  private var obstacle: TeamObstacle?

  @ObservationIgnored let app: AppModel
  @ObservationIgnored private var isClosed = false

  init(_ text: String, app: AppModel) {
    self.text = text
    self.app = app
    if !text.isEmpty { read() }
  }

  // MARK: - Where it stands

  var page: Page {
    #if DEBUG
      if let staged { return staged }
    #endif
    if isUnread { return .unread(isLink: TeamInvitation.isIncompleteLink(text)) }
    guard let invitation else { return .paste }
    if let declined { return .declined(team: declined) }
    guard let server = server(of: invitation) else { return pageWithoutServer(of: invitation) }
    if !app.companyServersEnabled && (!server.isOfficial || server.id != app.activeInstance.id) {
      return .unsupported
    }
    guard server.id == app.activeInstance.id else {
      return !server.isOfficial ? .signIn(server) : app.canUseOwnComputers ? .elsewhere : .blocked
    }
    guard app.account.isSignedIn, obstacle != .signInNeeded else { return .signIn(server) }
    if let stop { return .stopped(stop) }
    guard let preview else { return .loading }
    if !isBusy, let team = app.teams.team(preview.team), team.ending == nil { return .member(team) }
    return .preview(preview)
  }

  private var stop: TeamObstacle? {
    if app.teams.listNeedsUpdate, obstacle?.isVerificationFailure != true { return .updateRequired }
    return obstacle
  }

  private func server(of invitation: TeamInvitation) -> ServerInstance? {
    switch invitation.place {
    case .server(let id):
      app.instances.first { $0.isOfficial ? isOfficials == true : $0.instanceId == id.lowercased() }
    case .site(let origin): app.instances.first { $0.origin == origin }
    case .unsaid: app.companyServersEnabled ? app.instances.first { $0.id == chosen } : app.activeInstance
    }
  }

  private func pageWithoutServer(of invitation: TeamInvitation) -> Page {
    // No server chooser, setup, switching or company policy pages in a hosted-only build.
    if !app.companyServersEnabled {
      guard app.activeInstance.isOfficial, case .server = invitation.place else { return .unsupported }
      switch HostedTeamGate.inviteStep(
        signedIn: app.account.isSignedIn, needsSignIn: obstacle == .signInNeeded, official: isOfficials
      ) {
      case .signIn: return .signIn(app.activeInstance)
      case .unsupported: return .unsupported
      case .load:
        if let stop { return .stopped(stop) }
        return .loading
      }
    }
    switch invitation.place {
    case .unsaid: return .whichServer
    case .site(let origin):
      // It would be among the servers if it could be used on this phone.
      let isOfficial = CanonicalOrigin.host(of: origin).map(InstanceEgressGuard.isOfficialHost) == true
      return isOfficial ? .blocked : .newServer(origin: origin, official: nil)
    case .server:
      guard app.activeInstance.isOfficial else {
        return .newServer(origin: nil, official: app.canUseOwnComputers ? .switchBack : nil)
      }
      guard app.account.isSignedIn, obstacle != .signInNeeded else {
        return .newServer(origin: nil, official: .signIn)
      }
      if let stop { return .stopped(stop) }
      return isOfficials == nil ? .loading : .newServer(origin: nil, official: nil)
    }
  }

  /// A code is short of the server, and so of what a link says.
  var isCode: Bool { invitation?.place == .unsaid }

  var needsSync: Bool { if case .loading = page { true } else { false } }
  /// The server in use can be asked now, for something that is not known yet.
  var isDue: Bool { if case .loading = page { app.teams.isReady } else { false } }

  // MARK: - What the user does

  func read() {
    forget()
    invitation = TeamInvitation(text)
    isUnread = invitation == nil
  }

  /// Back to the text, which stays.
  func startOver(clears: Bool = false) {
    forget()
    (invitation, isUnread, chosen) = (nil, false, nil)
    if clears { text = "" }
  }

  /// Tries again with the same invite.
  func forget() { (obstacle, trouble, preview, isOfficials) = (nil, nil, nil, nil) }

  func choose(_ server: ServerInstance) { chosen = server.id }

  /// Nothing goes on without its page.
  func close() { isClosed = true }

  func reopen() { isClosed = false }

  /// Reads what the invite is for, from the server that it names and no other.
  func look() async {
    guard let invitation else { return }
    let isUnknown = server(of: invitation) == nil
    do throws(TeamObstacle) {
      if isUnknown {
        let isOfficials = try await app.teams.run { (sync) async throws(TeamObstacle) in
          try await sync.isFor(invitation)
        }
        self.isOfficials = isOfficials
        guard isOfficials else { return }
      }
      preview = try await app.teams.run { (sync) async throws(TeamObstacle) in try await sync.preview(invitation) }
    } catch {
      if !Task.isCancelled { obstacle = error }
    }
  }

  /// Signs in to the server that the invite is from, which is the one in use after that.
  func signIn(to server: ServerInstance, using session: WebAuthenticationSession) async {
    guard !isBusy else { return }
    (isBusy, trouble) = (true, nil)
    defer { isBusy = false }
    let status: AccountStatus
    if server.id == app.activeInstance.id {
      status =
        server.isOfficial
        ? await app.account.signIn(using: session) : await app.signInToCompany(using: session)
    } else {
      let account = app.account(of: server)
      defer { account.stop() }
      status = await account.signIn(using: session) { !self.isClosed }
      if case .signedIn = status {
        // Left in the meantime, so nothing is to change here any more.
        guard !isClosed else { return await account.signOut() }
        do { try app.useSignedInServer(server.id) } catch {
          Logger.server.error("Could not use a server: \(error.localizedDescription)")
          trouble = TeamTrouble(title: yuyuText("Couldn’t switch. Try again."))
        }
      }
    }
    switch status {
    case .signedIn: if obstacle == .signInNeeded { obstacle = nil }
    case .signedOut(_, let failure?): trouble = words(for: failure, on: server)
    default: break
    }
  }

  private func words(for failure: SignInFailure, on server: ServerInstance) -> TeamTrouble {
    guard server.isPrivate else {
      return TeamTrouble(title: String(localized: "Couldn't sign in"), text: failure.notice)
    }
    let words = app.words(
      for: CompanyTrouble(failure, policy: AppModel.policy(of: server, in: app.instanceStore)()),
      server: server.displayTitle, host: server.displayHost)
    return TeamTrouble(title: words.title, text: words.text)
  }

  /// Takes the invite and asks for this phone to be let in.
  ///
  /// - Returns: the team it is for.
  func join() async -> String? {
    guard let preview else { return nil }
    await perform { (sync, invitation) async throws(TeamObstacle) in
      do throws(TeamObstacle) {
        try await sync.join(invitation, as: preview, model: UIDevice.modelName)
      } catch {
        // The invite is taken by now and only the request did not go out, which the team's own pages see to.
        if error != .unreached, await sync.load().contains(where: { $0.id == preview.team && $0.ending == nil }) {
          return
        }
        throw error
      }
    }
    return obstacle == nil && !isClosed ? app.teams.team(preview.team)?.id : nil
  }

  func decline() async {
    guard let preview else { return }
    let isDone = await perform { (sync, invitation) async throws(TeamObstacle) in try await sync.decline(invitation) }
    if isDone { declined = preview.name ?? yuyuText("Unnamed team") }
  }

  /// Does something with the invite, and goes on with it by itself once the server answers.
  @discardableResult
  private func perform(
    _ work: (TeamSync, TeamInvitation) async throws(TeamObstacle) -> Void
  ) async -> Bool {
    guard let invitation, !isBusy else { return false }
    (isBusy, isHeldUp) = (true, false)
    defer { (isBusy, isHeldUp) = (false, false) }
    while !isClosed {
      do throws(TeamObstacle) {
        try await app.teams.run { (sync) async throws(TeamObstacle) in try await work(sync, invitation) }
        return true
      } catch {
        guard error == .unreached else {
          obstacle = error
          return false
        }
        isHeldUp = true
      }
      try? await Task.sleep(for: .seconds(4))
    }
    return false
  }

  #if DEBUG
    private var staged: Page?

    /// Fills the pages for the gallery. Nothing is asked of a server.
    func stage(_ page: Page, text: String) { (staged, self.text) = (page, text) }
  #endif
}

struct TeamInvitePages: View {
  /// Opens the pages that add a server at an address, and runs the closure once it is in use.
  typealias AddServer = (_ address: String, _ finished: @escaping () -> Void) -> Void

  @Bindable var invite: TeamInvite
  let addServer: AddServer
  let go: (TeamFlow?) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession

  var body: some View {
    ZStack {
      Palette.app.ignoresSafeArea()
      page
    }
    .task(id: invite.isDue) { if invite.isDue { await invite.look() } }
    .onAppear { invite.reopen() }
    .onChange(of: invite.needsSync, initial: true) { _, needed in
      if needed { app.teams.prepareInvite() }
    }
    .onDisappear { invite.close() }
  }

  @ViewBuilder private var page: some View {
    switch invite.page {
    case .paste: InvitePastePage(invite: invite, close: close)
    case .unread(let isLink):
      TeamStep(
        reach: .cut, other: .users,
        title: isLink ? yuyuText("This link is incomplete") : yuyuText("Invite code isn’t valid"),
        text: isLink
          ? yuyuText("Copy the whole link, including the part after #.")
          : yuyuText("Check that you pasted the full invite code and chose the matching server, then try again.")
      ) {
        SteadyButton(title: yuyuText("Paste again"), kind: .primary) { invite.startOver(clears: true) }
        closeButton
      }
    case .whichServer: whichServer
    case .newServer(let origin, let official): newServer(at: origin, official: official)
    case .elsewhere:
      let server = app.activeInstance.displayTitle
      TeamStep(
        reach: .asking, other: .users, title: yuyuText("This invite isn’t from \(server)"),
        text: yuyuText(
          "It’s from a team on the official service. Switch back to your computer to see it. That signs you out of \(server)."
        )
      ) {
        SteadyButton(title: yuyuText("Back to my computer"), kind: .primary) { app.useOwnComputers() }
        notNow
      }
    case .unsupported:
      TeamStep(reach: .cut, other: .users, title: yuyuText("This version only supports invites from Yuyu Code.")) { closeButton }
    case .blocked:
      TeamStep(
        reach: .cut, other: .users, title: yuyuText("Your company’s settings don’t allow this invite"),
        text: yuyuText("Ask your company’s IT.")
      ) { closeButton }
    case .signIn(let server): signIn(to: server)
    case .loading:
      TeamStep(reach: .connecting, other: .users, title: yuyuText("Loading invite…")) {
        SteadyButton(title: String(localized: "Cancel"), action: close)
      }
    case .preview(let preview): self.preview(preview)
    case .member(let team):
      TeamStep(
        reach: .joined, other: .users, title: yuyuText("You’re already in this team"),
        text: yuyuText("You don’t need to join again.")
      ) {
        SteadyButton(title: yuyuText("Open \(team.title)"), kind: .primary) {
          close()
          app.teams.open(team.id, on: app.activeInstance)
        }
        closeButton
      }
    case .declined(let team):
      TeamStep(
        reach: .cut, other: .users, title: yuyuText("You didn’t join \(team)"),
        text: yuyuText("Nothing changed on this phone.")
      ) { closeButton }
    case .stopped(.updateRequired): TeamAppUpdate(close: close)
    case .stopped(let obstacle): stopped(obstacle)
    }
  }

  private func close() { go(nil) }

  private var closeButton: some View { SteadyButton(title: String(localized: "Close"), action: close) }
  private var notNow: some View { SteadyButton(title: String(localized: "Not now"), action: close) }

  // MARK: - The server

  private var whichServer: some View {
    TeamStep(
      reach: nil, title: yuyuText("Which server is this invite from?"), back: { invite.startOver() }
    ) {
      TeamChoices(items: app.instances, pick: { invite.choose($0) }) { server in
        TeamTile(icon: server.isOfficial ? .users : .serverStack, size: 34)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: server.displayTitle).font(Typography.body).fontWeight(.medium).foregroundStyle(Palette.ink)
          Text(verbatim: server.displayHost).font(Typography.facts).foregroundStyle(Palette.ink3)
        }
      }
    } actions: {
      if app.addServerNote == nil {
        SteadyButton(title: yuyuText("Add company server")) { add(at: nil) }
      }
      SteadyTextButton(title: String(localized: "Not now"), action: close)
    }
  }

  private func newServer(at origin: String?, official: TeamInvite.Official?) -> some View {
    let host = origin.flatMap(CanonicalOrigin.host)
    return TeamStep(
      reach: .asking, other: .serverStack,
      title: host.map { yuyuText("This invite is from \($0)") }
        ?? yuyuText("You’re not connected to this invite’s server yet"),
      text: host != nil
        ? yuyuText(
          "You haven’t used this server before. Check it, then sign in with your company account to see the invite.")
        : official != nil
          ? yuyuText(
            "For a company team, ask whoever invited you for the server’s address. For any other team, sign in to Yuyu Code."
          )
          : yuyuText(
            "Ask whoever invited you for your company server’s address. You’ll come back here once it’s added."),
      note: invite.trouble.map { [$0.title, $0.text].compactMap(\.self).joined(separator: "\n") }
        ?? yuyuText("The link stays on this phone until you sign in.")
    ) {
      InviteSteps(steps: steps, done: 0)
    } actions: {
      if app.addServerNote == nil {
        SteadyButton(
          title: host == nil ? yuyuText("Add company server") : yuyuText("Check server"), kind: .primary
        ) { add(at: origin) }
      }
      switch official {
      case .signIn:
        SteadyButton(title: String(localized: "Sign in to Kettu")) {
          Task { await invite.signIn(to: app.activeInstance, using: webAuthenticationSession) }
        }
        .disabled(invite.isBusy)
      case .switchBack: SteadyButton(title: yuyuText("Back to my computer")) { app.useOwnComputers() }
      case nil: EmptyView()
      }
      SteadyTextButton(title: String(localized: "Not now"), action: close)
    }
  }

  private var steps: [String] {
    [yuyuText("Check the server"), yuyuText("Sign in with your company account"), yuyuText("Review the invite")]
  }

  /// The pages that add a server are the app's own. This invite comes back once it is in use.
  private func add(at origin: String?) {
    let (app, invite) = (app, invite)
    close()
    addServer(origin ?? "") {
      if invite.isCode { invite.choose(app.activeInstance) }
      app.teams.flow = .invite(invite)
    }
  }

  private func signIn(to server: ServerInstance) -> some View {
    let trouble = invite.trouble
    let leavesComputers = app.activeInstance.isOfficial && !server.isOfficial
    return TeamStep(
      reach: trouble == nil ? .asking : .cut, other: .serverStack,
      title: trouble?.title
        ?? (server.isOfficial
          ? yuyuText("Sign in to Yuyu Code first") : yuyuText("This invite is from \(server.displayHost)")),
      text: trouble.map { $0.text ?? "" }
        ?? (server.isOfficial
          ? yuyuText("Then you’ll see the invite.")
          : yuyuText("Server checked. Sign in with your company account to see the invite.")),
      note: server.isOfficial
        ? nil
        : yuyuText("Next, you’ll be asked if Yuyu Code can use your company’s site to sign in. Choose Continue.")
    ) {
      if !server.isOfficial { InviteSteps(steps: steps, done: 1) }
      if leavesComputers {
        PairingNote(
          text: Text(
            verbatim: yuyuText(
              "Signing in switches you to \(server.displayTitle). Your own computers keep running, and you can switch back any time."
            )))
      }
    } actions: {
      SteadyButton(title: trouble == nil ? yuyuText("Sign in") : yuyuText("Try again"), kind: .primary) {
        Task { await invite.signIn(to: server, using: webAuthenticationSession) }
      }
      .disabled(invite.isBusy || app.account.isSigningIn)
      notNow
    }
  }

  // MARK: - The invite

  private func preview(_ preview: TeamPreview) -> some View {
    let inviter = preview.inviterTitle
    return TimelineView(.periodic(from: .now, by: 30)) { context in
      TeamStep(
        reach: .asking, other: .users,
        title: yuyuText("\(inviter) invited you to \(preview.name ?? yuyuText("Unnamed team"))"),
        text: yuyuText("Check that you know this person and this server before you decide."),
        note: invite.isHeldUp
          ? yuyuText("Can’t reach \(app.activeInstance.nameInText). This picks up once you’re back.")
          : preview.expiresAt?.expiry(from: context.date),
        back: close
      ) {
        TeamFacts(facts: preview.facts(on: app.activeInstance))
        InvitePromises(inviter: inviter)
      } actions: {
        SteadyButton(title: yuyuText("Join team"), kind: .primary) {
          Task {
            guard let team = await invite.join() else { return }
            app.teams.joined()
            if app.phase == .welcome { app.finishWelcome() }
            app.teams.open(team, on: app.activeInstance)
            go(.join(TeamJoin(team, again: false, teams: app.teams)))
          }
        }
        .disabled(invite.isBusy)
        SteadyButton(title: yuyuText("team.invite.decline")) { Task { await invite.decline() } }
          .disabled(invite.isBusy)
      }
    }
  }

  private func stopped(_ obstacle: TeamObstacle) -> some View {
    let trouble: TeamTrouble =
      switch obstacle {
      case .gone where invite.isCode:
        TeamTrouble(
          title: yuyuText("Can’t find this invite"),
          text: yuyuText("Check that you chose the right server. If you did, ask whoever invited you for a new one."))
      case .gone:
        TeamTrouble(
          title: yuyuText("This invite doesn’t work anymore"),
          text: yuyuText(
            "It may have expired, been withdrawn or used, or be for another account. Ask whoever invited you for a new one."
          ))
      case .unreached:
        TeamTrouble(
          title: yuyuText("Can’t reach the server"),
          text: yuyuText("Check your connection and try again. The invite link is still valid."))
      case .anotherTeam:
        TeamTrouble(
          title: yuyuText("This invite doesn’t match the team on the server"),
          text: app.activeInstance.isOfficial ? HostedTeamWords.badLink : yuyuText(
            "We stopped, and you haven’t joined. Don’t use this link again. Tell whoever invited you and your company’s IT."
          ))
      case .badRecord:
        TeamTrouble(
          title: yuyuText("The team record on the server didn’t pass the check"),
          text: app.activeInstance.isOfficial ? HostedTeamWords.badRecord : yuyuText("We stopped, and you haven’t joined. Tell whoever invited you and your company’s IT."))
      case .refused:
        TeamTrouble(
          title: yuyuText("Something went wrong on the server"),
          text: app.activeInstance.isOfficial ? HostedTeamWords.retry : yuyuText("Try again in a bit, and ask IT if it keeps happening."))
      default: obstacle.trouble(in: yuyuText("the team"), hosted: app.activeInstance.isOfficial)
      }
    return TeamStep(reach: .cut, other: .users, title: trouble.title, text: trouble.text) {
      switch obstacle {
      case .gone where invite.isCode:
        SteadyButton(title: yuyuText("Paste again"), kind: .primary) { invite.startOver(clears: true) }
      case .gone, .anotherTeam, .badRecord, .paused, .restoring: EmptyView()
      default: SteadyButton(title: yuyuText("Try again"), kind: .primary) { invite.forget() }
      }
      closeButton
    }
  }
}

extension TeamPreview {
  /// Who sent it, or what they are in the team, by its record.
  fileprivate var inviterTitle: String {
    inviterName ?? inviterRole?.title ?? yuyuText("The inviter")
  }

  fileprivate func facts(on server: ServerInstance) -> [TeamFact] {
    let role = inviterName == nil ? nil : inviterRole?.badge
    var facts = [
      TeamFact(yuyuText("Server"), server.displayTitle, note: server.isOfficial ? nil : server.displayHost),
      TeamFact(
        yuyuText("Invited by"), role.map { yuyuText("team.person.role \(inviterTitle) \($0)") } ?? inviterTitle,
        note: isChecked ? yuyuText("Verified against the team record") : nil),
    ]
    if let project { facts.append(TeamFact(yuyuText("team.invite.project"), project)) }
    guard !server.isOfficial else { return facts }
    facts.append(
      TeamFact(
        yuyuText("Who can decrypt"),
        recovery.isByCompany
          ? yuyuText(
            "Your company can recover it: two people approve, it goes to one chosen device, and it’s always on record.")
          : yuyuText("Only members’ devices. Not the server, not your company."),
        note: isChecked ? nil : yuyuText("Not checked yet. You’ll confirm it after approval.")))
    return facts
  }
}

extension TeamRole {
  /// At the start of a sentence, for somebody without a name.
  fileprivate var title: String? {
    switch self {
    case .owner: yuyuText("team.start.owner")
    case .admin: yuyuText("team.start.admin")
    case .member: nil
    }
  }
}

extension Date {
  /// "Expires in 47 h". It never says that it is over, which is for the server to say.
  fileprivate func expiry(from now: Date) -> String {
    let minutes = Int(timeIntervalSince(now) / 60)
    return minutes >= 60
      ? yuyuText("Expires in \(minutes / 60) h")
      : minutes > 0 ? yuyuText("Expires in \(minutes) min") : yuyuText("Expiring soon")
  }
}

// MARK: - Its parts

/// Where a link or a code goes that did not open by itself.
private struct InvitePastePage: View {
  @Bindable var invite: TeamInvite
  let close: () -> Void
  @FocusState private var isTyping: Bool

  var body: some View {
    let isEmpty = invite.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    TeamStep(
      reach: nil, title: yuyuText("Paste an invite link"), text: yuyuText("Paste an invite link or an invite code."),
      note: yuyuText("Nothing changes, and nobody gets your phone, until you choose Join team.")
    ) {
      VStack(alignment: .leading, spacing: 12) {
        TextField(
          text: $invite.text, prompt: Text(verbatim: "https://yuyu.example.com/team/invite#…"), axis: .vertical
        ) {
          Text("Link", tableName: "Yuyu")
        }
        .font(Typography.mono(15, relativeTo: .callout))
        .focused($isTyping)
        .lineLimit(3...6)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .submitLabel(.go)
        .onChange(of: invite.text) { _, text in
          // A field that grows takes the return key as another line.
          guard text.contains(where: \.isNewline) else { return }
          invite.text = text.filter { !$0.isNewline }
          if !invite.text.isEmpty { invite.read() }
        }
        HStack(spacing: 8) {
          SetupPasteButton { invite.text = $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .buttonBorderShape(.roundedRectangle(radius: 9))
            .controlSize(.small)
          if !isEmpty {
            Button {
              invite.text = ""
              isTyping = true
            } label: {
              Text("Clear", tableName: "Yuyu")
            }
            .buttonStyle(.ghost(.small))
          }
        }
      }
      .padding(16)
      .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    } actions: {
      SteadyButton(title: yuyuText("View invite"), kind: .primary) { invite.read() }.disabled(isEmpty)
      SteadyButton(title: String(localized: "Cancel"), action: close)
    }
  }
}

/// What is left to do before the invite can be seen.
private struct InviteSteps: View {
  let steps: [String]
  let done: Int

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
        HStack(alignment: .firstTextBaseline, spacing: 12) {
          Group {
            if index < done {
              Image(icon: .check).font(.system(size: 12, weight: .bold)).foregroundStyle(Palette.success)
            } else {
              Text(index + 1, format: .number).font(.footnote.weight(.semibold))
                .foregroundStyle(index == done ? Palette.control : Palette.ink3)
            }
          }
          .frame(width: 22, height: 22)
          .background(index < done ? Palette.successTint : Palette.app, in: Circle())
          .accessibilityHidden(true)
          Text(verbatim: step)
            .fontWeight(index == done ? .medium : .regular)
            .foregroundStyle(index == done ? Palette.ink : Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(index < done ? Text("Done") : Text(verbatim: ""))
      }
    }
    .font(.subheadline)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
  }
}

/// What joining means for the user, and what it does not.
private struct InvitePromises: View {
  let inviter: String

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("After you join", tableName: "Yuyu").font(.subheadline.weight(.semibold)).foregroundStyle(Palette.ink)
        .accessibilityAddTraits(.isHeader)
      if YuyuBrand.TEAM_TASKS {
        promise(
          yuyuText("Your computer is never handed over to anyone"),
          yuyuText("Every task waits for your review and confirmation before running on your computer."))
      }
      promise(
        yuyuText("Your own skills, prompts, memory and sessions stay private"),
        yuyuText("The team can’t see or change them."))
      let note = yuyuText("Until then, only IDs and status are shown.")
      if YuyuBrand.TEAM_TASKS {
        promise(yuyuText("Task details unlock once \(inviter) checks your device"), note)
      } else {
        promise(yuyuText("You’ll see shared skills and prompts once \(inviter) checks your device"), note)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.top, 22)
    .padding(.horizontal, 4)
  }

  private func promise(_ title: String, _ note: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Image(icon: .check).font(Typography.icon(14, .semibold)).foregroundStyle(Palette.success)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: title).font(.subheadline).foregroundStyle(Palette.ink)
        Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3)
      }
      .fixedSize(horizontal: false, vertical: true)
    }
    .accessibilityElement(children: .combine)
  }
}
