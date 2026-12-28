import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A token as the account service makes one for node `id`, its signature aside.
func nodeToken(_ id: String, _ mark: String = "") -> String {
  "kr2.\(Data(#"{"n":"\#(id)","x":"\#(mark)"}"#.utf8).base64URL).sig"
}

func nodeTokens(_ ids: [String], at now: Date = Date()) -> [String: RelayToken.NodeToken] {
  Dictionary(
    uniqueKeysWithValues: ids.map { ($0, .init(token: nodeToken($0), expiresAt: now.addingTimeInterval(3600))) })
}

/// The parts clients check of the relay's own `testdata/vectors.json`.
private struct NodeVectors: Decodable {
  struct Key: Decodable {
    var id: String
    var publicKey: String
  }
  struct Case: Decodable, CustomTestStringConvertible {
    var name: String
    var list: String
    var newestSerial: Int
    var signed: JSONValue
    var expect: String
    var regions: [String]?
    var testDescription: String { name }
  }
  struct Lists: Decodable {
    var main: String
    var response: JSONValue
    var cases: [Case]
  }
  struct Token: Decodable {
    var name: String
    var token: String
  }
  var key: Key
  var lists: Lists
  var tokens: [Token]

  static let file = try! JSONDecoder().decode(NodeVectors.self, from: resource("node-vectors"))
  var keys: [String: String] { [key.id: key.publicKey] }
  func signed(_ name: String) -> JSONValue { lists.cases.first { $0.name == name }!.signed }
}

/// The main relay and the account service, answering with the vectors' lists.
private final class FakeCloud: Sendable {
  let signer = Curve25519.Signing.PrivateKey()
  var keys: [String: String] {
    NodeVectors.file.keys.merging(["test": signer.publicKey.rawRepresentation.base64URL]) { a, _ in a }
  }

  func sponsors(pro: Bool, otherPool: String) throws -> JSONValue {
    func entry(_ id: String, _ host: String, _ pool: String) -> JSONValue {
      var fields: [String: JSONValue] = [
        "id": .string(id), "name": .string(id), "url": .string("https://\(host):24443"),
        "pin": .string(Data(repeating: 1, count: 32).base64URL), "state": "active",
        "operator": "sponsor", "pool": .string(pool),
      ]
      if pro { fields["pro"] = true }
      return .object(fields)
    }
    let body: JSONValue = [
      "v": 1, "serial": 1_797_500_007, "issuedAt": 1_797_500_007_000,
      "regions": [entry("s-1a2b3c4d", "192.0.2.1", otherPool), entry("s-5e6f7a8b", "192.0.2.2", "premium")],
    ]
    let payload = try JSONEncoder().encode(body).base64URL
    let signature = try signer.signature(for: Data((RelayRegions.sponsorContext + payload).utf8)).base64URL
    return SignedRegionList(key: "test", payload: payload, signature: signature).json
  }

  struct State {
    var answer = NodeVectors.file.lists.response
    var nodes = ["gz-1", "jp-1", "s-1a2b3c4d", "s-5e6f7a8b"]
    var exchanges = 0
    var etags: [String?] = []
    var authorizations: [String: [String?]] = [:]
    var pings: [String: Int] = [:]
    var down: Set<String> = []
  }
  let state = Mutex(State())
  let clock = Mutex(Date(timeIntervalSince1970: 1_797_500_100))
  let main = NodeVectors.file.lists.main

  func service(officialOnly: Bool = false, file: URL? = nil) -> RelayRegionService {
    RelayRegionService(
      main: main, keys: keys, file: file,
      accessToken: { _ in "access" },
      exchange: { [self] in
        let now = clock.withLock { $0 }
        return state.withLock { state in
          state.exchanges += 1
          return RelayToken(
            token: "kr1.\(state.exchanges)", expiresAt: now.addingTimeInterval(3600),
            nodeTokens: nodeTokens(state.nodes, at: now))
        }
      },
      fetch: { [self] request in
        let url = request.url!
        let ok = { HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["ETag": "\"1\""])! }
        if url.path() == Relay.infoPath {
          return (Data(#"{"relay":"kettu","protocol":1,"features":["regions","relay-tokens"]}"#.utf8), ok())
        }
        guard url.path() == Relay.regionsPath else { throw URLError(.badURL) }
        let answer = state.withLock { state in
          state.etags.append(request.value(forHTTPHeaderField: "If-None-Match"))
          state.authorizations["\(url.scheme!)://\(url.host()!)", default: []]
            .append(request.value(forHTTPHeaderField: "Authorization"))
          return state.answer
        }
        return (try JSONEncoder().encode(answer), ok())
      },
      ping: { [self] endpoint in
        state.withLock { $0.down.contains(endpoint.origin) ? nil : $0.pings[endpoint.origin] ?? 50 }
      },
      now: { [self] in clock.withLock { $0 } })
  }

  func running(officialOnly: Bool = false, file: URL? = nil) async throws -> RelayRegionService {
    let service = service(officialOnly: officialOnly, file: file)
    await service.setActive(true)
    await service.setForeground(true)
    _ = await service.token(refused: nil)
    await service.measureAll()
    try await waitFor { await service.snapshot.serial != nil }
    return service
  }
}

/// A relay that joins, or refuses with a code, a while after it is asked.
private final class AnsweringSocket: RelaySocket {
  private let after: Duration
  private let code: Int?

  init(after: Duration, refusing code: Int?) {
    self.after = after
    self.code = code
  }

