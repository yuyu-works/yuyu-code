import AuthenticationServices
import Observation
import SwiftUI
import Synchronization
import YuyuKit
import os

/// The signed-in account's id, which every connection's hello names, readable off the main thread.
/// Read the same sign-in as pairing, even before a status watcher wakes.
nonisolated final class SignedInAccountId: Sendable {
  private let core: YuyuAccount

  init(_ core: YuyuAccount) { self.core = core }

  #if DEBUG
    private let galleryId = Mutex<String??>(nil)

    func setOverride(_ value: String?) {
      galleryId.withLock { $0 = .some(value) }
    }
  #endif

  var value: String? {
    #if DEBUG
      if let id = galleryId.withLock({ $0 }) { return id }
    #endif
    return core.currentAccountId
  }

  var read: @Sendable () -> String? { { [self] in self.value } }
}

/// The Kettu account as the screens show it. `status` is all a screen draws from: signed out
/// (with why, after a sign-in that did not finish or one the service ended), signing in, or signed
/// in with the account's name, email, avatar, plan and what it uses. The actions run the website's
/// sign-in in the system's web sign-in, read the account again, and sign out.
@Observable
final class AccountModel {
  private(set) var signInUnread: Bool
  private(set) var status: AccountStatus {
    didSet {
      if status.account != nil { signInUnread = false }
      if reportNotes.owner !== pairingAccount {
        reportNotes.end()
        reportNotes = ReportNotes(owner: pairingAccount)
      }
    }
  }

  /// Optional additions live only for this sign-in. The device journal never sees user text.
  private(set) var reportNotes: ReportNotes
  private(set) var accessExpiresAt: Date?
  /// What there is to say of a company sign-in that is renewed without the browser.
  private(set) var renewal = SignInRenewal()
  /// The browser is open to sign in to the company server once more, and the sign-in there is still good.
  private var isReplacingSignIn = false

  /// The server instance this account belongs to (official hosted or self-hosted company server).
  let instance: ServerInstance
  @ObservationIgnored var prepareSignInDiscovery: (@MainActor @Sendable () -> YuyuAccount.DiscoveryHandler)?
  /// Storage namespace isolating Keychain credentials and defaults to `instance`.
  let scope: InstanceStorageScope

  /// The signed-in account, nil while signed out or signing in.
  var account: SignedInAccount? { status.account }
  var isSignedIn: Bool { account != nil }
  var pairingAccount: PairingAccount { core.pairingAccount }
  var isSigningIn: Bool { status == .signingIn || isReplacingSignIn }
  var isPrivateInstance: Bool { instance.isPrivate }

  /// Cloud relay groups authorized for this account (from active `kr1.` relay token or `/api/v1/me`).
  var entitledRelayGroups: [RelayGroup] {
    if let tokenGroups = regionStatus.snapshot.relayTokenGroups, !tokenGroups.isEmpty {
      return tokenGroups
    }
    return account?.effectiveRelayGroups ?? []
  }

  /// Whether this signed-in account is entitled to the paid Official Relay (Pro) tier.
  var hasOfficialRelayEntitlement: Bool {
    entitledRelayGroups.contains(.official)
  }

  /// The account's page on the website, where the profile, sign-in methods, devices and
  /// subscription are managed.
  var manageURL: URL { core.page("/account/") }
  /// The section of the website that deletes the account.
  var deletionURL: URL { core.deletionPage }
  /// The website's page on sharing a relay node.
  var sponsorURL: URL { core.page("/sponsor/") }
  /// The website's list of the account's signed-in devices, where one can be signed out to make
  /// room after a sign-in stopped at the plan's device limit.
  var devicesURL: URL { core.page("/account/devices/") }
  var teamsURL: URL { core.page("/account/teams/") }
  /// The website's privacy policy.
  var privacyURL: URL { core.page("/privacy/") }
  /// The website's downloads of Kettu for computers.
  var downloadURL: URL { core.page("/download/") }
  func supportsReportAssistant(owner: PairingAccount) async -> Bool {
    await core.supportsReportAssistant(owner: owner)
  }

  /// Sends a problem report of this iPhone with the account; its id.
  func submitReport(
    bundle: Data, description: String, owner: PairingAccount, assistantConsent: Bool, submissionID: UUID?
  ) async throws -> String {
    try await core.submitReport(
      bundle: bundle, description: description, version: AboutView.versionAndBuild,
      platform: UIDevice.current.canonicalPlatform, owner: owner, assistantConsent: assistantConsent,
      submissionID: submissionID)
  }

