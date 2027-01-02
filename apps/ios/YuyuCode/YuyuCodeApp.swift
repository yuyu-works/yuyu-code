import SwiftUI
import UIKit
import YuyuKit

@main
struct YuyuCodeApp: App {
  /// First of all, before anything reads a setting: the example's are undone when the app was ended
  /// while it showed.
  private let settings: Void = SampleDefaults().restore()
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @State private var app = AppModel()
  @Environment(\.scenePhase) private var applicationPhase

  // At App scope this phase covers all windows. Store only the category, never the route.
  private var reportActivity: CrashReportStore.Activity? {
    guard applicationPhase == .active, app.phase == .main, !app.lock.locked, app.sample == nil else { return nil }
    if case .artifact = app.paths[.home]?.last { return .artifact }
    return .foreground
  }

  @State private var themeStore = ThemeStore.shared
  @AppStorage("appearance") private var appearance = Appearance.system
  @AppStorage(TextSizeChoice.key) private var textSize = TextSizeChoice.followsIOS
  @AppStorage(TextSizeChoice.replyKey) private var replyTextSize = TextSizeChoice.followsInterface
  @AppStorage(TextSizeChoice.codeKey) private var codeTextSize = TextSizeChoice.followsInterface
  /// The text size the interface was last drawn at; a new one draws every page again, its stacks
  /// kept, since type is measured when a page is drawn.
  @State private var drawnTextSize: Int

  init() {
    // The boot screen's three seconds count from here.
    _ = BootClock.start
    _ = LaunchSignposts.shared
    #if DEBUG
      let deferFonts = LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: UserDefaults.standard.bool(forKey: "welcomeFinished"),
        isBench: SessionBench.isOn,
        hasThemeFontOverrides: Typography.hasThemeFontOverrides
      )
    #else
      let deferFonts = LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: UserDefaults.standard.bool(forKey: "welcomeFinished"),
        isBench: false,
        hasThemeFontOverrides: Typography.hasThemeFontOverrides
      )
    #endif
    Typography.registerFonts(deferRegistration: deferFonts)
    BotFigures.prewarm()
    ProjectIconImageCache.registerSvgRasterizer { svg in
      await BlockRenderer.shared.renderSvg(svg)?.image
    }
    let textSize = UserDefaults.standard.object(forKey: TextSizeChoice.key) as? Int ?? TextSizeChoice.followsIOS
    let replyTextSize =
      UserDefaults.standard.object(forKey: TextSizeChoice.replyKey) as? Int ?? TextSizeChoice.followsInterface
    let codeTextSize =
      UserDefaults.standard.object(forKey: TextSizeChoice.codeKey) as? Int ?? TextSizeChoice.followsInterface
    Typography.sizeTraits = TextSizeChoice.traits(textSize)
    Typography.replySizeTraits = TextSizeChoice.traits(replyTextSize)
    Typography.codeSizeTraits = TextSizeChoice.traits(codeTextSize)
    _drawnTextSize = State(initialValue: textSize)
    LaunchSignposts.shared.markAppInitFinished()
  }

  var body: some Scene {
    WindowGroup {
      #if DEBUG
        if UserDefaults.standard.string(forKey: "KettuGallery") == "requests" {
          RequestGallery()
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .progressViewStyle(.dots)
            .onAppear { themeStore.syncWindowScenes() }
        } else if UserDefaults.standard.string(forKey: "KettuGallery") == "mcp" {
          McpGallery()
            .environment(app)
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .progressViewStyle(.dots)
            .onAppear { themeStore.syncWindowScenes() }
        } else if UserDefaults.standard.string(forKey: "KettuGallery") == "thread" {
          ThreadGallery()
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .progressViewStyle(.dots)
            .onAppear { themeStore.syncWindowScenes() }
        } else if let voiceScene = UserDefaults.standard.string(forKey: "KettuGallery"),
          voiceScene == "voice-composer" || voiceScene == "voice-desktop"
        {
          VoiceGallery(scene: voiceScene)
            .environment(app)
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .progressViewStyle(.dots)
            .onAppear { themeStore.syncWindowScenes() }
        } else if UserDefaults.standard.string(forKey: "KettuGallery") == "board" {
          BoardGallery()
            .modifier(LanguageStage())
            .environment(app)
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .progressViewStyle(.dots)
            .tint(Palette.control)
            .modifier(RootTextStyle())
            .onAppear { themeStore.syncWindowScenes() }
        } else if UserDefaults.standard.string(forKey: "KettuGallery") == "share" {
          ShareGallery()
            .modifier(LanguageStage())
            .environment(app)
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .progressViewStyle(.dots)
            .tint(Palette.control)
            .modifier(RootTextStyle())
            .onAppear { themeStore.syncWindowScenes() }
        } else if PersonalAgentGallery.isStandaloneSheet {
          PersonalAgentSheetGallery(stage: PersonalAgentGallery.stageName)
            .modifier(LanguageStage())
            .environment(app)
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .toggleStyle(.soft)
            .progressViewStyle(.dots)
            .tint(Palette.control)
            .modifier(RootTextStyle())
            .onAppear { themeStore.syncWindowScenes() }
        } else if CardGallery.isOn {
          CardGallery()
        } else if UserDefaults.standard.bool(forKey: "KettuGallery") {
          KitGallery()
            .environment(themeStore)
            .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
            .onAppear { themeStore.syncWindowScenes() }
        } else {
          root
        }
      #else
        root
      #endif
    }
    .onChange(of: reportActivity, initial: true) { _, activity in
      CrashReports.shared.recordActivity(activity)
    }
  }

  private var root: some View {
    WindowSceneRoot(
      shared: app,
      themeStore: themeStore,
      appearance: appearance,
      textSize: textSize,
      replyTextSize: replyTextSize,
      codeTextSize: codeTextSize,
      drawnTextSize: $drawnTextSize
    )
  }
}

