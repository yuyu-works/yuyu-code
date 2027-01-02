import CoreText
import SwiftUI
import Synchronization
import UIKit
import YuyuKit

/// Separate text size roles controlled in Settings > Appearance > Text.
nonisolated enum TextSizeRole: Hashable, Sendable {
  case interface
  case reply
  case code
}

/// The kit's type: the system font everywhere, SF Mono for code, paths and commands, and Frost
/// UI Serif only for New session's greeting, the first run and an artifact's documents. Chinese
/// falls back to the system font in every role. Every size follows Dynamic Type.
enum Typography {
  private nonisolated(unsafe) static var contentSizeObserver: NSObjectProtocol?
  private nonisolated static let extraFontRegistration = Mutex<(started: Bool, completed: Bool)>((false, false))

  /// Registers the Dynamic Type observer immediately and skips fonts already declared in
  /// `Info.plist` (`UIAppFonts`, including the 2.5 MB terminal Nerd Font). When `deferRegistration`
  /// is true (returning launches to Home, which uses system fonts), the remaining bundled Latin
  /// fonts are registered off the main thread after the first frame via `registerDeferredFonts()`.
  static func registerFonts(deferRegistration: Bool = false) {
    if contentSizeObserver == nil {
      contentSizeObserver = NotificationCenter.default.addObserver(
        forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: nil
      ) { _ in
        clearScaledFonts()
      }
    }
    if !deferRegistration {
      registerExtraBundledFontsNow()
    }
  }

  /// Ensures bundled fonts outside `Info.plist` (`UIAppFonts`) are registered synchronously before
  /// applying a theme that explicitly requests one of them (e.g. JetBrains Mono or Frost UI Serif).
  static func ensureExtraBundledFontsRegisteredNow() {
    registerExtraBundledFontsNow()
  }

  /// Registers bundled fonts not already listed in `Info.plist` (`UIAppFonts`) off the main thread,
  /// clearing `scaledFonts` and notifying `onComplete` once registration finishes so any view that
  /// rendered before completion picks up the registered face.
  static func registerDeferredFonts(onComplete: (@MainActor () -> Void)? = nil) {
    let urls = extraBundledFontURLs()
    guard !urls.isEmpty else { return }
    let shouldStart = extraFontRegistration.withLock { state -> Bool in
      guard !state.completed, !state.started else { return false }
      state.started = true
      return true
    }
    guard shouldStart else { return }
    Task.detached(priority: .utility) {
      for url in urls {
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
      }
      extraFontRegistration.withLock { state in
        state.started = true
        state.completed = true
      }
      clearScaledFonts()
      if let onComplete {
        await MainActor.run { onComplete() }
      }
    }
  }

  private static func registerExtraBundledFontsNow() {
    let urls = extraBundledFontURLs()
    guard !urls.isEmpty else { return }
    let alreadyDone = extraFontRegistration.withLock { $0.completed }
    guard !alreadyDone else { return }
    for url in urls {
      CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
    extraFontRegistration.withLock { state in
      state.started = true
      state.completed = true
    }
    clearScaledFonts()
  }

  private static func extraBundledFontURLs() -> [URL] {
    let urls = Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? []
    let infoPlistFonts = Bundle.main.object(forInfoDictionaryKey: "UIAppFonts") as? [String] ?? []
    let needed = Set(
      LaunchFontFilter.fontsToRegister(
        bundleFontNames: urls.map(\.lastPathComponent),
        infoPlistFonts: infoPlistFonts
      ).map { $0.lowercased() }
    )
    return urls.filter { needed.contains($0.lastPathComponent.lowercased()) }
  }

  /// Empties the scaled font cache, e.g. after any text size setting or system category changes.
  nonisolated static func clearScaledFonts() {
    scaledFonts.withLock { $0.removeAll() }
  }

  /// The text size picked on Appearance, or nil while Kettu follows iOS. UIKit's metrics read
  /// iOS's own size, not a window's, so every size measured through them passes it.
  nonisolated(unsafe) static var sizeTraits: UITraitCollection? {
    didSet { clearScaledFonts() }
  }

  /// The reply text size override picked on Appearance, or nil while replies follow the interface size.
  nonisolated(unsafe) static var replySizeTraits: UITraitCollection? {
    didSet { clearScaledFonts() }
  }

  /// The code text size override picked on Appearance, or nil while code follows the interface size.
  nonisolated(unsafe) static var codeSizeTraits: UITraitCollection? {
    didSet { clearScaledFonts() }
  }

  /// The active trait override for `role`, falling back to the interface size for reply and code.
  nonisolated static func traits(for role: TextSizeRole) -> UITraitCollection? {
    switch role {
    case .interface: sizeTraits
    case .reply: replySizeTraits ?? sizeTraits
    case .code: codeSizeTraits ?? sizeTraits
    }
  }

  private static func traits(for type: DynamicTypeSize?) -> UITraitCollection? {
    sizeTraits ?? type.map { UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory($0)) }
  }