  /// The Kettu website home page.
  var websiteURL: URL { core.page("/") }
  /// The website's documentation.
  var docsURL: URL { core.page("/docs/") }
  /// The website's guide to running a relay of your own.
  var relayGuideURL: URL { core.page("/docs/relay/") }
  /// The website's list of releases.
  var changelogURL: URL { core.page("/changelog/") }

  /// How hosts are reached through the Kettu relay with this account's relay token, and through relays of
  /// the user's or the company's own.
  let relayAccess: RemoteChannel.RelayAccess
  /// Throws for a relay the server in use keeps this device from.
  @ObservationIgnored let checkRelay: @Sendable (URL) throws -> Void
  nonisolated static let relayKey = "relayOn"
  nonisolated static let preferredRelayKey = "preferredRelay"
  /// Whether this iPhone uses the Kettu relay, kept on it; off, only its own network, VPN, or
  /// owner-hosted relays reach the computers.
  var relayOn = UserDefaults.standard.object(forKey: AccountModel.relayKey) as? Bool ?? true {
    didSet { UserDefaults.standard.set(relayOn, forKey: Self.relayKey) }
  }
  /// User-selected relay preference across automatic, official regions, and owner-hosted relays.
  var preferredRelay = RelayPreference(
    rawValue: UserDefaults.standard.string(forKey: AccountModel.preferredRelayKey)
  ) {
    didSet {
      UserDefaults.standard.set(preferredRelay.rawValue, forKey: Self.preferredRelayKey)
      let choice = preferredRelay
      Task { await regions.setPreference(choice) }
    }
  }
  nonisolated static let officialNodesOnlyKey = "officialNodesOnly"
  /// Whether relay nodes other people share are left out, kept on this device.
  var officialNodesOnly = UserDefaults.standard.bool(forKey: AccountModel.officialNodesOnlyKey) {
    didSet {
      UserDefaults.standard.set(officialNodesOnly, forKey: Self.officialNodesOnlyKey)
      let only = officialNodesOnly
      Task { await regions.setOfficialOnly(only) }
    }
  }
  /// The relay regions: the signed list, this device's round trips, the relay token and the
  /// day's report.
  let regions: RelayRegionService
  /// What Settings shows of the regions.
  let regionStatus: RelayRegionStatus
  /// The account's id for each hello, from the sign-in kept on this device until the account is read.
  let signedInId: SignedInAccountId

  @ObservationIgnored let services: CloudServices
  // A cold wake can overlap the first foreground model. Share its sign-in, while each
  // model retains its own region timers and may stop them independently.
  private static weak var coldWake: AccountModel?
  @ObservationIgnored private let core: YuyuAccount
  /// Asks this server who it is.
  @ObservationIgnored private let discover: @Sendable () async -> InstanceDiscovery?
  @ObservationIgnored private let fetch: AccountService.Fetch
  @ObservationIgnored private var signing: Task<AccountStatus, Never>?
  @ObservationIgnored private var watching: Task<Void, Never>?
  @ObservationIgnored private var watchingRenewal: Task<Void, Never>?

