import CryptoKit
import Foundation
import Synchronization
import os

// MARK: - Canonical Origin & Version

/// Normalizes and validates HTTPS server origins and same-origin relative API paths
/// according to the instance discovery protocol.
public enum CanonicalOrigin {
  /// Returns the canonical origin (`https://host` or `https://host:port`), lowercase host,
  /// without trailing slash, default port `:443`, path, query, fragment, or userinfo.
  /// - Parameter allowLoopbackHTTP: Permits `http://localhost`, `http://127.0.0.1`, and `http://[::1]`
  ///   for local development and automated tests only; production self-hosted servers require HTTPS.
  public static func normalize(_ raw: String, allowLoopbackHTTP: Bool = false) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
      !trimmed.contains(where: {
        $0.isWhitespace || $0.isNewline || $0.isASCII && $0.asciiValue.map({ $0 < 32 }) == true
      }),
      let components = URLComponents(string: trimmed),
      let scheme = components.scheme?.lowercased(),
      components.user == nil,
      components.password == nil,
      components.query == nil,
      components.fragment == nil,
      components.percentEncodedPath.isEmpty || components.percentEncodedPath == "/",
      let rawHost = components.host, !rawHost.isEmpty
    else {
      return nil
    }

    let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    guard !host.isEmpty, !host.hasSuffix("."), !host.contains(".."), isValidHost(host) else { return nil }

    switch scheme {
    case "https":
      break
    case "http":
      guard allowLoopbackHTTP && isLoopbackHost(host) else { return nil }
    default:
      return nil
    }

    if let port = components.port {
      guard (1...65535).contains(port) else { return nil }
      let defaultPort = scheme == "https" ? 443 : 80
      let formattedHost = host.contains(":") ? "[\(host)]" : host
      return port == defaultPort ? "\(scheme)://\(formattedHost)" : "\(scheme)://\(formattedHost):\(port)"
    }
    let formattedHost = host.contains(":") ? "[\(host)]" : host
    return "\(scheme)://\(formattedHost)"
  }

  /// Extracts the lowercase host name (without IPv6 brackets) from a canonical or raw origin URL.
  public static func host(of urlString: String) -> String? {
    guard let components = URLComponents(string: urlString.trimmingCharacters(in: .whitespacesAndNewlines)),
      let rawHost = components.host, !rawHost.isEmpty
    else { return nil }
    return rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
  }

  /// Extracts the canonical origin (`scheme://host[:port]`) of any URL, preserving scheme and non-default port.
  public static func origin(of url: URL, allowLoopbackHTTP: Bool = false) -> String? {
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return nil }
    components.user = nil
    components.password = nil
    components.path = ""
    components.query = nil
    components.fragment = nil
    guard let built = components.string else { return nil }
    return normalize(built, allowLoopbackHTTP: allowLoopbackHTTP)
  }

  /// True when `url` has the exact same canonical scheme, host, and port as `expectedOrigin`.
  public static func isSameOrigin(_ url: URL, as expectedOrigin: String, allowLoopbackHTTP: Bool = false) -> Bool {
    guard let normalizedExpected = normalize(expectedOrigin, allowLoopbackHTTP: allowLoopbackHTTP),
      let actual = origin(of: url, allowLoopbackHTTP: allowLoopbackHTTP)
    else {
      return false
    }
    return actual == normalizedExpected
  }

  /// Validates a same-origin relative API path from a discovery document (e.g. `/api/oauth/token`).
  /// Rejects protocol-relative URLs (`//`), traversal segments (`..`), queries, fragments, and whitespace.
  public static func safeRelativePath(_ raw: String) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed == raw,
      trimmed.hasPrefix("/"),
      !trimmed.hasPrefix("//"),
      !trimmed.contains("?"),
      !trimmed.contains("#"),
      !trimmed.contains("\\"),
      !trimmed.contains(where: { $0.isWhitespace || $0.isNewline || ($0.isASCII && ($0.asciiValue ?? 0) < 32) })
    else {
      return nil
    }
    let segments = trimmed.split(separator: "/", omittingEmptySubsequences: false)
    guard !segments.contains(".."), !segments.contains(".") else { return nil }
    return trimmed
  }

  /// Builds a same-origin URL from a canonical origin and a validated relative path.
  public static func url(origin: String, path: String, allowLoopbackHTTP: Bool = false) -> URL? {
    guard let canonical = normalize(origin, allowLoopbackHTTP: allowLoopbackHTTP),
      let safePath = safeRelativePath(path),
      let built = URL(string: canonical + safePath),
      isSameOrigin(built, as: canonical, allowLoopbackHTTP: allowLoopbackHTTP)
    else {
      return nil
    }
    return built
  }

  /// This device's own addresses, as `host(of:)` gives them.
  static func isLoopbackHost(_ host: String) -> Bool {
    host == "localhost" || host == "127.0.0.1" || host == "::1"
  }

  private static func isValidHost(_ host: String) -> Bool {
    // IPv6 literal (URLComponents strips surrounding brackets)
    if host.contains(":") {
      return host.unicodeScalars.allSatisfy {
        ("0"..."9").contains($0) || ("a"..."f").contains($0) || $0 == ":" || $0 == "."
      }
    }
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard !labels.isEmpty else { return false }
    return labels.allSatisfy { label in
      (1...63).contains(label.count)
        && label.first != "-"
        && label.last != "-"
        && label.unicodeScalars.allSatisfy {
          ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-"
        }
    }
  }
}

/// Strict three-part numeric version (`major.minor.patch`) matching the instance version floor check.
public struct SemanticVersion: Comparable, Codable, Hashable, Sendable, CustomStringConvertible {
  public var major: Int
  public var minor: Int
  public var patch: Int

  public init(major: Int, minor: Int, patch: Int) {
    self.major = major
    self.minor = minor
    self.patch = patch
  }

  /// Parses an exact `major.minor.patch` string with non-negative integers and no leading zeros.
  public init?(strict text: String) {
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3 else { return nil }
    var values: [Int] = []
    values.reserveCapacity(3)
    for part in parts {
      guard !part.isEmpty, part.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
      if part.count > 1 && part.first == "0" { return nil }
      guard let number = Int(part), number >= 0 else { return nil }
      values.append(number)
    }
    self.major = values[0]
    self.minor = values[1]
    self.patch = values[2]
  }

  /// Parses a bundle marketing version (`1.0.1`, or `1.0` normalized to `1.0.0`).
  public static func fromBundleVersion(_ raw: String?) -> SemanticVersion? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    if let strict = SemanticVersion(strict: trimmed) { return strict }
    let parts = trimmed.split(separator: ".", omittingEmptySubsequences: false)
    if parts.count == 2 {
      return SemanticVersion(strict: "\(parts[0]).\(parts[1]).0")
    }
    return nil
  }

  public var description: String { "\(major).\(minor).\(patch)" }

  public static func < (lhs: SemanticVersion, rhs: SemanticVersion) -> Bool {
    if lhs.major != rhs.major { return lhs.major < rhs.major }
    if lhs.minor != rhs.minor { return lhs.minor < rhs.minor }
    return lhs.patch < rhs.patch
  }
}

// MARK: - Instance Discovery Schema

public enum InstanceMode: String, Codable, Hashable, Sendable {
  case hosted
  case selfHosted = "self-hosted"
}

public enum InstanceEgress: String, Codable, Hashable, Sendable {
  case hosted
  case internalOnly = "internal"
}

public enum InstanceRecovery: String, Codable, Hashable, Sendable {
  case membersOnly = "members-only"
  case companyOptional = "company-optional"
}

public struct InstanceIdentityProvider: Codable, Hashable, Sendable {
  public var type: String
  public var issuer: String?
  public var start: String?

