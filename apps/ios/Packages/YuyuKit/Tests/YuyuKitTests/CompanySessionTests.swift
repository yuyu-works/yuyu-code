import CryptoKit
import Foundation
import Security
import Synchronization
import Testing

@testable import YuyuKit

/// Clocks that stand still until a test lets time pass.
private final class TestTime: Sendable {
  private struct State {
    var elapsed = Duration.zero
    /// How far the device's clock is off.
    var off: TimeInterval = 0
    var sleepers: [UUID: (until: Duration, wake: CheckedContinuation<Void, any Error>)] = [:]
  }

  static let start: TimeInterval = 1_797_897_600
  private let origin = ContinuousClock.now
  private let state = Mutex(State())

  /// Since the test began, in seconds.
  var elapsed: Int { Int(state.withLock { $0.elapsed }.components.seconds) }
  var now: ContinuousClock.Instant { origin + state.withLock { $0.elapsed } }
  /// How long until something in the app wakes; nil when nothing is to.
  var nextWake: Duration? { state.withLock { state in state.sleepers.values.map { $0.until - state.elapsed }.min() } }

  /// What the app goes by.
  var session: SessionTime {
    SessionTime(
      now: { [self] in now },
      date: { [self] in Date(timeIntervalSince1970: Self.start + TimeInterval(elapsed) + state.withLock { $0.off }) },
      sleep: { [self] instant in try await sleep(until: instant - origin) }, random: { 0 })
  }

  private func sleep(until: Duration) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { wake in
        let isOver = state.withLock { state in
          if Task.isCancelled || until <= state.elapsed { return true }
          state.sleepers[id] = (until, wake)
          return false
        }
        if isOver { wake.resume() }
      }
    } onCancel: {
      state.withLock { $0.sleepers.removeValue(forKey: id) }?.wake.resume(throwing: CancellationError())
    }
  }

  func pass(_ seconds: Int) {
    let due = state.withLock { state in
      state.elapsed += .seconds(seconds)
      let due = state.sleepers.filter { $0.value.until <= state.elapsed }
      for id in due.keys { state.sleepers[id] = nil }
      return due.values.map(\.wake)
    }
    for wake in due { wake.resume() }
  }

  /// The user sets the clock, or it was wrong all along.
  func setClock(off seconds: TimeInterval) { state.withLock { $0.off = seconds } }
}

/// Waits for what a test is about to check. How long that takes depends only on how busy the machine is.
private func until(_ place: SourceLocation = #_sourceLocation, _ holds: () async -> Bool) async {
  let deadline = ContinuousClock.now + .seconds(10)
  while await !holds() {
    guard ContinuousClock.now < deadline, !Task.isCancelled else {
      Issue.record("It never came to that.", sourceLocation: place)
      return
    }
    try? await Task.sleep(for: .milliseconds(1))
  }
}

/// A Keychain that can refuse what it is asked for.
private final class Keychain: SecretStore {
  enum Use { case read, write, delete }

  private let state = Mutex<(items: [String: Data], refused: Set<Use>)>(([:], []))

  var items: [String: Data] {
    get { state.withLock { $0.items } }
    set { state.withLock { $0.items = newValue } }
  }
  var refused: Set<Use> {
    get { state.withLock { $0.refused } }
    set { state.withLock { $0.refused = newValue } }
  }

  private func use<T>(_ use: Use, _ items: (inout [String: Data]) -> T) throws -> T {
    try state.withLock { state in
      guard !state.refused.contains(use) else { throw KeychainError(status: errSecNotAvailable) }
      return items(&state.items)
    }
  }

  func read(account: String) throws -> Data? { try use(.read) { $0[account] } }

  func add(_ secret: Data, account: String) throws -> Data {
    try write(secret, account: account)
    return secret
  }

  func write(_ secret: Data, account: String) throws { try use(.write) { $0[account] = secret } }

  func delete(account: String) throws { try use(.delete) { $0[account] = nil } }
}

/// What keeps the app running off the screen.
private final class Holds: Sendable {
  private let open = Mutex(0)

  var count: Int { open.withLock { $0 } }

  func hold() -> @Sendable () async -> Void {
    open.withLock { $0 += 1 }
    return { [self] in open.withLock { $0 -= 1 } }
  }
}

/// A company server that renews sign-ins, with the checks of the real one in the same order.
private final class Company: Sendable {
  struct Call {
    let name: String
    /// When it came, as `TestTime.elapsed`.
    let at: Int
    let form: [String: String]
    let bearer: String?
    let proof: String?
    let json: JSONValue?
    /// Whether the app would have gone on had it left the screen.
    let isHeld: Bool
  }

  enum Fault {
    /// The server does its part, and the answer gets lost.
    case lost
    /// The server does its part, and fails right after it, as when its database goes away.
    case broken
    /// The request never arrives.
    case unreachable
    /// Another certificate than the trusted one, so nothing goes out.
    case distrusted
    case answer(Int, String, retryAfter: Int? = nil)

    static func refusal(_ status: Int, _ error: String, _ reason: String? = nil, retryAfter: Int? = nil) -> Fault {
      .answer(
        status, #"{"error":"\#(error)""# + (reason.map { #","reason":"\#($0)""# } ?? "") + "}", retryAfter: retryAfter)
    }
  }

  struct State {
    /// Whether it says that it renews sign-ins.
    var renews = true
    /// Whether it calls itself hosted, as the official service would.
    var isHosted = false
    /// What asking it who it is runs into.
    var silence: Fault?
    /// Whether the company's own sign-in service can renew.
    var canRenew = true
    var account = "emp_42"
    var name = ""
    /// How long access lasts, in seconds.
    var accessLasts = 900
    /// What it says of how long a sign-in goes on, in place of the truth.
    var signInLasts: String?
    /// What the next renewals run into, one each.
    var faults: [Fault] = []
    /// What every renewal runs into after those.
    var outage: Fault?
    /// What the next requests to end a sign-in run into, one each.
    var revokeFaults: [Fault] = []
    /// What every request with access runs into.
    var refusal: Fault?
    /// Whether nothing at all gets through.
    var isAway = false
    /// How often the app was started. Only the last one is still there to send anything.
    var starts = 0
    var calls: [Call] = []
    /// Access tokens that still count, with their sign-ins and ends.
    var access: [String: (signIn: Int, until: Int)] = [:]
    fileprivate var signIns = 0
    fileprivate var made = 0
    fileprivate var codes: [String: (challenge: String, key: String?)] = [:]
    fileprivate var keys: [Int: Data] = [:]
    fileprivate var ends: [Int: Int] = [:]
    /// Why a sign-in is over, by its number.
    fileprivate var over: [Int: String] = [:]
    /// Refresh tokens by their numbers, which the access given with them has, too.
    fileprivate var tokens: [Int: (signIn: Int, used: Int?, next: Int?)] = [:]
    fileprivate var nonces: Set<Data> = []
    /// The renewals of each sign-in since a time, of which a minute allows six.
    fileprivate var minutes: [Int: (from: Int, count: Int)] = [:]
  }

  private struct Gate {
    let name: String
    let count: Int
    var waiting: [CheckedContinuation<Void, Never>] = []
  }

  static let id = "7f3a21c9-4e82-4b10-9c3d-0123456789ab"
  static let origin = "https://yuyu.shanque.example"

  let state = Mutex(State())
  private let time: TestTime
  private let holds: Holds
  private let gate = Mutex<Gate?>(nil)

  init(_ time: TestTime, _ holds: Holds) {
    self.time = time
    self.holds = holds
  }

  /// What it tells everyone.
  static func description(renews: Bool, isHosted: Bool = false) -> String {
    let mode = isHosted ? "hosted" : "self-hosted"
    let recovery = isHosted ? "members-only" : "company-optional"
    let session =
      renews
      ? #""session":{"renewal":"idp","accessTtlSeconds":900,"idleTtlSeconds":86400,"maxAgeSeconds":604800},"# : ""
    return """
      {"schemaVersion":1,"instanceId":"\(id)","mode":"\(mode)","name":"Shanque","egress":"internal",
      "recovery":"\(recovery)","minimumClientVersion":"1.0.0","modules":["account"],\(session)
      "endpoints":{"account":"\(origin)","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
      "identityProviders":[{"type":"oidc","issuer":"https://login.shanque.example","start":"/api/auth/oidc/start"}]}
      """
  }

  /// As it was added to the app.
  static func added(isHosted: Bool) throws -> ServerInstance {
    let discovery = try InstanceDiscovery.parse(
      data: Data(description(renews: false, isHosted: isHosted).utf8), expectedOrigin: origin)
    return ServerInstance.company(from: discovery, origin: origin, pinnedCertificate: nil)
  }

  var calls: [Call] { state.withLock { $0.calls } }
  var renewals: [Call] { calls.filter { $0.form["grant_type"] == "refresh_token" } }
  var revoked: [String] { calls.filter { $0.name == "POST /api/oauth/revoke" }.map { $0.form["token"] ?? "" } }
  /// The refresh tokens it would take without a second thought.
  var good: [String] {
    state.withLock { state in
      state.tokens.filter { $0.value.used == nil && state.over[$0.value.signIn] == nil }.map {
        Self.refreshToken($0.key)
      }
    }
  }

  func fail(_ faults: Fault...) { state.withLock { $0.faults += faults } }

  /// Holds back the answers to requests of a kind until `count` are ready, or `release`.
  func hold(_ name: String, until count: Int = .max) { gate.withLock { $0 = Gate(name: name, count: count) } }

