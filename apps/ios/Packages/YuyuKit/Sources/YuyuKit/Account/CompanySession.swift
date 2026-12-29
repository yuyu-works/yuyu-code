import Foundation
import Synchronization
import os

/// The clocks a company sign-in goes by. Tests bring their own.
struct SessionTime: Sendable {
  /// Runs on while the device sleeps, and nobody can set it.
  var now: @Sendable () -> ContinuousClock.Instant = { .now }
  /// What the device shows, which can be off.
  var date: @Sendable () -> Date = { .now }
  var sleep: @Sendable (_ until: ContinuousClock.Instant) async throws -> Void = {
    try await Task.sleep(until: $0, clock: .continuous)
  }
  var random: @Sendable () -> Double = { .random(in: 0..<1) }
}

/// The sign-in to one company server, renewed without the browser for as long as the server allows.
///
/// All of the app shares one of these for each Keychain item. A refresh token works once, and the server ends a
/// sign-in whose token comes back late, so there is one renewal at a time, what it gives is saved before anything
/// uses it, and one whose answer got lost is made again in time. Only the server's word ends a sign-in: one that does
/// not answer, or cannot tell for now, never costs it. The access token stays in memory.
final class CompanySession: Sendable {
  typealias Instant = ContinuousClock.Instant

  /// How an account asks its server for a renewal.
  struct Renewer: Sendable {
    let service: AccountService
    let clientVersion: String
    /// Keeps the app running, also off the screen, until what this returns is called.
    let hold: @Sendable () async -> (@Sendable () async -> Void)
  }

  /// What there is of the sign-in now.
  struct View: Sendable {
    /// Nil once it is over here.
    var signIn: UUID?
    var account: SignedInAccount?
    /// Why the server ended the last one.
    var ended: SignedOutReason?
    var renewal = SignInRenewal()
  }

  private struct SignIn {
    let id = UUID()
    let key: SessionKey
    /// As it is in the Keychain. Without a refresh token the server renews it no more, and the item is gone.
    var record: AccountStore.Stored
    var access: Access?
    var renewal: Task<Void, Never>?
    /// Why the last renewal failed; nil once one went through.
    var failure: (error: any Error, trouble: RenewalTrouble?)?
    /// How many failed in a row.
    var failures = 0
    /// The next try, unless something asks for one sooner.
    var retryAt: Instant?
    /// No try at all before this, as the server asked.
    var notBefore: Instant?
    /// Since when the server may have taken the refresh token, with the new one lost on its way.
    var maybeTaken: Instant?
    /// How often it came to that since the last renewal that went through.
    var doubts = 0
  }

  private struct Access {
    var token: String
    var until: Instant
    /// When to renew it; nil where that would not add anything.
    var renewAt: Instant?
  }

  /// A credential that is gone from this device and still counts at the server.
  private enum Unrevoked {
    case refresh(String)
    case access(String)
  }

  private struct State {
    var signIn: SignIn?
    // A short-lived sign-in has no renewable session id. Count every replacement, even for the same user.
    var signInRevision = 0
    var removals = 0
    var ended: SignedOutReason?
    var unrevoked: [Unrevoked] = []
    /// The Keychain refused the last change, so it does not hold what there is here.
    var isBehind = false
    var observers: [UUID: @Sendable () -> Void] = [:]
  }

  private enum Answer {
    case renewed(SessionTokens)
    case over(SignedOutReason)
    /// The server renews no more. The access it gave still counts.
    case off
    case failed(Failure)
  }

  /// Why there are no new tokens, though the sign-in goes on.
  private struct Failure {
    enum Kind {
      /// Nothing of the server's own came back, so it may or may not have taken the token.
      case lost
      /// The server failed, which can be after it took the token.
      case broken
      /// Another renewal of this sign-in is under way, as one whose connection broke.
      case busy
      /// The server asks for no request at all for a while.
      case limited
      /// It says nothing of the token, as when nothing went out, or when the server cannot reach the company's
      /// sign-in service, which it asks before it takes a token, and again about one it took a minute ago.
      case other
    }

