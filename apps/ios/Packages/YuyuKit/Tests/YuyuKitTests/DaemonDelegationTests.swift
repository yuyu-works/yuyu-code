import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class StubHostChannel: HostChannel {
  private let response: Mutex<JSONValue>
  private let recorded = Mutex<[(String, JSONValue)]>([])

  init(_ response: JSONValue) {
    self.response = Mutex(response)
  }

  func setResponse(_ next: JSONValue) {
    response.withLock { $0 = next }
  }

  var requests: [(method: String, params: JSONValue)] {
    recorded.withLock { $0.map { ($0.0, $0.1) } }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    recorded.withLock { $0.append((method, params)) }
    return response.withLock { $0 }
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}

/// In-memory issuer. Record only transitions and the pending client id, never credentials.
final class HandoffService: Sendable {
  static let metadata: JSONValue = [
    "ownRelayOnly": false,
    "clientInfo": [
      "kind": "daemon", "name": "box", "os": "Linux", "arch": "arm64", "version": "1.0",
      "device_id": .string(UUID().uuidString), "deviceId": .string(UUID().uuidString),
    ],
  ]

  struct State {
    var steps: [String] = []
    var ids: [String] = []
    var modes: [String] = []
    var failure = ""
    var hook: (@Sendable (String) async throws -> Void)?
  }

  let state = Mutex(State())
  let login = FakeAccountService()
  let secrets = MemorySecrets()
  private let family = UUID().uuidString
  private let ticket = randomToken(bytes: 32)
  private let credential = randomToken(bytes: 32)

  var steps: [String] { state.withLock { $0.steps } }
  var ids: [String] { state.withLock { $0.ids } }
  var modes: [String] { state.withLock { $0.modes } }

  func account(base: URL? = nil, store: (any SecretStore)? = nil, now: @escaping @Sendable () -> Date = Date.init)
    -> YuyuAccount
  {
    let service = AccountService(base: base ?? login.base) { [self] request in try await reply(request) }
    return YuyuAccount(
      service: service, store: AccountStore(store: store ?? secrets),
      client: AccountClientInfo(name: "Phone", os: "iOS", arch: "arm64", version: "1"), language: { "en" }, now: now)
  }

  func signIn(_ account: YuyuAccount, as id: String = "account-a") async throws {
    login.state.withLock { $0.id = id }
    let status = await account.signIn { [login] url in login.approve(url) }
    try #require(status.account?.profile.id == id)
  }

  func accepts(_ request: JSONValue) -> Bool {
    request["params"]?["refreshToken"]?.stringValue == credential
      && request["params"]?["ticket"] == nil && request["params"]?["familyId"] == nil
  }

  private func reply(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = try #require(request.url)
    func response(_ status: Int, _ body: JSONValue? = nil) throws -> (Data, HTTPURLResponse) {
      let bytes = try body.map { try JSONEncoder().encode($0) } ?? Data()
      return (bytes, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    if url.path == "/api/oauth/revoke" {
      let form = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
      if form.split(separator: "&").contains(Substring("token=" + credential)) {
        // The issuer also replies 200 if the token belongs to a different OAuth client.
        let matches = form.split(separator: "&").contains("client_id=yuyu-daemon")
        state.withLock { $0.steps.append(matches ? "revokeUnused" : "ignoredRevoke") }
        return try response(200)
      }
      let phone = form.split(separator: "&").contains("client_id=yuyu-ios")
      #expect(phone)
      state.withLock { $0.steps.append("logout") }
      return try login.answer(request)
    }
    if url.path == "/api/oauth/token" || url.path == "/api/v1/me" {
      if String(decoding: request.httpBody ?? Data(), as: UTF8.self).contains("grant_type=refresh_token") {
        let hook = state.withLock { $0.hook }
        try await hook?("refresh")
        if state.withLock({ $0.failure == "refresh-revoked" }) {
          return try response(409, ["error": "device_conflict", "reason": "request_revoked"])
        }
      }
      return try login.answer(request)
    }
    try #require(request.httpMethod == "POST")
    try #require(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
    let bearer = request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true
    try #require(bearer)
    let data = request.httpBody ?? Data()
    let payload = try JSONDecoder().decode(JSONValue.self, from: data)
    let action: String
    if url.path == "/api/v1/me/clients/daemon/prepare" {
      action = "prepare"
      let info = try #require(payload["client_info"])
      let id = try #require(info["device_id"]?.stringValue)
      let mode = try #require(payload["mode"]?.stringValue)
      try #require(id.hasPrefix("d1_") && id.utf8.count == 46 && AccountClientInfo.normalizedDeviceId(id) == id)
      #expect(info["kind"] == "daemon")
      #expect(info["deviceId"] == nil)
      #expect(payload["ticket"] == nil)
      #expect(payload["refresh_token"] == nil)
      state.withLock {
        $0.ids.append(id); $0.modes.append(mode)
      }
    } else {
      try #require(url.path == "/api/v1/me/clients/daemon/handoff")
      let matches = payload["familyId"]?.stringValue == family && payload["ticket"]?.stringValue == ticket
      try #require(matches)
      try #require(payload.objectValue?.count == 3)
      action = try #require(payload["action"]?.stringValue)
      try #require(action == "deliver" || action == "discard")
    }
    let (failure, hook, count) = state.withLock { state in
      state.steps.append(action)
      return (state.failure, state.hook, state.steps.filter { $0 == action }.count)
    }
    try await hook?(action)
    if action == "discard" { return try response(204) }
    if failure == action + "-lost" { throw URLError(.timedOut) }
    if failure == action + "-old" { return try response(404) }
    if (failure == action + "-retry" && count == 1) || failure == action + "-twice" {
      return try response(401, ["error": "invalid_token"])
    }
    if failure == action + "-revoked" {
      return try response(409, ["error": "device_conflict", "reason": "request_revoked"])
    }
    if failure == action + "-conflict" { return try response(409, ["error": "device_conflict"]) }
    if failure == action + "-limit" {
      return try response(409, ["error": "device_limit", "devices": 5, "maxDevices": 5])
    }
    if failure == action + "-malformed" { return try response(200, [:]) }
    if action == "deliver" {
      if failure == "expired" { return try response(400, ["error": "invalid_grant"]) }
      return try response(200, ["refresh_token": .string(credential)])
    }
    let id = failure == "mismatch" ? "other" : login.state.withLock { $0.id }
    var body: [String: JSONValue] = [
      "familyId": .string(family), "ticket": .string(ticket),
      "account": ["id": .string(id), "email": "test@example.invalid", "name": "Ada"],
      "subscription": ["status": "active"],
    ]
    if failure == "legacy" { body["refresh_token"] = .string(credential) }
    if failure == "bad-ticket" { body["ticket"] = .string(String(repeating: "!", count: 43)) }
    return try response(200, .object(body))
  }
}

@Suite struct DaemonDelegationTests {
  private func metadata(_ host: String) -> DaemonClientInfo {
    var info = DaemonClientInfo(name: "box", os: "Linux", arch: "arm64", version: "1")
    info.verifiedHostId = host
    return info
  }

  @Test func requiresAuthenticatedTarget() async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    var info = metadata("")
    info.verifiedHostId = nil
    await #expect(throws: AccountNotSignedIn.self) {
      _ = try await account.delegateDaemon(clientInfo: info, mode: .existing, owner: account.pairingAccount) { true }
    }
    #expect(cloud.steps.isEmpty)
  }

  @Test(arguments: ["prepare", "deliver"], ["conflict", "revoked", "limit"])
  func conflictsNeverAuthorizeReplacement(phase: String, reason: String) async throws {
    let cloud = HandoffService()
    let info = metadata(UUID().uuidString)
    cloud.state.withLock { $0.failure = phase + "-" + reason }
    for mode in [DaemonDelegationMode.new, .existing] {
      let account = cloud.account()
      if mode == .new { try await cloud.signIn(account) }
      do {
        _ = try await account.delegateDaemon(clientInfo: info, mode: mode, owner: account.pairingAccount) { true }
        Issue.record("Conflict permitted another grant")
      } catch let error as AccountServiceError {
        #expect(error.status == 409)
        #expect(error.code == (reason == "limit" ? "device_limit" : "device_conflict"))
        #expect(error.reason == (reason == "revoked" ? "request_revoked" : nil))
        if reason == "limit" { #expect(error.devices == 5 && error.maxDevices == 5) }
      }
      if mode == .new { #expect(cloud.steps == (phase == "prepare" ? ["prepare"] : ["prepare", "deliver"])) }
    }
    #expect(Set(cloud.ids).count == 1)
    #expect(cloud.ids.count == (reason == "limit" ? 2 : 1))
    #expect(!cloud.steps.contains("logout"))
  }

  @Test(arguments: [
    "prepare-lost", "deliver-lost", "prepare-old", "deliver-old", "legacy", "mismatch", "bad-ticket",
    "prepare-malformed", "deliver-malformed", "expired", "prepare-twice", "deliver-twice",
  ])
  func ambiguousResponsesKeepTheRequest(failure: String) async throws {
    let cloud = HandoffService()
    let info = metadata(UUID().uuidString)
    let account = cloud.account()
    try await cloud.signIn(account)
    cloud.state.withLock { $0.failure = failure }
    await #expect(throws: (any Error).self) {
      _ = try await account.delegateDaemon(clientInfo: info, mode: .new, owner: account.pairingAccount) { true }
    }
    #expect(await account.status.account != nil)
    let delivered = failure.hasPrefix("deliver-") || failure == "expired"
    let attempts = failure.hasSuffix("-twice") ? 2 : 1
    let cleanup = failure == "deliver-twice" ? ["discard"] : []
    if !cleanup.isEmpty { try await waitFor { cloud.steps.last == "discard" } }
    let expected =
      delivered
      ? ["prepare"] + Array(repeating: "deliver", count: attempts) : Array(repeating: "prepare", count: attempts)
    #expect(cloud.steps == expected + cleanup)
    cloud.state.withLock { $0.failure = "prepare-conflict" }
    let restarted = cloud.account()
    await #expect(throws: AccountServiceError.self) {
      _ = try await restarted.delegateDaemon(clientInfo: info, mode: .existing, owner: restarted.pairingAccount) {
        true
      }
    }
    #expect(Set(cloud.ids).count == 1)
    #expect(cloud.modes.last == "existing")
  }

  @Test func pendingIdentityIsScopedAndSurvivesRestart() async throws {
    let cloud = HandoffService()
    let host = UUID().uuidString
    let account = cloud.account()
    try await cloud.signIn(account)
    cloud.state.withLock { $0.failure = "prepare-lost" }
    func run(_ current: YuyuAccount, _ target: String) async {
      let info = metadata(target)
      await #expect(throws: AccountNetworkError.self) {
        _ = try await current.delegateDaemon(clientInfo: info, mode: .existing, owner: current.pairingAccount) { true }
      }
    }
    await run(account, host)
    await run(cloud.account(), host)
    await run(account, UUID().uuidString)
    await run(cloud.account(base: URL(string: "https://other.invalid")!), host)
    await account.signOut()
    try await cloud.signIn(account, as: "other")
    await run(account, host)
    #expect(cloud.ids.count == 5)
    #expect(cloud.ids.first == cloud.ids.dropFirst().first)
    #expect(Set(cloud.ids).count == 4)
    #expect(cloud.steps.filter { $0 == "logout" }.count == 1)
  }

  @Test(arguments: ["prepare", "deliver"])
  func retriesOnlyBearerRefusalOnce(phase: String) async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    cloud.state.withLock { $0.failure = phase + "-retry" }
    let result = try await account.delegateDaemon(
      clientInfo: metadata(UUID().uuidString), mode: .new, owner: account.pairingAccount
    ) { true }
    #expect(
      cloud.steps == (phase == "prepare" ? ["prepare", "prepare", "deliver"] : ["prepare", "deliver", "deliver"]))
    #expect(result.account.id == "account-a" && result.account.name == "Ada")
    #expect(result.account.email == "test@example.invalid")
    #expect(result.subscription == "active")
    #expect(Set(cloud.ids).count == 1)
    #expect(cloud.login.state.withLock { $0.refreshes } == 1)
    await account.signOut()
    #expect(cloud.steps.last == "logout")
    #expect(await account.status.account == nil)
  }

  @Test func onlyAbandonedReservationsCanBeDiscarded() async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    let info = metadata(UUID().uuidString)
    let valid = Mutex(true)
    cloud.state.withLock { state in
      state.hook = { action in if action == "prepare" { valid.withLock { $0 = false } } }
    }
    await #expect(throws: CancellationError.self) {
      _ = try await account.delegateDaemon(clientInfo: info, mode: .new, owner: account.pairingAccount) {
        valid.withLock { $0 }
      }
    }
    try await waitFor { cloud.steps.last == "discard" }
    #expect(cloud.steps == ["prepare", "discard"])
    cloud.state.withLock {
      $0.failure = "prepare-conflict"; $0.hook = nil
    }
    await #expect(throws: AccountServiceError.self) {
      _ = try await account.delegateDaemon(clientInfo: info, mode: .existing, owner: account.pairingAccount) { true }
    }
    #expect(cloud.ids.count == 2 && Set(cloud.ids).count == 1)
    #expect(cloud.steps == ["prepare", "discard", "prepare"])
  }

  @Test(arguments: ["prepare", "deliver"], ["logout", "switch", "return"])
  func issuerChangesInvalidateInFlightAnswers(phase: String, change: String) async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    let owner = account.pairingAccount
    cloud.state.withLock { state in
      state.hook = { action in
        guard action == phase else { return }
        await account.signOut()
        if change != "logout" { try await cloud.signIn(account, as: "other") }
        if change == "return" {
          await account.signOut()
          try await cloud.signIn(account)
        }
      }
    }
    defer { cloud.state.withLock { $0.hook = nil } }
    let info = metadata(UUID().uuidString)
    await #expect(throws: (any Error).self) {
      _ = try await account.delegateDaemon(clientInfo: info, mode: .new, owner: owner) { true }
    }
    #expect(!owner.isCurrent)
    #expect(cloud.steps.filter { $0 == "logout" }.count == (change == "return" ? 2 : 1))
    if phase == "deliver" { try await waitFor { cloud.steps.contains("revokeUnused") } }
    #expect(
      cloud.steps.filter { $0 != "logout" }
        == (phase == "prepare" ? ["prepare"] : ["prepare", "deliver", "revokeUnused"]))
  }

  @Test(arguments: ["prepare", "deliver"])
  func blocksConcurrentRequestsForTheSameTarget(phase: String) async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    let info = metadata(UUID().uuidString)
    let owner = account.pairingAccount
    cloud.state.withLock { state in
      state.hook = { action in
        guard action == phase else { return }
        cloud.state.withLock { $0.hook = nil }
        let duplicate = try? await account.delegateDaemon(clientInfo: info, mode: .existing, owner: owner) { true }
        let blocked = duplicate == nil
        #expect(blocked)
      }
    }
    defer { cloud.state.withLock { $0.hook = nil } }
    _ = try await account.delegateDaemon(clientInfo: info, mode: .new, owner: owner) { true }
    #expect(cloud.steps == ["prepare", "deliver"])
  }

  @Test(arguments: ["prepare", "deliver"])
  func cancellationDiscardsOnlyBeforeDelivery(phase: String) async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    let info = metadata(UUID().uuidString)
    cloud.state.withLock { state in
      state.hook = { action in
        if action == phase { withUnsafeCurrentTask { $0?.cancel() } }
      }
    }
    let task = Task {
      try await account.delegateDaemon(clientInfo: info, mode: .new, owner: account.pairingAccount) { true }
    }
    await #expect(throws: CancellationError.self) { _ = try await task.value }
    try await waitFor { cloud.steps.last == (phase == "prepare" ? "discard" : "revokeUnused") }
    #expect(cloud.steps == (phase == "prepare" ? ["prepare", "discard"] : ["prepare", "deliver", "revokeUnused"]))
    #expect(await account.status.account != nil)
  }

  @Test func cancellationRevokesOnlyTheUnusedDaemonCredentialWithItsOwnClient() async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    let info = metadata(UUID().uuidString)
    cloud.state.withLock { state in
      state.hook = { phase in
        if phase == "deliver" { withUnsafeCurrentTask { $0?.cancel() } }
      }
    }
    let operation = Task {
      try await account.delegateDaemon(clientInfo: info, mode: .new, owner: account.pairingAccount) { true }
    }
    await #expect(throws: CancellationError.self) { _ = try await operation.value }
    try await waitFor { cloud.steps.count == 3 }
    #expect(cloud.steps == ["prepare", "deliver", "revokeUnused"])
    #expect(cloud.login.state.withLock { $0.revokes.isEmpty })
    #expect(await account.status.account != nil)
    await account.signOut()
    #expect(cloud.steps.last == "logout")
    #expect(cloud.login.state.withLock { $0.revokes.count } == 1)
  }

  @Test func welcomeParsesDaemonMetadataAndDeviceId() {
    let json: JSONValue = [
      "type": "welcome",
      "protocol": 3,
      "host": ["name": "prod-box", "platform": "linux", "version": "0.1.42"],
      "device": ["id": "dev-123", "name": "iPhone"],
      "features": [.string(accountAttachFeature)],
      "daemon": [
        "ownRelayOnly": false,
        "clientInfo": [
          "kind": "daemon",
          "name": "prod-box",
          "os": "Linux 6.8",
          "arch": "x64",
          "version": "0.1.42",
          "user": "ubuntu",
        ],
      ],
    ]

    let welcome = Welcome(json: json)
    #expect(welcome != nil)
    #expect(welcome?.deviceId == "dev-123")
    #expect(welcome?.deviceName == "iPhone")
    #expect(welcome?.features.contains(accountAttachFeature) == true)
    #expect(welcome?.account == nil)
    #expect(welcome?.daemon?.ownRelayOnly == false)
    #expect(welcome?.daemon?.clientInfo.name == "prod-box")
    #expect(welcome?.daemon?.clientInfo.user == "ubuntu")
  }

  @Test func hostClientAccountAttachEncodesAndParsesStatus() async throws {
    let channel = StubHostChannel(["status": "attached", "accountId": "acc-1", "clientId": "fam-1"])
    let client = HostClient(channel: channel)
    let delegated = DelegatedDaemon(
      familyId: "fam-1",
      refreshToken: "rt_1",
      account: AccountProfile(id: "acc-1", email: "ada@example.com", name: "Ada", avatarURL: nil),
      subscription: "active"
    )

    let attached = try await client.accountAttach(delegated)
    #expect(attached.status == .attached)
    #expect(attached.accountId == "acc-1")
    #expect(attached.clientId == "fam-1")

    let last = try #require(channel.requests.last)
    #expect(last.method == "account.attach")
    #expect(last.params["refreshToken"]?.stringValue == "rt_1")
    #expect(last.params["subscription"]?.stringValue == "active")
    #expect(last.params["account"]?["id"]?.stringValue == "acc-1")

    channel.setResponse(["status": "other_account", "accountId": "acc-2", "clientId": nil])
    let other = try await client.accountAttach(delegated)
    #expect(other.status == .otherAccount)
  }
}
