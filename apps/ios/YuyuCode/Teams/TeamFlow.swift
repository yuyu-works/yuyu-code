import AuthenticationServices
import Observation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import YuyuKit

// What covers the screen while a device comes to a team, and what is said when something does not work out.

/// What covers the screen for a team. One can go over into another.
enum TeamFlow {
  /// The list itself was blocked, before there was a team page to show.
  case updateRequired
  /// This phone asks to be let in.
  case join(TeamJoin)
  /// The user lets another device in.
  case approve(TeamApproval)
  /// Somebody was invited.
  case invite(TeamInvite)
}

/// Shows it over all pages. It is kept by the teams' model, so that it goes on from the welcome pages to the tabs.
struct TeamCover: ViewModifier {
  /// The scanner covers the screen, and what it reads goes on in there.
  let isScanning: Bool
  let addServer: TeamInvitePages.AddServer
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    let teams = app.teams
    let isPresented = Binding(
      get: { teams.flow != nil && !isScanning }, set: { if !$0, !isScanning { teams.flow = nil } })
    content.fullScreenCover(isPresented: isPresented) {
      TeamFlowPages(addServer: addServer).progressViewStyle(.dots)
    }
  }
}

/// The pages of the flow there is, which stay to be seen while their cover closes.
struct TeamFlowPages: View {
  var addServer: TeamInvitePages.AddServer = { _, _ in }
  var closed: () -> Void = {}
  @Environment(AppModel.self) private var app
  @State private var last: TeamFlow?
  @State private var title = ""
  @State private var didClose = false

  private func closeOnce() {
    guard !didClose else { return }
    didClose = true
    closed()
  }

  var body: some View {
    ZStack {
      if let flow = app.teams.flow ?? last {
        let go = { (next: TeamFlow?) in
          guard !didClose else { return }
          if next == nil { last = flow }
          app.teams.flow = next
          if next == nil { closeOnce() }
        }
        switch flow {
        case .updateRequired: TeamAppUpdate(close: { go(nil) })
        case .join(let join) where join.obstacle == .updateRequired || app.teams.team(join.team)?.requiresUpdate == true:
          TeamAppUpdate(close: { go(nil) }, team: app.teams.team(join.team))
        case .approve(let approval) where approval.needsUpdate:
          TeamAppUpdate(close: { go(nil) })
        case .join(let join): TeamJoinPages(join: join, go: go).id(ObjectIdentifier(join))
        case .approve(let approval): TeamApprovalPages(approval: approval, go: go).id(ObjectIdentifier(approval))
        case .invite(let invite):
          TeamInvitePages(invite: invite, addServer: addServer, go: go).id(ObjectIdentifier(invite))
        }
      }
    }
    // The scanner owns its cover even when switching accounts ends approval without a tap.
    .onChange(of: app.teams.flow == nil && last == nil, initial: true) { _, empty in
      if empty { closeOnce() }
    }
    .onPreferenceChange(TeamStepTitle.self) { title = $0 }
    // A step may change without a tap, when the other device goes on.
    .onChange(of: title) { before, now in
      if !before.isEmpty, !now.isEmpty { AccessibilityNotification.Announcement(now).post() }
    }
    .yuyuProtectedSurface()
    .interactiveDismissDisabled()
  }
}

extension AppModel {
  /// Starts letting this phone into a team, or goes on with it.
  func join(_ team: String, again: Bool = false) {
    teams.flow = .join(TeamJoin(team, again: again, teams: teams))
  }

  /// Starts letting a device into a team: one of the user's own by the code it shows, somebody else's by digits. With
  /// none it is whichever shows its code.
  func approve(_ device: TeamWaitingDevice?, in team: String) {
    teams.flow = .approve(TeamApproval(device, in: team, teams: teams))
  }

  /// Whether there are computers to go back to from a team.
  var canLeaveTeam: Bool { !showsCompanyHome || canUseOwnComputers }

  /// Shows the computers in place of a team.
  func leaveTeam() { if showsCompanyHome { useOwnComputers() } else { teams.close() } }

  /// Opens the user's devices in a team, over its home.
  func openTeamDevices(_ team: String) {
    teams.open(team, on: activeInstance)
    open(.team(TeamRoute(team: team, page: .devices)))
  }

  func openTeamInput(_ text: String) -> Bool {
    switch HostedTeamGate.input(text, enabled: teamInstancesEnabled, sample: isSample) {
    case .approval: teams.flow = .approve(TeamApproval(code: text, teams: teams))
    case .invite: openInvite(text)
    case nil: return false
    }
    return true
  }

  /// Starts with an invite. A link only fills it in.
  func openInvite(_ text: String = "") { teams.flow = .invite(TeamInvite(text, app: self)) }