    let kind: Kind
    let error: any Error
    /// Nil for one that passes, or that has words of its own.
    var trouble: RenewalTrouble?
    /// How long to wait at least.
    var wait: Duration = .zero
  }

  /// What comes after an answer.
  private enum Next {
    /// The same renewal asks again, and everyone goes on waiting for it.
    case again(after: Duration)
    /// Another one has to follow then, whether the app is still in front or not.
    case resend(at: Instant)
    case nothing
  }

  /// Access counts as over this much sooner, for the time a request is on its way.
  private static let margin: TimeInterval = 5
  private static let longestLead: TimeInterval = 180
  /// Spreads the renewals of an office that signed in at the same time.
  private static let spread: TimeInterval = 30
  /// However short the access, the app by itself renews it no more often.
  private static let shortestPace: Duration = .seconds(15)
  private static let pauses: [Duration] = [.seconds(30), .seconds(60), .seconds(120), .seconds(300)]
  /// How long a token whose answer got lost is sent again and again: about as long as iOS lets the app go on off the
  /// screen. The server takes it for two minutes, and any later for a copy.
  private static let resendWindow: Duration = .seconds(28)
  /// When it is sent once more at the latest, however long the pauses are by then. A server that is away for longer
  /// is left in peace after a few of these.
  private static let lastCall: Duration = .seconds(110)
  private static let mostLastCalls = 3
  /// When to send it, counted from when the server may have taken it, after once at once. The server allows six
  /// renewals a minute.
  private static let resends: [Duration] = [.seconds(5), .seconds(15), .seconds(25)]
  /// How long everyone goes on waiting for a renewal of this sign-in that the server is still at.
  private static let patience: Duration = .seconds(3)
  private static let soon: TimeInterval = 3600

  let time: SessionTime
  let clock: ServerClock
  private let store: any SecretStore
  let scope: InstanceStorageScope
  private let state = Mutex(State())

  init(store: any SecretStore, scope: InstanceStorageScope, time: SessionTime = SessionTime()) {
    self.store = store
    self.scope = scope
    self.time = time
    clock = ServerClock(date: time.date)
  }

  private static let shared = Mutex<[String: CompanySession]>([:])

  /// The one the whole app uses for `scope`.
  static func shared(_ scope: InstanceStorageScope, in store: any SecretStore) -> CompanySession {
    shared.withLock { sessions in
      if let session = sessions[scope.keychainAccount] { return session }
      let session = CompanySession(store: store, scope: scope)
      sessions[scope.keychainAccount] = session
      return session
    }
  }

  /// Takes what is left of sign-ins to other company servers than the one of `scope` off this device.
  /// - Parameter items: the names of all that `store` holds.
  static func removeOthers(than scope: InstanceStorageScope, of items: [String], in store: any SecretStore) {
    for item in items where item.hasPrefix(InstanceStorageScope.companyAccountPrefix) && item != scope.keychainAccount {
      // Through its session, if there is one: a renewal under way must not bring it back.
      if let session = shared.withLock({ $0[item] }) { session.discard() }
      do { try store.delete(account: item) } catch {
        Logger.account.error("Could not remove an old company sign-in: \(error.localizedDescription)")
      }
    }
  }

  // MARK: The sign-in on this device

  var signInRevision: Int { state.withLock { $0.signInRevision } }
  var removals: Int { state.withLock { $0.removals } }

  /// The old address may still have its own browser sign-in or account read in flight.
  static func retirePreviousAddress(_ key: String) {
    let session = shared.withLock { $0[InstanceStorageScope.companyAccountPrefix + key] }
    session?.discard(removing: true)
  }