  public init(type: String, issuer: String? = nil, start: String? = nil) {
    self.type = type
    self.issuer = issuer
    self.start = start
  }
}

public struct InstanceEndpoints: Codable, Hashable, Sendable {
  public var account: String
  public var token: String
  public var revoke: String
  public var me: String

  public init(
    account: String,
    token: String = "/api/oauth/token",
    revoke: String = "/api/oauth/revoke",
    me: String = "/api/v1/me"
  ) {
    self.account = account
    self.token = token
    self.revoke = revoke
    self.me = me
  }
}

/// Optional policy overrides delivered by an instance or MDM profile.
/// Policy flags can only narrow capabilities; they never widen beyond private/internal egress rules.
public struct InstancePolicyFlags: Codable, Hashable, Sendable {
  /// Off, nothing on the public internet is reached, the official service included.
  public var allowPublicEgress: Bool?
  public var allowPublicUpdates: Bool?
  public var allowOfficialMarketplace: Bool?
  /// Also covers push, which reaches this device through the same service.
  public var allowOfficialRelay: Bool?
  public var allowPublicSharing: Bool?
  public var allowExternalAvatars: Bool?
  public var allowSiteIcons: Bool?
  /// Keeps this device out of the official service while the server is in use.
  public var disallowPersonalSpace: Bool?
  /// The only self-hosted relays this device may use, as canonical origins; none when empty.
  public var allowedRelayOrigins: [String]?

  public init(
    allowPublicEgress: Bool? = nil,
    allowPublicUpdates: Bool? = nil,
    allowOfficialMarketplace: Bool? = nil,
    allowOfficialRelay: Bool? = nil,
    allowPublicSharing: Bool? = nil,
    allowExternalAvatars: Bool? = nil,
    allowSiteIcons: Bool? = nil,
    disallowPersonalSpace: Bool? = nil,
    allowedRelayOrigins: [String]? = nil
  ) {
    self.allowPublicEgress = allowPublicEgress
    self.allowPublicUpdates = allowPublicUpdates
    self.allowOfficialMarketplace = allowOfficialMarketplace
    self.allowOfficialRelay = allowOfficialRelay
    self.allowPublicSharing = allowPublicSharing
    self.allowExternalAvatars = allowExternalAvatars
    self.allowSiteIcons = allowSiteIcons
    self.disallowPersonalSpace = disallowPersonalSpace
    self.allowedRelayOrigins = allowedRelayOrigins
  }
}

public enum InstanceDiscoveryError: Error, Equatable, Sendable, LocalizedError {
  case invalidOrigin
  case invalidJSON
  case unsupportedSchemaVersion(Int)
  case invalidInstanceId
  case invalidName
  case invalidMode(String)
  case invalidEgress(String)
  case invalidRecovery(String)
  case invalidVersion(String)
  case originMismatch(expected: String, actual: String)
  case invalidEndpointPath(String)
  case missingAccountModule
  case missingOIDCProvider
  case invalidOIDCIssuer
  case hostedCannotUseCompanyRecovery
  case selfHostedRequiresInternalEgress
  case policyVersionRollback(previous: Int, current: Int)
  case instanceIdChanged(previous: String, current: String)

  public var errorDescription: String? {
    switch self {
    case .invalidOrigin: "Invalid server address."
    case .invalidJSON: "The server returned an unreadable instance document."
    case .unsupportedSchemaVersion(let version): "Unsupported server schema version \(version)."
    case .invalidInstanceId: "The server did not provide a valid instance ID."
    case .invalidName: "The server did not provide a valid display name."
    case .invalidMode(let mode): "Unknown server mode: \(mode)."
    case .invalidEgress(let egress): "Unknown egress policy: \(egress)."
    case .invalidRecovery(let recovery): "Unknown recovery policy: \(recovery)."
    case .invalidVersion(let version): "Invalid minimum client version: \(version)."
    case .originMismatch: "The server address does not match its declared account origin."
    case .invalidEndpointPath(let path): "Invalid endpoint path: \(path)."
    case .missingAccountModule: "This server does not enable the account module."
    case .missingOIDCProvider: "This company server does not advertise an OIDC sign-in provider."
    case .invalidOIDCIssuer: "The server's OIDC issuer address is invalid."
    case .hostedCannotUseCompanyRecovery: "Hosted instances cannot advertise company key recovery."
    case .selfHostedRequiresInternalEgress: "Self-hosted instances must enforce internal egress."
    case .policyVersionRollback: "The server returned an older policy version than previously verified."
    case .instanceIdChanged: "This address now reports a different instance ID."
    }
  }
}

/// Validated response from same-origin `GET /api/v1/instance`.
public struct InstanceDiscovery: Equatable, Sendable {
  public var schemaVersion: Int
  public var instanceId: String
  public var mode: InstanceMode
  public var name: String
  public var identityProviders: [InstanceIdentityProvider]
  public var endpoints: InstanceEndpoints
  public var minimumClientVersion: SemanticVersion
  public var modules: [String]
  public var egress: InstanceEgress
  public var recovery: InstanceRecovery
  public var policyVersion: Int?
  public var policyExpiresAt: Date?
  public var policyFlags: InstancePolicyFlags?
  public var requiredCapabilities: [String]
  /// Whether the server renews sign-ins without the browser: `session.renewal` is `idp`.
  public var renewsSignIns: Bool
  /// The keys the server signs receipts of team records with: the one in use, then earlier ones.
  public var receiptKeys: [Data]

  public init(
    schemaVersion: Int = 1,
    instanceId: String,
    mode: InstanceMode,
    name: String,
    identityProviders: [InstanceIdentityProvider],
    endpoints: InstanceEndpoints,
    minimumClientVersion: SemanticVersion,
    modules: [String],
    egress: InstanceEgress,
    recovery: InstanceRecovery,
    policyVersion: Int? = nil,
    policyExpiresAt: Date? = nil,
    policyFlags: InstancePolicyFlags? = nil,
    requiredCapabilities: [String] = [],
    renewsSignIns: Bool = false,
    receiptKeys: [Data] = []
  ) {
    self.schemaVersion = schemaVersion
    self.instanceId = instanceId
    self.mode = mode
    self.name = name
    self.identityProviders = identityProviders
    self.endpoints = endpoints
    self.minimumClientVersion = minimumClientVersion
    self.modules = modules
    self.egress = egress
    self.recovery = recovery
    self.policyVersion = policyVersion
    self.policyExpiresAt = policyExpiresAt
    self.policyFlags = policyFlags
    self.requiredCapabilities = requiredCapabilities
    self.renewsSignIns = renewsSignIns
    self.receiptKeys = receiptKeys
  }

