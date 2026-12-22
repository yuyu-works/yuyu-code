import Foundation
import os

/// The language chosen for the app, kept where iOS keeps its own per-app language: `AppleLanguages`
/// in the app's defaults domain, which is read at launch. Following the system means no entry there.
public enum AppLanguage: String, CaseIterable, Identifiable, Sendable {
  case system
  case english = "en"
  case simplifiedChinese = "zh-Hans"

  public var id: String { rawValue }

  static let key = "AppleLanguages"
  static let sharedKey = "yuyu.appLanguage"

  /// The choice stored in `domain` alone, so the phone's own language list reads as following the system.
  public static func stored(in defaults: UserDefaults, domain: String) -> AppLanguage {
    guard let languages = defaults.persistentDomain(forName: domain)?[key] as? [String], let first = languages.first
    else { return .system }
    let supported = [english.rawValue, simplifiedChinese.rawValue]
    let match = Bundle.preferredLocalizations(from: supported, forPreferences: [first]).first ?? english.rawValue
    return AppLanguage(rawValue: match) ?? .english
  }

  /// The phone's own language list. Meaningful while following the system: the app's domain then has
  /// no entry, so the lookup falls through to the system-wide one.
  public static func systemLanguages(in defaults: UserDefaults) -> [String] {
    defaults.stringArray(forKey: key) ?? Locale.preferredLanguages
  }

  public func store(in defaults: UserDefaults) {
    switch self {
    case .system: defaults.removeObject(forKey: Self.key)
    case .english, .simplifiedChinese: defaults.set([rawValue], forKey: Self.key)
    }
  }

  /// Stores the app's language choice in the shared App Group defaults so extensions follow it.
  public func storeShared(in defaults: UserDefaults? = UserDefaults(suiteName: AppGroup.id)) {
    guard let defaults else { return }
    switch self {
    case .system: defaults.removeObject(forKey: Self.sharedKey)
    case .english, .simplifiedChinese: defaults.set(rawValue, forKey: Self.sharedKey)
    }
  }

  /// Reads the language choice shared by the main app through the App Group defaults.
  public static func storedShared(in defaults: UserDefaults? = UserDefaults(suiteName: AppGroup.id)) -> AppLanguage {
    guard let raw = defaults?.string(forKey: Self.sharedKey), let choice = AppLanguage(rawValue: raw) else {
      return .system
    }
    return choice
  }

  /// Which of `localizations` the app shows with this choice, given the phone's `systemLanguages`.
  public func localization(from localizations: [String], systemLanguages: [String]) -> String? {
    let preferences = self == .system ? systemLanguages : [rawValue]
    return Bundle.preferredLocalizations(from: localizations, forPreferences: preferences).first
  }
}

/// The language the interface shows now. A bundle picks its language when the app starts, so a
/// language chosen later is read from its own resources instead, and dates and counts are worded
/// in it; nothing waits for the next launch.
public enum ShownLanguage {
  private struct State {
    var code: String?
    /// Tracks the resolved localization even when it matches `main`'s launch localization, so
    /// secondary bundles (such as `YuyuKit`'s `.module`) still pick matching `.lproj` resources.
    var effectiveCode: String?
    var locale = Locale.current
    var bundles: [String: Bundle] = [:]
  }

  private static let state = OSAllocatedUnfairLock(initialState: State())

  /// The localization shown, as `zh-Hans`; nil while it is the one the app started in.
  public static var code: String? { state.withLock { $0.code } }

  /// The shown language with the phone's own region, calendar and clock.
  public static var locale: Locale { state.withLock { $0.locale } }

  /// Shows `code`, one of `main`'s localizations.
  public static func show(_ code: String, in main: Bundle = .main) {
    let launched = main.preferredLocalizations.first
    let resolvedLocale = Self.makeLocale(for: code)
    state.withLock { state in
      state.bundles = [:]
      state.effectiveCode = code
      if code == launched {
        state.code = nil
        let current = Locale.Language(identifier: Locale.current.language.maximalIdentifier)
        let target = Locale.Language(identifier: Locale.Language(identifier: code).maximalIdentifier)
        let currentMatches = current.languageCode == target.languageCode && current.script == target.script
        state.locale = currentMatches ? .current : resolvedLocale
        return
      }
      state.code = code
      state.locale = resolvedLocale
    }
  }

  private static func makeLocale(for code: String) -> Locale {
    var parts = Locale.Components(locale: .current)
    var language = Locale.Language.Components(identifier: code)
    language.region = Locale.current.region
    parts.languageComponents = language
    return Locale(components: parts)
  }

