import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import YuyuKit

// MARK: - Canonical Origin & Semantic Version

@Suite struct InstanceOriginAndVersionTests {
  @Test func normalizesValidHTTPSOriginsAndRejectsUnsafeInputs() {
    #expect(CanonicalOrigin.normalize("HTTPS://YuYu.Shanque.Example/") == "https://yuyu.shanque.example")
    #expect(CanonicalOrigin.normalize("https://yuyu.shanque.example:443") == "https://yuyu.shanque.example")
    #expect(CanonicalOrigin.normalize("https://yuyu.shanque.example:8443/") == "https://yuyu.shanque.example:8443")
    #expect(CanonicalOrigin.normalize("https://[::1]:8443") == "https://[::1]:8443")
    #expect(CanonicalOrigin.normalize("http://127.0.0.1:8080", allowLoopbackHTTP: true) == "http://127.0.0.1:8080")

    // Rejects non-HTTPS on remote hosts, paths, queries, fragments, userinfo, and invalid hosts.
    #expect(CanonicalOrigin.normalize("http://yuyu.shanque.example") == nil)
    #expect(CanonicalOrigin.normalize("http://yuyu.shanque.example", allowLoopbackHTTP: true) == nil)
    #expect(CanonicalOrigin.normalize("https://user:pass@yuyu.shanque.example") == nil)
    #expect(CanonicalOrigin.normalize("https://yuyu.shanque.example/api/v1/instance") == nil)
    #expect(CanonicalOrigin.normalize("https://yuyu.shanque.example?foo=bar") == nil)
    #expect(CanonicalOrigin.normalize("https://yuyu.shanque.example#frag") == nil)
    #expect(CanonicalOrigin.normalize("https://yuyu.shanque.example.") == nil)
    #expect(CanonicalOrigin.normalize("https://yuyu..shanque.example") == nil)
    #expect(CanonicalOrigin.normalize("ftp://yuyu.shanque.example") == nil)
    #expect(CanonicalOrigin.normalize("") == nil)
  }

  @Test func validatesSameOriginRelativePaths() {
    #expect(CanonicalOrigin.safeRelativePath("/api/oauth/token") == "/api/oauth/token")
    #expect(CanonicalOrigin.safeRelativePath("/api/auth/oidc/start") == "/api/auth/oidc/start")
    #expect(CanonicalOrigin.safeRelativePath("//evil.example/api") == nil)
    #expect(CanonicalOrigin.safeRelativePath("/api/../secret") == nil)
    #expect(CanonicalOrigin.safeRelativePath("/api/./secret") == nil)
    #expect(CanonicalOrigin.safeRelativePath("/api/oauth/token?next=https://evil.example") == nil)
    #expect(CanonicalOrigin.safeRelativePath("/api/oauth/token#frag") == nil)
    #expect(CanonicalOrigin.safeRelativePath("api/oauth/token") == nil)
    #expect(CanonicalOrigin.safeRelativePath("/api\\evil") == nil)
  }

  @Test func parsesAndComparesSemanticVersionsNumerically() {
    #expect(SemanticVersion(strict: "1.2.3") == SemanticVersion(major: 1, minor: 2, patch: 3))
    #expect(SemanticVersion(strict: "0.0.0") == SemanticVersion(major: 0, minor: 0, patch: 0))
    #expect(SemanticVersion(strict: "1.2") == nil)
    #expect(SemanticVersion(strict: "01.2.3") == nil)
    #expect(SemanticVersion(strict: "1.2.3-beta") == nil)
    #expect(SemanticVersion(strict: "v1.2.3") == nil)
    #expect(SemanticVersion.fromBundleVersion("1.2") == SemanticVersion(major: 1, minor: 2, patch: 0))

    let v12 = SemanticVersion(major: 1, minor: 2, patch: 9)
    let v110 = SemanticVersion(major: 1, minor: 10, patch: 0)
    let v20 = SemanticVersion(major: 2, minor: 0, patch: 0)
    #expect(v12 < v110)
    #expect(v110 < v20)
    #expect(!(v110 < v12))
  }
}

// MARK: - Instance Discovery Parsing

@Suite struct InstanceDiscoveryTests {
  private static let origin = "https://yuyu.shanque.example"
  private static let instanceUUID = "7f3a21c9-4e82-4b10-9c3d-0123456789ab"

  fileprivate static func discoveryJSON(
    schemaVersion: Int = 1,
    instanceId: String = instanceUUID,
    mode: String = "self-hosted",
    name: String = "Shanque Intranet",
    accountOrigin: String = origin,
    tokenPath: String = "/api/oauth/token",
    revokePath: String = "/api/oauth/revoke",
    mePath: String = "/api/v1/me",
    providers: String = #"[{"type":"oidc","issuer":"https://login.shanque.example","start":"/api/auth/oidc/start"}]"#,
    minVersion: String = "1.0.0",
    modules: String = #"["account"]"#,
    egress: String = "internal",
    recovery: String = "company-optional",
    extraFields: String = ""
  ) -> Data {
    let extra = extraFields.isEmpty ? "" : ",\(extraFields)"
    let json = """
      {
        "schemaVersion": \(schemaVersion),
        "instanceId": "\(instanceId)",
        "mode": "\(mode)",
        "name": "\(name)",
        "identityProviders": \(providers),
        "endpoints": {
          "account": "\(accountOrigin)",
          "token": "\(tokenPath)",
          "revoke": "\(revokePath)",
          "me": "\(mePath)"
        },
        "minimumClientVersion": "\(minVersion)",
        "modules": \(modules),
        "egress": "\(egress)",
        "recovery": "\(recovery)"\(extra)
      }
      """
    return Data(json.utf8)
  }

  @Test func parsesValidSelfHostedDiscoveryDocument() throws {
    let data = Self.discoveryJSON(
      extraFields: """
        "policy": {
          "policyVersion": 4,
          "expiresAt": "2028-01-01T00:00:00Z",
          "allowOfficialRelay": true,
          "allowOfficialMarketplace": true,
          "allowSiteIcons": true,
          "minimumClientVersion": "1.2.0",
          "requiredCapabilities": ["egress-internal", "cert-pinning"]
        }
        """)
    let parsed = try InstanceDiscovery.parse(data: data, expectedOrigin: Self.origin)
    #expect(parsed.schemaVersion == 1)
    #expect(parsed.instanceId == Self.instanceUUID)
    #expect(parsed.mode == .selfHosted)
    #expect(parsed.name == "Shanque Intranet")
    #expect(parsed.egress == .internalOnly)
    #expect(parsed.recovery == .companyOptional)
    #expect(parsed.minimumClientVersion == SemanticVersion(major: 1, minor: 2, patch: 0))
    #expect(parsed.policyVersion == 4)
    #expect(parsed.policyExpiresAt != nil)
    #expect(parsed.requiredCapabilities == ["egress-internal", "cert-pinning"])
    #expect(parsed.identityProviders.first?.start == "/api/auth/oidc/start")
  }