  /// Parses and strictly validates a discovery JSON payload against `expectedOrigin`.
  public static func parse(
    data: Data,
    expectedOrigin: String,
    allowLoopbackHTTP: Bool = false
  ) throws -> InstanceDiscovery {
    guard let canonicalExpected = CanonicalOrigin.normalize(expectedOrigin, allowLoopbackHTTP: allowLoopbackHTTP) else {
      throw InstanceDiscoveryError.invalidOrigin
    }
    guard let json = try? JSONDecoder().decode(JSONValue.self, from: data),
      json.objectValue != nil
    else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard let schemaVersion = json["schemaVersion"]?.intValue else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard schemaVersion == 1 else {
      throw InstanceDiscoveryError.unsupportedSchemaVersion(schemaVersion)
    }
    guard let rawInstanceId = json["instanceId"]?.stringValue,
      let parsedUUID = UUID(uuidString: rawInstanceId)
    else {
      throw InstanceDiscoveryError.invalidInstanceId
    }
    let instanceId = parsedUUID.uuidString.lowercased()

    guard let rawName = json["name"]?.stringValue else {
      throw InstanceDiscoveryError.invalidName
    }
    let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty, name.count <= 120 else {
      throw InstanceDiscoveryError.invalidName
    }

    guard let rawMode = json["mode"]?.stringValue else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard let mode = InstanceMode(rawValue: rawMode) else {
      throw InstanceDiscoveryError.invalidMode(rawMode)
    }

    guard let rawEgress = json["egress"]?.stringValue else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard let egress = InstanceEgress(rawValue: rawEgress) else {
      throw InstanceDiscoveryError.invalidEgress(rawEgress)
    }

    guard let rawRecovery = json["recovery"]?.stringValue else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard let recovery = InstanceRecovery(rawValue: rawRecovery) else {
      throw InstanceDiscoveryError.invalidRecovery(rawRecovery)
    }

    if mode == .hosted && recovery == .companyOptional {
      throw InstanceDiscoveryError.hostedCannotUseCompanyRecovery
    }
    if mode == .selfHosted && egress != .internalOnly {
      throw InstanceDiscoveryError.selfHostedRequiresInternalEgress
    }

    guard let rawMinVersion = json["minimumClientVersion"]?.stringValue else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard let minVersion = SemanticVersion(strict: rawMinVersion) else {
      throw InstanceDiscoveryError.invalidVersion(rawMinVersion)
    }

    guard case .array(let rawModules)? = json["modules"] else {
      throw InstanceDiscoveryError.invalidJSON
    }
    let modules = rawModules.compactMap(\.stringValue)
    guard modules.count == rawModules.count, modules.contains("account") else {
      throw InstanceDiscoveryError.missingAccountModule
    }

    guard let rawEndpoints = json["endpoints"],
      let rawAccountOrigin = rawEndpoints["account"]?.stringValue,
      let rawTokenPath = rawEndpoints["token"]?.stringValue,
      let rawRevokePath = rawEndpoints["revoke"]?.stringValue,
      let rawMePath = rawEndpoints["me"]?.stringValue
    else {
      throw InstanceDiscoveryError.invalidJSON
    }
    guard let canonicalAccountOrigin = CanonicalOrigin.normalize(rawAccountOrigin, allowLoopbackHTTP: allowLoopbackHTTP)
    else {
      throw InstanceDiscoveryError.originMismatch(expected: canonicalExpected, actual: rawAccountOrigin)
    }
    guard canonicalAccountOrigin == canonicalExpected else {
      throw InstanceDiscoveryError.originMismatch(expected: canonicalExpected, actual: canonicalAccountOrigin)
    }
    guard let tokenPath = CanonicalOrigin.safeRelativePath(rawTokenPath) else {
      throw InstanceDiscoveryError.invalidEndpointPath(rawTokenPath)
    }
    guard let revokePath = CanonicalOrigin.safeRelativePath(rawRevokePath) else {
      throw InstanceDiscoveryError.invalidEndpointPath(rawRevokePath)
    }
    guard let mePath = CanonicalOrigin.safeRelativePath(rawMePath) else {
      throw InstanceDiscoveryError.invalidEndpointPath(rawMePath)
    }
    let endpoints = InstanceEndpoints(
      account: canonicalAccountOrigin,
      token: tokenPath,
      revoke: revokePath,
      me: mePath)

    guard case .array(let rawProviders)? = json["identityProviders"] else {
      throw InstanceDiscoveryError.invalidJSON
    }
    var providers: [InstanceIdentityProvider] = []
    for item in rawProviders {
      guard let type = item["type"]?.stringValue, !type.isEmpty else {
        throw InstanceDiscoveryError.invalidJSON
      }
      let issuer = item["issuer"]?.stringValue
      let start = item["start"]?.stringValue
      if type == "oidc" {
        guard let rawIssuer = issuer else {
          throw InstanceDiscoveryError.invalidOIDCIssuer
        }
        let validatedIssuer: String
        if let canonicalIssuer = CanonicalOrigin.normalize(rawIssuer, allowLoopbackHTTP: allowLoopbackHTTP) {
          validatedIssuer = canonicalIssuer
        } else if Self.isValidOIDCIssuer(rawIssuer, allowLoopbackHTTP: allowLoopbackHTTP) {
          validatedIssuer = rawIssuer
        } else {
          throw InstanceDiscoveryError.invalidOIDCIssuer
        }
        guard let start, let safeStart = CanonicalOrigin.safeRelativePath(start) else {
          throw InstanceDiscoveryError.invalidEndpointPath(start ?? "")
        }
        providers.append(InstanceIdentityProvider(type: type, issuer: validatedIssuer, start: safeStart))
      } else {
        providers.append(InstanceIdentityProvider(type: type, issuer: issuer, start: start))
      }
    }
    if mode == .selfHosted && !providers.contains(where: { $0.type == "oidc" }) {
      throw InstanceDiscoveryError.missingOIDCProvider
    }

    var policy: InstancePolicyDocument?
    if let rawPolicy = json["policy"] {
      policy = InstancePolicyDocument(rawPolicy)
      guard policy != nil else { throw InstanceDiscoveryError.invalidJSON }
    }

    return InstanceDiscovery(
      schemaVersion: schemaVersion,
      instanceId: instanceId,
      mode: mode,
      name: name,
      identityProviders: providers,
      endpoints: endpoints,
      minimumClientVersion: max(minVersion, policy?.minimumClientVersion ?? minVersion),
      modules: modules,
      egress: egress,
      recovery: recovery,
      policyVersion: policy?.version,
      policyExpiresAt: policy?.expiresAt,
      policyFlags: policy?.flags,
      requiredCapabilities: policy?.requiredCapabilities ?? [],
      renewsSignIns: mode == .selfHosted && json["session"]?["renewal"]?.stringValue == "idp",
      receiptKeys: receiptKeys(json))
  }

  /// A server without teams names none, and one that cannot be read is left out: it verifies nothing.
  private static func receiptKeys(_ json: JSONValue) -> [Data] {
    var texts = [json["receiptPk"]?.stringValue]
    if case .array(let more)? = json["receiptVerifyKeys"] { texts += more.map(\.stringValue) }
    var keys: [Data] = []
    for case let text? in texts {
      guard let key = TeamWire.bytes(text), key.count == 32, !keys.contains(key) else { continue }
      keys.append(key)
    }
    return keys
  }

  private static func isValidOIDCIssuer(_ raw: String, allowLoopbackHTTP: Bool) -> Bool {
    guard let url = URL(string: raw),
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let scheme = components.scheme?.lowercased(),
      let host = components.host?.lowercased(), !host.isEmpty,
      components.user == nil, components.password == nil,
      components.query == nil, components.fragment == nil
    else { return false }
    if scheme == "https" { return true }
    if allowLoopbackHTTP && scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1") {
      return true
    }
    return false
  }
}

// MARK: - Pinned Certificate & Server Instance

/// A leaf TLS certificate explicitly verified and pinned by the user for a single server instance.
public struct PinnedCertificate: Codable, Hashable, Sendable {
  /// Lowercase host name bound to this pin.
  public var host: String
  /// Canonical HTTPS origin bound to this pin.
  public var origin: String
  /// SHA-256 of the full leaf X.509 DER certificate (64 lowercase hex characters).
  public var sha256Fingerprint: String
  /// Base64url SHA-256 of the leaf SubjectPublicKeyInfo (SPKI).
  public var spkiPin: String
  public var subjectSummary: String
  public var issuerSummary: String
  public var notBefore: Date
  public var notAfter: Date
  public var isSelfSigned: Bool
  public var trustedAt: Date

