import AuthenticationServices
import SwiftUI
import UIKit
import YuyuKit
import os

// What Home, the iPad's detail column and the server's own page say while a company server is in use: what keeps
// it from being used, with the way on, or that there are no teams there yet.

/// A wide button whose words wrap instead of being cut, as at the largest text sizes.
struct WideButton: View {
  let title: String
  var icon: ImageResource?
  var kind = YuyuButtonStyle.Kind.secondary
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 6) {
        if let icon { Image(icon: icon).accessibilityHidden(true) }
        Text(verbatim: title)
          .lineLimit(nil)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.vertical, 8)
      }
    }
    .buttonStyle(YuyuButtonStyle(kind: kind, size: .large, fill: true))
  }
}

/// One message on a page: its mark, what happened, what to do, and the buttons right under it.
struct CompanyMessage<Actions: View>: View {
  let words: CompanyWords
  @ViewBuilder var actions: Actions

  var body: some View {
    VStack(spacing: 0) {
      CompanyMessageHead(words: words)
      VStack(spacing: 10) { actions }
        .padding(.horizontal, 24)
        .padding(.top, 24)
      if let note = words.note {
        Text(verbatim: note)
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 24)
          .padding(.top, 14)
      }
    }
    .frame(maxWidth: 460)
    .frame(maxWidth: .infinity)
    .padding(.top, 36)
    .padding(.bottom, 44)
  }
}

struct CompanyMessageHead: View {
  let words: CompanyWords

  var body: some View {
    StartCenterHead(title: Text(verbatim: words.title), detail: words.text.map { Text(verbatim: $0) }) {
      Tile(icon: words.icon, tone: words.tone, size: .large)
    }
  }
}

extension CompanyAction {
  var title: String {
    switch self {
    case .retry, .tryToSignIn: yuyuText("Try again")
    case .checkAgain: yuyuText("Check again")
    case .signIn: yuyuText("Sign in")
    case .signInAgain: yuyuText("Sign in again")
    case .certificate: yuyuText("Check certificate")
    case .howToInstall: yuyuText("See how")
    case .checkForUpdates: yuyuText("Check for updates")
    case .copyDetails: yuyuText("Copy details")
    case .remove: yuyuText("Remove this server…")
    case .add: yuyuText("Next")
    case .chooseServer: yuyuText("Choose a server")
    case .personal: yuyuText("Back to my computer")
    case .signOut: yuyuText("Sign out of company account")
    }
  }
}

/// What keeps the company server in use from being used. It stays while the user tries again, and goes once the
/// server answers.
struct CompanyTroubleView: View {
  let trouble: CompanyTrouble
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @State private var copied = false
  @State private var removing = false
  /// TestFlight did not open, so the page says where updates come from.
  @State private var updatesElsewhere = false

  private var server: ServerInstance { app.activeInstance }
  private var watch: CompanyServerWatch { app.companyWatch }

  var body: some View {
    CompanyMessage(words: app.words(for: trouble, updatesElsewhere: updatesElsewhere)) {
      ForEach(Array(actions.enumerated()), id: \.element) { index, action in
        WideButton(title: title(action), kind: kind(action, first: index == 0)) { perform(action) }
          .disabled(isBusy(action))
      }
    }
    .removesServer(server, isPresented: $removing)
  }

  private var actions: [CompanyAction] {
    let offered = trouble.actions.filter { action in
      switch action {
      case .personal: app.canUseOwnComputers
      case .checkForUpdates: !app.companyManagesDevice
      case .copyDetails: trouble.certificate != nil
      // It can only help where the trouble is that the last sign-in is not renewed.
      case .signInAgain where trouble == .serverError: app.account.renewal.trouble == .serverError
      default: true
      }
    }
    // Never a page with nothing to do.
    return offered.isEmpty ? [.checkAgain] : offered
  }

  private func title(_ action: CompanyAction) -> String {
    switch action {
    case .retry where watch.asked, .checkAgain where watch.asked: yuyuText("Connecting…")
    case .copyDetails where copied: yuyuText("Copied")
    default: action.title
    }
  }

  private func kind(_ action: CompanyAction, first: Bool) -> YuyuButtonStyle.Kind {
    if action == .remove { return .danger }
    return first && action != .signOut ? .primary : .secondary
  }