  @Test func rejectsInvalidOrInsecureDiscoveryDocuments() {
    #expect(throws: InstanceDiscoveryError.unsupportedSchemaVersion(2)) {
      try InstanceDiscovery.parse(data: Self.discoveryJSON(schemaVersion: 2), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.invalidInstanceId) {
      try InstanceDiscovery.parse(data: Self.discoveryJSON(instanceId: "not-a-uuid"), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.originMismatch(expected: Self.origin, actual: "https://other.example")) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(accountOrigin: "https://other.example"), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.invalidEndpointPath("//evil.example/token")) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(tokenPath: "//evil.example/token"), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.invalidEndpointPath("/api/../token")) {
      try InstanceDiscovery.parse(data: Self.discoveryJSON(tokenPath: "/api/../token"), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.hostedCannotUseCompanyRecovery) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(mode: "hosted", egress: "hosted", recovery: "company-optional"),
        expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.selfHostedRequiresInternalEgress) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(mode: "self-hosted", egress: "hosted", recovery: "members-only"),
        expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.missingOIDCProvider) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(providers: #"[{"type":"email"}]"#), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.missingAccountModule) {
      try InstanceDiscovery.parse(data: Self.discoveryJSON(modules: #"["team"]"#), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.invalidVersion("1.0")) {
      try InstanceDiscovery.parse(data: Self.discoveryJSON(minVersion: "1.0"), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.invalidJSON) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(extraFields: #""policy": "not-an-object""#), expectedOrigin: Self.origin)
    }
    #expect(throws: InstanceDiscoveryError.invalidJSON) {
      try InstanceDiscovery.parse(
        data: Self.discoveryJSON(extraFields: #""policy": {"policyVersion": 0}"#), expectedOrigin: Self.origin)
    }
  }
}

// MARK: - Certificate Parsing, Fingerprint Comparison & Trust Decisions

@Suite struct InstanceCertificateTrustTests {
  private static let fixedNow = Date(timeIntervalSince1970: 1_767_225_600)  // 2026-01-01T00:00:00Z
  private static let validNotBefore = "251201000000Z"  // 2025-12-01
  private static let validNotAfter = "271201000000Z"  // 2027-12-01
  private static let pastNotBefore = "240101000000Z"
  private static let pastNotAfter = "250601000000Z"
  private static let futureNotBefore = "260601000000Z"
  private static let futureNotAfter = "280601000000Z"

  @Test func parsesDERCertificateFieldsAndFormatting() throws {
    let der = SyntheticX509.makeDER(
      subjectCN: "yuyu.shanque.example",
      issuerCN: "Shanque Internal CA",
      issuerO: "Shanque Corp",
      notBeforeUTC: Self.validNotBefore,
      notAfterUTC: Self.validNotAfter,
      dnsNames: ["yuyu.shanque.example", "*.internal.shanque.example"],
      ipv4: [[10, 10, 0, 5]],
      keySeed: 0x11)
    let cert = try #require(X509CertificateInfo(der: der))
    #expect(cert.sha256Fingerprint.count == 64)
    #expect(cert.spkiPin == RelayPin.pin(certificate: der))
    #expect(cert.subjectCommonName == "yuyu.shanque.example")
    #expect(cert.issuerSummary == "Shanque Internal CA · Shanque Corp")
    #expect(!cert.isSelfSigned)
    #expect(cert.dnsNames == ["yuyu.shanque.example", "*.internal.shanque.example"])
    #expect(cert.ipAddresses == ["10.10.0.5"])

    let lines = cert.formattedFingerprintLines
    #expect(lines.count == 2)
    #expect(lines[0].split(separator: " ").count == 8)
    #expect(lines[1].split(separator: " ").count == 8)

    let phoneLines = cert.formattedPhoneFingerprintLines
    #expect(phoneLines.count == 4)
    #expect(phoneLines.allSatisfy { $0.split(separator: " ").count == 4 })
    #expect(CertificateVerifier.voiceOverFingerprintLabel(cert.sha256Fingerprint).split(separator: ",").count == 16)

    let selfSignedDER = SyntheticX509.makeDER(
      subjectCN: "yuyu.shanque.example",
      issuerCN: "yuyu.shanque.example",
      issuerO: nil,
      notBeforeUTC: Self.validNotBefore,
      notAfterUTC: Self.validNotAfter,
      dnsNames: ["yuyu.shanque.example"],
      keySeed: 0x22)
    let selfSigned = try #require(X509CertificateInfo(der: selfSignedDER))
    #expect(selfSigned.isSelfSigned)
  }

  @Test func normalizesAndComparesFingerprintsInConstantTime() {
    let hex = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c"
    let spacedUpper = "B1D4 0E97:6C2F-83A5 1C7A 08F2 5DB3 E6C1\n4A90 72EE 3F18 C5D7 B06A 29E4 81FD 570C"
    let altered = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570d"

    #expect(CertificateVerifier.normalizeFingerprint(spacedUpper) == hex)
    #expect(CertificateVerifier.normalizeFingerprint("SHA256 Fingerprint=\(spacedUpper)") == hex)
    #expect(CertificateVerifier.normalizeFingerprint("abcd") == nil)
    #expect(CertificateVerifier.normalizeFingerprint(String(repeating: "z", count: 64)) == nil)

    #expect(CertificateVerifier.compareFingerprints(serverHex: hex, userInput: "   ") == .empty)
    #expect(CertificateVerifier.compareFingerprints(serverHex: hex, userInput: spacedUpper) == .matched)
    #expect(CertificateVerifier.compareFingerprints(serverHex: hex, userInput: altered) == .mismatched)
    #expect(CertificateVerifier.compareFingerprints(serverHex: hex, userInput: "not-a-fingerprint") == .invalidFormat)

    // Group diff marks only the changed 4-char group.
    let diff = CertificateVerifier.diffFingerprintGroups(previousHex: hex, presentedHex: altered)
    #expect(diff.count == 16)
    #expect(diff.filter(\.changed).count == 1)
    #expect(diff.last?.changed == true)
    #expect(diff.first?.changed == false)

    // QR / IT setup text extraction handles URL, JSON, and multi-line wrapped fingerprints.
    let singleLineSpaced = spacedUpper.replacingOccurrences(of: "\n", with: " ")
    let jsonInput = #"{"origin":"https://yuyu.shanque.example","fingerprint":"\#(singleLineSpaced)"}"#
    let fromJSON = CertificateVerifier.extractSetupInput(jsonInput)
    #expect(fromJSON.origin == "https://yuyu.shanque.example")
    #expect(fromJSON.fingerprint == hex)

    let textInput = "Server: https://yuyu.shanque.example/\nSHA-256: \(spacedUpper)"
    let fromText = CertificateVerifier.extractSetupInput(textInput)
    #expect(fromText.origin == "https://yuyu.shanque.example")
    #expect(fromText.fingerprint == hex)
  }

  @Test func enforcesStrictRFC6125HostAndIPMatching() throws {
    let certDER = SyntheticX509.makeDER(
      subjectCN: "cn-only.shanque.example",
      issuerCN: "CA",
      issuerO: nil,
      notBeforeUTC: Self.validNotBefore,
      notAfterUTC: Self.validNotAfter,
      dnsNames: ["yuyu.shanque.example", "*.apps.shanque.example", "*.com", "bad*.shanque.example"],
      ipv4: [[10, 20, 30, 40]],
      keySeed: 0x33)
    let cert = try #require(X509CertificateInfo(der: certDER))

    #expect(CertificateVerifier.matchesHost(cert, host: "yuyu.shanque.example"))
    #expect(CertificateVerifier.matchesHost(cert, host: "YUYU.SHANQUE.EXAMPLE."))
    #expect(CertificateVerifier.matchesHost(cert, host: "code.apps.shanque.example"))
    #expect(!CertificateVerifier.matchesHost(cert, host: "a.b.apps.shanque.example"))
    #expect(!CertificateVerifier.matchesHost(cert, host: "apps.shanque.example"))
    #expect(!CertificateVerifier.matchesHost(cert, host: "evil.com"))
    #expect(!CertificateVerifier.matchesHost(cert, host: "badx.shanque.example"))
    #expect(CertificateVerifier.matchesHost(cert, host: "10.20.30.40"))
    #expect(!CertificateVerifier.matchesHost(cert, host: "10.20.30.41"))

    // Never fall back to Subject CN when SAN is empty.
    let cnOnlyDER = SyntheticX509.makeDER(
      subjectCN: "yuyu.shanque.example",
      issuerCN: "yuyu.shanque.example",
      issuerO: nil,
      notBeforeUTC: Self.validNotBefore,
      notAfterUTC: Self.validNotAfter,
      dnsNames: [],
      keySeed: 0x34)
    let cnOnly = try #require(X509CertificateInfo(der: cnOnlyDER))
    #expect(!CertificateVerifier.matchesHost(cnOnly, host: "yuyu.shanque.example"))
  }

  @Test func evaluatesTrustDecisionsWithZeroBypassForExpiredMismatchOrChangedPin() throws {
    let origin = "https://localhost"
    let host = "localhost"
    let certA = try #require(
      X509CertificateInfo(
        der: SyntheticX509.makeDER(
          subjectCN: host, issuerCN: host, issuerO: nil,
          notBeforeUTC: Self.validNotBefore, notAfterUTC: Self.validNotAfter,
          dnsNames: [host], keySeed: 0x41)))
    let certB = try #require(
      X509CertificateInfo(
        der: SyntheticX509.makeDER(
          subjectCN: host, issuerCN: "Different CA", issuerO: nil,
          notBeforeUTC: Self.validNotBefore, notAfterUTC: Self.validNotAfter,
          dnsNames: [host], keySeed: 0x42)))
    let expiredDER = SyntheticX509.makeDER(
      subjectCN: host, issuerCN: host, issuerO: nil,
      notBeforeUTC: Self.pastNotBefore, notAfterUTC: Self.pastNotAfter,
      dnsNames: [host], keySeed: 0x43)
    let expired = try #require(X509CertificateInfo(der: expiredDER))
    let notYetDER = SyntheticX509.makeDER(
      subjectCN: host, issuerCN: host, issuerO: nil,
      notBeforeUTC: Self.futureNotBefore, notAfterUTC: Self.futureNotAfter,
      dnsNames: [host], keySeed: 0x44)
    let notYet = try #require(X509CertificateInfo(der: notYetDER))
    let wrongHost = try #require(
      X509CertificateInfo(
        der: SyntheticX509.makeDER(
          subjectCN: "other.example", issuerCN: "other.example", issuerO: nil,
          notBeforeUTC: Self.validNotBefore, notAfterUTC: Self.validNotAfter,
          dnsNames: ["other.example"], keySeed: 0x45)))

    let pinA = try #require(certA.pinned(forOrigin: origin, host: host, trustedAt: Self.fixedNow))

    // Unpinned decisions
    #expect(
      CertificateVerifier.evaluate(
        presented: certA, forHost: host, systemTrusted: true, previousPin: nil, at: Self.fixedNow)
        == .trustedBySystem(certA))
    let needsConfirm = CertificateVerifier.evaluate(
      presented: certA, forHost: host, systemTrusted: false, previousPin: nil, at: Self.fixedNow)
    #expect(needsConfirm == .requiresUserConfirmation(certA))

    // Pinned decisions: matching pin succeeds; rotated cert triggers changedPin even if systemTrusted == true.
    #expect(
      CertificateVerifier.evaluate(
        presented: certA, forHost: host, systemTrusted: false, previousPin: pinA, at: Self.fixedNow)
        == .trustedPinned(certA))
    let changed = CertificateVerifier.evaluate(
      presented: certB, forHost: host, systemTrusted: true, previousPin: pinA, at: Self.fixedNow)
    #expect(changed == .changedPin(previous: pinA, presented: certB))

    // Hard rejections cannot be bypassed even when IT fingerprint matches.
    let expiredDecision = CertificateVerifier.evaluate(
      presented: expired, forHost: host, systemTrusted: true, previousPin: nil, at: Self.fixedNow)
    if case .rejected(.expired, _) = expiredDecision {} else { Issue.record("Expected expired rejection") }
    #expect(
      !CertificateVerifier.canUserConfirmTrust(
        decision: expiredDecision, pastedFingerprintComparison: .matched))

    let futureDecision = CertificateVerifier.evaluate(
      presented: notYet, forHost: host, systemTrusted: true, previousPin: nil, at: Self.fixedNow)
    if case .rejected(.notYetValid, _) = futureDecision {} else { Issue.record("Expected notYetValid rejection") }
    #expect(
      !CertificateVerifier.canUserConfirmTrust(
        decision: futureDecision, pastedFingerprintComparison: .matched))

    let wrongHostDecision = CertificateVerifier.evaluate(
      presented: wrongHost, forHost: host, systemTrusted: true, previousPin: nil, at: Self.fixedNow)
    if case .rejected(.hostnameMismatch, _) = wrongHostDecision {} else { Issue.record("Expected hostnameMismatch") }
    #expect(
      !CertificateVerifier.canUserConfirmTrust(
        decision: wrongHostDecision, pastedFingerprintComparison: .matched))

    // Strict confirmation gate: both untrusted and changed certificates REQUIRE exact IT fingerprint match (no checkbox).
    #expect(!CertificateVerifier.canUserConfirmTrust(decision: needsConfirm, pastedFingerprintComparison: .empty))
    #expect(!CertificateVerifier.canUserConfirmTrust(decision: needsConfirm, pastedFingerprintComparison: .mismatched))
    #expect(
      !CertificateVerifier.canUserConfirmTrust(decision: needsConfirm, pastedFingerprintComparison: .invalidFormat))
    #expect(CertificateVerifier.canUserConfirmTrust(decision: needsConfirm, pastedFingerprintComparison: .matched))
    #expect(!CertificateVerifier.canUserConfirmTrust(decision: changed, pastedFingerprintComparison: .empty))
    #expect(!CertificateVerifier.canUserConfirmTrust(decision: changed, pastedFingerprintComparison: .mismatched))
    #expect(CertificateVerifier.canUserConfirmTrust(decision: changed, pastedFingerprintComparison: .matched))

    // A pin holds for its own host and only while the certificate is valid.
    let elsewhere = CertificateVerifier.evaluate(
      presented: certA, forHost: "other.example", systemTrusted: true, previousPin: pinA, at: Self.fixedNow)
    if case .rejected(.hostnameMismatch, _) = elsewhere {} else { Issue.record("Expected hostnameMismatch") }
    let later = CertificateVerifier.evaluate(
      presented: certA, forHost: host, systemTrusted: true, previousPin: pinA,
      at: Date(timeIntervalSince1970: 1_893_456_000))  // 2030
    if case .rejected(.expired, _) = later {} else { Issue.record("Expected expired rejection") }

    // Managed locked SHA-256 overrides system trust and rejects any mismatched certificate with zero bypass.
    let managedOK = CertificateVerifier.evaluate(
      presented: certA, forHost: host, systemTrusted: false, previousPin: nil,
      managedLockedSHA256: certA.sha256Fingerprint, at: Self.fixedNow)
    #expect(managedOK == .trustedPinned(certA))

    let managedMismatch = CertificateVerifier.evaluate(
      presented: certB, forHost: host, systemTrusted: true, previousPin: nil,
      managedLockedSHA256: certA.sha256Fingerprint, at: Self.fixedNow)
    if case .rejected(.managedCertificateMismatch, _) = managedMismatch {
    } else {
      Issue.record("Expected managedCertificateMismatch rejection")
    }
    #expect(!CertificateVerifier.canUserConfirmTrust(decision: managedMismatch, pastedFingerprintComparison: .matched))
  }

  private static func certificate(
    for host: String, issuer: String? = nil, addresses: [[UInt8]] = [], keySeed: UInt8 = 0x51
  ) throws -> X509CertificateInfo {
    try #require(
      X509CertificateInfo(
        der: SyntheticX509.makeDER(
          subjectCN: host, issuerCN: issuer ?? host, issuerO: nil,
          notBeforeUTC: validNotBefore, notAfterUTC: validNotAfter,
          dnsNames: addresses.isEmpty ? [host] : [], ipv4: addresses, keySeed: keySeed)))
  }

  /// iOS refuses such a certificate for a real host name whatever the app decides, so checking its
  /// fingerprint must never look like the way forward.
  @Test func leavesARealHostNameToTheSystemsTrust() throws {
    let host = "yuyu.shanque.example"
    let cert = try Self.certificate(for: host)
    let replaced = try Self.certificate(for: host, keySeed: 0x52)
    let pin = try #require(cert.pinned(forOrigin: "https://\(host)", host: host, trustedAt: Self.fixedNow))
    func decide(
      _ presented: X509CertificateInfo, trusted: Bool, pin: PinnedCertificate? = nil, managed: String? = nil
    ) -> CertificateTrustDecision {
      CertificateVerifier.evaluate(
        presented: presented, forHost: host, systemTrusted: trusted, previousPin: pin, managedLockedSHA256: managed,
        at: Self.fixedNow)
    }

    let unknown = decide(cert, trusted: false)
    #expect(unknown == .requiresSystemTrust(cert))
    #expect(!CertificateVerifier.canUserConfirmTrust(decision: unknown, pastedFingerprintComparison: .matched))
    #expect(decide(cert, trusted: false, pin: pin) == .requiresSystemTrust(cert))
    #expect(decide(cert, trusted: false, managed: cert.sha256Fingerprint) == .requiresSystemTrust(cert))
    // Another certificate than the one kept is said first.
    #expect(decide(replaced, trusted: false, pin: pin) == .changedPin(previous: pin, presented: replaced))
    let locked = decide(replaced, trusted: false, managed: cert.sha256Fingerprint)
    if case .rejected(.managedCertificateMismatch, _) = locked {} else { Issue.record("Expected a mismatch") }

    // Installed on the device, it needs no fingerprint.
    #expect(decide(cert, trusted: true) == .trustedBySystem(cert))
    #expect(decide(cert, trusted: true, pin: pin) == .trustedPinned(cert))
    #expect(decide(cert, trusted: true, managed: cert.sha256Fingerprint) == .trustedPinned(cert))
  }

  @Test(arguments: ["localhost", "127.0.0.1", "::1"])
  func checksAFingerprintForThisDevicesOwnAddresses(host: String) throws {
    let addresses: [String: [UInt8]] = ["127.0.0.1": [127, 0, 0, 1], "::1": [UInt8](repeating: 0, count: 15) + [1]]
    let cert = try Self.certificate(for: host, addresses: addresses[host].map { [$0] } ?? [])
    let origin = host.contains(":") ? "https://[\(host)]:8443" : "https://\(host):8443"
    let pin = try #require(cert.pinned(forOrigin: origin, host: host, trustedAt: Self.fixedNow))
    #expect(
      CertificateVerifier.evaluate(
        presented: cert, forHost: host, systemTrusted: false, previousPin: nil, at: Self.fixedNow)
        == .requiresUserConfirmation(cert))
    #expect(
      CertificateVerifier.evaluate(
        presented: cert, forHost: host, systemTrusted: false, previousPin: pin, at: Self.fixedNow)
        == .trustedPinned(cert))
  }

  /// A fingerprint locked by device management leads to sign-in, whoever signed the certificate.
  @Test(arguments: [true, false])
  func keepsTheCertificateDeviceManagementLocks(systemTrusted: Bool) throws {
    let host = systemTrusted ? "yuyu.shanque.example" : "localhost"
    let origin = "https://\(host)"
    let cert = try Self.certificate(for: host, issuer: systemTrusted ? "Shanque CA" : nil)
    let managed = ManagedInstanceConfig(
      lockedOrigin: origin, lockedCertificateSHA256: cert.sha256Fingerprint, allowOfficial: false)
    #expect(
      CertificateVerifier.evaluate(
        presented: cert, forHost: host, systemTrusted: systemTrusted, previousPin: nil,
        managedLockedSHA256: managed.lockedCertificateSHA256, at: Self.fixedNow) == .trustedPinned(cert))

    let kept = CertificateVerifier.certificateToKeep(
      presented: cert, origin: origin, host: host, systemTrusted: systemTrusted, previousPin: nil,
      managedLockedSHA256: managed.lockedCertificateSHA256, at: Self.fixedNow)
    let dir = FileManager.default.temporaryDirectory.appending(path: "yuyu-lock-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = InstanceStore(file: dir.appending(path: "server-instances.json"), managedConfig: { managed })
    let saved = try store.upsertCompany(
      discovery: InstanceDiscovery(
        instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab", mode: .selfHosted, name: "Shanque",
        identityProviders: [
          InstanceIdentityProvider(type: "oidc", issuer: "https://login.shanque.example", start: "/api/auth/oidc/start")
        ],
        endpoints: InstanceEndpoints(account: origin),
        minimumClientVersion: SemanticVersion(major: 1, minor: 0, patch: 0), modules: ["account"],
        egress: .internalOnly, recovery: .companyOptional),
      origin: origin, pinnedCertificate: kept, activate: true)
    #expect(
      InstancePolicy.evaluate(instance: saved, appVersion: "1.2.0", managed: managed, at: Self.fixedNow).canSignIn)
  }

  @Test func keepsNoCertificateTheSystemTrustsByItself() throws {
    let host = "localhost"
    let cert = try Self.certificate(for: host)
    let pin = try #require(cert.pinned(forOrigin: "https://\(host)", host: host, trustedAt: Self.fixedNow))
    func kept(trusted: Bool) -> PinnedCertificate? {
      CertificateVerifier.certificateToKeep(
        presented: cert, origin: "https://\(host)", host: host, systemTrusted: trusted, previousPin: pin,
        managedLockedSHA256: nil, at: Self.fixedNow)
    }
    #expect(kept(trusted: true) == nil)
    #expect(kept(trusted: false) == pin)
  }

  /// The page shows what the server sent. Pasted back it would always match, whoever the server is.
  @Test func takesNoFingerprintBackFromItsOwnPage() throws {
    let cert = try Self.certificate(for: "localhost")
    func details(checked: Bool) -> String {
      CertificateVerifier.details(
        origin: "https://localhost", issuer: cert.issuerSummary, notBefore: cert.notBefore, notAfter: cert.notAfter,
        sha256: cert.sha256Fingerprint, checked: checked)
    }
    let copied = details(checked: false)
    #expect(copied.contains(CertificateVerifier.formatFingerprintLines(cert.sha256Fingerprint).joined(separator: " ")))
    let comparison = CertificateVerifier.compareFingerprints(serverHex: cert.sha256Fingerprint, userInput: copied)
    #expect(comparison == .copiedFromPage)
    #expect(
      !CertificateVerifier.canUserConfirmTrust(
        decision: .requiresUserConfirmation(cert), pastedFingerprintComparison: comparison))
    // Pasting and scanning read setup text first, which must not strip the mark.
    #expect(CertificateVerifier.extractSetupInput(copied).fingerprint == nil)
    // Checked once, it is as good as what IT sends.
    #expect(CertificateVerifier.extractSetupInput(details(checked: true)).fingerprint == cert.sha256Fingerprint)
  }
}

