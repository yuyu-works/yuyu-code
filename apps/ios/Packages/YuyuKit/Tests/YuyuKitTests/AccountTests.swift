import CryptoKit
import Foundation
import Security
import Synchronization
import Testing

@testable import YuyuKit

/// The account service's OAuth endpoints and `me` in the same process, as the cloud's account
/// Worker answers them: codes bound to their PKCE challenge, refresh tokens that rotate and sign
/// the family out when one is used twice, and revoking.
final class FakeAccountService: Sendable {
  struct State {
    /// Codes the website handed out, with the challenge and the account each is for.
    var codes: [String: (challenge: String, account: String)] = [:]
    var refreshTokens: [String: (family: Int, used: Bool)] = [:]
    var accessTokens: [String: Int] = [:]
    /// Families signed out, with the service's reason.
    var revoked: [Int: String] = [:]
    var families = 0
    var refreshes = 0
    /// One retry after a lost reply while the successor is still unused.
    var retryable: String?
    var revokes: [String] = []
    /// What the next requests to revoke get in place of an answer: a status, or 0 when none gets through.
    var revokeFaults: [Int] = []
    var id = "account-a"
    var name: String? = "Ada"
    /// The account's other signed-in clients, as `(id, kind, name)`.
    var others: [(id: String, kind: String, name: String)] = []
    /// The answer the token endpoint gives every exchange instead, as a full plan's.
    var exchangeError: (status: Int, body: String)?
    var lastForm: [String: String] = [:]
    /// Problem reports sent, each part of the form by its name.
    var reports: [[String: Data]] = []
    var reportAttempts = 0
    var submissionIDs: [Data?] = []
    var reportExpiryCode = "invalid_token"
    var rejectNextReport = false
    var rejectAllReports = false
    /// Metadata patches received on `PATCH /api/v1/me/clients/current`.
    var patches: [JSONValue] = []
    /// Optional status code override for `PATCH /api/v1/me/clients/current`.
    var patchStatus: Int = 200
  }

  let state = Mutex(State())
  let base = URL(string: "https://www.kettu.test")!

  var service: AccountService {
    AccountService(
      base: base,
      fetch: { [self] request in
        // As over a network, so callers that come meanwhile find the request in flight.
        try await Task.sleep(for: .milliseconds(20))
        return try answer(request)
      })
  }

  /// The callback the website would hand back after the user approves `url`'s request.
  func approve(_ url: URL) -> URL {
    let query = Self.query(url.query ?? "")
    let code = "code-\(UUID().uuidString)"
    state.withLock { $0.codes[code] = (query["code_challenge"] ?? "", "account-a") }
    return URL(string: "\(AccountService.redirectURI)?code=\(code)&state=\(query["state"] ?? "")")!
  }