  func open() async throws {}
  func send(_ message: RelaySocketMessage) {}
  func receive() async throws -> RelaySocketMessage {
    try await Task.sleep(for: after)
    if let code { throw RelaySocketClosed(code: code) }
    return .text(#"{"type":"joined"}"#)
  }
  func close() {}
  func drained(below limit: Int) async {}
}

private let host = "host-1"
private func hostRelay(_ main: String) -> HostRelay { HostRelay(id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", urls: [main]) }

@Suite struct YuyuNodes {
  private var file: NodeVectors { .file }

  @Test(arguments: NodeVectors.file.lists.cases)
  fileprivate func list(_ entry: NodeVectors.Case) throws {
    let sponsors = entry.list == "sponsors"
    let list = SignedRegionList(json: entry.signed).flatMap {
      RelayRegions.verify($0, main: file.lists.main, keys: file.keys, sponsors: sponsors)
    }
    if entry.expect == "refused" {
      #expect(list == nil)
      return
    }
    let verified = try #require(list)
    #expect((verified.serial >= entry.newestSerial) == (entry.expect == "ok"))
    guard entry.expect == "ok" else { return }
    #expect(verified.regions.map(\.id) == entry.regions ?? [])
    #expect(verified.regions.allSatisfy { $0.isSponsor == sponsors })
  }

  @Test func takesATokenForTheNodeItNamesAlone() {
    let token = { (name: String) in JSONValue.string(file.tokens.first { $0.name == name }!.token) }
    let own = token("kr2 at its sponsor node")
    let parsed = RelayToken.nodeTokens([
      "s-1a2b3c4d": ["token": own, "expiresAt": 1000],
      "s-5e6f7a8b": ["token": own, "expiresAt": 1000],
      "jp-1": ["token": token("kr1 at an official node"), "expiresAt": 1000],
      "gz-1": ["token": token("kr2 naming no node"), "expiresAt": 1000],
      "hk-1": ["token": own],
    ])
    #expect(parsed.keys.sorted() == ["s-1a2b3c4d"])
    #expect(parsed["s-1a2b3c4d"]?.expiresAt == Date(timeIntervalSince1970: 1))
  }

  @Test func readsBothListsAndKeepsThemWhenAnAnswerIsBad() async throws {
    let cloud = FakeCloud()
    let url = FileManager.default.temporaryDirectory.appending(path: "yuyu-nodes-\(UUID()).json")
    let service = try await cloud.running(file: url)
    let ids = { @Sendable (service: RelayRegionService) in Set(await service.snapshot.regions.map(\.id)) }
    let all: Set = ["gz-1", "jp-1", "main", "s-1a2b3c4d", "s-5e6f7a8b"]
    let held = await ids(service)
    #expect(held.isSuperset(of: ["main", "s-1a2b3c4d"]) && held.isSubset(of: all))
    #expect(await cloud.service(file: url).snapshot.regions.map(\.id).contains("s-1a2b3c4d"))

    // A bad sponsors' list costs neither what is held of it nor the official list beside it, and
    // that answer is read whole again.
    let read = { (body: JSONValue) in
      cloud.state.withLock { $0.answer = body }
      cloud.clock.withLock { $0 += 86_400 }
      let reads = cloud.state.withLock { $0.etags.count }
      await service.setForeground(false)
      await service.setForeground(true)
      try await waitFor { cloud.state.withLock { $0.etags.count } > reads }
    }
    guard case .object(var off) = file.signed("main alone, which turns the nodes off") else { return }
    off["sponsors"] = file.signed("a bit of the sponsors' signature changed")
    try await read(.object(off))
    try await waitFor { await ids(service).filter { !$0.hasPrefix("s-") } == ["main"] }
    #expect(await ids(service).contains("s-1a2b3c4d"))
    guard case .object(var bad) = file.signed("an unknown key id") else { return }
    bad["sponsors"] = file.signed("an empty sponsors' list, which turns the sponsor nodes off")
    try await read(.object(bad))
    try await waitFor { await ids(service) == ["main"] }
    #expect(cloud.state.withLock { $0.etags.last } == .some(nil))

    // Only the main relay hears who asks.
    let asked = cloud.state.withLock { $0.authorizations }
    for (origin, tokens) in asked where origin != cloud.main { #expect(tokens.allSatisfy { $0 == nil }) }
  }

  @Test func givesEachNodeItsOwnTokenAndSkipsOneWithout() async throws {
    let cloud = FakeCloud()
    cloud.state.withLock { $0.nodes = ["jp-1", "s-1a2b3c4d"] }
    let service = try await cloud.running()
    await service.hostRegions(host, message: message("relay.regions", file.lists.response, ["main", "gz-1", "jp-1"]))
    await service.hostSponsors(host, message: sponsorsMessage())
    let endpoints = await service.rankedEndpoints(
      for: host, hostRelay: hostRelay(cloud.main), includeOfficial: true)
    for endpoint in endpoints {
      if endpoint.origin == cloud.main {
        #expect(endpoint.token == nil)
      } else {
        #expect(Relay.nodeOfToken(endpoint.token ?? "") != nil)
      }
    }
    #expect(Set(endpoints.compactMap { Relay.nodeOfToken($0.token ?? "") }) == ["jp-1", "s-1a2b3c4d"])

    // Asked for again at most once a minute, though nodes stay without one.
    try await waitFor { cloud.state.withLock { $0.exchanges } == 2 }
    _ = await service.rankedEndpoints(for: host, hostRelay: hostRelay(cloud.main), includeOfficial: true)
    try await Task.sleep(for: .milliseconds(50))
    #expect(cloud.state.withLock { $0.exchanges } == 2)
  }

  @Test func dialsAColdRegionOnlyWithItsNewNodeToken() async throws {
    let cloud = FakeCloud()
    let service = try await cloud.running()
    await service.setForeground(false)
    let setup = await Setup(addresses: [])
    var known = setup.known
    let relay = hostRelay(cloud.main)
    known.relay = relay
    await service.hostRegions(known.id, message: message("relay.regions", file.lists.response, ["jp-1"]))
    let node = try #require(await service.snapshot.regions.first { $0.id == "jp-1" })
    cloud.clock.withLock { $0 += 7200 }

    let relays = FakeRelays()
    relays.online(relay.id, host: setup.host)
    relays.set(.down, for: cloud.main)
    let access = RemoteChannel.RelayAccess(
      main: cloud.main, token: { await service.token(refused: $0) }, regions: service, open: relays.open)
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { setup.device },
      relay: access, account: { "account-a" }, timing: fastTiming)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(relays.connects.map(\.origin) == [node.origin])
    #expect(relays.connects.map(\.token) == [nodeToken("jp-1")])
    await channel.stop()
  }

  @Test func leavesSponsorNodesOutWhenOnlyOfficialOnesMayBeUsed() async throws {
    let cloud = FakeCloud()
    let service = try await cloud.running()
    await service.hostRegions(host, message: message("relay.regions", file.lists.response, ["main", "jp-1"]))
    await service.hostSponsors(host, message: sponsorsMessage())
    let sponsors = await service.snapshot.sponsorOrigins
    let origins = {
      Set(
        await service.rankedEndpoints(for: host, hostRelay: hostRelay(cloud.main), includeOfficial: true)
          .map(\.origin))
    }
    #expect(await !origins().isDisjoint(with: sponsors))
    // The catalog can arrive before the independent latency measurements finish.
    try await waitFor { await service.preferSponsorMessage() != nil }
    #expect(await service.preferSponsorMessage()?["type"] == "relay.prefer-sponsor")
    // Never where an older host or a discovery would see them.
    #expect(Set(await service.discoveryEndpoints().map(\.origin)).isDisjoint(with: sponsors))

    await service.setOfficialOnly(true)
    #expect(await origins().isDisjoint(with: sponsors))
    #expect(await service.preferSponsorMessage() == nil)
    #expect(await service.isBarred(try #require(sponsors.first)))
    #expect(await service.snapshot.regions.allSatisfy { !$0.isSponsor })
    await service.setOfficialOnly(false)
    #expect(await !origins().isDisjoint(with: sponsors))
  }

  @Test(arguments: ["official-only", "drained"])
  func stopsASponsorTrialBeforeItsNextPing(_ change: String) async throws {
    let cloud = FakeCloud()
    let service = try await cloud.running()
    let setup = await Setup(addresses: [])
    let named = HostRelay(id: Relay.hostId(publicKey: setup.host.key.publicKey), urls: [cloud.main])
    var known = setup.known
    known.relay = named
    known.relayRoutePreference = .auto
    await setup.host.useRelay(named)
    await setup.host.listen(at: [])
    await setup.host.speak(3)
    await setup.host.offer(features: [PathTrial.feature])
    let relays = FakeRelays()
    relays.online(named.id, host: setup.host)
    relays.accept("kr1.1")
    relays.paces.withLock { $0[cloud.main] = (.milliseconds(300), []) }
    let gate = Latch()
    gate.shut()
    defer { gate.open() }
    var timing = fastTiming
    timing.now = relays.usePathClock()
    timing.trialPause = { gap in
      if gap == PathTrial.timedGapMs {
        await gate.pass()
        try Task.checkCancellation()
      } else {
        try await Task.sleep(for: gap)
      }
    }
    let access = RemoteChannel.RelayAccess(
      main: cloud.main, token: { await service.token(refused: $0) }, regions: service, open: relays.open)
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { setup.device },
      relay: access, account: { "account-a" }, timing: timing)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    #expect(try await channel.request("echo", 0) == 0)
    await service.hostRegions(known.id, message: message("relay.regions", file.lists.response, ["main"]))
    await service.hostSponsors(known.id, message: sponsorsMessage())
    let comparing = Task { await channel.comparePaths() }
    try await waitFor { await setup.host.trialPads == [1] }
    let socket = try #require(relays.sockets.last)
    let sponsor = try #require(relays.connects.last?.origin)
    #expect(await service.snapshot.sponsorOrigins.contains(sponsor))
    if change == "official-only" {
      await service.setOfficialOnly(true)
      // Even with the clock stopped, the watch must close the forbidden temporary socket.
      try await waitFor { socket.isClosed }
    } else {
      // A different connection reported the drain, without a preference change.
      await service.drained(sponsor)
    }
    gate.open()
    await comparing.value
    #expect(socket.isClosed)
    #expect(await setup.host.trialPads == [1])
    #expect(await setup.host.hellos.count == 1)
    #expect(try await channel.request("echo", 1) == 1)
    await channel.stop()
    await service.setForeground(false)
  }

  @Test func leavesSponsorNodesOutWithoutARelayToken() async throws {
    let cloud = FakeCloud()
    let service = try await cloud.running()
    let sponsor = try #require(await service.snapshot.sponsorOrigins.first)
    let endpoints = [RelayEndpoint(origin: cloud.main), RelayEndpoint(origin: sponsor)]
    #expect(await service.authorized(endpoints).map(\.origin) == [cloud.main, sponsor])
    cloud.clock.withLock { $0 += 7200 }
    #expect(await service.authorized(endpoints).map(\.origin) == [cloud.main])
  }

  @Test(arguments: [true, false], ["sponsor", "future"])
  func usesOnlyTheDevicesSignedPoolOrder(pro: Bool, otherPool: String) async throws {
    try await assertPoolOrder(pro: pro, otherPool: otherPool, concurrent: false)
    try await assertPoolOrder(pro: pro, otherPool: otherPool, concurrent: true)
  }

  private func assertPoolOrder(pro: Bool, otherPool: String, concurrent: Bool) async throws {
    let cloud = FakeCloud()
    let ordinary = "https://192.0.2.1:24443"
    let premium = "https://192.0.2.2:24443"
    let ids = ["s-1a2b3c4d", "s-5e6f7a8b"]
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = try cloud.sponsors(pro: pro, otherPool: otherPool)
    let signed = try #require(SignedRegionList(json: response["sponsors"]))
    let decoded = try #require(RelayRegions.verify(signed, main: cloud.main, keys: cloud.keys, sponsors: true))
    let pools: [ProPool?] = pro ? [.sponsor, .premium] : [nil, nil]
    #expect(decoded.regions.map(\.proPool) == pools)
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [ordinary: 30, premium: 50, cloud.main: 100]
    }
    let service: RelayRegionService
    if concurrent {
      service = try await cloud.running()
    } else {
      service = cloud.service()
      await service.setActive(true)
      _ = await service.token(refused: nil)
      await service.setForeground(true)
      await service.measureAll()
    }
    let sent = cloud.state.withLock { $0.authorizations[cloud.main]?.contains("Bearer kr1.1") == true }
    #expect(sent, "Concurrent setup: \(concurrent)")
    #expect(await service.regionInfo(ordinary)?.proPool == pools[0])
    #expect(await service.regionInfo(premium)?.proPool == pools[1])
    await service.hostRegions(host, message: message("relay.regions", file.lists.response, ["main"]))
    // The host's signed view can belong to a different plan even at the same serial.
    let forwarded = try cloud.sponsors(pro: !pro, otherPool: otherPool)
    await service.hostSponsors(host, message: message("relay.sponsors", forwarded, ids))
    try await waitFor {
      guard case .array(let preferred)? = await service.preferSponsorMessage()?["regions"] else { return false }
      return preferred.count == 2
    }
    let preferred = await service.preferSponsorMessage()?["regions"]
    #expect(preferred == .array((pro ? [ids[1], ids[0]] : ids).map(JSONValue.string)))
    let expected = pro ? [premium, ordinary, cloud.main] : [ordinary, premium, cloud.main]
    #expect(await service.ranked(host)?.map(\.origin) == expected)
    var relay = hostRelay(cloud.main)
    let auto = await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true)
    #expect(auto.map(\.origin) == expected)
    guard pro else { return }

    relay.policy = RelayPolicy(mode: .priority, order: ["community"])
    let priority = await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true)
    #expect(priority.map(\.origin) == expected)
    let desktop = await service.dataLaneRelayEndpoints(
      for: host, hostRelay: relay, includeOfficial: true, policy: .noCommunity)
    #expect(desktop.endpoints.isEmpty)
    // The ordinary node is asked along with the others of its tier, not once they have failed.
    let result = try await Relay.dial(
      relays: priority, id: relay.id, token: { "kr1.1" }, timeout: .seconds(5), mode: .priority,
      tierStagger: .seconds(4),
      open: { url, _ in AnsweringSocket(after: url.host() == "192.0.2.1" ? .zero : .seconds(3), refusing: nil) })
    guard case .joined(_, let winner) = result else {
      Issue.record("No relay joined")
      return
    }
    #expect(winner == ordinary)
    await service.setPreference(.official(id: ids[0]))
    #expect(await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true).first?.origin == ordinary)
    await service.setPreference(.automatic)
    await service.drained(premium)
    #expect(await service.ranked(host)?.map(\.origin) == [ordinary, cloud.main, premium])
    // Nobody is to move to a node that goes out of service, however near it is.
    let left = await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true)
    #expect(left.last?.origin == premium)
    #expect(left.map { $0.rttMs != nil } == [true, true, false])
    await service.setOfficialOnly(true)
    #expect(
      await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true).map(\.origin) == [cloud.main])

    // Until a new sign-in gets its own catalog, a cached list gives no plan preference.
    await service.setForeground(false)
    await service.setActive(false)
    await service.setActive(true)
    await service.setOfficialOnly(false)
    _ = await service.token(refused: nil)
    #expect(await service.ranked(host)?.first?.origin == ordinary)
    #expect(await service.preferSponsorMessage()?["regions"] == .array(ids.map(JSONValue.string)))
  }

  @Test(arguments: [true, false])
  func aPremiumNodeGoesFirstForProUnlessAnOrdinaryOneIsThirtyMsFaster(pro: Bool) async throws {
    let main = file.lists.main
    let ordinary = "https://192.0.2.1:24443"
    let premium = "https://192.0.2.2:24443"
    let ids = [ordinary: "s-1a2b3c4d", premium: "s-5e6f7a8b"]
    // Without Pro both sponsor nodes are ordinary.
    let near = pro ? [premium, ordinary, main] : [ordinary, premium, main]
    let orders = [
      1: [ordinary, premium, main], 30: near, 50: near, 80: [premium, main, ordinary],
    ]
    for (rtt, expected) in orders {
      let cloud = FakeCloud()
      let sponsors = try cloud.sponsors(pro: pro, otherPool: "sponsor")
      var response = try #require(file.lists.response.objectValue)
      response["sponsors"] = sponsors
      cloud.state.withLock {
        $0.answer = .object(response)
        $0.pings = [ordinary: rtt, premium: 50, main: 100]
      }
      let service = try await cloud.running()
      await service.hostRegions(host, message: message("relay.regions", file.lists.response, ["main"]))
      await service.hostSponsors(host, message: message("relay.sponsors", sponsors, ids.values.sorted()))
      try await waitFor { await service.snapshot.roundTrips.keys.filter(expected.contains).count == 3 }

      #expect(await service.ranked(host)?.map(\.origin) == expected, "\(rtt) ms")
      var relay = hostRelay(main)
      let auto = await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true)
      #expect(auto.map(\.origin) == expected, "\(rtt) ms")
      // What each takes to the host, with the host's own 10 ms and without the thirty.
      let rtts = [ordinary: rtt + 10, premium: 60, main: 110]
      #expect(auto.map(\.rttMs) == expected.map { rtts[$0] }, "\(rtt) ms")
      // The main relay goes last within a tier.
      let shared = expected.filter { $0 != main }
      relay.policy = RelayPolicy(mode: .priority, order: ["community"])
      let priority = await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true)
      #expect(priority.map(\.origin) == shared + [main], "\(rtt) ms")
      #expect(priority.map(\.rttMs) == (shared + [main]).map { rtts[$0] }, "\(rtt) ms")
      let preferred = await service.preferSponsorMessage()?["regions"]
      #expect(preferred == .array(shared.map { .string(ids[$0]!) }), "\(rtt) ms")
    }
  }

  @Test func tellsAHostHowFarEachSponsorNodeIsUnlessTheUserChoseOne() async throws {
    let near = "https://192.0.2.1:24443"
    let far = "https://192.0.2.2:24443"
    let ids = ["s-1a2b3c4d", "s-5e6f7a8b"]
    let cloud = FakeCloud()
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = try cloud.sponsors(pro: false, otherPool: "sponsor")
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [near: 10, far: 90]
    }
    let service = try await cloud.running()
    try await waitFor { await service.snapshot.roundTrips.keys.filter([near, far].contains).count == 2 }
    let legs = { (first: JSONValue, second: JSONValue) -> JSONValue in
      [["id": .string(ids[0]), "rtt": first], ["id": .string(ids[1]), "rtt": second]]
    }
    #expect(await service.preferSponsorMessage()?["rtts"] == legs(10, 90))

    // One that keeps failing is not to be used, though it answers. With none left to use instead,
    // it is again.
    for _ in 0..<2 { await service.failed(origin: near) }
    #expect(await service.preferSponsorMessage()?["rtts"] == legs(.null, 90))
    for _ in 0..<2 { await service.failed(origin: far) }
    #expect(await service.preferSponsorMessage()?["rtts"] == legs(10, 90))
    await service.clearFailures()

    // The user's choice holds by its place in `regions`, as every host reads it.
    await service.setPreference(.official(id: ids[1]))
    let chosen = try #require(await service.preferSponsorMessage()?.objectValue)
    #expect(chosen["regions"] == .array([.string(ids[1]), .string(ids[0])]))
    #expect(chosen["rtts"] == nil)
    await service.setPreference(.official(id: "jp-1"))
    #expect(await service.preferSponsorMessage()?["rtts"] == legs(10, 90))

    cloud.state.withLock { $0.down = [near] }
    await service.measureAll()
    #expect(await service.preferSponsorMessage()?["rtts"] == legs(.null, 90))
  }

  @Test func restingSponsorIsStillTimedButOmittedFromPreferencesAndLegs() async throws {
    let cloud = FakeCloud()
    let near = "https://192.0.2.1:24443"
    let far = "https://192.0.2.2:24443"
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = try cloud.sponsors(pro: false, otherPool: "sponsor")
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [near: 10, far: 90]
    }
    let service = try await cloud.running()
    try await waitFor { await service.snapshot.roundTrips.keys.filter([near, far].contains).count == 2 }
    for _ in 0..<3 { await service.dialed(near, .unreachable) }
    cloud.clock.withLock { $0 += 16 * 60 }
    cloud.state.withLock { $0.pings[near] = 5 }
    await service.measureAll()
    #expect(await service.snapshot.roundTrips[near] == 5)
    let message = try #require(await service.preferSponsorMessage())
    #expect(message["regions"] == ["s-5e6f7a8b"])
    #expect(message["rtts"] == [["id": "s-5e6f7a8b", "rtt": 90]])
    await service.setPreference(.official(id: "s-1a2b3c4d"))
    #expect(await service.preferSponsorMessage()?["regions"] == ["s-1a2b3c4d", "s-5e6f7a8b"])
    await service.setPreference(.automatic)
    for _ in 0..<3 { await service.dialed(far, .unreachable) }
    cloud.clock.withLock { $0 += 16 * 60 }
    // Official nodes are still available, so the two resting sponsors stay out.
    let resting = await service.history.nodes.filter { $0.value.until > 0 }
    #expect(Set(resting.keys) == [near, far])
    let noSponsors = await service.preferSponsorMessage()
    #expect(noSponsors == nil)
    for id in ["gz-1", "jp-1"] {
      let origin = try #require(await service.officialOrigin(forId: id))
      for _ in 0..<3 { await service.failed(origin: origin) }
      cloud.clock.withLock { $0 += 31 }
    }
    #expect(await service.preferSponsorMessage()?["regions"] == ["s-1a2b3c4d", "s-5e6f7a8b"])
    await service.setActive(false)
  }

  @Test func leavesOutTheLegToANodeNeverTimed() {
    let regions = ["s-0", "s-1", "s-2"].map { node($0, .sponsor, pro: false) }
    let legs = RelayRegions.legs(
      RegionList(serial: 1, regions: regions), isTimed: { $0.id != "s-1" },
      deviceRtt: { $0.id == "s-0" ? 20 : nil }, isCoolingDown: { _ in false })
    #expect(legs.map(\.id) == ["s-0", "s-2"])
    #expect(legs.map(\.rtt) == [20, nil])
  }

  @Test func tellsAConnectedHostAgainOnlyOnceALegChanges() async throws {
    let near = "https://192.0.2.1:24443"
    let cloud = FakeCloud()
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = try cloud.sponsors(pro: false, otherPool: "sponsor")
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [near: 10]
    }
    let service = try await cloud.running()
    try await waitFor { await service.snapshot.roundTrips.keys.contains(near) }
    let setup = await Setup()
    await setup.host.speak(3)
    await setup.host.offer(features: [RelayRegions.channelFeature, RelayRegions.sponsorsFeature])
    let channel = RemoteChannel(
      host: setup.known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { setup.device },
      store: setup.store, relay: RemoteChannel.RelayAccess(token: { _ in nil }, regions: service, allowed: { false }),
      timing: fastTiming, connect: { _ in await setup.host.connect() })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let told = { @Sendable in
      await setup.host.sponsorPrefers.map { message -> JSONValue? in
        guard case .array(let legs)? = message["rtts"] else { return nil }
        return legs.first?["rtt"]
      }
    }
    try await waitFor { await told() == [10] }

    // An official node got faster, which the host is told, but no leg to a sponsor node changed.
    cloud.state.withLock { $0.pings["https://198.51.100.30:24443"] = 5 }
    await service.measureAll()
    try await waitFor {
      guard case .array(let regions)? = await setup.host.prefers.last?["regions"] else { return false }
      return regions.first == "jp-1"
    }
    #expect(try await channel.request("echo", 1) == 1)
    #expect(await told() == [10])

    // The order of the nodes stays as it was.
    cloud.state.withLock { $0.pings[near] = 12 }
    await service.measureAll()
    try await waitFor { await told() == [10, 12] }
    await channel.stop()
  }

  /// An official node without a pool, else a sponsor's, whose pool only a Pro view tells.
  private func node(_ id: String, _ pool: ProPool?, pro: Bool) -> ListedRegion {
    var region = ListedRegion(id: id, name: id, origin: "https://\(id).example.com", isSponsor: pool != nil)
    region.proPool = pro ? pool : nil
    return region
  }

  @Test func asksAHostForTheFastestNodesWithThirtyMsMoreForOrdinaryOnes() {
    let fastest = { (pro: Bool, premium: Int) in
      let pools: [ProPool] = [.sponsor, .premium, .sponsor]
      let regions = pools.enumerated().map { node("s-\($0)", $1, pro: pro) }
      return RelayRegions.fastest(
        RegionList(serial: 1, regions: regions), deviceRtt: { ["s-0": 1, "s-1": premium, "s-2": 5][$0.id] })
    }
    #expect(fastest(true, 20) == ["s-1", "s-0"])
    #expect(fastest(false, 20) == ["s-0", "s-2"])
    for pro in [true, false] { #expect(fastest(pro, 150) == ["s-0", "s-2"]) }
  }

  @Test func takesProToNoNodeOverThirtyMsSlowerThanFreeGetsWhateverTheSpeeds() throws {
    var seed = 920
    func random(_ below: Int) -> Int {
      seed = seed * 48_271 % 2_147_483_647
      return seed % below
    }
    let pools: [ProPool?] = [nil, .premium, .sponsor]
    for round in 0..<500 {
      let nodes = (0..<2 + random(7)).map { index in
        (id: "n-\(index)", pool: pools[random(3)], device: random(250), host: random(250))
      }
      let device = Dictionary(uniqueKeysWithValues: nodes.map { ($0.id, $0.device) })
      let host = Dictionary(uniqueKeysWithValues: nodes.map { ($0.id, $0.host) })
      // How far the nodes are that the device tries, and those it asks its host for.
      let chosen = { (pro: Bool) -> [[Int]] in
        let regions = nodes.map { node($0.id, $0.pool, pro: pro) }
        let legs = regions.map { HostLegRegion(region: $0, hostRtt: host[$0.id]) }
        return [
          RelayRegions.rank(legs, deviceRtt: { device[$0.id] }).map { device[$0.id]! + host[$0.id]! },
          RelayRegions.fastest(RegionList(serial: 1, regions: regions), deviceRtt: { device[$0.id] })
            .map { device[$0]! },
        ]
      }
      for (pro, free) in zip(chosen(true), chosen(false)) {
        try #require(zip(pro, free).allSatisfy { $0 - $1 <= 30 }, "Round \(round): \(pro) for Pro, \(free) for Free")
      }
    }
  }

  @Test func anOfficialNodeGoesFirstUnlessASponsorIsThirtyMsFaster() {
    let region = { (id: String, sponsor: Bool) in
      ListedRegion(
        id: id, name: id, origin: "https://\(id).example.com", pin: nil, state: .active, isSponsor: sponsor)
    }
    let legs = [
      HostLegRegion(region: region("s-1", true), hostRtt: 10),
      HostLegRegion(region: region("jp-1", false), hostRtt: 10),
    ]
    let first = { (rtt: Int) in
      RelayRegions.rank(legs, deviceRtt: { $0.id == "s-1" ? rtt : 100 }).first?.id
    }
    #expect(first(80) == "jp-1")
    #expect(first(60) == "s-1")
  }

  @Test(arguments: [80, 60])
  func ranksASponsorWhileWaitingForANewRelayToken(rtt: Int) async throws {
    let cloud = FakeCloud()
    let sponsor = "https://192.0.2.1:24443"
    let sponsors = try cloud.sponsors(pro: true, otherPool: "sponsor")
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = sponsors
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [sponsor: rtt, cloud.main: 100]
    }
    let service = try await cloud.running()
    await service.hostRegions(host, message: message("relay.regions", file.lists.response, ["main"]))
    await service.hostSponsors(host, message: message("relay.sponsors", sponsors, ["s-1a2b3c4d"]))
    try await waitFor {
      let times = await service.snapshot.roundTrips
      return times[cloud.main] == 100 && times[sponsor] == rtt
    }
    await service.setForeground(false)
    cloud.clock.withLock { $0 += 7200 }

    let plan = await service.rankedPlan(
      for: host, hostRelay: hostRelay(cloud.main), includeOfficial: true, awaitingToken: true)
    let expected = rtt == 80 ? [cloud.main, sponsor] : [sponsor, cloud.main]
    #expect(plan.endpoints.map(\.origin) == expected)
    let node = try #require(plan.endpoints.first { $0.origin == sponsor })
    #expect(node.isSponsor)
    #expect(node.proPool == .sponsor)
    #expect(node.token == nil)
    #expect(await service.authorizedForDial(node) == nil)
    _ = await service.token(refused: nil)
    #expect(await service.authorizedForDial(node)?.token == nodeToken("s-1a2b3c4d"))
  }

  @Test func anOfficialNodeOfTheSameTierIsAskedBeforeASponsor() async throws {
    let relays = FakeRelays()
    let opened = Mutex<[String]>([])
    let origins = ["https://s-1.example.com", "https://jp-1.example.com"]
    let endpoints = origins.enumerated().map { index, origin in
      relays.set(.refusing(4404), for: origin)
      var endpoint = RelayEndpoint(origin: origin, tier: 0)
      endpoint.isSponsor = index == 0
      return endpoint
    }
    _ = try await Relay.dial(
      relays: endpoints, id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", token: { "kr1.1" }, timeout: .seconds(2), mode: .priority,
      open: { url, pin in
        opened.withLock { $0.append(url.host() ?? "") }
        return try relays.open(url, pin)
      })
    #expect(opened.withLock { $0 } == ["jp-1.example.com", "s-1.example.com"])
  }

  @Test func anOfficialNodeOpensBeforeASponsorWhenBothWaitForTheToken() async throws {
    let service = Latch()
    service.shut()
    defer { service.open() }
    let starts = Mutex(0)
    let opened = Mutex<[(host: String, at: ContinuousClock.Instant)]>([])
    let relays = FakeRelays()
    let endpoints = ["https://s-1.example.com", "https://jp-1.example.com"].enumerated().map { index, origin in
      relays.set(.refusing(4404), for: origin)
      var endpoint = RelayEndpoint(origin: origin)
      endpoint.isSponsor = index == 0
      return endpoint
    }
    let dial = Task {
      try await Relay.dial(
        relays: endpoints, id: "aaaaaaaaaaaaaaaaaaaaaaaaaa",
        token: {
          await service.pass()
          return "kr1.1"
        }, timeout: .seconds(2), stagger: .zero, mode: .auto,
        allowed: {
          starts.withLock { $0 += 1 }
          return true
        },
        open: { url, pin in
          opened.withLock { $0.append((url.host() ?? "", .now)) }
          return try relays.open(url, pin)
        })
    }
    // Each attempt checks permission once before awaiting the shared lookup.
    try await waitFor { service.held == 1 && starts.withLock { $0 } == 2 }
    let released = ContinuousClock.now
    service.open()
    _ = try await dial.value
    let attempts = opened.withLock { $0 }
    #expect(attempts.map(\.host) == ["jp-1.example.com", "s-1.example.com"])
    let sponsor = try #require(attempts.first { $0.host == "s-1.example.com" })
    #expect(sponsor.at - released >= Relay.sponsorStartDelay)
  }

  @Test(arguments: [false, true])
  func aNodeWorthMovingToIsAskedBeforeTheRestOfItsTier(coolingDown: Bool) async throws {
    let relays = FakeRelays()
    let opened = Mutex<[String]>([])
    let endpoints = ["https://jp-1.example.com", "https://s-1.example.com"].enumerated().map { index, origin in
      relays.set(.refusing(4404), for: origin)
      var endpoint = RelayEndpoint(origin: origin, tier: 0)
      endpoint.isSponsor = index == 1
      endpoint.isWorthMoving = index == 1
      endpoint.coolingDown = index == 1 && coolingDown
      return endpoint
    }
    _ = try await Relay.dial(
      relays: endpoints, id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", token: { "kr1.1" }, timeout: .seconds(2), mode: .priority,
      open: { url, pin in
        opened.withLock { $0.append(url.host() ?? "") }
        return try relays.open(url, pin)
      })
    #expect(opened.withLock { $0 } == ["s-1.example.com", "jp-1.example.com"])
  }

  /// For Pro the premium node ranks first, though it would save too little to move for. The ordinary
  /// one would save enough, so it is tried first, as the desktop does.
  @Test(arguments: [RelayRoutingMode.auto, .priority])
  func leavesARelayForTheNodeWorthMovingToThoughAnotherRanksFirst(mode: RelayRoutingMode) async throws {
    let cloud = FakeCloud()
    let ordinary = "https://192.0.2.1:24443"
    let premium = "https://192.0.2.2:24443"
    let sponsors = try cloud.sponsors(pro: true, otherPool: "sponsor")
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = sponsors
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [ordinary: 10, premium: 10, cloud.main: 300]
    }
    let service = try await cloud.running()
    try await waitFor { await service.snapshot.roundTrips.keys.filter([ordinary, premium].contains).count == 2 }

    let setup = await Setup(addresses: [])
    var relay = hostRelay(cloud.main)
    relay.id = Relay.hostId(publicKey: setup.host.key.publicKey)
    relay.policy = RelayPolicy(mode: mode, order: ["community"])
    await setup.host.useRelay(relay)
    await setup.host.speak(3)
    let relays = FakeRelays()
    relays.online(relay.id, host: setup.host)
    relays.accept("kr1.1")
    relays.paces.withLock {
      $0 = [
        cloud.main: (.milliseconds(300), []), premium: (.milliseconds(250), []), ordinary: (.milliseconds(50), []),
      ]
    }
    var known = setup.known
    known.relay = relay
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { setup.device },
      store: setup.store,
      relay: RemoteChannel.RelayAccess(
        main: cloud.main, token: { await service.token(refused: $0) }, regions: service, open: relays.open),
      timing: fastTiming, connect: { _ in throw TransportError.closed })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.reaches.last == .relay(origin: cloud.main, region: nil, own: false) }
    let here = "relay \(cloud.main)"
    try await waitFor { await channel.times.rtt(here) != nil }

    // The most another relay may take to be worth it, by the time this one was measured to take.
    let most = 0.7 * (try #require(await channel.times.rtt(here))) + 29.25
    let legs = [("s-1a2b3c4d", Int(most) - 20), ("s-5e6f7a8b", Int(most) + 5)]
    await service.hostRegions(setup.known.id, message: message("relay.regions", file.lists.response, ["main"]))
    await service.hostSponsors(
      setup.known.id,
      message: [
        "type": "relay.sponsors", "list": sponsors,
        "regions": .array(legs.map { ["id": .string($0.0), "rtt": .int($0.1)] }),
      ])
    let ranked = await service.rankedEndpoints(for: setup.known.id, hostRelay: relay, includeOfficial: true)
    #expect(ranked.map(\.origin) == [premium, ordinary, cloud.main])

    await channel.comparePaths()
    try await recorder.until {
      if case .relay(ordinary, _, _, _)? = $0.reaches.last { true } else { false }
    }
    #expect(relays.opened.compactMap { $0.host() }.filter { $0.hasPrefix("192.") } == ["192.0.2.1"])
    #expect(recorder.states == [.connecting, .connected])
    await channel.stop()
  }

  @Test func priorityKeepsThePickedPremiumNodeUntilAnotherIsChosen() async throws {
    let cloud = FakeCloud()
    let ordinary = "https://192.0.2.1:24443"
    let premium = "https://192.0.2.2:24443"
    let sponsors = try cloud.sponsors(pro: true, otherPool: "sponsor")
    var response = try #require(file.lists.response.objectValue)
    response["sponsors"] = sponsors
    cloud.state.withLock {
      $0.answer = .object(response)
      $0.pings = [ordinary: 10, premium: 110, cloud.main: 300]
    }
    let service = try await cloud.running()
    let setup = await Setup(addresses: [])
    await service.hostRegions(setup.known.id, message: message("relay.regions", file.lists.response, ["main"]))
    await service.hostSponsors(
      setup.known.id, message: message("relay.sponsors", sponsors, ["s-1a2b3c4d", "s-5e6f7a8b"]))
    await service.setPreference(.official(id: "s-5e6f7a8b"))
    var relay = hostRelay(cloud.main)
    relay.id = Relay.hostId(publicKey: setup.host.key.publicKey)
    relay.policy = RelayPolicy(mode: .priority, order: ["community"])
    await setup.host.useRelay(relay)
    await setup.host.speak(3)
    var known = setup.known
    known.relay = relay
    let relays = FakeRelays()
    relays.online(relay.id, host: setup.host)
    relays.paces.withLock { $0 = [premium: (.milliseconds(120), []), ordinary: (.milliseconds(20), [])] }
    var timing = fastTiming
    timing.now = relays.usePathClock()
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { setup.device },
      store: setup.store,
      relay: RemoteChannel.RelayAccess(
        main: cloud.main, token: { await service.token(refused: $0) }, regions: service, open: relays.open),
      timing: timing, connect: { _ in throw TransportError.closed })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    try await waitFor { await channel.times.rtt("relay \(premium)") != nil }
    await channel.comparePaths()
    #expect(relays.opened.map { $0.host() } == ["192.0.2.2"])
    #expect(recorder.reaches.last?.pathKey == "relay \(premium)")

    await service.setPreference(.official(id: "s-1a2b3c4d"))
    try await recorder.until { $0.reaches.last?.pathKey == "relay \(ordinary)" }
    await channel.stop()
  }

  @Test func aPickedNodeCarriesSessionsAndFilesThoughItJoinsLastAndHandsOverWhenItRefuses() async throws {
    let cloud = FakeCloud()
    let service = try await cloud.running()
    await service.hostRegions(host, message: message("relay.regions", file.lists.response, ["main", "gz-1", "jp-1"]))
    await service.hostSponsors(host, message: sponsorsMessage())
    let picked = try #require(await service.snapshot.regions.first { $0.isSponsor })
    await service.setPreference(.official(id: picked.id))
    var relay = hostRelay(cloud.main)
    relay.policy = RelayPolicy(mode: .priority, order: ["community"])
    let session = await service.rankedEndpoints(for: host, hostRelay: relay, includeOfficial: true)
    let files = await service.dataLaneRelayEndpoints(
      for: host, hostRelay: relay, includeOfficial: true, policy: .any)
    #expect(files.mode == .priority)
    for relays in [session, files.endpoints] {
      #expect(relays.count > 2)
      let joined = { (refuses: Bool) async throws -> String? in
        let result = try await Relay.dial(
          relays: relays, id: relay.id, token: { "kr1.1" }, timeout: .seconds(5), mode: .priority,
          tierStagger: .seconds(4),
          open: { url, _ in
            let slow = URL(string: picked.origin)?.host() == url.host()
            return AnsweringSocket(after: slow ? .milliseconds(300) : .zero, refusing: slow && refuses ? 4404 : nil)
          })
        guard case .joined(_, let origin) = result else { return nil }
        return origin
      }
      #expect(try await joined(false) == picked.origin)
      let started = ContinuousClock.now
      let next = try await joined(true)
      #expect(next != nil && next != picked.origin)
      #expect(ContinuousClock.now - started < .seconds(2))
    }
  }

  @Test func aNodeRefusingItsTokenSaysNothingOfTheAccount() async throws {
    for code in [4401, 4403] {
      let relays = FakeRelays()
      let node = "https://node.example.com"
      relays.set(.refusing(code), for: node)
      var endpoint = RelayEndpoint(origin: node)
      endpoint.token = nodeToken("jp-1")
      let seen = Mutex<[RelayAttempt]>([])
      let result = try await Relay.dial(
        relays: [endpoint], id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", token: { "kr1.1" }, timeout: .seconds(2),
        stagger: .milliseconds(20), open: relays.open, attempted: { _, attempt in seen.withLock { $0.append(attempt) } }
      )
      guard case .offline = result else {
        Issue.record("Expected .offline for \(code)")
        return
      }
      #expect(seen.withLock { $0 } == [.refusedNodeToken])
    }
  }

  private func message(_ type: String, _ list: JSONValue, _ ids: [String]) -> JSONValue {
    [
      "type": .string(type), "list": SignedRegionList(json: list)!.json,
      "regions": .array(ids.map { ["id": .string($0), "rtt": 10] }),
    ]
  }

  private func sponsorsMessage() -> JSONValue {
    message("relay.sponsors", file.lists.response["sponsors"]!, ["s-1a2b3c4d", "s-5e6f7a8b"])
  }
}