  private func isBusy(_ action: CompanyAction) -> Bool {
    switch action {
    case .retry, .checkAgain: watch.asked
    case .signIn, .tryToSignIn, .signInAgain: app.account.isSigningIn
    default: false
    }
  }

  private func perform(_ action: CompanyAction) {
    switch action {
    case .retry: watch.restart(asked: true)
    case .checkAgain:
      app.refreshInstancePolicy()
      watch.restart(asked: true)
    case .signIn, .tryToSignIn, .signInAgain:
      Task { await app.signInToCompany(using: webAuthenticationSession) }
    case .certificate, .howToInstall: app.open(.you(.serverCertificate(server.id)))
    case .checkForUpdates: openURL(.updates) { opened in updatesElsewhere = !opened }
    case .copyDetails: copyDetails()
    case .remove: removing = true
    case .add: AddServerFlow.open(in: app)
    case .chooseServer: app.open(.you(.servers))
    case .personal: app.useOwnComputers()
    case .signOut: Task { await app.account.signOut() }
    }
  }

  private func copyDetails() {
    guard let certificate = trouble.certificate else { return }
    UIPasteboard.general.string = certificate.details(origin: server.origin, checked: false)
    copied = true
    Task {
      try? await Task.sleep(for: .seconds(2))
      copied = false
    }
  }
}

extension URL {
  /// Where this app's updates are.
  static let updates = URL(string: "itms-beta://")!
}

extension X509CertificateInfo {
  /// Its facts to send to IT. `checked` says whether its fingerprint was compared with IT's.
  func details(origin: String, checked: Bool) -> String {
    CertificateVerifier.details(
      origin: origin, issuer: issuerSummary, notBefore: notBefore, notAfter: notAfter, sha256: sha256Fingerprint,
      checked: checked)
  }
}

extension View {
  /// Asks before a company server is removed.
  func removesServer(_ server: ServerInstance?, isPresented: Binding<Bool>, removed: @escaping () -> Void = {})
    -> some View
  {
    modifier(RemoveServerAlert(server: server, isPresented: isPresented, removed: removed))
  }
}

private struct RemoveServerAlert: ViewModifier {
  let server: ServerInstance?
  @Binding var isPresented: Bool
  let removed: () -> Void
  @Environment(AppModel.self) private var app
  @State private var isRemoving = false

  func body(content: Content) -> some View {
    content
      .disabled(isRemoving)
      .overlay {
        if isRemoving {
          DotMatrix(phase: .chase, size: 18, tint: Palette.ink3).accessibilityLabel(Text("Loading"))
            .padding(22)
            .raised(.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
      }
      .alert(
        server.map { yuyuText("Remove \($0.name)?") } ?? "", isPresented: $isPresented, presenting: server
      ) { server in
        Button("Cancel", role: .cancel) {}
        Button(yuyuText("Remove"), role: .destructive) {
          let confirmed = CompanyRemoval(
            server, account: AccountStore(scope: server.storageScope), owner: app.removalOwner(of: server))
          Task { await remove(confirmed) }
        }
      } message: { _ in
        Text(
          "This phone forgets its certificate, your sign-in and its team keys. To use it again, you’ll add it, sign in and get approved again.",
          tableName: "Yuyu")
      }
  }

  private func remove(_ confirmed: CompanyRemoval?) async {
    isRemoving = true
    defer { isRemoving = false }
    do {
      guard let confirmed,
        confirmed.matches(
          app.instances.first { $0.id == confirmed.server.id }, owner: app.removalOwner(of: confirmed.server))
      else { throw InstanceStoreError.notFound }
      // The account or the server can change while revocation is underway.
      try await app.teams.leave(confirmed.server) { try app.removeCompanyServer(confirmed) }
      removed()
    } catch {
      Logger.server.error("Could not remove a server: \(error.localizedDescription)")
      app.toast = Toast(message: yuyuText("Couldn’t remove it. Try again."), action: String(localized: "OK")) {}
    }
  }
}

// MARK: - Home

/// Home on a company server with no computer of its own.
struct CompanyHome: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let trouble = app.companyTrouble
    let answered = app.companyWatch.answered && app.teams.isSettled
    ZStack(alignment: .top) {
      if let trouble {
        // A new trouble takes the place of the last one, with no word of it left over.
        CompanyTroubleView(trouble: trouble).id(app.words(for: trouble).title).transition(.opacity)
      } else if app.teams.listNeedsUpdate {
        TeamAppUpdate().padding(16)
      } else if answered {
        noTeams.transition(.opacity)
      } else {
        loading.transition(.opacity)
      }
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: trouble)
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: answered)
  }

  private var words: CompanyWords {
    CompanyWords(
      icon: .users, tone: .neutral, title: yuyuText("No teams here yet"),
      text: yuyuText("When someone sends you an invite link, open it to join."),
      note: app.canUseOwnComputers
        ? yuyuText("Your own computers keep running. Switch back to see them.") : nil)
  }

  private var noTeams: some View {
    VStack(spacing: 0) {
      if let ends = app.companySignInEnds { CompanySignInEnds(ends: ends) }
      CompanyMessage(words: words) { ways }
    }
  }

  @ViewBuilder private var ways: some View {
    WideButton(title: yuyuText("Join with invite link…"), kind: .primary) { app.openInvite() }
    if app.canUseOwnComputers {
      WideButton(title: CompanyAction.personal.title) { app.useOwnComputers() }
    }
  }

  /// The page to come in gray, so nothing moves once it is there.
  private var loading: some View {
    let name = app.activeInstance.name
    let slow = app.companyWatch.slow
    return VStack(spacing: 0) {
      CompanyMessage(words: words) { ways }
        .redacted(reason: .placeholder)
        .disabled(true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Connecting to \(name)…", tableName: "Yuyu"))
      Text(verbatim: yuyuText("Still connecting to \(name)…"))
        .font(Typography.facts)
        .foregroundStyle(Palette.ink3)
        .opacity(slow ? 1 : 0)
        .accessibilityHidden(!slow)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: slow)
    }
  }
}