  /// Syncs `ShownLanguage` from the language stored in the App Group by the main app.
  /// Returns the resulting `ShownLanguage.locale` for SwiftUI views inside app extensions.
  @discardableResult
  public static func syncFromAppGroup(
    defaults: UserDefaults? = UserDefaults(suiteName: AppGroup.id),
    systemLanguages: [String] = Locale.preferredLanguages,
    in bundle: Bundle = .main
  ) -> Locale {
    let choice = AppLanguage.storedShared(in: defaults)
    let supported = [AppLanguage.english.rawValue, AppLanguage.simplifiedChinese.rawValue]
    let available = bundle.localizations.filter { $0 != "Base" }
    let localizations = available.isEmpty ? supported : available
    let resolved =
      choice.localization(from: localizations, systemLanguages: systemLanguages) ?? AppLanguage.english.rawValue
    show(resolved, in: bundle)
    return locale
  }

  /// `bundle`'s resources in the shown language, or `bundle` itself while it already shows it.
  public static func resources(of bundle: Bundle) -> Bundle {
    state.withLock { state in
      guard let target = state.code ?? state.effectiveCode else { return bundle }
      if state.code == nil && bundle.preferredLocalizations.first == target { return bundle }
      if let found = state.bundles[bundle.bundlePath] { return found }
      let match = Bundle.preferredLocalizations(from: bundle.localizations, forPreferences: [target]).first
      let found = match.flatMap { bundle.path(forResource: $0, ofType: "lproj") }.flatMap(Bundle.init(path:)) ?? bundle
      state.bundles[bundle.bundlePath] = found
      return found
    }
  }

  /// Resolves a localization value against `bundle` in the shown language.
  public static func localized(
    _ keyAndValue: String.LocalizationValue,
    table: String? = nil,
    bundle: Bundle = .main,
    comment: StaticString? = nil
  ) -> String {
    inflected(
      String(localized: keyAndValue, table: table, bundle: resources(of: bundle), locale: locale, comment: comment))
  }

  /// Resolves a keyed localization value with a default value against `bundle` in the shown language.
  public static func localized(
    _ key: StaticString,
    defaultValue: String.LocalizationValue,
    table: String? = nil,
    bundle: Bundle = .main,
    comment: StaticString? = nil
  ) -> String {
    inflected(
      String(
        localized: key, defaultValue: defaultValue, table: table, bundle: resources(of: bundle), locale: locale,
        comment: comment))
  }

  /// Resolves a localization value with explicit options against `bundle` in the shown language.
  public static func localized(
    _ keyAndValue: String.LocalizationValue,
    options: String.LocalizationOptions,
    table: String? = nil,
    bundle: Bundle = .main,
    comment: StaticString? = nil
  ) -> String {
    inflected(
      String(
        localized: keyAndValue, options: options, table: table, bundle: resources(of: bundle), locale: locale,
        comment: comment))
  }

  /// Resolves a keyed localization value with a default value and options against `bundle` in the shown language.
  public static func localized(
    _ key: StaticString,
    defaultValue: String.LocalizationValue,
    options: String.LocalizationOptions,
    table: String? = nil,
    bundle: Bundle = .main,
    comment: StaticString? = nil
  ) -> String {
    inflected(
      String(
        localized: key, defaultValue: defaultValue, options: options, table: table, bundle: resources(of: bundle),
        locale: locale, comment: comment))
  }

  /// `text` with each phrase it marks as `^[3 line](inflect: true)` agreeing with its count, which
  /// `Text` does by itself and `String(localized:)` does not. Only the phrases are parsed: a name
  /// in the rest may hold Markdown's marks.
  private static func inflected(_ text: String) -> String {
    guard text.contains("](inflect: true)") else { return text }
    return text.replacing(/\^\[([^\[\]]*)\]\(inflect: true\)/) { match in
      let phrase = match.1
      // From the first digit to the last, with the separators a region puts between them.
      guard let digits = phrase.firstMatch(of: /\p{Nd}(?:[^\p{Nd}\p{L}]*\p{Nd})*/),
        let count = Int(digits.output.compactMap(\.wholeNumberValue).map(String.init).joined())
      else { return String(phrase) }
      let (before, after) = (phrase[..<digits.range.lowerBound], phrase[digits.range.upperBound...])
      return String(
        AttributedString(localized: "^[\(String(before))\(count)\(String(after))](inflect: true)", locale: locale)
          .characters)
    }
  }

  /// Returns a copy of `resource` bound to the currently shown locale.
  public static func shown(_ resource: LocalizedStringResource) -> LocalizedStringResource {
    var copy = resource
    copy.locale = locale
    return copy
  }

  /// Formats a byte count using the shown locale rather than the launch locale.
  public static func formatByteCount(
    _ bytes: Int64,
    style: ByteCountFormatStyle.Style = .file,
    allowedUnits: ByteCountFormatStyle.Units = .all
  ) -> String {
    max(0, bytes).formatted(.byteCount(style: style, allowedUnits: allowedUnits).locale(locale))
  }

  /// Returns a copy of `base` whose locale matches the shown language (for localized weekday symbols).
  public static func calendar(_ base: Calendar = .current) -> Calendar {
    var copy = base
    copy.locale = locale
    return copy
  }

  /// Formats a locale identifier's display name in the shown language.
  public static func localizedLanguageName(for identifier: String) -> String {
    locale.localizedString(forIdentifier: identifier) ?? identifier
  }
}