  public init(
    host: String,
    origin: String,
    sha256Fingerprint: String,
    spkiPin: String,
    subjectSummary: String,
    issuerSummary: String,
    notBefore: Date,
    notAfter: Date,
    isSelfSigned: Bool,
    trustedAt: Date = .now
  ) {
    self.host = host.lowercased()
    self.origin = origin
    self.sha256Fingerprint = sha256Fingerprint.lowercased()
    self.spkiPin = spkiPin
    self.subjectSummary = subjectSummary
    self.issuerSummary = issuerSummary
    self.notBefore = notBefore
    self.notAfter = notAfter
    self.isSelfSigned = isSelfSigned
    self.trustedAt = trustedAt
  }
}

/// Deterministic, collision-free per-instance storage and Keychain namespace.
/// Official hosted storage preserves legacy keys and paths so existing installations migrate seamlessly.
public struct InstanceStorageScope: Hashable, Sendable {
  public let instanceKey: String
  public let isOfficial: Bool
  public let expectedInstanceId: String?
  public let expectedOrigin: String

  public init(instance: ServerInstance) {
    self.isOfficial = instance.isOfficial
    self.expectedInstanceId = instance.instanceId
    self.expectedOrigin = instance.origin
    if instance.isOfficial {
      self.instanceKey = ServerInstance.officialId
    } else {
      let seed = "\(instance.instanceId ?? instance.id)\0\(instance.origin)"
      let digest = SHA256.hash(data: Data(seed.utf8))
      self.instanceKey = digest.prefix(16).map { String(format: "%02x", $0) }.joined()
    }
  }

  /// Only for locating removed storage. There is no longer an address to sign in to.
  init?(removedCompanyKey key: String) {
    guard key.utf8.count == 32, key.allSatisfy({ $0.isASCII && $0.isHexDigit && !$0.isUppercase }) else {
      return nil
    }
    instanceKey = key
    isOfficial = false
    expectedInstanceId = nil
    expectedOrigin = ""
  }

  static let companyAccountPrefix = "yuyu-instance-account-"

  public var keychainAccount: String {
    isOfficial ? "kettu-account" : Self.companyAccountPrefix + instanceKey
  }

  public var ownRelayKeychainNamespace: String {
    isOfficial ? "" : "inst-\(instanceKey)-"
  }

  public var deviceIdDefaultsKey: String {
    isOfficial ? "accountDeviceId" : "instance.\(instanceKey).accountDeviceId"
  }

  public var hostFilterDefaultsKey: String {
    isOfficial ? "computerFilter" : "instance.\(instanceKey).computerFilter"
  }

  public var openTeamDefaultsKey: String {
    isOfficial ? "openTeam" : "instance.\(instanceKey).openTeam"
  }

  public var hostOrderDefaultsKey: String {
    isOfficial ? HomeDisplayStorageKeys.hostOrder : "instance.\(instanceKey).hostOrder"
  }

  /// Isolated root directory for a company instance, or nil for official (which uses the top-level legacy layout).
  public func instanceRootFolder(base: URL = URL.applicationSupportDirectory) -> URL? {
    isOfficial
      ? nil
      : base.appending(path: "instances", directoryHint: .isDirectory)
        .appending(path: instanceKey, directoryHint: .isDirectory)
  }

  /// Creates the per-instance storage directories with restrictive owner-only permissions (`0700`).
  public func ensurePrivateDirectories(base: URL = URL.applicationSupportDirectory) throws {
    guard let root = instanceRootFolder(base: base) else { return }
    let parent = root.deletingLastPathComponent()
    let fm = FileManager.default
    let attrs: [FileAttributeKey: Any] = [.posixPermissions: NSNumber(value: Int16(0o700))]
    try fm.createDirectory(at: parent, withIntermediateDirectories: true, attributes: attrs)
    try? fm.setAttributes(attrs, ofItemAtPath: parent.path)
    try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: attrs)
    try? fm.setAttributes(attrs, ofItemAtPath: root.path)
  }

  public func knownHostsFile(base: URL = URL.applicationSupportDirectory) -> URL {
    if let root = instanceRootFolder(base: base) {
      return root.appending(path: "known-hosts.json")
    }
    return base.appending(path: "known-hosts.json")
  }

  public func deviceCacheFolder(base: URL = URL.applicationSupportDirectory) -> URL {
    if let root = instanceRootFolder(base: base) {
      return root.appending(path: "host-cache", directoryHint: .isDirectory)
    }
    return base.appending(path: "host-cache", directoryHint: .isDirectory)
  }

  public func draftsFolder(base: URL = URL.applicationSupportDirectory) -> URL {
    if let root = instanceRootFolder(base: base) {
      return root.appending(path: "drafts", directoryHint: .isDirectory)
    }
    return base.appending(path: "drafts", directoryHint: .isDirectory)
  }

  public func relayRegionsFile(base: URL) -> URL {
    if let root = instanceRootFolder(base: base) {
      return root.appending(path: "relay-regions.json")
    }
    return base.appending(path: "relay-regions.json")
  }

  /// Host IDs whose shared per-host disk caches (`PictureCache`, `ArtifactCache`) may be deleted
  /// when removing a server: every host known to the removed server except those still known to
  /// any remaining server.
  public static func hostIdsToPurge(
    removed removedHostIds: some Sequence<String>,
    remaining remainingHostIds: some Sequence<String>
  ) -> Set<String> {
    Set(removedHostIds).subtracting(remainingHostIds)
  }
}

/// A configured server instance (either the official hosted service or a self-hosted company server).
public struct ServerInstance: Codable, Hashable, Sendable, Identifiable {
  public static let officialId = "official"

  public var id: String
  public var instanceId: String?
  public var origin: String
  public var mode: InstanceMode
  public var name: String
  public var egress: InstanceEgress
  public var recovery: InstanceRecovery
  public var minimumClientVersion: String
  public var modules: [String]
  public var identityProviders: [InstanceIdentityProvider]
  public var endpoints: InstanceEndpoints
  public var pinnedCertificate: PinnedCertificate?
  public var policyVersion: Int?
  public var policyExpiresAt: Date?
  public var policyFlags: InstancePolicyFlags?
  public var requiredCapabilities: [String]
  public var addedAt: Date
  public var lastVerifiedAt: Date?

  public init(
    id: String,
    instanceId: String?,
    origin: String,
    mode: InstanceMode,
    name: String,
    egress: InstanceEgress,
    recovery: InstanceRecovery,
    minimumClientVersion: String,
    modules: [String],
    identityProviders: [InstanceIdentityProvider],
    endpoints: InstanceEndpoints,
    pinnedCertificate: PinnedCertificate? = nil,
    policyVersion: Int? = nil,
    policyExpiresAt: Date? = nil,
    policyFlags: InstancePolicyFlags? = nil,
    requiredCapabilities: [String] = [],
    addedAt: Date = .now,
    lastVerifiedAt: Date? = nil
  ) {
    self.id = id
    self.instanceId = instanceId
    self.origin = origin
    self.mode = mode
    self.name = name
    self.egress = egress
    self.recovery = recovery
    self.minimumClientVersion = minimumClientVersion
    self.modules = modules
    self.identityProviders = identityProviders
    self.endpoints = endpoints
    self.pinnedCertificate = pinnedCertificate
    self.policyVersion = policyVersion
    self.policyExpiresAt = policyExpiresAt
    self.policyFlags = policyFlags
    self.requiredCapabilities = requiredCapabilities
    self.addedAt = addedAt
    self.lastVerifiedAt = lastVerifiedAt
  }

  public var isOfficial: Bool { id == Self.officialId && mode == .hosted }
  /// A server that was added is a company's, whatever it calls itself.
  public var isPrivate: Bool { !isOfficial || egress == .internalOnly }
  public var originURL: URL { URL(string: origin) ?? AccountService.production }
  public var storageScope: InstanceStorageScope { InstanceStorageScope(instance: self) }