/// Lazily caches one per-window `AppModel` per `WindowGroup` scene without performing side effects
/// inside `State(initialValue:)` whenever `YuyuCodeApp.body` re-evaluates.
private final class WindowModelSlot {
  private var model: AppModel?

  func resolve(sharing root: AppModel, draftSlot: Int?) -> AppModel {
    if let model { return model }
    let created = AppModel(sharing: root, draftSlot: draftSlot)
    model = created
    return created
  }
}

/// Hosts one independent `WindowGroup` scene with its own navigation-scoped `AppModel` sharing the
/// single app-wide host/account/store core.
private struct WindowSceneRoot: View {
  let shared: AppModel
  let themeStore: ThemeStore
  let appearance: Appearance
  let textSize: Int
  let replyTextSize: Int
  let codeTextSize: Int
  @Binding var drawnTextSize: Int
  @State private var slot = WindowModelSlot()
  // Scenes can be restored in a different order after the system terminates the app.
  @SceneStorage("newSessionDraftSlot") private var draftSlot: Int?

  var body: some View {
    let windowApp = slot.resolve(sharing: shared, draftSlot: draftSlot)
    let _ = themeStore.generation
    let onlineHostId = themeStore.targetHost(in: windowApp)?.id
    RootView()
      .modifier(LanguageStage())
      .environment(windowApp)
      .environment(themeStore)
      .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
      .toggleStyle(.soft)
      .progressViewStyle(.dots)
      .tint(Palette.control)
      // `.primary`, `.secondary` and `.tertiary` resolve to the kit's three text levels.
      .modifier(RootTextStyle())
      .id(drawnTextSize)
      .onAppear {
        draftSlot = windowApp.newSessionDraftSlot
        TextSizeChoice.apply(textSize)
        TextSizeChoice.applyReply(replyTextSize)
        TextSizeChoice.applyCode(codeTextSize)
        themeStore.syncWindowScenes()
      }
      .onChange(of: themeStore.generation) { _, _ in
        themeStore.syncWindowScenes()
      }
      .onChange(of: textSize) { _, next in
        TextSizeChoice.apply(next)
        drawnTextSize = next
      }
      .onChange(of: replyTextSize) { _, next in
        TextSizeChoice.applyReply(next)
      }
      .onChange(of: codeTextSize) { _, next in
        TextSizeChoice.applyCode(next)
      }
      .task(id: onlineHostId) {
        if let host = themeStore.targetHost(in: windowApp) {
          await themeStore.refresh(from: host)
        }
      }
  }
}