  var held: Int { gate.withLock { $0?.waiting.count ?? 0 } }

  func release() {
    let gate = gate.withLock { gate in
      defer { gate = nil }
      return gate
    }
    for answer in gate?.waiting ?? [] { answer.resume() }
  }

  private func pass(_ name: String) async {
    await withCheckedContinuation { answer in
      let isLast = gate.withLock { gate -> Bool? in
        guard gate?.name == name else { return nil }
        gate?.waiting.append(answer)
        return gate.map { $0.waiting.count >= $0.count }
      }
      switch isLast {
      case nil: answer.resume()
      case true?: release()
      case false?: break
      }
    }
  }

  /// The browser's part of a sign-in.
  func approve(_ url: URL, naming servers: [String] = [origin]) -> URL {
    let query = FakeAccountService.query(url.query ?? "")
    let code = state.withLock { state in
      state.made += 1
      state.codes["code \(state.made)"] = (query["code_challenge"] ?? "", query["bind_pk_sha256"])
      return state.made
    }
    return Self.back(from: url, with: "code=code%20\(code)", naming: servers)
  }

  /// The address the browser comes back with, and the servers named in it as the one that answered.
  static func back(from url: URL, with answer: String, naming servers: [String]) -> URL {
    let state = FakeAccountService.query(url.query ?? "")["state"] ?? ""
    let named = servers.map { "&iss=" + $0.addingPercentEncoding(withAllowedCharacters: .alphanumerics)! }.joined()
    return URL(string: "\(AccountService.redirectURI)?\(answer)\(named)&state=\(state)")!
  }

  func fetch(_ request: URLRequest, from start: Int) async throws -> (Data, HTTPURLResponse) {
    let name = "\(request.httpMethod ?? "GET") \(request.url!.path())"
    let answer = Result {
      try state.withLock { state in
        guard start == state.starts else { throw URLError(.cancelled) }
        return try take(request, name, &state)
      }
    }
    await pass(name)
    // As URLSession does, whatever the server did.
    if Task.isCancelled { throw URLError(.cancelled) }
    let (status, text, retryAfter) = try answer.get()
    var headers = ["X-Request-ID": "0190f3a4-0000-7000-8000-000000000001"]
    if let retryAfter { headers["Retry-After"] = "\(retryAfter)" }
    return (
      Data(text.utf8),
      HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
    )
  }

