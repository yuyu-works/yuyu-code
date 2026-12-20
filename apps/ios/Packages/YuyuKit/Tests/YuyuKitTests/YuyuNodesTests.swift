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
  struct State {
    var answer = NodeVectors.file.lists.response
    var nodes = ["gz-1", "jp-1", "s-1a2b3c4d", "s-5e6f7a8b"]
    var exchanges = 0
    var etags: [String?] = []
    var authorizations: [String: [String?]] = [:]
    var pings: [String: Int] = [:]
  }
  let state = Mutex(State())
  let clock = Mutex(Date(timeIntervalSince1970: 1_797_500_100))
  let main = NodeVectors.file.lists.main

  func service(officialOnly: Bool = false, file: URL? = nil) -> RelayRegionService {
    RelayRegionService(
      main: main, keys: NodeVectors.file.keys, file: file,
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
      ping: { [self] endpoint in state.withLock { $0.pings[endpoint.origin] ?? 50 } },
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

  @Test func leavesSponsorNodesOutWithoutARelayToken() async throws {
    let cloud = FakeCloud()
    let service = try await cloud.running()
    let sponsor = try #require(await service.snapshot.sponsorOrigins.first)
    let endpoints = [RelayEndpoint(origin: cloud.main), RelayEndpoint(origin: sponsor)]
    #expect(await service.authorized(endpoints).map(\.origin) == [cloud.main, sponsor])
    cloud.clock.withLock { $0 += 7200 }
    #expect(await service.authorized(endpoints).map(\.origin) == [cloud.main])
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
      relays: endpoints, id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", token: "kr1.1", timeout: .seconds(2), mode: .priority,
      open: { url, pin in
        opened.withLock { $0.append(url.host() ?? "") }
        return try relays.open(url, pin)
      })
    #expect(opened.withLock { $0 } == ["jp-1.example.com", "s-1.example.com"])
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
          relays: relays, id: relay.id, token: "kr1.1", timeout: .seconds(5), mode: .priority,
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
        relays: [endpoint], id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", token: "kr1.1", timeout: .seconds(2),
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
