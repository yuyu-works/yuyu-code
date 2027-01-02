import CryptoKit
import Foundation
import Synchronization
import os

/// What this device keeps of its sign-in: the refresh token (hosted, or self-hosted with its key where the
/// server renews sign-ins) or short-lived access token (self-hosted otherwise), and the account as last read
/// so the app shows it at once. Isolated per instance in the keychain, readable only on this device after it
/// was first unlocked, never in a backup.
public final class AccountStore: Sendable {
  struct Stored: Codable, Hashable, Sendable, CustomStringConvertible {
    var refreshToken: String?
    var accessToken: String?
    var accessExpiresAt: Date?
    var instanceId: String?
    var origin: String?
    var account: SignedInAccount
    /// Set for a company sign-in that is renewed.
    var session: Session?

    /// Nothing of what is in it, should it ever be printed.
    var description: String { "AccountStore.Stored" }
  }

  /// What it takes to renew a company sign-in, beside its refresh token.
  struct Session: Codable, Hashable, Sendable, CustomStringConvertible {
    /// `SessionKey.seed`.
    var key: Data
    /// When the browser is needed again whatever happens.
    var endsAt: Date?

    /// Nothing of what is in it, should it ever be printed.
    var description: String { "AccountStore.Session" }
  }

  private static let legacyItem = "kettu-account"
  private static let service = "sh.kettu.ios"
  fileprivate let rotation: AccountRefresh
  private let item: String
  private let scope: InstanceStorageScope?
  private let store: any SecretStore
  private let voiceStore: (any SecretStore)?
  private let defaults: @Sendable () -> UserDefaults
  fileprivate let relayUptime: RelayUptime.Read
  /// What owns the item of a company server, so that a renewal never brings back what was removed. Nil for the
  /// official service.
  let session: CompanySession?

  public convenience init(scope: InstanceStorageScope? = nil) {
    let store = KeychainStore(service: Self.service)
    let company = scope.flatMap { $0.isOfficial ? nil : $0 }
    self.init(
      store: store,
      voiceStore: company == nil ? KeychainStore(service: VoiceInputStorage.service) : nil,
      scope: scope,
      session: company.map { CompanySession.shared($0, in: store) })
  }

  /// A store on its own, as for an example. The app's come from `init(scope:)`: only those for the same company server
  /// share the one session that may renew its sign-in.
  public convenience init(
    store: any SecretStore,
    voiceStore: (any SecretStore)? = nil,
    defaults: @escaping @Sendable () -> UserDefaults = { .standard },
    scope: InstanceStorageScope? = nil
  ) {
    self.init(
      store: store, voiceStore: voiceStore, defaults: defaults, scope: scope,
      session: scope.flatMap { $0.isOfficial ? nil : CompanySession(store: store, scope: $0) })
  }

  init(
    store: any SecretStore,
    voiceStore: (any SecretStore)? = nil,
    defaults: @escaping @Sendable () -> UserDefaults = { .standard },
    scope: InstanceStorageScope?,
    session: CompanySession?,
    relayUptime: @escaping RelayUptime.Read = RelayUptime.read
  ) {
    self.relayUptime = relayUptime
    self.store = store
    self.voiceStore = voiceStore
    self.defaults = defaults
    self.scope = scope
    self.session = session
    self.item = scope?.keychainAccount ?? Self.legacyItem
    rotation = AccountRefresh.shared(store, item: item)
  }

  func read(now: Date = .now) throws -> Stored? {
    try store.read(account: item).flatMap { try Self.decode($0, for: scope, now: now) }
  }

  /// Nil for the sign-in to another server, and for a company sign-in that is of no use any more.
  static func decode(_ data: Data, for scope: InstanceStorageScope?, now: Date) throws -> Stored? {
    let decoded = try JSONDecoder().decode(Stored.self, from: data)
    if let scope, !scope.isOfficial {
      guard decoded.origin == scope.expectedOrigin,
        decoded.instanceId?.lowercased() == scope.expectedInstanceId?.lowercased()
      else {
        return nil
      }
      // Without a refresh token, discard expired access tokens on read.
      if decoded.refreshToken == nil {
        guard let token = decoded.accessToken, !token.isEmpty,
          let expiresAt = decoded.accessExpiresAt, expiresAt > now
        else {
          return nil
        }
      }
    }
    return decoded
  }

  /// The id of the account signed in here, nil while signed out.
  public func signedInId() throws -> String? { try read()?.account.profile.id }

  func write(_ stored: Stored) throws {
    try store.write(try JSONEncoder().encode(stored), account: item)
  }

  fileprivate var relayVault: RelayCredentials.Vault {
    .init(secrets: store, item: item + ".relay-v1", defaults: defaults)
  }

  fileprivate func owner(
    _ record: Stored?, instance: ServerInstance, generation: UUID, policy: @escaping @Sendable () -> InstancePolicy
  ) -> PairingAccount {
    let id = record?.account.profile.id
    guard instance.isOfficial, session == nil, let id, let refresh = record?.refreshToken,
      !refresh.isEmpty, record?.origin == nil || record?.origin == instance.origin,
      record?.instanceId == instance.instanceId
    else { return PairingAccount(id, companyPolicy: instance.isPrivate ? policy : nil) }
    let binding = RelayCredentials.Binding(instance: instance, account: id, refresh: refresh)
    return PairingAccount(id, grants: rotation.grants(for: generation, store: self, binding: binding))
  }

  /// Removes this instance's sign-in from the Keychain.
  public func remove() throws {
    _ = try rotation.remove(self, generation: nil)
  }

  fileprivate func deleteItem() throws {
    if let voiceStore {
      defaults().removeObject(forKey: VoiceInputStorage.engine)
      for attempt in 1...2 {
        do {
          try voiceStore.delete(account: VoiceInputStorage.credentials)
          break
        } catch {
          if attempt == 2 { Logger.account.error("Could not remove voice credentials on sign-out") }
        }
      }
    }
    if let session { session.discard() } else { try store.delete(account: item) }
  }

  /// Takes every sign-in to a company server but the one of `scope` off this device. One can be left when its server
  /// moved, when device management closed it, or from before the app was installed again, which the Keychain outlives.
  public static func removeOthers(than scope: InstanceStorageScope) {
    let store = KeychainStore(service: service)
    do { CompanySession.removeOthers(than: scope, of: try store.accounts(), in: store) } catch {
      Logger.account.error("Could not look for old company sign-ins: \(error.localizedDescription)")
    }
  }

  fileprivate enum Conflict: UInt8, Codable {
    case blocked = 0
    case revoked = 1
    case unverified = 2
  }

  /// One Keychain update binds the nonce, original creation time and denial.
  /// An undated legacy item is retired, including a formerly revoked request.
  fileprivate struct Request: Codable, Equatable {
    var nonce: Data
    var created: Date?
    var conflict: Conflict?

    static func fresh(_ date: Date) -> Request {
      Request(nonce: Data(randomToken(bytes: 24).utf8), created: date)
    }

    func current(at date: Date) -> Bool {
      guard let created, created.timeIntervalSince1970 > 0 else { return false }
      return (0..<(7 * 86400)).contains(date.timeIntervalSince(created))
    }
  }

  fileprivate func pendingDelegation(_ key: String) throws -> Request? {
    guard let stored = try store.read(account: key) else {
      guard try store.read(account: key + "-conflict") == nil else { throw CancellationError() }
      return nil
    }
    if stored.count == 32 || stored.count == 33 {
      return Request(nonce: stored.prefix(32), created: nil, conflict: .blocked)
    }
    let value = try JSONDecoder().decode(Request.self, from: stored)
    guard value.nonce.count == 32 else { throw CancellationError() }
    return value
  }