// MARK: - Instance Store, MDM Lock & Per-Instance Storage Isolation

@Suite struct InstanceStoreAndIsolationTests {
  private static func tempDir() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appending(path: "yuyu-inst-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private static func companyDiscovery(
    id: String = "7f3a21c9-4e82-4b10-9c3d-0123456789ab",
    origin: String = "https://yuyu.shanque.example",
    name: String = "Shanque",
    policyVersion: Int? = 2
  ) -> InstanceDiscovery {
    InstanceDiscovery(
      schemaVersion: 1,
      instanceId: id,
      mode: .selfHosted,
      name: name,
      identityProviders: [
        InstanceIdentityProvider(type: "oidc", issuer: "https://login.shanque.example", start: "/api/auth/oidc/start")
      ],
      endpoints: InstanceEndpoints(account: origin),
      minimumClientVersion: SemanticVersion(major: 1, minor: 0, patch: 0),
      modules: ["account"],
      egress: .internalOnly,
      recovery: .companyOptional,
      policyVersion: policyVersion)
  }

  @Test func persistsSwitchesAndProtectsAgainstInstanceIdSwapAndPolicyRollback() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appending(path: "server-instances.json")

    let store = InstanceStore(file: file, managedConfig: { nil })
    #expect(store.activeInstance.isOfficial)

