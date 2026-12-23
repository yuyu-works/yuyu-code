import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Managed settings an administrator can get wrong. Each has to lock the app: a limit it cannot read
/// must never pass for no limit.
enum UnreadableSettings: String, CaseIterable, Sendable {
  // Limits without the versions every document needs.
  case onlyPublicEgressOff, onlyOfficialRelayOff, onlyPublicUpdatesOff, noPolicyVersion
  case laterSchema, booleanSchema, zeroPolicyVersion
  // Values of another type.
  case textForBoolean, numberForBoolean, textForList, numberInList, dateForExpiry, lockWithTextForList
  // Locks nothing can match.
  case plainHTTPLock, shortFingerprint, unknownInstanceId
  // Not settings at all.
  case list, text

  private static func versioned(_ values: [String: Any]) -> [String: Any] {
    values.merging(["schemaVersion": 1, "policyVersion": 1]) { own, _ in own }
  }

  private var value: Any {
    switch self {
    case .onlyPublicEgressOff: ["allowPublicEgress": false]
    case .onlyOfficialRelayOff: ["allowOfficialRelay": false]
    case .onlyPublicUpdatesOff: ["allowPublicUpdates": false]
    case .noPolicyVersion: ["schemaVersion": 1, "allowOfficialRelay": false] as [String: Any]
    case .laterSchema: Self.versioned(["schemaVersion": 99])
    case .booleanSchema: Self.versioned(["schemaVersion": true])
    case .zeroPolicyVersion: Self.versioned(["policyVersion": 0])
    case .textForBoolean: Self.versioned(["disallowPersonalSpace": "true"])
    case .numberForBoolean: Self.versioned(["allowPublicEgress": 0])
    case .textForList: Self.versioned(["requiredCapabilities": "x"])
    case .numberInList: Self.versioned(["requiredCapabilities": ["cert-pinning", 1]])
    case .dateForExpiry: Self.versioned(["expiresAt": Date(timeIntervalSince1970: 4_000_000_000)])
    case .lockWithTextForList:
      Self.versioned(["lockedInstanceOrigin": "https://yuyu.shanque.example", "requiredCapabilities": "x"])
    case .plainHTTPLock: Self.versioned(["lockedInstanceOrigin": "http://yuyu.shanque.example"])
    case .shortFingerprint: Self.versioned(["lockedCertificateSha256": "abcd"])
    case .unknownInstanceId: Self.versioned(["lockedInstanceId": "shanque"])
    case .list: ["https://yuyu.shanque.example"]
    case .text: "https://yuyu.shanque.example"
    }
  }

  /// The settings as `UserDefaults` hands them over: property list objects, not Swift values.
  func delivered() throws -> Any { try UnreadableSettings.delivered(value) }

  static func delivered(_ value: Any) throws -> Any {
    let data = try PropertyListSerialization.data(fromPropertyList: value, format: .binary, options: 0)
    return try PropertyListSerialization.propertyList(from: data, format: nil)
  }

  static func read(_ values: [String: Any]) throws -> ManagedInstanceConfig {
    try #require(ManagedInstanceConfig(managedValue: try delivered(versioned(values))))
  }
}

private let company = InstanceDiscovery(
  instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab", mode: .selfHosted, name: "Shanque",
  identityProviders: [
    InstanceIdentityProvider(type: "oidc", issuer: "https://login.shanque.example", start: "/api/auth/oidc/start")
  ],
  endpoints: InstanceEndpoints(account: companyOrigin),
  minimumClientVersion: SemanticVersion(major: 1, minor: 0, patch: 0), modules: ["account"],
  egress: .internalOnly, recovery: .companyOptional)
private let companyOrigin = "https://yuyu.shanque.example"
private let now = Date(timeIntervalSince1970: 1_767_225_600)

private func evaluate(_ instance: ServerInstance, _ managed: ManagedInstanceConfig?) -> InstancePolicy {
  InstancePolicy.evaluate(instance: instance, appVersion: "1.2.0", managed: managed, at: now)
}