/// A tinted iOS 26 toolbar can resolve a dynamic primary foreground with light traits even
/// in a dark sheet. Give it the current window's ink, keeping the other text levels intact.
private struct RootTextStyle: ViewModifier {
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    let style: UIUserInterfaceStyle = scheme == .dark ? .dark : .light
    // Preserve the theme generation and protected-surface traits of each descendant.
    let ink = UIColor { traits in
      UIColor(Palette.ink).resolvedColor(with: traits.modifyingTraits { $0.userInterfaceStyle = style })
    }
    return content.foregroundStyle(Color(uiColor: ink), Palette.ink2, Palette.ink3)
  }
}

/// Draws the interface again in a newly chosen language: it fades out, changes and rises back, its
/// pages and their stacks as they were.
private struct LanguageStage: ViewModifier {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var shown: String?
  @State private var hidden = false

  func body(content: Content) -> some View {
    content
      .environment(\.locale, ShownLanguage.locale)
      .id(shown)
      .opacity(hidden ? 0 : 1)
      .blur(radius: hidden && !reduceMotion ? 4 : 0)
      .offset(y: hidden && !reduceMotion ? 4 : 0)
      .background(Palette.app.ignoresSafeArea())
      .onChange(of: app.effectiveLanguage) { _, next in
        let code = next.localization
        guard code != (shown ?? ShownLanguage.code ?? Bundle.main.preferredLocalizations.first) else { return }
        withAnimation(.easeOut(duration: 0.14)) {
          hidden = true
        } completion: {
          ShownLanguage.show(code)
          app.didApplyShownLanguage()
          shown = code
          withAnimation(.timingCurve(0.22, 1, 0.36, 1, duration: 0.32)) { hidden = false }
        }
      }
  }
}

enum Appearance: String, CaseIterable, Identifiable {
  case system, light, dark

  var id: String { rawValue }

  var colorScheme: ColorScheme? {
    switch self {
    case .system: nil
    case .light: .light
    case .dark: .dark
    }
  }

  var title: LocalizedStringKey {
    switch self {
    case .system: "System"
    case .light: "Light"
    case .dark: "Dark"
    }
  }
}

struct RootView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    Group {
      if let sample = app.sample {
        SampleStage(sample: sample)
      } else {
        switch app.phase {
        case .welcome: WelcomeView()
        case .main: MainView()
        }
      }
    }
    .background {
      WindowSceneObserver(app: app)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
    }
    // Over the pages, under their sheets, alerts and the lock's own window.
    .overlay { BootScreen() }
    .onAppear { LaunchSignposts.shared.scheduleFirstFrame() }
    .onChange(of: app.phase == .main || app.pairingLinks.hasTarget, initial: true) { _, guarded in
      app.lock.showsMain(guarded)
    }
    // Its first phase counts too: the model starts in the background until the scene says otherwise.
    .onChange(of: scenePhase, initial: true) { old, new in

      app.lock.sceneChanged(from: old, to: new)
      if new == .active, app.knownHosts.readout == .unavailable { app.retryPairings() }
      app.scenePhaseChanged(from: old, to: new)
    }
    .onChange(of: app.lock.canProcessShares) { _, ready in
      if ready && app.isInFront && app.isActiveNavigationWindow { app.receiveShares() }
    }
    .onChange(of: app.lock.locked) { _, locked in
      if locked && app.isActiveNavigationWindow && app.openedPairing == nil { app.interruptPairing() }
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) {
      _ in
      if app.knownHosts.readout == .unavailable { app.retryPairings() }
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification))
    { _ in
      app.interruptPairing()
    }
    .localNetworkNote(isPresented: Binding(get: { app.needsLocalNetworkNote }, set: { _ in })) {
      app.continueAfterLocalNetworkNote()
    }
    .onChange(of: app.openedPairing?.id) { _, opened in
      // A Shortcut asked to pair: the welcome page opens it.
      if opened != nil && app.sample != nil { app.exitSample() }
    }
    .linkConfirmation()
    .environment(\.openURL, OpenURLAction { LinkConfirmation.shared.route($0) })
  }
}

