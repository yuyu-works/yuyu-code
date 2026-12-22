import CryptoKit
import Foundation

// MARK: - X.509 Certificate Metadata

/// Parsed metadata from an X.509 DER-encoded leaf certificate used for interactive verification
/// and runtime certificate pinning.
public struct X509CertificateInfo: Equatable, Hashable, Sendable {
  /// Full leaf certificate SHA-256 fingerprint (64 lowercase hex characters).
  public var sha256Fingerprint: String
  /// Base64url SHA-256 of the leaf SubjectPublicKeyInfo (SPKI).
  public var spkiPin: String
  public var subjectCommonName: String?
  public var subjectSummary: String
  public var issuerCommonName: String?
  public var issuerSummary: String
  public var notBefore: Date?
  public var notAfter: Date?
  public var dnsNames: [String]
  public var ipAddresses: [String]
  public var isSelfSigned: Bool

  public init(
    sha256Fingerprint: String,
    spkiPin: String,
    subjectCommonName: String? = nil,
    subjectSummary: String,
    issuerCommonName: String? = nil,
    issuerSummary: String,
    notBefore: Date?,
    notAfter: Date?,
    dnsNames: [String],
    ipAddresses: [String] = [],
    isSelfSigned: Bool = false
  ) {
    self.sha256Fingerprint = sha256Fingerprint.lowercased()
    self.spkiPin = spkiPin
    self.subjectCommonName = subjectCommonName
    self.subjectSummary = subjectSummary
    self.issuerCommonName = issuerCommonName
    self.issuerSummary = issuerSummary
    self.notBefore = notBefore
    self.notAfter = notAfter
    self.dnsNames = dnsNames
    self.ipAddresses = ipAddresses
    self.isSelfSigned = isSelfSigned
  }

  /// Parses an X.509 v1/v3 DER leaf certificate. Returns nil when malformed or missing SPKI.
  public init?(der: Data) {
    let bytes = [UInt8](der)
    guard let cert = ASN1DER.element(bytes, at: 0), cert.tag == 0x30, cert.end == bytes.count,
      let tbs = ASN1DER.element(bytes, at: cert.content), tbs.tag == 0x30, tbs.end <= cert.end,
      let spkiPin = RelayPin.pin(certificate: der)
    else {
      return nil
    }

    var cursor = tbs.content
    // [0] EXPLICIT Version OPTIONAL
    if let maybeVersion = ASN1DER.element(bytes, at: cursor), maybeVersion.tag == 0xa0 {
      guard maybeVersion.end <= tbs.end else { return nil }
      cursor = maybeVersion.end
    }
    // serialNumber
    guard let serial = ASN1DER.element(bytes, at: cursor), serial.end <= tbs.end else { return nil }
    cursor = serial.end
    // signature AlgorithmIdentifier
    guard let sigAlg = ASN1DER.element(bytes, at: cursor), sigAlg.tag == 0x30, sigAlg.end <= tbs.end else {
      return nil
    }
    cursor = sigAlg.end
    // issuer Name
    guard let issuerElem = ASN1DER.element(bytes, at: cursor), issuerElem.tag == 0x30, issuerElem.end <= tbs.end else {
      return nil
    }
    let issuerSlice = Data(bytes[cursor..<issuerElem.end])
    let issuerDN = ASN1DER.parseDistinguishedName(bytes, range: issuerElem.content..<issuerElem.end)
    cursor = issuerElem.end
    // validity Validity ::= SEQUENCE { notBefore Time, notAfter Time }
    guard let validityElem = ASN1DER.element(bytes, at: cursor), validityElem.tag == 0x30,
      validityElem.end <= tbs.end
    else { return nil }
    let (notBefore, notAfter) = ASN1DER.parseValidity(bytes, range: validityElem.content..<validityElem.end)
    cursor = validityElem.end
    // subject Name
    guard let subjectElem = ASN1DER.element(bytes, at: cursor), subjectElem.tag == 0x30,
      subjectElem.end <= tbs.end
    else { return nil }
    let subjectSlice = Data(bytes[cursor..<subjectElem.end])
    let subjectDN = ASN1DER.parseDistinguishedName(bytes, range: subjectElem.content..<subjectElem.end)
    cursor = subjectElem.end
    // subjectPublicKeyInfo
    guard let spkiElem = ASN1DER.element(bytes, at: cursor), spkiElem.tag == 0x30, spkiElem.end <= tbs.end else {
      return nil
    }
    cursor = spkiElem.end

    // Optional issuerUniqueID [1], subjectUniqueID [2], extensions [3]
    var dnsNames: [String] = []
    var ipAddresses: [String] = []
    while cursor < tbs.end {
      guard let field = ASN1DER.element(bytes, at: cursor), field.end <= tbs.end else { return nil }
      if field.tag == 0xa3 {
        let san = ASN1DER.parseSANExtension(bytes, range: field.content..<field.end)
        dnsNames.append(contentsOf: san.dnsNames)
        ipAddresses.append(contentsOf: san.ipAddresses)
      }
      cursor = field.end
    }

    let digest = SHA256.hash(data: der)
    self.sha256Fingerprint = digest.map { String(format: "%02x", $0) }.joined()
    self.spkiPin = spkiPin
    self.subjectCommonName = subjectDN.commonName
    self.subjectSummary = subjectDN.summary
    self.issuerCommonName = issuerDN.commonName
    self.issuerSummary = issuerDN.summary
    self.notBefore = notBefore
    self.notAfter = notAfter
    self.dnsNames = dnsNames
    self.ipAddresses = ipAddresses
    self.isSelfSigned = !issuerSlice.isEmpty && issuerSlice == subjectSlice
  }

