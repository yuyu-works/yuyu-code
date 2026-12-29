import Foundation

// MARK: - Policy Evaluation

public enum ClientVersionCheck: Equatable, Sendable {
  case compatible
  case upgradeRequired(current: SemanticVersion, minimum: SemanticVersion)
  case invalidVersion
}

public enum PolicyBlockReason: Equatable, Hashable, Sendable {
  case clientUpgradeRequired(current: String, minimum: String)
  case policyExpired(Date)
  case unsupportedCapabilities([String])
  case missingAccountModule
  case blockedByManagedPolicy
  case certificateChanged
}

/// Effective client-side policy derived from the active `ServerInstance`, optional local MDM lock,
/// app version, and certificate state.
///
/// Server flags can only narrow privileges; they never unlock official domains or public egress on a
/// self-hosted / internal-egress instance.
public struct InstancePolicy: Equatable, Sendable {
  /// Capabilities this client version can enforce when requested by `requiredCapabilities`.
  public static let supportedCapabilities: Set<String> = [
    "account",
    "oidc",
    "instance-discovery-v1",
    "cert-pinning",
    "internal-egress",
    "egress-internal",
    "disallow-personal-space",
    "min-client-version",
    "disable-public-updates",
    "disable-official-marketplace",
    "disable-official-relay",
    "disable-cloud-sync",
    "disable-public-sharing",
    "disable-external-avatars",
    "disable-site-icons",
    "disable-native-plugin-downloads",
  ]

  public var instanceId: String?
  public var mode: InstanceMode
  public var egress: InstanceEgress
  public var recovery: InstanceRecovery
  public var versionCheck: ClientVersionCheck
  public var blockingReasons: [PolicyBlockReason]

  /// Whether this device may go back to the official service and the user's own computers.
  public var allowsPersonalSpace: Bool

  // Enforced outbound / feature gates
  public var allowsOfficialDomains: Bool
  public var allowsOfficialRelay: Bool
  public var allowsVendorPush: Bool
  public var allowsPublicMarketplace: Bool
  public var allowsExternalAvatars: Bool
  public var allowsPublicSiteIcons: Bool
  public var allowsPublicLinks: Bool
  public var allowsPublicUpdates: Bool
  public var allowsPublicSharing: Bool
  public var allowsShortPairingCodes: Bool
  public var allowsProblemReportUpload: Bool
  public var allowsOfficialAuthFallback: Bool
  /// The only self-hosted relays this device may use, as canonical origins; nil without such a list.
  public var allowedRelayOrigins: [String]?
  /// Device management can narrow a company's list but cannot supply it for the server.
  public var hasServerRelayList: Bool

  /// With the public internet closed, the official service is out of reach without being blocked itself.
  public var canSignIn: Bool { blockingReasons.isEmpty && (egress != .hosted || allowsOfficialDomains) }

  public var requiresUpgrade: Bool {
    if case .upgradeRequired = versionCheck { return true }
    return false
  }

  public var minimumClientVersionText: String? {
    if case .upgradeRequired(_, let minimum) = versionCheck { return minimum.description }
    return nil
  }

