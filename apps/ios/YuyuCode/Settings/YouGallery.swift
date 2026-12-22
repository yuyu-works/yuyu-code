#if DEBUG
  import CryptoKit
  import Foundation
  import SwiftUI
  import YuyuKit
  import UIKit
  import UserNotifications

  /// You and its pages on fixtures, for what a test host and a test account cannot make: an account
  /// signed in with its plan and the apps signed in to it, the star card, three computers reached
  /// directly, through a relay region and not at all, the regions with their round trips, iOS's
  /// notifications allowed or off with each computer's choices, and a drafted report. A Debug build
  /// launched with `-KettuGallery you` opens You signed in and `you-signedout` signed out;
  /// `-KettuGalleryPage` opens a page under it by its frame's name, as account, relay or report. Nothing here asks the account service. None of it is
  /// in a Release build.
  enum YouGallery {
    static var name: String? {
      let name = UserDefaults.standard.string(forKey: "KettuGallery")
      return ["you", "you-signedout"].contains(name) ? name : nil
    }

    static var isOn: Bool { name != nil }
    private static var signedIn: Bool { name == "you" }
    private static var page: String? { UserDefaults.standard.string(forKey: "KettuGalleryPage") }

    private static let jp = "https://jp.relay.example"
    private static let hk = "https://hk.relay.example"
    private static let shared = "https://203.0.113.7:24443"

    /// Each computer with its signing key, so the notification state it answers checks out.
    private static let keys = (0..<3).map { _ in Curve25519.Signing.PrivateKey().publicKey.rawRepresentation }
    private static let ids = keys.map { Relay.hostId(publicKey: $0) }

    static func hosts() -> [HostModel] {
      let base = ComputersGallery.answers()
      return [
        HostModel(
          info: HostInfo(id: ids[0], name: "MacBook Pro", kind: .laptop, system: "macOS", version: "0.2.4"),
          channel: Channel(
            base: base, answers: answers(star: true), state: .connected,
            reach: .direct(DirectAddress(host: "192.168.1.8", port: 51760)))),
        HostModel(
          info: HostInfo(id: ids[1], name: "build-box", kind: .server, system: "Linux", version: "0.2.4"),
          channel: Channel(
            base: base, answers: answers(star: false), state: signedIn ? .connected : .unreachable,
            reach: signedIn ? .relay(origin: jp, region: "jp", own: false) : .missed(relay: .signedOut))),
        HostModel(
          info: HostInfo(id: ids[2], name: "Studio PC", kind: .desktop, system: "Windows", version: "0.2.3"),
          channel: Channel(
            base: base, answers: [:], state: .hostOffline(since: Date(timeIntervalSinceNow: -20 * 3600)), reach: nil)),
      ]
    }

    /// Sets the account, the regions, the notifications and the star card, then opens You and the
    /// page named.
    @MainActor static func stage(_ app: AppModel) {
      let now = Date.now
      if signedIn {
        app.account.showGallery(account(), clients: clients(now))
      } else {
        app.account.showGallery(nil, clients: [])
      }
      var snapshot = RelayRegionService.Snapshot()
      let main = app.account.services.relay
      snapshot.regions = [
        ListedRegion(id: "jp", name: "Tokyo", origin: jp), ListedRegion(id: "hk", name: "Hong Kong", origin: hk),
        ListedRegion(id: "main", name: "Main relay", origin: main),
        ListedRegion(id: "s-1a2b3c4d", name: "Shanghai · Sam", origin: shared, isSponsor: true),
      ]
      snapshot.names = [jp: "Tokyo", hk: "Hong Kong", shared: "Shanghai · Sam"]
      snapshot.idsByOrigin = [jp: "jp", hk: "hk", main: "main", shared: "s-1a2b3c4d"]
      snapshot.officialOrigins = [jp, hk, main]
      snapshot.sponsorOrigins = [shared]
      snapshot.roundTrips = [jp: 48, hk: 61, main: 142, shared: 24]
      snapshot.serial = 7
      app.account.regionStatus.showGallery(snapshot)
      let denied = page == "notifications-off" || !signedIn
      NotificationsModel.shared.showGallery(
        authorization: denied ? .denied : .authorized,
        states: [
          ids[0]: state(0, routines: true, updates: false, planLimits: true, tasks: true, muted: true),
          ids[1]: state(1, turnEnded: false),
          ids[2]: state(2, turnEnded: false),
        ].compactMapValues { $0 })
      app.star.galleryShown = signedIn
      let teamPages = [
        "team-you", "servers", "add-server", "company-review", "company-review-members", "company-review-upgrade",
        "cert-verify", "cert-verify-match", "cert-verify-mismatch", "cert-changed", "company-you",
      ]
      if teamPages.contains(page ?? "") {
        let company = sampleCompanyInstance()
        let activeId = page == "company-you" ? company.id : ServerInstance.officialId
        app.stageGalleryInstances([ServerInstance.official(), company], activeId: activeId)
        if page == "company-you" {
          app.account.showGallery(signedIn ? companyAccount(company) : nil, clients: [])
        }
      }
      app.open(.settings)
      switch page {
      case "account": app.open(.you(.account))
      case "team-you": break
      case "servers": app.open(.you(.servers))
      case "add-server": app.open(.you(.addCompanyServer))
      case "company-review": app.open(.you(.galleryCompanyReview))
      case "company-review-members": app.open(.you(.galleryCompanyReviewMembers))
      case "company-review-upgrade": app.open(.you(.galleryCompanyReviewUpgrade))
      case "cert-verify": app.open(.you(.galleryCertVerify))
      case "cert-verify-match": app.open(.you(.galleryCertVerifyMatch))
      case "cert-verify-mismatch": app.open(.you(.galleryCertVerifyMismatch))
      case "cert-changed": app.open(.you(.galleryCertChanged))
      case "company-you": break
      case "notifications", "notifications-off": app.open(.you(.notifications))
      case "notifications-computer":
        app.open(.you(.notifications))
        app.open(.hostNotifications(ids[0]))
      case "relay": app.open(.you(.connection))
      case "lock": app.open(.you(.lock))
      case "input": app.open(.you(.input))
      case "voice": app.open(.you(.voice))
      case "appearance": app.open(.you(.appearance))
      case "appicon": app.open(.you(.appIcon))
      case "storage": app.open(.you(.storage))
      case "help": app.open(.you(.help))
      case "whatsnew": app.open(.you(.whatsNew))
      case "about": app.open(.you(.about))
      case "acknowledgements":
        app.open(.you(.about))
        app.open(.you(.acknowledgements))
      case "report":
        app.open(.you(.help))
        app.open(.phoneReport(crash: false))
      default: break
      }
      if UserDefaults.standard.bool(forKey: "KettuGalleryEnd") {
        Task {
          try? await Task.sleep(for: .seconds(2.5))
          scrollToEnd()
        }
      }
    }

    /// With `-KettuGalleryEnd YES`, the page in front scrolls to its end, for a picture of it.
    @MainActor private static func scrollToEnd() {
      let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
      func scrollViews(in view: UIView) -> [UIScrollView] {
        (view as? UIScrollView).map { [$0] } ?? view.subviews.flatMap(scrollViews)
      }
      let tallest = windows.flatMap { scrollViews(in: $0) }
        .filter { $0.window != nil && $0.bounds.height > 300 }
        .max { $0.contentSize.height < $1.contentSize.height }
      guard let tallest else { return }
      let end = tallest.contentSize.height - tallest.bounds.height + tallest.adjustedContentInset.bottom
      tallest.setContentOffset(CGPoint(x: 0, y: max(end, -tallest.adjustedContentInset.top)), animated: false)
    }

    // MARK: Fixtures

    private static let sampleOrigin = "https://yuyu.shanque.example"
    private static let sampleHost = "yuyu.shanque.example"
    static let sampleCertHex = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c"
    static let sampleNewCertHex = "b1d40e979f21c8a01c7a08f27b9d63f14a9072ee91bd47f2b06a29e4c87b2d4e"

    private static func sampleCertificate(hex: String = sampleCertHex, issuer: String = "Shanque Internal Root CA · Shanque")
      -> X509CertificateInfo
    {
      let cal = Calendar(identifier: .gregorian)
      let start = cal.date(from: DateComponents(year: 2025, month: 12, day: 1)) ?? .now
      let end = cal.date(from: DateComponents(year: 2027, month: 11, day: 30)) ?? .now.addingTimeInterval(365 * 86400)
      return X509CertificateInfo(
        sha256Fingerprint: hex,
        spkiPin: "sample-spki-\(hex.prefix(12))",
        subjectCommonName: sampleHost,
        subjectSummary: sampleHost,
        issuerCommonName: "Shanque Internal Root CA",
        issuerSummary: issuer,
        notBefore: start,
        notAfter: end,
        dnsNames: [sampleHost],
        ipAddresses: [],
        isSelfSigned: true)
    }

    private static func sampleDiscovery(
      recovery: InstanceRecovery = .companyOptional,
      minVersion: SemanticVersion = SemanticVersion(major: 0, minor: 0, patch: 1)
    ) -> InstanceDiscovery {
      InstanceDiscovery(
        schemaVersion: 1,
        instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab",
        mode: .selfHosted,
        name: "山雀内网",
        identityProviders: [
          InstanceIdentityProvider(type: "oidc", issuer: "https://login.shanque.example", start: "/api/auth/oidc/start")
        ],
        endpoints: InstanceEndpoints(account: sampleOrigin),
        minimumClientVersion: minVersion,
        modules: ["account"],
        egress: .internalOnly,
        recovery: recovery)
    }

    private static func sampleCompanyInstance() -> ServerInstance {
      let cert = sampleCertificate()
      let pin = cert.pinned(forOrigin: sampleOrigin, host: sampleHost)
      return ServerInstance.company(from: sampleDiscovery(), origin: sampleOrigin, pinnedCertificate: pin)
    }

    @MainActor static func companyReviewView(
      recovery: InstanceRecovery = .companyOptional,
      minVersion: SemanticVersion = SemanticVersion(major: 0, minor: 0, patch: 1)
    ) -> some View {
      let cert = sampleCertificate()
      let pin = cert.pinned(forOrigin: sampleOrigin, host: sampleHost)
      return AddCompanyServerView(
        initialStage: .reviewServer(
          origin: sampleOrigin,
          certificate: cert,
          pinnedCertificate: pin,
          systemTrusted: false,
          discovery: sampleDiscovery(recovery: recovery, minVersion: minVersion)))
    }

    @MainActor static func certVerifyView(prefill: String = "") -> some View {
      let formatted = prefill.isEmpty ? "" : CertificateVerifier.formatFingerprintPhoneLines(prefill).joined(separator: "\n")
      return CertificateVerifyView(
        mode: .firstTrust(
          origin: sampleOrigin,
          host: sampleHost,
          serverName: "山雀内网",
          certificate: sampleCertificate(),
          initialExpectedFingerprint: formatted,
          onTrust: { _ in },
          onCancel: {}))
    }

    @MainActor static func certChangedView() -> some View {
      let oldCert = sampleCertificate(hex: sampleCertHex)
      let newCert = sampleCertificate(hex: sampleNewCertHex, issuer: "Unknown Intermediate CA")
      let prevPin = oldCert.pinned(forOrigin: sampleOrigin, host: sampleHost)!
      return CertificateVerifyView(
        mode: .changedPin(
          origin: sampleOrigin,
          host: sampleHost,
          serverName: "山雀内网",
          previous: prevPin,
          presented: newCert,
          onTrust: { _ in },
          onCancel: {}))
    }

    private static func companyAccount(_ instance: ServerInstance) -> SignedInAccount {
      SignedInAccount(
        profile: AccountProfile(
          id: "u_8f31a2c904e1", email: "oidc@oidc.invalid", name: "林晓", avatarURL: nil),
        subscription: "self-hosted", plan: nil, usage: nil,
        instanceId: instance.instanceId, instanceAdmin: true)
    }

    private static func account() -> SignedInAccount? {
      let plan = try? JSONDecoder().decode(
        AccountPlan.self,
        from: Data(#"{"id":"pro","name":"Pro","maxDevices":null,"storageBytes":1073741824,"source":"node"}"#.utf8))
      let usage = try? JSONDecoder().decode(
        AccountUsage.self, from: Data(#"{"devices":3,"storageBytes":214748365}"#.utf8))
      return SignedInAccount(
        profile: AccountProfile(id: "gallery", email: "sam@example.com", name: "Sam Rivera", avatarURL: nil),
        subscription: "free", plan: plan, usage: usage)
    }

    private static func clients(_ now: Date) -> [AccountClient] {
      let day: TimeInterval = 86_400
      let eighth = Calendar.current.date(byAdding: .day, value: -15, to: now) ?? now
      return [
        AccountClient(
          id: "c1", kind: .ios, name: "Sam's iPhone", os: "iOS 26.1", version: "0.0.9", lastUsedAt: now, current: true),
        AccountClient(
          id: "c2", kind: .ios, name: "iPad Pro", os: "iPadOS 26.1", version: "0.0.9",
          lastUsedAt: now.addingTimeInterval(-3 * 3600), current: false),
        AccountClient(
          id: "c3", kind: .desktop, name: "MacBook Pro", os: "macOS", version: "0.2.4", lastUsedAt: now, current: false),
        AccountClient(
          id: "c4", kind: .daemon, name: "build-box", os: "Linux", version: "0.2.4", lastUsedAt: now, current: false),
        AccountClient(
          id: "c5", kind: .desktop, name: "Studio PC", os: "Windows", version: "0.2.3",
          lastUsedAt: now.addingTimeInterval(-day), current: false),
        AccountClient(
          id: "c6", kind: .web, name: "Chrome on Windows", os: "Windows", version: nil, lastUsedAt: eighth,
          current: false),
      ]
    }

    /// A computer's notification state as it would answer, signed with its own key.
    private static func state(
      _ index: Int, turnEnded: Bool = true, routines: Bool = false, updates: Bool? = nil, planLimits: Bool? = nil,
      tasks: Bool? = nil, muted: Bool = false
    ) -> NotificationsState? {
      var choices: JSONObject = [
        "permission": true, "turnEnded": .bool(turnEnded), "errors": true, "routines": .bool(routines),
        "onlyAway": true, "details": true,
        "muted": muted
          ? ["b49e9849-de05-4b5a-a636-cbaaba2c2417", "017fd521-091f-49ac-af5f-00a1b5b26ba2"] : [],
      ]
      if let updates { choices["updates"] = .bool(updates) }
      if let planLimits { choices["planLimits"] = .bool(planLimits) }
      if let tasks { choices["tasks"] = .bool(tasks) }
      let key = keys[index].base64EncodedString()
        .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
      return NotificationsState(
        json: [
          "choices": .object(choices),
          "target": ["apns": true, "activityStart": true, "activityUpdate": true], "signedIn": true,
          "host": ["id": .string(ids[index]), "key": .string(key)],
        ])
    }

    /// What every gallery computer answers beyond the base fixtures: its routines, whether its
    /// GitHub CLI can star, and a drafted report.
    private static func answers(star: Bool) -> [String: JSONValue] {
      let routines: [JSONValue] = ["Morning triage", "Dependency check", "Nightly tests", "Weekly notes"].enumerated()
        .map { index, name in
          [
            "id": .string("r\(index)"), "name": .string(name), "prompt": "Check what changed.",
            "agentId": "claude-code", "projectPath": "/Users/me/Dev/habit-tracker", "options": [],
            "trigger": [
              "kind": "schedule", "schedule": ["kind": "weekly", "days": [1, 2, 3, 4, 5], "time": "09:00"],
            ],
            "scope": ["level": "read", "web": false], "timeLimitMinutes": 60, "enabled": true, "createdAt": 0,
            "updatedAt": 0, "checkedThrough": 0, "state": "on", "nextRunAt": nil, "pause": nil, "activeRun": nil,
            "lastRun": nil, "unseen": ["failed": 0, "ended": 0], "sessions": 3,
          ]
        }
      return [
        "routines.list": ["routines": star ? .array(routines) : [], "problem": nil],
        "star.state": ["gh": .bool(star), "starred": false],
        "agents.draftReport": [
          "draft":
            "I allowed `pnpm test` from the notification, but the session kept showing the request until I opened it again. I expected the thread to carry on right away.",
          "agent": "Claude Code",
        ],
      ]
    }

    // MARK: The channel

    /// A computer's fixture answers: its own first, then the base fixtures, with the state and the
    /// route it was reached by.
    final class Channel: HostChannel {
      private let base: [String: JSONValue]
      private let answers: [String: JSONValue]
      private let stream: AsyncStream<ChannelMessage>
      private let events: AsyncStream<ChannelMessage>.Continuation

      init(base: [String: JSONValue], answers: [String: JSONValue], state: ConnectionState, reach: HostReach?) {
        self.base = base
        self.answers = answers
        let (stream, events) = AsyncStream.makeStream(of: ChannelMessage.self)
        self.stream = stream
        self.events = events
        if let reach { events.yield(.reach(reach)) }
        events.yield(.state(state))
      }

      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        if let answer = answers[method] ?? base[method] { return answer }
        throw HostRequestError(code: "unknown_method", message: method)
      }

      func messages() -> AsyncStream<ChannelMessage> { stream }
    }
  }
#endif