  /// Two lines of 8 space-separated 4-character lowercase hex groups (desktop layout).
  public var formattedFingerprintLines: [String] {
    CertificateVerifier.formatFingerprintLines(sha256Fingerprint)
  }

  /// Four lines of 4 space-separated 4-character lowercase hex groups (phone layout).
  public var formattedPhoneFingerprintLines: [String] {
    CertificateVerifier.formatFingerprintPhoneLines(sha256Fingerprint)
  }

  /// Builds a `PinnedCertificate` bound strictly to `origin` and `host`.
  /// Returns nil when validity bounds are missing.
  public func pinned(forOrigin origin: String, host: String, trustedAt: Date = .now) -> PinnedCertificate? {
    guard let notBefore, let notAfter else { return nil }
    return PinnedCertificate(
      host: host,
      origin: origin,
      sha256Fingerprint: sha256Fingerprint,
      spkiPin: spkiPin,
      subjectSummary: subjectSummary,
      issuerSummary: issuerSummary,
      notBefore: notBefore,
      notAfter: notAfter,
      isSelfSigned: isSelfSigned,
      trustedAt: trustedAt)
  }
}

// MARK: - Verification Outcomes

public enum CertificateValidity: Equatable, Sendable {
  case valid(notBefore: Date, notAfter: Date)
  case notYetValid(notBefore: Date)
  case expired(notAfter: Date)
  case unreadable
}

public enum FingerprintComparison: Equatable, Sendable {
  case empty
  case invalidFormat
  case matched
  case mismatched
  /// The text is what this app copied from its own page, so it proves nothing about the server.
  case copiedFromPage
}

public enum CertificateRejectionReason: Equatable, Sendable {
  case expired(Date)
  case notYetValid(Date)
  case unreadableValidity
  case hostnameMismatch(expectedHost: String, presentedNames: [String])
  case unreadableCertificate
  case originHostMismatch
  case managedCertificateMismatch(expectedSHA256: String)
}

public enum CertificateTrustDecision: Equatable, Sendable {
  /// Valid certificate chained to a system or company CA, with no conflicting prior pin.
  case trustedBySystem(X509CertificateInfo)
  /// Valid certificate matching a previously pinned certificate for this host and origin.
  case trustedPinned(X509CertificateInfo)
  /// Valid certificate not trusted by the system CA store; requires explicit user confirmation.
  case requiresUserConfirmation(X509CertificateInfo)
  /// Valid certificate the system does not trust, on an address where only the system's trust counts;
  /// it has to be installed on this device before the app can connect.
  case requiresSystemTrust(X509CertificateInfo)
  /// Previously pinned certificate no longer matches what the server presented; stop and warn prominently.
  case changedPin(previous: PinnedCertificate, presented: X509CertificateInfo)
  /// Hard rejection (expired, not yet valid, hostname mismatch, malformed); cannot be bypassed.
  case rejected(CertificateRejectionReason, X509CertificateInfo?)
}