  fileprivate func saveRequest(_ value: Request, for key: String, first: Bool = false) throws {
    let data = try JSONEncoder().encode(value)
    if first {
      guard try store.add(data, account: key) == data else { throw CancellationError() }
    } else {
      try store.write(data, account: key)
    }
    guard try store.read(account: key) == data else { throw CancellationError() }
  }
}

extension AccountStore.Request {
  init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    nonce = try fields.decode(Data.self, forKey: .nonce)
    // An unreadable clock value retires the ID without losing its denial or scope.
    created = try? fields.decode(Date.self, forKey: .created)
    conflict = try fields.decodeIfPresent(AccountStore.Conflict.self, forKey: .conflict)
  }
}

public enum DaemonRenewal: Sendable {
  case expired, revoked
}

/// One uninterrupted sign-in (or signed-out period). A later sign-in with the
/// same account id must not revive an outstanding pairing.
public final class PairingAccount: Sendable {
  let id: String?
  private let companyPolicy: (@Sendable () -> InstancePolicy)?
  private struct Observer: Sendable {
    let cloudVoice: Bool
    let notify: @Sendable () -> Void
  }

  private struct State {
    var current = true
    var cloudVoiceEnded = false
    var ended: [UUID: Observer] = [:]
  }

  private let state = Mutex(State())

  let grants: RelayCredentials

  public func clearRelayCredentials() { grants.clear() }

  fileprivate init(
    _ id: String?, companyPolicy: (@Sendable () -> InstancePolicy)? = nil,
    grants: RelayCredentials = RelayCredentials()
  ) {
    self.id = id
    // A personal sign-in or an account-free session keeps its own speech settings.
    self.companyPolicy = id == nil ? nil : companyPolicy
    self.grants = grants
  }

  public var isCurrent: Bool { state.withLock { $0.current } }

  public var allowsCloudVoice: Bool {
    state.withLock { $0.current && !$0.cloudVoiceEnded } && companyPolicy?().allowsPublicLinks != false
  }

  /// A sign-out starts before the network revoke completes. Stop account-bound activity then.
  public func observeEnd(
    _ id: UUID, cloudVoice: Bool = false, _ handler: @escaping @Sendable () -> Void
  ) -> Bool {
    if cloudVoice && companyPolicy?().allowsPublicLinks == false { return false }
    return state.withLock {
      guard $0.current, !cloudVoice || !$0.cloudVoiceEnded else { return false }
      $0.ended[id] = Observer(cloudVoice: cloudVoice, notify: handler)
      return true
    }
  }

  public func removeObserver(_ id: UUID) {
    state.withLock { $0.ended[id] = nil }
  }

  /// Leaving the personal service keeps its sign-in, but its speech streams must end at the switch.
  public func endCloudVoice() {
    invalidate(cloudVoiceOnly: true)
  }

  fileprivate func invalidate(cloudVoiceOnly: Bool = false) {
    let observers = state.withLock { state in
      if !cloudVoiceOnly { state.current = false }
      state.cloudVoiceEnded = true
      let ended = state.ended.filter { !cloudVoiceOnly || $0.value.cloudVoice }
      for id in ended.keys { state.ended[id] = nil }
      return Array(ended.values)
    }
    for observer in observers { observer.notify() }
  }

  /// Serialize just the local write with sign-out. Never wait for a network reply here.
  func commit(_ save: () throws -> Void) rethrows -> Bool {
    try state.withLock { state in
      guard state.current else { return false }
      try save()
      return true
    }
  }
}

/// Stamped at the button press, before any network note, handshake or refresh.
/// Order is local to this process. No approval survives a restart.
struct DaemonApproval: Sendable {
  private static let sequence = Mutex<UInt64>(0)
  fileprivate static func next() -> UInt64 {
    sequence.withLock {
      $0 += 1; return $0
    }
  }

  let owner: PairingAccount
  let host: String
  let reviewed: Bool
  var confirmReplacement: (@MainActor @Sendable (DaemonRenewal) async -> Bool)? = nil
  fileprivate let order = next()
}