    let originA = "https://yuyu.shanque.example"
    let discA = Self.companyDiscovery(id: "7f3a21c9-4e82-4b10-9c3d-0123456789ab", origin: originA, policyVersion: 5)
    let savedA = try store.upsertCompany(discovery: discA, origin: originA, pinnedCertificate: nil, activate: true)
    #expect(store.activeInstance.id == savedA.id)

    // Reload from disk preserves selection and list.
    let reloaded = InstanceStore(file: file, managedConfig: { nil })
    #expect(reloaded.activeInstance.id == savedA.id)
    #expect(reloaded.companyInstances.count == 1)

    // Reject silent instanceId change on the same origin.
    let swapped = Self.companyDiscovery(id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", origin: originA, policyVersion: 6)
    #expect(throws: InstanceStoreError.instanceIdChanged(previous: discA.instanceId, current: swapped.instanceId)) {
      try reloaded.upsertCompany(discovery: swapped, origin: originA, pinnedCertificate: nil)
    }

    // Reject policyVersion rollback.
    let older = Self.companyDiscovery(id: discA.instanceId, origin: originA, policyVersion: 4)
    #expect(throws: InstanceStoreError.policyVersionRollback(previous: 5, current: 4)) {
      try reloaded.upsertCompany(discovery: older, origin: originA, pinnedCertificate: nil)
    }

    // Cannot remove official instance; removing active company falls back to official.
    #expect(throws: InstanceStoreError.cannotRemoveOfficial) {
      try reloaded.removeCompany(id: ServerInstance.officialId)
    }
    _ = try reloaded.removeCompany(id: savedA.id)
    #expect(reloaded.activeInstance.isOfficial)
  }

  @Test func isolatesStorageScopesKeychainAndOwnRelayDiscoveriesAcrossInstances() throws {
    let official = ServerInstance.official()
    let companyA = ServerInstance.company(
      from: Self.companyDiscovery(
        id: "11111111-1111-4111-8111-111111111111", origin: "https://a.company.example", name: "A"),
      origin: "https://a.company.example",
      pinnedCertificate: nil)
    let companyB = ServerInstance.company(
      from: Self.companyDiscovery(
        id: "22222222-2222-4222-8222-222222222222", origin: "https://b.company.example", name: "B"),
      origin: "https://b.company.example",
      pinnedCertificate: nil)

    let base = URL(fileURLWithPath: "/tmp/yuyu-scope-base")
    let scopes = [official.storageScope, companyA.storageScope, companyB.storageScope]
    #expect(Set(scopes.map(\.keychainAccount)).count == 3)
    #expect(Set(scopes.map(\.ownRelayKeychainNamespace)).count == 3)
    #expect(Set(scopes.map(\.deviceIdDefaultsKey)).count == 3)
    #expect(Set(scopes.map(\.hostFilterDefaultsKey)).count == 3)
    #expect(Set(scopes.map(\.openTeamDefaultsKey)).count == 3)
    #expect(Set(scopes.map(\.hostOrderDefaultsKey)).count == 3)
    #expect(Set(scopes.map { $0.knownHostsFile(base: base).path }).count == 3)
    #expect(Set(scopes.map { $0.deviceCacheFolder(base: base).path }).count == 3)
    #expect(Set(scopes.map { $0.draftsFolder(base: base).path }).count == 3)

    // Keychain isolation for accounts & expiry enforcement for access-only self-hosted credentials.
    let sharedSecrets = MemorySecrets()
    let now = Date(timeIntervalSince1970: 1_767_225_600)
    let storeOfficial = AccountStore(store: sharedSecrets, scope: official.storageScope)
    let storeA = AccountStore(store: sharedSecrets, scope: companyA.storageScope)
    let storeB = AccountStore(store: sharedSecrets, scope: companyB.storageScope)

    let acctA = SignedInAccount(
      profile: AccountProfile(id: "uid-a", email: "oidc@oidc.invalid", name: nil, avatarURL: nil),
      subscription: "self-hosted",
      plan: nil,
      usage: nil,
      instanceId: companyA.instanceId,
      instanceAdmin: true)
    let acctOfficial = SignedInAccount(
      profile: AccountProfile(id: "uid-official", email: "me@example.com", name: "Me", avatarURL: nil),
      subscription: "free",
      plan: nil,
      usage: nil)
    try storeOfficial.write(
      AccountStore.Stored(
        refreshToken: "rt_official_personal",
        accessToken: nil,
        accessExpiresAt: nil,
        instanceId: nil,
        origin: official.origin,
        account: acctOfficial))
    try storeA.write(
      AccountStore.Stored(
        refreshToken: nil,
        accessToken: "yca_company_a",
        accessExpiresAt: now.addingTimeInterval(600),
        instanceId: companyA.instanceId,
        origin: companyA.origin,
        account: acctA))

    // Company A reads its own credential; Official reads its own; Company B sees nothing.
    #expect(try storeA.read(now: now)?.accessToken == "yca_company_a")
    #expect(try storeOfficial.read(now: now)?.refreshToken == "rt_official_personal")
    #expect(try storeB.read(now: now) == nil)

    // Clearing Company A (on sign-out or switching away) never touches Official's personal credential.
    try storeA.remove()
    #expect(try storeA.read(now: now) == nil)
    #expect(try storeOfficial.read(now: now)?.refreshToken == "rt_official_personal")

    // Re-write Company A and verify expired self-hosted access token is never resurrected.
    try storeA.write(
      AccountStore.Stored(
        refreshToken: nil,
        accessToken: "yca_company_a",
        accessExpiresAt: now.addingTimeInterval(600),
        instanceId: companyA.instanceId,
        origin: companyA.origin,
        account: acctA))
    #expect(try storeA.read(now: now.addingTimeInterval(601)) == nil)

    // Own-relay discovery records are strictly namespaced per instance.
    let relayOfficial = OwnRelayDiscoveryStore(
      store: sharedSecrets, namespace: official.storageScope.ownRelayKeychainNamespace)
    let relayA = OwnRelayDiscoveryStore(
      store: sharedSecrets, namespace: companyA.storageScope.ownRelayKeychainNamespace)
    let relayB = OwnRelayDiscoveryStore(
      store: sharedSecrets, namespace: companyB.storageScope.ownRelayKeychainNamespace)
    _ = try relayA.save(OwnRelay.Link(url: "https://relay.a.internal", key: "secret-key-a-1234567890", pin: nil))
    #expect(try relayA.list().count == 1)
    #expect(try relayOfficial.list().isEmpty)
    #expect(try relayB.list().isEmpty)
  }

  @Test func enforcesMDMLockAndNeverFallsBackToOfficialWhenForbidden() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appending(path: "server-instances.json")
    let mdm = try #require(
      ManagedInstanceConfig(managedValue: [
        "schemaVersion": 1,
        "policyVersion": 1,
        "lockedInstanceOrigin": "https://yuyu.shanque.example",
        "lockedInstanceName": "Shanque Managed",
        "disallowPersonalSpace": true,
      ]))
    let store = InstanceStore(file: file, managedConfig: { mdm })
    #expect(store.instances.isEmpty)
    #expect(!store.activeInstance.isOfficial)
    #expect(store.activeInstance.isPrivate)
    #expect(store.activeInstance.origin == "https://yuyu.shanque.example")

    #expect(throws: InstanceStoreError.blockedByManagedPolicy) {
      try store.select(id: ServerInstance.officialId)
    }

    let otherOrigin = "https://other.company.example"
    let otherDisc = Self.companyDiscovery(origin: otherOrigin)
    #expect(throws: InstanceStoreError.blockedByManagedPolicy) {
      try store.upsertCompany(discovery: otherDisc, origin: otherOrigin, pinnedCertificate: nil)
    }
  }

  @Test func keepsAtMostThirtyOneCompanyServers() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = InstanceStore(file: dir.appending(path: "server-instances.json"), managedConfig: { nil })
    func add(_ index: Int) throws {
      let origin = "https://server-\(index).example"
      let id = String(format: "7f3a21c9-4e82-4b10-9c3d-%012d", index)
      try store.upsertCompany(
        discovery: Self.companyDiscovery(id: id, origin: origin), origin: origin, pinnedCertificate: nil)
    }
    for index in 1...31 { try add(index) }
    #expect(throws: InstanceStoreError.tooManyCompanies) { try add(32) }
    #expect(store.companyInstances.count == 31)
    // A saved one can still be verified again, and removing one makes room.
    try add(7)
    let saved = try #require(store.instance(forOrigin: "https://server-7.example"))
    try store.removeCompany(id: saved.id)
    try add(32)
    #expect(store.companyInstances.count == 31)
  }

  @Test func closesAServerWhoseCertificateChangedUntilItIsChecked() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = InstanceStore(file: dir.appending(path: "server-instances.json"), managedConfig: { nil })
    let origin = "https://yuyu.shanque.example"
    let discovery = Self.companyDiscovery()
    let saved = try store.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: nil)
    func canSignIn() -> Bool {
      InstancePolicy.evaluate(
        instance: saved, appVersion: "1.2.0", certificateChanged: store.isDistrusted(id: saved.id)
      ).canSignIn
    }
    #expect(canSignIn())
    store.distrust(id: saved.id)
    #expect(!canSignIn())
    // The user checked the new one, or the server answered with the trusted one again.
    try store.updatePinnedCertificate(nil, for: saved.id)
    #expect(canSignIn())
    store.distrust(id: saved.id)
    try store.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: nil)
    #expect(canSignIn())
  }

  @Test func staysOutOfTheOfficialServiceWhileTheServerInUseSaysSo() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = InstanceStore(file: dir.appending(path: "server-instances.json"), managedConfig: { nil })
    var discovery = Self.companyDiscovery()
    discovery.policyFlags = InstancePolicyFlags(disallowPersonalSpace: true)
    let origin = "https://yuyu.shanque.example"
    let saved = try store.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: nil, activate: true)
    #expect(!InstancePolicy.evaluate(instance: saved, appVersion: "1.2.0").allowsPersonalSpace)
    #expect(throws: InstanceStoreError.personalSpaceDisabled) {
      try store.select(id: ServerInstance.officialId)
    }
    #expect(store.activeInstance.id == saved.id)
    // Removing the server gives the device back.
    try store.removeCompany(id: saved.id)
    #expect(store.activeInstance.isOfficial)
  }

  /// What it says of itself is read again each minute.
  @Test func aServerThatWasAddedStaysACompanysWhateverItSaysLater() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = InstanceStore(file: dir.appending(path: "server-instances.json"), managedConfig: { nil })
    #expect(!store.activeInstance.isPrivate)
    let origin = "https://yuyu.shanque.example"
    var discovery = Self.companyDiscovery()
    try store.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: nil, activate: true)
    #expect(store.activeInstance.isPrivate)
    (discovery.mode, discovery.egress, discovery.recovery) = (.hosted, .hosted, .membersOnly)
    try store.upsertCompany(discovery: discovery, origin: origin, pinnedCertificate: nil)
    #expect(store.activeInstance.mode == .hosted && store.activeInstance.origin == origin)
    #expect(store.activeInstance.isPrivate)
  }

  @Test func revalidatesPersistedRegistryOnLoadAndSetsRestrictivePermissions() throws {
    let dir = try Self.tempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appending(path: "server-instances.json")

    // Persist a valid company server and verify file & private directory permissions (0600 / 0700).
    let store = InstanceStore(file: file, managedConfig: { nil })
    let valid = try store.upsertCompany(
      discovery: Self.companyDiscovery(),
      origin: "https://yuyu.shanque.example",
      pinnedCertificate: nil,
      activate: true)
    let filePerms = (try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber)?
      .intValue
    #expect(filePerms == 0o600)

    try valid.storageScope.ensurePrivateDirectories(base: dir)
    let root = try #require(valid.storageScope.instanceRootFolder(base: dir))
    let dirPerms = (try FileManager.default.attributesOfItem(atPath: root.path)[.posixPermissions] as? NSNumber)?
      .intValue
    #expect(dirPerms == 0o700)

    // Tamper with persisted JSON so oidc.start points to an external phishing URL -> must be dropped on reload,
    // and active selection MUST fail closed instead of silently switching back to official!
    let rawText = try String(contentsOf: file, encoding: .utf8)
    let tampered =
      rawText
      .replacingOccurrences(of: #"\/api\/auth\/oidc\/start"#, with: "https://evil.example/phish")
      .replacingOccurrences(of: "/api/auth/oidc/start", with: "https://evil.example/phish")
    #expect(tampered != rawText)
    try tampered.write(to: file, atomically: true, encoding: .utf8)

    let reloaded = InstanceStore(file: file, managedConfig: { nil })
    #expect(reloaded.companyInstances.isEmpty)
    #expect(reloaded.isRecoveryBlocked && !reloaded.knowsActiveInstance)
    #expect(!reloaded.activeInstance.isOfficial)
    #expect(reloaded.activeInstance.isPrivate)
    let recoveryPolicy = InstancePolicy.evaluate(instance: reloaded.activeInstance, appVersion: "1.2.0")
    #expect(!recoveryPolicy.allowsOfficialDomains)

    // Only explicit user selection restores the official hosted instance.
    let official = try reloaded.select(id: ServerInstance.officialId)
    #expect(official.isOfficial)
    #expect(!reloaded.isRecoveryBlocked && reloaded.knowsActiveInstance)
  }

  @Test func teamInstancesFeatureFlagDefaultsOff() {
    #expect(YuyuBrand.TEAM_INSTANCES == false)
  }
}