  public static func evaluate(
    instance: ServerInstance,
    appVersion: String,
    managed: ManagedInstanceConfig? = nil,
    certificateChanged: Bool = false,
    at now: Date = .now
  ) -> InstancePolicy {
    var blocks: [PolicyBlockReason] = []

    if let managed, managed.isMalformed || !managed.allows(instance) {
      blocks.append(.blockedByManagedPolicy)
    }
    if let lockedCert = managed?.lockedCertificateSHA256, !instance.isOfficial {
      if instance.pinnedCertificate?.sha256Fingerprint.lowercased() != lockedCert.lowercased() {
        blocks.append(.certificateChanged)
      }
    }
    if certificateChanged && !blocks.contains(.certificateChanged) {
      blocks.append(.certificateChanged)
    }
    if !instance.modules.contains("account") {
      blocks.append(.missingAccountModule)
    }

    let versionCheck: ClientVersionCheck
    let effectiveMinVersionString: String = {
      guard let mdmMinRaw = managed?.minimumClientVersion,
        let mdmMin = SemanticVersion(strict: mdmMinRaw)
      else { return instance.minimumClientVersion }
      guard let instMin = SemanticVersion(strict: instance.minimumClientVersion) else { return mdmMin.description }
      return mdmMin > instMin ? mdmMin.description : instMin.description
    }()
    if let current = SemanticVersion.fromBundleVersion(appVersion),
      let minimum = SemanticVersion(strict: effectiveMinVersionString)
    {
      if current < minimum {
        versionCheck = .upgradeRequired(current: current, minimum: minimum)
        blocks.append(.clientUpgradeRequired(current: current.description, minimum: minimum.description))
      } else {
        versionCheck = .compatible
      }
    } else {
      versionCheck = .invalidVersion
      if instance.isPrivate {
        blocks.append(.clientUpgradeRequired(current: appVersion, minimum: effectiveMinVersionString))
      }
    }

    if let managedExpiresAt = managed?.expiresAt, managedExpiresAt <= now {
      blocks.append(.policyExpired(managedExpiresAt))
    }
    if let expiresAt = instance.policyExpiresAt, expiresAt <= now {
      blocks.append(.policyExpired(expiresAt))
    }

    let combinedCapabilities = Set(instance.requiredCapabilities + (managed?.requiredCapabilities ?? []))
    let unsupported = combinedCapabilities.filter { !Self.supportedCapabilities.contains($0) }.sorted()
    if !unsupported.isEmpty {
      blocks.append(.unsupportedCapabilities(unsupported))
    }

    // Hosted official mode starts open for official features; self-hosted / internal-egress starts fully closed.
    let baseOfficial = instance.isOfficial && instance.egress == .hosted
    let serverFlags = instance.policyFlags
    let mdmFlags = managed?.forcedPolicyFlags

    func narrow(_ base: Bool, _ server: Bool?, _ mdm: Bool?) -> Bool {
      base && (server ?? true) && (mdm ?? true)
    }

    let allowsOfficialDomains = narrow(
      baseOfficial && blocks.isEmpty, serverFlags?.allowPublicEgress, mdmFlags?.allowPublicEgress)
    let allowsOfficialRelay = narrow(
      allowsOfficialDomains, serverFlags?.allowOfficialRelay, mdmFlags?.allowOfficialRelay)
    let allowsVendorPush = narrow(allowsOfficialDomains, serverFlags?.allowOfficialRelay, mdmFlags?.allowOfficialRelay)
    let allowsPublicMarketplace = narrow(
      allowsOfficialDomains, serverFlags?.allowOfficialMarketplace, mdmFlags?.allowOfficialMarketplace)
    let allowsExternalAvatars = narrow(
      allowsOfficialDomains, serverFlags?.allowExternalAvatars, mdmFlags?.allowExternalAvatars)
    let allowsPublicSiteIcons = narrow(
      allowsOfficialDomains, serverFlags?.allowSiteIcons, mdmFlags?.allowSiteIcons)
    let allowsPublicUpdates = narrow(
      allowsOfficialDomains, serverFlags?.allowPublicUpdates, mdmFlags?.allowPublicUpdates)
    let allowsPublicSharing = narrow(
      allowsOfficialDomains, serverFlags?.allowPublicSharing, mdmFlags?.allowPublicSharing)
    // Listed twice, a relay has to be on both lists.
    let relayLists = [serverFlags?.allowedRelayOrigins, mdmFlags?.allowedRelayOrigins].compactMap(\.self)
    let allowedRelayOrigins = relayLists.first?.filter { origin in relayLists.allSatisfy { $0.contains(origin) } }

    return InstancePolicy(
      instanceId: instance.instanceId,
      mode: instance.mode,
      egress: instance.egress,
      recovery: instance.recovery,
      versionCheck: versionCheck,
      blockingReasons: blocks,
      allowsPersonalSpace: (managed?.allowOfficial ?? true) && serverFlags?.disallowPersonalSpace != true,
      allowsOfficialDomains: allowsOfficialDomains,
      allowsOfficialRelay: allowsOfficialRelay,
      allowsVendorPush: allowsVendorPush,
      allowsPublicMarketplace: allowsPublicMarketplace,
      allowsExternalAvatars: allowsExternalAvatars,
      allowsPublicSiteIcons: allowsPublicSiteIcons,
      allowsPublicLinks: allowsOfficialDomains,
      allowsPublicUpdates: allowsPublicUpdates,
      allowsPublicSharing: allowsPublicSharing,
      allowsShortPairingCodes: allowsOfficialDomains,
      allowsProblemReportUpload: allowsOfficialDomains,
      allowsOfficialAuthFallback: allowsOfficialDomains,
      allowedRelayOrigins: allowedRelayOrigins,
      hasServerRelayList: serverFlags?.allowedRelayOrigins != nil)
  }
}