/// The app's Kettu account: signing in through the website with PKCE, the system's web sign-in
/// handing the code back at `AccountService.redirectURI`; refreshing the access token when needed,
/// one refresh at a time since every use replaces the refresh token; and signing out at the
/// service. The access token is kept only in memory. A company sign-in that its server renews is
/// `CompanySession`'s, and this follows what becomes of it.
public actor YuyuAccount {
  public typealias DiscoveryHandler = @MainActor @Sendable (InstanceDiscovery) throws -> Void

  /// Opens the website's sign-in at a URL and returns the URL it hands back with the app's scheme;
  /// throws `SignInCancelled` when the user closed it.
  public typealias WebSignIn = @Sendable (URL) async throws -> URL

  public private(set) var status: AccountStatus
  /// The status the sign-in kept on this device gave at launch, readable at once.
  public nonisolated let launchStatus: AccountStatus

  private nonisolated let pairing: Mutex<PairingAccount>
  public nonisolated var pairingAccount: PairingAccount { pairing.withLock { $0 } }

  /// The live sign-in, including changes not yet delivered to status subscribers.
  public nonisolated var currentAccountId: String? {
    let owner = pairingAccount
    return owner.isCurrent ? owner.id : nil
  }

  private let service: AccountService
  private let store: AccountStore
  private var client: AccountClientInfo
  /// Read each time it counts, since a policy can expire or change while the app runs.
  private let policy: @Sendable () -> InstancePolicy
  private let language: @Sendable () -> String
  private var stored: AccountStore.Stored?
  private var access: (token: String, expiresAt: Date)?
  private var refreshing: Task<String, any Error>?
  private var storedGeneration: UUID
  /// Changes whenever the sign-in is replaced or forgotten, so late answers are dropped.
  private var generation = 0
  /// Changes with each try to sign in and when one is given up, so what the browser hands back late is dropped.
  private var attempt = 0
  private let session: CompanySession?
  private let removalsAtStart: Int
  /// The company sign-in this follows, while there is one that is renewed.
  private var renewing: UUID?
  /// The Keychain did not say at launch whether there is a sign-in, which is not the same as none.
  public private(set) var isUnread = false
  public nonisolated let unreadAtLaunch: Bool
  private let holding: @Sendable () async -> (@Sendable () async -> Void)
  private let pause: @Sendable (Duration) async throws -> Void
  private let log: @Sendable (String) -> Void
  private let observer = UUID()
  private var isInFront = false
  /// What wakes this for the company sign-in, and when that is due.
  private var timer: (due: ContinuousClock.Instant, task: Task<Void, Never>)?
  private var renewal = SignInRenewal()
  private var renewalWatchers: [UUID: AsyncStream<SignInRenewal>.Continuation] = [:]
  private var syncedMetadataGeneration: Int?
  private var metadataSyncUnsupportedGeneration: Int?
  private var watchers: [(id: UUID, continuation: AsyncStream<AccountStatus>.Continuation)] = []
  private let now: @Sendable () -> Date

  /// The sign-in went while a request was out, as by Sign out.
  private struct SignedOut: Error {}

  /// - Parameters:
  ///   - client: how the account page lists this device.
  ///   - language: `en` or `zh-CN`, for the website's pages and the plan's name.
  ///   - holding: keeps the app running, also off the screen, until what it returns is called, so that the renewal of a
  ///     company sign-in, or the second try to end one at the service, comes to its end.
  ///   - pause: waits before that second try. Tests bring their own clock.
  ///   - log: takes a line without secrets on a sign-out the service did not hear of.
  public init(
    service: AccountService,
    store: AccountStore = AccountStore(),
    client: AccountClientInfo,
    policy: (@Sendable () -> InstancePolicy)? = nil,
    language: @escaping @Sendable () -> String,
    holding: @escaping @Sendable () async -> (@Sendable () async -> Void) = { {} },
    pause: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    log: (@Sendable (String) -> Void)? = nil,
    now: @escaping @Sendable () -> Date = Date.init
  ) {
    self.service = service
    self.store = store
    storedGeneration = store.rotation.generation
    self.client = client
    self.holding = holding
    self.pause = pause
    self.log = log ?? { Logger.account.warning("\($0, privacy: .public)") }
    session = store.session
    removalsAtStart = store.session?.removals ?? 0
    let effectivePolicy: @Sendable () -> InstancePolicy =
      policy ?? {
        InstancePolicy.evaluate(instance: service.instance, appVersion: client.version ?? "1.0.0", at: now())
      }
    self.policy = effectivePolicy
    self.language = language
    self.now = now
    do {
      if let session {
        let kept = try session.resume(now: now())
        stored = kept?.record
        renewing = kept?.signIn
      } else {
        stored = try store.read(now: now())
      }
      if let kept = stored, let token = kept.accessToken, let expiresAt = kept.accessExpiresAt, expiresAt > now() {
        access = (token, expiresAt)
      }
    } catch {
      Logger.account.error("Could not read the sign-in: \(error.localizedDescription)")
      stored = nil
      isUnread = true
    }
    status = stored.map { .signedIn($0.account) } ?? .signedOut
    launchStatus = status
    unreadAtLaunch = isUnread
    pairing = Mutex(
      store.owner(stored, instance: service.instance, generation: storedGeneration, policy: effectivePolicy))
    session?.observe(observer) { [weak self] in Task { await self?.follow() } }
  }

  deinit {
    timer?.task.cancel()
    session?.removeObserver(observer)
  }

  /// When the current short-lived access token expires, if one is held (useful for self-hosted UI). Nil while a
  /// company sign-in is renewed, since its access running out means nothing to the user.
  public var accessExpiresAt: Date? { access?.expiresAt }

  /// The status now, then each change.
  public nonisolated func statuses() -> AsyncStream<AccountStatus> {
    let (stream, continuation) = AsyncStream<AccountStatus>.makeStream()
    let id = UUID()
    Task { await self.watch(id, continuation) }
    continuation.onTermination = { _ in Task { await self.unwatch(id) } }
    return stream
  }

  private func watch(_ id: UUID, _ continuation: AsyncStream<AccountStatus>.Continuation) {
    watchers.append((id, continuation))
    continuation.yield(status)
  }

  private func unwatch(_ id: UUID) { watchers.removeAll { $0.id == id } }

  /// A page of the website in the app's language, as `/account/` or `/account/devices/`.
  public nonisolated func page(_ path: String) -> URL { service.page(path, language: language()) }

  /// The section of the website that deletes the account, in the app's language.
  public nonisolated var deletionPage: URL { service.deletionPage(language: language()) }

  /// Signs in through the website (hosted) or company OIDC provider (self-hosted), opened with `web`,
  /// and returns how it ended. Cancelling the task, or the user closing the page, leaves the app signed out
  /// without a failure. A company sign-in that is renewed can be replaced while it is good, as just before its
  /// end; it goes on until the new one is there, and `status` stays as it is if that never comes. What the page
  /// hands back counts only when the server that the sign-in began at is the one that answered.
  public func signIn(
    applyingDiscovery: (@MainActor @Sendable (InstanceDiscovery) throws -> Void)? = nil,
    prepareDiscovery: (@MainActor @Sendable () -> DiscoveryHandler)? = nil,
    with web: WebSignIn
  ) async -> AccountStatus {
    if readStored() { return status }
    let replaces = renewing != nil
    if !replaces { guard case .signedOut = status else { return status } }
    func ended(_ outcome: AccountStatus) -> AccountStatus { replaces ? outcome : set(outcome) }
    func failed(_ failure: SignInFailure) -> AccountStatus { ended(.signedOut(reason: nil, failure: failure)) }
    let policy = policy()
    if !policy.canSignIn {
      if policy.requiresUpgrade { return failed(.upgradeRequired) }
      if policy.blockingReasons.contains(.certificateChanged) { return failed(.certificateChanged) }
      return failed(.policyBlocked)
    }

    attempt += 1
    let signing = attempt
    if !replaces { set(.signingIn) }
    let pkce = PKCE()
    let state = randomToken(bytes: 24)
    var key: SessionKey?
    let url: URL
    // Only the app's own entry leads to the official service, whatever an added server calls itself.
    if !service.instance.isOfficial {
      let allowLoopbackHTTP = service.base.scheme?.lowercased() == "http"
      do {
        // Asked each time, since it can change. No answer is not a no: a sign-in for some minutes would take the place
        // of one that goes on for days.
        let install = await prepareDiscovery?() ?? applyingDiscovery
        guard attempt == signing, !Task.isCancelled else { throw SignedOut() }
        let server = try await service.discoverInstance(allowLoopbackHTTP: allowLoopbackHTTP)
        guard attempt == signing, !Task.isCancelled else { throw SignedOut() }
        guard server.instanceId == service.instance.instanceId?.lowercased() else {
          throw AccountServiceError(
            code: "instance_mismatch", message: "Another server is at \(service.instance.origin) now.", status: 200)
        }
        // Reconnecting saved computers can begin as soon as the sign-in is published.
        try await install?(server)
        guard attempt == signing, !Task.isCancelled else { throw SignedOut() }
        // Without a safe place for it there is no key, and the server gives access for a few minutes only.
        if server.renewsSignIns, session?.canKeep() == true { key = SessionKey() }
      } catch {
        guard attempt == signing else { return status }
        if error is SignedOut || error is CancellationError || Task.isCancelled { return ended(.signedOut) }
        Logger.account.error("The company server did not say how it signs in: \(error.localizedDescription)")
        return failed(
          error is AccountServiceError || error is InstanceDiscoveryError ? .serverError : SignInFailure(error))
      }
      guard let oidc = service.instance.oidcProvider,
        let startPath = oidc.start,
        let built = service.oidcSignInURL(
          startPath: startPath,
          challenge: pkce.challenge,
          state: state,
          clientVersion: clientVersion,
          keyFingerprint: key?.fingerprint,
          allowLoopbackHTTP: allowLoopbackHTTP)
      else {
        return failed(.policyBlocked)
      }
      url = built
    } else {
      url = service.signInURL(challenge: pkce.challenge, state: state, client: client, language: language())
    }

    let callback: URL
    do {
      callback = try await web(url)
    } catch {
      guard attempt == signing else { return status }
      if error is SignInCancelled || error is CancellationError { return ended(.signedOut) }
      Logger.account.error("The web sign-in did not open: \(error.localizedDescription)")
      return failed(.local)
    }
    guard attempt == signing else { return status }
    let answer = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let query = Dictionary(answer.map { ($0.name, $0.value) }, uniquingKeysWith: { first, _ in first })
    guard query["state"] == state else {
      Logger.account.error("The sign-in came back with another state")
      return failed(.service)
    }
    // Which server answered comes before what it says. Only the official service may leave it out, as it did before.
    let servers = answer.filter { $0.name == "iss" }.map(\.value)
    guard servers == [service.base.absoluteString] || servers.isEmpty && service.instance.isOfficial else {
      let trouble = servers.isEmpty ? "without its server" : "from another server"
      Logger.account.error("The sign-in came back \(trouble, privacy: .public)")
      return failed(.wrongServer)
    }
    switch query["error"] ?? nil {
    case nil: break
    case "access_denied": return ended(.signedOut)
    // The website hands this back when the user leaves its full-devices step.
    case "device_limit": return failed(.deviceLimit)
    case "client_upgrade_required": return failed(.upgradeRequired)
    case "account_disabled": return failed(.disabled)
    case "group_not_allowed": return failed(.notAllowed)
    case "provider_failed": return failed(.providerFailed)
    case let error?:
      Logger.account.error("The sign-in came back with \(error)")
      return failed(.service)
    }
    guard let code = query["code"] ?? nil, !code.isEmpty else { return failed(.service) }
    var tokens: TokenSet?
    do {
      let given = try await exchange(code, verifier: pkce.verifier, key: key)
      tokens = given.tokens
      let reading = try await service.me(given.tokens.accessToken, language: language())
      // Cancelled while the code was exchanged: the new sign-in is ended at once.
      guard attempt == signing, !Task.isCancelled else { throw SignedOut() }
      try keep(given.tokens, reading.account, renewable: given.renewable)
    } catch {
      if let tokens {
        let service = service
        if let refresh = tokens.refreshToken {
          Task { try? await service.revoke(refresh) }
        } else {
          let accessToken = tokens.accessToken
          Task { try? await service.revokeAccessToken(accessToken) }
        }
      }
      guard attempt == signing else { return status }
      if error is SignedOut || error is CancellationError { return ended(.signedOut) }
      Logger.account.error("Could not finish signing in: \(error.localizedDescription)")
      return failed(SignInFailure(error))
    }
    // The sign-in this one took the place of, if any. Nobody has to wait for that.
    Task { await giveBack() }
    return status
  }

  /// - Returns: `renewable` where the server renews the sign-in, whose refresh token is in both.
  private func exchange(_ code: String, verifier: String, key: SessionKey?) async throws
    -> (tokens: TokenSet, renewable: CompanySession.Given?)
  {
    guard let key, let session else { return (try await service.exchangeCode(code, verifier: verifier), nil) }
    let askedAt = session.time.now()
    let given = try await service.exchangeCode(code, verifier: verifier, key: key, clock: session.clock)
    var tokens = service.accessOnly(given.accessToken, expiresIn: given.lifetime)
    guard let refreshToken = given.refreshToken else { return (tokens, nil) }
    tokens.refreshToken = refreshToken
    return (tokens, CompanySession.Given(tokens: given, key: key, askedAt: askedAt))
  }

  /// Gives up a sign-in in progress; what it hands back later is dropped.
  public func cancelSignIn() {
    attempt += 1
    if case .signingIn = status { set(.signedOut) }
  }

  /// Forgets the sign-in here, then ends it at the service. In this order a service that is away, or an app
  /// that closes meanwhile, never leaves the sign-in on this device. A service that is away or fails is asked once
  /// more, which nobody waits for.
  public func signOut() async {
    if case .signingIn = status { return cancelSignIn() }
    attempt += 1
    guard stored != nil else {
      // The service ended it already, or it was taken off this device by `forgetCredentials`: only the reason is left
      // to forget.
      set(.signedOut)
      return await endAtService { [session, service] in try await session?.giveBack(using: service) }
    }
    pairingAccount.invalidate()
    pairingAccount.grants.clear(ending: true)
    if renewing != nil {
      // A renewal under way ends by itself what it still gets.
      forget(nil)
      return await endAtService { [session, service] in try await session?.giveBack(using: service) }
    }
    // After a refresh in flight, so the token revoked is the newest.
    let signingOut = generation
    _ = try? await refreshing?.value
    if service.instance.isOfficial { await store.rotation.waitForRefresh() }
    guard signingOut == generation else { return }
    let accessToken = access?.token ?? stored?.accessToken
    let refreshToken = forget(nil)
    await endAtService { [service] in
      if let refreshToken {
        try await service.revoke(refreshToken)
      } else if let accessToken {
        try await service.revokeAccessToken(accessToken)
      }
    }
  }

  /// `revoke` holds on to the token and the service of the sign-in that ended, so the second try never meets the next
  /// one.
  private func endAtService(_ revoke: @escaping @Sendable () async throws -> Void) async {
    do { try await revoke() } catch {
      let isAway = error is AccountNetworkError || ((error as? AccountServiceError)?.status ?? 0) >= 500
      log(Self.notEnded(error) + (isAway ? "; asking once more" : ""))
      guard isAway else { return }
      Task { [holding, pause, log] in
        let letGo = await holding()
        do {
          try await pause(.milliseconds(1500))
          try await revoke()
        } catch {
          log(Self.notEnded(error))
        }
        await letGo()
      }
    }
  }

  private static func notEnded(_ error: any Error) -> String {
    "Signed out here, but not at the account service: \((error as? AccountServiceError)?.forLog ?? "no answer")"
  }

  /// Takes back why the last sign-in did not finish, as once the server answers again. One that began meanwhile goes
  /// on.
  public func forgetFailure() async {
    guard case .signedOut(_, .some) = status else { return }
    set(.signedOut)
    await giveBack()
  }

  /// Takes the sign-in off this device before anything else can happen, as when the app leaves its server for good.
  /// `signOut` then ends it at the service.
  public nonisolated func forgetCredentials() {
    pairingAccount.invalidate()
    if let session { return session.discard(removals: removalsAtStart) }
    do { try store.remove() } catch {
      Logger.account.error("Could not forget the sign-in: \(error.localizedDescription)")
    }
  }

  /// Ends at the company server what is gone from this device.
  private func giveBack() async {
    do { try await session?.giveBack(using: service) } catch {
      Logger.account.warning("Signed out here, but not at the company server: \(error.localizedDescription)")
    }
  }

  /// Reads the account again, refreshing the access token when needed, as the account's page does when it
  /// shows. A sign-in the service ended signs out here and says why.
  @discardableResult
  public func check() async -> AccountStatus {
    guard stored != nil, case .signedIn = status else { return status }
    let checking = generation
    do {
      var token = try await accessToken(refusing: nil)
      guard checking == generation else { return status }
      let reading: AccountReading
      do {
        reading = try await service.me(token, language: language())
      } catch let error as AccountServiceError where error.code == "invalid_token" && canRefresh {
        guard checking == generation else { return status }
        token = try await accessToken(refusing: token)
        guard checking == generation else { return status }
        reading = try await service.me(token, language: language())
      }
      guard checking == generation, var kept = stored else { return status }
      if service.instance.isOfficial, kept.account.profile.id != reading.account.profile.id {
        // A profile refresh cannot transfer this sign-in or its relay grants to another account.
        forget(.invalid)
        return status
      }
      if kept.account != reading.account {
        kept.account = reading.account
        stored = kept
        set(.signedIn(reading.account))
        do {
          if let renewing {
            try session?.update(reading.account, of: renewing)
          } else if service.instance.isOfficial {
            try store.rotation.updateProfile(reading.account, store: store, generation: storedGeneration)
          } else if let session {
            try session.update(kept, removals: removalsAtStart)
          } else {
            try store.write(kept)
          }
        } catch {
          Logger.account.error("Could not keep the account: \(error.localizedDescription)")
        }
      }
      if canRefresh { await syncClientMetadata(using: token, generation: checking) }
    } catch {
      if checking == generation { failed(error) }
    }
    return status
  }

  /// Whether the service gives new access without the browser. A company server that does not is left as it is.
  private var canRefresh: Bool { service.instance.isOfficial || renewing != nil }

  /// Syncs this app's current version, OS, arch, and installation deviceId to the account service
  /// once per sign-in generation, degrading quietly on older services or transient failures. A company
  /// server gets no deviceId, and nothing at all unless it renews sign-ins.
  public func syncClientMetadata() async {
    guard canRefresh, stored != nil, case .signedIn = status else { return }
    let currentGeneration = generation
    guard syncedMetadataGeneration != currentGeneration,
      metadataSyncUnsupportedGeneration != currentGeneration
    else { return }
    do {
      let token = try await accessToken(refusing: nil)
      await syncClientMetadata(using: token, generation: currentGeneration)
    } catch {
      // Metadata sync is best-effort and never signs the user out on transient errors.
    }
  }

  private func syncClientMetadata(using token: String, generation expected: Int) async {
    guard stored != nil,
      self.generation == expected,
      syncedMetadataGeneration != expected,
      metadataSyncUnsupportedGeneration != expected
    else { return }
    var client = client
    if !service.instance.isOfficial { client.deviceId = nil }
    do {
      try await service.updateCurrentClient(token, client: client)
      if self.generation == expected { syncedMetadataGeneration = expected }
    } catch let error as AccountServiceError where error.status == 404 || error.status == 405 {
      if self.generation == expected { metadataSyncUnsupportedGeneration = expected }
    } catch {
      Logger.account.debug("Could not sync client metadata: \(error.localizedDescription)")
    }
  }

  /// The clients signed in to the account, this one marked as `current`. Throws
  /// `AccountNotSignedIn` while signed out, and what the service answered otherwise; a sign-in the
  /// service ended signs out here, which `status` says.
  public func clients() async throws -> [AccountClient] {
    let service = service
    return try await authorized { try await service.clients($0) }
  }

  /// Signs one of the account's clients out at the service.
  public func signOutClient(_ id: String) async throws {
    let service = service
    try await authorized { try await service.signOutClient(id, accessToken: $0) }
  }

  private struct DelegationState {
    var busy = false
    var completed: UInt64 = 0
    var unsavedConflict = false
  }

  private static let delegating = Mutex<[String: DelegationState]>([:])
  private var revoked: [String: (owner: PairingAccount, nonce: Data)] = [:]

  /// Only a new target review after a revoked prepare can replace its id.
  func delegateDaemon(
    clientInfo: DaemonClientInfo, mode: DaemonDelegationMode, owner: PairingAccount,
    approval: DaemonApproval? = nil, backfill: Bool = false, isAuthorized: @Sendable () async -> Bool
  ) async throws -> DelegatedDaemon {
    // A trusted connection can outlive the computer's login. Only a new pairing may request one.
    guard !backfill else { throw CancellationError() }
    guard let host = clientInfo.verifiedHostId, !host.isEmpty, let id = owner.id,
      owner === pairingAccount, owner.isCurrent, status.account?.profile.id == id
    else { throw AccountNotSignedIn() }
    let signing = generation
    let scope = Data("\(service.base.absoluteString)\0\(id)\0\(host)".utf8)
    let key = "yuyu-daemon-retry-" + base64URL(Data(SHA256.hash(data: scope)))
    // A tap already queued when the previous attempt ended cannot inherit its result.
    var unsaved = try Self.delegating.withLock { states in
      let state = states[key] ?? DelegationState()
      guard !state.busy else { throw CancellationError() }
      if let approval {
        guard approval.owner === owner, approval.host == host, approval.order > state.completed else {
          throw CancellationError()
        }
      } else if state.unsavedConflict {
        throw CancellationError()
      }
      states[key, default: state].busy = true
      return state.unsavedConflict
    }
    var consume = approval != nil
    defer {
      Self.delegating.withLock { states in
        if consume { states[key]?.completed = DaemonApproval.next() }
        states[key]?.unsavedConflict = unsaved
        states[key]?.busy = false
      }
    }

    let original = try store.pendingDelegation(key)
    var pending = original ?? .fresh(now())
    let expired = !pending.current(at: now())
    if expired, pending.created != nil {
      // Clock rollback must not revive this request when the clock catches up.
      pending.created = nil
      try store.saveRequest(pending, for: key)
    }
    if (pending.conflict != nil || expired) && approval == nil {
      throw AccountServiceError(
        code: "device_conflict", message: "Device review required", status: 409,
        reason: pending.conflict == .revoked || pending.conflict == .unverified ? "request_revoked" : nil)
    }
    consume = true
    let proven =
      !unsaved && pending.conflict == .revoked && revoked[key]?.owner === owner
      && revoked[key]?.nonce == pending.nonce
    let replace = expired || (proven && approval?.reviewed == true)
    let deadline = ContinuousClock.now + .seconds(60)
    if replace {
      guard approval?.reviewed == true, let confirm = approval?.confirmReplacement,
        !Task.isCancelled, await isAuthorized(), owner.isCurrent, generation == signing
      else { throw CancellationError() }
      guard await confirm(expired ? .expired : .revoked), ContinuousClock.now < deadline,
        !Task.isCancelled, await isAuthorized(), generation == signing, owner.isCurrent,
        try store.pendingDelegation(key) == pending
      else { throw CancellationError() }
    }
    var request = clientInfo
    request.pendingDeviceId = nil
    let service = service
    var revokedPrepare = false
    do {
      let reservation = try await daemonRequest(owner, signing, isAuthorized) { token in
        if request.pendingDeviceId == nil {
          guard try store.pendingDelegation(key) == (original == nil ? nil : pending) else {
            throw CancellationError()
          }
          if replace {
            guard ContinuousClock.now < deadline else { throw CancellationError() }
            pending = .fresh(now())
          }
          if pending.conflict != nil || replace || unsaved { pending.conflict = .blocked }
          guard pending.current(at: now()) else { throw CancellationError() }
          if original != pending || unsaved {
            try store.saveRequest(pending, for: key, first: original == nil)
            unsaved = false
          }
          revoked[key] = nil
          request.pendingDeviceId = "d1_" + base64URL(Data(SHA256.hash(data: Data(key.utf8) + pending.nonce)))
        }
        guard pending.current(at: now()) else { throw CancellationError() }
        do {
          return try await service.prepareDaemon(token, clientInfo: request, mode: mode)
        } catch let error as AccountServiceError
          where error.status == 409 && error.code == "device_conflict" && error.reason == "request_revoked"
        {
          revokedPrepare = await isAuthorized()
          throw error
        }
      }
      guard reservation.account.id == id else { throw AccountNotSignedIn() }

      var attemptedDelivery = false
      let delivery: DaemonDelivery
      do {
        delivery = try await daemonRequest(owner, signing, isAuthorized) { token in
          // The server may consume the ticket even when the caller never sees a reply.
          attemptedDelivery = true
          do {
            return try await service.deliverDaemon(token, reservation: reservation)
          } catch let error as AccountServiceError where error.status == 401 && error.code == "invalid_token" {
            attemptedDelivery = false
            throw error
          }
        }
      } catch {
        if !attemptedDelivery {
          // Cancellation of this pairing should not cancel cleanup. Never reacquire an
          // access token from another login, or infer quota from the response.
          Task { await discard(reservation, owner: owner, signing: signing) }
        }
        throw error
      }
      guard generation == signing, owner.isCurrent, !Task.isCancelled else {
        revokeUnused(delivery.refreshToken)
        throw CancellationError()
      }
      return DelegatedDaemon(
        familyId: reservation.familyId, refreshToken: delivery.refreshToken,
        account: reservation.account, subscription: reservation.subscription)
    } catch let error as AccountServiceError where error.status == 409 && error.code == "device_conflict" {
      let canReplace =
        revokedPrepare && !Task.isCancelled && generation == signing && owner === pairingAccount && owner.isCurrent
      let conflict: AccountStore.Conflict =
        error.reason == "request_revoked" ? (canReplace ? .revoked : .unverified) : .blocked
      unsaved = true
      pending.conflict = conflict
      try store.saveRequest(pending, for: key)
      if canReplace { revoked[key] = (owner, pending.nonce) }
      unsaved = false
      throw error
    }
  }

  /// Only for a delivered credential known never to have been accepted.
  /// This must survive cancellation and must never refresh the phone login.
  func revokeUnused(_ refreshToken: String) {
    Task { [service] in try? await service.revokeUnusedDaemon(refreshToken) }
  }

  private func discard(_ reservation: DaemonReservation, owner: PairingAccount, signing: Int) async {
    guard generation == signing, owner === pairingAccount, owner.isCurrent,
      owner.id == reservation.account.id, let access
    else { return }
    try? await service.discardDaemon(access.token, reservation: reservation)
  }

  /// Only an explicit bearer rejection permits one refresh and retry. In particular,
  /// invalid_grant on handoff concerns the ticket, not the phone's OAuth family.
  private func daemonRequest<Response: Sendable>(
    _ owner: PairingAccount, _ signing: Int, _ isAuthorized: @Sendable () async -> Bool,
    send: (String) async throws -> Response
  ) async throws -> Response {
    var refused: String?
    while true {
      guard !Task.isCancelled, generation == signing, owner.isCurrent, await isAuthorized(),
        !Task.isCancelled, generation == signing, owner.isCurrent
      else { throw CancellationError() }
      let token: String
      do {
        token = try await accessToken(refusing: refused)
      } catch {
        if generation == signing { failed(error) }
        throw error
      }
      guard await isAuthorized(), !Task.isCancelled, generation == signing, owner === pairingAccount,
        owner.isCurrent, owner.id == status.account?.profile.id
      else { throw CancellationError() }
      do {
        return try await send(token)
      } catch let error as AccountServiceError
        where error.status == 401 && error.code == "invalid_token" && refused == nil
      {
        refused = token
      }
    }
  }

  /// A relay token of the account, which only the relays take, for about an hour. Throws
  /// `AccountNotSignedIn` while signed out, and what the service answered otherwise.
  public func relayToken(remoteDesktop: Bool = false) async throws -> RelayToken {
    let policy = policy()
    guard policy.allowsOfficialRelay else {
      throw InstanceEgressBlockedError(
        reason: .policyBlocked(policy.blockingReasons),
        url: service.base.appending(path: "api/v1/relay/token"))
    }
    let service = service
    return try await authorized { try await service.relayToken($0, remoteDesktop: remoteDesktop) }
  }

  private var reportSupport: PairingAccount?

  public func supportsReportAssistant(owner: PairingAccount) async -> Bool {
    guard owner === pairingAccount, owner.isCurrent, service.canAskReportAssistant,
      policy().allowsProblemReportUpload
    else { return false }
    let service = service
    let readPolicy = policy
    let supported = try? await authorized { token in
      guard owner.isCurrent, readPolicy().allowsProblemReportUpload, !Task.isCancelled else { return false }
      return await service.supportsReportAssistant(token)
    }
    guard owner === pairingAccount, owner.isCurrent else { return false }
    reportSupport = supported == true && readPolicy().allowsProblemReportUpload ? owner : nil
    return reportSupport === owner
  }

  /// Sends a problem report of this device with the account; its id. Throws `AccountNotSignedIn`
  /// while signed out, and what the service answered otherwise.
  public func submitReport(
    bundle: Data, description: String, version: String, platform: String, owner: PairingAccount? = nil,
    assistantConsent: Bool = false, submissionID: UUID? = nil
  ) async throws -> String {
    let owner = owner ?? pairingAccount
    guard owner === pairingAccount, owner.isCurrent else { throw AccountNotSignedIn() }
    let readPolicy = self.policy
    let policy = readPolicy()
    guard policy.allowsProblemReportUpload else {
      throw InstanceEgressBlockedError(
        reason: .policyBlocked(policy.blockingReasons),
        url: service.base.appending(path: "api/v1/reports"))
    }
    let service = service
    let id = reportSupport === owner ? submissionID ?? UUID() : nil
    guard !assistantConsent || id != nil else { throw AccountNotSignedIn() }
    let receipt = try await authorized(retryUnauthorized: true) {
      // Refreshing a token or retrying a refusal can outlive the reviewed account or policy.
      guard owner.isCurrent, readPolicy().allowsProblemReportUpload, !Task.isCancelled else {
        throw CancellationError()
      }
      return try await service.submitReport(
        $0, bundle: bundle, description: description, version: version, platform: platform,
        assistantConsent: assistantConsent, submissionID: id)
    }
    guard owner === pairingAccount, owner.isCurrent else { throw AccountNotSignedIn() }
    return receipt
  }

  /// Runs a request with the access token, once more with a new one when the service refused it.
  private func authorized<T: Sendable>(
    retryUnauthorized: Bool = false, _ request: @Sendable (String) async throws -> T
  ) async throws -> T {
    guard stored != nil, case .signedIn = status else { throw AccountNotSignedIn() }
    let signing = generation
    do {
      let token = try await accessToken(refusing: nil)
      guard signing == generation else { throw SignedOut() }
      let result: T
      do {
        result = try await request(token)
      } catch let error as AccountServiceError
        where error.code == "invalid_token" || (retryUnauthorized && error.code == "unauthorized")
      {
        guard signing == generation else { throw SignedOut() }
        let refreshed = try await accessToken(refusing: token)
        guard signing == generation else { throw SignedOut() }
        result = try await request(refreshed)
      }
      guard signing == generation else { throw SignedOut() }
      return result
    } catch is SignedOut {
      throw AccountNotSignedIn()
    } catch {
      guard signing == generation else { throw AccountNotSignedIn() }
      failed(error)
      throw error
    }
  }

  /// An access token for Kettu's services, refreshed when it expired or is `refused`, the one a
  /// service just refused; nil while signed out, or when none can be had now, as without the
  /// network. A sign-in the service ended signs out here, which `status` says.
  public func accessToken(refused: String? = nil) async -> String? {
    guard stored != nil, case .signedIn = status else { return nil }
    let signing = generation
    do {
      let token = try await accessToken(refusing: refused)
      return signing == generation ? token : nil
    } catch {
      if signing == generation { failed(error) }
      return nil
    }
  }

  private func accessToken(refusing refused: String?) async throws -> String {
    if renewing != nil, let session {
      defer { follow() }
      return try await session.access(refusing: refused, using: renewer)
    }
    if service.instance.isOfficial, storedGeneration != store.rotation.generation { throw SignedOut() }
    if let access, access.token != refused, access.expiresAt > now() { return access.token }
    // Other company servers never refresh tokens; expiry requires interactive re-authentication.
    if !service.instance.isOfficial || stored?.refreshToken == nil {
      throw AccountServiceError(code: "invalid_grant", message: "Access token expired.", status: 401, reason: "expired")
    }
    // Join this account's refresh. Other instances join through the shared store.
    if let refreshing { return try await refreshing.value }
    let signing = generation
    let task = Task { try await refresh(for: signing) }
    refreshing = task
    defer { if signing == generation { refreshing = nil } }
    return try await task.value
  }

  private func refresh(for refreshing: Int) async throws -> String {
    guard refreshing == generation, let id = stored?.account.profile.id else { throw SignedOut() }
    let tokens = try await store.rotation.rotate(
      store: store, service: service, generation: storedGeneration, account: id)
    guard refreshing == generation, storedGeneration == store.rotation.generation, stored != nil else {
      throw SignedOut()
    }
    stored?.refreshToken = tokens.refreshToken
    access = (tokens.accessToken, tokens.accessExpiresAt)
    return tokens.accessToken
  }

  private func keep(_ tokens: TokenSet, _ account: SignedInAccount, renewable: CompanySession.Given?) throws {
    let isOfficial = service.instance.isOfficial
    var kept = AccountStore.Stored(
      refreshToken: tokens.refreshToken,
      accessToken: isOfficial ? nil : tokens.accessToken,
      accessExpiresAt: isOfficial ? nil : tokens.accessExpiresAt,
      instanceId: service.instance.instanceId,
      origin: service.instance.origin,
      account: account)
    if renewable != nil {
      // Its access stays in memory, and what renews it with the session.
      kept.refreshToken = nil
      kept.accessToken = nil
      kept.accessExpiresAt = nil
    }
    if let session {
      renewing = try session.adopt(kept, renewable, removals: removalsAtStart)
    } else {
      storedGeneration = try store.rotation.replace(store) { try store.write(kept) }
    }
    syncedMetadataGeneration = nil
    metadataSyncUnsupportedGeneration = nil
    stored = kept
    access = renewable == nil ? (tokens.accessToken, tokens.accessExpiresAt) : nil
    isUnread = false
    set(.signedIn(account), newGeneration: true)
    guard renewing == nil else { return follow() }
    // Nothing of what was said of the sign-in before holds for this one.
    say(SignInRenewal())
    plan()
  }

  /// A refused refresh or token signs out, with the service's reason; anything else, as no
  /// network, keeps the sign-in.
  private func failed(_ error: any Error) {
    // What a renewal of a company sign-in ends, `follow` finds out. Only a request's own refusal counts here.
    guard let error = error as? AccountServiceError, !error.isOfRenewal else { return }
    let isRenewed = renewing != nil
    switch error.code {
    case "invalid_grant" where !isRenewed:
      Logger.account.warning("The account service ended the sign-in: \(error.message)")
      forget(SignedOutReason(serviceReason: error.reason))
    case "account_disabled" where !isRenewed || error.status == 403: forget(.disabled)
    // Refused right after a refresh: the service no longer knows this sign-in.
    case "invalid_token" where !isRenewed || error.status == 401:
      forget(.invalid)
      Task { await giveBack() }
    default: Logger.account.warning("Could not read the account: \(error.message)")
    }
  }

  @discardableResult
  private func forget(_ reason: SignedOutReason?) -> String? {
    guard stored != nil else { return nil }
    var token = stored?.refreshToken
    pairingAccount.invalidate()
    syncedMetadataGeneration = nil
    metadataSyncUnsupportedGeneration = nil
    stored = nil
    access = nil
    let renewed = renewing
    renewing = nil
    do {
      // One of its own only: the next one may be there already.
      if let renewed {
        session?.discard(renewed)
      } else if service.instance.isOfficial {
        token = try store.rotation.remove(store, generation: storedGeneration) ?? token
      } else if let session {
        session.discard(removals: removalsAtStart)
      } else {
        try store.remove()
      }
    } catch {
      Logger.account.error("Could not forget the sign-in: \(error.localizedDescription)")
    }
    set(.signedOut(reason: reason, failure: nil), newGeneration: true)
    say(SignInRenewal())
    plan()
    return token
  }

  // MARK: Company sign-ins that are renewed

  private var clientVersion: String { client.version ?? "1.0.0" }

  private var renewer: CompanySession.Renewer {
    CompanySession.Renewer(service: service, clientVersion: clientVersion, hold: holding)
  }

  /// Tells whether the app is in front. Only there is a company sign-in renewed by itself, before its access runs
  /// out; coming back catches up at once.
  public func setForeground(_ isInFront: Bool) async {
    guard self.isInFront != isInFront else { return }
    self.isInFront = isInFront
    if isInFront { await wake() }
    plan()
  }

  /// Renews a company sign-in now if that is due or failed before, as once the network is back or the user asks. What
  /// did not work when a sign-in began or ended is made up for as well.
  public func wake() async {
    guard let session else { return }
    session.catchUp()
    readStored()
    Task { await giveBack() }
    guard renewing != nil else { return }
    await session.renewIfDue(urgently: true, using: renewer)
    follow()
  }

  /// Replaces the device description once its installation ID can be read.
  public func describe(_ client: AccountClientInfo) { self.client = client }

  /// Takes over the sign-in the Keychain did not give at launch, if it does now.
  /// - Returns: whether there is one.
  @discardableResult
  public func readStored() -> Bool {
    guard isUnread, case .signedOut = status else { return false }
    do {
      guard let session else {
        storedGeneration = store.rotation.generation
        let kept = try store.read(now: now())
        isUnread = false
        guard let kept else { return false }
        stored = kept
        generation += 1
        set(.signedIn(kept.account))
        return true
      }
      let kept = try session.resume(now: now())
      isUnread = false
      guard let kept else { return false }
      stored = kept.record
      renewing = kept.signIn
      if let token = kept.record.accessToken, let expiresAt = kept.record.accessExpiresAt {
        access = (token, expiresAt)
      }
      set(.signedIn(kept.record.account), newGeneration: true)
      follow()
      return true
    } catch {
      return false
    }
  }

  /// What there is to say of the renewal of a company sign-in now, then each change.
  public nonisolated func renewals() -> AsyncStream<SignInRenewal> {
    let (stream, continuation) = AsyncStream<SignInRenewal>.makeStream()
    let id = UUID()
    Task { await self.watchRenewal(id, continuation) }
    continuation.onTermination = { _ in Task { await self.unwatchRenewal(id) } }
    return stream
  }

  private func watchRenewal(_ id: UUID, _ continuation: AsyncStream<SignInRenewal>.Continuation) {
    renewalWatchers[id] = continuation
    continuation.yield(renewal)
  }

  private func unwatchRenewal(_ id: UUID) { renewalWatchers[id] = nil }

  private func say(_ next: SignInRenewal) {
    guard next != renewal else { return }
    renewal = next
    for watcher in renewalWatchers.values { watcher.yield(next) }
  }

  /// Takes over what became of the company sign-in, whoever renewed, replaced or ended it.
  private func follow() {
    guard let session, let renewing else { return }
    let view = session.view()
    guard view.signIn == renewing else {
      guard let next = view.signIn, let account = view.account else {
        forget(view.ended)
        return
      }
      self.renewing = next
      stored?.account = account
      set(.signedIn(account), newGeneration: true)
      return follow()
    }
    say(view.renewal)
    plan()
  }

  /// Sets the timer for what comes next of the company sign-in.
  private func plan() {
    guard isInFront, renewing != nil, let session, let due = session.nextWake() else {
      timer?.task.cancel()
      timer = nil
      return
    }
    // One that is due sooner plans again anyway, so not every request sets a new one.
    if let timer, timer.due <= due { return }
    timer?.task.cancel()
    let at = max(due, session.time.now() + .seconds(1))
    let task = Task { [weak self] in
      guard (try? await session.time.sleep(at)) != nil else { return }
      await self?.timeCame()
    }
    timer = (due, task)
  }

  private func timeCame() async {
    // Given up or replaced just as it went off.
    guard !Task.isCancelled else { return }
    if renewing != nil, let session { await session.renewIfDue(using: renewer) }
    // Kept until now, since anyone who looks before the renewal is under way would set one more.
    if !Task.isCancelled { timer = nil }
    follow()
  }

  @discardableResult
  private func set(_ next: AccountStatus, newGeneration: Bool = false) -> AccountStatus {
    // A company sign-in can replace a live one with the same profile. End its work and notify
    // followers even when the visible status is identical. An ordinary refresh keeps its owner.
    if newGeneration {
      generation += 1
      // yuyu: Only the actor's waiters change here. The shared store still owns rotation.
      refreshing = nil
    }
    if newGeneration || next != status {
      if newGeneration || next.account?.profile.id != status.account?.profile.id {
        let owner = store.owner(stored, instance: service.instance, generation: storedGeneration, policy: policy)
        pairing.withLock { current in
          current.invalidate()
          current = owner
        }
      }
      status = next
      for watcher in watchers { watcher.continuation.yield(next) }
    }
    return status
  }
}

