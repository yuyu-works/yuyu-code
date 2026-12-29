import Foundation

/// A presented sheet may leave the underlying microphone controls mounted.
public struct VoiceInputCoverage: Equatable, Sendable {
  public let isCovered: Bool

  public init(sessionInfo: Bool = false, sideChat: Bool = false, otherPresentation: Bool = false) {
    isCovered = sessionInfo || sideChat || otherPresentation
  }

  public func cancelIfCovered(_ cancel: () -> Void) {
    if isCovered { cancel() }
  }
}

/// Speech recognition backend selected in device-local Voice input settings.
public enum VoiceInputEngine: String, Codable, CaseIterable, Hashable, Sendable {
  case system
  case volcengine
}

/// Authentication scheme supported by Volcengine Doubao Speech BigModel Streaming ASR.
public enum VolcengineAuthMode: String, Codable, CaseIterable, Hashable, Sendable {
  /// New Volcengine Speech console: single `X-Api-Key` header.
  case apiKey
  /// Legacy Volcengine Speech console: `X-Api-App-Key` + `X-Api-Access-Key` headers.
  case appAndToken
}

/// Known `X-Api-Resource-Id` values for Volcengine Doubao Streaming ASR models.
public enum VolcengineResourcePreset: String, CaseIterable, Hashable, Sendable, Identifiable {
  case doubao2Duration = "volc.seedasr.sauc.duration"
  case doubao2Concurrent = "volc.seedasr.sauc.concurrent"
  case doubao1Duration = "volc.bigasr.sauc.duration"
  case doubao1Concurrent = "volc.bigasr.sauc.concurrent"

  public static let defaultResourceId = VolcengineResourcePreset.doubao2Duration.rawValue

  public var id: String { rawValue }

  public static func matching(_ resourceId: String) -> VolcengineResourcePreset? {
    let trimmed = resourceId.trimmingCharacters(in: .whitespacesAndNewlines)
    return Self.allCases.first { $0.rawValue == trimmed }
  }
}

/// Post-processing and refinement switches for Volcengine BigModel Streaming ASR (all enabled by default).
public struct VolcenginePolishOptions: Codable, Hashable, Sendable {
  /// Automatic punctuation (`enable_punc`).
  public var enablePunctuation: Bool
  /// Inverse text normalization for numbers, dates and currencies (`enable_itn`).
  public var enableItn: Bool
  /// Semantic disfluency smoothing removing filler words and repetitions (`enable_ddc`).
  public var enableDisfluencyCorrection: Bool
  /// Two-pass streaming + non-streaming refinement on `bigmodel_async` (`enable_nonstream`).
  public var enableTwoPass: Bool

  public init(
    enablePunctuation: Bool = true,
    enableItn: Bool = true,
    enableDisfluencyCorrection: Bool = true,
    enableTwoPass: Bool = true
  ) {
    self.enablePunctuation = enablePunctuation
    self.enableItn = enableItn
    self.enableDisfluencyCorrection = enableDisfluencyCorrection
    self.enableTwoPass = enableTwoPass
  }

  public static let `default` = VolcenginePolishOptions()
}

/// Helpers for redacting and masking voice input credentials in UI and diagnostics.
public enum VoiceSecretMask {
  /// Masks a secret for UI display without exposing the full value.
  public static func mask(_ secret: String) -> String {
    let trimmed = secret.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    if trimmed.count <= 6 {
      return String(repeating: "•", count: max(4, trimmed.count))
    }
    let suffix = trimmed.suffix(4)
    return "••••••\(suffix)"
  }

  /// Removes any known credential values from an error message before surfacing or logging it.
  public static func redact(_ message: String, credentials: VolcengineCredentials) -> String {
    var result = message
    let secrets = [credentials.apiKey, credentials.accessToken, credentials.appId]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { $0.count >= 4 }
    for secret in secrets {
      result = result.replacingOccurrences(of: secret, with: "[redacted]")
    }
    return result
  }
}