// MARK: - Egress Guard

public enum EgressBlockReason: Equatable, Sendable {
  case officialDomainBlocked(host: String)
  case publicInternetBlocked(host: String)
  case crossOriginBlocked(expectedOrigin: String, actualOrigin: String)
  case insecureScheme
  case policyBlocked([PolicyBlockReason])
  /// A relay the company's list leaves out.
  case relayNotListed(host: String)
}

public enum EgressDecision: Equatable, Sendable {
  case allowed
  case blocked(EgressBlockReason)

  public var isAllowed: Bool {
    if case .allowed = self { return true }
    return false
  }
}

/// Error thrown when an outbound request violates the active instance's egress policy.
public struct InstanceEgressBlockedError: Error, Equatable, Sendable, LocalizedError {
  public var reason: EgressBlockReason
  public var url: URL

  public init(reason: EgressBlockReason, url: URL) {
    self.reason = reason
    self.url = url
  }

  public var errorDescription: String? {
    switch reason {
    case .officialDomainBlocked(let host):
      "Blocked request to official domain \(host) while using a private server."
    case .publicInternetBlocked(let host):
      "Blocked request to public host \(host) under internal-only server policy."
    case .crossOriginBlocked:
      "Blocked cross-origin request outside the selected server."
    case .insecureScheme:
      "Blocked non-HTTPS request."
    case .policyBlocked:
      "Blocked by server policy."
    case .relayNotListed(let host):
      "Blocked relay \(host), which is not on the company's list."
    }
  }
}

/// Enforces that private / internal-egress instances never contact official domains or public services.
public enum InstanceEgressGuard {
  /// Official project hosts that must never be contacted in private mode.
  public static let officialHosts: Set<String> = Set(
    YuyuBrand.serviceDomains.map { $0.lowercased() }
  )

  public static let publicAuxiliaryHosts: Set<String> = [
    "www.google.com",
    "google.com",
    "googleusercontent.com",
    "gravatar.com",
    "github.com",
    "api.github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
    "avatars.githubusercontent.com",
  ]

  /// True when `host` is an official service domain (exact or subdomain).
  public static func isOfficialHost(_ rawHost: String) -> Bool {
    let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
    return officialHosts.contains { domain in
      host == domain || host.hasSuffix(".\(domain)")
    }
  }

  /// True when `host` is a known public third-party host (favicons, GitHub, etc.).
  public static func isPublicAuxiliaryHost(_ rawHost: String) -> Bool {
    let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
    return publicAuxiliaryHosts.contains { domain in
      host == domain || host.hasSuffix(".\(domain)")
    }
  }

