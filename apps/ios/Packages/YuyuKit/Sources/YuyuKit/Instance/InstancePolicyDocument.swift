import CoreFoundation
import Foundation

/// The limits a company sets, as its server sends them under `policy` and as device management
/// delivers them. Every client reads them by the same rules.
///
/// A value of another type, or one out of range, voids the whole document, because a limit nobody can
/// read must never pass for no limit. Unknown keys are ignored: a later limit comes with a name in
/// `requiredCapabilities`, and a name this version does not know closes everything.
struct InstancePolicyDocument: Equatable, Sendable {
  var version: Int
  var expiresAt: Date?
  var minimumClientVersion: SemanticVersion?
  var requiredCapabilities: [String]
  var flags: InstancePolicyFlags

  init?(_ raw: JSONValue) {
    guard let object = raw.objectValue, let version = object["policyVersion"]?.intValue, version >= 1 else {
      return nil
    }
    do {
      let values = Values(object: object)
      self.version = version
      expiresAt = try values.read("expiresAt") { $0.stringValue.flatMap(Self.date) }
      minimumClientVersion = try values.read("minimumClientVersion") {
        $0.stringValue.flatMap { SemanticVersion(strict: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
      }
      requiredCapabilities = try values.read("requiredCapabilities") { Self.list($0, longest: 64) } ?? []
      flags = InstancePolicyFlags(
        allowPublicEgress: try values.read("allowPublicEgress", \.boolValue),
        allowPublicUpdates: try values.read("allowPublicUpdates", \.boolValue),
        allowOfficialMarketplace: try values.read("allowOfficialMarketplace", \.boolValue),
        allowOfficialRelay: try values.read("allowOfficialRelay", \.boolValue),
        allowPublicSharing: try values.read("allowPublicSharing", \.boolValue),
        allowExternalAvatars: try values.read("allowExternalAvatars", \.boolValue),
        allowSiteIcons: try values.read("allowSiteIcons", \.boolValue),
        disallowPersonalSpace: try values.read("disallowPersonalSpace", \.boolValue),
        allowedRelayOrigins: try values.read("allowedRelayOrigins") { value in
          guard let addresses = Self.list(value) else { return nil }
          let origins = addresses.compactMap { CanonicalOrigin.normalize($0) }
          return origins.count == addresses.count ? origins : nil
        })
      // Limits on what computers and the server do. This app does none of it, but a document with one of
      // them wrong is no more to be believed than any other.
      for key in ["allowCloudSync", "allowNativePluginDownloads"] { _ = try values.read(key, \.boolValue) }
      for key in ["allowedModelEndpoints", "allowedGitHosts"] { _ = try values.read(key) { Self.list($0) } }
      // The type is spelled out, since `nil` would also pass for JSON's null here and count as read.
      _ = try values.read("retentionDays") { days -> Bool? in
        ["tasks", "audit"].allSatisfy { (days[$0]?.intValue ?? 0) >= 1 } ? true : nil
      }
    } catch {
      return nil
    }
  }

  /// The values of a document by key.
  struct Values {
    struct Unreadable: Error {}

    var object: JSONObject

    /// The value under `key`, nil only when the key is not there; one that does not parse throws.
    func read<Value>(_ key: String, _ parse: (JSONValue) -> Value?) throws -> Value? {
      guard let raw = object[key] else { return nil }
      guard let value = parse(raw) else { throw Unreadable() }
      return value
    }
  }

  /// Text without control characters, trimmed; nil when empty or too long.
  static func text(_ value: JSONValue, longest: Int) -> String? {
    guard let trimmed = value.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
      (1...longest).contains(trimmed.utf16.count),
      !trimmed.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f })
    else { return nil }
    return trimmed
  }

  private static func list(_ value: JSONValue, longest: Int = 256) -> [String]? {
    guard case .array(let items) = value, items.count <= 64 else { return nil }
    let texts = items.compactMap { text($0, longest: longest) }
    return texts.count == items.count ? texts : nil
  }

