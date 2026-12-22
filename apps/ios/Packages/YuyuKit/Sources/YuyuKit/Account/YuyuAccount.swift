import CryptoKit
import Foundation
import Synchronization
import os

/// What this device keeps of its sign-in: the refresh token (hosted) or short-lived access token
/// (self-hosted), and the account as last read so the app shows it at once. Isolated per instance
/// in the keychain, readable only on this device after it was first unlocked, never in a backup.
public final class AccountStore: Sendable {
  struct Stored: Codable, Hashable, Sendable {
    var refreshToken: String?
    var accessToken: String?
    var accessExpiresAt: Date?
    var instanceId: String?
    var origin: String?
    var account: SignedInAccount
  }

  private static let legacyItem = "kettu-account"
  private let item: String
  private let scope: InstanceStorageScope?
  private let store: any SecretStore
  private let voiceStore: (any SecretStore)?
  private let defaults: @Sendable () -> UserDefaults

  public convenience init(scope: InstanceStorageScope? = nil) {
    self.init(
      store: KeychainStore(service: "sh.kettu.ios"),
      voiceStore: (scope?.isOfficial ?? true) ? KeychainStore(service: VoiceInputStorage.service) : nil,
      scope: scope)
  }

  public init(
    store: any SecretStore,
    voiceStore: (any SecretStore)? = nil,
    defaults: @escaping @Sendable () -> UserDefaults = { .standard },
    scope: InstanceStorageScope? = nil
  ) {
    self.store = store
    self.voiceStore = voiceStore
    self.defaults = defaults
    self.scope = scope
    self.item = scope?.keychainAccount ?? Self.legacyItem
  }