  /// Only the local registry commit runs under this lock, never a network request or a queue drain.
  func commitRemoval(ifUnchanged revision: Int, _ remove: () throws -> ServerInstance) throws -> ServerInstance {
    try state.withLock { state in
      guard state.signInRevision == revision else { throw InstanceStoreError.notFound }
      let removed = try remove()
      state.signInRevision += 1
      state.removals += 1
      return removed
    }
  }

  private var item: String { scope.keychainAccount }

  /// What this device has: the sign-in at hand, or what the Keychain holds. One that is renewed comes by its id and
  /// without its secrets.
  func resume(now: Date) throws -> (record: AccountStore.Stored, signIn: UUID?)? {
    try state.withLock { state in
      if state.signIn == nil {
        // What could not be removed is no sign-in any more.
        guard !state.isBehind, let data = try store.read(account: item),
          let record = try AccountStore.decode(data, for: scope, now: now)
        else { return nil }
        guard record.refreshToken != nil, let key = record.session.flatMap({ SessionKey(seed: $0.key) }) else {
          return (record, nil)
        }
        state.signIn = SignIn(key: key, record: record)
      }
      guard let signIn = state.signIn else { return nil }
      var record = signIn.record
      record.refreshToken = nil
      record.session = nil
      return (record, signIn.id)
    }
  }

  /// Whether the Keychain takes a secret and gives it back now. A sign-in it could not hold is not made to be
  /// renewed.
  func canKeep() -> Bool {
    let probe = item + "-probe"
    let secret = Data(randomToken(bytes: 16).utf8)
    defer { try? store.delete(account: probe) }
    do {
      try store.write(secret, account: probe)
      return try store.read(account: probe) == secret
    } catch {
      return false
    }
  }

  /// What the server gave for a code, asked for it at `askedAt`.
  struct Given: Sendable {
    let tokens: SessionTokens
    let key: SessionKey
    let askedAt: Instant
  }

  /// Keeps a new sign-in in place of the one before, which `giveBack` then ends at the server.
  /// - Parameter given: nil for a sign-in the server does not renew, which `record` then holds all of.
  /// - Returns: the id of a sign-in that is renewed.
  func adopt(_ record: AccountStore.Stored, _ given: Given?, removals: Int) throws -> UUID? {
    defer { changed() }
    var record = record
    if let given {
      record.refreshToken = given.tokens.refreshToken
      record.session = AccountStore.Session(
        key: given.key.seed, endsAt: given.tokens.endsIn.map { time.date().addingTimeInterval($0) })
    }
    return try state.withLock { [record] state in
      // A browser reply from before removal cannot start a session on a later visit.
      guard removals == state.removals else { throw CancellationError() }
      try store.write(JSONEncoder().encode(record), account: item)
      state.signInRevision += 1
      state.isBehind = false
      if let before = state.signIn { state.unrevoked.append(contentsOf: Self.leftover(of: before)) }
      state.ended = nil
      state.signIn = given.map { given in
        var signIn = SignIn(key: given.key, record: record)
        signIn.access = access(given.tokens, askedAt: given.askedAt)
        return signIn
      }
      return state.signIn?.id
    }
  }

  /// A short-lived sign-in can receive a profile update after removal and another sign-in.
  func update(_ record: AccountStore.Stored, removals: Int) throws {
    try state.withLock { state in
      guard state.removals == removals, state.signIn == nil else { return }
      try store.write(JSONEncoder().encode(record), account: item)
    }
  }

  /// Keeps the account as the server describes it now.
  func update(_ account: SignedInAccount, of id: UUID) throws {
    try state.withLock { state in
      guard var signIn = state.signIn, signIn.id == id else { return }
      signIn.record.account = account
      state.signIn = signIn
      if signIn.record.refreshToken != nil { try store.write(JSONEncoder().encode(signIn.record), account: item) }
    }
  }