  /// - Parameters:
  ///   - policy: the rules for `instance`, read whenever they matter, since they can change while the app runs.
  ///   - sample: the example's account: signed out, and it reads, keeps and sends nothing.
  init(
    services: CloudServices, instance: ServerInstance, policy: @escaping @Sendable () -> InstancePolicy,
    managedLockedSHA256: String?, sample: Bool = false, standalone: Bool = false
  ) {
    self.services = services
    self.instance = instance
    let scope = instance.storageScope
    self.scope = scope

    let allowLoopbackHTTP: Bool
    #if DEBUG
      allowLoopbackHTTP = instance.isOfficial && services.account.scheme?.lowercased() == "http"
    #else
      allowLoopbackHTTP = false
    #endif
    let fetch: AccountService.Fetch =
      sample
      ? SampleAccount.fetch
      : InstanceTransport.makeFetch(
        for: instance,
        policy: policy,
        managedLockedSHA256: managedLockedSHA256,
        allowLoopbackHTTP: allowLoopbackHTTP)
    let accountService = AccountService(
      base: instance.originURL,
      instance: instance,
      fetch: fetch)
    let accountStore = sample ? SampleAccount.store() : AccountStore(scope: scope)
    let cold = Self.coldWake
    let canShare =
      !sample && instance.isOfficial && !YuyuBrand.TEAM_INSTANCES
      && managedLockedSHA256 == nil
    let shared =
      canShare && cold?.instance == instance && cold?.services.account == services.account
        && cold?.pairingAccount.isCurrent == true ? cold : nil
    let core =
      shared?.core
      ?? YuyuAccount(
        service: accountService,
        store: accountStore,
        client: Self.client(for: scope),
        policy: policy,
        language: { Self.language },
        holding: {
          let hold = await BackgroundHold("Renew the sign-in")
          return { await hold.end() }
        })
    self.core = core
    reportNotes = ReportNotes(owner: core.pairingAccount)
    self.fetch = fetch
    discover = { try? await accountService.discoverInstance(allowLoopbackHTTP: allowLoopbackHTTP) }
    // The kept sign-in at once, so the hosts of another account are folded from the first frame.
    let initial = shared?.status ?? core.launchStatus
    signInUnread = shared?.signInUnread ?? core.unreadAtLaunch
    status = initial
    signedInId = SignedInAccountId(core)
    let launchPolicy = policy()
    if !sample, launchPolicy.allowsOfficialDomains, let profile = initial.account?.profile,
      let url = profile.avatarURL, InstanceAvatarGate.shared.allows(url)
    {
      AvatarImageStore.shared.prefetch(accountId: profile.id, url: url)
    }
    let initialPreference = RelayPreference(
      rawValue: UserDefaults.standard.string(forKey: AccountModel.preferredRelayKey))
    let checkRelay = InstanceEgressGuard.relayCheck(
      instance: instance, policy: policy, account: { core.pairingAccount })
    self.checkRelay = checkRelay
    let useOfficialRegions = !sample && launchPolicy.allowsOfficialRelay
    let regions =
      useOfficialRegions
      ? RelayRegionService(
        main: services.relay, keys: services.regionKeys,
        file: scope.relayRegionsFile(base: AppGroup.container ?? URL.applicationSupportDirectory),
        accessToken: { await core.accessToken(refused: $0) }, exchange: { try await core.relayToken() },
        reachable: { relay in URL(string: relay.origin).map { (try? checkRelay($0)) != nil } ?? false },
        preference: initialPreference,
        officialOnly: UserDefaults.standard.bool(forKey: AccountModel.officialNodesOnlyKey), rdAccount: core,
        active: standalone && core.currentAccountId != nil
          && (UserDefaults.standard.object(forKey: AccountModel.relayKey) as? Bool ?? true))
      : SampleAccount.regions(main: services.relay)
    self.regions = regions
    regionStatus = RelayRegionStatus(regions)
    relayAccess = RemoteChannel.RelayAccess(
      main: services.relay, token: { await regions.token(refused: $0) }, account: signedInId.read, regions: regions,
      allowed: {
        policy().allowsOfficialRelay
          && (UserDefaults.standard.object(forKey: AccountModel.relayKey) as? Bool ?? true)
      },
      recheckOwnRelay: instance.isPrivate ? checkRelay : nil,
      open: { url, pin in
        try checkRelay(url)
        return URLSessionRelaySocket(url: url, pin: pin)
      })
    watching = Task { [weak self] in
      if let initialExpiry = await core.accessExpiresAt {
        self?.accessExpiresAt = initialExpiry
      }
      for await status in core.statuses() {
        #if DEBUG
          if self?.gallery != nil { continue }
        #endif
        guard let self else { return }
        if policy().allowsOfficialDomains {
          Self.syncAvatarCache(from: self.status, to: status, sample: sample)
        }
        self.accessExpiresAt = await core.accessExpiresAt
        self.status = status
      }
    }
    if canShare { Self.coldWake = standalone ? self : nil }
    guard instance.isPrivate, !sample else { return }
    watchingRenewal = Task { [weak self] in
      for await renewal in core.renewals() {
        #if DEBUG
          if self?.gallery != nil { continue }
        #endif
        guard let self else { return }
        self.renewal = renewal
      }
    }
  }

  /// Tears down watchers, in-flight sign-ins, and background region timers when switching server instances.
  func stop() {
    reportNotes.end()
    watching?.cancel()
    watching = nil
    watchingRenewal?.cancel()
    watchingRenewal = nil
    setForeground(false)
    signing?.cancel()
    signing = nil
    let regions = regions
    Task { await regions.setActive(false) }
  }

  /// The status now, then each change, for what follows the account beside the screens.
  func statuses() -> AsyncStream<AccountStatus> { core.statuses() }