/// The app is not signed in to Kettu, or stopped being so while a request was out.
public struct AccountNotSignedIn: Error, Hashable, Sendable {
  public init() {}
}

/// The user closed the website's sign-in before it handed back.
public struct SignInCancelled: Error, Hashable, Sendable {
  public init() {}
}

extension Logger {
  static let account = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "account")
}

/// One rotation per official Keychain item. Company sign-ins use CompanySession instead.
private final class AccountRefresh: Sendable {
  private struct Key: Hashable {
    let item: String
    let service: String?
    let group: String?
    let suffix: String?
    let object: ObjectIdentifier?
  }

  private struct Entry {
    weak var owner: AnyObject?
    let rotation: AccountRefresh
  }

  private static let registry = Mutex<[Key: Entry]>([:])

  static func shared(_ store: any SecretStore, item: String) -> AccountRefresh {
    let keychain = store as? KeychainStore
    guard keychain != nil || type(of: store) is AnyClass else { return AccountRefresh() }
    let key = Key(
      item: item, service: keychain?.service, group: keychain?.accessGroup,
      suffix: keychain?.sharedAccessGroupSuffix, object: keychain == nil ? ObjectIdentifier(store as AnyObject) : nil)
    return registry.withLock { entries in
      if let entry = entries[key], keychain != nil || entry.owner != nil { return entry.rotation }
      let entry = Entry(owner: keychain == nil ? store as AnyObject : nil, rotation: AccountRefresh())
      entries[key] = entry
      return entry.rotation
    }
  }