  /// Takes the sign-in off this device at once, also from a renewal under way, or only the one with `id`. The server
  /// hears of it through `giveBack`.
  func discard(_ id: UUID? = nil, removals: Int? = nil, removing: Bool = false) {
    state.withLock { state in
      if let removals, state.removals != removals { return }
      guard id == nil || state.signIn?.id == id else { return }
      if removing { state.removals += 1 }
      state.signInRevision += 1
      if let signIn = state.signIn { state.unrevoked.append(contentsOf: Self.leftover(of: signIn)) }
      state.signIn = nil
      state.ended = nil
      settle(&state)
    }
    changed()
  }

  /// Makes the Keychain hold what there is here and nothing else, where it refused that before.
  func catchUp() { state.withLock { if $0.isBehind { settle(&$0) } } }

  private func settle(_ state: inout State) {
    do {
      if let record = state.signIn?.record, record.refreshToken != nil {
        try store.write(JSONEncoder().encode(record), account: item)
      } else {
        try store.delete(account: item)
      }
      state.isBehind = false
    } catch {
      Logger.account.error("The Keychain did not take a change of a company sign-in: \(error.localizedDescription)")
      state.isBehind = true
      // The server took the token in there already. Sent after a restart, it would look stolen.
      try? store.delete(account: item)
    }
  }

  /// Ends at the server what is gone from this device. What does not get through waits for the next time.
  func giveBack(using service: AccountService) async throws {
    let gone = state.withLock { state in
      defer { state.unrevoked = [] }
      return state.unrevoked
    }
    var failure: (any Error)?
    for credential in gone {
      do {
        switch credential {
        case .refresh(let token): try await service.revoke(token)
        case .access(let token): try await service.revokeAccessToken(token)
        }
      } catch {
        failure = error
        state.withLock { $0.unrevoked.append(credential) }
      }
    }
    if let failure { throw failure }
  }

  private static func leftover(of signIn: SignIn) -> [Unrevoked] {
    if let token = signIn.record.refreshToken { return [.refresh(token)] }
    return signIn.access.map { [.access($0.token)] } ?? []
  }

  // MARK: What accounts see of it

  func view() -> View {
    state.withLock { state in
      guard let signIn = state.signIn else { return View(ended: state.ended) }
      var view = View(signIn: signIn.id, account: signIn.record.account)
      switch signIn.failure?.trouble {
      // The server serves nothing to an app that is too old. Anything else can wait until the access is over.
      case let trouble? where !hasAccess(signIn): view.renewal.trouble = trouble
      case .updateRequired(let minimum)?: view.renewal.trouble = .updateRequired(minimum: minimum)
      default: break
      }
      if let ends = signIn.record.session?.endsAt, (0...Self.soon).contains(ends.timeIntervalSince(time.date())) {
        view.renewal.endsSoon = ends
      }
      return view
    }
  }

  /// Calls `tell` after each change, until `removeObserver`.
  func observe(_ id: UUID, _ tell: @escaping @Sendable () -> Void) { state.withLock { $0.observers[id] = tell } }

  func removeObserver(_ id: UUID) { state.withLock { $0.observers[id] = nil } }

  private func changed() {
    for tell in state.withLock({ Array($0.observers.values) }) { tell() }
  }

  /// When there is something to renew or to say next, if nothing else happens before.
  func nextWake() -> Instant? {
    state.withLock { state in
      guard let signIn = state.signIn, signIn.renewal == nil else { return nil }
      let now = time.now()
      var wakes: [Instant] = []
      if hasAccess(signIn), let access = signIn.access {
        // Then a failure starts to show, or the sign-in turns out to be over.
        if signIn.failure != nil || access.renewAt == nil { wakes.append(access.until) }
        if let renewAt = access.renewAt { wakes.append(allowed(signIn, from: renewAt)) }
      } else {
        wakes.append(allowed(signIn, from: max(now, signIn.access?.renewAt ?? now)))
      }
      if let ends = signIn.record.session?.endsAt {
        let left = ends.timeIntervalSince(time.date()) - Self.soon
        // Looked at again each day, since a `Duration` cannot hold every end a server could name.
        if left > 0 { wakes.append(now + .seconds(min(left, 86_400))) }
      }
      return wakes.min()
    }
  }