  /// `font` scaled like `style` at the active text size for `role`.
  static func scale(
    _ font: UIFont, like style: UIFont.TextStyle, maximumPointSize: CGFloat? = nil,
    for role: TextSizeRole = .interface, traitsOverride: UITraitCollection? = nil, at type: DynamicTypeSize? = nil
  ) -> UIFont {
    let metrics = UIFontMetrics(forTextStyle: style)
    let traits = traitsOverride ?? (type == nil ? traits(for: role) : traits(for: type))
    guard let maximumPointSize else { return metrics.scaledFont(for: font, compatibleWith: traits) }
    return metrics.scaledFont(for: font, maximumPointSize: maximumPointSize, compatibleWith: traits)
  }

  /// Active theme font family overrides per role (nil means built-in default; text size is never overridden).
  nonisolated private static let themeFontFamilies = Mutex<YuyuProtectedThemePolicy.FontFamilies>(.builtIn)

  /// True when the active theme overrides any font family (such as JetBrains Mono or Frost UI Serif).
  nonisolated static var hasThemeFontOverrides: Bool {
    themeFontFamilies.withLock { $0 != .builtIn }
  }

  /// Applies optional theme font family overrides without altering user-configured text size.
  nonisolated static func applyThemeFonts(ui: String?, prose: String?, code: String?, heading: String?) {
    let next = YuyuProtectedThemePolicy.FontFamilies(ui: ui, prose: prose, code: code, heading: heading)
    let changed = themeFontFamilies.withLock { current -> Bool in
      guard current != next else { return false }
      current = next
      return true
    }
    if changed {
      scaledFonts.withLock { $0.removeAll() }
    }
  }

  nonisolated static func clearThemeFonts() {
    applyThemeFonts(ui: nil, prose: nil, code: nil, heading: nil)
  }

  nonisolated private struct FontKey: Hashable {
    let size: CGFloat
    let weight: CGFloat
    let mono: Bool
    let icon: Bool
    let heading: Bool
    let protected: Bool
    let style: UIFont.TextStyle
    let maximum: CGFloat?
    let role: TextSizeRole
    let sizeCategory: String
  }

  fileprivate nonisolated struct ScaledFont: @unchecked Sendable {
    let ui: UIFont
    let font: Font
  }

  /// Changing the app's size preference or theme fonts invalidates all sizes.
  nonisolated private static let scaledFonts = Mutex<[FontKey: ScaledFont]>([:])

  private static func customUIFont(family: String, size: CGFloat, weight: UIFont.Weight) -> UIFont? {
    let baseDesc = UIFontDescriptor(fontAttributes: [
      .family: family,
      .traits: [UIFontDescriptor.TraitKey.weight: weight.rawValue],
    ])
    let candidate = UIFont(descriptor: baseDesc, size: size)
    if candidate.familyName.caseInsensitiveCompare(family) == .orderedSame
      || candidate.fontName.localizedCaseInsensitiveContains(family)
    {
      return candidate
    }
    if let named = UIFont(name: family, size: size) {
      return named
    }
    return nil
  }