// MARK: - Certificate Verifier (Pure Logic)

/// Pure certificate verification, fingerprint normalization/comparison, hostname matching,
/// and trust evaluation logic. Never allows ignoring expired or hostname-mismatched certificates.
public enum CertificateVerifier {
  /// Marks text this app copied together with the fingerprint the server sent, in every language. Pasted
  /// back as the fingerprint from IT, that text would match whoever the server is.
  public static let copiedFromPageMark = "yuyu-code:fingerprint-from-server"

  private static func isCopiedFromPage(_ text: String) -> Bool {
    text.range(of: copiedFromPageMark, options: .caseInsensitive) != nil
  }

  /// A certificate as text for IT, which "Copy details" puts on the clipboard.
  /// - Parameter checked: whether its fingerprint was compared with one from IT. Until then the text
  ///   carries `copiedFromPageMark`.
  public static func details(
    origin: String, issuer: String, notBefore: Date?, notAfter: Date?, sha256: String, checked: Bool
  ) -> String {
    let valid = [notBefore, notAfter].map { $0?.ISO8601Format() ?? "unknown" }.joined(separator: " - ")
    var lines = [
      "Server: \(origin)", "Issuer: \(issuer)", "Valid: \(valid)",
      "SHA-256: \(formatFingerprintLines(sha256).joined(separator: " "))",
    ]
    if !checked { lines.append("Sent by the server, not checked yet [\(copiedFromPageMark)]") }
    return lines.joined(separator: "\n")
  }

