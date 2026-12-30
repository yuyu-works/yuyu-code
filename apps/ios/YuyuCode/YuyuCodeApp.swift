import SwiftUI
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
    Typography.registerFonts()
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
      CrashReports.shared.store.record(activity)
    }
  }

  private var root: some View {
    let _ = themeStore.generation
    let onlineHostId = themeStore.targetHost(in: app)?.id
    return RootView()
      .modifier(LanguageStage())
      .environment(app)
      .environment(themeStore)
      .preferredColorScheme(themeStore.effectiveColorScheme(for: appearance))
      .toggleStyle(.soft)
      .progressViewStyle(.dots)
      .tint(Palette.control)
      // `.primary`, `.secondary` and `.tertiary` resolve to the kit's three text levels.
      .modifier(RootTextStyle())
      .id(drawnTextSize)
      .onAppear {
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
        if let host = themeStore.targetHost(in: app) {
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
    // Over the pages, under their sheets, alerts and the lock's own window.
    .overlay { BootScreen() }
    .onChange(of: app.phase == .main || app.pairingLinks.hasTarget, initial: true) { _, guarded in
      app.lock.showsMain(guarded)
    }
    // Its first phase counts too: the model starts in the background until the scene says otherwise.
    .onChange(of: scenePhase, initial: true) { old, new in
      if old == .active && new == .inactive {
        app.genUiDrafts.flushAll()
        // Refresh the Live Activity as soon as the app begins leaving the foreground so the
        // Dynamic Island already reflects the focused session before the swipe-up transition ends.
        NotificationsModel.shared.syncLiveActivitiesNow(force: true)
      }
      app.lock.sceneChanged(from: old, to: new)
      if new == .active, app.knownHosts.readout == .unavailable { app.retryPairings() }
      app.setForeground(new != .background)
      app.pairingLinks.suspended = new != .active
      // An initial camera permission prompt can make an empty scanner inactive.
      if (old == .active && new != .active && app.pairingLinks.hasTarget) || new == .background {
        app.interruptPairing()
      }
    }
    .onChange(of: app.lock.canProcessShares) { _, ready in
      if ready && app.isInFront { app.receiveShares() }
    }
    .onChange(of: app.lock.locked) { _, locked in
      if locked && app.openedPairing == nil { app.interruptPairing() }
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

extension View {
  /// The note before the first direct connection. The system's local network prompt says only
  /// what the app wrote, so this comes first.
  func localNetworkNote(isPresented: Binding<Bool>, onContinue: @escaping () -> Void) -> some View {
    fullScreenCover(isPresented: isPresented) {
      LocalNetworkNoteView(onContinue: onContinue)
    }
  }
}
