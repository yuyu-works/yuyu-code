import AuthenticationServices
import SwiftUI
import YuyuKit

/// The steps of a first launch.
enum OnboardingStep: String {
  case welcome, choose, signIn, deviceLimit, computers, install, notifications, localNetwork, scan

  /// The stage's height on a 6.3-inch iPhone.
  var stage: CGFloat {
    switch self {
    case .welcome: 540
    case .choose: 250
    case .computers: 180
    case .signIn: 380
    case .deviceLimit: 300
    case .install: 290
    case .notifications: 200
    case .localNetwork: 330
    case .scan: 320
    }
  }
}

/// How Kettu is used from this device: through a Kettu account, or Local, which reaches computers
/// only over the user's own network and sends nothing through Kettu's servers.
enum OnboardingWay: String {
  case account, local
}

/// A first launch, as the desktop app's onboarding: the step's picture over its sea scene,
/// centered with its words, and its buttons at the bottom. Steps change with the house
/// blur-rise. Leaving midway comes back to the same step.
struct WelcomeView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @AppStorage("onboardingSteps") private var savedSteps = ""
  @AppStorage("onboardingWay") private var savedWay = ""
  @State private var steps: [OnboardingStep] = [.welcome]
  @State private var way: OnboardingWay?
  /// The card chosen on the choice step, before Continue makes it the way.
  @State private var choice: OnboardingWay?
  @State private var forward = true
  @State private var failure: SignInFailure?
  @State private var pairing: PairingStart?
  /// The pages on top of the steps, which add a company server.
  @State private var serverPath: [AppRoute] = []
  @State private var restored = false

  private var step: OnboardingStep { steps.last ?? .welcome }
  private var previous: OnboardingStep? { steps.dropLast().last }

  var body: some View {
    if app.companyServersEnabled {
      NavigationStack(path: $serverPath) {
        pages
          .toolbar(.hidden, for: .navigationBar)
          .navigationDestination(for: AppRoute.self) { RouteView(route: $0) }
      }
      .tint(Palette.control)
    } else {
      pages
    }
  }

  private var pages: some View {
    GeometryReader { proxy in
      let stage = onboardingStageHeight(design(in: proxy), in: proxy)
      ZStack(alignment: .top) {
        OnboardingInk.page
        content
          .environment(\.onboardingPicture, OnboardingPictureSlot(height: (stage * 0.66).rounded()) { stageView })
          .padding(.top, proxy.safeAreaInsets.top + 54)
          .padding(.leading, proxy.safeAreaInsets.leading)
          .padding(.trailing, proxy.safeAreaInsets.trailing)
          .padding(.bottom, proxy.safeAreaInsets.bottom)
          .id(step)
          .transition(stepTransition)
      }
      .ignoresSafeArea(.container)
    }
    .overlay(alignment: .topLeading) {
      if steps.count > 1 {
        StartCornerButton(icon: .back, label: "Back", action: back)
          .padding(.leading, 16)
          .padding(.top, 2)
          .kettuClearsWindowControls()
          .transition(.opacity)
      }
    }
    .overlay(alignment: .topTrailing) {
      if step == .welcome {
        OnboardingLanguageButton()
          .padding(.trailing, 16)
          .padding(.top, 6)
          .transition(.opacity)
      }
    }
    .overlay(alignment: .leading) {
      // The system's swipe back, for a flow that changes its steps in place.
      if steps.count > 1 {
        Color.clear
          .frame(width: 20)
          .contentShape(Rectangle())
          .gesture(
            DragGesture(minimumDistance: 16).onEnded { drag in
              if drag.translation.width > 60 && abs(drag.translation.height) < 90 { back() }
            })
      }
    }
    .alert(
      "Couldn't sign in", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
      presenting: failure
    ) { _ in
      Button("OK", role: .cancel) {}
    } message: { failure in
      Text(failure.notice)
    }
    .modifier(PairingCover(request: $pairing, onboarding: way ?? .local, close: pairingClosed))
    .modifier(TeamCover(isScanning: pairing != nil, addServer: addCompanyServer))
    .alert(
      "Marketplace",
      isPresented: Binding(get: { app.marketplaceNotice != nil }, set: { if !$0 { app.marketplaceNotice = nil } }),
      presenting: app.marketplaceNotice
    ) { _ in
      Button("OK", role: .cancel) {}
    } message: { notice in
      Text(verbatim: notice)
    }
    .onOpenURL { if !app.openMarketplaceLink($0) && !app.openInvite($0) { app.openPairing($0) } }
    .onChange(of: app.lock.locked && app.pairingLinks.hasTarget ? nil : app.openedPairing?.id, initial: true) { _, id in
      // A link opened from another app takes the place of a pairing page already open.
      guard id != nil, let request = app.openedPairing else { return }
      app.openedPairing = nil
      pairing = request
    }
    .onAppear(perform: restore)
    .onChange(of: steps) { savedSteps = steps.map(\.rawValue).joined(separator: ",") }
    .onChange(of: way) { savedWay = way?.rawValue ?? "" }
  }

  // MARK: Steps

  /// How tall the step's picture is drawn. It gives way to the link for a company server, so that both ways to
  /// use the app still show whole.
  private func design(in proxy: GeometryProxy) -> CGFloat {
    guard step == .choose, app.companyServersEnabled else { return step.stage }
    let screen = proxy.size.height + proxy.safeAreaInsets.top + proxy.safeAreaInsets.bottom
    return min(step.stage, max(120, screen - 684))
  }

  /// The step's picture over its sea scene, in a card above the step's words.
  private var stageView: AnyView {
    switch step {
    case .welcome: AnyView(OnboardingStage(sea: OnboardingSeaPage.welcome.sea) { WelcomePicture() })
    case .choose: AnyView(OnboardingStage(sea: OnboardingSeaPage.choose.sea) { ChoosePicture() })
    case .signIn: AnyView(OnboardingStage(sea: OnboardingSeaPage.signIn.sea, design: 360) { SignInPicture() })
    case .deviceLimit:
      AnyView(OnboardingStage(sea: OnboardingSeaPage.deviceLimit.sea, design: 210) { DevicesPicture() })
    case .computers:
      AnyView(OnboardingStage(sea: OnboardingSeaPage.computers.sea, design: 180, headroom: 36) { ComputersPicture() })
    case .install: AnyView(OnboardingStage(sea: OnboardingSeaPage.install.sea, design: 260) { DownloadPicture() })
    case .notifications:
      AnyView(OnboardingStage(sea: OnboardingSeaPage.notifications.sea, design: 200) { LockScreenPicture() })
    case .localNetwork:
      AnyView(OnboardingStage(sea: OnboardingSeaPage.localNetwork.sea, design: 330) { NetworkPicture() })
    case .scan: AnyView(OnboardingStage(sea: OnboardingSeaPage.scan.sea, design: 210) { AddDevicePicture() })
    }
  }

  @ViewBuilder private var content: some View {
    switch step {
    case .welcome:
      OnboardingWelcome(start: start)
    case .choose:
      OnboardingChoose(
        choice: choice, pick: pick, next: chosen,
        addCompanyServer: app.companyServersEnabled ? { addCompanyServer() } : nil)
    case .signIn:
      OnboardingSignIn(progress: progress(2), signIn: signIn)
    case .deviceLimit:
      OnboardingDeviceLimit(progress: progress(2), signIn: signIn, useLocal: useLocal)
    case .computers:
      OnboardingComputers(
        progress: progress(3), pair: { pairing = PairingStart(pasting: $0) }, install: { go(.install) },
        none: { replace(.install) }, signedOut: signInAgain, next: afterComputers, skip: finish)
    case .install:
      OnboardingInstall(
        progress: progress(3), way: way ?? .account, found: { previous == .computers ? back() : replace(.computers) },
        signedOut: signInAgain,
        skip: finish, scan: { previous == .scan ? back() : go(.scan) })
    case .notifications:
      OnboardingNotifications(progress: progress(4), done: finish)
    case .localNetwork:
      OnboardingLocalNetwork(progress: progress(2)) {
        app.markLocalNetworkNoteShown()
        go(.scan)
      }
    case .scan:
      OnboardingScan(progress: progress(3), scan: { pairing = PairingStart() }, install: { go(.install) })
    }
  }

  /// "2 of 4": the account has sign-in and notifications, Local neither.
  private func progress(_ at: Int) -> (Int, Int) {
    (at, way == .local ? 3 : 4)
  }

  private var stepTransition: AnyTransition {
    if reduceMotion { return .opacity.animation(.easeInOut(duration: 0.25)) }
    return .asymmetric(
      insertion: .modifier(
        active: OnboardingRise(amount: 1, up: forward), identity: OnboardingRise(amount: 0, up: forward)),
      removal: .opacity.animation(.easeOut(duration: 0.16)))
  }

  private var motion: Animation {
    reduceMotion ? .easeInOut(duration: 0.25) : .timingCurve(0.22, 1, 0.36, 1, duration: 0.42)
  }

  private func go(_ next: OnboardingStep) {
    forward = true
    withAnimation(motion) { steps.append(next) }
  }

  private func replace(_ next: OnboardingStep) {
    forward = true
    withAnimation(motion) { steps[steps.count - 1] = next }
  }

  private func back() {
    guard steps.count > 1 else { return }
    forward = false
    withAnimation(motion) { steps.removeLast() }
  }

  // MARK: What the steps do

  /// Straight to the company's server where device management allows no other.
  private func start() {
    guard app.companyServersEnabled, let managed = app.instanceStore.managedConfig, !managed.allowOfficial else {
      return go(.choose)
    }
    if managed.isMalformed { serverPath = [.you(.serverState)] } else { addCompanyServer() }
  }

  /// These steps end once the user is signed in to the server; until then they are there to go back to.
  private func addCompanyServer(at address: String = "", then: @escaping () -> Void = {}) {
    let flow = AddServerFlow(app: app, path: $serverPath, onboarding: true, address: address) {
      finish()
      then()
    }
    serverPath = [.addServer(flow.firstPage)]
  }

  private func pick(_ way: OnboardingWay) {
    withAnimation(.easeInOut(duration: 0.45)) { choice = way }
  }

  private func chosen() {
    guard let choice else { return }
    way = choice
    switch choice {
    case .account:
      app.localMode = false
      go(app.account.isSignedIn ? .computers : .signIn)
    case .local:
      app.localMode = true
      if app.account.isSignedIn { Task { await app.account.signOut() } }
      go(app.localNetworkNoteShown ? .scan : .localNetwork)
    }
  }

  /// Signs in through the website, then lists the account's computers, or says why it did not.
  /// Going back from the computers skips signing in, which is done.
  private func signIn() {
    Task {
      switch await app.account.signIn(using: webAuthenticationSession) {
      case .signedIn:
        forward = true
        withAnimation(motion) {
          steps.removeAll { $0 == .signIn || $0 == .deviceLimit }
          steps.append(.computers)
        }
      case .signedOut(_, .deviceLimit?): if step != .deviceLimit { go(.deviceLimit) }
      case .signedOut(_, let failed?): failure = failed
      default: break
      }
    }
  }

  /// The account's steps after it was signed out, as while the onboarding was left midway.
  private func signInAgain() {
    forward = true
    withAnimation(motion) { steps = [.welcome, .choose, .signIn] }
  }

  private func useLocal() {
    choice = .local
    way = .local
    app.localMode = true
    forward = true
    withAnimation(motion) { steps = [.welcome, .choose, app.localNetworkNoteShown ? .scan : .localNetwork] }
  }

  /// Notifications only when a computer that can send them was paired.
  private func afterComputers() {
    if app.hosts.contains(where: HostNotificationChoices.offered(by:)) {
      go(.notifications)
    } else {
      finish()
    }
  }

  /// A computer added on the Local way, or from a link opened before any choice, ends the
  /// onboarding; on the account's way its row turns to Paired. Home takes the step's place before
  /// the pairing page slides away, so the step does not show again under it.
  private func pairingClosed() {
    if way != .account && !app.hosts.isEmpty { finish() }
    pairing = nil
  }

  private func finish() {
    savedSteps = ""
    savedWay = ""
    app.finishWelcome()
  }

  /// The step left last time, short of notifications, which need the computers paired then.
  private func restore() {
    guard !restored else { return }
    restored = true
    way = OnboardingWay(rawValue: savedWay)
    choice = way
    let saved = savedSteps.split(separator: ",").compactMap { OnboardingStep(rawValue: String($0)) }
    let kept = Array(saved.prefix { $0 != .notifications })
    if kept.first == .welcome, kept.count > 1 { steps = kept }
  }
}

/// The house blur-rise: the step's words and buttons rise 10 pt out of a soft blur, or settle from
/// above going back.
struct OnboardingRise: ViewModifier {
  let amount: Double
  let up: Bool

  func body(content: Content) -> some View {
    content
      .blur(radius: 5 * amount)
      .offset(y: (up ? 10 : -10) * amount)
      .opacity(1 - amount)
  }
}

/// The interface's language on the welcome step, as in Settings › Language.
private struct OnboardingLanguageButton: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    Menu {
      Picker(selection: Binding(get: { app.language }, set: { app.language = $0 })) {
        ForEach(AppLanguage.allCases) { choice in
          choice.title.tag(choice)
        }
      } label: {
        Text("Language")
      }
    } label: {
      HStack(spacing: 5) {
        Image(icon: .language).font(.system(size: 18))
        app.language.shownName.font(.subheadline.weight(.medium))
        Image(icon: .chevronDown).font(.system(size: 14))
      }
      .foregroundStyle(Palette.ink)
      .padding(.horizontal, 14)
      .frame(height: 36)
      .yuyuGlass(in: Capsule(), interactive: true)
    }
    .accessibilityLabel("Language")
  }
}