  /// Opens the website's sign-in in the system's web sign-in from `session`, the view's
  /// `webAuthenticationSession`, and returns how it ended.
  /// - Parameter isWanted: asked right before it opens, which a company server that answers slowly holds up.
  @discardableResult
  func signIn(
    using session: WebAuthenticationSession, isWanted: @escaping @MainActor () -> Bool = { true }
  ) async -> AccountStatus {
    if let signing { return await signing.value }
    let core = core
    let web: YuyuAccount.WebSignIn = { @MainActor url in
      guard isWanted() else { throw SignInCancelled() }
      do {
        return try await session.authenticate(
          using: url, callback: .customScheme(AccountService.callbackScheme), preferredBrowserSession: .shared,
          additionalHeaderFields: [:])
      } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
        throw SignInCancelled()
      }
    }
    let client = Self.client(for: scope)
    let task = Task { [prepareSignInDiscovery] in
      await core.describe(client)
      return await core.signIn(prepareDiscovery: prepareSignInDiscovery, with: web)
    }
    signing = task
    isReplacingSignIn = isPrivateInstance && isSignedIn
    defer {
      signing = nil
      isReplacingSignIn = false
    }
    return await task.value
  }

  /// Closes a sign-in in progress; the app stays signed out.
  func cancelSignIn() {
    guard let signing else { return }
    signing.cancel()
    Task { await core.cancelSignIn() }
  }

  /// Reads the account again, as when a screen showing it opens or the app comes back to the
  /// front; a sign-in the service ended turns signed out with its reason.
  func refresh() async {
    #if DEBUG
      if gallery != nil { return }
    #endif
    await core.check()
  }

  /// Tries the same instance again after protected data becomes available.
  func readStored() async -> Bool {
    await core.describe(Self.client(for: scope))
    let found = await core.readStored()
    signInUnread = await core.isUnread
    return found
  }

  /// Tells whether the app is in front, where a company sign-in is renewed by itself.
  func setForeground(_ foreground: Bool) {
    guard isPrivateInstance else { return }
    Task { await core.setForeground(foreground) }
  }

  /// Renews a company sign-in now if that is due or did not work before, as once the network is back.
  func wake() async { await core.wake() }

  func hostedListing(_ id: String) async -> HostedTeamListing {
    await TeamServer(base: instance.originURL, fetch: fetch) { [core] refused in
      await core.teamAccess(of: id, refused: refused)
    }.hostedListing()
  }

  /// An account on this server, for its teams, which are asked for only while it is the one signed in here. Nil while
  /// teams are switched off.
  func teamAccount(_ id: String, hosted: Bool, first: HostedTeamListing? = nil) -> TeamAccount? {
    let (core, discover, instance, account) = (core, discover, instance, id.lowercased())
    let api = TeamServer(base: instance.originURL, fetch: fetch) { refused in
      await core.teamAccess(of: account, refused: refused)
    }
    return TeamAccount(
      server: scope.instanceKey, id: account, api: api.withHostedListing(first),
      isOn: YuyuBrand.TEAM_INSTANCES || hosted
    ) {
      // Another server in the place of this one says nothing about its teams.
      guard let found = await discover(), instance.isOfficial || found.instanceId == instance.instanceId else {
        return nil
      }
      return found
    }
  }

  /// The clients signed in to the account, this device's marked as `current`.
  func clients() async throws -> [AccountClient] {
    #if DEBUG
      if let gallery { return gallery }
    #endif
    return try await core.clients()
  }

  func attachDaemonAccount(
    on channel: RemoteChannel, owner: PairingAccount, snapshot: DaemonAttachSnapshot, mode: DaemonDelegationMode,
    isAuthorized: @MainActor @Sendable () -> Bool, commit: () throws -> Bool
  ) async throws -> AccountAttachResult {
    try await channel.attachDaemonAccount(
      using: core, owner: owner, snapshot: snapshot, mode: mode, isAuthorized: isAuthorized, commit: commit)
  }

  #if DEBUG
    /// A gallery's account and the apps signed in to it, in place of the service's; nothing is
    /// asked of the service while it shows.
    @ObservationIgnored private var gallery: [AccountClient]?

    func showGallery(
      _ account: SignedInAccount?, clients: [AccountClient], renewal: SignInRenewal = SignInRenewal()
    ) {
      gallery = clients
      self.renewal = renewal
      let next: AccountStatus = account.map { .signedIn($0) } ?? .signedOut(reason: nil, failure: nil)
      Self.syncAvatarCache(from: status, to: next, sample: false)
      signedInId.setOverride(account?.profile.id)
      status = next
    }
  #endif

  /// Drops the outgoing account's cached avatars on sign-out or switch, removes a replaced avatar
  /// URL for the same account, and prefetches the signed-in account's picture.
  private static func syncAvatarCache(from previous: AccountStatus, to next: AccountStatus, sample: Bool) {
    guard !sample else { return }
    let previousProfile = previous.account?.profile
    let nextProfile = next.account?.profile
    if let previousId = previousProfile?.id, next != .signingIn, nextProfile?.id != previousId {
      AvatarImageStore.shared.forgetAccount(previousId)
    } else if let previousProfile, let nextProfile,
      previousProfile.id == nextProfile.id,
      let oldURL = previousProfile.avatarURL,
      oldURL != nextProfile.avatarURL
    {
      AvatarImageStore.shared.forget(.account(id: previousProfile.id, url: oldURL))
    }
    if let profile = nextProfile, let url = profile.avatarURL {
      AvatarImageStore.shared.prefetch(accountId: profile.id, url: url)
    }
  }

  /// Signs one of the account's clients out; a computer keeps its pairings and its own network.
  func signOutClient(_ id: String) async throws {
    try await core.signOutClient(id)
  }

  /// Signs out at the service and here; hosts added directly stay on this device.
  func signOut() async {
    await core.signOut()
  }

  /// Takes back why the last sign-in did not finish. One that began meanwhile goes on.
  func forgetFailure() async { await core.forgetFailure() }

  /// Signs out here before this returns, so nothing is left on this device however the app ends, then at the server.
  func leaveServer() {
    core.forgetCredentials()
    Task { await core.signOut() }
  }

  /// A locked launch must never overwrite a device ID that defaults could not read.
  private static var unreadDeviceIds: Set<String> = []

  /// Stable installation identifier persisted per instance so re-sign-ins never link across instances.
  private static func deviceId(for scope: InstanceStorageScope) -> String? {
    let key = scope.deviceIdDefaultsKey
    if let existing = AccountClientInfo.normalizedDeviceId(UserDefaults.standard.string(forKey: key)) {
      return existing
    }
    if !UIApplication.shared.isProtectedDataAvailable { unreadDeviceIds.insert(key) }
    guard !unreadDeviceIds.contains(key) else { return nil }
    let created = UUID().uuidString.lowercased()
    UserDefaults.standard.set(created, forKey: key)
    return created
  }

  /// How the account page lists this device.
  private static func client(for scope: InstanceStorageScope) -> AccountClientInfo {
    let device = UIDevice.current
    #if arch(arm64)
      let arch = "arm64"
    #else
      let arch = "x86_64"
    #endif
    return AccountClientInfo(
      name: device.model, os: device.canonicalPlatform, arch: arch,
      version: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String,
      deviceId: deviceId(for: scope))
  }

  /// The language the website's pages and the plan's name come in, as the app shows its own; a
  /// computer is told it too.
  nonisolated static var language: String {
    (ShownLanguage.code ?? Bundle.main.preferredLocalizations.first)?.hasPrefix("zh") == true ? "zh-CN" : "en"
  }
}