  /// Normalizes a SHA-256 fingerprint entered or pasted by the user (accepts raw hex, spaces,
  /// colons, hyphens, newlines, and OpenSSL `SHA256 Fingerprint=...` prefixes).
  /// Returns nil unless the cleaned input is exactly 64 hex characters.
  public static func normalizeFingerprint(_ input: String) -> String? {
    var source = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if let eq = source.firstIndex(of: "=") {
      let prefix = source[..<eq].lowercased()
      if prefix.contains("sha") || prefix.contains("fingerprint") {
        source = String(source[source.index(after: eq)...])
      }
    }
    let cleaned = source.unicodeScalars.filter { scalar in
      !(CharacterSet.whitespacesAndNewlines.contains(scalar) || scalar == ":" || scalar == "-")
    }
    let text = String(String.UnicodeScalarView(cleaned)).lowercased()
    guard text.count == 64,
      text.unicodeScalars.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) })
    else {
      return nil
    }
    return text
  }

  /// Formats a 64-character hex fingerprint into two lines of 8 space-separated 4-char groups.
  public static func formatFingerprintLines(_ hex64: String) -> [String] {
    let groups = fingerprintGroups(hex64)
    guard groups.count == 16 else { return [hex64] }
    return [
      groups.prefix(8).joined(separator: " "),
      groups.dropFirst(8).joined(separator: " "),
    ]
  }

  /// Formats a 64-character hex fingerprint into four lines of 4 space-separated 4-char groups for phones.
  public static func formatFingerprintPhoneLines(_ hex64: String) -> [String] {
    let groups = fingerprintGroups(hex64)
    guard groups.count == 16 else { return [hex64] }
    return stride(from: 0, to: 16, by: 4).map { start in
      groups[start..<(start + 4)].joined(separator: " ")
    }
  }

  /// Splits a normalized 64-char SHA-256 hex fingerprint into 16 four-character lowercase groups.
  public static func fingerprintGroups(_ hex64: String) -> [String] {
    guard let normalized = normalizeFingerprint(hex64) else { return [] }
    var groups: [String] = []
    groups.reserveCapacity(16)
    var idx = normalized.startIndex
    while idx < normalized.endIndex {
      let next = normalized.index(idx, offsetBy: 4)
      groups.append(String(normalized[idx..<next]))
      idx = next
    }
    return groups
  }

  /// Compares two SHA-256 fingerprints group-by-group (16 groups of 4 hex chars) so UI can highlight
  /// differing groups when a server's certificate changes.
  public static func diffFingerprintGroups(
    previousHex: String,
    presentedHex: String
  ) -> [(group: String, changed: Bool)] {
    let oldGroups = fingerprintGroups(previousHex)
    let newGroups = fingerprintGroups(presentedHex)
    guard oldGroups.count == 16, newGroups.count == 16 else {
      return newGroups.map { ($0, true) }
    }
    return zip(oldGroups, newGroups).map { old, new in
      (group: new, changed: old != new)
    }
  }

  /// Comma-separated 4-character groups so VoiceOver reads a fingerprint group by group.
  public static func voiceOverFingerprintLabel(_ hex64: String) -> String {
    let groups = fingerprintGroups(hex64)
    return groups.isEmpty ? hex64 : groups.joined(separator: ", ")
  }

  /// Extracts a canonical HTTPS server origin and optional SHA-256 fingerprint from QR payloads or
  /// setup text sent by IT (supports plain URL, JSON object, or multi-line key/value text). Text copied
  /// from the app's own page gives its address alone.
  public static func extractSetupInput(_ raw: String) -> (origin: String?, fingerprint: String?) {
    let found = setupInput(raw)
    return isCopiedFromPage(raw) ? (found.origin, nil) : found
  }

  private static func setupInput(_ raw: String) -> (origin: String?, fingerprint: String?) {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return (nil, nil) }

    if let directOrigin = CanonicalOrigin.normalize(trimmed) {
      return (directOrigin, nil)
    }
    if let directFP = normalizeFingerprint(trimmed) {
      return (nil, directFP)
    }

    if let data = trimmed.data(using: .utf8),
      let json = try? JSONDecoder().decode(JSONValue.self, from: data),
      json.objectValue != nil
    {
      let rawOrigin = json["origin"]?.stringValue ?? json["server"]?.stringValue ?? json["url"]?.stringValue
      let rawFP =
        json["fingerprint"]?.stringValue ?? json["sha256"]?.stringValue ?? json["certFingerprint"]?.stringValue
      let origin = rawOrigin.flatMap { CanonicalOrigin.normalize($0) }
      let fp = rawFP.flatMap { normalizeFingerprint($0) }
      if origin != nil || fp != nil {
        return (origin, fp)
      }
    }

    // Multi-line setup text: extract first https:// origin and first 64-hex fingerprint (even if wrapped across lines).
    var foundOrigin: String?
    var foundFP: String?
    var remainingLines: [String] = []
    for line in trimmed.components(separatedBy: .newlines) {
      let clean = line.trimmingCharacters(in: .whitespacesAndNewlines)
      if foundOrigin == nil, let range = clean.range(of: #"https://[^\s,"'<>]+"#, options: .regularExpression) {
        let candidate = String(clean[range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;)"))
        if let parsed = CanonicalOrigin.normalize(candidate) {
          foundOrigin = parsed
          continue
        }
      }
      if foundFP == nil {
        if let fp = normalizeFingerprint(clean) {
          foundFP = fp
        } else if let colon = clean.firstIndex(of: ":"),
          clean[..<colon].contains(where: { !($0.isHexDigit || $0.isWhitespace) })
        {
          let after = String(clean[clean.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
          if let fp = normalizeFingerprint(after) {
            foundFP = fp
          } else {
            remainingLines.append(after)
          }
        } else {
          remainingLines.append(clean)
        }
      }
    }
    if foundFP == nil && !remainingLines.isEmpty {
      foundFP = normalizeFingerprint(remainingLines.joined(separator: " "))
    }
    return (foundOrigin, foundFP)
  }

  /// Compares a server's SHA-256 hex fingerprint against a user-supplied fingerprint from IT using
  /// constant-time byte comparison.
  public static func compareFingerprints(serverHex: String, userInput: String) -> FingerprintComparison {
    let trimmed = userInput.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .empty }
    if isCopiedFromPage(trimmed) { return .copiedFromPage }
    guard let normalizedServer = normalizeFingerprint(serverHex),
      let normalizedInput = normalizeFingerprint(trimmed),
      let serverBytes = decodeHex(normalizedServer),
      let inputBytes = decodeHex(normalizedInput)
    else {
      return .invalidFormat
    }
    guard serverBytes.count == inputBytes.count else { return .mismatched }
    var diff: UInt8 = 0
    for (lhs, rhs) in zip(serverBytes, inputBytes) {
      diff |= lhs ^ rhs
    }
    return diff == 0 ? .matched : .mismatched
  }

  /// Evaluates certificate validity window strictly against `now`.
  public static func validity(of cert: X509CertificateInfo, at now: Date = .now) -> CertificateValidity {
    guard let notBefore = cert.notBefore, let notAfter = cert.notAfter, notBefore <= notAfter else {
      return .unreadable
    }
    if now < notBefore { return .notYetValid(notBefore: notBefore) }
    if now > notAfter { return .expired(notAfter: notAfter) }
    return .valid(notBefore: notBefore, notAfter: notAfter)
  }

  /// Strict RFC 6125 hostname/IP matching against Subject Alternative Names (SAN).
  /// Never falls back to CN when SAN is missing, and never allows multi-level or partial-label wildcards.
  public static func matchesHost(_ cert: X509CertificateInfo, host rawHost: String) -> Bool {
    let host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
      .lowercased()
    let normalizedHost = host.hasSuffix(".") ? String(host.dropLast()) : host
    guard !normalizedHost.isEmpty else { return false }

    if let targetIP = canonicalIPAddress(normalizedHost) {
      return cert.ipAddresses.contains { canonicalIPAddress($0) == targetIP }
    }

    guard !cert.dnsNames.isEmpty else { return false }
    return cert.dnsNames.contains { matchesDNSName(pattern: $0, host: normalizedHost) }
  }

  /// Evaluates what trust decision applies to `presented` when connecting to `host`.
  /// When `managedLockedSHA256` is configured by device management, it is enforced strictly on every
  /// probe and runtime TLS handshake — a mismatch is a hard rejection that cannot be bypassed.
  public static func evaluate(
    presented: X509CertificateInfo,
    forHost host: String,
    systemTrusted: Bool,
    previousPin: PinnedCertificate?,
    managedLockedSHA256: String? = nil,
    at now: Date = .now
  ) -> CertificateTrustDecision {
    let normalizedHost = host.trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
      .lowercased()
    guard !normalizedHost.isEmpty else {
      return .rejected(.originHostMismatch, presented)
    }

    switch validity(of: presented, at: now) {
    case .valid:
      break
    case .notYetValid(let date):
      return .rejected(.notYetValid(date), presented)
    case .expired(let date):
      return .rejected(.expired(date), presented)
    case .unreadable:
      return .rejected(.unreadableValidity, presented)
    }

    guard matchesHost(presented, host: normalizedHost) else {
      return .rejected(
        .hostnameMismatch(expectedHost: normalizedHost, presentedNames: presented.dnsNames + presented.ipAddresses),
        presented)
    }

    // iOS refuses a certificate it does not trust for any other name, whatever the app answers, so a
    // fingerprint stands in for the system's trust only on this device's own addresses.
    let usable = systemTrusted || CanonicalOrigin.isLoopbackHost(normalizedHost)

    if let rawManaged = managedLockedSHA256 {
      guard let lockedHex = normalizeFingerprint(rawManaged) else {
        return .rejected(.unreadableCertificate, presented)
      }
      guard constantTimeEqualHex(presented.sha256Fingerprint, lockedHex) else {
        return .rejected(.managedCertificateMismatch(expectedSHA256: lockedHex), presented)
      }
      return usable ? .trustedPinned(presented) : .requiresSystemTrust(presented)
    }

    if let previousPin {
      if previousPin.host.lowercased() != normalizedHost {
        return .rejected(.originHostMismatch, presented)
      }
      guard constantTimeEqualHex(presented.sha256Fingerprint, previousPin.sha256Fingerprint),
        presented.spkiPin == previousPin.spkiPin
      else { return .changedPin(previous: previousPin, presented: presented) }
      return usable ? .trustedPinned(presented) : .requiresSystemTrust(presented)
    }

    if systemTrusted { return .trustedBySystem(presented) }
    return usable ? .requiresUserConfirmation(presented) : .requiresSystemTrust(presented)
  }

  /// Determines whether the user is allowed to confirm trust on the certificate review screen.
  /// Hard rejections always fail closed. Self-signed, unrecognized, and changed certificates
  /// require an exact SHA-256 fingerprint match from IT — never a bypass checkbox.
  public static func canUserConfirmTrust(
    decision: CertificateTrustDecision,
    pastedFingerprintComparison: FingerprintComparison
  ) -> Bool {
    switch pastedFingerprintComparison {
    case .mismatched, .invalidFormat, .copiedFromPage:
      return false
    case .empty, .matched:
      break
    }
    switch decision {
    case .rejected, .requiresSystemTrust:
      return false
    case .trustedBySystem, .trustedPinned:
      return true
    case .requiresUserConfirmation, .changedPin:
      return pastedFingerprintComparison == .matched
    }
  }

  /// The certificate to keep with a server that was just verified, nil when iOS trusts it by itself. One
  /// that device management locks is kept either way, since the policy compares the two from then on.
  public static func certificateToKeep(
    presented: X509CertificateInfo,
    origin: String,
    host: String,
    systemTrusted: Bool,
    previousPin: PinnedCertificate?,
    managedLockedSHA256: String?,
    at now: Date = .now
  ) -> PinnedCertificate? {
    if managedLockedSHA256 != nil { return presented.pinned(forOrigin: origin, host: host, trustedAt: now) }
    return systemTrusted ? nil : previousPin
  }

  // MARK: Helpers

  private static func matchesDNSName(pattern rawPattern: String, host: String) -> Bool {
    let lower = rawPattern.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let pattern = lower.hasSuffix(".") ? String(lower.dropLast()) : lower
    guard !pattern.isEmpty, !pattern.contains("..") else { return false }
    if pattern == host { return true }

    // Wildcard must be the exact leftmost label (`*.example.com`) and match exactly one non-empty label
    // with at least two remaining labels after `*.` (reject `*.com`, `a*.example.com`, `*.*.example.com`).
    guard pattern.hasPrefix("*.") else { return false }
    let suffix = String(pattern.dropFirst(2))
    guard !suffix.contains("*"), suffix.split(separator: ".").count >= 2 else { return false }
    guard let dotIndex = host.firstIndex(of: ".") else { return false }
    let firstLabel = host[..<dotIndex]
    let hostSuffix = host[host.index(after: dotIndex)...]
    return !firstLabel.isEmpty && !firstLabel.contains("*") && String(hostSuffix) == suffix
  }

  private static func canonicalIPAddress(_ raw: String) -> Data? {
    var v4 = in_addr()
    if raw.withCString({ inet_pton(AF_INET, $0, &v4) }) == 1 {
      return withUnsafeBytes(of: v4) { Data($0) }
    }
    var v6 = in6_addr()
    if raw.withCString({ inet_pton(AF_INET6, $0, &v6) }) == 1 {
      return withUnsafeBytes(of: v6) { Data($0) }
    }
    return nil
  }

  private static func constantTimeEqualHex(_ a: String, _ b: String) -> Bool {
    guard let lhs = decodeHex(a.lowercased()), let rhs = decodeHex(b.lowercased()), lhs.count == rhs.count else {
      return false
    }
    var diff: UInt8 = 0
    for (x, y) in zip(lhs, rhs) { diff |= x ^ y }
    return diff == 0
  }

  private static func decodeHex(_ hex: String) -> [UInt8]? {
    guard hex.count % 2 == 0 else { return nil }
    var out: [UInt8] = []
    out.reserveCapacity(hex.count / 2)
    var idx = hex.startIndex
    while idx < hex.endIndex {
      let next = hex.index(idx, offsetBy: 2)
      guard let byte = UInt8(hex[idx..<next], radix: 16) else { return nil }
      out.append(byte)
      idx = next
    }
    return out
  }
}