  /// Validates an account / instance API request (`GET /api/v1/instance`, OAuth token/revoke, `/api/v1/me`, etc.).
  /// Requests must stay strictly same-origin with `instance.origin`, and private instances can never reach
  /// official or public domains.
  public static func evaluateAccountRequest(
    url: URL,
    instance: ServerInstance,
    policy: InstancePolicy,
    allowLoopbackHTTP: Bool = false
  ) -> EgressDecision {
    guard let host = url.host?.lowercased(), !host.isEmpty else {
      return .blocked(.insecureScheme)
    }
    guard let actualOrigin = CanonicalOrigin.origin(of: url, allowLoopbackHTTP: allowLoopbackHTTP) else {
      return .blocked(.insecureScheme)
    }
    let revokes = url.path() == instance.endpoints.revoke
    if policy.blockingReasons.contains(where: {
      switch $0 {
      case .blockedByManagedPolicy, .certificateChanged: true
      // The server still has to hear of a sign-out, or the session lives on there.
      case .policyExpired: !revokes
      default: false
      }
    }) {
      return .blocked(.policyBlocked(policy.blockingReasons))
    }
    if !policy.allowsOfficialDomains {
      if isOfficialHost(host) {
        return .blocked(.officialDomainBlocked(host: host))
      }
      if isPublicAuxiliaryHost(host) {
        return .blocked(.publicInternetBlocked(host: host))
      }
    }
    guard actualOrigin == instance.origin else {
      return .blocked(.crossOriginBlocked(expectedOrigin: instance.origin, actualOrigin: actualOrigin))
    }
    return .allowed
  }

  /// Validates whether an avatar image URL may be fetched under the active instance policy.
  /// On private instances, blocks all official and external avatar URLs (only same-origin if explicitly allowed).
  public static func evaluateAvatarRequest(
    url: URL,
    instance: ServerInstance,
    policy: InstancePolicy,
    allowLoopbackHTTP: Bool = false
  ) -> EgressDecision {
    guard let host = url.host?.lowercased(), !host.isEmpty else {
      return .blocked(.insecureScheme)
    }
    if !policy.allowsOfficialDomains {
      if isOfficialHost(host) {
        return .blocked(.officialDomainBlocked(host: host))
      }
      if !policy.allowsExternalAvatars {
        return .blocked(.publicInternetBlocked(host: host))
      }
      guard CanonicalOrigin.isSameOrigin(url, as: instance.origin, allowLoopbackHTTP: allowLoopbackHTTP) else {
        let actual = CanonicalOrigin.origin(of: url, allowLoopbackHTTP: allowLoopbackHTTP) ?? host
        return .blocked(.crossOriginBlocked(expectedOrigin: instance.origin, actualOrigin: actual))
      }
    }
    return .allowed
  }

  /// Validates auxiliary public requests (site favicons, public market remote icons, GitHub links,
  /// official short pairing codes, official problem reports, official update checks).
  public static func evaluateAuxiliaryRequest(
    url: URL,
    kind: AuxiliaryRequestKind,
    instance: ServerInstance,
    policy: InstancePolicy,
    signedIn: Bool = true
  ) -> EgressDecision {
    let host = url.host?.lowercased() ?? ""
    if !policy.allowsOfficialDomains && isOfficialHost(host) {
      return .blocked(.officialDomainBlocked(host: host))
    }
    switch kind {
    case .siteIcon:
      return policy.allowsPublicSiteIcons ? .allowed : .blocked(.publicInternetBlocked(host: host))
    case .publicMarketplace:
      return policy.allowsPublicMarketplace ? .allowed : .blocked(.publicInternetBlocked(host: host))
    case .officialRelay:
      return policy.allowsOfficialRelay ? .allowed : .blocked(.officialDomainBlocked(host: host))
    case .vendorPush:
      return policy.allowsVendorPush ? .allowed : .blocked(.officialDomainBlocked(host: host))
    case .publicUpdate:
      return policy.allowsPublicUpdates ? .allowed : .blocked(.publicInternetBlocked(host: host))
    case .shortPairingCode:
      return policy.allowsShortPairingCodes ? .allowed : .blocked(.officialDomainBlocked(host: host))
    case .problemReport:
      return policy.allowsProblemReportUpload ? .allowed : .blocked(.officialDomainBlocked(host: host))
    case .publicLink:
      return policy.allowsPublicLinks ? .allowed : .blocked(.publicInternetBlocked(host: host))
    case .ownRelay:
      guard policy.blockingReasons.isEmpty else { return .blocked(.policyBlocked(policy.blockingReasons)) }
      if instance.isPrivate && isPublicAuxiliaryHost(host) { return .blocked(.publicInternetBlocked(host: host)) }
      // A list names the relays the company runs; the official ones have a switch of their own.
      if isOfficialHost(host) {
        return policy.allowsOfficialRelay ? .allowed : .blocked(.officialDomainBlocked(host: host))
      }
      // A company account needs an explicit origin. Personal and account-free pairing
      // keep their existing rules, including any limits from device management.
      if instance.isPrivate && signedIn && !policy.hasServerRelayList {
        return .blocked(.relayNotListed(host: host))
      }
      if let listed = policy.allowedRelayOrigins {
        guard let origin = relayOrigin(of: url), listed.contains(origin) else {
          return .blocked(.relayNotListed(host: host))
        }
      }
      return .allowed
    }
  }