  private func hasAccess(_ signIn: SignIn) -> Bool { signIn.access.map { $0.until > time.now() } ?? false }

  /// The first moment from `start` on when a renewal may be tried by itself.
  private func allowed(_ signIn: SignIn, from start: Instant) -> Instant {
    [start, signIn.retryAt, signIn.notBefore].compactMap(\.self).max() ?? start
  }

  // MARK: Renewing

  /// Access to the server, renewed first when little of it is left, it is over, or it is `refused`, the one the
  /// server just refused. Throws `AccountNotSignedIn` once the sign-in is over, and why there is no access otherwise.
  func access(refusing refused: String?, using renewer: Renewer) async throws -> String {
    // Refused, it is no good to anyone else either, however long it was to last.
    let isRefused = state.withLock { state in
      guard let refused, state.signIn?.access?.token == refused else { return false }
      state.signIn?.access = nil
      return true
    }
    // Twice, since new access can be over by the time it is here, or refused to another request already.
    for _ in 0..<2 {
      await renewIfDue(urgently: isRefused, using: renewer)
      let access: String? = try state.withLock { state in
        guard let signIn = state.signIn else { throw AccountNotSignedIn() }
        if let access = signIn.access, hasAccess(signIn) { return access.token }
        if let failure = signIn.failure { throw failure.error }
        return nil
      }
      if let access { return access }
    }
    throw AccountNetworkError(message: "No access to \(scope.expectedOrigin) for now.")
  }

  /// Renews what is due, or joins the renewal under way, and returns once that is over, whatever came of it.
  /// - Parameter urgently: tries before the next try was to come, too, though never before the server allows one.
  func renewIfDue(urgently: Bool = false, using renewer: Renewer) async {
    enum Step {
      case wait(Task<Void, Never>)
      case over, nothing
    }
    let step = state.withLock { state -> Step in
      guard let signIn = state.signIn else { return .nothing }
      if let renewal = signIn.renewal { return .wait(renewal) }
      let now = time.now()
      if hasAccess(signIn) {
        let isDue = signIn.access?.renewAt.map { $0 <= now } ?? false
        guard isDue || (urgently && signIn.failure != nil) else { return .nothing }
      }
      guard signIn.record.refreshToken != nil else {
        state.signIn = nil
        state.ended = .expired
        return .over
      }
      if let notBefore = signIn.notBefore, notBefore > now { return .nothing }
      if !urgently, let retryAt = signIn.retryAt, retryAt > now { return .nothing }
      let id = signIn.id
      // On its own, so that a caller that gives up does not lose the answer.
      let renewal = Task {
        let letGo = await renewer.hold()
        let next = await self.renew(id, using: renewer)
        // Nobody has to wait for the rest.
        Task {
          if case .resend(let at) = next {
            try? await self.time.sleep(at)
            await self.renewIfDue(using: renewer)
          } else {
            // Signed out or replaced meanwhile: what came back too late ends as well.
            try? await self.giveBack(using: renewer.service)
          }
          await letGo()
        }
      }
      state.signIn?.renewal = renewal
      return .wait(renewal)
    }
    switch step {
    case .wait(let renewal): await renewal.value
    case .over: changed()
    case .nothing: break
    }
  }