// MARK: - Policy Evaluation & Zero Official Egress Proof

@Suite struct InstancePolicyAndEgressTests {
  private static let companyOrigin = "https://yuyu.shanque.example"
  private static let companyUUID = "7f3a21c9-4e82-4b10-9c3d-0123456789ab"
  private static let now = Date(timeIntervalSince1970: 1_767_225_600)

  private static func companyInstance(
    minVersion: String = "1.0.0",
    modules: [String] = ["account"],
    policyExpiresAt: Date? = nil,
    policyFlags: InstancePolicyFlags? = nil,
    requiredCapabilities: [String] = []
  ) -> ServerInstance {
    ServerInstance(
      id: "company-\(companyUUID)",
      instanceId: companyUUID,
      origin: companyOrigin,
      mode: .selfHosted,
      name: "Shanque Intranet",
      egress: .internalOnly,
      recovery: .companyOptional,
      minimumClientVersion: minVersion,
      modules: modules,
      identityProviders: [
        InstanceIdentityProvider(type: "oidc", issuer: "https://login.shanque.example", start: "/api/auth/oidc/start")
      ],
      endpoints: InstanceEndpoints(account: companyOrigin),
      pinnedCertificate: nil,
      policyVersion: 1,
      policyExpiresAt: policyExpiresAt,
      policyFlags: policyFlags,
      requiredCapabilities: requiredCapabilities,
      addedAt: now)
  }