  /// Takes a link to an invite. False for any other, and while teams are off.
  func openInvite(_ url: URL) -> Bool {
    let native = url.scheme == YuyuBrand.urlScheme && url.host() == "team"
    guard native || url.scheme == "https" else { return false }
    if companyServersEnabled {
      guard native || TeamInvitation(url.absoluteString) != nil else { return false }
    } else {
      guard !isSample, HostedTeamGate.acceptsInvite(url.absoluteString) else { return false }
    }
    switch teams.flow {
    case nil, .invite, .updateRequired:
      interruptPairing()
      openInvite(url.absoluteString)
    // What is under way goes first, since only the user can tell whether it is still needed.
    case .join, .approve: teams.nextInvite = url.absoluteString
    }
    return true
  }
}

extension UIDevice {
  /// "iPhone 15", or "iPhone" where iOS does not say which one it is.
  static let modelName: String = {
    var system = utsname()
    uname(&system)
    let machine = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    let code = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine
    let codes = UTTagClass(rawValue: "com.apple.device-model-code")
    return UTType(tag: code, tagClass: codes, conformingTo: nil)?.localizedDescription ?? current.model
  }()
}

// MARK: - What did not work out

/// What a page says when something did not work out.
struct TeamTrouble: Equatable {
  let title: String
  var text: String?

  static var damagedKey: TeamTrouble {
    TeamTrouble(
      title: yuyuText("The key we received doesn’t work"),
      text: yuyuText("Updating the team’s keys fixes it, and nobody’s work is interrupted."))
  }
}

extension TeamObstacle {
  /// What to say of it wherever it comes up, on a page of its own.
  func trouble(in team: String, hosted: Bool) -> TeamTrouble {
    switch self {
    case .updateRequired: TeamTrouble(title: TeamAppUpdate.title)
    case .cannotKeep:
      TeamTrouble(
        title: yuyuText("This phone can’t store team keys right now"),
        text: yuyuText("Restart it and try again. If that doesn’t help, use a computer for now."))
    case .tooManyDevices:
      TeamTrouble(
        title: yuyuText("You’ve reached the device limit in \(team)"),
        text: yuyuText(
          "Each person can have 20. Revoke one you don’t use on an approved device or on the web, then request again."))
    case .restoring:
      TeamTrouble(
        title: hosted ? yuyuText("The team is being restored") : yuyuText("Your company is restoring the server"),
        text: yuyuText("You can read, but not change anything for now. It picks up on its own."))
    case .paused:
      TeamTrouble(
        title: yuyuText("Team actions are paused for safety"),
        text: yuyuText("The team record didn’t pass this phone’s safety check. You can still read what’s saved."))
    case .signInAgain:
      TeamTrouble(title: yuyuText("To keep things safe, sign in to this server again, then try once more."))
    default:
      TeamTrouble(
        title: yuyuText("This can’t be done right now"),
        text: hosted ? HostedTeamWords.retry : yuyuText("Try again in a bit, and ask your company’s IT if it keeps happening."))
    }
  }
}

/// Signs in to the server again, for the pages that go on afterwards.
struct TeamSignInButton: View {
  @Environment(AppModel.self) private var app
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  var done: () -> Void = {}

  var body: some View {
    SteadyButton(title: yuyuText("Sign in again"), kind: .primary) {
      Task {
        let status =
          app.activeInstance.isPrivate
          ? await app.signInToCompany(using: webAuthenticationSession)
          : await app.account.signIn(using: webAuthenticationSession)
        guard case .signedIn = status else { return }
        app.teams.restart()
        done()
      }
    }
    .disabled(app.account.isSigningIn)
  }
}

/// Sends somebody a word with the system's own sheet. `sent` runs only when it went out.
struct TeamRemindButton: View {
  let name: String
  let message: String
  let sent: () -> Void
  @State private var isSharing = false

  var body: some View {
    SteadyButton(title: yuyuText("Remind \(name)"), icon: .share, kind: .primary) { isSharing = true }
      .sheet(isPresented: $isSharing) {
        ShareText(text: message) {
          isSharing = false
          if $0 { sent() }
        }
        .ignoresSafeArea()
        .presentationDetents([.medium, .large])
      }
  }
}

private struct ShareText: UIViewControllerRepresentable {
  let text: String
  let done: (Bool) -> Void

  func makeUIViewController(context: Context) -> UIActivityViewController {
    let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
    sheet.completionWithItemsHandler = { _, isDone, _, _ in done(isDone) }
    return sheet
  }

  func updateUIViewController(_ sheet: UIActivityViewController, context: Context) {}
}