  private func renew(_ id: UUID, using renewer: Renewer) async -> Next {
    var next = Next.again(after: .zero)
    while case .again(let pause) = next {
      if pause > .zero { try? await time.sleep(time.now() + pause) }
      next = .nothing
      guard let (token, key) = credentials(of: id) else { break }
      let askedAt = time.now()
      let answer: Answer
      do {
        answer = .renewed(
          try await renewer.service.renew(token, clientVersion: renewer.clientVersion, key: key, clock: clock))
      } catch {
        if let error = error as? AccountServiceError {
          Logger.account.warning("Company sign-in renewal: \(error.forLog, privacy: .public)")
        }
        answer = Self.answer(error)
      }
      next = take(answer, askedAt: askedAt, of: id)
    }
    state.withLock { if $0.signIn?.id == id { $0.signIn?.renewal = nil } }
    changed()
    return next
  }

  private func credentials(of id: UUID) -> (token: String, key: SessionKey)? {
    state.withLock { state in
      guard let signIn = state.signIn, signIn.id == id, let token = signIn.record.refreshToken else { return nil }
      return (token, signIn.key)
    }
  }

  private static func answer(_ error: any Error) -> Answer {
    let failed = { (kind: Failure.Kind, trouble: RenewalTrouble?, wait: Duration) in
      Answer.failed(Failure(kind: kind, error: error, trouble: trouble, wait: wait))
    }
    if error is AccountNetworkError { return failed(.lost, .unreachable, .zero) }
    // As with another certificate, or against the company's rules.
    guard let refusal = error as? AccountServiceError else { return failed(.other, nil, .zero) }
    if refusal.isUnread { return failed(.lost, .serverError, .zero) }
    let asked = refusal.retryAfter.map { Duration.seconds(min(max($0, 1), 300)) }
    switch (refusal.status, refusal.code) {
    case (426, "client_upgrade_required"):
      return failed(.other, .updateRequired(minimum: refusal.minimumClientVersion), .seconds(300))
    case (429, _): return failed(.limited, nil, asked ?? .seconds(60))
    case (500..., "idp_unavailable"): return failed(.other, .unconfirmed, asked ?? .zero)
    case (500..., _): return failed(.broken, .serverError, asked ?? .zero)
    case (409, "refresh_in_progress"): return failed(.busy, nil, min(asked ?? .seconds(2), .seconds(5)))
    case (400, "unsupported_grant_type"): return .off
    case (403, "group_not_allowed"): return .over(.noAccess)
    case (403, "account_disabled"): return .over(.disabled)
    case (200, "invalid_grant"), (400, "invalid_grant"): return .over(SignedOutReason(serviceReason: refusal.reason))
    // The key is not this sign-in's. A proof refused for anything else was made again already.
    case (400, "invalid_session_proof") where refusal.reason == "signature": return .over(.expired)
    // The server has the words above for a sign-in that is over. Any others can be from a proxy of the company's, and
    // one that is not set up as it has to be gives them to every request.
    case (400..<500, _): return failed(.other, .serverError, asked ?? .zero)
    default: return failed(.broken, .serverError, .zero)
    }
  }

  /// Takes in what came of a request.
  private func take(_ answer: Answer, askedAt: Instant, of id: UUID) -> Next {
    state.withLock { state in
      guard var signIn = state.signIn, signIn.id == id else {
        if case .renewed(let tokens) = answer, let token = tokens.refreshToken {
          state.unrevoked.append(.refresh(token))
        }
        return .nothing
      }
      var next = Next.nothing
      switch answer {
      case .renewed(let tokens):
        signIn.record.refreshToken = tokens.refreshToken
        if let endsIn = tokens.endsIn {
          let ends = time.date().addingTimeInterval(endsIn)
          // Each answer takes a moment, which would move the end a little every time.
          if signIn.record.session?.endsAt.map({ abs($0.timeIntervalSince(ends)) > 60 }) ?? true {
            signIn.record.session?.endsAt = ends
          }
        }
        signIn.access = access(tokens, askedAt: askedAt)
        signIn.failure = nil
        signIn.failures = 0
        signIn.retryAt = nil
        signIn.notBefore = nil
        signIn.maybeTaken = nil
        signIn.doubts = 0
        state.signIn = signIn
        settle(&state)
      case .off:
        signIn.record.refreshToken = nil
        signIn.access?.renewAt = nil
        signIn.failure = nil
        state.signIn = signIn
        settle(&state)
      case .over(let reason):
        state.signIn = nil
        state.ended = reason
        settle(&state)
      case .failed(let failure):
        next = fail(&signIn, failure, askedAt: askedAt)
        state.signIn = signIn
      }
      return next
    }
  }