// MARK: - Minimal ASN.1 DER Reader for X.509

private enum ASN1DER {
  struct Element {
    let tag: UInt8
    let content: Int
    let end: Int
  }

  struct DistinguishedName {
    var commonName: String?
    var organization: String?
    var organizationalUnit: String?

    var summary: String {
      var parts: [String] = []
      if let commonName, !commonName.isEmpty { parts.append(commonName) }
      if let organization, !organization.isEmpty, organization != commonName { parts.append(organization) }
      if parts.isEmpty, let organizationalUnit, !organizationalUnit.isEmpty { parts.append(organizationalUnit) }
      return parts.isEmpty ? "Unknown" : parts.joined(separator: " · ")
    }
  }

  // OID DER encodings (value bytes without tag/length):
  // 2.5.4.3 (CN), 2.5.4.10 (O), 2.5.4.11 (OU), 2.5.29.17 (SAN)
  private static let oidCN: [UInt8] = [0x55, 0x04, 0x03]
  private static let oidO: [UInt8] = [0x55, 0x04, 0x0a]
  private static let oidOU: [UInt8] = [0x55, 0x04, 0x0b]
  private static let oidSAN: [UInt8] = [0x55, 0x1d, 0x11]

  static func element(_ bytes: [UInt8], at offset: Int) -> Element? {
    guard offset + 2 <= bytes.count else { return nil }
    let tag = bytes[offset]
    let lenByte = bytes[offset + 1]
    var content = offset + 2
    let length: Int
    if lenByte & 0x80 == 0 {
      length = Int(lenByte)
    } else {
      let count = Int(lenByte & 0x7f)
      guard (1...4).contains(count), content + count <= bytes.count else { return nil }
      var acc = 0
      for b in bytes[content..<(content + count)] {
        acc = (acc << 8) | Int(b)
      }
      length = acc
      content += count
    }
    let end = content + length
    guard end >= content, end <= bytes.count else { return nil }
    return Element(tag: tag, content: content, end: end)
  }