  @Test func enforcesVersionFloorExpiryCapabilitiesAndNeverWidensPrivateEgress() {
    // Even if a server advertises permissive flags, private/internal instances stay closed to official/public traffic.
    let permissiveFlags = InstancePolicyFlags(
      allowPublicEgress: true,
      allowPublicUpdates: true,
      allowOfficialMarketplace: true,
      allowOfficialRelay: true,
      allowPublicSharing: true,
      allowExternalAvatars: true,
      allowSiteIcons: true)
    let company = Self.companyInstance(policyFlags: permissiveFlags)
    let policy = InstancePolicy.evaluate(instance: company, appVersion: "1.2.0", at: Self.now)
    #expect(policy.canSignIn)
    #expect(!policy.allowsOfficialDomains)
    #expect(!policy.allowsOfficialRelay)
    #expect(!policy.allowsVendorPush)
    #expect(!policy.allowsPublicMarketplace)
    #expect(!policy.allowsExternalAvatars)
    #expect(!policy.allowsPublicSiteIcons)
    #expect(!policy.allowsPublicUpdates)
    #expect(!policy.allowsPublicLinks)
    #expect(!policy.allowsPublicSharing)
    #expect(!policy.allowsShortPairingCodes)
    #expect(!policy.allowsProblemReportUpload)
    #expect(!policy.allowsOfficialAuthFallback)

    // Minimum client version floor blocks sign-in.
    let floorPolicy = InstancePolicy.evaluate(
      instance: Self.companyInstance(minVersion: "2.0.0"), appVersion: "1.9.9", at: Self.now)
    #expect(!floorPolicy.canSignIn)
    #expect(floorPolicy.requiresUpgrade)
    #expect(floorPolicy.minimumClientVersionText == "2.0.0")

    // Expired policy blocks sign-in.
    let expiredPolicy = InstancePolicy.evaluate(
      instance: Self.companyInstance(policyExpiresAt: Self.now.addingTimeInterval(-1)),
      appVersion: "1.2.0", at: Self.now)
    #expect(!expiredPolicy.canSignIn)
    #expect(expiredPolicy.blockingReasons.contains(.policyExpired(Self.now.addingTimeInterval(-1))))

    // Unknown required capabilities fail closed.
    let unknownCapPolicy = InstancePolicy.evaluate(
      instance: Self.companyInstance(requiredCapabilities: ["account", "hardware-attestation-v9"]),
      appVersion: "1.2.0", at: Self.now)
    #expect(!unknownCapPolicy.canSignIn)
    #expect(unknownCapPolicy.blockingReasons.contains(.unsupportedCapabilities(["hardware-attestation-v9"])))

    // Changed certificate blocks operation until re-verified.
    let certChangedPolicy = InstancePolicy.evaluate(
      instance: company, appVersion: "1.2.0", certificateChanged: true, at: Self.now)
    #expect(!certChangedPolicy.canSignIn)
    #expect(certChangedPolicy.blockingReasons.contains(.certificateChanged))

    // Managed locked certificate blocks a saved company instance whose pin does not match.
    let lockedMDM = ManagedInstanceConfig(
      lockedOrigin: Self.companyOrigin,
      lockedCertificateSHA256: "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c",
      allowOfficial: false)
    let unpinnedPolicy = InstancePolicy.evaluate(
      instance: company, appVersion: "1.2.0", managed: lockedMDM, at: Self.now)
    #expect(!unpinnedPolicy.canSignIn)
    #expect(unpinnedPolicy.blockingReasons.contains(.certificateChanged))
  }

  @Test func blocksAllOfficialAndPublicRequestsUnderPrivateInstance() async throws {
    let company = Self.companyInstance()
    let policy = InstancePolicy.evaluate(instance: company, appVersion: "1.2.0", at: Self.now)
    let contacted = Mutex<[URL]>([])
    let guarded = InstanceEgressGuard.guardedFetch(instance: company, policy: { policy }) { request in
      if let url = request.url { contacted.withLock { $0.append(url) } }
      return (Data(), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }

    #expect(InstanceEgressGuard.isOfficialHost(YuyuBrand.host))
    #expect(InstanceEgressGuard.isOfficialHost("api.\(YuyuBrand.host)"))
    #expect(InstanceEgressGuard.isOfficialHost("yuyu-code-relay.anzhiyu.com"))
    #expect(InstanceEgressGuard.isOfficialHost("yuyu-code-push.anzhiyu.com"))
    #expect(InstanceEgressGuard.isOfficialHost("yuyu-code-download.anzhiyu.com"))
    #expect(InstanceEgressGuard.isOfficialHost("yuyu-code-app.anzhiyu.com"))
    #expect(InstanceEgressGuard.isOfficialHost("yuyu-code-connectors.anzhiyu.com"))
    #expect(!InstanceEgressGuard.isOfficialHost("yuyu.shanque.example"))

    let officialDecision = InstanceEgressGuard.evaluateAccountRequest(
      url: URL(string: "https://\(YuyuBrand.host)/api/v1/me")!, instance: company, policy: policy)
    #expect(officialDecision == .blocked(.officialDomainBlocked(host: YuyuBrand.host)))

    let forbiddenURLs = [
      "https://\(YuyuBrand.host)/api/v1/me",
      "https://yuyu-code-relay.anzhiyu.com/v1/ping",
      "https://yuyu-code-push.anzhiyu.com/v1/register",
      "https://yuyu-code-download.anzhiyu.com/releases/latest",
      "https://yuyu-code-app.anzhiyu.com/api/v1/me",
      "https://yuyu-code-connectors.anzhiyu.com/v1/list",
      "https://www.google.com/s2/favicons?domain=example.com",
      "https://gravatar.com/avatar/abc",
      "https://api.github.com/repos/yuyu-works/yuyu-code",
      "https://other.company.example/api/v1/me",
      "http://yuyu.shanque.example/api/v1/me",
    ].compactMap(URL.init(string:))

    for url in forbiddenURLs {
      await #expect(throws: InstanceEgressBlockedError.self) {
        _ = try await guarded(URLRequest(url: url))
      }
    }
    #expect(contacted.withLock { $0.isEmpty })

    // Policy-blocked instances fail closed on account requests as well.
    let blockedDecision = InstanceEgressGuard.evaluateAccountRequest(
      url: URL(string: "\(Self.companyOrigin)/api/v1/me")!,
      instance: company,
      policy: InstancePolicy.evaluate(instance: company, appVersion: "1.2.0", certificateChanged: true, at: Self.now))
    #expect(!blockedDecision.isAllowed)

    // Same-origin HTTPS to the selected company server is allowed.
    let okURL = URL(string: "\(Self.companyOrigin)/api/v1/me")!
    _ = try await guarded(URLRequest(url: okURL))
    #expect(contacted.withLock { $0 } == [okURL])

    // Every auxiliary public endpoint is blocked under a private instance.
    let auxiliaryCases: [(String, AuxiliaryRequestKind)] = [
      ("https://www.google.com/s2/favicons?domain=x", .siteIcon),
      ("https://yuyucode.com/marketplace/icon.png", .publicMarketplace),
      ("https://relay.yuyucode.com/v1/regions", .officialRelay),
      ("https://yuyucode.com/api/v1/push/register", .vendorPush),
      ("https://yuyucode.com/releases/latest", .publicUpdate),
      ("https://yuyucode.com/api/v1/pair/short", .shortPairingCode),
      ("https://yuyucode.com/api/v1/reports", .problemReport),
      ("https://github.com/yuyu-works/yuyu-code", .publicLink),
    ]
    for (raw, kind) in auxiliaryCases {
      let decision = InstanceEgressGuard.evaluateAuxiliaryRequest(
        url: URL(string: raw)!, kind: kind, instance: company, policy: policy)
      #expect(!decision.isAllowed)
    }

    // External and official avatars are blocked under a private instance.
    let officialAvatar = InstanceEgressGuard.evaluateAvatarRequest(
      url: URL(string: "https://yuyucode.com/api/v1/avatars/u.png")!, instance: company, policy: policy)
    let externalAvatar = InstanceEgressGuard.evaluateAvatarRequest(
      url: URL(string: "https://avatars.githubusercontent.com/u/1")!, instance: company, policy: policy)
    #expect(!officialAvatar.isAllowed)
    #expect(!externalAvatar.isAllowed)
  }

  @Test func asksBeforeALinkLeavesACompanyServer() throws {
    let company = Self.companyInstance()
    let policy = InstancePolicy.evaluate(instance: company, appVersion: "1.2.0", at: Self.now)
    let official = ServerInstance.official()
    let officialPolicy = InstancePolicy.evaluate(instance: official, appVersion: "1.2.0", at: Self.now)
    // A pull request, a task's deliverable, an MCP server's authorization page and Yuyu Code's own site.
    for raw in [
      "https://github.com/yuyu-works/yuyu-code/pull/1", "https://preview.example.com/report.html",
      "https://mcp.example.com/authorize?state=1", "\(YuyuBrand.site)/docs/", "http://yuyu.shanque.example/x",
    ] {
      let url = try #require(URL(string: raw))
      #expect(!InstanceEgressGuard.opensDirectly(url, instance: company, policy: policy), "\(raw)")
      #expect(InstanceEgressGuard.opensDirectly(url, instance: official, policy: officialPolicy), "\(raw)")
    }
    // The company's own pages, and what iOS opens itself.
    for raw in ["\(Self.companyOrigin)/admin", "app-settings:", "mailto:it@shanque.example"] {
      let url = try #require(URL(string: raw))
      #expect(InstanceEgressGuard.opensDirectly(url, instance: company, policy: policy), "\(raw)")
    }
  }