  /// The first OIDC provider advertised by a self-hosted company server.
  public var oidcProvider: InstanceIdentityProvider? {
    identityProviders.first(where: { $0.type == "oidc" })
  }

  /// Display-friendly host label (e.g. `yuyu.shanque.example`).
  public var displayHost: String {
    CanonicalOrigin.host(of: origin) ?? origin
  }

  /// Short uppercase identifier derived from the immutable installation UUID for UI display.
  public var shortInstanceCode: String? {
    guard let instanceId else { return nil }
    let hex = instanceId.replacingOccurrences(of: "-", with: "").uppercased()
    guard hex.count >= 8 else { return hex }
    let first = hex.prefix(4)
    let second = hex.dropFirst(4).prefix(4)
    return "\(first)-\(second)"
  }

  /// The built-in official hosted Yuyu Code instance.
  public static func official(origin: String = YuyuBrand.site) -> ServerInstance {
    let canonical = CanonicalOrigin.normalize(origin, allowLoopbackHTTP: true) ?? YuyuBrand.site
    return ServerInstance(
      id: Self.officialId,
      instanceId: nil,
      origin: canonical,
      mode: .hosted,
      name: YuyuBrand.name,
      egress: .hosted,
      recovery: .membersOnly,
      minimumClientVersion: "0.0.0",
      modules: ["account"],
      identityProviders: [
        InstanceIdentityProvider(type: "email"),
        InstanceIdentityProvider(type: "github"),
        InstanceIdentityProvider(type: "google"),
        InstanceIdentityProvider(type: "apple"),
      ],
      endpoints: InstanceEndpoints(account: canonical),
      pinnedCertificate: nil,
      addedAt: Date(timeIntervalSince1970: 0))
  }

  /// Validates a persisted company server loaded from disk so tampered local records cannot redirect
  /// sign-in or API calls to another origin or unsafe path.
  public func isValidPersisted(allowLoopbackHTTP: Bool = false) -> Bool {
    guard !id.isEmpty, id != Self.officialId else { return false }
    guard let canonical = CanonicalOrigin.normalize(origin, allowLoopbackHTTP: allowLoopbackHTTP),
      canonical == origin
    else { return false }
    guard let instanceId, let parsedUUID = UUID(uuidString: instanceId),
      parsedUUID.uuidString.lowercased() == instanceId.lowercased()
    else { return false }
    let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedName.isEmpty, trimmedName.count <= 120 else { return false }
    guard SemanticVersion(strict: minimumClientVersion) != nil else { return false }
    if mode == .hosted && recovery == .companyOptional { return false }
    if mode == .selfHosted && egress != .internalOnly { return false }
    guard endpoints.account == canonical,
      CanonicalOrigin.safeRelativePath(endpoints.token) != nil,
      CanonicalOrigin.safeRelativePath(endpoints.revoke) != nil,
      CanonicalOrigin.safeRelativePath(endpoints.me) != nil
    else { return false }

    var hasValidOIDC = false
    for provider in identityProviders where provider.type == "oidc" {
      guard let issuer = provider.issuer,
        let start = provider.start,
        CanonicalOrigin.safeRelativePath(start) != nil,
        Self.isValidPersistedIssuer(issuer, allowLoopbackHTTP: allowLoopbackHTTP)
      else { return false }
      hasValidOIDC = true
    }
    if mode == .selfHosted && !hasValidOIDC { return false }

    if let pin = pinnedCertificate {
      guard pin.origin == canonical,
        pin.host.lowercased() == CanonicalOrigin.host(of: canonical),
        CertificateVerifier.normalizeFingerprint(pin.sha256Fingerprint) != nil,
        !pin.spkiPin.isEmpty
      else { return false }
    }
    return true
  }

  private static func isValidPersistedIssuer(_ raw: String, allowLoopbackHTTP: Bool) -> Bool {
    if CanonicalOrigin.normalize(raw, allowLoopbackHTTP: allowLoopbackHTTP) != nil { return true }
    guard let components = URLComponents(string: raw),
      let scheme = components.scheme?.lowercased(),
      let host = components.host?.lowercased(), !host.isEmpty,
      components.user == nil, components.password == nil,
      components.query == nil, components.fragment == nil
    else { return false }
    if scheme == "https" { return true }
    if allowLoopbackHTTP && scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1") {
      return true
    }
    return false
  }

  /// Creates a company `ServerInstance` from a verified discovery document.
  public static func company(
    from discovery: InstanceDiscovery,
    origin: String,
    pinnedCertificate: PinnedCertificate?,
    now: Date = .now
  ) -> ServerInstance {
    ServerInstance(
      id: "company-\(discovery.instanceId.lowercased())",
      instanceId: discovery.instanceId.lowercased(),
      origin: origin,
      mode: discovery.mode,
      name: discovery.name,
      egress: discovery.egress,
      recovery: discovery.recovery,
      minimumClientVersion: discovery.minimumClientVersion.description,
      modules: discovery.modules,
      identityProviders: discovery.identityProviders,
      endpoints: discovery.endpoints,
      pinnedCertificate: pinnedCertificate,
      policyVersion: discovery.policyVersion,
      policyExpiresAt: discovery.policyExpiresAt,
      policyFlags: discovery.policyFlags,
      requiredCapabilities: discovery.requiredCapabilities,
      addedAt: now,
      lastVerifiedAt: now)
  }
}

// MARK: - Managed Device Configuration (MDM)

/// Local device management lock (`com.apple.configuration.managed` on iOS).
/// Always takes precedence over user selection and server policy. Never reads writable local files
/// or environment overrides in production builds.
public struct ManagedInstanceConfig: Codable, Hashable, Sendable {
  /// Optional canonical HTTPS origin locked by the organization.
  public var lockedOrigin: String?
  /// Optional immutable server UUID locked by the organization.
  public var lockedInstanceId: String?
  /// Optional display name hint shown before first discovery completes.
  public var lockedName: String?
  /// Optional leaf TLS SHA-256 certificate fingerprint enforced on startup and every request.
  public var lockedCertificateSHA256: String?
  /// Optional minimum client version enforced by device management.
  public var minimumClientVersion: String?
  /// Optional expiration timestamp of the managed policy.
  public var expiresAt: Date?
  /// Optional required capability names enforced fail-closed.
  public var requiredCapabilities: [String]
  /// When false, the official hosted instance cannot be selected or contacted.
  public var allowOfficial: Bool
  /// True when a managed configuration profile is present on the device but malformed (fail closed).
  public var isMalformed: Bool
  /// Optional forced policy narrowing from MDM.
  public var forcedPolicyFlags: InstancePolicyFlags?

  public init(
    lockedOrigin: String? = nil,
    lockedInstanceId: String? = nil,
    lockedName: String? = nil,
    lockedCertificateSHA256: String? = nil,
    minimumClientVersion: String? = nil,
    expiresAt: Date? = nil,
    requiredCapabilities: [String] = [],
    allowOfficial: Bool = true,
    isMalformed: Bool = false,
    forcedPolicyFlags: InstancePolicyFlags? = nil
  ) {
    self.lockedOrigin = lockedOrigin.flatMap { CanonicalOrigin.normalize($0) }
    self.lockedInstanceId = lockedInstanceId.flatMap { UUID(uuidString: $0)?.uuidString.lowercased() }
    self.lockedName = lockedName?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.lockedCertificateSHA256 = lockedCertificateSHA256.flatMap { CertificateVerifier.normalizeFingerprint($0) }
    self.minimumClientVersion = minimumClientVersion
    self.expiresAt = expiresAt
    self.requiredCapabilities = requiredCapabilities
    self.allowOfficial = isMalformed ? false : allowOfficial
    self.isMalformed = isMalformed
    self.forcedPolicyFlags = forcedPolicyFlags
  }