  /// Discovery and previously paired computers share this check. Read the account at the
  /// request itself, since the screens can still be catching up with a new sign-in.
  public static func relayCheck(
    instance: ServerInstance,
    policy: @escaping @Sendable () -> InstancePolicy,
    account: @escaping @Sendable () -> PairingAccount
  ) -> @Sendable (URL) throws -> Void {
    { url in
      if case .blocked(let reason) = evaluateAuxiliaryRequest(
        url: url, kind: .ownRelay, instance: instance, policy: policy(), signedIn: account().id != nil)
      {
        throw InstanceEgressBlockedError(reason: reason, url: url)
      }
    }
  }

  /// A relay is dialed over `wss` and asked for its computers over `https`, both at one origin.
  private static func relayOrigin(of url: URL) -> String? {
    var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    if parts?.scheme?.lowercased() == "wss" { parts?.scheme = "https" }
    return parts?.url.flatMap { CanonicalOrigin.origin(of: $0) }
  }

  /// Whether a link tapped anywhere in the app may leave it without asking: any the policy lets out, the
  /// company's own pages, and what iOS handles itself, such as this app's settings, a mail or its update.
  public static func opensDirectly(_ url: URL, instance: ServerInstance, policy: InstancePolicy) -> Bool {
    if policy.allowsPublicLinks || CanonicalOrigin.isSameOrigin(url, as: instance.origin) { return true }
    return ["app-settings", "itms-apps", "itms-beta", "mailto", "sms", "tel"].contains(url.scheme?.lowercased() ?? "")
  }

  /// Wraps an `AccountService.Fetch` closure so any request violating the active instance's
  /// same-origin or private-egress policy fails immediately before touching the network.
  /// - Parameter policy: read for each request, since a policy can expire while the app runs.
  public static func guardedFetch(
    instance: ServerInstance,
    policy: @escaping @Sendable () -> InstancePolicy,
    allowLoopbackHTTP: Bool = false,
    base: @escaping AccountService.Fetch
  ) -> AccountService.Fetch {
    { request in
      guard let url = request.url else {
        throw URLError(.badURL)
      }
      switch evaluateAccountRequest(
        url: url, instance: instance, policy: policy(), allowLoopbackHTTP: allowLoopbackHTTP)
      {
      case .allowed:
        return try await base(request)
      case .blocked(let reason):
        throw InstanceEgressBlockedError(reason: reason, url: url)
      }
    }
  }
}

public enum AuxiliaryRequestKind: Hashable, Sendable {
  case siteIcon
  case publicMarketplace
  case officialRelay
  case vendorPush
  case publicUpdate
  case shortPairingCode
  case problemReport
  case publicLink
  /// A relay the user or the company runs, found by its own address and key.
  case ownRelay
}