@Suite struct ManagedSettingsTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: "yuyu-managed-\(UUID().uuidString)")
  private var file: URL { folder.appending(path: "server-instances.json") }

  @Test(arguments: UnreadableSettings.allCases)
  func locksEverythingWhenSettingsCannotBeRead(_ settings: UnreadableSettings) throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let managed = try #require(ManagedInstanceConfig(managedValue: try settings.delivered()))
    #expect(managed.isMalformed)

    // A company server added before the settings arrived is closed too.
    let saved = try InstanceStore(file: file, managedConfig: { nil })
      .upsertCompany(discovery: company, origin: companyOrigin, pinnedCertificate: nil, activate: true)
    let store = InstanceStore(file: file, managedConfig: { managed })
    #expect(store.instances.isEmpty && !store.knowsActiveInstance)
    #expect(throws: InstanceStoreError.blockedByManagedPolicy) { try store.select(id: ServerInstance.officialId) }
    #expect(throws: InstanceStoreError.blockedByManagedPolicy) { try store.select(id: saved.id) }
    #expect(throws: InstanceStoreError.blockedByManagedPolicy) {
      try store.upsertCompany(discovery: company, origin: companyOrigin, pinnedCertificate: nil)
    }
    for instance in [ServerInstance.official(), saved, store.activeInstance] {
      let policy = evaluate(instance, managed)
      #expect(!policy.canSignIn)
      #expect(!policy.allowsOfficialDomains)
      #expect(!policy.allowsPersonalSpace)
    }
  }

  @Test func takesNoSettingsForAnUnmanagedDevice() throws {
    #expect(ManagedInstanceConfig(managedValue: nil) == nil)
    #expect(ManagedInstanceConfig(managedValue: try UnreadableSettings.delivered([String: Any]())) == nil)
    let open = evaluate(.official(), nil)
    #expect(open.canSignIn && open.allowsOfficialDomains && open.allowsPersonalSpace && open.allowsPublicSharing)
  }

  @Test func closesTheOfficialServiceWithPublicEgress() throws {
    let managed = try UnreadableSettings.read(["allowPublicEgress": false, "allowOfficialRelay": true])
    #expect(!managed.isMalformed)
    let official = evaluate(.official(), managed)
    #expect(!official.canSignIn)
    #expect(!official.allowsOfficialDomains && !official.allowsOfficialRelay && !official.allowsVendorPush)
    #expect(!official.allowsPublicLinks && !official.allowsPublicUpdates && !official.allowsPublicSharing)
    // A company server is not on the public internet.
    let server = ServerInstance.company(from: company, origin: companyOrigin, pinnedCertificate: nil)
    #expect(evaluate(server, managed).canSignIn)
  }

  @Test func closesOnlyWhatASettingNames() throws {
    let relay = evaluate(.official(), try UnreadableSettings.read(["allowOfficialRelay": false]))
    #expect(relay.canSignIn && relay.allowsPublicLinks && relay.allowsPublicUpdates)
    #expect(!relay.allowsOfficialRelay && !relay.allowsVendorPush)
    let updates = evaluate(.official(), try UnreadableSettings.read(["allowPublicUpdates": false]))
    #expect(updates.allowsOfficialRelay && !updates.allowsPublicUpdates)
    let sharing = evaluate(.official(), try UnreadableSettings.read(["allowPublicSharing": false]))
    #expect(sharing.allowsOfficialRelay && !sharing.allowsPublicSharing)
  }

  /// `requiredCapabilities` is how later limits arrive, so not knowing one closes everything.
  @Test(
    arguments: [
      ["requiredCapabilities": ["lock-screen-v9"]], ["expiresAt": "2025-12-31T23:59:59Z"],
      ["expiresAt": "2025-12-31"], ["minimumClientVersion": "9.0.0"],
    ] as [[String: any Sendable]])
  func closesTheOfficialServiceUnderSettingsItCannotMeet(_ settings: [String: any Sendable]) throws {
    let managed = try UnreadableSettings.read(settings)
    #expect(!managed.isMalformed)
    let official = evaluate(.official(), managed)
    #expect(!official.canSignIn)
    #expect(!official.allowsOfficialDomains && !official.allowsOfficialRelay)
  }

  @Test func locksToTheNamedServer() throws {
    // A bare host name counts as https, as in every client.
    let managed = try UnreadableSettings.read([
      "lockedInstanceOrigin": "yuyu.shanque.example", "lockedInstanceId": "7F3A21C9-4E82-4B10-9C3D-0123456789AB",
      "lockedInstanceName": "Shanque", "expiresAt": "2027-01-01T00:00:00.000+08:00",
      "requiredCapabilities": ["cert-pinning", "disallow-personal-space"],
    ])
    #expect(!managed.isMalformed && !managed.allowOfficial)
    #expect(managed.lockedOrigin == companyOrigin && managed.lockedName == "Shanque")
    let server = ServerInstance.company(from: company, origin: companyOrigin, pinnedCertificate: nil)
    #expect(evaluate(server, managed).canSignIn)
    #expect(!evaluate(.official(), managed).canSignIn)
    var other = server
    other.instanceId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    #expect(!evaluate(other, managed).canSignIn)
  }

  @Test func followsSettingsThatChangeWhileTheAppRuns() throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let locked = try UnreadableSettings.read(["lockedInstanceOrigin": companyOrigin])
    let settings = Mutex<ManagedInstanceConfig?>(nil)
    let store = InstanceStore(file: file, managedConfig: { settings.withLock { $0 } })
    #expect(store.activeInstance.isOfficial)
    #expect(!store.reloadManagedConfig())
    settings.withLock { $0 = locked }
    #expect(store.reloadManagedConfig())
    #expect(store.managedConfig == locked)
    #expect(!store.activeInstance.isOfficial)
  }
}

