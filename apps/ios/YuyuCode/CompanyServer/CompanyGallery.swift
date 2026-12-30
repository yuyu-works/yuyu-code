#if DEBUG
  import CryptoKit
  import Foundation
  import SwiftUI
  import YuyuKit

  // The pages of a made-up company server, for what a test server cannot make at once: a Debug build launched with
  // `-KettuGallery you` opens the one `-KettuGalleryPage` names. `add-` pages add the server, `company-` pages use
  // it, and one ending in a trouble's name shows that trouble: `company-down` is Home, `servers-down` the servers
  // page, `state-down` the server's own page, and `add-down` a try to add it. `company-soon` is Home in the last hour
  // of a sign-in, and `company-refused` once it could not be renewed.
  extension YouGallery {
    private static let origin = "https://yuyu.shanque.example"
    private static let host = "yuyu.shanque.example"
    private static let trustedHex = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c"
    private static let newHex = "b1d40e979f21c8a01c7a08f27b9d63f14a9072ee91bd47f2b06a29e4c87b2d4e"

    private static var company: String {
      Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true ? "山雀内网" : "Shanque"
    }

    /// What a saved server answers with in the gallery, for the page that asks again.
    static func certificate(of server: ServerInstance?) -> X509CertificateInfo? {
      server?.origin == origin ? certificate() : nil
    }

    private static func certificate(_ hex: String = trustedHex, issuer: String = "Shanque Internal Root CA")
      -> X509CertificateInfo
    {
      let calendar = Calendar(identifier: .gregorian)
      return X509CertificateInfo(
        sha256Fingerprint: hex, spkiPin: "sample-spki-\(hex.prefix(12))", subjectCommonName: host,
        subjectSummary: host, issuerCommonName: issuer, issuerSummary: issuer,
        notBefore: calendar.date(from: DateComponents(year: 2025, month: 12, day: 1)),
        notAfter: calendar.date(from: DateComponents(year: 2027, month: 11, day: 30)), dnsNames: [host],
        ipAddresses: [], isSelfSigned: true)
    }

    private static var pin: PinnedCertificate? {
      certificate().pinned(forOrigin: origin, host: host, trustedAt: .now.addingTimeInterval(-86 * 86_400))
    }

    private static func discovery(recovery: InstanceRecovery = .companyOptional) -> InstanceDiscovery {
      InstanceDiscovery(
        schemaVersion: 1, instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab", mode: .selfHosted, name: company,
        identityProviders: [
          InstanceIdentityProvider(
            type: "oidc", issuer: "https://login.shanque.example", start: "/api/auth/oidc/start")
        ], endpoints: InstanceEndpoints(account: origin),
        minimumClientVersion: SemanticVersion(major: 0, minor: 0, patch: 1), modules: ["account"],
        egress: .internalOnly, recovery: recovery)
    }

    static var server: ServerInstance {
      var server = ServerInstance.company(from: discovery(), origin: origin, pinnedCertificate: pin)
      server.lastVerifiedAt = .now.addingTimeInterval(-3 * 3600)
      return server
    }

    private static var troubles: [String: CompanyTrouble] {
      [
        "down": .unreachable, "retry": .unreachable, "offline": .offline, "error": .serverError,
        "refused": .serverError,
        "signedout": .signedOut, "expired": .expired, "off": .disabled, "safety": .signedOutForSafety,
        "elsewhere": .signedOutElsewhere, "admin": .signedOutByAdmin, "noaccess": .noAccess,
        "unconfirmed": .unconfirmed,
        "changed": .certificateChanged(previous: pin, presented: certificate(newHex, issuer: "Unknown CA")),
        "check": .certificateChanged(previous: nil, presented: certificate()),
        "install": .certificateNotInstalled(certificate()),
        "ended": .certificateRejected(.expired(.now.addingTimeInterval(-2 * 86_400)), certificate()),
        "otherhost": .certificateRejected(
          .hostnameMismatch(expectedHost: host, presentedNames: ["wiki.shanque.example"]), certificate()),
        "replaced": .replaced, "update": .updateRequired(minimum: "0.0.30"), "feature": .missingFeature,
        "outdated": .settingsOutdated(code: "policy_expired"), "setup": .signIn(.notAllowed),
        "service": .signIn(.providerFailed), "again": .signIn(.wrongServer), "lost": .lost,
        "managed": .managedUnreadable,
      ]
    }

    /// Two computers as they were left on the official service.
    static var ownComputers: [KnownHost] {
      [("MacBook Pro", "darwin"), ("build-box", "linux")].map { name, platform in
        KnownHost(
          name: name, publicKey: Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation, addresses: [],
          platform: platform)
      }
    }

    /// Opens one of these pages; false for a name that is not here.
    static func stageCompany(_ app: AppModel, page: String) -> Bool {
      let parts = page.split(separator: "-", maxSplits: 1).map(String.init)
      let state = parts.count > 1 ? parts[1] : ""
      guard let kind = parts.first, ["team", "add", "company", "servers", "state"].contains(kind) else { return false }
      let official = kind == "team" || kind == "add"
      app.stageGalleryInstances(
        [.official(), server], activeId: official ? ServerInstance.officialId : server.id, ownComputers: ownComputers)
      app.teams.stage([])
      if kind == "add" {
        stageAdding(app, state)
      } else if !official {
        let trouble = troubles[state]
        app.account.showGallery(
          name == "you" ? account(on: server) : nil, clients: [],
          renewal: SignInRenewal(
            trouble: state == "refused" ? .serverError : nil,
            endsSoon: state == "soon" ? .now.addingTimeInterval(40 * 60) : nil))
        app.companyWatch.stage(
          trouble, answered: state != "loading" && state != "slow", slow: state == "slow", asked: state == "retry")
      }
      switch (kind, state) {
      case ("team", "you"), ("company", "you"): app.open(.settings)
      case ("company", "account"):
        app.open(.settings)
        app.open(.you(.account))
      case ("team", "servers"), ("servers", _): app.open(.you(.servers))
      case ("team", "picker"), ("company", "picker"): app.pickingComputer = true
      case ("company", "certificate"): app.open(.you(.serverCertificate(server.id)))
      case ("state", "changed"), ("state", "install"), ("state", "ended"):
        app.open(.you(.serverCertificate(server.id)))
      case ("state", _): app.open(.you(.serverState))
      default: break
      }
      showsEndIfAsked()
      return true
    }

    private static func stageAdding(_ app: AppModel, _ state: String) {
      let flow = AddServerFlow(app: app, path: app.stackPath)
      func show(
        _ step: AddServerPage.Step, address: String? = nil, fingerprint: String = "", busy: Bool = false,
        slow: Bool = false, unchanged: Bool = false, problem: AddServerProblem? = nil
      ) {
        let known = if case .signIn = step { true } else { false }
        let page = flow.stage(
          step, origin: origin, name: known ? company : nil, address: address, fingerprint: fingerprint, busy: busy,
          slow: slow, unchanged: unchanged, problem: problem)
        app.open(.addServer(page))
      }
      func shown(_ hex: String) -> String {
        CertificateVerifier.formatFingerprintPhoneLines(hex).joined(separator: "\n")
      }
      func review(_ recovery: InstanceRecovery = .companyOptional, known: Bool = false) -> AddServerPage.Step {
        .review(
          AddServerFlow.Candidate(
            origin: origin, discovery: discovery(recovery: recovery),
            certificate: certificate(issuer: known ? "Shanque Issuing CA 2" : "Shanque Internal Root CA"),
            pin: known ? nil : pin, systemTrusted: known, request: app.beginCompanyRead(origin)))
      }
      let check = AddServerPage.Step.certificate(certificate(), previous: nil)
      switch state {
      case "address": show(.address, address: "")
      case "typed": show(.address)
      case "busy": show(.address, busy: true)
      case "slow": show(.address, busy: true, slow: true)
      case "unreachable": show(.address, problem: .unreachable(host))
      case "full": show(.address, address: "", problem: .full)
      case "added": show(.address, problem: .added(server))
      case "check": show(check)
      case "match": show(check, fingerprint: shown(trustedHex))
      case "mismatch": show(check, fingerprint: shown(newHex))
      case "format": show(check, fingerprint: "b1d4 0e97 6c2f")
      case "changed":
        show(.certificate(certificate(newHex, issuer: "Unknown CA"), previous: pin))
      case "install": show(.install(certificate()))
      case "again": show(.install(certificate()), unchanged: true)
      case "review": show(review())
      case "members": show(review(.membersOnly))
      case "known": show(review(known: true))
      case "signin-down": show(.signIn(.unreachable))
      case "signin-other": show(.signIn(.signIn(.service)))
      default:
        guard let trouble = troubles[state] else { return show(.address, address: "") }
        if case .signIn = trouble { return show(.signIn(trouble)) }
        show(trouble == .disabled ? .signIn(trouble) : .stopped(trouble))
      }
    }

    static func account(on server: ServerInstance) -> SignedInAccount {
      let person = Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true ? "林晓" : "Lin Xiao"
      return SignedInAccount(
        profile: AccountProfile(id: "u_8f31a2c904e1", email: "oidc@oidc.invalid", name: person, avatarURL: nil),
        subscription: "self-hosted", plan: nil, usage: nil, instanceId: server.instanceId, instanceAdmin: true)
    }
  }
#endif