  static func parseDistinguishedName(_ bytes: [UInt8], range: Range<Int>) -> DistinguishedName {
    var dn = DistinguishedName()
    var cursor = range.lowerBound
    while cursor < range.upperBound {
      guard let rdnSet = element(bytes, at: cursor), rdnSet.tag == 0x31, rdnSet.end <= range.upperBound else {
        break
      }
      var attrCursor = rdnSet.content
      while attrCursor < rdnSet.end {
        guard let atv = element(bytes, at: attrCursor), atv.tag == 0x30, atv.end <= rdnSet.end else { break }
        if let oid = element(bytes, at: atv.content), oid.tag == 0x06,
          let val = element(bytes, at: oid.end), val.end <= atv.end,
          let text = decodeString(bytes, element: val)
        {
          let oidBytes = Array(bytes[oid.content..<oid.end])
          if oidBytes == oidCN && dn.commonName == nil {
            dn.commonName = text
          } else if oidBytes == oidO && dn.organization == nil {
            dn.organization = text
          } else if oidBytes == oidOU && dn.organizationalUnit == nil {
            dn.organizationalUnit = text
          }
        }
        attrCursor = atv.end
      }
      cursor = rdnSet.end
    }
    return dn
  }

  static func parseValidity(_ bytes: [UInt8], range: Range<Int>) -> (Date?, Date?) {
    guard let first = element(bytes, at: range.lowerBound), first.end <= range.upperBound,
      let second = element(bytes, at: first.end), second.end <= range.upperBound
    else { return (nil, nil) }
    return (parseTime(bytes, element: first), parseTime(bytes, element: second))
  }