  func answer(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
    let path = request.url!.path()
    let contentType = request.value(forHTTPHeaderField: "Content-Type") ?? ""
    let isForm = contentType.hasPrefix("application/x-www-form-urlencoded")
    let form = isForm ? Self.query(String(decoding: request.httpBody ?? Data(), as: UTF8.self)) : [:]
    let (status, body) = state.withLock { state -> (Int, String) in
      state.lastForm = form
      switch path {
      case "/api/oauth/token": return token(form, &state)
      case "/api/oauth/revoke":
        let token = form["token"] ?? ""
        state.revokes.append(token)
        if !state.revokeFaults.isEmpty {
          return (state.revokeFaults.removeFirst(), #"{"error":"server_error","message":"About \#(token)"}"#)
        }
        if let family = state.refreshTokens[form["token"] ?? ""]?.family { state.revoked[family] = "signed_out" }
        return (200, "")
      case "/api/v1/me/clients/current" where request.httpMethod == "PATCH":
        guard bearer(request, state) != nil else { return Self.invalidToken }
        if state.patchStatus != 200 {
          return (state.patchStatus, #"{"error":"not_found","message":"Not supported."}"#)
        }
        if let body = request.httpBody, let parsed = try? JSONDecoder().decode(JSONValue.self, from: body) {
          state.patches.append(parsed)
        }
        return (200, #"{"client":{"id":"family-1","kind":"ios","name":"iPhone","os":"iOS 26.1","current":true}}"#)
      case "/api/v1/me/clients":
        guard let family = bearer(request, state) else { return Self.invalidToken }
        let own = #"{"id":"family-\#(family)","kind":"ios","name":"iPhone","os":"iOS 26.1","current":true}"#
        let others = state.others.map {
          #"{"id":"\#($0.id)","kind":"\#($0.kind)","name":"\#($0.name)","os":"macOS 26.1","version":"0.3.0","#
            + #""lastUsedAt":"2026-11-08T09:41:00.000Z","current":false}"#
        }
        return (200, #"{"clients":[\#(([own] + others).joined(separator: ","))]}"#)
      case let path where path.hasPrefix("/api/v1/me/clients/") && request.httpMethod == "DELETE":
        guard bearer(request, state) != nil else { return Self.invalidToken }
        let id = String(path.dropFirst("/api/v1/me/clients/".count))
        guard let index = state.others.firstIndex(where: { $0.id == id }) else {
          return (404, #"{"error":"client_not_found","message":"No such signed-in client."}"#)
        }
        state.others.remove(at: index)
        return (204, "")
      case "/api/v1/reports/capabilities":
        guard request.httpMethod == "GET", request.httpBody == nil, bearer(request, state) != nil else {
          return Self.invalidToken
        }
        return (200, #"{"assistantConsent":"v1"}"#)
      case "/api/v1/reports" where request.httpMethod == "POST":
        state.reportAttempts += 1
        let type = request.value(forHTTPHeaderField: "Content-Type") ?? ""
        guard type.hasPrefix("multipart/form-data; boundary="), let body = request.httpBody else {
          return (400, #"{"error":"invalid_request","message":"The body must be multipart/form-data."}"#)
        }
        let parts = Self.parts(body, boundary: String(type.dropFirst("multipart/form-data; boundary=".count)))
        state.submissionIDs.append(parts["submissionId"])
        if state.rejectNextReport {
          state.rejectNextReport = false
          return (400, #"{"error":"invalid_request"}"#)
        }
        guard !state.rejectAllReports, bearer(request, state) != nil else {
          return (401, #"{"error":"\#(state.reportExpiryCode)"}"#)
        }
        state.reports.append(parts)
        return (201, #"{"id":"KR-7ZQ4MX"}"#)
      case "/api/v1/me":
        guard bearer(request, state) != nil else { return Self.invalidToken }
        let name = state.name.map { "\"\($0)\"" } ?? "null"
        return (
          200,
          """
          {"account":{"id":"\(state.id)","email":"ada@example.com","name":\(name),"avatarUrl":"/api/v1/avatars/a.webp",\
          "createdAt":"2026-11-01T00:00:00.000Z"},"subscription":{"status":"none"},\
          "plan":{"id":"free","name":"Free","maxDevices":3,"storageBytes":104857600},\
          "usage":{"devices":2,"storageBytes":1024}}
          """
        )
      default: return (404, #"{"error":"not_found","message":"No such path."}"#)
      }
    }
    if status == 0 { throw URLError(.notConnectedToInternet) }
    return (
      Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    )
  }

  private static let invalidToken =
    (401, #"{"error":"invalid_token","message":"The access token is missing, expired or revoked."}"#)

  /// The family of the request's access token, nil when it is unknown or signed out.
  private func bearer(_ request: URLRequest, _ state: State) -> Int? {
    let token = (request.value(forHTTPHeaderField: "Authorization") ?? "").replacingOccurrences(of: "Bearer ", with: "")
    guard let family = state.accessTokens[token], state.revoked[family] == nil else { return nil }
    return family
  }

  private func token(_ form: [String: String], _ state: inout State) -> (Int, String) {
    func grant(_ message: String, reason: String? = nil) -> (Int, String) {
      let reason = reason.map { #","reason":"\#($0)""# } ?? ""
      return (400, #"{"error":"invalid_grant","error_description":"\#(message)"\#(reason)}"#)
    }
    func issue(_ family: Int) -> (Int, String) {
      let access = "access-\(UUID().uuidString)"
      let refresh = "refresh-\(UUID().uuidString)"
      state.accessTokens[access] = family
      state.refreshTokens[refresh] = (family, false)
      return (
        200, #"{"access_token":"\#(access)","token_type":"Bearer","expires_in":3600,"refresh_token":"\#(refresh)"}"#
      )
    }
    guard form["client_id"] == AccountService.clientId else {
      return (401, #"{"error":"invalid_client","error_description":"Unknown `client_id`."}"#)
    }
    switch form["grant_type"] {
    case "authorization_code":
      if let error = state.exchangeError { return error }
      guard let code = state.codes.removeValue(forKey: form["code"] ?? "") else { return grant("Not valid.") }
      let verifier = form["code_verifier"] ?? ""
      guard form["redirect_uri"] == AccountService.redirectURI, PKCE(verifier: verifier).challenge == code.challenge
      else { return grant("`code_verifier` does not match the code challenge.") }
      state.families += 1
      return issue(state.families)
    case "refresh_token":
      state.refreshes += 1
      let token = form["refresh_token"] ?? ""
      guard let kept = state.refreshTokens[token] else { return grant("Not valid.") }
      if let reason = state.revoked[kept.family] { return grant("Signed out.", reason: reason) }
      if kept.used, state.retryable == token {
        state.retryable = nil
        return issue(kept.family)
      }
      if kept.used {
        state.revoked[kept.family] = "refresh_token_reused"
        return grant("Used twice.", reason: "refresh_token_reused")
      }
      state.refreshTokens[token]?.used = true
      return issue(kept.family)
    default:
      return (400, #"{"error":"unsupported_grant_type","error_description":"Unsupported."}"#)
    }
  }

  /// A multipart form's parts by name, as the Worker's `formData()` reads them.
  static func parts(_ body: Data, boundary: String) -> [String: Data] {
    var parts: [String: Data] = [:]
    let delimiter = Data("--\(boundary)".utf8)
    var rest = body[...]
    while let start = rest.range(of: delimiter) {
      rest = rest[start.upperBound...]
      guard let end = rest.range(of: delimiter) else { break }
      let part = rest[..<end.lowerBound]
      guard let split = part.range(of: Data("\r\n\r\n".utf8)) else { continue }
      let head = String(decoding: part[..<split.lowerBound], as: UTF8.self)
      guard let name = head.firstMatch(of: #/name="([^"]+)"/#)?.1 else { continue }
      parts[String(name)] = Data(part[split.upperBound...].dropLast(2))
    }
    return parts
  }

  static func query(_ text: String) -> [String: String] {
    var parts = URLComponents()
    parts.percentEncodedQuery = text.replacingOccurrences(of: "+", with: "%20")
    return Dictionary(
      (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
  }
}

private let client = AccountClientInfo(name: "iPhone", os: "iOS 26.1", arch: "arm64", version: "0.3.0")

/// The wait before a second try, which is over when the test says so, and what the account logs.
private final class Later: Sendable {
  private struct State {
    var asked: [Duration] = []
    var waiting: [CheckedContinuation<Void, Never>] = []
    var lines: [String] = []
  }

  private let state = Mutex(State())

  var asked: [Duration] { state.withLock { $0.asked } }
  var lines: [String] { state.withLock { $0.lines } }

  func log(_ line: String) { state.withLock { $0.lines.append(line) } }

  func pause(_ duration: Duration) async {
    await withCheckedContinuation { wake in
      state.withLock {
        $0.asked.append(duration)
        $0.waiting.append(wake)
      }
    }
  }

  /// Waits until something waits, and wakes it.
  func come() async {
    await until { state.withLock { !$0.waiting.isEmpty } }
    let waiting = state.withLock { state in
      defer { state.waiting = [] }
      return state.waiting
    }
    for wake in waiting { wake.resume() }
  }

  func until(_ place: SourceLocation = #_sourceLocation, _ holds: () -> Bool) async {
    let deadline = ContinuousClock.now + .seconds(10)
    while !holds() {
      guard ContinuousClock.now < deadline else {
        Issue.record("It never came to that.", sourceLocation: place)
        return
      }
      try? await Task.sleep(for: .milliseconds(1))
    }
  }
}

struct AccountSetup {
  let service = FakeAccountService()
  let secrets = MemorySecrets()

  func account(now: @escaping @Sendable () -> Date = Date.init) -> YuyuAccount {
    YuyuAccount(
      service: service.service, store: AccountStore(store: secrets), client: client, language: { "en" }, now: now)
  }

  fileprivate func signedIn(_ later: Later) async -> YuyuAccount {
    let account = YuyuAccount(
      service: service.service, store: AccountStore(store: secrets), client: client, language: { "en" },
      pause: { await later.pause($0) }, log: { later.log($0) })
    _ = await account.signIn { [service] url in service.approve(url) }
    return account
  }

  /// A different profile ends the official sign-in. The new account must sign in for itself.
  func changeProfile(to id: String, on account: YuyuAccount) async throws {
    service.state.withLock { $0.id = id }
    try #require(await account.check() == .signedOut(reason: .invalid, failure: nil))
    let replacement = await account.signIn { [service] url in service.approve(url) }
    try #require(replacement.account?.profile.id == id)
  }

  func refreshToken() throws -> String {
    let kept = try #require(try secrets.read(account: "kettu-account"))
    return try #require(try JSONDecoder().decode(AccountStore.Stored.self, from: kept).refreshToken)
  }

  /// Signs in as the user would on the website, approving the request.
  func signedIn(now: @escaping @Sendable () -> Date = Date.init) async -> YuyuAccount {
    let account = account(now: now)
    _ = await account.signIn { [service] url in service.approve(url) }
    return account
  }
}

/// The keychain before the first unlock after a restart: nothing kept can be read, though it is there.
private final class LockedSecrets: SecretStore {
  let kept = MemorySecrets()
  let locked = Mutex(true)
  let refuseRotation = Mutex(false)

  func read(account: String) throws -> Data? {
    if locked.withLock({ $0 }) { throw KeychainError(status: errSecInteractionNotAllowed) }
    return try kept.read(account: account)
  }

  func add(_ secret: Data, account: String) throws -> Data { try kept.add(secret, account: account) }
  func write(_ secret: Data, account: String) throws {
    if refuseRotation.withLock({ $0 }) {
      throw KeychainError(status: errSecInteractionNotAllowed)
    }
    try kept.write(secret, account: account)
  }
  func delete(account: String) throws { try kept.delete(account: account) }
  func unlock() { locked.withLock { $0 = false } }
}

@Suite(.timeLimit(.minutes(1))) struct AccountReadsAfterUnlock {
  private let service = FakeAccountService()
  private let secrets = LockedSecrets()

  private func account() -> YuyuAccount {
    YuyuAccount(service: service.service, store: AccountStore(store: secrets), client: client, language: { "en" })
  }

  @Test func keepsAccessOnWriteFailureAndRepairsTheRecordBeforeTheNextRefresh() async throws {
    _ = try await keepASignIn()
    secrets.unlock()
    let store = AccountStore(store: secrets)
    let original = try #require(try store.read()?.refreshToken)
    let first = account()
    let second = account()
    secrets.refuseRotation.withLock { $0 = true }
    async let foreground = first.accessToken()
    async let background = second.accessToken()
    let results = await [foreground, background]
    let access = try #require(results[0])
    #expect(results[1] == access)
    #expect(await first.accessToken() == access)
    #expect(service.state.withLock { $0.refreshes } == 1)
    #expect(try store.read()?.refreshToken == original)

    let next = try #require(
      service.state.withLock { state in
        state.refreshTokens.first(where: { !$0.value.used })?.key
      })
    secrets.refuseRotation.withLock { $0 = false }
    let checking = AccountService(
      base: service.base,
      fetch: { [service] request in
        #expect(try store.read()?.refreshToken == next)
        return try service.answer(request)
      })
    let another = YuyuAccount(service: checking, store: store, client: client, language: { "en" })
    let fresh = try #require(await another.accessToken())
    #expect(fresh != access)
    #expect(service.state.withLock { $0.lastForm["refresh_token"] } == next)
    #expect(service.state.withLock { $0.refreshes } == 2)
    #expect(try store.read()?.refreshToken != next)
  }

  @Test func continuesRotatingInMemoryWhileWritesFail() async throws {
    _ = try await keepASignIn()
    secrets.unlock()
    secrets.refuseRotation.withLock { $0 = true }
    let first = try #require(await account().accessToken())
    let second = try #require(await account().accessToken())
    #expect(first != second)
    secrets.refuseRotation.withLock { $0 = false }
    #expect(await account().accessToken() != nil)
    #expect(service.state.withLock { $0.refreshes } == 3)
    #expect(service.state.withLock { $0.revoked.isEmpty })
  }

  @Test(arguments: [0, 60, 121])
  func restartsFromTheSavedSignInAfterAnInterruptedRefresh(seconds: Int) async throws {
    let signedIn = try await keepASignIn()
    secrets.unlock()
    let original = try #require(try secrets.read(account: "kettu-account"))
    let snapshot = MemorySecrets()
    let interrupted = AccountService(
      base: service.base,
      fetch: { [service, secrets] request in
        // Capture only the bytes on disk during the request. The restarted process
        // has a different secret store and shares no in-memory refresh state.
        try snapshot.write(try #require(try secrets.read(account: "kettu-account")), account: "kettu-account")
        if seconds > 0 {
          _ = try service.answer(request)
          if seconds <= 120 {
            service.state.withLock { $0.retryable = $0.lastForm["refresh_token"] }
          }
        }
        throw URLError(.networkConnectionLost)
      })
    let previous = YuyuAccount(
      service: interrupted, store: AccountStore(store: secrets), client: client, language: { "en" })
    #expect(await previous.accessToken() == nil)
    #expect(try snapshot.read(account: "kettu-account") == original)
    let restarted = YuyuAccount(
      service: service.service, store: AccountStore(store: snapshot), client: client, language: { "en" })
    #expect(restarted.launchStatus == .signedIn(signedIn))
    let before = service.state.withLock { $0.refreshes }
    let token = await restarted.accessToken()
    #expect(service.state.withLock { $0.refreshes } == before + 1)
    if seconds > 120 {
      #expect(token == nil)
      #expect(await restarted.status == .signedOut(reason: .reused, failure: nil))
      #expect(try snapshot.read(account: "kettu-account") == nil)
    } else {
      #expect(token != nil)
      #expect(await restarted.status == .signedIn(signedIn))
    }
  }

  @Test func readsAnExistingOfficialSignInWithoutAdditionalFields() async throws {
    struct ExistingSignIn: Codable {
      let account: SignedInAccount
      let refreshToken: String
    }
    let signedIn = try await keepASignIn()
    secrets.unlock()
    let token = try #require(try AccountStore(store: secrets).read()?.refreshToken)
    let bytes = try JSONEncoder().encode(ExistingSignIn(account: signedIn, refreshToken: token))
    try secrets.write(bytes, account: "kettu-account")
    let restored = account()
    #expect(restored.launchStatus == .signedIn(signedIn))
    #expect(await restored.accessToken() != nil)
    let saved = try #require(try secrets.read(account: "kettu-account"))
    let fields = try #require(try JSONSerialization.jsonObject(with: saved) as? [String: Any])
    #expect(Set(fields.keys) == ["account", "refreshToken"])
  }

  @Test func unreadableSignInIsNeverRotatedOrOverwritten() async throws {
    _ = try await keepASignIn()
    secrets.unlock()
    let existing = account()
    let before = try secrets.read(account: "kettu-account")
    secrets.locked.withLock { $0 = true }
    #expect(await existing.accessToken() == nil)
    #expect(service.state.withLock { $0.refreshes } == 0)
    secrets.unlock()
    #expect(try secrets.read(account: "kettu-account") == before)
    #expect(await existing.accessToken() != nil)
  }

  /// Leaves a sign-in on the device, as an earlier launch did.
  private func keepASignIn() async throws -> SignedInAccount {
    let earlier = YuyuAccount(
      service: service.service, store: AccountStore(store: secrets.kept), client: client, language: { "en" })
    let status = await earlier.signIn { [service] url in service.approve(url) }
    return try #require(status.account)
  }

  @Test func bringsBackASignInThatCouldNotBeReadAtLaunchAndTellsItOnce() async throws {
    let signedIn = try await keepASignIn()
    let account = account()
    var statuses = account.statuses().makeAsyncIterator()
    #expect(await statuses.next() == .signedOut)
    // Still locked: nothing changes.
    #expect(await account.readStored() == false)

    secrets.unlock()
    // Required, or waiting for the status below would never end.
    try #require(await account.readStored())
    #expect(await account.readStored() == false)
    #expect(await account.status == .signedIn(signedIn))
    #expect(await statuses.next() == .signedIn(signedIn))
    #expect(await account.accessToken() != nil)
    // The next status is the sign-out, so the sign-in was told once.
    await account.signOut()
    #expect(await statuses.next() == .signedOut)
  }

  @Test func staysSignedOutWhenNoSignInWasKept() async throws {
    let account = account()
    #expect(account.unreadAtLaunch)
    #expect(await account.isUnread)
    secrets.unlock()
    #expect(await account.readStored() == false)
    #expect(await account.isUnread == false)
    #expect(await account.status == .signedOut)
  }

  @Test func keepsASignInMadeSinceTheLaunch() async throws {
    _ = try await keepASignIn()
    let account = account()
    // The keychain refuses reading while the user signs in again.
    service.state.withLock { $0.name = "Grace" }
    let status = await account.signIn { [service] url in service.approve(url) }
    #expect(status.account?.profile.displayName == "Grace")

    secrets.unlock()
    #expect(await account.readStored() == false)
    #expect(await account.status == status)
  }

  @Test func describesTheDeviceAsItWasReadAfterTheUnlock() async throws {
    let account = account()
    secrets.unlock()
    await account.describe(
      AccountClientInfo(
        name: "iPhone", os: "iOS 26.1", arch: "arm64", version: nil, deviceId: "kept-installation-id"))
    let opened = Mutex<URL?>(nil)
    _ = await account.signIn { [service] url in
      opened.withLock { $0 = url }
      return service.approve(url)
    }
    let query = FakeAccountService.query(opened.withLock { $0 }?.query ?? "")
    #expect(query["client_info"]?.contains("kept-installation-id") == true)
  }

  @Test func restoresTheKeptSignInRatherThanSigningInOverIt() async throws {
    let signedIn = try await keepASignIn()
    let account = account()
    secrets.unlock()
    let opened = Mutex(false)
    let status = await account.signIn { [service] url in
      opened.withLock { $0 = true }
      return service.approve(url)
    }
    #expect(status == .signedIn(signedIn))
    #expect(opened.withLock { $0 } == false)
  }
}

@Suite struct PKCEs {
  @Test func derivesTheChallengeOfRFC7636() {
    let pkce = PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
    #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  }

  @Test func makesANewVerifierOfFortyThreeCharactersEachTime() {
    let first = PKCE()
    #expect(first.verifier.count == 43)
    #expect(first.verifier.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
    #expect(PKCE(verifier: first.verifier).challenge == first.challenge)
    #expect(PKCE().verifier != first.verifier)
  }
}

@Suite struct AccountSignIns {
  @Test func teamPageUsesTheAppLanguage() {
    let setup = AccountSetup()
    let path = "/account/teams/"
    #expect(setup.account().page(path).absoluteString == "https://www.kettu.test/en/account/teams/")
    #expect(setup.service.service.page(path, language: "zh-CN").absoluteString == "https://www.kettu.test/account/teams/")
  }

  /// The website may still be an older one, which does not say that it is the one that answered.
  @Test(arguments: ["", "&iss=https%3A%2F%2Fwww.kettu.test"])
  func opensTheWebsitesSignInWithPKCEAndKeepsTheSignIn(server: String) async throws {
    let setup = AccountSetup()
    let account = setup.account()
    let opened = Mutex<URL?>(nil)
    let status = await account.signIn { url in
      opened.withLock { $0 = url }
      return URL(string: "\(setup.service.approve(url))\(server)")!
    }
    let url = try #require(opened.withLock { $0 })
    #expect(url.absoluteString.hasPrefix("https://www.kettu.test/en/signin/app/?"))
    let query = FakeAccountService.query(url.query ?? "")
    #expect(query["client_id"] == "yuyu-ios")
    #expect(query["redirect_uri"] == "com.anzhiyu.yuyucode.ios:/signin/callback")
    #expect(query["code_challenge_method"] == "S256")
    #expect(query["code_challenge"]?.count == 43)
    #expect((query["state"]?.count ?? 0) >= 32)
    let info = try JSONDecoder().decode([String: String].self, from: Data((query["client_info"] ?? "").utf8))
    #expect(info == ["kind": "ios", "name": "iPhone", "os": "iOS 26.1", "arch": "arm64", "version": "0.3.0"])

    let signedIn = try #require(status.account)
    #expect(signedIn.profile.email == "ada@example.com")
    #expect(signedIn.profile.displayName == "Ada")
    #expect(signedIn.profile.avatarURL?.absoluteString == "https://www.kettu.test/api/v1/avatars/a.webp")
    #expect(signedIn.plan == AccountPlan(id: "free", name: "Free", maxDevices: 3, storageBytes: 104_857_600))
    #expect(signedIn.usage == AccountUsage(devices: 2, storageBytes: 1024))
    #expect(account.page("/account/devices/").absoluteString == "https://www.kettu.test/en/account/devices/")

    // The next launch reads it from the keychain, without the network.
    let next = setup.account()
    #expect(await next.status == .signedIn(signedIn))
    #expect(await next.accessToken() != nil)
  }

  @Test func saysWhyASignInDidNotFinish() async throws {
    let setup = AccountSetup()
    let account = setup.account()
    #expect(await account.signIn { _ in throw SignInCancelled() } == .signedOut)
    #expect(await account.signIn { _ in throw URLError(.unknown) } == .signedOut(reason: nil, failure: .local))

    // The website's full-devices step was left, or the user declined.
    let back = { (query: String) -> YuyuAccount.WebSignIn in
      { url in
        let state = FakeAccountService.query(url.query ?? "")["state"] ?? ""
        return URL(string: "\(AccountService.redirectURI)?\(query)&state=\(state)")!
      }
    }
    #expect(await account.signIn(with: back("error=device_limit")) == .signedOut(reason: nil, failure: .deviceLimit))
    #expect(await account.signIn(with: back("error=access_denied")) == .signedOut)
    #expect(await account.signIn(with: back("error=server_error")) == .signedOut(reason: nil, failure: .service))

    // A callback for another sign-in is not taken.
    let other = await account.signIn { _ in URL(string: "\(AccountService.redirectURI)?code=c&state=other")! }
    #expect(other == .signedOut(reason: nil, failure: .service))

    // Nor one from another server, whatever it says.
    let others = [
      "code=c&iss=https%3A%2F%2Fother.example", "code=c&iss=", "error=access_denied&iss=https%3A%2F%2Fother.example",
    ]
    for answer in others {
      #expect(await account.signIn(with: back(answer)) == .signedOut(reason: nil, failure: .wrongServer))
    }
    #expect(setup.service.state.withLock { $0.lastForm }.isEmpty)

    // The plan filled up between the website's step and the exchange.
    setup.service.state.withLock {
      $0.exchangeError = (403, #"{"error":"device_limit","error_description":"The account's devices are full."}"#)
    }
    #expect(
      await account.signIn { url in setup.service.approve(url) } == .signedOut(reason: nil, failure: .deviceLimit))
    #expect(try setup.secrets.read(account: "kettu-account") == nil)
  }

  @Test func refreshesOnceForEveryoneWaitingAndKeepsTheNewToken() async throws {
    let setup = AccountSetup()
    // Each access token is expired at once, so every call needs a new one.
    let account = await setup.signedIn(now: { .distantFuture })
    let first = try #require(await account.accessToken())
    let stored = {
      try JSONDecoder().decode(
        AccountStore.Stored.self, from: try #require(try setup.secrets.read(account: "kettu-account")))
    }
    let before = try stored().refreshToken
    let tokens = await withTaskGroup(of: String?.self) { group in
      for _ in 0..<6 { group.addTask { await account.accessToken() } }
      return await group.reduce(into: Set<String?>()) { $0.insert($1) }
    }
    #expect(tokens.count == 1)
    #expect(tokens.first != first)
    #expect(setup.service.state.withLock { $0.refreshes } == 2)
    #expect(try stored().refreshToken != before)
    #expect(await account.status.account != nil)
  }

  @Test func refreshesATokenAServiceRefused() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let first = try #require(await account.accessToken())
    #expect(await account.accessToken() == first)
    #expect(setup.service.state.withLock { $0.refreshes } == 0)
    let fresh = try #require(await account.accessToken(refused: first))
    #expect(fresh != first)
    #expect(setup.service.state.withLock { $0.refreshes } == 1)
  }

  @Test func signsOutWhenTheServiceEndedTheSignInAndSaysWhy() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn(now: { .distantFuture })
    // Signed out from the account page.
    setup.service.state.withLock { $0.revoked[1] = "signed_out_from_account_page" }
    #expect(await account.accessToken() == nil)
    #expect(await account.status == .signedOut(reason: .accountPage, failure: nil))
    #expect(try setup.secrets.read(account: "kettu-account") == nil)

    // A refresh token used twice, as by a copy of the keychain elsewhere.
    let reused = AccountSetup()
    let signedIn = await reused.signedIn(now: { .distantFuture })
    let kept = try #require(try reused.secrets.read(account: "kettu-account"))
    _ = await signedIn.accessToken()
    try reused.secrets.write(kept, account: "kettu-account")
    let copy = reused.account(now: { .distantFuture })
    #expect(await copy.accessToken() == nil)
    #expect(await copy.status == .signedOut(reason: .reused, failure: nil))
  }

  @Test func readsTheAccountAgainAndKeepsWhatChanged() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    setup.service.state.withLock { $0.name = nil }
    let status = await account.check()
    #expect(status.account?.profile.name == nil)
    #expect(status.account?.profile.displayName == "ada@example.com")
    #expect(await setup.account().status.account?.profile.name == nil)
  }

  @Test func aDifferentProfileIDEndsTheSignInBeforePublishingTheChange() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let owner = account.pairingAccount
    var statuses = account.statuses().makeAsyncIterator()
    try #require(await statuses.next()?.account?.profile.id == "account-a")
    let now = Date()
    let grant = RelayToken(token: "kr1.first", expiresAt: now + 3600)
    let main = "https://relay.example"
    owner.grants.accept(grant, main: main, now: now, revision: owner.grants.revision)
    try await waitFor { !owner.grants.restoring }
    try #require(try setup.secrets.read(account: "kettu-account.relay-v1") != nil)

    setup.service.state.withLock { $0.id = "account-b" }
    let ended = AccountStatus.signedOut(reason: .invalid, failure: nil)
    #expect(await account.check() == ended)
    #expect(await statuses.next() == ended)
    #expect(!owner.isCurrent)
    #expect(owner.grants.current(main: main, now: now) == nil)
    #expect(try setup.secrets.read(account: "kettu-account.relay-v1") == nil)
    #expect(try setup.secrets.read(account: "kettu-account") == nil)
    #expect(await setup.account().status == .signedOut)
  }

  @Test(arguments: ["account_disabled", "invalid_token"])
  func checkBelongsToTheSignInThatStartedIt(_ code: String) async throws {
    let setup = AccountSetup()
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    let reads = Mutex(0)
    let service = AccountService(fetch: { request in
      if request.url?.path() == "/api/v1/me" {
        let count = reads.withLock { value in
          value += 1
          return value
        }
        // The first read belongs to sign-in. Hold the next one until the replacement is ready.
        if count == 2 {
          await gate.pass()
          let status = code == "account_disabled" ? 403 : 401
          return (
            Data(#"{"error":"\#(code)"}"#.utf8),
            HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
          )
        }
      }
      return try setup.service.answer(request)
    })
    let store = AccountStore(store: setup.secrets)
    let account = YuyuAccount(service: service, store: store, client: client, language: { "en" })
    _ = await account.signIn { setup.service.approve($0) }
    let checking = Task { await account.check() }
    try await waitFor { gate.held == 1 }
    await account.signOut()
    setup.service.state.withLock { $0.id = "account-b" }
    let replacement = await account.signIn { setup.service.approve($0) }
    try #require(replacement.account?.profile.id == "account-b")
    gate.open()
    #expect(await checking.value == replacement)
    #expect(try store.signedInId() == "account-b")
    #expect(reads.withLock { $0 } == 3)
  }

  @Test func clientsBelongToTheSignInThatRequestedThem() async throws {
    let setup = AccountSetup()
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    let service = AccountService(fetch: { request in
      let response = try setup.service.answer(request)
      if request.url?.path() == "/api/v1/me/clients" { await gate.pass() }
      return response
    })
    let account = YuyuAccount(
      service: service, store: AccountStore(store: setup.secrets), client: client, language: { "en" })
    _ = await account.signIn { setup.service.approve($0) }
    let clients = Task { try await account.clients() }
    try await waitFor { gate.held == 1 }
    await account.signOut()
    _ = await account.signIn { setup.service.approve($0) }
    gate.open()
    await #expect(throws: AccountNotSignedIn.self) { try await clients.value }
  }

  @Test(arguments: [false, true])
  func aPendingAccessRequestBelongsToOneSignIn(refreshAgain: Bool) async throws {
    let setup = AccountSetup()
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    let service = AccountService(fetch: { request in
      if setup.service.state.withLock({ $0.families == 1 }) {
        if request.url?.path() == "/api/oauth/token", gate.held == 0 {
          await gate.pass()
          return (
            Data(#"{"error":"invalid_grant"}"#.utf8),
            HTTPURLResponse(url: request.url!, statusCode: 400, httpVersion: nil, headerFields: nil)!
          )
        }
        if request.url?.path() == "/api/v1/me", gate.held == 1 {
          return (
            Data(#"{"error":"account_disabled"}"#.utf8),
            HTTPURLResponse(url: request.url!, statusCode: 403, httpVersion: nil, headerFields: nil)!
          )
        }
      }
      return try setup.service.answer(request)
    })
    let store = AccountStore(store: setup.secrets)
    let account = YuyuAccount(service: service, store: store, client: client, language: { "en" })
    _ = await account.signIn { setup.service.approve($0) }
    let first = try #require(await account.accessToken())
    let pending = Task { await account.accessToken(refused: first) }
    try await waitFor { gate.held == 1 }
    _ = await account.check()
    setup.service.state.withLock { $0.id = "account-b" }
    let replacement = await account.signIn { setup.service.approve($0) }
    try #require(replacement.account?.profile.id == "account-b")
    if refreshAgain {
      let second = try #require(await account.accessToken())
      let fresh = Task { await account.accessToken(refused: second) }
      try await waitFor { setup.service.state.withLock { $0.refreshes == 1 } }
      gate.open()
      #expect(await fresh.value != nil)
    }
    gate.open()
    #expect(await pending.value == nil)
    #expect(await account.status == replacement)
    #expect(try store.signedInId() == "account-b")
  }

  @Test func signOutClearsOnlyVoiceCredentialsAndEngine() async throws {
    for revoked in [false, true] {
      let setup = AccountSetup()
      let voice = MemorySecrets()
      let suite = UUID().uuidString
      let defaults = try #require(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      defaults.set("volcengine", forKey: "voiceInput.engine")
      defaults.set(false, forKey: "voiceInput.volcengine.enablePunc")
      try voice.write(Data("synthetic".utf8), account: "volcengine-credentials-v1")
      try voice.write(Data([42]), account: "unrelated")

      let store = AccountStore(store: setup.secrets, voiceStore: voice, defaults: { UserDefaults(suiteName: suite)! })
      let account = YuyuAccount(
        service: setup.service.service, store: store, client: client, language: { "en" }, now: { .distantFuture })
      _ = await account.signIn { _ in throw SignInCancelled() }
      #expect(try voice.read(account: "volcengine-credentials-v1") != nil)
      #expect(defaults.string(forKey: "voiceInput.engine") == "volcengine")
      _ = await account.signIn { [service = setup.service] url in service.approve(url) }
      try #require(await account.status.account != nil)
      if revoked {
        setup.service.state.withLock { $0.revoked[1] = "signed_out_from_account_page" }
        _ = await account.check()
      } else {
        await account.signOut()
      }
      #expect(await account.status.account == nil)
      #expect(try voice.read(account: "volcengine-credentials-v1") == nil)
      #expect(defaults.object(forKey: "voiceInput.engine") == nil)
      #expect(defaults.object(forKey: "voiceInput.volcengine.enablePunc") as? Bool == false)
      #expect(try voice.read(account: "unrelated") == Data([42]))
    }
  }

  @Test func signsOutAtTheServiceAndForgetsTheSignIn() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let token = try JSONDecoder().decode(
      AccountStore.Stored.self, from: try #require(try setup.secrets.read(account: "kettu-account"))
    ).refreshToken
    await account.signOut()
    #expect(await account.status == .signedOut)
    #expect(setup.service.state.withLock { $0.revokes } == [token])
    #expect(setup.service.state.withLock { $0.lastForm["token_type_hint"] } == "refresh_token")
    #expect(try setup.secrets.read(account: "kettu-account") == nil)
    #expect(await account.accessToken() == nil)
  }

  @Test(arguments: [503, 0]) func asksAServiceThatWasAwayOnceMore(first: Int) async throws {
    let setup = AccountSetup()
    let later = Later()
    let account = await setup.signedIn(later)
    let token = try setup.refreshToken()
    setup.service.state.withLock { $0.revokeFaults = [first] }
    await account.signOut()
    #expect(await account.status == .signedOut)
    #expect(try setup.secrets.read(account: "kettu-account") == nil)
    #expect(setup.service.state.withLock { $0.revokes } == [token])
    await later.come()
    await later.until { setup.service.state.withLock { !$0.revoked.isEmpty } }
    #expect(setup.service.state.withLock { $0.revokes } == [token, token])
    #expect(later.asked == [.milliseconds(1500)])
  }

  @Test(arguments: [400, 408, 429]) func takesARefusedSignOutForAnAnswer(status: Int) async throws {
    let setup = AccountSetup()
    let later = Later()
    let account = await setup.signedIn(later)
    let token = try setup.refreshToken()
    setup.service.state.withLock { $0.revokeFaults = [status] }
    await account.signOut()
    #expect(later.lines == ["Signed out here, but not at the account service: \(status) server_error"])
    #expect(setup.service.state.withLock { $0.revokes } == [token])
  }

  @Test func givesUpASignOutAfterTheSecondTryAndLogsIt() async throws {
    let setup = AccountSetup()
    let later = Later()
    let account = await setup.signedIn(later)
    let token = try setup.refreshToken()
    setup.service.state.withLock { $0.revokeFaults = [0, 500] }
    await account.signOut()
    await later.come()
    await later.until { later.lines.count == 2 }
    #expect(
      later.lines == [
        "Signed out here, but not at the account service: no answer; asking once more",
        "Signed out here, but not at the account service: 500 server_error",
      ])
    #expect(setup.service.state.withLock { $0.revokes } == [token, token])
    #expect(later.asked.count == 1)
  }

  @Test func theSecondTryLeavesANewSignInAlone() async throws {
    let setup = AccountSetup()
    let later = Later()
    let account = await setup.signedIn(later)
    let token = try setup.refreshToken()
    setup.service.state.withLock { $0.revokeFaults = [503] }
    await account.signOut()
    let status = await account.signIn { [service = setup.service] url in service.approve(url) }
    let next = try setup.refreshToken()
    try #require(status.account != nil && next != token)
    await later.come()
    await later.until { setup.service.state.withLock { !$0.revoked.isEmpty } }
    #expect(setup.service.state.withLock { $0.revokes } == [token, token])
    #expect(await account.status == status)
    #expect(try setup.refreshToken() == next)
    _ = try await account.clients()
  }

  @Test func listsTheAccountsClientsAndSignsOneOut() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    setup.service.state.withLock {
      $0.others = [("mac", "desktop", "MacBook Pro"), ("box", "daemon", "dev-box"), ("tab", "web", "Chrome")]
    }
    let clients = try await account.clients()
    #expect(clients.map(\.id) == ["family-1", "mac", "box", "tab"])
    #expect(clients.map(\.current) == [true, false, false, false])
    #expect(clients.filter(\.isComputer).map(\.name) == ["MacBook Pro", "dev-box"])
    #expect(clients[1].kind == .desktop && clients[1].version == "0.3.0")
    #expect(clients[1].lastUsedAt == Date(timeIntervalSince1970: 1_794_130_860))

    try await account.signOutClient("box")
    #expect(try await account.clients().map(\.id) == ["family-1", "mac", "tab"])
    await #expect(throws: AccountServiceError.self) { try await account.signOutClient("box") }
  }

  @Test func asksForTheClientsAgainWithANewTokenWhenTheServiceRefusedOne() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    // The service forgot the access token, as after its own restart.
    setup.service.state.withLock { $0.accessTokens = [:] }
    #expect(try await account.clients().count == 1)
    #expect(setup.service.state.withLock { $0.refreshes } == 1)
  }

  @Test func listsNoClientsWhileSignedOut() async throws {
    let setup = AccountSetup()
    await #expect(throws: AccountNotSignedIn.self) { try await setup.account().clients() }

    // The service ended the sign-in: the request fails and the app is signed out with the reason.
    let account = await setup.signedIn(now: { .distantFuture })
    setup.service.state.withLock { $0.revoked[1] = "signed_out_from_account_page" }
    await #expect(throws: (any Error).self) { try await account.clients() }
    #expect(await account.status == .signedOut(reason: .accountPage, failure: nil))
  }

  @Test(arguments: ["invalid_token", "unauthorized"])
  func retriesARefusedReportOnlyOnce(_ code: String) async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    setup.service.state.withLock {
      $0.reportExpiryCode = code
      $0.accessTokens.removeAll()
    }
    let bundle = Data([0x50, 0x4B, 0x03, 0x04])
    let id = try await account.submitReport(bundle: bundle, description: "test", version: "1", platform: "ios")
    #expect(id == "KR-7ZQ4MX")
    #expect(setup.service.state.withLock { $0.reportAttempts == 2 && $0.refreshes == 1 })

    setup.service.state.withLock { $0.rejectAllReports = true }
    await #expect(throws: AccountServiceError.self) {
      try await account.submitReport(bundle: bundle, description: "test", version: "1", platform: "ios")
    }
    #expect(setup.service.state.withLock { $0.reportAttempts == 4 && $0.refreshes == 2 && $0.reports.count == 1 })
  }

  @Test func prefersTheReportQuotaMessageToTheErrorDescription() async {
    let service = AccountService(fetch: { request in
      let body =
        #"{"error":"report_quota_exceeded","error_description":"report quota exceeded","message":"No room left."}"#
      return (
        Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 403, httpVersion: nil, headerFields: nil)!
      )
    })
    await #expect(throws: AccountServiceError(code: "report_quota_exceeded", message: "No room left.", status: 403)) {
      try await service.submitReport("test", bundle: Data(), description: "test", version: "1", platform: "ios")
    }
  }

  @Test func sendsAcceptLanguageWhenSubmittingProblemReport() async throws {
    let seenHeaders = Mutex<[String?]>([])
    let service = AccountService(fetch: { request in
      seenHeaders.withLock { $0.append(request.value(forHTTPHeaderField: "Accept-Language")) }
      return (
        Data(#"{"id":"KR-7ZQ4MX"}"#.utf8),
        HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      )
    })

    _ = try await service.submitReport(
      "test", bundle: Data(), description: "test", version: "1", platform: "ios", language: "zh-CN")
    _ = try await service.submitReport(
      "test", bundle: Data(), description: "test", version: "1", platform: "ios", language: "en")
    _ = try await service.submitReport(
      "test", bundle: Data(), description: "test", version: "1", platform: "ios")

    let headers = seenHeaders.withLock { $0 }
    #expect(headers.count == 3)
    #expect(headers[0] == "zh-CN")
    #expect(headers[1] == "en")
    #expect(headers[2] == "zh-CN" || headers[2] == "en")
  }

  @Test func reportReceiptIsDroppedAfterSignOut() async throws {
    let fake = FakeAccountService()
    let active = Mutex<YuyuAccount?>(nil)
    let service = AccountService(fetch: { request in
      let result = try fake.answer(request)
      if request.url?.path() == "/api/v1/reports" {
        let account = active.withLock { $0 }
        await account?.signOut()
      }
      return result
    })
    let account = YuyuAccount(
      service: service, store: AccountStore(store: MemorySecrets()), client: client, language: { "en" })
    active.withLock { $0 = account }
    defer { active.withLock { $0 = nil } }
    _ = await account.signIn { url in fake.approve(url) }
    await #expect(throws: AccountNotSignedIn.self) {
      try await account.submitReport(bundle: Data([1]), description: "sample", version: "1", platform: "ios")
    }
    #expect(fake.state.withLock { $0.reports.count } == 1)
  }

  @Test func reportSubmissionNumbers() async throws {
    let fake = FakeAccountService()
    let account = YuyuAccount(
      service: AccountService(fetch: { try fake.answer($0) }), store: AccountStore(store: MemorySecrets()),
      client: client, language: { "en" })
    _ = await account.signIn { url in fake.approve(url) }
    let owner = account.pairingAccount
    let bundle = Data([0x50, 0x4B, 0x03, 0x04])
    _ = try await account.submitReport(bundle: bundle, description: "sample", version: "1", platform: "ios")
    #expect(await account.supportsReportAssistant(owner: owner))
    fake.state.withLock { $0.accessTokens.removeAll() }
    for consent in [true, false] {
      _ = try await account.submitReport(
        bundle: bundle, description: "sample", version: "1", platform: "ios", owner: owner, assistantConsent: consent)
    }
    let ids = fake.state.withLock { $0.submissionIDs }
    try #require(ids.count == 4)
    #expect(ids[0] == nil)
    #expect(ids[1] == ids[2])
    #expect(ids[2] != ids[3])
    for value in ids.dropFirst() {
      let id = String(decoding: try #require(value), as: UTF8.self)
      #expect(UUID(uuidString: id)?.uuidString.lowercased() == id)
    }
  }

  @Test func reportAssistantChoiceBelongsToOneReportAndOwner() async throws {
    let fake = FakeAccountService()
    let account = YuyuAccount(
      service: AccountService(fetch: { try fake.answer($0) }), store: AccountStore(store: MemorySecrets()),
      client: client, language: { "en" })
    _ = await account.signIn { url in fake.approve(url) }
    let owner = account.pairingAccount
    #expect(await account.supportsReportAssistant(owner: owner))
    let bundle = Data([0x50, 0x4B, 0x03, 0x04, 0xFF])
    fake.state.withLock { $0.rejectNextReport = true }
    await #expect(throws: AccountServiceError.self) {
      try await account.submitReport(
        bundle: bundle, description: "sample", version: "1", platform: "ios", owner: owner, assistantConsent: true)
    }
    #expect(fake.state.withLock { $0.reportAttempts } == 1)
    for selected in [false, true, false] {
      _ = try await account.submitReport(
        bundle: bundle, description: "sample", version: "1", platform: "ios", owner: owner, assistantConsent: selected)
      let fields = try #require(fake.state.withLock { $0.reports.last })
      #expect(fields["assistantConsent"] == (selected ? Data("v1".utf8) : nil))
      #expect(fields["bundle"] == bundle)
    }
    await account.signOut()
    _ = await account.signIn { url in fake.approve(url) }
    #expect(await !account.supportsReportAssistant(owner: owner))
    await #expect(throws: AccountNotSignedIn.self) {
      try await account.submitReport(
        bundle: bundle, description: "sample", version: "1", platform: "ios", owner: owner, assistantConsent: true)
    }
    #expect(fake.state.withLock { $0.reportAttempts } == 4)
  }

  @Test func reportAssistantLostReceiptNeedsFeedbackCheck() async throws {
    let fake = FakeAccountService()
    let service = AccountService(fetch: { request in
      let reply = try fake.answer(request)
      if request.url?.path() == "/api/v1/reports", reply.1.statusCode == 201 {
        throw URLError(.networkConnectionLost)
      }
      return reply
    })
    let account = YuyuAccount(
      service: service, store: AccountStore(store: MemorySecrets()), client: client, language: { "en" })
    _ = await account.signIn { url in fake.approve(url) }
    let owner = account.pairingAccount
    let bundle = Data([0x50, 0x4B, 0x03, 0x04])
    #expect(await account.supportsReportAssistant(owner: owner))
    await #expect(throws: ReportUnconfirmed.self) {
      try await account.submitReport(
        bundle: bundle, description: "sample", version: "1", platform: "ios", owner: owner, assistantConsent: true)
    }
    #expect(fake.state.withLock { $0.reports.count } == 1)
    await #expect(throws: AccountNetworkError.self) {
      try await account.submitReport(bundle: bundle, description: "sample", version: "1", platform: "ios", owner: owner)
    }
    #expect(fake.state.withLock { $0.reports.map { $0["assistantConsent"] } } == [Data("v1".utf8), nil])
  }

  @Test(arguments: [201, 408, 504])
  func reportAssistantDoesNotTrustAnInvalidReceipt(_ status: Int) async {
    let service = AccountService(fetch: { request in
      let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
      return (Data(#"{"id":"invalid"}"#.utf8), response)
    })
    await #expect(throws: ReportUnconfirmed.self) {
      try await service.submitReport(
        "test", bundle: Data(), description: "sample", version: "1", platform: "ios", assistantConsent: true)
    }
  }

  @Test func reportAssistantRequiresExplicitSupport() async {
    for (status, body) in [(404, #"{"assistantConsent":"v1"}"#), (200, "{}"), (200, #"{"assistantConsent":true}"#)] {
      let service = AccountService(fetch: { request in
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
      })
      #expect(await !service.supportsReportAssistant("sample"))
    }
    let other = AccountService(
      base: URL(string: "https://example.org")!,
      fetch: { _ in
        Issue.record("Unexpected capability request")
        throw URLError(.badURL)
      })
    #expect(await !other.supportsReportAssistant("sample"))
  }

  @Test func sendsAProblemReportOfThisDeviceWithTheAccount() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let bundle = Data([0x50, 0x4B, 0x03, 0x04, 0x0D, 0x0A, 0x2D, 0x2D, 0xFF])
    let id = try await account.submitReport(
      bundle: bundle, description: "Kettu quit while I opened a session.\nAgain today.", version: "0.0.9 (131)",
      platform: "ios")
    #expect(id == "KR-7ZQ4MX")
    let sent = try #require(setup.service.state.withLock { $0.reports.first })
    #expect(sent["bundle"] == bundle)
    #expect(
      sent["description"].map { String(decoding: $0, as: UTF8.self) }
        == "Kettu quit while I opened a session.\nAgain today.")
    #expect(sent["version"].map { String(decoding: $0, as: UTF8.self) } == "0.0.9 (131)")
    #expect(sent["platform"].map { String(decoding: $0, as: UTF8.self) } == "ios")

    await #expect(throws: AccountNotSignedIn.self) {
      try await AccountSetup().account().submitReport(bundle: bundle, description: "x", version: "1", platform: "ios")
    }
  }

  @Test func readsTheBaseOfADevelopmentRun() {
    #expect(AccountService.base(from: "http://localhost:47870/")?.absoluteString == "http://localhost:47870")
    #expect(AccountService.base(from: "https://www.kettu.sh")?.absoluteString == "https://www.kettu.sh")
    #expect(AccountService.base(from: "ftp://example.com") == nil)
    #expect(AccountService.base(from: "http://localhost:47870/?x=1") == nil)
  }

  @Test func sendsDeviceIdInSignInAndSyncsCurrentClientMetadataOncePerGeneration() async throws {
    let deviceId = "ios-install-uuid-0123456789ab"
    let setup = AccountSetup()
    let info = AccountClientInfo(
      name: "iPhone", os: "iOS 26.5.1", arch: "arm64", version: "0.0.11", deviceId: deviceId)
    let account = YuyuAccount(
      service: setup.service.service, store: AccountStore(store: setup.secrets), client: info, language: { "en" })

    let opened = Mutex<URL?>(nil)
    _ = await account.signIn { url in
      opened.withLock { $0 = url }
      return setup.service.approve(url)
    }
    let url = try #require(opened.withLock { $0 })
    let query = FakeAccountService.query(url.query ?? "")
    let parsedInfo = try JSONDecoder().decode([String: String].self, from: Data((query["client_info"] ?? "").utf8))
    #expect(parsedInfo["device_id"] == deviceId)
    #expect(parsedInfo["version"] == "0.0.11")

    // Invalid device ids are dropped rather than sent.
    let badInfo = AccountClientInfo(
      name: "iPhone", os: "iOS 26.5.1", arch: "arm64", version: "0.0.11", deviceId: "short")
    #expect(badInfo.deviceId == nil)

    // check() syncs current client metadata once and deduplicates repeated checks in the same generation.
    _ = await account.check()
    _ = await account.check()
    let patches = setup.service.state.withLock { $0.patches }
    #expect(patches.count == 1)
    #expect(patches.first?["name"]?.stringValue == "iPhone")
    #expect(patches.first?["version"]?.stringValue == "0.0.11")
    #expect(patches.first?["os"]?.stringValue == "iOS 26.5.1")
    #expect(patches.first?["arch"]?.stringValue == "arm64")
    #expect(patches.first?["deviceId"]?.stringValue == deviceId)
  }

  @Test func degradesQuietlyWhenMetadataPatchIsUnsupported() async throws {
    let setup = AccountSetup()
    setup.service.state.withLock { $0.patchStatus = 404 }
    let account = await setup.signedIn()
    let status = await account.check()
    #expect(status.account != nil)
    // Repeating check does not sign the user out or fail.
    let again = await account.check()
    #expect(again.account != nil)
  }

  @Test func parsesUnlimitedDevicesPlanFromMe() throws {
    let payload = """
      {"account":{"id":"u1","email":"ada@example.com","name":"Ada","avatarUrl":null},
       "subscription":{"status":"none"},
       "plan":{"id":"free","name":"Free","maxDevices":null,"storageBytes":104857600},
       "usage":{"devices":9,"storageBytes":1024}}
      """
    let value = try JSONDecoder().decode(JSONValue.self, from: Data(payload.utf8))
    let reading = try #require(AccountReading(json: value, base: URL(string: "https://www.kettu.test")!))
    #expect(reading.account.plan == AccountPlan(id: "free", name: "Free", maxDevices: nil, storageBytes: 104_857_600))
    #expect(reading.account.usage == AccountUsage(devices: 9, storageBytes: 1024))
  }

  @Test func serializesConcurrentRefreshesAcrossSeparateInstancesSharingKeychain() async throws {
    let setup = AccountSetup()
    _ = await setup.signedIn()
    let storedToken = {
      try JSONDecoder().decode(
        AccountStore.Stored.self, from: try #require(try setup.secrets.read(account: "kettu-account"))
      ).refreshToken
    }
    let initialRefresh = try storedToken()

    // Separate YuyuAccount instances backed by the same Keychain item (for example overlapping
    // background wakes or a background wake overlapping foreground launch) all start with access = nil.
    let instances = (0..<3).map { _ in setup.account() }
    let tokens = await withTaskGroup(of: String?.self) { group in
      for instance in instances {
        for _ in 0..<2 {
          group.addTask { await instance.accessToken() }
        }
      }
      return await group.reduce(into: [String?]()) { $0.append($1) }
    }

    let unique = Set(tokens.compactMap { $0 })
    #expect(tokens.allSatisfy { $0 != nil })
    #expect(unique.count == 1)
    #expect(setup.service.state.withLock { $0.refreshes } == 1)
    let rotated = try storedToken()
    #expect(rotated != initialRefresh)
    for instance in instances {
      #expect(await instance.status.account != nil)
    }

    // A follow-up refresh from another instance rotates cleanly from the newly persisted token.
    let fresh = try #require(await instances[1].accessToken(refused: unique.first))
    #expect(fresh != unique.first)
    #expect(setup.service.state.withLock { $0.refreshes } == 2)
    #expect(try storedToken() != rotated)
    #expect(await instances[1].status.account != nil)
  }

  @Test func reReadsRotatedRefreshTokenFromKeychainAfterAnotherInstanceRefreshed() async throws {
    let setup = AccountSetup()
    _ = await setup.signedIn()
    let first = setup.account()
    let second = setup.account()

    // First instance rotates R1 -> R2 while `second` still holds stale R1 in memory.
    let token1 = try #require(await first.accessToken())
    #expect(setup.service.state.withLock { $0.refreshes } == 1)

    // Non-overlapping call on `second` must re-read R2 from Keychain instead of spending R1 again.
    let token2 = try #require(await second.accessToken())
    #expect(token2 != token1)
    #expect(setup.service.state.withLock { $0.refreshes } == 2)
    #expect(await first.status.account != nil)
    #expect(await second.status.account != nil)
  }

  @Test func signOutWaitsForCrossInstanceRefreshAndRevokesNewestToken() async throws {
    let setup = AccountSetup()
    _ = await setup.signedIn()
    let initialRefresh = try JSONDecoder().decode(
      AccountStore.Stored.self, from: try #require(try setup.secrets.read(account: "kettu-account"))
    ).refreshToken

    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    let delayed = AccountService(
      base: setup.service.base,
      fetch: { request in
        await gate.pass()
        return try setup.service.answer(request)
      })
    let background = YuyuAccount(
      service: delayed, store: AccountStore(store: setup.secrets), client: client, language: { "en" })
    let foreground = setup.account()
    let owner = foreground.pairingAccount
    let refreshing = Task { await background.accessToken() }
    try await waitFor { gate.held == 1 }
    let leaving = Task { await foreground.signOut() }
    try await waitFor { !owner.isCurrent }
    gate.open()
    await leaving.value
    _ = await refreshing.value

    let revokes = setup.service.state.withLock { $0.revokes }
    #expect(revokes.count == 1)
    #expect(revokes.first != initialRefresh)
    #expect(await foreground.status == .signedOut)
    #expect(try setup.secrets.read(account: "kettu-account") == nil)
  }
}