  /// Whether `instance` is permitted under this managed device configuration.
  public func allows(_ instance: ServerInstance) -> Bool {
    if isMalformed { return false }
    if instance.isOfficial && !allowOfficial { return false }
    if !instance.isOfficial {
      if let lockedOrigin, instance.origin != lockedOrigin { return false }
      if let lockedInstanceId, instance.instanceId?.lowercased() != lockedInstanceId.lowercased() { return false }
    }
    return true
  }
}

// MARK: - Instance Store

public enum InstanceStoreError: Error, Equatable, Sendable {
  case notFound
  case blockedByManagedPolicy
  case instanceIdChanged(previous: String, current: String)
  case policyVersionRollback(previous: Int, current: Int)
  case cannotRemoveOfficial
  case registryUnavailable
  /// A previous use of this storage has not finished closing or clearing.
  case removalPending
  /// `InstanceStore.maxCompanies` company servers are saved already.
  case tooManyCompanies
  /// The server in use keeps this device out of the official service.
  case personalSpaceDisabled
}

/// Persists configured company server instances and the active server selection.
public final class InstanceStore: Sendable {
  private struct Persisted: Codable {
    var version = 1
    var activeInstanceId: String
    var hasSelectedInstance: Bool
    var companyInstances: [ServerInstance]
    /// Storage keys and any hosts that might only have been known in memory.
    var removedCompanies: [String: Set<String>]?
    /// An installation keeps its id when it moves. Only the storage keys are needed for removal.
    var companyStorage: [String: Set<String>]?
  }

  // A queued write keeps its store alive. Do not retain every session after switching servers.
  private struct Writers: Sendable {
    weak var cache: DeviceCache?
    weak var drafts: DraftStore?
  }

  private struct Closing {
    let queues: DispatchGroup
    var waitingForTeams = true
  }

  private struct State {
    var activeInstanceId: String
    var hasSelectedInstance: Bool
    var companyInstances: [ServerInstance]
    var recoveryBlocked: Bool = false
    var unreadable: Bool = false
    var removedCompanies: [String: Set<String>] = [:]
    var companyStorage: [String: Set<String>] = [:]
    /// Only this process can still have writers of the previous session.
    var writers: [String: [Writers]] = [:]
    var closing: [String: Closing] = [:]

    func keys(of company: ServerInstance) -> Set<String> {
      (companyStorage[company.id] ?? []).union([company.storageScope.instanceKey])
    }
  }

  public static let recoveryBlockedId = "recovery-blocked"
  /// The placeholder while device management names a server that was not added yet.
  public static let unconfiguredId = "managed-unconfigured"

  /// The most company servers this device keeps, the official service not counted.
  public static let maxCompanies = 31

  public static var defaultFile: URL {
    URL.applicationSupportDirectory.appending(path: "server-instances.json")
  }

  private let file: URL
  private let officialOrigin: String
  private let readManagedConfig: @Sendable () -> ManagedInstanceConfig?
  private let managed: Mutex<ManagedInstanceConfig?>
  private let state: Mutex<State>
  /// The servers that last answered with a certificate other than the trusted one. Not kept: each start asks again.
  private let distrusted = Mutex<Set<String>>([])

  /// What device management set, as last read.
  public var managedConfig: ManagedInstanceConfig? { managed.withLock { $0 } }

  /// - Parameter managedConfig: reads what device management set on this device.
  public init(
    file: URL = InstanceStore.defaultFile,
    officialOrigin: String = YuyuBrand.site,
    managedConfig readManagedConfig: @escaping @Sendable () -> ManagedInstanceConfig? = {
      ManagedInstanceConfig(managedValue: UserDefaults.standard.object(forKey: "com.apple.configuration.managed"))
    }
  ) {
    self.file = file
    self.officialOrigin = CanonicalOrigin.normalize(officialOrigin, allowLoopbackHTTP: true) ?? YuyuBrand.site
    self.readManagedConfig = readManagedConfig
    let managedConfig = readManagedConfig()
    self.managed = Mutex(managedConfig)
    do {
      self.state = Mutex(try Self.load(file, managedConfig: managedConfig))
    } catch {
      Logger.account.error("Could not read the saved servers. Will retry before making changes.")
      self.state = Mutex(
        State(
          activeInstanceId: Self.recoveryBlockedId,
          hasSelectedInstance: true,
          companyInstances: [],
          recoveryBlocked: true,
          unreadable: true))
    }
  }

  private static func load(_ file: URL, managedConfig: ManagedInstanceConfig?) throws -> State {
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch  where TeamFiles.isMissing(error) {
      return State(activeInstanceId: ServerInstance.officialId, hasSelectedInstance: false, companyInstances: [])
    }
    let decoded = try JSONDecoder().decode(Persisted.self, from: data)
    guard decoded.version == 1 else { throw InstanceStoreError.registryUnavailable }
    var loaded: State
    var validCompanies: [ServerInstance] = []
    for candidate in decoded.companyInstances {
      if candidate.isValidPersisted() {
        validCompanies.append(candidate)
      } else {
        Logger.account.error("Discarding invalid persisted server record: \(candidate.id, privacy: .public)")
      }
    }
    if decoded.activeInstanceId == ServerInstance.officialId
      || validCompanies.contains(where: { $0.id == decoded.activeInstanceId })
    {
      loaded = State(
        activeInstanceId: decoded.activeInstanceId,
        hasSelectedInstance: decoded.hasSelectedInstance,
        companyInstances: validCompanies,
        recoveryBlocked: false)
    } else {
      // Previously active company server could not be restored; fail closed without enabling official egress.
      Logger.account.error("Active server record could not be restored; entering fail-closed recovery state.")
      loaded = State(
        activeInstanceId: Self.recoveryBlockedId,
        hasSelectedInstance: decoded.hasSelectedInstance,
        companyInstances: validCompanies,
        recoveryBlocked: true)
    }
    // A saved server owns all its addresses, including those hidden by device management.
    let ids = Set(decoded.companyInstances.map(\.id))
    var owners = Set(decoded.companyInstances.map { $0.storageScope.instanceKey })
    for (id, keys) in decoded.companyStorage ?? [:] {
      let currentKey = decoded.companyInstances.first { $0.id == id }?.storageScope.instanceKey
      for key in keys where key != currentKey {
        guard InstanceStorageScope(removedCompanyKey: key) != nil, owners.insert(key).inserted,
          ids.contains(id) || decoded.removedCompanies?[key] != nil
        else { throw InstanceStoreError.registryUnavailable }
        loaded.companyStorage[id, default: []].insert(key)
      }
    }
    if let removed = decoded.removedCompanies {
      let saved = Set(decoded.companyInstances.flatMap { loaded.keys(of: $0) })
      loaded.removedCompanies = removed.filter {
        !saved.contains($0.key) && InstanceStorageScope(removedCompanyKey: $0.key) != nil
      }
    }
    if let managedConfig, !managedConfig.allowOfficial, loaded.activeInstanceId == ServerInstance.officialId {
      if let matching = loaded.companyInstances.first(where: { managedConfig.allows($0) }) {
        loaded.activeInstanceId = matching.id
      }
    }
    return loaded
  }

  /// The recovery placeholder cannot tell us what is pending. Never persist it as an empty registry.
  private func reloadIfNeeded(_ current: inout State) throws {
    if current.unreadable { current = try Self.load(file, managedConfig: managedConfig) }
  }

  /// Reads the managed settings again, which device management can change while the app runs.
  /// Returns whether they changed.
  @discardableResult
  public func reloadManagedConfig() -> Bool {
    let read = readManagedConfig()
    return managed.withLock { current in
      guard current != read else { return false }
      current = read
      return true
    }
  }