  private struct State {
    var generation = UUID()
    weak var grants: RelayCredentials?
    var flight: Task<TokenSet, any Error>?
    // Keep an unsaved replacement only in this process. After a restart the service
    // decides whether the saved token can still be exchanged.
    var pending: (saved: String, latest: String)?

    mutating func persist(
      _ latest: String, replacing saved: String, in record: AccountStore.Stored, store: AccountStore
    ) {
      var updated = record
      updated.refreshToken = latest
      do {
        try store.write(updated)
        grants?.rotate(to: latest)
        pending = nil
      } catch {
        pending = (saved, latest)
        Logger.account.error("Could not save the refreshed sign-in")
      }
    }
  }

  private let state = Mutex(State())
  var generation: UUID { state.withLock { $0.generation } }

  func grants(for generation: UUID, store: AccountStore, binding: RelayCredentials.Binding) -> RelayCredentials {
    state.withLock { state in
      guard state.generation == generation else { return RelayCredentials() }
      if let grants = state.grants {
        if grants.matches(binding) { return grants }
        // Another reader may have rotated the sign-in between the launch read and this lock.
        guard let latest = try? store.read(), let refresh = latest.refreshToken,
          latest.account.profile.id == binding.account
        else { return RelayCredentials() }
        var current = binding
        current.login = Data(SHA256.hash(data: Data(refresh.utf8)))
        if grants.matches(current) { return grants }
        guard current == binding else { return RelayCredentials() }
        grants.clear(ending: true)
      }
      let grants = RelayCredentials(vault: store.relayVault, binding: binding, uptime: store.relayUptime)
      state.grants = grants
      return grants
    }
  }