  private func take(_ request: URLRequest, _ name: String, _ state: inout State) throws -> (Int, String, Int?) {
    let isForm = request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded"
    let body = request.httpBody ?? Data()
    let form = isForm ? FakeAccountService.query(String(decoding: body, as: UTF8.self)) : [:]
    let bearer = request.value(forHTTPHeaderField: "Authorization").map { String($0.dropFirst("Bearer ".count)) }
    state.calls.append(
      Call(
        name: name, at: time.elapsed, form: form, bearer: bearer,
        proof: request.value(forHTTPHeaderField: SessionKey.header),
        json: isForm ? nil : try? JSONDecoder().decode(JSONValue.self, from: body), isHeld: holds.count > 0))
    if state.isAway { throw URLError(.cannotConnectToHost) }
    var fault: Fault?
    if name == "GET /api/v1/instance" {
      fault = state.silence
    } else if form["grant_type"] == "refresh_token" {
      fault = state.faults.isEmpty ? state.outage : state.faults.removeFirst()
    } else if name == "POST /api/oauth/revoke", !state.revokeFaults.isEmpty {
      fault = state.revokeFaults.removeFirst()
    } else if bearer != nil {
      fault = state.refusal
    }
    switch fault {
    case .unreachable?: throw URLError(.cannotConnectToHost)
    case .distrusted?: throw InstanceCertificateRejectedError(reason: .unreadableValidity, certificate: nil)
    case .answer(let status, let text, let retryAfter)?: return (status, text, retryAfter)
    case .lost?, .broken?, nil:
      let answer = answer(name, form, body, bearer, request, &state)
      if case .lost? = fault { throw URLError(.networkConnectionLost) }
      return fault == nil ? answer : (503, #"{"error":"server_error"}"#, nil)
    }
  }

  private func answer(
    _ name: String, _ form: [String: String], _ body: Data, _ bearer: String?, _ request: URLRequest,
    _ state: inout State
  ) -> (Int, String, Int?) {
    switch name {
    case "GET /api/v1/instance":
      return (200, Self.description(renews: state.renews, isHosted: state.isHosted), nil)
    case "POST /api/oauth/token" where form["grant_type"] == "authorization_code":
      guard let code = state.codes[form["code"] ?? ""],
        base64URL(Data(SHA256.hash(data: Data((form["code_verifier"] ?? "").utf8)))) == code.challenge
      else { return (400, #"{"error":"invalid_grant","reason":"expired"}"#, nil) }
      var key: Data?
      if let fingerprint = code.key {
        key = Data(base64Encoded: form["bind_pk"] ?? "")
        guard let key, base64URL(Data(SHA256.hash(data: key))) == fingerprint else {
          return (400, #"{"error":"invalid_session_proof","reason":"signature"}"#, nil)
        }
        if let refused = refuse(request, body, key, &state) { return refused }
      }
      state.codes[form["code"] ?? ""] = nil
      state.signIns += 1
      state.keys[state.signIns] = key
      state.ends[state.signIns] = time.elapsed + 604_800
      return (200, tokens(state.signIns, renewable: key != nil && state.canRenew, &state), nil)
    case "POST /api/oauth/token": return renew(form, body, request, &state)
    case "POST /api/oauth/revoke":
      let token = form["token"] ?? ""
      if let signIn = Self.number(token).flatMap({ state.tokens[$0]?.signIn }) ?? state.access[token]?.signIn {
        state.over[signIn] = "expired"
      }
      return (200, "", nil)
    default:
      guard let access = state.access[bearer ?? ""], access.until > time.elapsed, state.over[access.signIn] == nil
      else { return (401, #"{"error":"invalid_token"}"#, nil) }
      switch name {
      case "GET /api/v1/me":
        let profile = #"{"id":"\#(state.account)","name":"\#(state.name)","instanceAdmin":false}"#
        return (200, #"{"instanceId":"\#(Self.id)","account":\#(profile)}"#, nil)
      case "GET /api/v1/me/clients": return (200, #"{"clients":[]}"#, nil)
      case "PATCH /api/v1/me/clients/current": return (200, "{}", nil)
      default: return (404, #"{"error":"not_found"}"#, nil)
      }
    }
  }

  private func renew(_ form: [String: String], _ body: Data, _ request: URLRequest, _ state: inout State)
    -> (Int, String, Int?)
  {
    guard let sent = Self.number(form["refresh_token"] ?? ""), let token = state.tokens[sent],
      let key = state.keys[token.signIn], let ends = state.ends[token.signIn]
    else { return (400, #"{"error":"invalid_grant","reason":"expired"}"#, nil) }
    if let reason = state.over[token.signIn] { return (400, #"{"error":"invalid_grant","reason":"\#(reason)"}"#, nil) }
    if let used = token.used {
      let isNextUsed = token.next.flatMap { state.tokens[$0]?.used } != nil
      if isNextUsed || time.elapsed - used >= 120 {
        state.over[token.signIn] = "refresh_token_reused"
        return (400, #"{"error":"invalid_grant","reason":"refresh_token_reused"}"#, nil)
      }
    }
    if time.elapsed >= ends { return (400, #"{"error":"invalid_grant","reason":"expired"}"#, nil) }
    if let refused = refuse(request, body, key, &state) { return refused }
    var minute = state.minutes[token.signIn] ?? (time.elapsed, 0)
    if time.elapsed - minute.from >= 60 { minute = (time.elapsed, 0) }
    if minute.count >= 6 { return (429, #"{"error":"rate_limited"}"#, minute.from + 60 - time.elapsed) }
    state.minutes[token.signIn] = (minute.from, minute.count + 1)
    guard SemanticVersion(strict: form["client_version"] ?? "") != nil else {
      return (400, #"{"error":"invalid_request"}"#, nil)
    }
    // What a lost answer carried counts no more next to what replaces it.
    if let next = token.next {
      state.tokens[next] = nil
      state.access["yca_\(next)"] = nil
    }
    let given = tokens(token.signIn, renewable: true, &state)
    state.tokens[sent] = (token.signIn, token.used ?? time.elapsed, state.made)
    return (200, given, nil)
  }

  /// With everything in it that a form has to escape.
  private static func refreshToken(_ number: Int) -> String { "ycr_\(number)+/%=&" }

  /// Nil for anything that is not a refresh token to the letter.
  private static func number(_ token: String) -> Int? {
    Int(token.dropFirst(4).prefix { $0.isNumber }).flatMap { refreshToken($0) == token ? $0 : nil }
  }

  private func tokens(_ signIn: Int, renewable: Bool, _ state: inout State) -> String {
    state.made += 1
    let left = (state.ends[signIn] ?? 0) - time.elapsed
    let lifetime = min(state.accessLasts, left)
    state.access["yca_\(state.made)"] = (signIn, time.elapsed + lifetime)
    let access = #""access_token":"yca_\#(state.made)","token_type":"Bearer","expires_in":\#(lifetime)"#
    guard renewable else { return "{\(access)}" }
    state.tokens[state.made] = (signIn, nil, nil)
    return
      #"{\#(access),"refresh_token":"\#(Self.refreshToken(state.made))","session_expires_in":\#(state.signInLasts ?? "\(left)")}"#
  }

  /// Why a request is not proven to come from the holder of `key` just now.
  private func refuse(_ request: URLRequest, _ body: Data, _ key: Data, _ state: inout State) -> (Int, String, Int?)? {
    let parts = (request.value(forHTTPHeaderField: SessionKey.header) ?? "").split(separator: ".")
      .compactMap { Data(base64Encoded: String($0)) }
    let id = withUnsafeBytes(of: UUID(uuidString: Self.id)!.uuid) { Data($0) }
    let time = Int64(TestTime.start) + Int64(time.elapsed)
    guard parts.count == 2, let publicKey = try? Curve25519.Signing.PublicKey(rawRepresentation: key),
      publicKey.isValidSignature(parts[1], for: Data("yuyu-instance/v1/session-proof\0".utf8) + parts[0]),
      case .map(let fields)? = try? TeamCBOR.decode(parts[0], allowText: true), fields.count == 6,
      fields[0] == .bytes(id), fields[1] == .text("POST"), fields[2] == .text(request.url!.path()),
      fields[3] == .bytes(Data(SHA256.hash(data: body))), case .uint(let signed)? = fields[4],
      case .bytes(let nonce)? = fields[5], nonce.count == 16
    else { return (400, #"{"error":"invalid_session_proof","reason":"signature"}"#, nil) }
    guard abs(Int64(signed) - time) <= 120 else {
      return (400, #"{"error":"invalid_session_proof","reason":"clock_skew","serverTime":\#(time)}"#, nil)
    }
    guard state.nonces.insert(nonce).inserted else {
      return (400, #"{"error":"invalid_session_proof","reason":"replayed"}"#, nil)
    }
    return nil
  }
}

/// An iPhone with the app on it.
private struct Phone {
  let time = TestTime()
  let keychain = Keychain()
  let holds = Holds()
  let company: Company
  let server: ServerInstance

  init(renews: Bool = true, isHosted: Bool = false) throws {
    company = Company(time, holds)
    company.state.withLock {
      $0.renews = renews
      $0.isHosted = isHosted
    }
    server = try Company.added(isHosted: isHosted)
  }

  /// Starts the app, which knows nothing but what the Keychain holds. The one before is over, whatever it was at.
  func start() -> App {
    company.state.withLock { $0.starts += 1 }
    let scope = server.storageScope
    let session = CompanySession(store: keychain, scope: scope, time: time.session)
    return app(AccountStore(store: keychain, scope: scope, session: session), session)
  }

  /// The account as one part of the app uses it. Others can use the same `store`.
  func app(_ store: AccountStore, _ session: CompanySession) -> App {
    let (company, server, time, holds) = (company, server, time.session, holds)
    let start = company.state.withLock { $0.starts }
    let account = YuyuAccount(
      service: AccountService(instance: server, fetch: { try await company.fetch($0, from: start) }, now: time.date),
      store: store,
      client: AccountClientInfo(
        name: "iPhone", os: "iOS 26.2", arch: "arm64", version: "1.2", deviceId: "dev-1234567890abcdef"),
      policy: { InstancePolicy.evaluate(instance: server, appVersion: "1.2", at: time.date()) },
      language: { "en" }, holding: { holds.hold() }, pause: { try await time.sleep(time.now() + $0) }, now: time.date)
    return App(store: store, session: session, account: account, time: self.time, holds: holds)
  }

  func signedIn() async throws -> App {
    let app = start()
    let status = await app.account.signIn { [company] in company.approve($0) }
    try #require(status.account?.profile.id == "emp_42")
    return app
  }

  /// What the Keychain has of the sign-in. Nothing else may be there.
  var record: AccountStore.Stored? {
    let items = keychain.items
    #expect(items.keys.allSatisfy { $0 == server.storageScope.keychainAccount })
    return items.values.first.flatMap { try? JSONDecoder().decode(AccountStore.Stored.self, from: $0) }
  }
}

/// The app from one start to the next.
private struct App {
  let store: AccountStore
  let session: CompanySession
  let account: YuyuAccount
  let time: TestTime
  let holds: Holds

  /// Lets time pass while the app is in front, and the app do all that is due then.
  func pass(_ seconds: Int, _ place: SourceLocation = #_sourceLocation) async {
    time.pass(seconds)
    await until(place) {
      guard session.view().signIn != nil else { return true }
      // It is done once it sleeps until the next thing, which is yet to come.
      guard let next = session.nextWake(), next > time.now, let sleep = time.nextWake else { return false }
      return time.now + sleep <= next
    }
  }

  /// The same while the app is off the screen, where it does only what keeps it running.
  func passAway(_ seconds: Int, _ place: SourceLocation = #_sourceLocation) async {
    let isDone = { holds.count == 0 || (time.nextWake ?? .zero) > .zero }
    await until(place, isDone)
    time.pass(seconds)
    await until(place, isDone)
  }
}

/// All that an account told the app's screens, in order.
private final class Screen: Sendable {
  private let told = Mutex<(statuses: [AccountStatus], renewals: [SignInRenewal])>(([], []))

  var statuses: [AccountStatus] { told.withLock { $0.statuses } }
  var renewals: [SignInRenewal] { told.withLock { $0.renewals } }

  static func watching(_ account: YuyuAccount) async -> Screen {
    let screen = Screen()
    Task { for await status in account.statuses() { screen.told.withLock { $0.statuses.append(status) } } }
    Task { for await renewal in account.renewals() { screen.told.withLock { $0.renewals.append(renewal) } } }
    await until { !screen.statuses.isEmpty && !screen.renewals.isEmpty }
    return screen
  }
}

@Suite struct CompanyRelayLoginTests {
  @Test func appliesTheVerifiedListBeforeReconnectingSavedComputers() async throws {
    let phone = try Phone()
    let app = phone.start()
    let file = FileManager.default.temporaryDirectory.appending(path: "instances-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let store = InstanceStore(file: file, managedConfig: { nil })
    var previous = try InstanceDiscovery.parse(
      data: Data(Company.description(renews: true).utf8), expectedOrigin: Company.origin)
    previous.policyFlags = InstancePolicyFlags(allowedRelayOrigins: ["https://relay.shanque.example"])
    try store.upsertCompany(discovery: previous, origin: Company.origin, pinnedCertificate: nil)
    let web: YuyuAccount.WebSignIn = { url in
      // The company's new reply no longer names any relays. The browser can finish immediately.
      #expect(store.companyInstances.first?.policyFlags?.allowedRelayOrigins == nil)
      return phone.company.approve(url)
    }
    let result = await app.account.signIn(
      applyingDiscovery: { reply in
        try store.upsertCompany(discovery: reply, origin: Company.origin, pinnedCertificate: nil)
      }, with: web)
    try #require(result.account != nil)
    let saved = try #require(store.companyInstances.first)
    let check = InstanceEgressGuard.relayCheck(
      instance: phone.server, policy: { InstancePolicy.evaluate(instance: saved, appVersion: "1.2") },
      account: { app.account.pairingAccount })
    let url = try #require(URL(string: "wss://relay.shanque.example/v1/join"))
    #expect(throws: (any Error).self) { try check(url) }
  }
}

@Suite(.timeLimit(.minutes(1))) struct CompanySessions {
  @Test func renewsBeforeTheAccessRunsOut() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let first = try #require(phone.record)
    #expect(first.refreshToken != nil && first.session?.key.count == 32 && first.accessToken == nil)
    #expect(first.session?.endsAt == Date(timeIntervalSince1970: TestTime.start + 604_800))
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    await app.pass(714)
    #expect(phone.company.renewals.isEmpty)
    await app.pass(1)
    await app.pass(715)
    #expect(phone.company.renewals.map(\.at) == [715, 1430])
    #expect(
      phone.company.renewals[0].form == [
        "grant_type": "refresh_token", "client_id": AccountService.clientId, "client_version": "1.2.0",
        "refresh_token": first.refreshToken,
      ])
    #expect(phone.company.good == [phone.record?.refreshToken])
    #expect(phone.record?.session == first.session)
    #expect(screen.statuses.count == 1 && screen.renewals == [SignInRenewal()])
  }

  @Test func tenRefusedRequestsMakeOneRenewal() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.company.state.withLock { $0.access = [:] }
    phone.company.hold("GET /api/v1/me/clients", until: 10)
    try await withThrowingTaskGroup(of: Void.self) { group in
      for _ in 0..<10 { group.addTask { _ = try await app.account.clients() } }
      try await group.waitForAll()
    }
    #expect(phone.company.renewals.count == 1)
    #expect(phone.company.calls.filter { $0.name == "GET /api/v1/me/clients" }.count == 20)
  }

  @Test func everyPartOfTheAppSharesOneSignIn() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let other = phone.app(app.store, app.session)
    phone.time.pass(900)
    async let one = app.account.clients()
    async let two = other.account.clients()
    _ = try await (one, two)
    #expect(phone.company.renewals.count == 1)
    await other.account.signOut()
    await until { await app.account.status == .signedOut }
  }

  /// The server took the token each time, and its answers never came.
  @Test(arguments: [1, 2, 3, 4]) func answersThatGotLostAreAskedForAgain(lost: Int) async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    phone.company.state.withLock { $0.faults = Array(repeating: .lost, count: lost) }
    await app.pass(715)
    for seconds in [5, 10, 10].prefix(lost - 1) { await app.pass(seconds) }
    let renewals = phone.company.renewals
    #expect(renewals.map(\.at) == Array([715, 715, 720, 730, 740].prefix(lost + 1)))
    #expect(Set(renewals.map(\.form)).count == 1 && Set(renewals.map(\.proof)).count == lost + 1)
    #expect(phone.company.good == [phone.record?.refreshToken])
    _ = try await app.account.clients()
    #expect(screen.statuses.count == 1 && screen.renewals == [SignInRenewal()])
  }

  private struct Doubt: Sendable {
    /// What the renewal runs into, one after the other.
    let faults: [Company.Fault]
    /// When the app asks, in seconds since the first time.
    let asks: [Int]
  }

  private static let busy = Company.Fault.refusal(409, "refresh_in_progress", retryAfter: 2)
  private static let idp = Company.Fault.refusal(503, "idp_unavailable", retryAfter: 30)
  private static let doubts = [
    Doubt(faults: [.lost, .lost, .lost, .lost], asks: [0, 0, 5, 15, 25]),
    Doubt(faults: [.broken], asks: [0, 5]),
    Doubt(faults: [.broken, .refusal(503, "server_error"), .lost], asks: [0, 5, 15, 25]),
    Doubt(faults: [.lost, .answer(502, "<html>Bad gateway</html>"), .unreachable], asks: [0, 0, 5, 15]),
    Doubt(faults: [.lost, .refusal(429, "rate_limited", retryAfter: 12)], asks: [0, 0, 12]),
    Doubt(faults: [.lost, busy, busy, busy], asks: [0, 0, 2, 5, 15]),
    Doubt(faults: [.lost, .distrusted, .refusal(403, "forbidden")], asks: [0, 0, 5, 15]),
    // No hurry: nobody took it, or the server asks to wait for longer.
    Doubt(faults: [.refusal(403, "forbidden")], asks: [0]),
    Doubt(faults: [.unreachable, idp], asks: [0, 0]),
  ]

  /// The server may have taken the token at the first fault, the app cannot know, and the user has left it by then.
  @Test(arguments: doubts.indices, [false, true])
  func aTokenThatMayBeTakenIsSentAgainInTime(row: Int, afterTrouble: Bool) async throws {
    let doubt = Self.doubts[row]
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.time.pass(900)
    if afterTrouble {
      phone.company.fail(Self.idp, Self.idp)
      for _ in 0..<2 {
        await app.account.wake()
        await app.passAway(200)
      }
    }
    let (earlier, began) = (phone.company.renewals.count, phone.time.elapsed)
    phone.company.state.withLock { $0.faults = doubt.faults }
    Task { await app.account.wake() }
    await until { phone.company.renewals.count > earlier }
    for _ in 0..<30 { await app.passAway(1) }
    let renewals = phone.company.renewals.dropFirst(earlier)
    try #require(renewals.map { $0.at - began } == doubt.asks)
    #expect(phone.company.renewals.allSatisfy(\.isHeld) && phone.holds.count == 0)
    #expect(phone.company.good == [phone.record?.refreshToken])
    await app.account.wake()
    _ = try await app.account.clients()
  }

  private static let longDoubts = [
    Doubt(faults: Array(repeating: .lost, count: 9), asks: [0, 0, 5, 15, 25, 85, 85, 90, 100, 110]),
    // After two failures the app would wait for longer.
    Doubt(faults: [idp, idp, .lost, .lost, .lost, .lost, .lost], asks: [0, 30, 90, 90, 95, 105, 115, 200]),
    // More than a minute later the server may say this also of a token it has taken.
    Doubt(faults: [.lost, .lost, .lost, .lost, .lost, idp], asks: [0, 0, 5, 15, 25, 85, 110]),
    // What did not get there before does not count.
    Doubt(
      faults: Array(repeating: .unreachable, count: 10) + Array(repeating: .lost, count: 5),
      asks: [0, 0, 5, 15, 25, 85, 85, 90, 100, 110, 195, 195, 200, 210, 220, 305]),
  ]

  /// The server took the token, and is away for longer than the app asks again and again.
  @Test func aTokenThatMayBeTakenIsNotLeftForTooLong() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    await app.account.setForeground(true)
    for doubt in Self.longDoubts {
      let (start, before) = (phone.time.elapsed + 715, phone.company.renewals.count)
      phone.company.state.withLock { $0.faults = doubt.faults }
      for second in 0...doubt.asks.last! where doubt.asks.contains(second) || doubt.asks.contains(second + 1) {
        await app.pass(start + second - phone.time.elapsed)
      }
      #expect(phone.company.renewals.dropFirst(before).map { $0.at - start } == doubt.asks)
      #expect(phone.company.good == [phone.record?.refreshToken])
    }
  }

  /// iOS would not let the app go on until the server wants to be asked again.
  @Test func whatWouldComeTooLateHoldsNothing() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.time.pass(900)
    phone.company.fail(.lost, .refusal(503, "server_error", retryAfter: 60))
    await app.account.wake()
    await until { phone.holds.count == 0 }
    #expect(phone.company.renewals.count == 2 && app.session.view().renewal.trouble == .serverError)
  }

  @Test func aServerThatIsAwayIsAskedLessAndLess() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    await app.account.setForeground(true)
    phone.company.state.withLock { $0.outage = .unreachable }
    for seconds in [715, 5, 10, 10, 60, 5, 10, 10, 85, 5, 10, 10, 85, 5, 10, 10, 299, 1] { await app.pass(seconds) }
    let chains = [715, 800, 910, 1020, 1345].flatMap { [$0, $0, $0 + 5, $0 + 15, $0 + 25] }
    #expect(phone.company.renewals.map(\.at) == Array(chains.prefix(22)))
  }

  /// The app was killed after the server took the token and before the new one was in the Keychain.
  @Test(arguments: [100, 130]) func aKilledAppGoesOnOrSaysWhy(later: Int) async throws {
    let phone = try Phone()
    let killed = try await phone.signedIn()
    let before = phone.keychain.items
    phone.time.pass(900)
    _ = try await killed.account.clients()
    phone.keychain.items = before
    phone.time.pass(later)

    let app = phone.start()
    #expect(app.account.launchStatus.account != nil)
    await app.account.setForeground(true)
    if later < 120 {
      #expect(await app.account.check().account != nil)
      #expect(phone.company.good == [phone.record?.refreshToken])
    } else {
      #expect(await app.account.check() == .signedOut(reason: .reused, failure: nil))
      #expect(phone.keychain.items.isEmpty)
      #expect(await app.account.signIn { phone.company.approve($0) }.account != nil)
    }
  }

  @Test(arguments: [-600.0, 600], [true, false]) func aClockThatIsOffStillRenews(seconds: Double, always: Bool)
    async throws
  {
    let phone = try Phone()
    if always { phone.time.setClock(off: seconds) }
    let app = try await phone.signedIn()
    phone.time.setClock(off: seconds)
    for _ in 0..<2 {
      phone.time.pass(900)
      _ = try await app.account.clients()
    }
    // Refused once, for the code or the first renewal. After that the app knows the server's time.
    #expect(phone.company.calls.filter { $0.proof != nil }.count == 4)
    #expect(phone.company.good == [phone.record?.refreshToken])
  }

  /// The server takes each proof once, and took this one for a copy.
  @Test func aProofSeenBeforeIsMadeAgain() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    phone.company.fail(.refusal(400, "invalid_session_proof", "replayed"))
    await app.pass(715)
    let renewals = phone.company.renewals
    #expect(renewals.map(\.at) == [715, 715] && Set(renewals.map(\.form)).count == 1)
    #expect(Set(renewals.map(\.proof)).count == 2)
    #expect(phone.company.good == [phone.record?.refreshToken])
    #expect(screen.statuses.count == 1 && screen.renewals == [SignInRenewal()])
  }

  @Test func wakingRenewsBeforeAnythingElse() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    await app.account.setForeground(false)
    await until { phone.time.nextWake == nil }
    phone.time.pass(1200)
    #expect(phone.company.renewals.isEmpty)

    await app.account.setForeground(true)
    #expect(phone.company.renewals.count == 1)
    _ = try await app.account.clients()
    #expect(phone.company.calls.suffix(2).map(\.name) == ["POST /api/oauth/token", "GET /api/v1/me/clients"])

    // The network often comes back some seconds after the app, which is nothing to tell the user.
    await app.account.setForeground(false)
    phone.time.pass(1200)
    phone.company.fail(.unreachable, .unreachable)
    await app.account.setForeground(true)
    await app.pass(5)
    _ = try await app.account.clients()
    #expect(phone.company.renewals.count == 4)
    #expect(screen.statuses.count == 1 && screen.renewals == [SignInRenewal()])
  }

  @Test func aSignInServiceThatIsDownIsWaitedFor() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    phone.company.state.withLock { $0.outage = .refusal(503, "idp_unavailable", retryAfter: 30) }
    for seconds in [715, 30, 60] { await app.pass(seconds) }
    _ = try await app.account.clients()
    #expect(screen.renewals == [SignInRenewal()])

    await app.pass(90)
    await until { screen.renewals.last?.trouble == .unconfirmed }
    await #expect(throws: AccountServiceError.self) { try await app.account.clients() }
    phone.time.pass(5)
    await app.account.wake()
    phone.company.state.withLock { $0.outage = nil }
    await app.pass(300)
    await until { screen.renewals.last?.trouble == nil }
    _ = try await app.account.clients()

    // Each failure waits longer, unless the user asks. Nothing else was shown, and no one was signed out.
    #expect(phone.company.renewals.map(\.at) == [715, 745, 805, 900, 1200])
    #expect(screen.renewals.map(\.trouble) == [nil, .unconfirmed, nil])
    #expect(screen.statuses.count == 1)
  }

  private struct End: Sendable {
    let answer: Company.Fault
    let shown: SignedOutReason
  }

  /// In a sign-in's last second the server still renews it, for no time at all.
  private static func last(access: Int) -> Company.Fault {
    .answer(
      200, #"{"access_token":"yca_0","expires_in":\#(access),"refresh_token":"ycr_0","session_expires_in":0}"#)
  }

  private static let ends = [
    End(answer: .refusal(400, "invalid_grant", "expired"), shown: .expired),
    End(answer: .refusal(400, "invalid_grant", "refresh_token_reused"), shown: .reused),
    End(answer: .refusal(400, "invalid_grant", "authorization_code_reused"), shown: .reused),
    End(answer: .refusal(400, "invalid_grant", "signed_out_from_account_page"), shown: .accountPage),
    End(answer: .refusal(400, "invalid_grant", "signed_out_by_admin"), shown: .admin),
    End(answer: .refusal(403, "group_not_allowed"), shown: .noAccess),
    End(answer: .refusal(403, "account_disabled", "account_disabled"), shown: .disabled),
    End(answer: .refusal(400, "invalid_session_proof", "signature"), shown: .expired),
    End(answer: last(access: 0), shown: .expired),
    End(answer: last(access: 5), shown: .expired),
  ]

  @Test(arguments: ends.indices) func theServersWordEndsASignIn(row: Int) async throws {
    let end = Self.ends[row]
    let phone = try Phone()
    let app = try await phone.signedIn()
    await app.account.setForeground(true)
    phone.company.fail(end.answer)
    await app.pass(715)
    await until { await app.account.status == .signedOut(reason: end.shown, failure: nil) }
    #expect(phone.keychain.items.isEmpty)
    await app.account.wake()
    #expect(phone.company.renewals.count == 1)
    let next = phone.start()
    #expect(next.account.launchStatus == .signedOut)
    #expect(await next.account.signIn { phone.company.approve($0) }.account != nil)
  }

  private struct Trouble: Sendable {
    let outage: Company.Fault
    let shown: RenewalTrouble?
    var isShownAtOnce = false
  }

  private static let troubles = [
    Trouble(outage: .unreachable, shown: .unreachable),
    Trouble(outage: .refusal(500, "server_error"), shown: .serverError),
    Trouble(outage: .refusal(503, "server_error"), shown: .serverError),
    Trouble(outage: .answer(502, "<html>Bad gateway</html>"), shown: .serverError),
    Trouble(outage: .answer(200, "<html>Sign in to the guest network</html>"), shown: .serverError),
    Trouble(outage: .refusal(503, "idp_unavailable", retryAfter: 30), shown: .unconfirmed),
    Trouble(outage: .refusal(400, "invalid_session_proof", "replayed"), shown: .serverError),
    // A proxy in front of the server that is not set up right.
    Trouble(outage: .refusal(403, "forbidden"), shown: .serverError),
    // Any other refusal, as a proxy on the way gives them, too.
    Trouble(outage: .refusal(400, "invalid_request"), shown: .serverError),
    Trouble(outage: .refusal(400, "invalid_session_proof"), shown: .serverError),
    Trouble(outage: .refusal(401, "invalid_token"), shown: .serverError),
    Trouble(outage: .refusal(404, "not_found"), shown: .serverError),
    Trouble(outage: .refusal(426, "upgrade_required"), shown: .serverError),
    // The words that end a sign-in, though not from what may say them.
    Trouble(outage: .refusal(500, "invalid_grant", "expired"), shown: .serverError),
    Trouble(outage: .refusal(503, "account_disabled"), shown: .serverError),
    Trouble(outage: .refusal(401, "invalid_grant", "expired"), shown: .serverError),
    Trouble(outage: .refusal(401, "invalid_session_proof", "signature"), shown: .serverError),
    Trouble(outage: .refusal(401, "account_disabled", "account_disabled"), shown: .serverError),
    Trouble(outage: .refusal(401, "group_not_allowed"), shown: .serverError),
    Trouble(outage: .refusal(401, "unsupported_grant_type"), shown: .serverError),
    Trouble(outage: .refusal(429, "invalid_token"), shown: nil),
    Trouble(outage: .distrusted, shown: nil),
    Trouble(
      outage: .answer(426, #"{"error":"client_upgrade_required","minimumClientVersion":"2.0.0"}"#),
      shown: .updateRequired(minimum: "2.0.0"), isShownAtOnce: true),
  ]

  @Test(arguments: troubles.indices) func troubleNeverCostsTheSignIn(row: Int) async throws {
    let trouble = Self.troubles[row]
    let phone = try Phone()
    let app = try await phone.signedIn()
    let kept = phone.record
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    phone.company.state.withLock { $0.outage = trouble.outage }
    await app.pass(715)
    if trouble.isShownAtOnce {
      await until { screen.renewals.last?.trouble == trouble.shown }
    } else {
      _ = try await app.account.clients()
      #expect(screen.renewals == [SignInRenewal()])
    }
    // A day later. Answers that get lost are asked for again a few times before anything is said.
    phone.time.pass(86_400)
    await app.account.wake()
    for seconds in [5, 10, 10] { await app.pass(seconds) }
    await until { screen.renewals.last?.trouble == trouble.shown }
    await #expect(throws: (any Error).self) { try await app.account.clients() }
    #expect(phone.record == kept)
    // Nor does it when the app starts anew.
    await app.account.setForeground(false)
    let next = phone.start()
    await next.account.setForeground(true)
    #expect(await next.account.check().account != nil)
    #expect(phone.record == kept)

    phone.company.state.withLock { $0.outage = nil }
    phone.time.pass(60)
    await next.account.wake()
    _ = try await next.account.clients()
    #expect(phone.company.good == [phone.record?.refreshToken])
    #expect(screen.statuses.count == 1)
  }

  private struct Refusal: Sendable {
    let answer: Company.Fault
    /// Nil where the sign-in goes on.
    let ends: SignedOutReason?
  }

  private static let refusals = [
    Refusal(answer: .refusal(401, "invalid_token"), ends: .invalid),
    Refusal(answer: .refusal(403, "account_disabled", "account_disabled"), ends: .disabled),
    // The same words, though not from what may say them.
    Refusal(answer: .refusal(403, "invalid_token"), ends: nil),
    Refusal(answer: .refusal(503, "account_disabled"), ends: nil),
    Refusal(answer: .refusal(400, "invalid_grant", "expired"), ends: nil),
  ]

  /// The server refuses a request, and would renew the sign-in.
  @Test(arguments: refusals.indices) func aRefusedRequestEndsASignInOnlyInTheServersWords(row: Int) async throws {
    let refusal = Self.refusals[row]
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.company.state.withLock { $0.refusal = refusal.answer }
    await #expect(throws: AccountServiceError.self) { try await app.account.clients() }
    guard refusal.ends == nil else {
      #expect(await app.account.status == .signedOut(reason: refusal.ends, failure: nil))
      return #expect(phone.keychain.items.isEmpty)
    }
    phone.company.state.withLock { $0.refusal = nil }
    _ = try await app.account.clients()
    #expect(phone.company.good == [phone.record?.refreshToken])
  }

  /// Numbers no server should give cost neither the app nor the sign-in.
  @Test func oddNumbersDoNoHarm() async throws {
    let phone = try Phone()
    phone.company.state.withLock { $0.signInLasts = "1e21" }
    let app = try await phone.signedIn()
    await app.account.setForeground(true)
    phone.company.fail(
      .answer(
        400, #"{"error":"invalid_session_proof","reason":"clock_skew","serverTime":9223372036854775807}"#),
      .answer(400, #"{"error":"invalid_session_proof","reason":"clock_skew","serverTime":32503680000}"#))
    for seconds in [715, 30, 60] { await app.pass(seconds) }
    // Signed for the right time all along, so the first good answer ends it.
    #expect(phone.company.renewals.map(\.at) == [715, 745, 805])

    // Nobody waits that long for an answer.
    phone.company.state.withLock { $0.outage = .refusal(409, "refresh_in_progress", retryAfter: 86_400) }
    phone.time.pass(900)
    let isRefused = Mutex(false)
    Task { do { _ = try await app.account.clients() } catch { isRefused.withLock { $0 = true } } }
    await until { isRefused.withLock(\.self) }
    phone.company.state.withLock { $0.outage = nil }
    await app.pass(5)
    _ = try await app.account.clients()

    // The end is in the Keychain, so it comes back at each start.
    await app.account.setForeground(false)
    let next = phone.start()
    await next.account.setForeground(true)
    #expect(await next.account.check().account != nil)
  }

  /// The device sleeps before the answer is read.
  @Test func accessThatIsOverOnItsWayIsRenewedAgain() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.time.pass(900)
    phone.company.hold("POST /api/oauth/token")
    let request = Task { try await app.account.clients() }
    await until { phone.company.held == 1 }
    phone.time.pass(900)
    phone.company.release()
    _ = try await request.value
    #expect(phone.company.renewals.map(\.at) == [900, 1800])
  }

  @Test func accessThatLastsNoTimeIsNotRenewedAllTheTime() async throws {
    let phone = try Phone()
    phone.company.state.withLock { $0.accessLasts = 1 }
    let app = try await phone.signedIn()
    await app.account.setForeground(true)
    for _ in 0..<60 { await app.pass(1) }
    #expect(phone.company.renewals.map(\.at) == [15, 30, 45, 60])
    // What the user does need not wait for that.
    phone.time.pass(2)
    _ = try await app.account.clients()
  }

  @Test func waitsAsLongAsTheServerAsks() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    phone.company.fail(.refusal(429, "rate_limited", retryAfter: 40))
    await app.pass(715)
    phone.time.pass(5)
    // Not even the user gets past this.
    await app.account.wake()
    await app.pass(35)
    // Then another renewal of this sign-in is under way at the server, as one whose connection broke.
    phone.company.fail(.refusal(409, "refresh_in_progress", retryAfter: 2))
    phone.time.pass(715)
    await until { phone.company.renewals.count == 3 && phone.time.nextWake == .seconds(2) }
    await app.pass(2)
    // And then the company's sign-in service needs longer than the app would have waited by itself, or a proxy does.
    phone.company.fail(.refusal(503, "idp_unavailable", retryAfter: 100))
    for seconds in [715, 99, 1] { await app.pass(seconds) }
    phone.company.fail(.refusal(404, "not_found", retryAfter: 100))
    for seconds in [715, 99, 1] { await app.pass(seconds) }
    #expect(phone.company.renewals.map(\.at) == [715, 755, 1470, 1472, 2187, 2287, 3002, 3102])
    #expect(phone.company.good == [phone.record?.refreshToken])
    #expect(screen.renewals == [SignInRenewal()])
  }

  @Test func aServerThatStopsRenewingLeavesTheAccessItGave() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    await app.account.setForeground(true)
    phone.company.fail(.refusal(400, "unsupported_grant_type"))
    await app.pass(715)
    #expect(phone.keychain.items.isEmpty)
    phone.time.pass(100)
    _ = try await app.account.clients()
    phone.time.pass(80)
    await until { await app.account.status == .signedOut(reason: .expired, failure: nil) }
    #expect(phone.company.renewals.count == 1)
  }

  @Test func saysWhenTheBrowserIsNeededAgain() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.time.pass(601_500)
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    await until {
      screen.renewals.last?.endsSoon == Date(timeIntervalSince1970: TestTime.start + 604_800)
    }
    for seconds in [715, 715, 715, 715, 435, 5] { await app.pass(seconds) }
    await until { await app.account.status == .signedOut(reason: .expired, failure: nil) }
    #expect(phone.keychain.items.isEmpty)
    #expect(screen.renewals.allSatisfy { $0.trouble == nil })
  }

  /// The browser, the token request, the account and the end of it, just as they were before servers renewed sign-ins,
  /// once the server said that it does not.
  @Test func aServerThatRenewsNothingIsAskedNothingNew() async throws {
    let phone = try Phone(renews: false)
    let app = phone.start()
    await app.account.setForeground(true)
    let status = await app.account.signIn { url in
      let names = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.map(\.name)
      #expect(
        names == ["client_id", "client_version", "redirect_uri", "code_challenge_method", "code_challenge", "state"])
      return phone.company.approve(url)
    }
    #expect(status.account != nil)
    #expect(phone.record?.session == nil && phone.record?.refreshToken == nil && phone.record?.accessToken != nil)
    await app.account.check()
    await app.account.syncClientMetadata()
    phone.time.pass(600)
    await app.account.wake()
    _ = try await app.account.clients()
    phone.time.pass(240)
    #expect(await app.account.check() == .signedOut(reason: .expired, failure: nil))
    let calls = phone.company.calls
    #expect(
      calls.map(\.name) == [
        "GET /api/v1/instance", "POST /api/oauth/token", "GET /api/v1/me", "GET /api/v1/me", "GET /api/v1/me/clients",
      ])
    #expect(calls[0].bearer == nil && calls[0].form.isEmpty && calls[0].json == nil)
    var form = calls[1].form
    #expect(form.removeValue(forKey: "code_verifier") != nil)
    #expect(
      form == [
        "grant_type": "authorization_code", "client_id": AccountService.clientId, "code": "code 1",
        "redirect_uri": AccountService.redirectURI,
      ])
    #expect(calls.dropFirst(2).allSatisfy { $0.bearer == "yca_2" && $0.form.isEmpty && $0.json == nil })
    #expect(calls.allSatisfy { $0.proof == nil })
    #expect(phone.keychain.items.isEmpty)
  }

  /// The server renews sign-ins, but the company's own sign-in service has no way to.
  @Test func aSignInWithoutARefreshTokenLeavesNoKey() async throws {
    let phone = try Phone()
    phone.company.state.withLock { $0.canRenew = false }
    let app = try await phone.signedIn()
    #expect(phone.record?.session == nil && phone.record?.refreshToken == nil && phone.record?.accessToken != nil)
    phone.time.pass(840)
    #expect(await app.account.check() == .signedOut(reason: .expired, failure: nil))
    #expect(phone.company.renewals.isEmpty && phone.keychain.items.isEmpty)
  }

  private struct Silence: Sendable {
    let fault: Company.Fault
    let shown: SignInFailure
  }

  private static let silences = [
    Silence(fault: .unreachable, shown: .network),
    Silence(fault: .refusal(503, "unavailable"), shown: .serverError),
    Silence(fault: .answer(502, "<html>Bad gateway</html>"), shown: .serverError),
    Silence(fault: .answer(200, "<html>Sign in to the guest network</html>"), shown: .serverError),
    Silence(fault: .refusal(403, "forbidden"), shown: .serverError),
    Silence(fault: .refusal(404, "not_found"), shown: .serverError),
    Silence(fault: .distrusted, shown: .certificateUntrusted),
    // Another server has taken its place.
    Silence(
      fault: .answer(
        200, Company.description(renews: true).replacing(Company.id, with: "550e8400-e29b-41d4-a716-446655440030")),
      shown: .serverError),
  ]

  /// Not to know whether it renews sign-ins is not to know that it does not: one for a few minutes would take the place
  /// of one that goes on for days.
  @Test(arguments: silences.indices) func aServerThatDoesNotAnswerIsNotSignedInTo(row: Int) async throws {
    let silence = Self.silences[row]
    let phone = try Phone()
    let app = try await phone.signedIn()
    let before = phone.record
    let screen = await Screen.watching(app.account)
    let failed = AccountStatus.signedOut(reason: nil, failure: silence.shown)
    phone.company.state.withLock { $0.silence = silence.fault }
    func signIn() async -> AccountStatus {
      await app.account.signIn { _ in
        Issue.record("The browser opened.")
        throw SignInCancelled()
      }
    }
    #expect(await signIn() == failed)
    #expect(phone.record == before && screen.statuses.count == 1)
    _ = try await app.account.clients()
    await app.account.signOut()
    #expect(await signIn() == failed)
    #expect(await app.account.status == failed)

    phone.company.state.withLock { $0.silence = nil }
    #expect(await app.account.signIn { phone.company.approve($0) }.account != nil)
    #expect(phone.record?.session != nil)
  }

  @Test(arguments: [false, true]) func aSignInGivenUpEarlyOpensNoBrowser(byTheApp: Bool) async throws {
    let phone = try Phone()
    let app = phone.start()
    phone.company.hold("GET /api/v1/instance")
    let signingIn = Task {
      await app.account.signIn { _ in
        Issue.record("The browser opened.")
        throw SignInCancelled()
      }
    }
    await until { phone.company.held == 1 }
    #expect(await app.account.status == .signingIn)
    if byTheApp { signingIn.cancel() } else { await app.account.cancelSignIn() }
    phone.company.release()
    #expect(await signingIn.value == .signedOut)
  }

  /// The server answers again, and the user begins anew just before the screens have heard of it.
  @Test func takingBackAFailureLeavesASignInAlone() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let failed = AccountStatus.signedOut(reason: nil, failure: .network)
    phone.company.state.withLock { $0.isAway = true }
    await app.account.signOut()
    // The server hears only now that the last one ended, or the next time if the app was just telling it.
    await until {
      phone.company.state.withLock { $0.isAway = true }
      #expect(await app.account.signIn { phone.company.approve($0) } == failed)
      phone.company.state.withLock { $0.isAway = false }
      await app.account.forgetFailure()
      #expect(await app.account.status == .signedOut)
      return phone.company.good.isEmpty
    }

    phone.company.hold("GET /api/v1/instance")
    let signingIn = Task { await app.account.signIn { phone.company.approve($0) } }
    await until { phone.company.held == 1 }
    await app.account.forgetFailure()
    phone.company.release()
    let status = await signingIn.value
    #expect(status.account?.profile.id == "emp_42")
    await app.account.forgetFailure()
    #expect(await app.account.status == status)
    _ = try await app.account.clients()
  }

  /// None of these is just the server that the sign-in began at.
  private static let otherServers: [[String]] = [
    [], ["https://other.example"], [YuyuBrand.site], [Company.origin + "/"], ["https://Yuyu.shanque.example"],
    [Company.origin + ":443"], [""], [Company.origin, Company.origin], [Company.origin, "https://other.example"],
    ["https://other.example", Company.origin],
  ]

  /// Whatever a server that was added calls itself, and whatever the answer is.
  @Test(arguments: otherServers, [false, true])
  func onlyTheServerASignInBeganAtAnswersIt(named: [String], isHosted: Bool) async throws {
    let phone = try Phone(isHosted: isHosted)
    let app = phone.start()
    let failed = AccountStatus.signedOut(reason: nil, failure: .wrongServer)
    #expect(await app.account.signIn { phone.company.approve($0, naming: named) } == failed)
    #expect(
      await app.account.signIn { Company.back(from: $0, with: "error=group_not_allowed", naming: named) } == failed)
    #expect(phone.company.calls.map(\.name) == ["GET /api/v1/instance", "GET /api/v1/instance"])
    #expect(phone.keychain.items.isEmpty)
  }

  @Test func aSignInThatEndedTakesNoLaterAnswer() async throws {
    let phone = try Phone()
    let app = phone.start()
    let late = Mutex<URL?>(nil)
    _ = await app.account.signIn { url in
      late.withLock { $0 = phone.company.approve(url) }
      return phone.company.approve(url, naming: [])
    }
    let answer = try #require(late.withLock { $0 })
    #expect(await app.account.signIn { _ in answer } == .signedOut(reason: nil, failure: .service))
    #expect(phone.company.calls.map(\.name) == ["GET /api/v1/instance", "GET /api/v1/instance"])
    #expect(await app.account.signIn { phone.company.approve($0) }.account != nil)
  }

  /// Only the app's own entry leads to the official service.
  @Test func anAddedServerIsACompanysWhateverItCallsItself() async throws {
    let phone = try Phone(isHosted: true)
    let app = try await phone.signedIn()
    #expect(phone.record?.accessToken != nil && phone.record?.refreshToken == nil)
    await app.account.check()
    phone.time.pass(840)
    #expect(await app.account.check() == .signedOut(reason: .expired, failure: nil))
    #expect(
      phone.company.calls.map(\.name) == [
        "GET /api/v1/instance", "POST /api/oauth/token", "GET /api/v1/me", "GET /api/v1/me",
      ])

    // It was added as such, and now renews sign-ins.
    phone.company.state.withLock { $0.isHosted = false }
    #expect(await app.account.signIn { phone.company.approve($0) }.account != nil)
    await app.account.check()
    let told = try #require(phone.company.calls.last { $0.name == "PATCH /api/v1/me/clients/current" }?.json)
    #expect(told["name"] == "iPhone" && told["deviceId"] == nil)
  }

  @Test(arguments: [false, true]) func signingOutLeavesNothingBehind(isServerAway: Bool) async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let token = phone.record?.refreshToken
    phone.company.state.withLock { $0.isAway = isServerAway }
    // As when the app leaves this server for good: nothing may be left even if it is killed right after.
    app.account.forgetCredentials()
    #expect(phone.keychain.items.isEmpty)
    await app.account.signOut()
    await until { Set(phone.company.revoked) == [token] }
    #expect(app.session.view().signIn == nil && phone.keychain.items.isEmpty)
    #expect(await app.account.status == .signedOut)
    // The server hears of it as soon as it can, and then no more.
    phone.company.state.withLock { $0.isAway = false }
    await until {
      await app.account.wake()
      return phone.company.good.isEmpty
    }
    let revoked = phone.company.revoked.count
    await app.account.signOut()
    #expect(phone.company.revoked.count == revoked)
    #expect(phone.start().account.launchStatus == .signedOut)
  }

  @Test(arguments: [true, false]) func aServerThatFailedHearsOfASignOutOnceMore(renews: Bool) async throws {
    let phone = try Phone(renews: renews)
    let app = try await phone.signedIn()
    let token = try #require(renews ? phone.record?.refreshToken : phone.record?.accessToken)
    phone.company.state.withLock { $0.revokeFaults = [.refusal(503, "server_error")] }
    await app.account.signOut()
    #expect(await app.account.status == .signedOut)
    #expect(phone.keychain.items.isEmpty)
    await until { phone.time.nextWake == .milliseconds(1500) }
    #expect(phone.company.revoked == [token])
    phone.time.pass(2)
    await until { phone.company.revoked == [token, token] && phone.holds.count == 0 }
    #expect(phone.time.nextWake == nil)
  }

  @Test func whatTheKeychainRefusedIsMadeUpFor() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let before = phone.record
    phone.keychain.refused = [.write, .delete]
    phone.time.pass(900)
    _ = try await app.account.clients()
    #expect(phone.record == before)
    phone.keychain.refused = []
    await app.account.wake()
    #expect(phone.company.good == [phone.record?.refreshToken])

    phone.keychain.refused = [.delete]
    await app.account.signOut()
    #expect(phone.record != nil)
    // Another part of the app that opens now does not take it for a sign-in.
    #expect(phone.app(app.store, app.session).account.launchStatus == .signedOut)
    phone.keychain.refused = []
    await app.account.wake()
    #expect(phone.keychain.items.isEmpty)
  }

  /// As right after the device started. That says nothing of whether there is a sign-in.
  @Test(arguments: [false, true]) func aKeychainThatCannotBeReadYetIsReadAgain(whileSigningIn: Bool) async throws {
    let phone = try Phone()
    _ = try await phone.signedIn()
    phone.keychain.refused = [.read, .write, .delete]
    let app = phone.start()
    #expect(app.account.launchStatus == .signedOut)
    await app.account.wake()
    #expect(await app.account.status == .signedOut)
    phone.keychain.refused = []
    if whileSigningIn {
      let status = await app.account.signIn { _ in
        Issue.record("The browser is not needed.")
        throw SignInCancelled()
      }
      #expect(status.account?.profile.id == "emp_42")
    } else {
      await app.account.setForeground(true)
      #expect(await app.account.status.account?.profile.id == "emp_42")
    }
    _ = try await app.account.clients()
    #expect(phone.company.good == [phone.record?.refreshToken])
  }

  /// The server in use was moved or closed, or the app was deleted, all of which the Keychain does not know.
  @Test func onlyTheServerInUseKeepsItsSignIn() async throws {
    let phone = try Phone()
    let scope = phone.server.storageScope
    let session = CompanySession.shared(scope, in: phone.keychain)
    #expect(CompanySession.shared(scope, in: phone.keychain) === session)
    let app = phone.app(AccountStore(store: phone.keychain, scope: scope, session: session), session)
    #expect(await app.account.signIn { phone.company.approve($0) }.account != nil)
    let others = ["kettu-account", "device-key", "yuyu-instance-account-0123", "yuyu-instance-account-0123-probe"]
    for item in others { phone.keychain.items[item] = Data(item.utf8) }
    CompanySession.removeOthers(than: scope, of: Array(phone.keychain.items.keys), in: phone.keychain)
    #expect(Set(phone.keychain.items.keys) == ["kettu-account", "device-key", scope.keychainAccount])

    // Another one is in use now, while this one is being renewed.
    phone.company.hold("POST /api/oauth/token")
    phone.company.state.withLock { $0.access = [:] }
    let request = Task { try await app.account.clients() }
    await until { phone.company.held == 1 }
    let official = InstanceStorageScope(instance: .official())
    CompanySession.removeOthers(than: official, of: Array(phone.keychain.items.keys), in: phone.keychain)
    phone.company.release()
    await #expect(throws: AccountNotSignedIn.self) { try await request.value }
    await until { phone.holds.count == 0 }
    #expect(Set(phone.keychain.items.keys) == ["kettu-account", "device-key"])
    #expect(phone.company.good.isEmpty)
  }

  @Test func secretsStayOnThisDevice() {
    let item = KeychainStore(service: "test").attributes(of: Data([1]), account: "test", group: nil)
    #expect(item[kSecAttrAccessible] as? String == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    #expect(item[kSecAttrSynchronizable] as? Bool == false)
  }

  @Test func aRenewalThatComesTooLateLeavesNothingBehind() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let token = phone.record?.refreshToken
    phone.time.pass(900)
    phone.company.hold("POST /api/oauth/token")
    let request = Task { try await app.account.clients() }
    await until { phone.company.held == 1 }
    let late = phone.company.good
    await app.account.signOut()
    #expect(phone.keychain.items.isEmpty)
    phone.company.release()
    await #expect(throws: AccountNotSignedIn.self) { try await request.value }
    await until { phone.company.revoked.count == 2 }
    #expect(phone.company.revoked == [token] + late)
    #expect(phone.keychain.items.isEmpty && app.session.view().signIn == nil)
    #expect(await app.account.status == .signedOut)
  }

  /// A request is given up, as with the screen it was for, while the renewal it waits for is on its way.
  @Test func aCallerThatGivesUpDoesNotLoseTheRenewal() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.time.pass(900)
    phone.company.hold("POST /api/oauth/token")
    let request = Task { try await app.account.clients() }
    await until { phone.company.held == 1 }
    request.cancel()
    phone.company.release()
    await until { phone.company.good == [phone.record?.refreshToken] }
    #expect(phone.company.renewals.count == 1)
  }

  @Test func signingInAgainReplacesTheSignIn() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let before = try #require(phone.record)
    let screen = await Screen.watching(app.account)
    #expect(await app.account.signIn { _ in throw SignInCancelled() } == .signedOut)
    #expect(await app.account.signIn { _ in throw URLError(.unknown) } == .signedOut(reason: nil, failure: .local))
    #expect(screen.statuses.count == 1 && phone.record == before && phone.company.revoked.isEmpty)

    phone.company.state.withLock { $0.account = "emp_43" }
    #expect(await app.account.signIn { phone.company.approve($0) }.account?.profile.id == "emp_43")
    let after = try #require(phone.record)
    #expect(after.account.profile.id == "emp_43")
    #expect(after.session?.key != before.session?.key && after.refreshToken != before.refreshToken)
    await until { phone.company.revoked == [before.refreshToken] }
    phone.time.pass(900)
    _ = try await app.account.clients()
    #expect(phone.company.good == [phone.record?.refreshToken])
  }

  @Test func onlyANewSignInReplacesTheOwnerForEveryObserver() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let other = phone.app(app.store, app.session)
    let owner = app.account.pairingAccount
    let peer = other.account.pairingAccount
    phone.time.pass(900)
    phone.company.state.withLock { $0.name = "River" }
    let refreshed = await app.account.check()
    #expect(refreshed.account?.profile.name == "River")
    #expect(phone.company.renewals.count == 1)
    #expect(await app.account.signIn { _ in throw SignInCancelled() } == .signedOut)
    #expect(owner.isCurrent && peer.isCurrent)

    let screen = await Screen.watching(app.account)
    #expect(await app.account.signIn { phone.company.approve($0) } == refreshed)
    #expect(!owner.isCurrent)
    await until { !peer.isCurrent && screen.statuses.count == 2 }
    #expect(screen.statuses == [refreshed, refreshed])
    #expect(app.account.pairingAccount.isCurrent && other.account.pairingAccount.isCurrent)
  }

  enum LeaveStage: CaseIterable, Sendable { case prepared, waiting, finalAccess }

  @MainActor @Test(arguments: LeaveStage.allCases, [false, true])
  func sameAccountSignInInvalidatesTeamLeave(stage: LeaveStage, renamed: Bool) async throws {
    let s = try TeamLeavingTests.Setting()
    try await s.open().end()
    let keys = try s.phone.keys
    let phone = try Phone()
    phone.company.state.withLock { $0.account = s.me.id }
    let login = phone.start().account
    let first = await login.signIn { phone.company.approve($0) }
    try #require(first.account?.profile.id == s.me.id)

    let reached = AsyncStream.makeStream(of: Void.self)
    let resume = AsyncStream.makeStream(of: Void.self)
    defer { resume.continuation.finish() }
    @Sendable func pause() async {
      reached.continuation.finish()
      for await _ in resume.stream { break }
    }
    var time = s.world.time
    time.sleep = { [sleep = time.sleep] until in
      await pause()
      try await sleep(until)
    }
    let api = TeamServer(base: TeamWorld.url, fetch: { try await s.world.fetch($0) }) { refused in
      if stage == .finalAccess && s.world.now.asked.count == 1 { await pause() }
      guard case .token = await login.teamAccess(of: s.me.id, refused: refused) else { return .unavailable }
      return .token(s.me.id)
    }
    let following = s.following(time: time)
    let old = try await s.follow(following, login, api: api)
    await old.load()
    s.resetRequests()
    let review = try await old.reviewLeave(s.world.id)
    if stage == .waiting { try await s.fillWindow(old) }
    let leaving = Task {
      defer { reached.continuation.finish() }
      if stage == .prepared { await pause() }
      return try await old.leave(review)
    }
    for await _ in reached.stream { break }
    let reads = s.world.now.asked.count
    #expect(reads == 1)
    if renamed { phone.company.state.withLock { $0.name = "River" } }
    let second = await login.signIn { phone.company.approve($0) }
    try #require(second.account?.profile.id == s.me.id)
    #expect((first != second) == renamed)
    // The status stream need not have reached the screen by the time the old operation resumes.
    resume.continuation.finish()
    await #expect(throws: TeamLeaveError.changed) { try await leaving.value }
    await #expect(throws: TeamLeaveError.changed) { try await old.reviewLeave(s.world.id) }
    #expect(s.world.now.asked.count == reads && s.posts.isEmpty)
    #expect(try s.phone.keys == keys)
    #expect(!following.isSignedIn(as: login.pairingAccount, id: s.me.id))

    let next = try await s.follow(following, login, api: api)
    await old.end()
    #expect(next.requests.window === old.requests.window)
    #expect(await next.team?.id == s.world.id)
    s.resetRequests()
    let fresh = try await next.reviewLeave(s.world.id)
    #expect(try await next.leave(fresh) == .cleared)
    #expect(s.posts.count == 1)
  }

  @Test func accessForTeamsIsTheirAccountsAlone() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let token = try #require(await app.account.accessToken())
    #expect(await app.account.teamAccess(of: "emp_42", refused: nil) == .token(token))
    phone.company.state.withLock { $0.isAway = true }
    #expect(await app.account.teamAccess(of: "emp_42", refused: token) == .unavailable)
    phone.company.state.withLock { ($0.isAway, $0.account) = (false, "emp_43") }

    // Another part of the app signs in as somebody else, which this one may not have heard of yet.
    let other = phone.app(app.store, app.session)
    #expect(await other.account.signIn { phone.company.approve($0) }.account?.profile.id == "emp_43")
    #expect(await app.account.teamAccess(of: "emp_42", refused: nil) == .signedOut)
    let next = try #require(await other.account.accessToken())
    #expect(await app.account.teamAccess(of: "emp_43", refused: nil) == .token(next))
    await app.account.signOut()
    #expect(await app.account.teamAccess(of: "emp_43", refused: nil) == .signedOut)
  }

  /// The company's sign-in service is down for so long that the user signs in once more, which then is not renewed.
  @Test func aNewSignInTakesTheOldTroubleAway() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    let screen = await Screen.watching(app.account)
    await app.account.setForeground(true)
    phone.company.state.withLock {
      $0.outage = .refusal(503, "idp_unavailable")
      $0.canRenew = false
    }
    await app.pass(900)
    await until { screen.renewals.last?.trouble == .unconfirmed }
    #expect(await app.account.signIn { phone.company.approve($0) }.account != nil)
    await until { screen.renewals.last == SignInRenewal() && phone.time.nextWake == nil }
    _ = try await app.account.clients()
  }