  /// A time as the desktop's `Date.parse` reads it: ISO 8601, where a date alone is midnight in UTC and
  /// a time without a zone is this device's.
  private static func date(_ text: String) -> Date? {
    let form = Regex<AnyRegexOutput>(
      /([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?)?/
    )
    guard let found = text.wholeMatch(of: form)?.output else { return nil }
    func number(_ group: Int) -> Int { found[group].substring.flatMap { Int($0) } ?? 0 }
    let parts = DateComponents(
      year: number(1), month: number(2), day: number(3), hour: number(4), minute: number(5), second: number(6))
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    guard parts.isValidDate(in: calendar) else { return nil }
    if let zone = found[7].substring {
      let digits = zone.filter(\.isNumber)
      let offset = (Int(digits.prefix(2)) ?? 0) * 3600 + (Int(digits.suffix(2)) ?? 0) * 60
      guard let fixed = TimeZone(secondsFromGMT: zone.hasPrefix("-") ? -offset : offset) else { return nil }
      calendar.timeZone = fixed
    } else if found[4].substring != nil {
      calendar.timeZone = .current
    }
    return calendar.date(from: parts)
  }
}

// MARK: - Managed App Configuration

extension ManagedInstanceConfig {
  /// Reads what device management set (`UserDefaults` key `com.apple.configuration.managed`): the limits
  /// of a policy document, and the server the device is locked to.
  ///
  /// Nil only when nothing was set. Anything there that cannot be read locks the app (`isMalformed`), so a
  /// typing mistake in the management console never opens what the company meant to close.
  public init?(managedValue: Any?) {
    guard let managedValue else { return nil }
    let raw = JSONValue(propertyList: managedValue)
    if raw.objectValue?.isEmpty == true { return nil }
    self = Self(raw) ?? ManagedInstanceConfig(isMalformed: true)
  }

  private init?(_ raw: JSONValue) {
    guard let object = raw.objectValue, object["schemaVersion"]?.intValue == 1,
      let policy = InstancePolicyDocument(raw)
    else { return nil }
    do {
      let values = InstancePolicyDocument.Values(object: object)
      lockedOrigin = try values.read("lockedInstanceOrigin") { value in
        guard let address = value.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        // A bare host name counts as https.
        return CanonicalOrigin.normalize(address.contains("://") ? address : "https://\(address)")
      }
      lockedInstanceId = try values.read("lockedInstanceId") {
        $0.stringValue.flatMap(UUID.init(uuidString:))?.uuidString.lowercased()
      }
      lockedName = try values.read("lockedInstanceName") { InstancePolicyDocument.text($0, longest: 120) }
      lockedCertificateSHA256 = try values.read("lockedCertificateSha256") {
        $0.stringValue.flatMap(CertificateVerifier.normalizeFingerprint)
      }
    } catch {
      return nil
    }
    minimumClientVersion = policy.minimumClientVersion?.description
    expiresAt = policy.expiresAt
    requiredCapabilities = policy.requiredCapabilities
    forcedPolicyFlags = policy.flags
    allowOfficial =
      policy.flags.disallowPersonalSpace != true && lockedOrigin == nil && lockedInstanceId == nil
      && lockedCertificateSHA256 == nil
    isMalformed = false
  }
}

extension JSONValue {
  /// A property list value as JSON. What JSON has no form for, such as a date, becomes null, which no
  /// setting takes.
  init(propertyList value: Any) {
    switch value {
    case let text as String:
      self = .string(text)
    case let number as NSNumber:
      // `as? Bool` would take 0 and 1 too, and a number would take true.
      if CFGetTypeID(number) == CFBooleanGetTypeID() {
        self = .bool(number.boolValue)
      } else {
        self = Int(exactly: number).map(JSONValue.int) ?? .double(number.doubleValue)
      }
    case let items as [Any]:
      self = .array(items.map(JSONValue.init(propertyList:)))
    case let object as [String: Any]:
      self = .object(object.mapValues(JSONValue.init(propertyList:)))
    default:
      self = .null
    }
  }
}