/// Over Home's list while a company server has computers of its own, which keep working: what is wrong with the
/// server, a tap away from its page.
struct CompanyTroubleBanner: View {
  let trouble: CompanyTrouble
  @Environment(AppModel.self) private var app

  var body: some View {
    let words = app.words(for: trouble)
    Button {
      app.open(.you(.serverState))
    } label: {
      Banner(tone: words.tone, icon: words.icon) {
        HStack(spacing: 8) {
          Text(verbatim: words.title)
            .fontWeight(.medium)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
          Image(icon: .chevronRight).font(Typography.icon(14, .semibold))
        }
      }
    }
    .buttonStyle(.plain)
    .padding(.horizontal, 16)
    .padding(.top, 8)
  }
}

/// One quiet line in the last hour before the company server asks for the browser again.
struct CompanySignInEnds: View {
  let ends: Date
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession

  var body: some View {
    let time = ends.formatted(date: .omitted, time: .shortened)
    let row =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 10))
    row {
      Text(verbatim: yuyuText("You’ll need to sign in to \(app.activeInstance.displayTitle) again at \(time)"))
        .foregroundStyle(Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button {
        Task { await app.signInToCompany(using: webAuthenticationSession) }
      } label: {
        Text(verbatim: yuyuText("Sign in now"))
          .foregroundStyle(Palette.link)
          .padding(.vertical, 12)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .fixedSize()
      .disabled(app.account.isSigningIn)
    }
    .font(Typography.facts)
    .padding(.horizontal, 20)
  }
}

extension View {
  /// Fades the page in once another server takes the place of the one in use.
  func fadesInAfterSwitch() -> some View { modifier(SwitchFade()) }
}

private struct SwitchFade: ViewModifier {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    content.keyframeAnimator(initialValue: 1.0, trigger: reduceMotion ? "" : app.activeInstance.id) { page, opacity in
      page.opacity(opacity)
    } keyframes: { _ in
      MoveKeyframe(0)
      CubicKeyframe(1, duration: 0.2)
    }
  }
}

// MARK: - Its own page

/// What keeps the company server in use from being used, opened from You and the servers page. It closes once
/// nothing does.
struct ServerStateView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let trouble = app.companyTrouble
    Form {
      Section {
        if let trouble {
          CompanyTroubleView(trouble: trouble).id(app.words(for: trouble).title).formBareRow(inset: 0)
        }
      }
    }
    .formPage(Text(verbatim: app.activeInstance.displayTitle))
    .yuyuProtectedSurface()
    .onChange(of: trouble == nil) { _, gone in if gone { dismiss() } }
  }
}