/// Device-local Volcengine credentials kept in Keychain and sent only to Volcengine for authentication.
public struct VolcengineCredentials: Codable, Hashable, Sendable, CustomStringConvertible, CustomDebugStringConvertible
{
  public var authMode: VolcengineAuthMode
  public var apiKey: String
  public var appId: String
  public var accessToken: String
  public var resourceId: String

  public init(
    authMode: VolcengineAuthMode = .apiKey,
    apiKey: String = "",
    appId: String = "",
    accessToken: String = "",
    resourceId: String = VolcengineResourcePreset.defaultResourceId
  ) {
    self.authMode = authMode
    self.apiKey = apiKey
    self.appId = appId
    self.accessToken = accessToken
    self.resourceId = resourceId
  }

  /// Normalized resource ID, falling back to the default Doubao 2.0 hourly resource when blank.
  public var effectiveResourceId: String {
    let trimmed = resourceId.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? VolcengineResourcePreset.defaultResourceId : trimmed
  }

  /// Only visible ASCII is valid in the service's HTTP credential headers.
  public var isConfigured: Bool {
    func validHeader(_ raw: String) -> Bool {
      let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      return !value.isEmpty && value.utf8.allSatisfy { (33...126).contains($0) }
    }
    guard validHeader(effectiveResourceId) else { return false }
    switch authMode {
    case .apiKey:
      return validHeader(apiKey)
    case .appAndToken:
      return validHeader(appId) && validHeader(accessToken)
    }
  }

  /// Whether any secret value is currently stored.
  public var hasAnySecret: Bool {
    !apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !appId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  public var description: String {
    "VolcengineCredentials(authMode: \(authMode.rawValue), configured: \(isConfigured))"
  }

  public var debugDescription: String { description }
}

/// Persists Volcengine credentials exclusively in a device-only `SecretStore` (Keychain).
public struct VoiceInputSecretStore: Sendable {
  public static let defaultService = VoiceInputStorage.service
  public static let accountKey = VoiceInputStorage.credentials

  private let store: any SecretStore
  private let account: String

  public init(
    store: any SecretStore = KeychainStore(service: VoiceInputSecretStore.defaultService),
    account: String = VoiceInputSecretStore.accountKey
  ) {
    self.store = store
    self.account = account
  }

  /// Loads stored credentials, returning `nil` when none have been saved yet.
  public func load() throws -> VolcengineCredentials? {
    guard let data = try store.read(account: account) else { return nil }
    return try JSONDecoder().decode(VolcengineCredentials.self, from: data)
  }

  /// Encrypts and writes credentials to the device-only secret store.
  public func save(_ credentials: VolcengineCredentials) throws {
    let trimmed = VolcengineCredentials(
      authMode: credentials.authMode,
      apiKey: credentials.apiKey.trimmingCharacters(in: .whitespacesAndNewlines),
      appId: credentials.appId.trimmingCharacters(in: .whitespacesAndNewlines),
      accessToken: credentials.accessToken.trimmingCharacters(in: .whitespacesAndNewlines),
      resourceId: credentials.effectiveResourceId
    )
    if !trimmed.hasAnySecret {
      try clear()
      return
    }
    let data = try JSONEncoder().encode(trimmed)
    try store.write(data, account: account)
  }

  /// Removes stored credentials from the secret store.
  public func clear() throws {
    try store.delete(account: account)
  }
}

/// Non-secret device-local voice input preferences stored in `UserDefaults`.
public enum VoiceInputPreferences {
  public static let engineKey = VoiceInputStorage.engine
  public static let enablePuncKey = "voiceInput.volcengine.enablePunc"
  public static let enableItnKey = "voiceInput.volcengine.enableItn"
  public static let enableDdcKey = "voiceInput.volcengine.enableDdc"
  public static let enableTwoPassKey = "voiceInput.volcengine.enableTwoPass"
  public static let appleServerConsentLocalesKey = "voiceInput.appleServerConsentLocales"
  /// Maximum duration of a single voice recording before automatic finalization.
  public static let maxRecordingDurationSeconds = 60