  fileprivate static func scaledFont(
    _ size: CGFloat, _ weight: UIFont.Weight, mono: Bool = false, icon: Bool = false, heading: Bool = false,
    protected: Bool = false, like style: UIFont.TextStyle, maximumPointSize: CGFloat? = nil,
    for role: TextSizeRole = .interface, traitsOverride: UITraitCollection? = nil, at type: DynamicTypeSize? = nil
  ) -> ScaledFont {
    let resolvedTraits = traitsOverride ?? (type == nil ? traits(for: role) : traits(for: type))
    let sizeCategory: String =
      if let explicit = resolvedTraits?.preferredContentSizeCategory, explicit != .unspecified {
        explicit.rawValue
      } else {
        UITraitCollection.current.preferredContentSizeCategory.rawValue
      }
    let key = FontKey(
      size: size, weight: weight.rawValue, mono: mono, icon: icon, heading: heading, protected: protected,
      style: style, maximum: maximumPointSize, role: role, sizeCategory: sizeCategory)
    if let known = scaledFonts.withLock({ $0[key] }) { return known }
    let families = YuyuProtectedThemePolicy.resolveFontFamilies(
      themeFontFamilies.withLock { $0 }, protected: protected)
    let base: UIFont
    if icon {
      base = .systemFont(ofSize: size, weight: weight)
    } else if mono {
      if let family = families.code, let custom = customUIFont(family: family, size: size, weight: weight) {
        base = custom
      } else {
        base = .monospacedSystemFont(ofSize: size, weight: weight)
      }
    } else {
      let preferredFamily = heading ? (families.heading ?? families.ui) : families.ui
      if let family = preferredFamily, let custom = customUIFont(family: family, size: size, weight: weight) {
        base = custom
      } else {
        base = .systemFont(ofSize: size, weight: weight)
      }
    }
    let ui = scale(base, like: style, maximumPointSize: maximumPointSize, for: role, traitsOverride: resolvedTraits)
    let made = ScaledFont(ui: ui, font: Font(ui))
    scaledFonts.withLock { $0[key] = made }
    return made
  }

  /// The system font at `size` and `weight` scaled like `style`, up to `largest` times its size, as
  /// UIKit text takes it.
  static func system(
    _ size: CGFloat, _ weight: UIFont.Weight = .regular, like style: UIFont.TextStyle, largest: CGFloat? = nil,
    protected: Bool = false, for role: TextSizeRole = .interface, traitsOverride: UITraitCollection? = nil,
    at type: DynamicTypeSize? = nil
  ) -> UIFont {
    scaledFont(
      size, weight, protected: protected, like: style, maximumPointSize: largest.map { size * $0 },
      for: role, traitsOverride: traitsOverride, at: type
    ).ui
  }

  /// The system font scaled for replies at `size` and `weight`.
  static func reply(
    _ size: CGFloat, _ weight: UIFont.Weight = .regular, like style: UIFont.TextStyle,
    traits: UITraitCollection? = nil
  ) -> Font {
    scaledFont(size, weight, like: style, for: .reply, traitsOverride: traits).font
  }

  /// SF Mono scaled for code at `size`, as UIKit text takes it.
  static func codeMonoUI(
    _ size: CGFloat, like style: UIFont.TextStyle, weight: UIFont.Weight = .regular,
    traits: UITraitCollection? = nil
  ) -> UIFont {
    scaledFont(size, weight, mono: true, like: style, for: .code, traitsOverride: traits).ui
  }

  /// SF Mono scaled for code at `size`.
  static func codeMono(
    _ size: CGFloat, relativeTo style: Font.TextStyle = .footnote, weight: UIFont.Weight = .regular,
    traits: UITraitCollection? = nil
  ) -> Font {
    scaledFont(size, weight, mono: true, like: style.uiStyle, for: .code, traitsOverride: traits).font
  }