  /// All available server instances (official hosted when allowed by MDM, followed by saved company servers).
  public var instances: [ServerInstance] {
    state.withLock { current in
      var list: [ServerInstance] = []
      let official = ServerInstance.official(origin: officialOrigin)
      if managedConfig?.allowOfficial != false {
        list.append(official)
      }
      for company in current.companyInstances {
        if managedConfig?.allows(company) ?? true {
          list.append(company)
        }
      }
      return list
    }
  }

  /// Only saved company server instances permitted by device management.
  public var companyInstances: [ServerInstance] {
    instances.filter { !$0.isOfficial }
  }

  /// Whether the user has explicitly selected an instance (official or company) at least once.
  public var hasSelectedInstance: Bool {
    state.withLock { $0.hasSelectedInstance }
  }

  /// True when a persisted non-official selection could not be restored cleanly and official egress is held closed.
  public var isRecoveryBlocked: Bool {
    state.withLock { $0.recoveryBlocked }
  }

  /// Whether `activeInstance` is what this device is really meant to use. A list that cannot be read, or rules of device
  /// management that make no sense, say nothing about that.
  public var knowsActiveInstance: Bool { !isRecoveryBlocked && managedConfig?.isMalformed != true }

  /// The currently active server instance.
  /// If registry recovery failed or MDM forbids the official server with no valid company server configured,
  /// returns an internal-only fail-closed placeholder so the app never silently contacts official domains.
  public var activeInstance: ServerInstance {
    state.withLock { current in
      if current.recoveryBlocked || current.activeInstanceId == Self.recoveryBlockedId {
        let lockedOrigin = managedConfig?.lockedOrigin ?? "https://unconfigured.invalid"
        return ServerInstance(
          id: Self.recoveryBlockedId,
          instanceId: nil,
          origin: lockedOrigin,
          mode: .selfHosted,
          name: managedConfig?.lockedName ?? "Company Server",
          egress: .internalOnly,
          recovery: .membersOnly,
          minimumClientVersion: "0.0.0",
          modules: [],
          identityProviders: [],
          endpoints: InstanceEndpoints(account: lockedOrigin),
          pinnedCertificate: nil,
          addedAt: Date(timeIntervalSince1970: 0))
      }
      let official = ServerInstance.official(origin: officialOrigin)
      if current.activeInstanceId == ServerInstance.officialId, managedConfig?.allowOfficial != false {
        return official
      }
      if let match = current.companyInstances.first(where: {
        $0.id == current.activeInstanceId && (managedConfig?.allows($0) ?? true)
      }) {
        return match
      }
      if managedConfig?.allowOfficial != false {
        return official
      }
      if let firstAllowed = current.companyInstances.first(where: { managedConfig?.allows($0) ?? true }) {
        return firstAllowed
      }
      let lockedOrigin = managedConfig?.lockedOrigin ?? "https://unconfigured.invalid"
      return ServerInstance(
        id: Self.unconfiguredId,
        instanceId: nil,
        origin: lockedOrigin,
        mode: .selfHosted,
        name: managedConfig?.lockedName ?? "Company Server",
        egress: .internalOnly,
        recovery: .membersOnly,
        minimumClientVersion: "0.0.0",
        modules: [],
        identityProviders: [],
        endpoints: InstanceEndpoints(account: lockedOrigin),
        pinnedCertificate: nil,
        addedAt: Date(timeIntervalSince1970: 0))
    }
  }

  /// Marks that the user explicitly chose an instance (e.g. Official Hosted on onboarding).
  public func markInitialSelection() throws {
    try mutate { current in
      current.hasSelectedInstance = true
    }
  }

  /// Switches the active server instance.
  @discardableResult
  public func select(id: String) throws -> ServerInstance {
    try mutate { current in
      let official = ServerInstance.official(origin: officialOrigin)
      if id == ServerInstance.officialId {
        guard managedConfig?.allowOfficial != false else {
          throw InstanceStoreError.blockedByManagedPolicy
        }
        let inUse = current.companyInstances.first { $0.id == current.activeInstanceId }
        guard inUse?.policyFlags?.disallowPersonalSpace != true else {
          throw InstanceStoreError.personalSpaceDisabled
        }
        current.activeInstanceId = ServerInstance.officialId
        current.hasSelectedInstance = true
        current.recoveryBlocked = false
        return official
      }
      guard let match = current.companyInstances.first(where: { $0.id == id }) else {
        throw InstanceStoreError.notFound
      }
      guard managedConfig?.allows(match) ?? true else {
        throw InstanceStoreError.blockedByManagedPolicy
      }
      current.activeInstanceId = match.id
      current.hasSelectedInstance = true
      current.recoveryBlocked = false
      return match
    }
  }

  /// Adds a new company server or updates an existing one after discovery and certificate verification.
  /// Rejects silent `instanceId` substitution on an existing origin and rejects `policyVersion` rollbacks.
  @discardableResult
  public func upsertCompany(
    discovery: InstanceDiscovery,
    origin: String,
    pinnedCertificate: PinnedCertificate?,
    now: Date = .now,
    activate: Bool = false
  ) throws -> ServerInstance {
    let saved = try mutate { current in
      let candidate = ServerInstance.company(
        from: discovery,
        origin: origin,
        pinnedCertificate: pinnedCertificate,
        now: now)
      guard managedConfig?.allows(candidate) ?? true else {
        throw InstanceStoreError.blockedByManagedPolicy
      }
      guard current.keys(of: candidate).allSatisfy({ current.removedCompanies[$0] == nil }) else {
        throw InstanceStoreError.removalPending
      }
      if let existingByOrigin = current.companyInstances.first(where: { $0.origin == origin }),
        let prevId = existingByOrigin.instanceId,
        prevId != candidate.instanceId
      {
        throw InstanceStoreError.instanceIdChanged(previous: prevId, current: candidate.instanceId ?? "")
      }
      if let index = current.companyInstances.firstIndex(where: { $0.id == candidate.id || $0.origin == origin }) {
        let previous = current.companyInstances[index]
        if let prevVersion = previous.policyVersion, let nextVersion = candidate.policyVersion,
          nextVersion < prevVersion
        {
          throw InstanceStoreError.policyVersionRollback(previous: prevVersion, current: nextVersion)
        }
        var updated = candidate
        updated.addedAt = previous.addedAt
        if pinnedCertificate == nil, let prevPin = previous.pinnedCertificate, prevPin.origin == origin {
          // Only clear a previously pinned certificate when explicitly requested via `updatePinnedCertificate`.
          updated.pinnedCertificate = prevPin
        }
        if previous.storageScope.instanceKey != updated.storageScope.instanceKey {
          var history = current.keys(of: previous)
          history.remove(updated.storageScope.instanceKey)
          current.companyStorage[updated.id] = history
        }
        current.companyInstances[index] = updated
        if activate {
          current.activeInstanceId = updated.id
          current.hasSelectedInstance = true
        }
        return updated
      }
      // Servers device management closed do not take room from the ones it opens.
      let usable = current.companyInstances.filter { managedConfig?.allows($0) ?? true }
      guard usable.count < Self.maxCompanies else { throw InstanceStoreError.tooManyCompanies }
      current.companyInstances.append(candidate)
      if activate {
        current.activeInstanceId = candidate.id
        current.hasSelectedInstance = true
      }
      return candidate
    }
    return trust(saved)
  }

  /// Replaces the pinned certificate for an existing company instance after explicit user re-verification.
  @discardableResult
  public func updatePinnedCertificate(_ pin: PinnedCertificate?, for instanceId: String) throws -> ServerInstance {
    let saved = try mutate { current in
      guard let index = current.companyInstances.firstIndex(where: { $0.id == instanceId }) else {
        throw InstanceStoreError.notFound
      }
      current.companyInstances[index].pinnedCertificate = pin
      current.companyInstances[index].lastVerifiedAt = .now
      return current.companyInstances[index]
    }
    return trust(saved)
  }