@Suite struct ServerPolicyTests {
  private static func discovery(policy: String) -> Data {
    Data(
      """
      {
        "schemaVersion": 1, "instanceId": "7f3a21c9-4e82-4b10-9c3d-0123456789ab", "mode": "self-hosted",
        "name": "Shanque", "minimumClientVersion": "1.0.0", "modules": ["account"], "egress": "internal",
        "recovery": "company-optional", "policy": \(policy),
        "identityProviders": [
          {"type": "oidc", "issuer": "https://login.shanque.example", "start": "/api/auth/oidc/start"}
        ],
        "endpoints": {
          "account": "\(companyOrigin)", "token": "/api/oauth/token", "revoke": "/api/oauth/revoke", "me": "/api/v1/me"
        }
      }
      """.utf8)
  }

  @Test(arguments: [
    "null", "[]", "{}", #"{"policyVersion": true}"#, #"{"policyVersion": 1.5}"#,
    #"{"policyVersion": 1, "allowOfficialRelay": "false"}"#, #"{"policyVersion": 1, "disallowPersonalSpace": 1}"#,
    #"{"policyVersion": 1, "allowPublicSharing": null}"#, #"{"policyVersion": 1, "requiredCapabilities": "x"}"#,
    #"{"policyVersion": 1, "requiredCapabilities": [""]}"#, #"{"policyVersion": 1, "expiresAt": 1893456000}"#,
    #"{"policyVersion": 1, "expiresAt": "soon"}"#, #"{"policyVersion": 1, "minimumClientVersion": "2.0"}"#,
    #"{"policyVersion": 1, "allowedGitHosts": "git.shanque.example"}"#,
    #"{"policyVersion": 1, "allowedRelayOrigins": "https://relay.shanque.example"}"#,
    #"{"policyVersion": 1, "allowedRelayOrigins": ["http://relay.shanque.example"]}"#,
    #"{"policyVersion": 1, "retentionDays": {"tasks": 0, "audit": 30}}"#,
  ])
  func refusesAServerWhosePolicyCannotBeRead(_ policy: String) {
    #expect(throws: InstanceDiscoveryError.invalidJSON) {
      try InstanceDiscovery.parse(data: Self.discovery(policy: policy), expectedOrigin: companyOrigin)
    }
  }

  @Test func readsEveryLimitItEnforces() throws {
    let parsed = try InstanceDiscovery.parse(
      data: Self.discovery(
        policy: """
          {
            "policyVersion": 4, "expiresAt": "2028-01-01T00:00:00Z", "minimumClientVersion": "1.2.0",
            "disallowPersonalSpace": true, "allowPublicSharing": false, "requiredCapabilities": ["cert-pinning"],
            "allowedRelayOrigins": ["HTTPS://Relay.Shanque.Example:443/"], "allowedGitHosts": ["git.shanque.example"],
            "retentionDays": {"tasks": 30, "audit": 365}, "aLaterField": {"kept": "out"}
          }
          """), expectedOrigin: companyOrigin)
    #expect(parsed.policyVersion == 4)
    #expect(parsed.minimumClientVersion == SemanticVersion(major: 1, minor: 2, patch: 0))
    #expect(parsed.requiredCapabilities == ["cert-pinning"])
    #expect(parsed.policyFlags?.disallowPersonalSpace == true)
    #expect(parsed.policyFlags?.allowPublicSharing == false)
    #expect(parsed.policyFlags?.allowedRelayOrigins == ["https://relay.shanque.example"])
  }
}