  static func parseTime(_ bytes: [UInt8], element: Element) -> Date? {
    guard let text = String(bytes: bytes[element.content..<element.end], encoding: .ascii) else { return nil }
    let digits: String
    switch element.tag {
    case 0x17:  // UTCTime: YYMMDDHHMMSSZ (RFC 5280: >= 50 -> 19xx, < 50 -> 20xx)
      guard text.count == 13, text.hasSuffix("Z"),
        let yy = Int(text.prefix(2))
      else { return nil }
      let century = yy >= 50 ? "19" : "20"
      digits = century + String(text.dropLast())
    case 0x18:  // GeneralizedTime: YYYYMMDDHHMMSSZ
      guard text.count == 15, text.hasSuffix("Z") else { return nil }
      digits = String(text.dropLast())
    default:
      return nil
    }
    guard digits.count == 14, digits.allSatisfy({ $0.isASCII && $0.isNumber }),
      let year = Int(digits.prefix(4)),
      let month = Int(digits.dropFirst(4).prefix(2)),
      let day = Int(digits.dropFirst(6).prefix(2)),
      let hour = Int(digits.dropFirst(8).prefix(2)),
      let minute = Int(digits.dropFirst(10).prefix(2)),
      let second = Int(digits.dropFirst(12).prefix(2)),
      (1...12).contains(month), (1...31).contains(day),
      (0...23).contains(hour), (0...59).contains(minute), (0...59).contains(second)
    else {
      return nil
    }
    var comps = DateComponents()
    comps.calendar = Calendar(identifier: .gregorian)
    comps.timeZone = TimeZone(secondsFromGMT: 0)
    comps.year = year
    comps.month = month
    comps.day = day
    comps.hour = hour
    comps.minute = minute
    comps.second = second
    return comps.date
  }

