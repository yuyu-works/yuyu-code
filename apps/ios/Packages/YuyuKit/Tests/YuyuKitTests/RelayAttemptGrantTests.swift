import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct RelayAttemptGrantTests {
  private typealias Fixture = RelayCredentialTests.Fixture
  private static let host = "aaaaaaaaaaaaaaaaaaaaaaaaaa"

  /// Run each state change at the exact boundary between opening, sending and joining.
  private final class Socket: RelaySocket {
    let writing: @Sendable () throws -> Void
    let opening: @Sendable () async throws -> Void
    let answering: @Sendable () async throws -> Void
    private let sent = Mutex<[String]>([])
    var tokens: [String] { sent.withLock { $0 } }

    init(
      opening: @escaping @Sendable () async throws -> Void = {},
      writing: @escaping @Sendable () throws -> Void = {},
      answering: @escaping @Sendable () async throws -> Void = {}
    ) {
      self.writing = writing
      self.opening = opening
      self.answering = answering
    }

    func open() async throws { try await opening() }
    func sendConnect(_ text: String) async throws {
      try writing()
      send(.text(text))
    }

    func send(_ message: RelaySocketMessage) {
      guard case .text(let text) = message,
        let body = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)),
        let token = body["token"]?.stringValue
      else { Issue.record("Missing connect credential"); return }
      sent.withLock { $0.append(token) }
    }
    func receive() async throws -> RelaySocketMessage {
      try await answering()
      return .text(#"{"type":"joined"}"#)
    }
    func close() {}
    func drained(below limit: Int) async {}
  }

  enum ColdRead: CaseIterable, Sendable {
    case usable, missing, locked, signedOut, rejected
  }

  @Test(arguments: ColdRead.allCases)
  func theFirstConnectCanUseALateKeychainRead(_ read: ColdRead) async throws {
    let f = Fixture()
    let first = f.service(await f.signedIn())
    #expect(await first.token(refused: nil) == "kr1.1")
    let store = RelayCredentialTests.Intermittent()
    let items = f.secrets.secrets.withLock { $0 }
    store.storage.secrets.withLock { $0 = items }
    if read == .missing { try store.storage.delete(account: "kettu-account.relay-v1") }
    store.paused.withLock { $0 = true }
    f.blocked.shut()
    defer {
      store.gate.signal()
      f.blocked.open()
    }
    let account = f.account(store)
    let grants = account.pairingAccount.grants
    let service = f.service(account)
    let socket = Socket()
    let done = Mutex(false)
    let dial = Task {
      defer { done.withLock { $0 = true } }
      return try await Relay.dial(
        relays: [RelayEndpoint(origin: f.main)], id: Self.host, token: { await service.token(refused: nil) },
        timeout: .seconds(3), regions: service, open: { _, _ in socket })
    }
    try await waitFor { f.blocked.held == 1 }
    #expect(grants.restoring)
    #expect(socket.tokens.isEmpty)
    switch read {
    case .signedOut: await account.signOut()
    case .rejected: await service.refuse("kr1.1")
    case .locked: store.locked.withLock { $0 = true }
    default: break
    }
    store.gate.signal()
    try await waitFor { !grants.restoring }
    switch read {
    case .usable:
      try await waitFor(within: .seconds(1)) { !socket.tokens.isEmpty }
      #expect(socket.tokens == ["kr1.1"])
      #expect(f.blocked.held == 1)
    case .missing, .locked:
      #expect(!done.withLock { $0 })
      #expect(socket.tokens.isEmpty)
    case .signedOut, .rejected:
      f.available.withLock { $0 = false }
      #expect(socket.tokens.isEmpty)
    }
    f.blocked.open()
    let outcome = try await dial.value
    if case .joined(let connection, _) = outcome { connection.close() }
    switch read {
    case .usable: #expect(socket.tokens == ["kr1.1"])
    case .missing, .locked: #expect(socket.tokens == ["kr1.2"])
    case .signedOut, .rejected: #expect(socket.tokens.isEmpty)
    }
  }

  @Test func aLateIndependentNodeReleasesTheWaitingDialBeforeTheExchangeReturns() async throws {
    let f = Fixture()
    let original = await f.signedIn()
    let cache = original.pairingAccount.grants
    cache.accept(try await f.answer("kr1.short", valid: .null), main: f.main, now: f.now, revision: cache.revision)
    f.advance(3700)
    let store = RelayCredentialTests.Intermittent()
    let items = f.secrets.secrets.withLock { $0 }
    store.storage.secrets.withLock { $0 = items }
    store.paused.withLock { $0 = true }
    f.blocked.shut()
    defer {
      store.gate.signal()
      f.blocked.open()
    }
    let account = f.account(store)
    let service = f.service(account)
    await service.hostRegions(
      Self.host,
      message: ["type": "relay.regions", "list": f.file.regions.signed, "regions": [["id": "hk-1", "rtt": 12]]])
    let node = Socket()
    let main = Socket()
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service,
      open: { url, _ in url.host() == URL(string: f.node.origin)?.host() ? node : main })
    let dial = Task {
      try await access.dial(
        id: Self.host, timeout: .seconds(2), stagger: .zero,
        plan: { ([RelayEndpoint(origin: f.main), f.node], .auto) })
    }
    try await waitFor { f.blocked.held == 1 }
    #expect(account.pairingAccount.grants.restoring)
    store.gate.signal()
    try await waitFor(within: .seconds(1)) { !node.tokens.isEmpty }
    #expect(node.tokens == [nodeToken("hk-1", "kr1.short")])
    #expect(main.tokens.isEmpty)
    #expect(f.blocked.held == 1)
    f.blocked.open()
    let result = try await dial.value
    guard case .joined(let socket, let origin) = result.result else { Issue.record("Expected a node"); return }
    socket.close()
    #expect(origin == f.node.origin)
  }

  @Test(arguments: [false, true])
  func aMainRefusalWaitsForOneExchangeEvenWithOtherNodeGrants(alreadyRenewing: Bool) async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    try await f.loadList(service)
    #expect(await service.token(refused: nil) == "kr1.1")
    f.blocked.shut()
    defer { f.blocked.open() }
    if alreadyRenewing {
      f.advance(3100)
      #expect(await service.token(refused: nil) == "kr1.1")
      try await waitFor { f.blocked.held == 1 }
    }
    let first = Socket(answering: { throw RelaySocketClosed(code: 4401) })
    let second = Socket()
    let opened = Mutex<[String]>([])
    let main = RelayEndpoint(origin: f.main)
    let plan = alreadyRenewing ? [main] : [f.node, main]
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service,
      open: { url, _ in
        opened.withLock { $0.append(url.host() ?? "") }
        if url.host() == URL(string: f.node.origin)?.host() { throw URLError(.cannotConnectToHost) }
        return first.tokens.isEmpty ? first : second
      })
    let dial = Task {
      try await access.dial(
        id: Self.host, timeout: .seconds(2), stagger: .seconds(1), plan: { (plan, .auto) })
    }
    try await waitFor { account.pairingAccount.grants.wasRefused("kr1.1") && f.blocked.held > 0 }
    f.blocked.open()
    let result = try await dial.value
    #expect(first.tokens == ["kr1.1"])
    #expect(second.tokens == ["kr1.2"])
    #expect(opened.withLock { $0 } == (plan + [main]).compactMap { URL(string: $0.origin)?.host() })
    #expect(f.calls.withLock { $0 } == 2)
    guard case .joined(let socket, _) = result.result else { Issue.record("Expected a retry on main"); return }
    socket.close()
  }

  @Test func theMainCanUseAccessIfTheReplacementExchangeFails() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    #expect(await service.token(refused: nil) == "kr1.1")
    f.canExchange.withLock { $0 = false }
    let first = Socket(answering: { throw RelaySocketClosed(code: 4401) })
    let second = Socket()
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service,
      open: { _, _ in first.tokens.isEmpty ? first : second })
    let result = try await access.dial(
      id: Self.host, timeout: .seconds(2), stagger: .zero, plan: { ([RelayEndpoint(origin: f.main)], .auto) })
    #expect(first.tokens == ["kr1.1"])
    #expect(second.tokens == ["access"])
    #expect(f.calls.withLock { $0 } == 2)
    guard case .joined(let socket, _) = result.result else { Issue.record("Expected an access retry"); return }
    socket.close()
  }

  @Test(arguments: [401, 403])
  func discoveryRetriesTheRefusedMainOnceAfterTheNodesFail(status: Int) async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    try await f.loadList(service)
    let endpoints = await service.authorized([f.node, RelayEndpoint(origin: f.main)])
    let main = Mutex<[String]>([])
    let nodes = Mutex<[String]>([])
    let result = await Discovery.accountHosts(
      endpoints: endpoints, token: "kr1.1", signedIn: true, paired: [], regions: service,
      fetch: { endpoint, _, sent in
        if endpoint.origin != f.main {
          nodes.withLock { $0.append(sent) }
          throw URLError(.timedOut)
        }
        main.withLock { $0.append(sent) }
        if sent == "kr1.1" { return (status, Data()) }
        return (200, Data(#"{"hosts":[]}"#.utf8))
      })
    #expect(result == .listed([]))
    #expect(main.withLock { $0 } == ["kr1.1", "kr1.2"])
    #expect(nodes.withLock { $0 } == [nodeToken("hk-1", "kr1.1")])
    #expect(f.calls.withLock { $0 } == 2)
  }

  @Test(arguments: [false, true])
  func aLateRetryAfterSurvivesARefusalOfOneGrant(node: Bool) async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    #expect(await service.token(refused: nil) == "kr1.1")
    f.advance(3100)
    f.blocked.shut()
    defer { f.blocked.open() }
    f.retryAfter.withLock { $0 = 900 }
    #expect(await service.token(refused: nil) == "kr1.1")
    try await waitFor { f.blocked.held == 1 }
    let pending = try #require(await service.exchanging)
    let refused = node ? nodeToken("hk-1", "kr1.1") : "kr1.1"
    await service.refuse(refused)
    f.blocked.open()
    _ = await pending.value
    f.retryAfter.withLock { $0 = nil }
    for delta: TimeInterval in [0, 899, 1] {
      f.advance(delta)
      await service.networkChanged()
      _ = await service.token(refused: nil)
      _ = await service.exchanging?.value
      #expect(f.calls.withLock { $0 } == (delta == 1 ? 3 : 2))
      #expect(account.pairingAccount.grants.wasRefused(refused))
    }
    #expect(await service.token(refused: nil) == "kr1.3")
  }

  @Test func aMainRefusalCannotBypassRetryAfterWhileANodeStillWorks() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    try await f.loadList(service)
    let main = RelayEndpoint(origin: f.main)
    f.advance(3000)
    f.retryAfter.withLock { $0 = 900 }
    #expect(await service.token(refused: nil) == "kr1.1")
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == 2)
    f.retryAfter.withLock { $0 = nil }

    let socket = Socket(answering: { throw RelaySocketClosed(code: 4403) })
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service, open: { _, _ in socket })
    _ = try await access.dial(id: Self.host, timeout: .seconds(2), stagger: .zero, plan: { ([main], .auto) })
    #expect(socket.tokens == ["kr1.1"])

    for step: TimeInterval in [0, 1, 898] {
      f.advance(step)
      #expect(await service.token(refused: "kr1.1") == nil)
      #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.1"))
      #expect(await service.mainIfNeeded(for: [main]) == "access")
      _ = await service.exchanging?.value
      #expect(f.calls.withLock { $0 } == 2)
    }
    f.advance(1)
    #expect(await service.token(refused: nil) == nil)
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == 3)
    #expect(await service.token(refused: nil) == "kr1.3")
  }

  enum DuringOpen: CaseIterable, Sendable {
    case unchanged, expired, rejected, signedOut, disabled
  }

  @Test(arguments: DuringOpen.allCases)
  func legacyRenewalCanFailInsideTheLastThirtySecondsWhileOpening(_ change: DuringOpen) async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    let legacy = RelayToken(token: "kr1.old", expiresAt: f.now + 31)
    cache.accept(legacy, main: f.main, now: f.now, revision: cache.revision)
    let service = f.service(account)
    f.canExchange.withLock { $0 = false }
    f.blocked.shut()
    defer { f.blocked.open() }
    let opens = Mutex(0)
    let socket = Socket(opening: {
      opens.withLock { $0 += 1 }
      try await waitFor { f.blocked.held == 1 }
      f.advance(change == .expired ? 32 : 2)
      f.blocked.open()
      _ = await service.exchanging?.value
      switch change {
      case .unchanged, .expired: break
      case .rejected: await service.refuse(legacy.token)
      case .signedOut: await account.signOut()
      case .disabled: await service.setActive(false)
      }
    })
    let result = try await Relay.dial(
      relays: [RelayEndpoint(origin: f.main)], id: Self.host, token: { await service.token(refused: nil) },
      timeout: .seconds(2), regions: service, open: { _, _ in socket })
    #expect(opens.withLock { $0 } == 1)
    #expect(f.calls.withLock { $0 } == 1)
    if change == .unchanged || change == .expired {
      guard case .joined(let connected, _) = result else { Issue.record("Expected access on the open socket"); return }
      connected.close()
      #expect(socket.tokens == ["access"])
    } else {
      #expect(socket.tokens.isEmpty)
    }
  }

  @Test func rejectingTheLegacyGrantWhileWaitingForAccessSuppressesTheWrite() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    let legacy = RelayToken(token: "kr1.old", expiresAt: f.now + 31)
    cache.accept(legacy, main: f.main, now: f.now, revision: cache.revision)
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    let service = f.service(account, accessGate: gate)
    f.blocked.shut()
    defer { f.blocked.open() }
    f.canExchange.withLock { $0 = false }
    let socket = Socket(opening: {
      try await waitFor { f.blocked.held == 1 }
      f.advance(2)
      f.blocked.open()
      _ = await service.exchanging?.value
    })
    let dial = Task {
      try await Relay.dial(
        relays: [RelayEndpoint(origin: f.main)], id: Self.host, token: { await service.token(refused: nil) },
        timeout: .seconds(3), regions: service, open: { _, _ in socket })
    }
    try await waitFor(within: .seconds(1)) { gate.held == 1 }
    await service.refuse(legacy.token)
    gate.open()
    _ = try await dial.value
    #expect(socket.tokens.isEmpty)
  }

  @Test func aCloseWhenTheConnectWriteFailsDoesNotRefuseTheGrant() async throws {
    let f = Fixture()
    let service = f.service()
    let first = try #require(await service.token(refused: nil))
    let socket = Socket(
      writing: { throw RelaySocketClosed(code: 4401) },
      answering: { throw RelaySocketClosed(code: 4401) })
    let outcome = try await Relay.dial(
      relays: [RelayEndpoint(origin: f.main)], id: Self.host, token: { first },
      timeout: .seconds(2), regions: service, open: { _, _ in socket })
    guard case .unreachable = outcome else { Issue.record("Expected an incomplete write"); return }
    #expect(socket.tokens.isEmpty)
    #expect(await service.token(refused: nil) == first)
  }

  @Test(arguments: [401, 403, 4401, 4403])
  func upgradeFailureDoesNotRejectAnUnsentCredential(code: Int) async throws {
    let f = Fixture()
    let service = f.service()
    let first = try #require(await service.token(refused: nil))
    let socket = Socket(opening: { throw RelaySocketClosed(code: code) })
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service, open: { _, _ in socket })
    let outcome = try await access.dial(
      id: Self.host, timeout: .seconds(2), stagger: .zero, plan: { ([RelayEndpoint(origin: f.main)], .auto) })
    guard case .unreachable = outcome.result else { Issue.record("Expected a failed upgrade"); return }
    #expect(socket.tokens.isEmpty)
    #expect(await service.token(refused: nil) == first)
    #expect(f.calls.withLock { $0 } == 1)
  }

  @Test(arguments: [4401, 4403])
  func aRefusalRenewsOnlyTheValueActuallySent(code: Int) async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    let cache = account.pairingAccount.grants
    let first = try #require(await service.token(refused: nil))
    let fresh = try await f.answer("kr1.changed")
    let socket = Socket(
      opening: { cache.accept(fresh, main: f.main, now: f.now, revision: cache.revision) },
      answering: { throw RelaySocketClosed(code: code) })
    let refused = Mutex<[String]>([])
    let access = RemoteChannel.RelayAccess(
      main: f.main,
      token: { value in
        guard let value else { return first }
        refused.withLock { $0.append(value) }
        return nil
      }, regions: service, open: { _, _ in socket })
    _ = try await access.dial(
      id: Self.host, timeout: .seconds(2), stagger: .zero, plan: { ([RelayEndpoint(origin: f.main)], .auto) })
    #expect(socket.tokens == [fresh.token])
    #expect(refused.withLock { $0 } == [fresh.token])
  }

  @Test func aNodeUsesTheNewGrantUntilSendAndKeepsAnAcceptedConnection() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    try await f.loadList(service)
    let cache = account.pairingAccount.grants
    let opened = try await f.answer("kr1.opened")
    let joined = try await f.answer("kr1.joined")
    let socket = Socket(
      opening: { cache.accept(opened, main: f.main, now: f.now, revision: cache.revision) },
      answering: { cache.accept(joined, main: f.main, now: f.now, revision: cache.revision) })
    let outcome = try await Relay.dial(
      relays: [f.node], id: Self.host, token: { await service.token(refused: nil) },
      timeout: .seconds(2), regions: service, open: { _, _ in socket })
    guard case .joined(let connected, _) = outcome else { Issue.record("Expected a valid join"); return }
    connected.close()
    #expect(socket.tokens == [nodeToken("hk-1", opened.token)])
    #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", joined.token))
  }

  @Test func disablingTheRelayDuringOpenSuppressesEvenAnAccessToken() async throws {
    let f = Fixture()
    let service = f.service()
    let socket = Socket(opening: { await service.setActive(false) })
    _ = try await Relay.dial(
      relays: [RelayEndpoint(origin: f.main)], id: Self.host, token: { "access" },
      timeout: .seconds(2), regions: service, open: { _, _ in socket })
    #expect(socket.tokens.isEmpty)
    let result = await Discovery.accountHosts(
      endpoints: [RelayEndpoint(origin: f.main)], token: "access", signedIn: true, paired: [], regions: service,
      fetch: { _, _, _ in
        Issue.record("Discovery sent while disabled"); return (200, Data(#"{"hosts":[]}"#.utf8))
      })
    #expect(result == .unavailable)
  }

  @Test func aGrantRefusedDuringOpenIsNeverWritten() async throws {
    let f = Fixture()
    let service = f.service()
    let offered = try #require(await service.token(refused: nil))
    let socket = Socket(opening: { await service.refuse(offered) })
    _ = try await Relay.dial(
      relays: [RelayEndpoint(origin: f.main)], id: Self.host, token: { offered },
      timeout: .seconds(2), regions: service, open: { _, _ in socket })
    #expect(socket.tokens.isEmpty)
  }

  @Test func discoveryCannotSendAnOldAccessTokenAfterASignInChange() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    let owner = account.pairingAccount
    await account.signOut()
    f.login.state.withLock { $0.id = "account-b" }
    _ = await account.signIn { f.login.approve($0) }
    let result = await Discovery.accountHosts(
      endpoints: [RelayEndpoint(origin: f.main)], token: "old-access", signedIn: true, paired: [],
      regions: service, owner: owner,
      fetch: { _, _, _ in
        Issue.record("An old request crossed a sign-in"); return (200, Data(#"{"hosts":[]}"#.utf8))
      })
    #expect(result == .unavailable)
  }

  private func nodeOnly(_ f: Fixture) async throws -> RelayRegionService {
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    cache.accept(try await f.answer("kr1.short", valid: .null), main: f.main, now: f.now, revision: cache.revision)
    let service = f.service(account)
    try await f.loadList(service)
    f.canExchange.withLock { $0 = false }
    f.advance(3700)
    #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.short"))
    return service
  }

  @Test(arguments: [false, true])
  func aSilentNodeLeavesTimeForOneMainAttempt(ownFirst: Bool) async throws {
    let f = Fixture()
    let service = try await nodeOnly(f)
    let silent = Socket(answering: { try await Task.sleep(for: .seconds(6)) })
    let main = Socket()
    let own = Socket(opening: { try await Task.sleep(for: .seconds(6)) })
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service,
      open: { url, _ in
        if url.host() == "owner.example" { return own }
        return url.host() == URL(string: f.main)?.host() ? main : silent
      })
    let prefix = ownFirst ? [RelayEndpoint(origin: "https://owner.example", sendsToken: false)] : []
    let response = try await access.dial(
      id: Self.host, timeout: .seconds(2), stagger: ownFirst ? .milliseconds(1200) : .zero,
      plan: { (prefix + [f.node, RelayEndpoint(origin: f.main)], .auto) })
    guard case .joined(let connected, let origin) = response.result else {
      Issue.record("A silent node exhausted the entire dial budget"); return
    }
    connected.close()
    #expect(origin == f.main)
    #expect(silent.tokens == [nodeToken("hk-1", "kr1.short")])
    #expect(main.tokens == ["access"])
  }

  @Test(arguments: [false, true])
  func afterNodeFailureTheMainGetsOneAttemptOnlyIfInThePlan(includeMain: Bool) async throws {
    let f = Fixture()
    let service = try await nodeOnly(f)
    let socket = Socket()
    let opened = Mutex<[String]>([])
    let access = RemoteChannel.RelayAccess(
      main: f.main, token: { await service.token(refused: $0) }, regions: service,
      open: { url, _ in
        let host = url.host() ?? ""
        opened.withLock { $0.append(host) }
        if host == URL(string: f.node.origin)?.host() { throw URLError(.cannotConnectToHost) }
        return socket
      })
    let plan = [f.node] + (includeMain ? [RelayEndpoint(origin: f.main)] : [])
    let response = try await access.dial(
      id: Self.host, timeout: .seconds(2), stagger: .zero, plan: { (plan, .auto) })
    #expect(opened.withLock { $0 } == plan.compactMap { URL(string: $0.origin)?.host() })
    if includeMain {
      guard case .joined(let connected, let origin) = response.result else {
        Issue.record("Expected a main relay fallback"); return
      }
      connected.close()
      #expect(origin == f.main)
      #expect(socket.tokens == ["access"])
    } else {
      #expect(socket.tokens.isEmpty)
    }
  }

  @Test(arguments: [false, true])
  func discoveryTriesTheMainOnlyWhenNoNodeListsHosts(nodeResponds: Bool) async throws {
    let f = Fixture()
    let service = try await nodeOnly(f)
    let (token, endpoints) = await service.discoveryCredentials()
    #expect(token == nil)
    let calls = Mutex<[String]>([])
    let result = await Discovery.accountHosts(
      endpoints: endpoints, token: token, signedIn: true, paired: [], regions: service,
      fetch: { endpoint, _, value in
        calls.withLock { $0.append(value) }
        if endpoint.origin != f.main && !nodeResponds { throw URLError(.timedOut) }
        return (200, Data(#"{"hosts":[]}"#.utf8))
      })
    #expect(result == .listed([]))
    let node = nodeToken("hk-1", "kr1.short")
    #expect(calls.withLock { $0 } == (nodeResponds ? [node] : [node, "access"]))
  }
}