  func replace(_ store: AccountStore, _ write: () throws -> Void) throws -> UUID {
    try state.withLock { state in
      try write()
      if let grants = state.grants { grants.clear(ending: true) } else { store.relayVault.remove() }
      state = State()
      return state.generation
    }
  }

  func updateProfile(_ account: SignedInAccount, store: AccountStore, generation: UUID) throws {
    try state.withLock { state in
      guard generation == state.generation, var current = try store.read(),
        current.account.profile.id == account.profile.id
      else { return }
      current.account = account
      try store.write(current)
    }
  }

  func waitForRefresh() async {
    let task = state.withLock { $0.flight }
    _ = try? await task?.value
  }

  func remove(_ store: AccountStore, generation: UUID?) throws -> String? {
    try state.withLock { state in
      guard generation == nil || generation == state.generation else { return nil }
      let token = state.pending?.latest ?? (try? store.read())?.refreshToken
      if let grants = state.grants {
        grants.clear(ending: true)
      } else if store.session == nil {
        store.relayVault.remove()
      }
      try store.deleteItem()
      state = State()
      return token
    }
  }

  func rotate(store: AccountStore, service: AccountService, generation: UUID, account: String) async throws -> TokenSet
  {
    let task = try state.withLock { state -> Task<TokenSet, any Error> in
      guard generation == state.generation else { throw CancellationError() }
      if let flight = state.flight { return flight }
      guard let record = try store.read(), record.account.profile.id == account,
        let saved = record.refreshToken
      else { throw CancellationError() }
      let token = state.pending?.latest ?? saved
      if let pending = state.pending {
        guard pending.saved == saved else { throw CancellationError() }
        state.persist(token, replacing: saved, in: record, store: store)
      }
      let expected = state.pending?.saved ?? token
      let flight = Task { [self] in
        let tokens: TokenSet
        do {
          tokens = try await service.refresh(token)
        } catch {
          self.state.withLock { state in
            if generation == state.generation { state.flight = nil }
          }
          throw error
        }
        return try self.state.withLock { state in
          guard generation == state.generation else {
            if let token = tokens.refreshToken { Task { try? await service.revoke(token) } }
            throw CancellationError()
          }
          defer { state.flight = nil }
          guard let next = tokens.refreshToken else { throw CancellationError() }
          // Preserve profile edits made while the request was in flight.
          let current: AccountStore.Stored?
          do {
            current = try store.read()
          } catch {
            state.pending = (expected, next)
            return tokens
          }
          guard let current, current.account.profile.id == account, current.refreshToken == expected
          else { throw CancellationError() }
          state.persist(next, replacing: expected, in: current, store: store)
          return tokens
        }
      }
      state.flight = flight
      return flight
    }
    return try await task.value
  }
}