  static func parseSANExtension(_ bytes: [UInt8], range: Range<Int>) -> (dnsNames: [String], ipAddresses: [String]) {
    var dnsNames: [String] = []
    var ipAddresses: [String] = []
    guard let seq = element(bytes, at: range.lowerBound), seq.tag == 0x30, seq.end <= range.upperBound else {
      return ([], [])
    }
    var cursor = seq.content
    while cursor < seq.end {
      guard let ext = element(bytes, at: cursor), ext.tag == 0x30, ext.end <= seq.end else { break }
      if let oid = element(bytes, at: ext.content), oid.tag == 0x06,
        Array(bytes[oid.content..<oid.end]) == oidSAN
      {
        var valCursor = oid.end
        if let maybeBool = element(bytes, at: valCursor), maybeBool.tag == 0x01, maybeBool.end <= ext.end {
          valCursor = maybeBool.end
        }
        if let octet = element(bytes, at: valCursor), octet.tag == 0x04, octet.end <= ext.end,
          let namesSeq = element(bytes, at: octet.content), namesSeq.tag == 0x30, namesSeq.end <= octet.end
        {
          var nameCursor = namesSeq.content
          while nameCursor < namesSeq.end {
            guard let item = element(bytes, at: nameCursor), item.end <= namesSeq.end else { break }
            if item.tag == 0x82 {  // dNSName [2] IA5String
              if let dns = String(bytes: bytes[item.content..<item.end], encoding: .ascii), !dns.isEmpty {
                dnsNames.append(dns.lowercased())
              }
            } else if item.tag == 0x87 {  // iPAddress [7] OCTET STRING
              let raw = Array(bytes[item.content..<item.end])
              if let ip = formatIPAddress(raw) {
                ipAddresses.append(ip)
              }
            }
            nameCursor = item.end
          }
        }
      }
      cursor = ext.end
    }
    return (dnsNames, ipAddresses)
  }

  private static func formatIPAddress(_ raw: [UInt8]) -> String? {
    if raw.count == 4 {
      var addr = in_addr()
      memcpy(&addr, raw, 4)
      var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
      guard inet_ntop(AF_INET, &addr, &buf, socklen_t(buf.count)) != nil else { return nil }
      return String(decoding: buf.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }
    if raw.count == 16 {
      var addr = in6_addr()
      memcpy(&addr, raw, 16)
      var buf = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
      guard inet_ntop(AF_INET6, &addr, &buf, socklen_t(buf.count)) != nil else { return nil }
      return String(decoding: buf.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }
    return nil
  }

  private static func decodeString(_ bytes: [UInt8], element: Element) -> String? {
    let slice = bytes[element.content..<element.end]
    switch element.tag {
    case 0x0c, 0x13, 0x16, 0x14:  // UTF8String, PrintableString, IA5String, TeletexString
      return String(bytes: slice, encoding: .utf8) ?? String(bytes: slice, encoding: .isoLatin1)
    case 0x1e:  // BMPString (UTF-16BE)
      return String(bytes: slice, encoding: .utf16BigEndian)
    default:
      return String(bytes: slice, encoding: .utf8)
    }
  }
}