  func read(now: Date = .now) throws -> Stored? {
    guard let data = try store.read(account: item) else { return nil }
    let decoded = try JSONDecoder().decode(Stored.self, from: data)
    if let scope, !scope.isOfficial {
      guard decoded.origin == scope.expectedOrigin,
        decoded.instanceId?.lowercased() == scope.expectedInstanceId?.lowercased()
      else {
        return nil
      }
      // Self-hosted credentials have no refresh token; discard expired access tokens on read.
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

  /// Removes this instance's sign-in from the Keychain.
  public func remove() throws {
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
    try store.delete(account: item)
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
  private struct State {
    var current = true
    var ended: [UUID: @Sendable () -> Void] = [:]
  }

  private let state = Mutex(State())

  fileprivate init(_ id: String?) { self.id = id }

  public var isCurrent: Bool { state.withLock { $0.current } }

  /// A sign-out starts before the network revoke completes. Stop account-bound activity then.
  public func observeEnd(_ id: UUID, _ handler: @escaping @Sendable () -> Void) -> Bool {
    state.withLock {
      guard $0.current else { return false }
      $0.ended[id] = handler
      return true
    }
  }

  public func removeObserver(_ id: UUID) {
    state.withLock { $0.ended[id] = nil }
  }

  fileprivate func invalidate() {
    let observers = state.withLock { state in
      state.current = false
      defer { state.ended.removeAll() }
      return Array(state.ended.values)
    }
    for handler in observers { handler() }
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
/// service. The access token is kept only in memory.
public actor YuyuAccount {
  /// Opens the website's sign-in at a URL and returns the URL it hands back with the app's scheme;
  /// throws `SignInCancelled` when the user closed it.
  public typealias WebSignIn = @Sendable (URL) async throws -> URL

  public private(set) var status: AccountStatus
  /// The status the sign-in kept on this device gave at launch, readable at once.
  public nonisolated let launchStatus: AccountStatus

  private nonisolated let pairing: Mutex<PairingAccount>
  public nonisolated var pairingAccount: PairingAccount { pairing.withLock { $0 } }

  private let service: AccountService
  private let store: AccountStore
  private let client: AccountClientInfo
  /// Read each time it counts, since a policy can expire or change while the app runs.
  private let policy: @Sendable () -> InstancePolicy
  private let language: @Sendable () -> String
  private var stored: AccountStore.Stored?
  private var access: (token: String, expiresAt: Date)?
  private var refreshing: Task<String, any Error>?
  /// Changes whenever the sign-in is replaced or forgotten, so late answers are dropped.
  private var generation = 0
  private var syncedMetadataGeneration: Int?
  private var metadataSyncUnsupportedGeneration: Int?
  private var watchers: [UUID: AsyncStream<AccountStatus>.Continuation] = [:]
  private let now: @Sendable () -> Date

  /// The sign-in went while a request was out, as by Sign out.
  private struct SignedOut: Error {}

  /// - Parameters:
  ///   - client: how the account page lists this device.
  ///   - language: `en` or `zh-CN`, for the website's pages and the plan's name.
  public init(
    service: AccountService,
    store: AccountStore = AccountStore(),
    client: AccountClientInfo,
    policy: (@Sendable () -> InstancePolicy)? = nil,
    language: @escaping @Sendable () -> String,
    now: @escaping @Sendable () -> Date = Date.init
  ) {
    self.service = service
    self.store = store
    self.client = client
    self.policy =
      policy ?? {
        InstancePolicy.evaluate(instance: service.instance, appVersion: client.version ?? "1.0.0", at: now())
      }
    self.language = language
    self.now = now
    do {
      stored = try store.read(now: now())
      if let kept = stored, let token = kept.accessToken, let expiresAt = kept.accessExpiresAt, expiresAt > now() {
        access = (token, expiresAt)
      }
    } catch {
      Logger.account.error("Could not read the sign-in: \(error.localizedDescription)")
      stored = nil
    }
    status = stored.map { .signedIn($0.account) } ?? .signedOut
    launchStatus = status
    pairing = Mutex(PairingAccount(status.account?.profile.id))
  }

  /// When the current short-lived access token expires, if one is held (useful for self-hosted UI).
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
    watchers[id] = continuation
    continuation.yield(status)
  }

  private func unwatch(_ id: UUID) { watchers[id] = nil }

  /// A page of the website in the app's language, as `/account/` or `/account/devices/`.
  public nonisolated func page(_ path: String) -> URL { service.page(path, language: language()) }

  /// The section of the website that deletes the account, in the app's language.
  public nonisolated var deletionPage: URL { service.deletionPage(language: language()) }

  /// Signs in through the website (hosted) or company OIDC provider (self-hosted), opened with `web`,
  /// and returns how it ended. Cancelling the task, or the user closing the page, leaves the app signed out
  /// without a failure.
  public func signIn(with web: WebSignIn) async -> AccountStatus {
    guard case .signedOut = status else { return status }
    let policy = policy()
    if !policy.canSignIn {
      if policy.requiresUpgrade {
        return set(.signedOut(reason: nil, failure: .upgradeRequired))
      }
      if policy.blockingReasons.contains(.certificateChanged) {
        return set(.signedOut(reason: nil, failure: .certificateChanged))
      }
      return set(.signedOut(reason: nil, failure: .policyBlocked))
    }

    let pkce = PKCE()
    let state = randomToken(bytes: 24)
    let url: URL
    if service.instance.mode == .selfHosted {
      guard let oidc = service.instance.oidcProvider,
        let startPath = oidc.start,
        let built = service.oidcSignInURL(
          startPath: startPath,
          challenge: pkce.challenge,
          state: state,
          clientVersion: client.version ?? "1.0.0",
          allowLoopbackHTTP: service.base.scheme?.lowercased() == "http")
      else {
        return set(.signedOut(reason: nil, failure: .policyBlocked))
      }
      url = built
    } else {
      url = service.signInURL(challenge: pkce.challenge, state: state, client: client, language: language())
    }

    generation += 1
    let signing = generation
    set(.signingIn)
    let callback: URL
    do {
      callback = try await web(url)
    } catch {
      guard generation == signing else { return status }
      if error is SignInCancelled || error is CancellationError { return set(.signedOut) }
      Logger.account.error("The web sign-in did not open: \(error.localizedDescription)")
      return set(.signedOut(reason: nil, failure: .local))
    }
    guard generation == signing else { return status }
    let query = Dictionary(
      (URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value) },
      uniquingKeysWith: { first, _ in first })
    guard query["state"] == state else {
      Logger.account.error("The sign-in came back with another state")
      return set(.signedOut(reason: nil, failure: .service))
    }
    switch query["error"] ?? nil {
    case nil: break
    case "access_denied": return set(.signedOut)
    // The website hands this back when the user leaves its full-devices step.
    case "device_limit": return set(.signedOut(reason: nil, failure: .deviceLimit))
    case "client_upgrade_required": return set(.signedOut(reason: nil, failure: .upgradeRequired))
    case "account_disabled": return set(.signedOut(reason: nil, failure: .disabled))
    case "group_not_allowed": return set(.signedOut(reason: nil, failure: .notAllowed))
    case "provider_failed": return set(.signedOut(reason: nil, failure: .providerFailed))
    case let error?:
      Logger.account.error("The sign-in came back with \(error)")
      return set(.signedOut(reason: nil, failure: .service))
    }
    guard let code = query["code"] ?? nil, !code.isEmpty else {
      return set(.signedOut(reason: nil, failure: .service))
    }
    var tokens: TokenSet?
    do {
      let exchanged = try await service.exchangeCode(code, verifier: pkce.verifier)
      tokens = exchanged
      let reading = try await service.me(exchanged.accessToken, language: language())
      // Cancelled while the code was exchanged: the new sign-in is ended at once.
      guard generation == signing, !Task.isCancelled else { throw SignedOut() }
      try keep(exchanged, reading.account)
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
      guard generation == signing else { return status }
      if error is SignedOut || error is CancellationError { return set(.signedOut) }
      Logger.account.error("Could not finish signing in: \(error.localizedDescription)")
      return set(.signedOut(reason: nil, failure: SignInFailure(error)))
    }
    return status
  }

  /// Gives up a sign-in in progress; what it hands back later is dropped.
  public func cancelSignIn() {
    guard case .signingIn = status else { return }
    generation += 1
    set(.signedOut)
  }

  /// Forgets the sign-in here, then ends it at the service. In this order a service that is away, or an app
  /// that closes meanwhile, never leaves the sign-in on this device.
  public func signOut() async {
    if case .signingIn = status { return cancelSignIn() }
    guard stored != nil else {
      // The service ended it already: only the reason is left to forget.
      set(.signedOut)
      return
    }
    pairingAccount.invalidate()
    // After a refresh in flight, so the token revoked is the newest.
    _ = try? await refreshing?.value
    let refreshToken = stored?.refreshToken
    let accessToken = access?.token ?? stored?.accessToken
    forget(nil)
    do {
      if let refreshToken {
        try await service.revoke(refreshToken)
      } else if let accessToken {
        try await service.revokeAccessToken(accessToken)
      }
    } catch {
      Logger.account.warning("Signed out here, but not at the account service: \(error.localizedDescription)")
    }
  }

  /// Reads the account again, refreshing the access token when needed (hosted only), as the account's
  /// page does when it shows. A sign-in the service ended signs out here and says why.
  @discardableResult
  public func check() async -> AccountStatus {
    guard stored != nil, case .signedIn = status else { return status }
    let checking = generation
    do {
      var token = try await accessToken(refusing: nil)
      let reading: AccountReading
      do {
        reading = try await service.me(token, language: language())
      } catch let error as AccountServiceError where error.code == "invalid_token" && service.instance.mode == .hosted {
        token = try await accessToken(refusing: token)
        reading = try await service.me(token, language: language())
      }
      guard checking == generation, var kept = stored else { return status }
      if kept.account != reading.account {
        kept.account = reading.account
        stored = kept
        set(.signedIn(reading.account))
        do { try store.write(kept) } catch {
          Logger.account.error("Could not keep the account: \(error.localizedDescription)")
        }
      }
      if service.instance.mode == .hosted {
        await syncClientMetadata(using: token, generation: checking)
      }
    } catch {
      failed(error)
    }
    return status
  }

  /// Syncs this app's current version, OS, arch, and installation deviceId to the account service
  /// once per sign-in generation (hosted mode only), degrading quietly on older services or transient failures.
  public func syncClientMetadata() async {
    guard service.instance.mode == .hosted, stored != nil, case .signedIn = status else { return }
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

  /// Sends a problem report of this device with the account; its id. Throws `AccountNotSignedIn`
  /// while signed out, and what the service answered otherwise.
  public func submitReport(bundle: Data, description: String, version: String, platform: String) async throws
    -> String
  {
    let policy = policy()
    guard policy.allowsProblemReportUpload else {
      throw InstanceEgressBlockedError(
        reason: .policyBlocked(policy.blockingReasons),
        url: service.base.appending(path: "api/v1/reports"))
    }
    let service = service
    return try await authorized(retryUnauthorized: true) {
      try await service.submitReport(
        $0, bundle: bundle, description: description, version: version, platform: platform)
    }
  }

  /// Runs a request with the access token, once more with a new one when the service refused it.
  private func authorized<T: Sendable>(
    retryUnauthorized: Bool = false, _ request: @Sendable (String) async throws -> T
  ) async throws -> T {
    guard stored != nil, case .signedIn = status else { throw AccountNotSignedIn() }
    let signing = generation
    do {
      let token = try await accessToken(refusing: nil)
      do {
        return try await request(token)
      } catch let error as AccountServiceError
        where error.code == "invalid_token" || (retryUnauthorized && error.code == "unauthorized")
      {
        guard signing == generation else { throw SignedOut() }
        return try await request(try await accessToken(refusing: token))
      }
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
    do {
      return try await accessToken(refusing: refused)
    } catch {
      failed(error)
      return nil
    }
  }

  private func accessToken(refusing refused: String?) async throws -> String {
    if let access, access.token != refused, access.expiresAt > now() { return access.token }
    // Self-hosted instances never refresh tokens; expiry requires interactive re-authentication.
    if service.instance.mode == .selfHosted || stored?.refreshToken == nil {
      throw AccountServiceError(code: "invalid_grant", message: "Access token expired.", status: 401, reason: "expired")
    }
    // One refresh at a time: each use of the refresh token replaces it, and a second use of the
    // old one makes the service sign this device out.
    if let refreshing { return try await refreshing.value }
    let task = Task { try await refresh() }
    refreshing = task
    defer { refreshing = nil }
    return try await task.value
  }

  private func refresh() async throws -> String {
    guard let token = stored?.refreshToken else { throw SignedOut() }
    let refreshing = generation
    let tokens = try await service.refresh(token)
    guard refreshing == generation, var kept = stored else {
      let service = service
      if let refreshToken = tokens.refreshToken {
        Task { try? await service.revoke(refreshToken) }
      }
      throw SignedOut()
    }
    kept.refreshToken = tokens.refreshToken
    stored = kept
    access = (tokens.accessToken, tokens.accessExpiresAt)
    // If this fails, the next launch sends the old token, which signs this device out.
    do { try store.write(kept) } catch {
      Logger.account.error("Could not keep the new refresh token: \(error.localizedDescription)")
    }
    return tokens.accessToken
  }

  private func keep(_ tokens: TokenSet, _ account: SignedInAccount) throws {
    let isSelfHosted = service.instance.mode == .selfHosted
    let kept = AccountStore.Stored(
      refreshToken: tokens.refreshToken,
      accessToken: isSelfHosted ? tokens.accessToken : nil,
      accessExpiresAt: isSelfHosted ? tokens.accessExpiresAt : nil,
      instanceId: service.instance.instanceId,
      origin: service.instance.origin,
      account: account)
    try store.write(kept)
    generation += 1
    syncedMetadataGeneration = nil
    metadataSyncUnsupportedGeneration = nil
    stored = kept
    access = (tokens.accessToken, tokens.accessExpiresAt)
    set(.signedIn(account))
  }

  /// A refused refresh or token signs out, with the service's reason; anything else, as no
  /// network, keeps the sign-in.
  private func failed(_ error: any Error) {
    guard let error = error as? AccountServiceError else { return }
    switch error.code {
    case "invalid_grant":
      Logger.account.warning("The account service ended the sign-in: \(error.message)")
      forget(SignedOutReason(serviceReason: error.reason))
    case "account_disabled": forget(.disabled)
    // Refused right after a refresh: the service no longer knows this sign-in.
    case "invalid_token": forget(.invalid)
    default: Logger.account.warning("Could not read the account: \(error.message)")
    }
  }

  private func forget(_ reason: SignedOutReason?) {
    guard stored != nil else { return }
    pairingAccount.invalidate()
    generation += 1
    syncedMetadataGeneration = nil
    metadataSyncUnsupportedGeneration = nil
    stored = nil
    access = nil
    do { try store.remove() } catch {
      Logger.account.error("Could not forget the sign-in: \(error.localizedDescription)")
    }
    set(.signedOut(reason: reason, failure: nil))
  }

  @discardableResult
  private func set(_ next: AccountStatus) -> AccountStatus {
    if next != status {
      if next.account?.profile.id != status.account?.profile.id {
        pairing.withLock { current in
          current.invalidate()
          current = PairingAccount(next.account?.profile.id)
        }
      }
      status = next
      for watcher in watchers.values { watcher.yield(next) }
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