  private func fail(_ signIn: inout SignIn, _ failure: Failure, askedAt: Instant) -> Next {
    let now = time.now()
    // What became of a request longer ago does not matter any more, so this one counts for itself.
    let before = signIn.maybeTaken.flatMap { askedAt - $0 > Self.resendWindow ? nil : $0 }
    if before == nil, [.lost, .broken, .busy].contains(failure.kind) {
      signIn.maybeTaken = askedAt
      signIn.doubts += 1
    }
    if failure.kind == .limited { signIn.notBefore = now + failure.wait }
    if failure.kind == .lost, before == nil { return .again(after: .zero) }
    if failure.kind == .busy, now + failure.wait - (before ?? askedAt) < Self.patience {
      return .again(after: failure.wait)
    }

    let trouble = failure.trouble ?? signIn.failure?.trouble
    if let since = signIn.maybeTaken, let step = Self.resends.map({ since + $0 }).first(where: { $0 > now }),
      case let at = max(step, now + failure.wait), at - since <= Self.resendWindow
    {
      // Answers that get lost for some seconds pass without a word, as after sleep, when the network is not back yet.
      signIn.failure = (failure.error, failure.kind == .lost ? signIn.failure?.trouble : trouble)
      signIn.retryAt = at
      return .resend(at: at)
    }
    signIn.failure = (failure.error, trouble)
    if failure.kind == .limited {
      signIn.retryAt = signIn.notBefore
    } else {
      // Longer after each failure in a row, but not until the server takes the token for a copy. Where it may have
      // taken it, sending it again and again stood for the first pause, and what follows covers the two minutes.
      let step = signIn.maybeTaken == nil ? signIn.failures : signIn.failures + 1
      let pause = max(Self.pauses[min(step, Self.pauses.count - 1)], failure.wait)
      let next = now + pause * (1 + time.random() * 0.2)
      let last = signIn.maybeTaken.map { $0 + Self.lastCall } ?? now
      signIn.retryAt = last > now && signIn.doubts <= Self.mostLastCalls ? min(next, last) : next
      if failure.trouble != nil { signIn.failures += 1 }
    }
    return .nothing
  }

  private func access(_ tokens: SessionTokens, askedAt: Instant) -> Access {
    let lifetime = tokens.lifetime - min(Self.margin, tokens.lifetime * 0.1)
    let until = askedAt + .seconds(lifetime)
    let lead = min(lifetime / 3, Self.longestLead) + time.random() * min(lifetime / 6, Self.spread)
    // Close to the end the server gives what is left, and asking again would only give less.
    let isLast = tokens.endsIn.map { $0 <= tokens.lifetime + 1 } ?? false
    return Access(
      token: tokens.accessToken, until: until,
      renewAt: isLast || tokens.refreshToken == nil ? nil : max(until - .seconds(lead), askedAt + Self.shortestPace))
  }
}

extension AccountServiceError {
  /// What a log may say of it: codes and the request's id, which no token looks like. Anything else a server says can
  /// hold secrets.
  var forLog: String {
    let code = { (text: String) in text.wholeMatch(of: /[a-z0-9_]{1,40}/) == nil ? "?" : text }
    let id = requestId.map { $0.wholeMatch(of: /[A-Za-z0-9\-]{1,64}/) == nil ? "?" : $0 }
    return "\(status) \(code(self.code))" + (reason.map { " (\(code($0)))" } ?? "")
      + (id.map { ", request \($0)" } ?? "")
  }
}