  /// Each visit creates fresh stores. Earlier visits to this same server can still be saving.
  public func trackWrites(for server: ServerInstance, cache: DeviceCache, drafts: DraftStore) {
    guard server.isPrivate else { return }
    let key = server.storageScope.instanceKey
    state.withLock { current in
      current.writers[key, default: []].removeAll { $0.cache == nil && $0.drafts == nil }
      current.writers[key, default: []].append(Writers(cache: cache, drafts: drafts))
    }
  }

  /// Recheck after the request to revoke this phone, including a sign-in via a different account model.
  @discardableResult
  public func removeCompany(
    _ confirmed: CompanyRemoval, owner: PairingAccount?, activeHostIds: Set<String> = []
  ) throws -> ServerInstance {
    let saved = companyInstances.first { $0.id == confirmed.server.id }
    guard confirmed.matches(saved, owner: owner) else { throw InstanceStoreError.notFound }
    let removed = try confirmed.session.commitRemoval(ifUnchanged: confirmed.revision) {
      try removeCompany(id: confirmed.server.id, activeHostIds: activeHostIds, expected: confirmed.server)
    }
    // No session or registry lock is held while retiring the other addresses.
    let keys = state.withLock { $0.keys(of: removed) }
    for key in keys where key != removed.storageScope.instanceKey {
      CompanySession.retirePreviousAddress(key)
    }
    return removed
  }

  /// Records what must go in the same write that removes the server. A restart can interrupt any later step.
  @discardableResult
  func removeCompany(id: String, activeHostIds: Set<String> = [], expected: ServerInstance? = nil) throws
    -> ServerInstance
  {
    let queues = DispatchGroup()
    queues.enter()
    defer { queues.leave() }
    let (removed, writers) = try mutate { current in
      guard id != ServerInstance.officialId else {
        throw InstanceStoreError.cannotRemoveOfficial
      }
      guard let index = current.companyInstances.firstIndex(where: { $0.id == id }) else {
        throw InstanceStoreError.notFound
      }
      let removed = current.companyInstances.remove(at: index)
      if let expected, expected.storageScope != removed.storageScope || expected.addedAt != removed.addedAt {
        throw InstanceStoreError.notFound
      }
      // Journal every address together. Keep the association until the last one is clear.
      let keys = current.keys(of: removed)
      current.companyStorage[id] = keys
      var writers: [Writers] = []
      for key in keys {
        current.removedCompanies[key] = key == removed.storageScope.instanceKey ? activeHostIds : []
        current.closing[key] = Closing(queues: queues)
        writers += current.writers.removeValue(forKey: key) ?? []
      }
      if current.activeInstanceId == id {
        if managedConfig?.allowOfficial != false {
          current.activeInstanceId = ServerInstance.officialId
        } else if let fallback = current.companyInstances.first(where: { managedConfig?.allows($0) ?? true }) {
          current.activeInstanceId = fallback.id
        } else {
          current.activeInstanceId = Self.unconfiguredId
        }
      }
      return (removed, writers)
    }
    // Retire the stores only once the registry has accepted the removal.
    for writer in writers {
      writer.cache?.stopWriting(in: queues)
      writer.drafts?.stopWriting(in: queues)
    }
    return trust(removed)
  }

  /// Retry at startup and before adding a company. For a running session, wait for its last writer first.
  public func retryCompanyRemovals(afterClosing server: ServerInstance? = nil) {
    guard state.withLock({ $0.unreadable || !$0.removedCompanies.isEmpty }) else { return }
    retryCompanyRemovals(afterClosing: server, storage: .device)
  }

  func retryCompanyRemovals(
    afterClosing server: ServerInstance? = nil, storage: InstanceRemoval, timeout: DispatchTimeInterval = .seconds(2)
  ) {
    let jobs = state.withLock { current -> [(String, DispatchGroup?)] in
      do {
        try reloadIfNeeded(&current)
      } catch {
        return []
      }
      if let server {
        let key = server.storageScope.instanceKey
        guard let closing = current.closing[key] else { return [] }
        let keys = current.keys(of: server)
        for key in keys { current.closing[key]?.waitingForTeams = false }
        return keys.map { ($0, closing.queues) }
      }
      return current.removedCompanies.keys.compactMap { key in
        guard current.closing[key]?.waitingForTeams != true else { return nil }
        return (key, current.closing[key]?.queues)
      }
    }
    // Wait off the registry lock. Startup and add only take jobs whose writers have finished.
    let deadline = server == nil ? DispatchTime.now() : .now() + timeout
    for (key, queues) in jobs {
      guard queues?.wait(timeout: deadline) != .timedOut else { continue }
      do {
        try mutate { current in
          // Serialize with adding the server again. Forget a job only if both cleanup and persistence succeed.
          guard let hosts = current.removedCompanies[key], current.closing[key]?.queues === queues,
            let scope = InstanceStorageScope(removedCompanyKey: key)
          else { return }
          let keeping =
            current.companyInstances.flatMap { current.keys(of: $0) }
            .compactMap { InstanceStorageScope(removedCompanyKey: $0) } + [ServerInstance.official().storageScope]
          guard !keeping.contains(where: { $0.instanceKey == key }) else { return }
          try storage.clear(scope, hosts: hosts, keeping: keeping)
          current.removedCompanies[key] = nil
          current.closing[key] = nil
          if let id = current.companyStorage.first(where: { $0.value.contains(key) })?.key {
            current.companyStorage[id]?.remove(key)
            if current.companyStorage[id]?.isEmpty == true { current.companyStorage[id] = nil }
          }
        }
      } catch {
        Logger.account.error("Will retry clearing a removed company's data.")
      }
    }
  }

  /// Whether the server at `origin` can be saved: it is already, or there is room for one more.
  public func hasRoom(forOrigin origin: String) -> Bool {
    companyInstances.count < Self.maxCompanies || instance(forOrigin: origin) != nil
  }

  /// Keeps this device from a server that answered with a certificate the user has not trusted, until the
  /// certificate is checked or the server answers with the trusted one again.
  public func distrust(id: String) {
    distrusted.withLock { _ = $0.insert(id) }
  }

  public func isDistrusted(id: String) -> Bool {
    distrusted.withLock { $0.contains(id) }
  }

  private func trust(_ instance: ServerInstance) -> ServerInstance {
    distrusted.withLock { _ = $0.remove(instance.id) }
    return instance
  }

  /// Finds an existing saved company instance by canonical origin.
  public func instance(forOrigin origin: String) -> ServerInstance? {
    guard let canonical = CanonicalOrigin.normalize(origin, allowLoopbackHTTP: true) else { return nil }
    return instances.first(where: { $0.origin == canonical })
  }

  private func mutate<T>(_ edit: (inout State) throws -> T) throws -> T {
    try state.withLock { current in
      try reloadIfNeeded(&current)
      var next = current
      let result = try edit(&next)
      let payload = Persisted(
        activeInstanceId: next.activeInstanceId,
        hasSelectedInstance: next.hasSelectedInstance,
        companyInstances: next.companyInstances,
        removedCompanies: next.removedCompanies.isEmpty ? nil : next.removedCompanies,
        companyStorage: next.companyStorage.isEmpty ? nil : next.companyStorage)
      let data = try JSONEncoder().encode(payload)
      let parent = file.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
      try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      try? FileManager.default.setAttributes(
        [.posixPermissions: NSNumber(value: Int16(0o600))], ofItemAtPath: file.path)
      current = next
      return result
    }
  }
}