  /// The system font of `style` at Kettu's text size.
  static func preferred(_ style: UIFont.TextStyle) -> UIFont {
    .preferredFont(forTextStyle: style, compatibleWith: sizeTraits)
  }

  // MARK: The scale

  /// A tab root's opening sentence (`.hello`), 26 / 600.
  static var hello: Font { scaledFont(26, .semibold, heading: true, like: .title1).font }
  /// A page's own title, 28 / 600.
  static var pageTitle: Font { scaledFont(28, .semibold, heading: true, like: .title1).font }
  /// A bar's or a sheet's title, 17 / 600 (capped so inline nav bars never collide with the status bar at AX5).
  static var navTitle: Font { scaledFont(17, .semibold, heading: true, like: .headline, maximumPointSize: 20).font }
  /// A navigation bar's secondary line under the title, 12.5 / 400 (capped cleanly for AX5).
  static var navSubtitle: Font { scaledFont(12.5, .regular, like: .caption1, maximumPointSize: 14).font }
  /// A row's title and a reply's text, 16.
  static var rowTitle: Font { scaledFont(16, .medium, like: .callout).font }
  static var body: Font { scaledFont(16, .regular, like: .callout).font }
  /// A row's facts, a bar's second line, a group's footer, 13.
  static var facts: Font { scaledFont(13, .regular, like: .footnote).font }
  /// A list section's title (`.sec`), 13.5 / 500.
  static var section: Font { scaled(13.5, .medium, relativeTo: .footnote) }
  /// A button's label at each size: 13.5, 15 and 16 / 600.
  static var buttonSmall: Font { scaled(13.5, .medium, relativeTo: .footnote) }
  static var button: Font { scaled(15, .medium, relativeTo: .subheadline) }
  static var buttonLarge: Font { scaled(16, .semibold, relativeTo: .callout) }
  /// A pill's label, 12.5 / 500, and a tag's, 11 / 500.
  static var pill: Font { scaled(12.5, .medium, relativeTo: .caption) }
  static var tag: Font { scaled(11, .medium, relativeTo: .caption2) }

  /// The serif of the greeting and the first run, or the active theme's prose font.
  static func prose(
    _ size: CGFloat = 17, relativeTo style: Font.TextStyle = .body, protected: Bool = false
  ) -> Font {
    let families = YuyuProtectedThemePolicy.resolveFontFamilies(
      themeFontFamilies.withLock { $0 }, protected: protected)
    if let proseFamily = families.prose {
      if proseFamily == "__system__" {
        return scaledFont(size, .regular, protected: protected, like: style.uiStyle).font
      }
      if let custom = customUIFont(family: proseFamily, size: size, weight: .regular) {
        return Font(scale(custom, like: style.uiStyle))
      }
    }
    return .custom("Frost UI Serif", size: size, relativeTo: style)
  }

  /// SF Mono at `size`, scaled like `style`, up to `largest` times its size where there is no room
  /// for more.
  static func mono(
    _ size: CGFloat = 14, relativeTo style: Font.TextStyle = .callout, weight: UIFont.Weight = .regular,
    largest: CGFloat? = nil, protected: Bool = false
  ) -> Font {
    scaledFont(
      size, weight, mono: true, protected: protected, like: style.uiStyle,
      maximumPointSize: largest.map { size * $0 }
    ).font
  }

  /// A command or a path inside a card or a step.
  static var code: Font { mono(13, relativeTo: .footnote) }

  /// The system font at a size the text styles do not have, scaled like `style`, up to `largest` times
  /// its size where there is no room for more.
  static func scaled(
    _ size: CGFloat, _ weight: UIFont.Weight = .regular, relativeTo style: Font.TextStyle, largest: CGFloat? = nil,
    protected: Bool = false, maximumPointSize: CGFloat? = nil, at type: DynamicTypeSize? = nil
  ) -> Font {
    scaledFont(
      size, weight, protected: protected, like: style.uiStyle,
      maximumPointSize: maximumPointSize ?? largest.map { size * $0 }, traitsOverride: traits(for: type)
    ).font
  }