  @Test func aRenewalTheKeychainRefusesGoesOnInMemory() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.keychain.refused = [.write]
    for _ in 0..<2 {
      phone.time.pass(900)
      _ = try await app.account.clients()
      // Sent again after a restart, the old one would look stolen.
      #expect(phone.keychain.items.isEmpty)
    }
    phone.keychain.refused = []
    phone.time.pass(900)
    _ = try await app.account.clients()
    #expect(phone.company.good == [phone.record?.refreshToken])
  }

  @Test func withoutAKeychainThereIsNoKey() async throws {
    let phone = try Phone()
    phone.keychain.refused = [.write]
    _ = await phone.start().account.signIn { url in
      #expect(url.query()?.contains("bind_pk_sha256") == false)
      throw SignInCancelled()
    }
  }

  @Test func theServerHearsWhichDeviceThisIs() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    await app.account.check()
    await app.account.check()
    let calls = phone.company.calls.filter { $0.name == "PATCH /api/v1/me/clients/current" }
    #expect(
      calls.map(\.json) == [
        .object(["name": "iPhone", "os": "iOS 26.2", "arch": "arm64", "version": "1.2"])
      ])
  }

  @Test func whatHoldsASignInPrintsNothingOfIt() async throws {
    let phone = try Phone()
    _ = try await phone.signedIn()
    let record = try #require(phone.record)
    let session = try #require(record.session)
    let parts: [(part: Any, name: String)] = [
      (record, "AccountStore.Stored"), (session, "AccountStore.Session"),
      (try #require(SessionKey(seed: session.key)), "SessionKey"),
      (TokenSet(accessToken: "yca_secret", refreshToken: "ycr_secret", accessExpiresAt: .now), "TokenSet"),
      (SessionTokens(accessToken: "yca_secret", refreshToken: "ycr_secret", lifetime: 900), "SessionTokens"),
    ]
    for (part, name) in parts {
      // By itself, as a log of an error prints it, and in something else.
      #expect(["\(part)", String(reflecting: part), "\([part])"] == [name, name, "[\(name)]"])
    }
  }

  @Test func logsSayNothingAServerCouldSlipIn() {
    var error = AccountServiceError(
      code: "invalid_grant", message: "ycr_secret", status: 400, reason: "expired")
    error.requestId = "0190f3a4-0000-7000-8000-000000000001"
    #expect(error.forLog == "400 invalid_grant (expired), request 0190f3a4-0000-7000-8000-000000000001")
    error.code = "ycr_Secret"
    error.reason = "refresh_token=ycr_secret"
    error.requestId = "ycr_secret"
    #expect(error.forLog == "400 ? (?), request ?")
  }

  @Test func reportsHoldNoSecrets() async throws {
    let phone = try Phone()
    let app = try await phone.signedIn()
    phone.time.pass(900)
    _ = try await app.account.clients()
    let sent = try #require(phone.company.renewals.first)
    let bearer = try #require(phone.company.calls.last?.bearer)
    let proof = try #require(sent.proof)
    let token = try #require(sent.form["refresh_token"])
    let record = try #require(phone.keychain.items.values.first.map { String(decoding: $0, as: UTF8.self) })
    let key = try #require(phone.record?.session?.key.base64EncodedString())
    let text = """
      Yuyu-Session-Proof: \(proof)
      ["Authorization": "Bearer \(bearer)"] \(token) refresh_token=\(token.replacing("+", with: "%2B"))&x=1
      \(record)
      https://shanque.example/?next=refresh_token%3D\(token)&proof=pgBQ%2Fa%2Bb%3D.c%2Fd%2Be%3D%3D
      "\(record.replacing("\\", with: "\\\\").replacing("\"", with: "\\\""))"
      """
    let masked = SignInSecrets.masked(text)
    let halves = proof.split(separator: ".").map(String.init)
    // As it is, in the record, and in the record as text.
    let keys = ["/", "\\/", "\\\\/"].map { key.replacing("/", with: $0) }
    for secret in [bearer, token] + keys + halves { #expect(!masked.contains(secret)) }
    #expect(masked.contains("Yuyu-Session-Proof: ***\n") && masked.contains("&proof=***\n"))
    #expect(masked.contains(phone.record?.account.profile.id ?? "?"))
    #expect(
      SignInSecrets.masked("Company sign-in renewal: 503 idp_unavailable")
        == "Company sign-in renewal: 503 idp_unavailable")
  }
}