  public static func engine(in defaults: UserDefaults = .standard) -> VoiceInputEngine {
    guard let raw = defaults.string(forKey: engineKey),
      let parsed = VoiceInputEngine(rawValue: raw)
    else {
      return .system
    }
    return parsed
  }

  public static func setEngine(_ engine: VoiceInputEngine, in defaults: UserDefaults = .standard) {
    defaults.set(engine.rawValue, forKey: engineKey)
  }

  public static func polishOptions(in defaults: UserDefaults = .standard) -> VolcenginePolishOptions {
    VolcenginePolishOptions(
      enablePunctuation: defaults.object(forKey: enablePuncKey) as? Bool ?? true,
      enableItn: defaults.object(forKey: enableItnKey) as? Bool ?? true,
      enableDisfluencyCorrection: defaults.object(forKey: enableDdcKey) as? Bool ?? true,
      enableTwoPass: defaults.object(forKey: enableTwoPassKey) as? Bool ?? true
    )
  }

  public static func setPolishOptions(_ options: VolcenginePolishOptions, in defaults: UserDefaults = .standard) {
    defaults.set(options.enablePunctuation, forKey: enablePuncKey)
    defaults.set(options.enableItn, forKey: enableItnKey)
    defaults.set(options.enableDisfluencyCorrection, forKey: enableDdcKey)
    defaults.set(options.enableTwoPass, forKey: enableTwoPassKey)
  }

  /// Normalized consent key for a locale (e.g. `zh-cn`, `en-us`).
  public static func normalizedLocaleKey(_ identifier: String) -> String {
    identifier
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "_", with: "-")
      .lowercased()
  }

  public static func consentedAppleServerLocales(in defaults: UserDefaults = .standard) -> Set<String> {
    Set((defaults.stringArray(forKey: appleServerConsentLocalesKey) ?? []).map(normalizedLocaleKey))
  }

  public static func hasAppleServerConsent(for localeIdentifier: String, in defaults: UserDefaults = .standard) -> Bool
  {
    consentedAppleServerLocales(in: defaults).contains(normalizedLocaleKey(localeIdentifier))
  }

  public static func grantAppleServerConsent(for localeIdentifier: String, in defaults: UserDefaults = .standard) {
    var locales = consentedAppleServerLocales(in: defaults)
    locales.insert(normalizedLocaleKey(localeIdentifier))
    defaults.set(Array(locales).sorted(), forKey: appleServerConsentLocalesKey)
  }

  public static func resetAppleServerConsent(in defaults: UserDefaults = .standard) {
    defaults.removeObject(forKey: appleServerConsentLocalesKey)
  }
}

/// Resolves the speech recognition locale from the app's active language setting.
public enum VoiceLanguageResolver {
  /// Returns a speech-recognizer locale matching the app language, supporting Chinese/English speech.
  public static func recognitionLocale(
    appLanguage: AppLanguage,
    shownLanguageCode: String? = ShownLanguage.code,
    preferredLanguages: [String] = Locale.preferredLanguages
  ) -> Locale {
    switch appLanguage {
    case .simplifiedChinese:
      return Locale(identifier: "zh-CN")
    case .english:
      return Locale(identifier: "en-US")
    case .system:
      let candidate = shownLanguageCode ?? preferredLanguages.first ?? "en-US"
      let lowered = candidate.lowercased()
      if lowered.hasPrefix("zh") {
        if lowered.contains("hant") || lowered.contains("tw") {
          return Locale(identifier: "zh-TW")
        }
        if lowered.contains("hk") {
          return Locale(identifier: "zh-HK")
        }
        return Locale(identifier: "zh-CN")
      }
      if lowered.hasPrefix("en") {
        return Locale(identifier: "en-US")
      }
      return Locale(identifier: candidate)
    }
  }
}

/// Deterministic insertion of recognized dictation text into an existing composer draft.
public enum VoiceTranscriptInsertion {
  public struct Result: Equatable, Sendable {
    public var text: String
    /// UTF-16 offset for positioning `UITextView` / `PlainTextEditor` caret right after the insertion.
    public var caretUTF16Offset: Int