  @Test func dialsOnlyTheRelaysTheCompanyLists() throws {
    func dials(_ raw: String, _ flags: InstancePolicyFlags?, expired: Bool = false) throws -> Bool {
      let company = Self.companyInstance(policyExpiresAt: expired ? Self.now : nil, policyFlags: flags)
      return InstanceEgressGuard.evaluateAuxiliaryRequest(
        url: try #require(URL(string: raw)), kind: .ownRelay, instance: company,
        policy: InstancePolicy.evaluate(instance: company, appVersion: "1.2.0", at: Self.now)
      ).isAllowed
    }
    let listed = InstancePolicyFlags(allowedRelayOrigins: ["https://relay.shanque.example:8443"])
    #expect(try dials("https://relay.shanque.example:8443/v1/hosts", listed))
    #expect(try dials("wss://relay.shanque.example:8443/v1/join", listed))
    #expect(try !dials("wss://relay.shanque.example/v1/join", listed))
    #expect(try !dials("wss://relay.other.example/v1/join", listed))
    #expect(try !dials("wss://relay.shanque.example:8443/v1/join", InstancePolicyFlags(allowedRelayOrigins: [])))
    // Servers send no list yet, so a company's own relay keeps working without one.
    #expect(try dials("wss://relay.shanque.example/v1/join", nil))
    #expect(try !dials("wss://relay.\(YuyuBrand.host)/v1/join", nil))
    #expect(try !dials("wss://relay.shanque.example/v1/join", nil, expired: true))
  }

  /// A policy that runs out while the app is open stops everything but giving the session back.
  @Test func endsASessionAfterThePolicyExpired() async throws {
    let clock = Mutex(Self.now)
    let company = Self.companyInstance(policyExpiresAt: Self.now.addingTimeInterval(300))
    let sent = Mutex<[String]>([])
    func fetch(certificateChanged: Bool = false, managed: ManagedInstanceConfig? = nil) -> AccountService.Fetch {
      InstanceEgressGuard.guardedFetch(
        instance: company,
        policy: {
          InstancePolicy.evaluate(
            instance: company, appVersion: "1.2.0", managed: managed, certificateChanged: certificateChanged,
            at: clock.withLock { $0 })
        }
      ) { request in
        sent.withLock { $0.append(request.url!.path()) }
        return (Data(), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      }
    }
    let me = URLRequest(url: URL(string: "\(Self.companyOrigin)/api/v1/me")!)
    let revoke = URLRequest(url: URL(string: "\(Self.companyOrigin)/api/oauth/revoke")!)
    let open = fetch()
    _ = try await open(me)
    clock.withLock { $0 = Self.now.addingTimeInterval(301) }
    await #expect(throws: InstanceEgressBlockedError.self) { _ = try await open(me) }
    _ = try await open(revoke)
    #expect(sent.withLock { $0 } == ["/api/v1/me", "/api/oauth/revoke"])
    // Another server may be answering, or device management says not to talk to this one.
    let changed = fetch(certificateChanged: true)
    await #expect(throws: InstanceEgressBlockedError.self) { _ = try await changed(revoke) }
    let locked = fetch(managed: ManagedInstanceConfig(lockedOrigin: "https://other.example", allowOfficial: false))
    await #expect(throws: InstanceEgressBlockedError.self) { _ = try await locked(revoke) }
  }

  @Test func forgetsTheSignInBeforeTheServerHearsOfIt() async throws {
    let company = Self.companyInstance()
    let secrets = MemorySecrets()
    let store = AccountStore(store: secrets, scope: company.storageScope)
    try store.write(
      AccountStore.Stored(
        refreshToken: nil, accessToken: "yca_01", accessExpiresAt: Self.now.addingTimeInterval(600),
        instanceId: company.instanceId, origin: company.origin,
        account: SignedInAccount(
          profile: AccountProfile(id: "emp_42", email: "", name: "Lin Xiao", avatarURL: nil),
          subscription: "self-hosted", plan: nil, usage: nil)))
    let keptWhenAsked = Mutex<[Bool]>([])
    let account = YuyuAccount(
      service: AccountService(
        instance: company,
        fetch: { _ in
          let kept = try secrets.read(account: company.storageScope.keychainAccount) != nil
          keptWhenAsked.withLock { $0.append(kept) }
          throw URLError(.timedOut)
        }, now: { Self.now }),
      store: store,
      client: AccountClientInfo(name: "iPhone", os: "iOS 26.2", arch: "arm64", version: "1.2.0"),
      language: { "en" }, now: { Self.now })
    #expect(await account.status.account != nil)
    await account.signOut()
    #expect(keptWhenAsked.withLock { $0 } == [false])
    #expect(await account.status == .signedOut)
  }

  @Test func selfHostedOIDCSignInFlowEnforcesProtocolAndMakesZeroOfficialRequests() async throws {
    let company = Self.companyInstance()
    let policy = InstancePolicy.evaluate(instance: company, appVersion: "1.2.0", at: Self.now)
    let clock = Mutex<Date>(Self.now)
    let recordedRequests = Mutex<[URL]>([])
    let revokedTokens = Mutex<[String]>([])
    let issuedCodes = Mutex<[String: String]>([:])  // code -> challenge
    let meInstanceId = Mutex<String>(Self.companyUUID)
    let exchangeStatus = Mutex<Int>(200)
    let back = "\(AccountService.redirectURI)?iss=https%3A%2F%2Fyuyu.shanque.example"

    let rawFetch: AccountService.Fetch = { request in
      let url = request.url!
      recordedRequests.withLock { $0.append(url) }
      let form = Self.parseForm(request.httpBody)
      switch url.path() {
      case "/api/v1/instance":
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        return (
          InstanceDiscoveryTests.discoveryJSON(),
          HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        )

      case "/api/oauth/token":
        if exchangeStatus.withLock({ $0 }) == 426 {
          let body = #"{"error":"client_upgrade_required","minimumClientVersion":"2.0.0"}"#
          return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: 426, httpVersion: nil, headerFields: nil)!)
        }
        // Self-hosted must NEVER send a refresh_token grant!
        #expect(form["grant_type"] == "authorization_code")
        #expect(form["client_id"] == AccountService.clientId)
        let code = form["code"] ?? ""
        let expectedChallenge = issuedCodes.withLock { $0.removeValue(forKey: code) }
        let verifier = form["code_verifier"] ?? ""
        let computedChallenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        #expect(expectedChallenge == computedChallenge)
        // Return access-only token (no refresh_token), with expires_in > 900 to verify 15-min client cap.
        let body = #"{"access_token":"yca_shanque_01","token_type":"Bearer","expires_in":1800}"#
        return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)

      case "/api/v1/me":
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer yca_shanque_01")
        let id = meInstanceId.withLock { $0 }
        let body = #"{"instanceId":"\#(id)","account":{"id":"emp_42","instanceAdmin":true,"name":"Lin Xiao"}}"#
        return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)

      case "/api/oauth/revoke":
        #expect(form["token_type_hint"] == "access_token")
        if let token = form["token"] { revokedTokens.withLock { $0.append(token) } }
        return (Data(), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)