/// Keeps iOS from suspending the app for as long as this lasts, within the time iOS gives.
private final class BackgroundHold {
  private var task = UIBackgroundTaskIdentifier.invalid

  init(_ name: String) {
    // iOS ends an app that still holds on once the time is up.
    task = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in self?.end() }
  }

  func end() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}

/// Where the app finds Kettu's services: the project's own, or in a Debug build the copies run
/// locally, named by a launch argument (`-KettuAccountURL http://localhost:47870`,
/// `-KettuRelayURL http://localhost:47871`) or the environment (`KETTU_ACCOUNT_URL`,
/// `KETTU_RELAY_URL`), with the keys of the local relay's region list
/// (`-KettuRegionKeys id=key` or `KETTU_REGION_KEYS`), which the project's relay never takes.
struct CloudServices: Sendable {
  /// The website and its API.
  var account: URL
  /// The main relay's origin.
  var relay: String
  /// The keys the relay's region list may be signed with.
  var regionKeys = RelayRegions.keys

  static let production = CloudServices(account: AccountService.production, relay: Relay.main)

  static var current: CloudServices {
    #if DEBUG
      let given = { (argument: String, variable: String) in
        UserDefaults.standard.string(forKey: argument) ?? ProcessInfo.processInfo.environment[variable]
      }
      var services = production
      if let text = given("KettuAccountURL", "KETTU_ACCOUNT_URL") {
        if let url = AccountService.base(from: text) { services.account = url } else { invalid(text) }
      }
      if let text = given("KettuRelayURL", "KETTU_RELAY_URL") {
        if let origin = Relay.origin(of: text) { services.relay = origin } else { invalid(text) }
      }
      services.regionKeys = RelayRegions.keys(
        main: services.relay, extra: given("KettuRegionKeys", "KETTU_REGION_KEYS"))
      return services
    #else
      return production
    #endif
  }

  private static func invalid(_ text: String) {
    Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "account").error(
      "\(text, privacy: .public) is no http or https URL; using the project's service")
  }
}