    public init(text: String, caretUTF16Offset: Int) {
      self.text = text
      self.caretUTF16Offset = caretUTF16Offset
    }
  }

  /// Inserts `transcript` into `draft` at `caretUTF16Offset` (clamped to bounds, appending when nil).
  /// Inserts a space around Latin/digit boundaries while avoiding spurious spaces between CJK text.
  public static func insert(
    _ transcript: String,
    into draft: String,
    caretUTF16Offset: Int? = nil
  ) -> Result {
    let cleaned = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
    let nsDraft = draft as NSString
    let safeOffset = min(max(0, caretUTF16Offset ?? nsDraft.length), nsDraft.length)
    guard !cleaned.isEmpty else {
      return Result(text: draft, caretUTF16Offset: safeOffset)
    }

    let prefix = nsDraft.substring(to: safeOffset)
    let suffix = nsDraft.substring(from: safeOffset)

    let leadingSpace = needsSpaceBetween(prefix.last, cleaned.first) ? " " : ""
    let trailingSpace = needsSpaceBetween(cleaned.last, suffix.first) ? " " : ""

    let inserted = leadingSpace + cleaned
    let combined = prefix + inserted + trailingSpace + suffix
    let nextCaret = (prefix as NSString).length + (inserted as NSString).length
    return Result(text: combined, caretUTF16Offset: nextCaret)
  }

  private static func needsSpaceBetween(_ left: Character?, _ right: Character?) -> Bool {
    guard let left, let right else { return false }
    if left.isWhitespace || right.isWhitespace { return false }
    if isCJKOrWidePunctuation(left) || isCJKOrWidePunctuation(right) { return false }
    if isOpeningPunctuation(left) || isClosingPunctuation(right) { return false }
    return isASCIIWordOrClosingPunctuation(left) && isASCIIWordOrOpeningPunctuation(right)
  }

  private static func isCJKOrWidePunctuation(_ ch: Character) -> Bool {
    guard let scalar = ch.unicodeScalars.first else { return false }
    switch scalar.value {
    case 0x3000...0x303F,  // CJK Symbols and Punctuation
      0x3400...0x4DBF,  // CJK Unified Ideographs Extension A
      0x4E00...0x9FFF,  // CJK Unified Ideographs
      0xF900...0xFAFF,  // CJK Compatibility Ideographs
      0xFF00...0xFFEF:  // Halfwidth and Fullwidth Forms
      return true
    default:
      return false
    }
  }

  private static func isOpeningPunctuation(_ ch: Character) -> Bool {
    ch == "(" || ch == "[" || ch == "{" || ch == "/" || ch == "\n"
  }

  private static func isClosingPunctuation(_ ch: Character) -> Bool {
    ch == "." || ch == "," || ch == "!" || ch == "?" || ch == ":" || ch == ";" || ch == ")" || ch == "]" || ch == "}"
  }

  private static func isASCIIWordOrClosingPunctuation(_ ch: Character) -> Bool {
    ch.isASCII && (ch.isLetter || ch.isNumber || isClosingPunctuation(ch))
  }

  private static func isASCIIWordOrOpeningPunctuation(_ ch: Character) -> Bool {
    ch.isASCII && (ch.isLetter || ch.isNumber || ch == "(" || ch == "[" || ch == "\"")
  }
}

/// A recognizer may report a failure before its final result resumes. During an involuntary
/// pause the first completion owns the last nonempty preview. Explicit cancellation discards it.
public struct PausedVoiceTranscript: Sendable {
  private var preview: String?

  public init() {}

  public mutating func begin(_ transcript: String) {
    preview = transcript
  }

  public mutating func observe(_ text: String) {
    guard preview != nil, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    preview = text
  }

  public mutating func take() -> String? {
    defer { preview = nil }
    guard let text = preview?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
    return text
  }

  public mutating func cancel() {
    preview = nil
  }
}
