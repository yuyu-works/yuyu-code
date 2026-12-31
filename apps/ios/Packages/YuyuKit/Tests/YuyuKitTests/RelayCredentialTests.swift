import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct RelayCredentialTests {
  private struct Unavailable: SecretStore {
    func read(account: String) throws -> Data? { throw CocoaError(.fileReadNoPermission) }
    func write(_ secret: Data, account: String) throws { throw CocoaError(.fileWriteNoPermission) }
    func add(_ secret: Data, account: String) throws -> Data { throw CocoaError(.fileWriteNoPermission) }
    func delete(account: String) throws { throw CocoaError(.fileWriteNoPermission) }
  }

  final class Fixture: Sendable {
    let login = FakeAccountService()
    let secrets = MemorySecrets()
    let suite = "relay-tests-" + UUID().uuidString
    deinit { UserDefaults.standard.removePersistentDomain(forName: suite) }
    var defaults: @Sendable () -> UserDefaults { { [suite] in UserDefaults(suiteName: suite)! } }
    let clock = Mutex(Date(timeIntervalSince1970: 1_763_200_000))
    let blocked = Latch()
    let available = Mutex(true)
    let canExchange = Mutex(true)
    let advertisesTokens = Mutex(true)
    let retryAfter = Mutex<TimeInterval?>(nil)
    let calls = Mutex(0)
    let file = RegionVectors.file!
    var now: Date { clock.withLock { $0 } }
    let uptime = Mutex<TimeInterval>(50_000)
    let boot = Mutex(UUID())
    var readTick: RelayUptime.Read {
      { [self] in RelayUptime(seconds: uptime.withLock { $0 }, boot: boot.withLock { $0 }) }
    }
    func advance(_ seconds: TimeInterval) {
      clock.withLock { $0 += seconds }
      uptime.withLock { $0 += seconds }
    }
    var main: String { file.regions.main }
    var node: RelayEndpoint { RelayEndpoint(origin: file.regions.list.regions.first { $0.id == "hk-1" }!.url) }

    func account(_ storage: (any SecretStore)? = nil) -> YuyuAccount {
      YuyuAccount(
        service: login.service,
        store: AccountStore(
          store: storage ?? secrets, defaults: defaults, scope: nil, session: nil, relayUptime: readTick),
        client: AccountClientInfo(name: "Phone", os: "iOS", arch: "arm64", version: "1.0"), language: { "en" })
    }

    func signedIn() async -> YuyuAccount {
      let account = account()
      _ = await account.signIn { [self] in login.approve($0) }
      return account
    }

    func restored(_ storage: MemorySecrets? = nil) async throws -> YuyuAccount {
      let account = account(storage ?? restart())
      try await waitFor { !account.pairingAccount.grants.restoring }
      return account
    }

    func restart() -> MemorySecrets {
      let next = MemorySecrets()
      let snapshot = secrets.secrets.withLock { $0 }
      next.secrets.withLock { $0 = snapshot }
      return next
    }

    func answer(
      _ name: String, valid: JSONValue? = nil, nodeValid: JSONValue? = nil, rd: Bool = false, dated: Bool = false
    ) async throws -> RelayToken {
      let start = now
      let ms = dated ? 1_763_200_000_000 : Int(start.timeIntervalSince1970 * 1000)
      let expiry = JSONValue.int(ms + 3_600_000)
      let body: JSONValue = [
        "token": .string(name), "expiresAt": expiry, "validUntil": valid ?? .int(ms + 43_200_000),
        "relayGroups": ["community"],
        "nodeTokens": [
          "hk-1": [
            "token": .string(nodeToken("hk-1", name)), "expiresAt": expiry,
            "validUntil": nodeValid ?? .int(ms + 43_200_000),
          ],
          "sh-1": ["token": .string(nodeToken("sh-1")), "expiresAt": expiry],
        ],
      ]
      return try await AccountService(
        fetch: { request in
          (
            try JSONEncoder().encode(body),
            HTTPURLResponse(
              url: request.url!, statusCode: 200, httpVersion: nil,
              headerFields: dated ? ["Date": "Sat, 15 Nov 2025 09:46:40 GMT"] : nil)!
          )
        }, now: { start }
      ).relayToken("access", remoteDesktop: rd)
    }

    func service(_ account: YuyuAccount? = nil, main origin: String? = nil, accessGate: Latch? = nil)
      -> RelayRegionService
    {
      RelayRegionService(
        main: origin ?? main, keys: file.keys, file: nil,
        accessToken: { [self] _ in
          await accessGate?.pass()
          return available.withLock { $0 } ? "access" : nil
        },
        exchange: { [self] in
          let number = calls.withLock {
            $0 += 1; return $0
          }
          await blocked.pass()
          if let delay = retryAfter.withLock({ $0 }) {
            var error = AccountServiceError(unread: "Limited", status: 429)
            error.retryAfter = delay
            throw error
          }
          guard available.withLock({ $0 }), canExchange.withLock({ $0 }) else { throw URLError(.timedOut) }
          return try await answer("kr1.\(number)")
        },
        fetch: { [self] request in
          let url = request.url!
          let info: JSONValue = [
            "relay": "kettu", "protocol": 1, "regions": [],
            "features": advertisesTokens.withLock { $0 } ? ["regions", "relay-tokens"] : ["regions"],
          ]
          let body = url.path == Relay.infoPath ? info : file.regions.signed
          return (
            try JSONEncoder().encode(body),
            HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
          )
        }, ping: { _ in 1 }, now: { [self] in now }, rdAccount: account, active: true)
    }

    func loadList(_ service: RelayRegionService) async throws {
      // Looking up a missing node asks for new grants. Wait for the signed list without
      // causing an extra exchange between receiving the first grant and reading the list.
      await service.setForeground(true)
      let serial = file.regions.list.serial
      try await waitFor { await service.snapshot.serial == serial }
      await service.setForeground(false)
    }
  }

  final class Intermittent: SecretStore {
    let storage = MemorySecrets()
    let suite = "relay-tests-" + UUID().uuidString
    deinit { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let locked = Mutex(false)
    let reads = Mutex(0)
    let instant = Mutex(ContinuousClock.now)
    let gate = DispatchSemaphore(value: 0)
    let paused = Mutex(false)
    func read(account: String) throws -> Data? {
      reads.withLock { $0 += 1 }
      let result = try storage.read(account: account)
      if (account == "test" || account.hasSuffix(".relay-v1")), paused.withLock({ $0 }) {
        _ = gate.wait(timeout: .now() + 3)
      }
      if locked.withLock({ $0 }) { throw CocoaError(.fileReadNoPermission) }
      return result
    }
    func write(_ secret: Data, account: String) throws {
      if locked.withLock({ $0 }) { throw CocoaError(.fileWriteNoPermission) }
      try storage.write(secret, account: account)
    }
    func add(_ secret: Data, account: String) throws -> Data { try storage.add(secret, account: account) }
    func delete(account: String) throws {
      if locked.withLock({ $0 }) { throw CocoaError(.fileWriteNoPermission) }
      try storage.delete(account: account)
    }

    func cache(_ f: Fixture) -> RelayCredentials {
      RelayCredentials(
        vault: .init(secrets: self, item: "test", defaults: { [suite] in UserDefaults(suiteName: suite)! }),
        binding: .init(instance: f.login.service.instance, account: "a", refresh: "fixture"),
        readClock: { [self] in instant.withLock { $0 } })
    }
  }

  @Test func unavailableRelayItemIsRetriedAfterUnlock() async throws {
    let f = Fixture()
    let store = Intermittent()
    let first = store.cache(f)
    first.accept(try await f.answer("kr1.kept"), main: f.main, now: f.now, revision: first.revision)
    store.locked.withLock { $0 = true }
    try await waitFor { !first.restoring }
    let before = store.reads.withLock { $0 }
    let cache = store.cache(f)
    #expect(cache.current(main: f.main, now: f.now) == nil)
    try await waitFor { store.reads.withLock { $0 } > before }
    for _ in 0..<10 { #expect(cache.current(main: f.main, now: f.now) == nil) }
    #expect(store.reads.withLock { $0 } == before + 1)
    #expect(try store.storage.read(account: "test") != nil)
    try await waitFor { !cache.restoring }
    store.instant.withLock { $0 += .seconds(4) }
    #expect(cache.current(main: f.main, now: f.now) == nil)
    #expect(store.reads.withLock { $0 } == before + 1)
    store.instant.withLock { $0 += .seconds(1) }
    store.locked.withLock { $0 = false }
    try await waitFor(within: .seconds(1)) { cache.current(main: f.main, now: f.now)?.token == "kr1.kept" }
    #expect(store.reads.withLock { $0 } == before + 2)
  }

  @Test func aSlowReadDoesNotBlockTheFirstLookupOrReplaceANewerGrant() async throws {
    let f = Fixture()
    let store = Intermittent()
    let first = store.cache(f)
    first.accept(try await f.answer("kr1.kept"), main: f.main, now: f.now, revision: first.revision)
    try await waitFor { !first.restoring }
    let before = store.reads.withLock { $0 }
    store.paused.withLock { $0 = true }
    defer { store.gate.signal() }
    let returned = Mutex(false)
    let cache = store.cache(f)
    let lookup = Task.detached {
      _ = cache.current(main: f.main, now: f.now)
      returned.withLock { $0 = true }
    }
    try await waitFor { store.reads.withLock { $0 } > before }
    try await waitFor(within: .seconds(1)) { returned.withLock { $0 } }
    cache.accept(try await f.answer("kr1.new"), main: f.main, now: f.now, revision: cache.revision)
    store.gate.signal()
    await lookup.value
    try await waitFor { !cache.restoring }
    #expect(cache.current(main: f.main, now: f.now)?.token == "kr1.new")
  }

  @Test(arguments: [-7200, -180, 180, 7200])
  func clockOffsetNeverMovesTheServerDeadlines(offset: Int) async throws {
    let f = Fixture()
    f.clock.withLock { $0 += TimeInterval(offset) }
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    let short = JSONValue.int(1_763_203_600_000)
    let grant = try await f.answer("kr1.server", nodeValid: short, dated: true)
    cache.accept(grant, main: f.main, now: f.now, revision: cache.revision)
    f.available.withLock { $0 = false }
    let restored = try await f.restored()
    let service = f.service(restored)
    let saved = restored.pairingAccount.grants
    #expect(await service.token(refused: nil) == grant.token)
    #expect(f.calls.withLock { $0 } == 0)
    f.advance(2999)
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens["hk-1"] != nil)
    #expect(await service.token(refused: nil) == grant.token)
    #expect(f.calls.withLock { $0 } == 0)
    f.advance(1)
    #expect(await service.token(refused: nil) == grant.token)
    try await waitFor(within: .seconds(1)) { f.calls.withLock { $0 } == 1 }
    f.advance(599)
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens["hk-1"] != nil)
    f.advance(1)
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens["hk-1"] == nil)
    #expect(await service.token(refused: nil) == grant.token)
    f.advance(39_600)
    #expect(await service.token(refused: nil) == nil)
  }

  @Test func relayClockSurvivesChangesToWallTimeAndSleep() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    #expect(await service.token(refused: nil) == "kr1.1")
    f.available.withLock { $0 = false }
    for change: TimeInterval in [-60, -7200, 86_400] {
      f.clock.withLock { $0 += change }
      #expect(await service.token(refused: nil) == "kr1.1")
      #expect(f.calls.withLock { $0 } == 1)
    }
    f.uptime.withLock { $0 += 10_800 }
    let reopened = try await f.restored()
    let cached = try #require(reopened.pairingAccount.grants.current(main: f.main, now: f.now))
    #expect(cached.nodeTokens["sh-1"] == nil)
    #expect(cached.nodeTokens["hk-1"] != nil)
    f.uptime.withLock { $0 += 32_400 }
    #expect(reopened.pairingAccount.grants.current(main: f.main, now: f.now) == nil)
  }

  @Test(arguments: [false, true])
  func relayClockAfterRebootUsesTheWallDeltaAndAsksOnce(rollback: Bool) async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    #expect(await service.token(refused: nil) == "kr1.1")
    f.available.withLock { $0 = false }
    if rollback {
      f.uptime.withLock { $0 = 10 }
      f.clock.withLock { $0 -= 7200 }
    } else {
      f.boot.withLock { $0 = UUID() }
      f.clock.withLock { $0 += 300 }
    }
    let restored = try await f.restored()
    let next = f.service(restored)
    #expect(await next.token(refused: nil) == "kr1.1")
    try await waitFor(within: .seconds(1)) { f.calls.withLock { $0 } == 2 }
    #expect(await next.token(refused: nil) == "kr1.1")
    #expect(f.calls.withLock { $0 } == 2)
    f.clock.withLock { $0 += 60_000 }
    #expect(await next.token(refused: nil) == nil)
  }

  @Test func declinedGrantCannotReturnAfterAKeychainWriteFailure() async throws {
    for node in [false, true] {
      let store = Intermittent()
      let f = Fixture()
      let cache = store.cache(f)
      let value = try await f.answer("kr1.unique-\(UUID())")
      cache.accept(value, main: f.main, now: f.now, revision: cache.revision)
      store.locked.withLock { $0 = true }
      let refused = node ? value.nodeTokens["hk-1"]!.token : value.token
      #expect(cache.refuse(refused, main: f.main, now: f.now))
      #expect(try store.storage.read(account: "test") != nil)
      let markers = try #require(UserDefaults(suiteName: store.suite)?.persistentDomain(forName: store.suite))
      let data = try PropertyListSerialization.data(fromPropertyList: markers, format: .xml, options: 0)
      #expect(data.range(of: Data(refused.utf8)) == nil)
      store.locked.withLock { $0 = false }
      let again = store.cache(f)
      try await waitFor { !again.restoring }
      try await waitFor(within: .seconds(1)) { again.current(main: f.main, now: f.now)?.nodeTokens["sh-1"] != nil }
      let kept = try #require(again.current(main: f.main, now: f.now))
      #expect(kept.token == (node ? value.token : ""))
      #expect((kept.nodeTokens["hk-1"] == nil) == node)
      let saved = try #require(try store.storage.read(account: "test"))
      #expect(!String(decoding: saved, as: UTF8.self).contains("\"\(refused)\""))
      #expect(UserDefaults(suiteName: store.suite)?.persistentDomain(forName: store.suite)?.isEmpty != false)
    }
  }

  @Test func lateRejectionCannotInvalidateTheReplacementOrAllowAReplay() async throws {
    let f = Fixture()
    for node in [false, true] {
      let cache = RelayCredentials()
      let old = try await f.answer("kr1.old")
      let fresh = try await f.answer("kr1.fresh")
      cache.accept(old, main: f.main, now: f.now, revision: cache.revision)
      cache.accept(fresh, main: f.main, now: f.now, revision: cache.revision)
      let refused = node ? old.nodeTokens["hk-1"]!.token : old.token
      #expect(!cache.refuse(refused, main: f.main, now: f.now))
      #expect(cache.current(main: f.main, now: f.now) == fresh)
      cache.accept(old, main: f.main, now: f.now, revision: cache.revision)
      let kept = try #require(cache.current(main: f.main, now: f.now))
      #expect(kept.token != refused)
      #expect(kept.nodeTokens["hk-1"]?.token != refused)
    }
  }

  @Test func declinedGrantWithNoOtherRouteStaysGoneWhenDeletionFails() async throws {
    let store = Intermittent()
    let f = Fixture()
    let cache = store.cache(f)
    var grant = try await f.answer("kr1.last")
    grant.nodeTokens = [:]
    cache.accept(grant, main: f.main, now: f.now, revision: cache.revision)
    store.locked.withLock { $0 = true }
    #expect(cache.refuse(grant.token, main: f.main, now: f.now))
    #expect(try store.storage.read(account: "test") != nil)
    store.locked.withLock { $0 = false }
    let reopened = store.cache(f)
    try await waitFor { !reopened.restoring }
    #expect(reopened.current(main: f.main, now: f.now) == nil)
    #expect(try store.storage.read(account: "test") == nil)
  }

  @Test func emptyNodeListPreservesOnlyThePreviousLiveRoutes() async throws {
    let f = Fixture()
    let cache = RelayCredentials(uptime: f.readTick)
    let original = try await f.answer("kr1.original")
    cache.accept(original, main: f.main, now: f.now, revision: cache.revision)
    var next = try await f.answer("kr1.empty")
    next.nodeTokens = [:]
    next.emptyNodeList = true
    cache.accept(next, main: f.main, now: f.now, revision: cache.revision)
    #expect(cache.current(main: f.main, now: f.now)?.nodeTokens == original.nodeTokens)
    next = try await f.answer("kr1.partial")
    next.nodeTokens["sh-1"] = nil
    cache.accept(next, main: f.main, now: f.now, revision: cache.revision)
    #expect(cache.current(main: f.main, now: f.now)?.nodeTokens == next.nodeTokens)
  }

  @Test func emptyNodeResponseCannotResetTheOldNodesReceipt() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    cache.accept(try await f.answer("kr1.first"), main: f.main, now: f.now, revision: cache.revision)
    f.advance(3500)
    f.clock.withLock { $0 += 7200 }
    let newer = RelayToken(token: "kr1.new", expiresAt: f.now + 3600, validUntil: f.now + 43200)
    cache.accept(newer, main: f.main, now: f.now, revision: cache.revision)
    let reopened = try await f.restored()
    let saved = reopened.pairingAccount.grants
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens["sh-1"] != nil)
    f.advance(100)
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens["sh-1"] == nil)
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens["hk-1"] != nil)
    f.advance(39_600)
    #expect(saved.current(main: f.main, now: f.now)?.nodeTokens.isEmpty == true)
    #expect(saved.current(main: f.main, now: f.now)?.token == "kr1.new")
  }

  @Test func blockedRenewalBacksOffWhileTheGrantIsUsable() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    #expect(await service.token(refused: nil) == "kr1.1")
    f.advance(3000)
    f.canExchange.withLock { $0 = false }
    func dial(_ expected: Int) async {
      #expect(await service.token(refused: nil) == "kr1.1")
      _ = await service.exchanging?.value
      #expect(f.calls.withLock { $0 } == expected)
    }
    await dial(2)
    var calls = 2
    for delay: TimeInterval in [60, 120, 240, 480, 600, 600] {
      f.advance(delay - 1)
      await dial(calls)
      f.advance(1)
      calls += 1
      await dial(calls)
    }
    await service.networkChanged()
    _ = await service.exchanging?.value
    await dial(calls + 1)
    f.advance(43_200)
    for n in 2...3 {
      #expect(await service.token(refused: nil) == "access")
      #expect(f.calls.withLock { $0 } == calls + n)
    }
  }

  @Test func blockedRenewalHonorsRetryAfterAndAnExplicitRefresh() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    try await f.loadList(service)
    let before = f.calls.withLock { $0 }
    f.advance(3000)
    f.retryAfter.withLock { $0 = 240 }
    #expect(await service.token(refused: nil) == "kr1.1")
    _ = await service.exchanging?.value
    f.advance(239)
    #expect(await service.token(refused: nil) == "kr1.1")
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == before + 1)
    f.advance(1)
    f.retryAfter.withLock { $0 = nil }
    f.canExchange.withLock { $0 = false }
    #expect(await service.token(refused: nil) == "kr1.1")
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == before + 2)
    f.canExchange.withLock { $0 = true }
    await service.setForeground(true)
    await service.measureAll()
    _ = await service.exchanging?.value
    await service.setForeground(false)
    #expect(f.calls.withLock { $0 } == before + 3)
    #expect(await service.token(refused: nil) != "kr1.1")
  }

  @Test func featureDiscoveryIsNotARefusalOfTheStoredGrant() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    let value = try await f.answer("kr1.held")
    cache.accept(value, main: f.main, now: f.now, revision: cache.revision)
    f.advertisesTokens.withLock { $0 = false }
    let service = f.service(account)
    try await f.loadList(service)
    #expect(await service.token(refused: nil) == "access")
    #expect(cache.current(main: f.main, now: f.now)?.token == value.token)
  }

  @Test func blockedRenewalStartsBeforeTheFirstNodeExpires() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    var value = try await f.answer("kr1.held")
    value.nodeTokens["hk-1"]?.expiresAt = f.now + 900
    cache.accept(value, main: f.main, now: f.now, revision: cache.revision)
    let service = f.service(account)
    f.advance(299)
    #expect(await service.token(refused: nil) == value.token)
    #expect(f.calls.withLock { $0 } == 0)
    f.advance(1)
    #expect(await service.token(refused: nil) == value.token)
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == 1)
  }

  @Test func lateRejectionAlsoCoversAnOlderItemLeftBehindByAFailedWrite() async throws {
    for node in [false, true] {
      let store = Intermittent()
      let f = Fixture()
      let cache = store.cache(f)
      let first = try await f.answer("kr1.first")
      let second = try await f.answer("kr1.second")
      cache.accept(first, main: f.main, now: f.now, revision: cache.revision)
      store.locked.withLock { $0 = true }
      cache.accept(second, main: f.main, now: f.now, revision: cache.revision)
      let refused = node ? first.nodeTokens["hk-1"]!.token : first.token
      #expect(!cache.refuse(refused, main: f.main, now: f.now))
      #expect(cache.current(main: f.main, now: f.now) == second)
      store.locked.withLock { $0 = false }
      let restored = store.cache(f)
      try await waitFor { !restored.restoring }
      let held = try #require(restored.current(main: f.main, now: f.now))
      #expect(held.token != refused)
      #expect(held.nodeTokens["hk-1"]?.token != refused)
      #expect(held.nodeTokens["sh-1"] == first.nodeTokens["sh-1"])
    }
  }

  @Test func aLegacyGrantWithNoAccessCannotBypassTheLastThirtySeconds() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    let legacy = RelayToken(token: "kr1.old", expiresAt: f.now + 29, nodeTokens: nodeTokens(["hk-1"], at: f.now))
    cache.accept(legacy, main: f.main, now: f.now, revision: cache.revision)
    f.available.withLock { $0 = false }
    let service = f.service(account)
    #expect(await service.token(refused: nil) == nil)
    #expect(await service.mainIfNeeded(for: [RelayEndpoint(origin: f.main)]) == nil)
    #expect(await service.discoveryCredentials().0 == nil)
  }

  @Test(arguments: [false, true])
  func emptyNodeListCanArriveBeforeTheKeychainIsReadable(refused: Bool) async throws {
    let store = Intermittent()
    let f = Fixture()
    let first = store.cache(f)
    let value = try await f.answer("kr1.first")
    first.accept(value, main: f.main, now: f.now, revision: first.revision)
    try await waitFor { !first.restoring }
    store.paused.withLock { $0 = true }
    defer { store.gate.signal() }
    let before = store.reads.withLock { $0 }
    let cache = store.cache(f)
    try await waitFor { store.reads.withLock { $0 } > before }
    var newMain = try await f.answer("kr1.new")
    newMain.nodeTokens = [:]
    newMain.emptyNodeList = true
    cache.accept(newMain, main: f.main, now: f.now, revision: cache.revision)
    #expect(cache.current(main: f.main, now: f.now)?.token == newMain.token)
    if refused {
      #expect(cache.refuse(newMain.token, main: f.main, now: f.now))
      #expect(cache.current(main: f.main, now: f.now) == nil)
    }
    store.paused.withLock { $0 = false }
    store.gate.signal()
    try await waitFor { !cache.restoring }
    let reopened = store.cache(f)
    try await waitFor { !reopened.restoring }
    for item in [cache, reopened] {
      let result = try #require(item.current(main: f.main, now: f.now))
      #expect(result.token == (refused ? "" : newMain.token))
      #expect(result.nodeTokens == value.nodeTokens)
    }
  }

  @Test func declinedGrantInAnExchangeDoesNotInvalidateOtherNewNodes() async throws {
    let f = Fixture()
    let cache = RelayCredentials()
    let old = try await f.answer("kr1.rejected")
    let fresh = try await f.answer("kr1.other")
    cache.accept(old, main: f.main, now: f.now, revision: cache.revision)
    #expect(cache.refuse(old.token, main: f.main, now: f.now))
    var mixed = fresh
    mixed.token = old.token
    cache.accept(mixed, main: f.main, now: f.now, revision: cache.revision)
    let held = try #require(cache.current(main: f.main, now: f.now))
    #expect(held.token.isEmpty)
    #expect(held.nodeTokens == fresh.nodeTokens)
  }

  @Test func aRestoredGrantReleasesTheFirstDialWhileTheNetworkIsStillBusy() async throws {
    let f = Fixture()
    let first = f.service(await f.signedIn())
    #expect(await first.token(refused: nil) == "kr1.1")
    let store = Intermittent()
    let items = f.secrets.secrets.withLock { $0 }
    store.storage.secrets.withLock { $0 = items }
    store.paused.withLock { $0 = true }
    f.blocked.shut()
    defer {
      store.gate.signal()
      f.blocked.open()
    }
    let service = f.service(f.account(store))
    let reply = Mutex<String?>(nil)
    let request = Task {
      let answer = await service.token(refused: nil)
      reply.withLock { $0 = answer }
    }
    try await waitFor { f.blocked.held == 1 }
    store.gate.signal()
    try await waitFor(within: .seconds(1)) { reply.withLock { $0 } == "kr1.1" }
    f.blocked.open()
    await request.value
  }

  @Test func blockedRenewalIsSharedAcrossDifferentNodeRefusals() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    #expect(await service.token(refused: nil) == "kr1.1")
    f.canExchange.withLock { $0 = false }
    await service.refuse(nodeToken("hk-1", "kr1.1"))
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == 2)
    await service.refuse(nodeToken("sh-1"))
    _ = await service.exchanging?.value
    #expect(f.calls.withLock { $0 } == 2)
    #expect(await service.token(refused: nil) == "kr1.1")
  }

  @Test func aSlowRenewalDoesNotBlockANearbyNodeAfterTheFirstHour() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    try await f.loadList(service)
    #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.1"))
    f.advance(3700)
    f.blocked.shut()
    defer { f.blocked.open() }
    let reply = Mutex<String?>(nil)
    let ask = Task {
      let value = await service.token(refused: nil)
      reply.withLock { $0 = value }
    }
    try await waitFor { f.blocked.held == 1 }
    #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.1"))
    try await waitFor { reply.withLock { $0 == "kr1.1" } }
    let relays = FakeRelays()
    let setup = await Setup(addresses: [])
    let id = Relay.hostId(publicKey: setup.host.key.publicKey)
    relays.online(id, host: setup.host)
    let result = try await Relay.dial(
      relays: [f.node], id: id, token: { await service.token(refused: nil) },
      timeout: .seconds(2), regions: service, open: relays.open)
    guard case .joined(let socket, let origin) = result else { Issue.record("Expected the nearby node"); return }
    defer { socket.close() }
    #expect(origin == f.node.origin)
    #expect(relays.connects.first?.token == nodeToken("hk-1", "kr1.1"))
    f.blocked.open()
    await ask.value
    try await waitFor { await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.2") }
    #expect(await service.token(refused: nil) == "kr1.2")
    #expect(relays.connects.count == 1)
  }

  @Test func aRestartCanDialWithoutReachingTheAccountService() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let first = f.service(account)
    #expect(await first.token(refused: nil) == "kr1.1")
    await first.setActive(false)
    f.available.withLock { $0 = false }
    f.advance(3700)
    let restarted = f.service(try await f.restored())
    #expect(await restarted.token(refused: nil) == "kr1.1")
    f.advance(43_200 - 3700)
    #expect(await restarted.token(refused: nil) == nil)
  }

  @Test func aRestartCanJoinThroughANodeThatOutlivesTheMainGrant() async throws {
    let f = Fixture()
    let original = await f.signedIn()
    let cache = original.pairingAccount.grants
    cache.accept(try await f.answer("kr1.short", valid: .null), main: f.main, now: f.now, revision: cache.revision)
    f.available.withLock { $0 = false }
    f.advance(3700)
    let service = f.service(try await f.restored())
    try await f.loadList(service)
    #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.short"))
    let (main, endpoints) = await service.discoveryCredentials()
    #expect(main == nil)
    #expect(!endpoints.contains { $0.origin == f.main })
    #expect(endpoints.contains { $0.origin == f.node.origin && $0.token == nodeToken("hk-1", "kr1.short") })
    let relays = FakeRelays()
    let setup = await Setup(addresses: [])
    let id = Relay.hostId(publicKey: setup.host.key.publicKey)
    relays.online(id, host: setup.host)
    let result = try await Relay.dial(
      relays: [f.node], id: id, token: { await service.token(refused: nil) },
      timeout: .seconds(2), regions: service, open: relays.open)
    guard case .joined(let socket, _) = result else { Issue.record("The node is still authorized"); return }
    socket.close()
    #expect(relays.connects.first?.token == nodeToken("hk-1", "kr1.short"))
    f.advance(43_200)
    #expect(await service.credential(for: f.node, offered: nil, owner: service.relayOwner) == nil)
  }

  @Test func aLongLivedNodeNeedNotWaitInTheLastSecondsOfAShortMainGrant() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    cache.accept(try await f.answer("kr1.short", valid: .null), main: f.main, now: f.now, revision: cache.revision)
    let service = f.service(account)
    f.advance(3580)
    f.blocked.shut()
    defer { f.blocked.open() }
    let reply = Mutex<String?>(nil)
    let ask = Task {
      let value = await service.token(refused: nil)
      reply.withLock { $0 = value }
    }
    try await waitFor { f.blocked.held == 1 }
    try await waitFor { reply.withLock { $0 == "kr1.short" } }
    f.blocked.open()
    await ask.value
  }

  @Test func anUnlistedNodeCannotBlockAccessToALegacyMainRelay() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let cache = account.pairingAccount.grants
    cache.accept(try await f.answer("kr1.short", valid: .null), main: f.main, now: f.now, revision: cache.revision)
    let service = f.service(account)
    f.advance(3700)
    f.canExchange.withLock { $0 = false }
    let endpoint = RelayEndpoint(origin: f.main)
    #expect(await service.mainIfNeeded(for: [endpoint]) == "access")
    let (token, routes) = await service.discoveryCredentials()
    #expect(token == "access")
    #expect(routes.map(\.origin) == [f.main])
    #expect(await service.credential(for: f.node, offered: token, owner: service.relayOwner) == nil)
  }

  @Test func aClockChangeCannotBringBackAnExpiredGrant() async throws {
    let f = Fixture()
    let service = f.service(await f.signedIn())
    #expect(await service.token(refused: nil) == "kr1.1")
    f.available.withLock { $0 = false }
    f.advance(43_200)
    #expect(await service.token(refused: nil) == nil)
    f.clock.withLock { $0 -= 7200 }
    #expect(await service.token(refused: nil) == nil)
    f.clock.withLock { $0 += 7200 }
    #expect(await service.token(refused: nil) == nil)
    let restored = try await f.restored()
    #expect(await f.service(restored).token(refused: nil) == nil)
  }

  @Test func unavailableSecureStorageStillAllowsInMemoryRenewal() async throws {
    let f = Fixture()
    let cache = RelayCredentials(
      vault: .init(secrets: Unavailable(), item: "test", defaults: f.defaults),
      binding: .init(instance: f.login.service.instance, account: "a", refresh: "test"), uptime: f.readTick)
    #expect(cache.current(main: f.main, now: f.now) == nil)
    let first = try await f.answer("kr1.first")
    cache.accept(first, main: f.main, now: f.now, revision: cache.revision)
    f.advance(3700)
    let held = try #require(cache.current(main: f.main, now: f.now))
    #expect(held.token == first.token)
    #expect(held.nodeTokens["sh-1"] == nil)
    #expect(held.nodeTokens["hk-1"] != nil)
    cache.clear()
    #expect(cache.current(main: f.main, now: f.now) == nil)
  }

  @Test func discoveryRemembersANodeRefusalEvenWhenTheMainRelayAnswers() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    try await f.loadList(service)
    #expect(await service.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.1"))
    f.available.withLock { $0 = false }
    let endpoints = await service.authorized([f.node, RelayEndpoint(origin: f.main)])
    let result = await Discovery.accountHosts(
      endpoints: endpoints, token: "kr1.1", paired: [], regions: service,
      fetch: { endpoint, _, credential in
        if endpoint.origin == f.main {
          #expect(credential == "kr1.1")
          return (200, Data(#"{"hosts":[]}"#.utf8))
        }
        #expect(credential == nodeToken("hk-1", "kr1.1"))
        return (401, Data())
      })
    #expect(result == .listed([]))
    let reopened = try await f.restored()
    let kept = try #require(reopened.pairingAccount.grants.current(main: f.main, now: f.now))
    #expect(kept.token == "kr1.1")
    #expect(kept.nodeTokens["hk-1"] == nil)
  }

  @Test func signOutAndReplacementDropTheGrantAndAnyLateRenewal() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    #expect(await service.token(refused: nil) == "kr1.1")
    #expect(f.secrets.secrets.withLock { $0.keys.contains("kettu-account.relay-v1") })
    f.advance(3100)
    f.blocked.shut()
    defer { f.blocked.open() }
    #expect(await service.token(refused: nil) == "kr1.1")
    try await waitFor { f.blocked.held == 1 }
    await account.signOut()
    #expect(!f.secrets.secrets.withLock { $0.keys.contains("kettu-account.relay-v1") })
    f.login.state.withLock { $0.id = "account-b" }
    _ = await account.signIn { f.login.approve($0) }
    f.blocked.open()
    #expect(await service.token(refused: nil) == "kr1.3")
    f.available.withLock { $0 = false }
    let restored = try await f.restored()
    #expect(await f.service(restored).token(refused: nil) == "kr1.3")
  }

  @Test func aRefusedMainCannotReturnAfterARestartOrAnOverlappingExchange() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    #expect(await service.token(refused: nil) == "kr1.1")
    f.advance(3100)
    f.blocked.shut()
    defer { f.blocked.open() }
    #expect(await service.token(refused: nil) == "kr1.1")
    try await waitFor { f.blocked.held == 1 }
    f.available.withLock { $0 = false }
    await service.refuse("kr1.1")
    #expect(await service.token(refused: nil) == nil)
    #expect(f.blocked.held == 1)
    let restored = try await f.restored()
    let kept = try #require(restored.pairingAccount.grants.current(main: f.main, now: f.now))
    #expect(kept.token.isEmpty)
    #expect(kept.nodeTokens["hk-1"] != nil)
    let offline = Fixture()
    offline.available.withLock { $0 = false }
    #expect(await offline.service(restored).token(refused: nil) == nil)
    f.available.withLock { $0 = true }
    f.blocked.open()
    try await waitFor { await service.token(refused: nil) == "kr1.2" }
    #expect(f.calls.withLock { $0 } == 2)
    #expect(account.pairingAccount.grants.wasRefused("kr1.1"))
    let reopened = try await f.restored()
    #expect(reopened.pairingAccount.grants.current(main: f.main, now: f.now)?.token == "kr1.2")
  }

  @Test func aStoredGrantBelongsToOneLoginAndOneMainRelay() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    #expect(await service.token(refused: nil) == "kr1.1")
    f.available.withLock { $0 = false }
    let other = f.service(try await f.restored(), main: "https://other.example")
    #expect(await other.token(refused: nil) == nil)
    let copy = f.restart()
    let newLogin = Fixture()
    _ = await newLogin.signedIn()
    let different = try #require(try newLogin.secrets.read(account: "kettu-account"))
    try copy.write(different, account: "kettu-account")
    let restored = try await f.restored(copy)
    #expect(await f.service(restored).token(refused: nil) == nil)
    let damaged = f.restart()
    try damaged.write(Data([1]), account: "kettu-account.relay-v1")
    let invalid = try await f.restored(damaged)
    #expect(await f.service(invalid).token(refused: nil) == nil)
  }

  @Test func eachCredentialUsesOnlyItsOwnBoundedDeadline() async throws {
    let f = Fixture()
    let start = Int(f.now.timeIntervalSince1970 * 1000)
    let answer = try await f.answer("kr1.good", valid: .int(start + 86_400_000))
    #expect(answer.expiresAt == f.now + 3600)
    #expect(answer.deadline == f.now + 86_400)
    #expect(answer.nodeTokens["hk-1"]?.deadline == f.now + 43_200)
    #expect(answer.nodeTokens["sh-1"]?.deadline == f.now + 3600)
    for invalid in [JSONValue.null, .bool(true), .string("later"), .int(start + 1000), .int(start + 86_400_001)] {
      let legacy = try await f.answer("kr1.old", valid: invalid, nodeValid: invalid)
      #expect(legacy.deadline == legacy.expiresAt)
      #expect(legacy.nodeTokens["hk-1"]?.deadline == legacy.expiresAt)
    }
    let rd = try await f.answer("kr1.rd", rd: true)
    #expect(rd.deadline == rd.expiresAt)
    #expect(rd.nodeTokens["hk-1"]?.deadline == rd.expiresAt)
  }

  @Test func rotatingTheSignInKeepsTheGrantWithoutStoringAnotherRefreshToken() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let service = f.service(account)
    #expect(await service.token(refused: nil) == "kr1.1")
    let access = try #require(await account.accessToken(refused: nil))
    _ = try #require(await account.accessToken(refused: access))
    let stored = try #require(try AccountStore(store: f.secrets).read()?.refreshToken)
    let data = try #require(try f.secrets.read(account: "kettu-account.relay-v1"))
    #expect(data.range(of: Data(stored.utf8)) == nil)
    f.available.withLock { $0 = false }
    let restored = try await f.restored()
    #expect(await f.service(restored).token(refused: nil) == "kr1.1")
  }

  @Test func aRefusedNodeDisappearsFromOtherDialsAndTheKeychainButItsNeighborsStay() async throws {
    let f = Fixture()
    let account = await f.signedIn()
    let first = f.service(account)
    let concurrent = f.service(account)
    try await f.loadList(first)
    #expect(await first.authorized([f.node]).first?.token == nodeToken("hk-1", "kr1.1"))
    f.available.withLock { $0 = false }
    let relays = FakeRelays()
    relays.set(.refusing(4403), for: f.node.origin)
    let result = try await Relay.dial(
      relays: [f.node], id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", token: { await first.token(refused: nil) },
      timeout: .seconds(2), regions: first, open: relays.open)
    guard case .offline = result else { Issue.record("Expected a refusal from one node"); return }
    #expect(await concurrent.token(refused: nil) == "kr1.1")
    let copy = f.restart()
    let restarted = f.service(try await f.restored(copy))
    #expect(await restarted.token(refused: nil) == "kr1.1")
    let reopened = try await f.restored(copy)
    let grant = try #require(reopened.pairingAccount.grants.current(main: f.main, now: f.now))
    #expect(grant.nodeTokens["hk-1"] == nil)
    #expect(grant.nodeTokens["sh-1"]?.token == nodeToken("sh-1"))
  }

  @Test func aRefusalCannotReviveTheLastNodeOrDeleteItsReplacement() async throws {
    let f = Fixture()
    let cache = RelayCredentials(uptime: f.readTick)
    let short = try await f.answer("kr1.first", valid: .null)
    cache.accept(short, main: f.main, now: f.now, revision: cache.revision)
    let renewal = cache.revision
    f.advance(3601)
    let nodes = try #require(cache.current(main: f.main, now: f.now))
    #expect(nodes.token.isEmpty)
    #expect(nodes.nodeTokens["hk-1"] != nil)
    #expect(nodes.nodeTokens["sh-1"] == nil)
    #expect(cache.current(main: f.main, now: f.now - 5)?.token.isEmpty == true)
    #expect(cache.refuse(nodeToken("hk-1", "kr1.first"), main: f.main, now: f.now))
    #expect(cache.current(main: f.main, now: f.now) == nil)
    let fresh = try await f.answer("kr1.second")
    cache.accept(fresh, main: f.main, now: f.now, revision: renewal)
    #expect(cache.current(main: f.main, now: f.now) == nil)
    cache.accept(fresh, main: f.main, now: f.now, revision: cache.revision)
    #expect(!cache.refuse(nodeToken("hk-1", "kr1.first"), main: f.main, now: f.now))
    #expect(cache.current(main: f.main, now: f.now) == fresh)
  }

  @Test func naturalExpiryDuringRenewalStillAdmitsTheNewAnswer() async throws {
    let f = Fixture()
    let cache = RelayCredentials(uptime: f.readTick)
    cache.accept(try await f.answer("kr1.first"), main: f.main, now: f.now, revision: cache.revision)
    let revision = cache.revision
    f.advance(43_200)
    #expect(cache.current(main: f.main, now: f.now) == nil)
    let fresh = try await f.answer("kr1.second")
    cache.accept(fresh, main: f.main, now: f.now, revision: revision)
    #expect(cache.current(main: f.main, now: f.now) == fresh)
  }

  @Test func nodeCredentialsCannotBeReassignedToMainOrAnotherNode() async throws {
    let f = Fixture()
    await #expect(throws: AccountServiceError.self) { try await f.answer(nodeToken("hk-1")) }
    var answer = try await f.answer("kr1.first")
    answer.nodeTokens["hk-1"] = answer.nodeTokens["sh-1"]
    let cache = RelayCredentials(uptime: f.readTick)
    cache.accept(answer, main: f.main, now: f.now, revision: cache.revision)
    let held = try #require(cache.current(main: f.main, now: f.now))
    #expect(held.nodeTokens["hk-1"] == nil)
    #expect(held.nodeTokens["sh-1"]?.token == nodeToken("sh-1"))
  }
}