/// Tracks this scene's hosting `UIWindow` so touches, key-window changes, scene activation, and
/// text editing identify which iPad window is active for global shortcuts and external links.
private struct WindowSceneObserver: UIViewRepresentable {
  let app: AppModel

  func makeUIView(context: Context) -> ObserverView {
    let view = ObserverView()
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.app = app
    return view
  }

  func updateUIView(_ view: ObserverView, context: Context) {
    view.app = app
    view.syncWindow()
  }

  static func dismantleUIView(_ view: ObserverView, coordinator: ()) {
    view.teardown()
  }

  final class ObserverView: UIView {
    weak var app: AppModel?
    private weak var observedWindow: UIWindow?
    private let touchWatch = WindowTouchWatch()

    override func didMoveToWindow() {
      super.didMoveToWindow()
      syncWindow()
    }

    func syncWindow() {
      guard observedWindow !== window else { return }
      teardown()
      guard let window else {
        app?.attachWindow(nil)
        return
      }
      observedWindow = window
      app?.attachWindow(window)
      touchWatch.onTouch = { [weak self] in self?.app?.markWindowActive() }
      window.addGestureRecognizer(touchWatch)

      let center = NotificationCenter.default
      center.addObserver(
        self, selector: #selector(windowBecameActive), name: UIWindow.didBecomeKeyNotification, object: window)
      if let scene = window.windowScene {
        center.addObserver(
          self, selector: #selector(windowBecameActive), name: UIScene.didActivateNotification, object: scene)
      }
      center.addObserver(
        self, selector: #selector(textEditingBegan(_:)), name: UITextField.textDidBeginEditingNotification, object: nil)
      center.addObserver(
        self, selector: #selector(textEditingBegan(_:)), name: UITextView.textDidBeginEditingNotification, object: nil)
    }

    @objc private func windowBecameActive() {
      app?.markWindowActive()
    }

    @objc private func textEditingBegan(_ notification: Notification) {
      guard let view = notification.object as? UIView, view.window === observedWindow else { return }
      app?.markWindowActive()
    }

    func teardown() {
      NotificationCenter.default.removeObserver(self)
      observedWindow?.removeGestureRecognizer(touchWatch)
      observedWindow = nil
    }

    isolated deinit {
      teardown()
    }
  }

  /// Passive touch observer on the scene's `UIWindow` that marks the window active on touch-down
  /// and fails immediately so it never delays or blocks any gesture recognizer.
  final class WindowTouchWatch: UIGestureRecognizer, UIGestureRecognizerDelegate {
    var onTouch: () -> Void = {}

    init() {
      super.init(target: nil, action: nil)
      cancelsTouchesInView = false
      delaysTouchesEnded = false
      requiresExclusiveTouchType = false
      delegate = self
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      onTouch()
      state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool { true }
  }
}

extension View {
  /// The note before the first direct connection. The system's local network prompt says only
  /// what the app wrote, so this comes first.
  func localNetworkNote(isPresented: Binding<Bool>, onContinue: @escaping () -> Void) -> some View {
    fullScreenCover(isPresented: isPresented) {
      LocalNetworkNoteView(onContinue: onContinue)
    }
  }
}