  // MARK: Icons

  /// A kit icon drawn `size` points at the default text size, following Kettu's text size.
  static func icon(_ size: CGFloat, _ weight: UIFont.Weight = .regular, at type: DynamicTypeSize? = nil) -> Font {
    scaledFont(
      size, weight, icon: true, like: .body, maximumPointSize: size * IconGrowth.largest,
      traitsOverride: traits(for: type)
    ).font
  }

  /// A frame's `length` around an icon, grown as `icon(_:_:)` grows its icon.
  static func iconSpace(_ length: CGFloat, at type: DynamicTypeSize? = nil) -> CGFloat {
    let sizeTraits = traits(for: type)
    let scaled = UIFontMetrics(forTextStyle: .body).scaledValue(for: length, compatibleWith: sizeTraits)
    return min(scaled, length * IconGrowth.largest)
  }
}

extension Typography {
  /// A typography role that automatically ignores third-party theme font overrides whenever the
  /// view renders inside `.yuyuProtectedSurface()`.
  enum Role {
    case navTitle
    case body
    case bodyMedium
    case facts
    case buttonSmall
    case button
    case buttonLarge
    case pill
    case tag
    case code
    case scaled(CGFloat, UIFont.Weight = .regular, relativeTo: Font.TextStyle, largest: CGFloat? = nil)
    case mono(
      CGFloat = 14, relativeTo: Font.TextStyle = .callout, weight: UIFont.Weight = .regular,
      largest: CGFloat? = nil)

    func font(protected: Bool) -> Font {
      switch self {
      case .navTitle:
        return Typography.scaledFont(17, .semibold, heading: true, protected: protected, like: .headline).font
      case .body:
        return Typography.scaledFont(16, .regular, protected: protected, like: .callout).font
      case .bodyMedium:
        return Typography.scaledFont(16, .medium, protected: protected, like: .callout).font
      case .facts:
        return Typography.scaledFont(13, .regular, protected: protected, like: .footnote).font
      case .buttonSmall:
        return Typography.scaled(13.5, .medium, relativeTo: .footnote, protected: protected)
      case .button:
        return Typography.scaled(15, .medium, relativeTo: .subheadline, protected: protected)
      case .buttonLarge:
        return Typography.scaled(16, .semibold, relativeTo: .callout, protected: protected)
      case .pill:
        return Typography.scaled(12.5, .medium, relativeTo: .caption, protected: protected)
      case .tag:
        return Typography.scaled(11, .medium, relativeTo: .caption2, protected: protected)
      case .code:
        return Typography.mono(13, relativeTo: .footnote, protected: protected)
      case .scaled(let size, let weight, let style, let largest):
        return Typography.scaled(size, weight, relativeTo: style, largest: largest, protected: protected)
      case .mono(let size, let style, let weight, let largest):
        return Typography.mono(size, relativeTo: style, weight: weight, largest: largest, protected: protected)
      }
    }
  }
}

private struct YuyuFontModifier: ViewModifier {
  let role: Typography.Role
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  func body(content: Content) -> some View {
    content.font(role.font(protected: protectedSurface))
  }
}

extension View {
  /// Applies a typography role that automatically drops third-party theme font overrides inside
  /// `.yuyuProtectedSurface()`.
  func yuyuFont(_ role: Typography.Role) -> some View {
    modifier(YuyuFontModifier(role: role))
  }
}

extension Font.TextStyle {
  var uiStyle: UIFont.TextStyle {
    switch self {
    case .largeTitle: .largeTitle
    case .title: .title1
    case .title2: .title2
    case .title3: .title3
    case .headline: .headline
    case .subheadline: .subheadline
    case .callout: .callout
    case .footnote: .footnote
    case .caption: .caption1
    case .caption2: .caption2
    default: .body
    }
  }
}