      default:
        return (Data(), HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!)
      }
    }

    let guardedFetch = InstanceEgressGuard.guardedFetch(instance: company, policy: { policy }, base: rawFetch)
    let service = AccountService(instance: company, fetch: guardedFetch, now: { clock.withLock { $0 } })
    let secrets = MemorySecrets()
    let companyStore = AccountStore(store: secrets, scope: company.storageScope)
    let officialStore = AccountStore(store: secrets, scope: ServerInstance.official().storageScope)
    let account = YuyuAccount(
      service: service,
      store: companyStore,
      client: AccountClientInfo(
        name: "iPhone", os: "iOS 26.2", arch: "arm64", version: "1.2.0", deviceId: "dev-1234567890abcdef"),
      policy: { policy },
      language: { "zh-CN" },
      now: { clock.withLock { $0 } })

    let signInResult = await account.signIn { startURL in
      #expect(CanonicalOrigin.isSameOrigin(startURL, as: Self.companyOrigin))
      #expect(startURL.path() == "/api/auth/oidc/start")
      let query = Self.parseQuery(startURL.query)
      #expect(query["client_id"] == AccountService.clientId)
      #expect(query["client_version"] == "1.2.0")
      #expect(query["redirect_uri"] == AccountService.redirectURI)
      #expect(query["code_challenge_method"] == "S256")
      let state = try #require(query["state"])
      #expect((16...64).contains(state.utf8.count))
      let code = "oidc-code-1"
      issuedCodes.withLock { $0[code] = query["code_challenge"] ?? "" }
      return URL(string: "\(back)&code=\(code)&state=\(state)")!
    }

    guard case .signedIn(let signedIn) = signInResult else {
      Issue.record("Expected signedIn, got \(signInResult)")
      return
    }
    #expect(signedIn.profile.id == "emp_42")
    #expect(signedIn.profile.name == "Lin Xiao")
    #expect(signedIn.instanceId == Self.companyUUID)
    #expect(signedIn.isInstanceAdmin)
    #expect(!signedIn.profile.displayName.contains("invalid"))

    // Verify AccountReading strips bidi/control chars and rejects email-shaped names before truncation.
    let longEmail = String(repeating: "a", count: 105) + "@shanque.example"
    let emailShapedJSON: JSONValue = [
      "instanceId": .string(Self.companyUUID),
      "account": ["id": "emp_43", "instanceAdmin": false, "name": .string(longEmail)],
    ]
    let emailReading = try #require(
      AccountReading(
        json: emailShapedJSON, base: URL(string: Self.companyOrigin)!, expectedInstanceId: Self.companyUUID))
    #expect(emailReading.account.profile.name == nil)

    let bidiJSON: JSONValue = [
      "instanceId": .string(Self.companyUUID),
      "account": ["id": "emp_44", "instanceAdmin": false, "name": "\u{202E}Lin Xiao\u{0007}"],
    ]
    let bidiReading = try #require(
      AccountReading(json: bidiJSON, base: URL(string: Self.companyOrigin)!, expectedInstanceId: Self.companyUUID))
    #expect(bidiReading.account.profile.name == "Lin Xiao")

    // Lifetime capped at 15 minutes even though server said 1800s.
    let expiresAt = await account.accessExpiresAt
    let remaining = try #require(expiresAt).timeIntervalSince(Self.now)
    #expect(remaining <= 900 && remaining > 0)

    // Official Keychain scope cannot see the company credential.
    #expect(try officialStore.read(now: Self.now) == nil)
    #expect(try companyStore.read(now: Self.now)?.accessToken == "yca_shanque_01")

    // Official relay & report upload are hard-blocked before any network call.
    let countBeforeBlocked = recordedRequests.withLock { $0.count }
    await #expect(throws: InstanceEgressBlockedError.self) {
      _ = try await account.relayToken()
    }
    await #expect(throws: InstanceEgressBlockedError.self) {
      _ = try await account.submitReport(
        bundle: Data("zip".utf8), description: "test", version: "1.2.0", platform: "ios")
    }
    #expect(recordedRequests.withLock { $0.count } == countBeforeBlocked)

    // Sign-out revokes the short-lived access token with token_type_hint=access_token.
    await account.signOut()
    #expect(revokedTokens.withLock { $0 } == ["yca_shanque_01"])
    #expect(try companyStore.read(now: Self.now) == nil)

    // Sign in again, then advance past 15-minute expiry -> check signs out cleanly with .expired (no refresh_token call).
    let again = await account.signIn { startURL in
      let query = Self.parseQuery(startURL.query)
      let code = "oidc-code-2"
      issuedCodes.withLock { $0[code] = query["code_challenge"] ?? "" }
      return URL(string: "\(back)&code=\(code)&state=\(query["state"] ?? "")")!
    }
    #expect(again.account != nil)
    let countBeforeExpiry = recordedRequests.withLock { $0.count }
    clock.withLock { $0 = Self.now.addingTimeInterval(16 * 60) }
    let expiredStatus = await account.check()
    #expect(expiredStatus == .signedOut(reason: .expired, failure: nil))
    #expect(recordedRequests.withLock { $0.count } == countBeforeExpiry)
    // Signing out of a sign-in that already ended forgets why it did.
    await account.signOut()
    #expect(await account.status == .signedOut)
    #expect(recordedRequests.withLock { $0.count } == countBeforeExpiry)

    // Mismatched instanceId in /api/v1/me is rejected and persists nothing.
    clock.withLock { $0 = Self.now }
    meInstanceId.withLock { $0 = "99999999-9999-4999-8999-999999999999" }
    let mismatchedResult = await account.signIn { startURL in
      let query = Self.parseQuery(startURL.query)
      let code = "oidc-code-mismatch"
      issuedCodes.withLock { $0[code] = query["code_challenge"] ?? "" }
      return URL(string: "\(back)&code=\(code)&state=\(query["state"] ?? "")")!
    }
    #expect(mismatchedResult.account == nil)
    #expect(try companyStore.read(now: Self.now) == nil)
    meInstanceId.withLock { $0 = Self.companyUUID }

    // Native OIDC error callbacks verify state and map fixed error codes cleanly.
    let notAllowedResult = await account.signIn { startURL in
      let query = Self.parseQuery(startURL.query)
      return URL(string: "\(back)&state=\(query["state"] ?? "")&error=group_not_allowed")!
    }
    #expect(notAllowedResult == .signedOut(reason: nil, failure: .notAllowed))

    let disabledResult = await account.signIn { startURL in
      let query = Self.parseQuery(startURL.query)
      return URL(string: "\(back)&state=\(query["state"] ?? "")&error=account_disabled")!
    }
    #expect(disabledResult == .signedOut(reason: nil, failure: .disabled))

    let providerResult = await account.signIn { startURL in
      let query = Self.parseQuery(startURL.query)
      return URL(string: "\(back)&state=\(query["state"] ?? "")&error=provider_failed")!
    }
    #expect(providerResult == .signedOut(reason: nil, failure: .providerFailed))

    // HTTP 426 upgrade required maps directly to .upgradeRequired.
    exchangeStatus.withLock { $0 = 426 }
    let upgradeResult = await account.signIn { startURL in
      let query = Self.parseQuery(startURL.query)
      let code = "oidc-code-3"
      issuedCodes.withLock { $0[code] = query["code_challenge"] ?? "" }
      return URL(string: "\(back)&code=\(code)&state=\(query["state"] ?? "")")!
    }
    #expect(upgradeResult == .signedOut(reason: nil, failure: .upgradeRequired))

    // Zero requests across the entire session touched any official or public domain.
    let allHosts = recordedRequests.withLock { $0.compactMap { $0.host?.lowercased() } }
    #expect(!allHosts.isEmpty)
    for host in allHosts {
      #expect(!InstanceEgressGuard.isOfficialHost(host))
      #expect(!InstanceEgressGuard.isPublicAuxiliaryHost(host))
      #expect(host == "yuyu.shanque.example")
    }
  }

  private static func parseQuery(_ query: String?) -> [String: String] {
    guard let query, !query.isEmpty else { return [:] }
    var out: [String: String] = [:]
    for pair in query.split(separator: "&") {
      let kv = pair.split(separator: "=", maxSplits: 1)
      let key = String(kv[0]).removingPercentEncoding ?? String(kv[0])
      let val =
        kv.count > 1
        ? (String(kv[1]).replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? String(kv[1])) : ""
      out[key] = val
    }
    return out
  }

  private static func parseForm(_ body: Data?) -> [String: String] {
    guard let body else { return [:] }
    return parseQuery(String(decoding: body, as: UTF8.self))
  }
}

// MARK: - Minimal ASN.1 DER X.509 v3 Builder for Tests

enum SyntheticX509 {
  static func makeDER(
    subjectCN: String,
    issuerCN: String,
    issuerO: String?,
    notBeforeUTC: String,
    notAfterUTC: String,
    dnsNames: [String],
    ipv4: [[UInt8]] = [],
    keySeed: UInt8
  ) -> Data {
    let version = tlv(0xa0, tlv(0x02, [0x02]))  // v3 (2)
    let serial = tlv(0x02, [0x01, keySeed])
    let sha256WithRSAOID: [UInt8] = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]
    let sigAlg = tlv(0x30, tlv(0x06, sha256WithRSAOID) + tlv(0x05, []))
    let issuer = buildName(cn: issuerCN, o: issuerO)
    let validity = tlv(0x30, tlv(0x17, Array(notBeforeUTC.utf8)) + tlv(0x17, Array(notAfterUTC.utf8)))
    let subject = buildName(cn: subjectCN, o: nil)
    // SubjectPublicKeyInfo: AlgorithmIdentifier + BIT STRING (distinct per keySeed)
    let pubKeyBytes = [UInt8](repeating: keySeed, count: 32)
    let spki = tlv(0x30, sigAlg + tlv(0x03, [0x00] + pubKeyBytes))

    var tbsBody = version + serial + sigAlg + issuer + validity + subject + spki
    if !dnsNames.isEmpty || !ipv4.isEmpty {
      var generalNames: [UInt8] = []
      for dns in dnsNames {
        generalNames += tlv(0x82, Array(dns.utf8))
      }
      for ip in ipv4 {
        generalNames += tlv(0x87, ip)
      }
      let sanOID: [UInt8] = [0x55, 0x1d, 0x11]
      let ext = tlv(0x30, tlv(0x06, sanOID) + tlv(0x04, tlv(0x30, generalNames)))
      let extensions = tlv(0xa3, tlv(0x30, ext))
      tbsBody += extensions
    }

    let tbs = tlv(0x30, tbsBody)
    let signature = tlv(0x03, [0x00, 0xde, 0xad, 0xbe, 0xef, keySeed])
    return Data(tlv(0x30, tbs + sigAlg + signature))
  }

  private static func buildName(cn: String, o: String?) -> [UInt8] {
    var rdns: [UInt8] = []
    if let o {
      let oAttr = tlv(0x30, tlv(0x06, [0x55, 0x04, 0x0a]) + tlv(0x0c, Array(o.utf8)))
      rdns += tlv(0x31, oAttr)
    }
    let cnAttr = tlv(0x30, tlv(0x06, [0x55, 0x04, 0x03]) + tlv(0x0c, Array(cn.utf8)))
    rdns += tlv(0x31, cnAttr)
    return tlv(0x30, rdns)
  }

  private static func tlv(_ tag: UInt8, _ content: [UInt8]) -> [UInt8] {
    var out = [tag]
    let len = content.count
    if len < 0x80 {
      out.append(UInt8(len))
    } else if len <= 0xff {
      out.append(0x81)
      out.append(UInt8(len))
    } else {
      out.append(0x82)
      out.append(UInt8((len >> 8) & 0xff))
      out.append(UInt8(len & 0xff))
    }
    out.append(contentsOf: content)
    return out
  }
}
