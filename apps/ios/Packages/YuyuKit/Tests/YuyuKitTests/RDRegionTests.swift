import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// The relay's shared signed example, exercised with a local account and an in-memory catalog.
private struct RDExample: Decodable {
  let regionKey: String
  let regionId: String
  let token: String
  let ordinary: String
  let sponsors: SignedRegionList
  let multiSponsors: SignedRegionList
  let secondToken: String
  var secondId: String { "s-5e6f7a8b" }
  let now: Int
  var date: Date { Date(timeIntervalSince1970: Double(now) / 1000) }
  var keys: [String: String] { [sponsors.key: regionKey] }

  static let shared = try! JSONDecoder().decode(RDExample.self, from: resource("rd"))
}

private final class RDCloud: Sendable {
  struct State {
    var sponsors: JSONValue? = RDExample.shared.sponsors.json
    var official: SignedRegionList?
    var status = 200
    var token = RDExample.shared.token
    var secondToken = RDExample.shared.secondToken
    var exchanges = 0
    var catalogs = 0
    var now = RDExample.shared.date
  }

  let state = Mutex(State())
  let login = FakeAccountService()
  let example = RDExample.shared
  let main = "https://relay.example.test"

  let signer = Curve25519.Signing.PrivateKey()

  func signOfficial(_ entries: [JSONValue], serial: Int = 1) throws -> SignedRegionList {
    let body: JSONValue = ["v": 1, "serial": .int(serial), "issuedAt": .int(example.now), "regions": .array(entries)]
    let payload = try JSONEncoder().encode(body).base64URL
    let signature = try signer.signature(for: Data((RelayRegions.context + payload).utf8)).base64URL
    return SignedRegionList(key: "main", payload: payload, signature: signature)
  }

  func connected(
    file: URL? = nil, extraKeys: [String: String] = [:], ordinaryRefresh: Bool = false
  ) async -> (RelayRegionService, YuyuAccount) {
    let service = AccountService(
      base: login.base,
      fetch: { [self] request in
        let url = request.url!
        guard url.path == "/api/v1/relay/token" else { return try login.answer(request) }
        #expect(request.httpMethod == "POST")
        #expect(url.query == "rd=1")
        let value = state.withLock { s in
          s.exchanges += 1
          return (s.token, s.secondToken, s.now)
        }
        let end = JSONValue.int(Int(value.2.timeIntervalSince1970 * 1000) + 3_600_000)
        func nodeToken(_ token: String) -> JSONValue {
          let parts = token.split(separator: ".")
          let payload = parts.count == 3 ? Data(base64URL: String(parts[1])) : nil
          let claims = payload.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }
          return ["token": .string(token), "expiresAt": claims?["e"] ?? end]
        }
        let body: JSONValue = [
          "token": "kr1.main", "expiresAt": end,
          "nodeTokens": .object([
            example.regionId: nodeToken(value.0),
            example.secondId: nodeToken(value.1),
          ]),
        ]
        return (
          try JSONEncoder().encode(body),
          HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        )
      })
    let account = YuyuAccount(
      service: service, store: AccountStore(store: MemorySecrets()),
      client: AccountClientInfo(name: "Phone", os: "iOS", arch: "arm64", version: "1.0"), language: { "en" })
    _ = await account.signIn { [login] in login.approve($0) }
    var keys = example.keys.merging(extraKeys) { current, _ in current }
    keys["main"] = signer.publicKey.rawRepresentation.base64URL
    let regions = RelayRegionService(
      main: main, keys: keys, file: file,
      accessToken: { _ in nil },
      exchange: { [self] in RelayToken(token: "kr1.main", expiresAt: example.date.addingTimeInterval(3600)) },
      fetch: { [self] request in
        let url = request.url!
        if url.path == Relay.infoPath {
          return (
            ordinaryRefresh
              ? Data(#"{"relay":"yuyu","protocol":1,"features":["relay-tokens","regions"]}"#.utf8)
              : Data(#"{"relay":"yuyu","protocol":1,"features":[]}"#.utf8),
            HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
          )
        }
        #expect(url.absoluteString == main + Relay.regionsPath)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kr1.main")
        let (status, catalog, signed) = state.withLock { s in
          s.catalogs += 1
          return (s.status, s.sponsors, s.official)
        }
        if status == 0 { throw URLError(.notConnectedToInternet) }
        let official = try signed ?? signOfficial([])
        var body = official.json.objectValue!
        body["sponsors"] = catalog
        return (
          try JSONEncoder().encode(body),
          HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        )
      }, ping: { _ in nil }, now: { [self] in state.withLock { $0.now } }, rdAccount: account)
    await regions.setActive(true)
    return (regions, account)
  }
}

@Suite struct RDRegionTests {
  @Test(arguments: [0, 429, 500, 503])
  func catalogOutageRefusesNewViewersWithoutRevokingTheCurrentGrant(_ status: Int) async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    let current = try #require(await regions.rdGrant())
    cloud.state.withLock { $0.status = status }
    #expect(await regions.rdGrant() == nil)
    #expect(await regions.rdValid(current))
    #expect(await regions.rdGrant(renewing: current) == nil)
    #expect(await regions.rdValid(current))
    cloud.state.withLock { $0.now = current.expiresAt }
    #expect(await !regions.rdValid(current))
  }

  @Test(arguments: ["id", "ordinary", "dedicated", "official-signature", "sponsor-signature"])
  func checksBothSignedListsBeforeGrantingDesktopRoutes(_ mode: String) async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    let current = try #require(await regions.rdGrant())
    let ordinary = "https://192.0.2.4:34443"
    let origin = mode == "ordinary" ? ordinary : mode == "dedicated" ? current.node.origin : "https://192.0.2.9:34443"
    let entry: JSONValue = [
      "id": .string(mode == "id" ? current.node.id : "official"), "url": .string(origin),
      "name": "Official", "pin": .string(current.node.pin), "state": "active", "group": "official",
    ]
    var official = try cloud.signOfficial([entry])
    if mode == "official-signature" { official.payload += "A" }
    var sponsor = cloud.example.multiSponsors
    if mode == "sponsor-signature" { sponsor.payload += "A" }
    cloud.state.withLock {
      $0.official = official; $0.sponsors = sponsor.json
    }
    let next = await regions.rdGrant()
    #expect(await !regions.rdValid(current))
    if mode.hasSuffix("signature") {
      #expect(next == nil)
      #expect(await regions.snapshot.rdNodes.isEmpty)
    } else {
      #expect(next?.node.id == cloud.example.secondId)
      let visible = await regions.snapshot.rdNodes
      #expect(visible.map(\.id) == [cloud.example.secondId])
    }
  }

  @Test func ordinaryRefreshWithdrawsAnOfficialCollisionAndOlderListsCannotRestoreIt() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected(ordinaryRefresh: true)
    let current = try #require(await regions.rdGrant())
    let entry: JSONValue = [
      "id": "official", "url": .string(current.node.origin), "name": "Official",
      "pin": .string(current.node.pin), "state": "active", "group": "official",
    ]
    let official = try cloud.signOfficial([entry], serial: 2)
    cloud.state.withLock { $0.official = official }
    await regions.setForeground(true)
    try await waitFor { await regions.snapshot.serial == 2 }
    await regions.setForeground(false)
    #expect(await !regions.rdValid(current))
    cloud.state.withLock { $0.official = nil }
    #expect(await regions.rdGrant() == nil)
  }

  @Test func matchesDesktopAndAndroidOnKeyIDsAndNodeAliases() throws {
    struct Sample: Decodable {
      let name: String
      let fields: JSONObject
      let valid: Bool
    }
    let samples = try JSONDecoder().decode([Sample].self, from: resource("rd-token-fields"))
    let cloud = RDCloud()
    let example = cloud.example
    let list = try #require(RelayRegions.verify(example.sponsors, main: cloud.main, keys: example.keys, sponsors: true))
    let node = try #require(list.rdCandidates.first?.node)
    let signature = Data(repeating: 1, count: 64).base64URL
    #expect(!samples.isEmpty)
    for sample in samples {
      var claims = sample.fields
      claims["n"] = .string(node.id)
      claims["rd"] = .int(Int(node.generation))
      claims["i"] = .int(example.now)
      claims["e"] = .int(example.now + 3_600_000)
      let payload = try JSONEncoder().encode(claims).base64URL
      let credential = RelayToken.NodeToken(
        token: "kr2.\(payload).\(signature)", expiresAt: example.date.addingTimeInterval(3600))
      let accepted = RDGrant(node: node, credential: credential, now: example.date) != nil
      #expect(accepted == sample.valid, "\(sample.name)")
    }
  }

  @Test func checksTheSignedNodeLifetimeBeforeUsingTheLocalExpiry() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    let current = try #require(await regions.rdGrant())
    let t = cloud.example.now
    func accepts(_ issued: Int?, _ expiry: Int) throws -> Bool {
      var claims: JSONObject = [
        "k": "k1", "n": .string(current.node.id), "rd": .int(Int(current.node.generation)),
        "a": .string(current.account), "f": .string(current.family), "e": .int(expiry),
      ]
      claims["i"] = issued.map(JSONValue.int)
      let payload = try JSONEncoder().encode(JSONValue.object(claims)).base64URL
      let token = "kr2.\(payload).\(Data(repeating: 1, count: 64).base64URL)"
      let credential = RelayToken.NodeToken(token: token, expiresAt: current.expiresAt)
      return RDGrant(node: current.node, credential: credential, now: cloud.example.date) != nil
    }
    #expect(try accepts(t, t + 3_600_000))
    #expect(try !accepts(t - 1, t + 3_600_000))
    #expect(try !accepts(t, t + 3_600_001))
    #expect(try !accepts(nil, t + 1))
    #expect(try !accepts(t + 10, t + 10))
    #expect(try !accepts(t + 300_001, t + 3_600_000))
    #expect(try !accepts(Int.min, Int.max))
  }

  @Test func verifiesOnlyTheOriginalSponsorContext() throws {
    let cloud = RDCloud()
    let example = cloud.example
    let list = try #require(RelayRegions.verify(example.sponsors, main: cloud.main, keys: example.keys, sponsors: true))
    let node = try #require(list.rdCandidates.first?.node)
    #expect(node.id == example.regionId)
    #expect(node.origin == "https://192.0.2.4:35443")
    #expect(node.maxStreams == 3)
    #expect(node.generation == 7)
    #expect(list.regions.first?.origin == "https://192.0.2.4:34443")
    #expect(RelayRegions.verify(example.sponsors, main: cloud.main, keys: example.keys) == nil)
    var broken = example.sponsors
    broken.payload += "A"
    #expect(RelayRegions.verify(broken, main: cloud.main, keys: example.keys, sponsors: true) == nil)
  }

  @Test func ignoresConflictingOrInvalidMarkersWithoutChangingOrdinaryRoutes() throws {
    let cloud = RDCloud()
    let data = try #require(Data(base64URL: cloud.example.sponsors.payload))
    let payload = try JSONDecoder().decode(JSONValue.self, from: data)
    guard case .array(let entries) = payload["regions"], let first = entries.first?.objectValue,
      let marker = first["rd"]?.objectValue
    else { Issue.record("Missing example"); return }
    func list(_ changes: JSONObject, extra: [JSONValue] = []) -> RegionList? {
      var body = payload.objectValue!
      body["regions"] = .array([.object(first.merging(changes) { _, new in new })] + extra)
      return RelayRegions.list(.object(body), main: cloud.main, sponsors: true)
    }
    #expect(list(["group": "official"])?.rdCandidates.isEmpty == true)
    #expect(list(["group": "official"])?.regions.first?.group == .community)
    #expect(list(["operator": "host"])?.rdCandidates.isEmpty == true)
    #expect(list(["state": "draining"])?.rdCandidates.isEmpty == true)
    #expect(list(["id": "main"])?.rdCandidates.isEmpty == true)
    #expect(list(["pin": "bad"])?.rdCandidates.isEmpty == true)
    #expect(list(["url": "https://example.test:34443"])?.rdCandidates.isEmpty == true)
    #expect(list([:], extra: [["id": .string(cloud.example.regionId)]])?.rdCandidates.isEmpty == true)
    #expect(list([:], extra: [["rd": .null]])?.rdCandidates.first?.node.id == cloud.example.regionId)
    let invalid: [JSONObject] = [
      ["load": 101], ["load": -1], ["load": 1.5], ["load": "0"], ["load": .null], ["webOrigin": .null],
      ["v": 2], ["generation": 0], ["generation": 9_007_199_254_740_992], ["generation": 1.5],
      ["port": 443], ["port": 34443], ["port": 65536], ["maxStreams": 0], ["maxStreams": 2_147_483_648],
    ]
    for change in invalid {
      let parsed = list(["rd": .object(marker.merging(change) { _, new in new })])
      #expect(parsed?.rdCandidates.isEmpty == true)
      #expect(parsed?.regions.count == 1)
    }
    var large = marker
    large["generation"] = 4_294_967_297
    #expect(list(["rd": .object(large)])?.rdCandidates.first?.node.generation == 4_294_967_297)
  }

  @Test func isolatesMarkerErrorsButRejectsBothEndsOfACollision() throws {
    let cloud = RDCloud()
    let data = try #require(Data(base64URL: cloud.example.multiSponsors.payload))
    let json = try JSONDecoder().decode(JSONValue.self, from: data)
    var body = try #require(json.objectValue)
    guard case .array(let entries) = body["regions"], entries.count == 2,
      let second = entries[1].objectValue, let marker = second["rd"]?.objectValue
    else { Issue.record("Missing example"); return }
    func list(_ changes: JSONObject) throws -> RegionList {
      body["regions"] = .array([entries[0], .object(second.merging(changes) { _, new in new })])
      return try #require(RelayRegions.list(.object(body), main: cloud.main, sponsors: true))
    }
    let invalid = try list(["rd": .object(marker.merging(["load": 101]) { _, new in new })])
    #expect(invalid.regions.count == 2)
    #expect(invalid.rdCandidates.map { $0.node.id } == [cloud.example.regionId])
    let ordinary = try list(["url": "https://192.0.2.4:35443"])
    #expect(ordinary.regions.count == 2)
    #expect(ordinary.rdCandidates.isEmpty)
    let dedicated = try list([
      "url": "https://192.0.2.4:36443",
      "rd": .object(marker.merging(["port": 35443]) { _, new in new }),
    ])
    #expect(dedicated.regions.count == 2)
    #expect(dedicated.rdCandidates.isEmpty)
  }

  @Test func ranksMeasuredPathsBeforeUnknownThenUsesScoreAndId() throws {
    let cloud = RDCloud()
    let example = cloud.example
    let list = try #require(
      RelayRegions.verify(example.multiSponsors, main: cloud.main, keys: example.keys, sponsors: true))
    #expect(list.regions.count == 2)
    let candidates = list.rdCandidates
    try #require(candidates.count == 2)
    let first = candidates[0]
    let second = candidates[1]
    #expect(first.load == 65)
    #expect(second.load == 8)
    func best(_ a: Int?, _ b: Int?) -> RDNode? {
      RDCandidate.ranked([second, first]) { $0 == first.origin ? a : b }.first?.node
    }
    #expect(best(nil, nil) == second.node)
    #expect(best(500, nil) == first.node)
    #expect(best(10, 123) == second.node)
    #expect(best(10, 124) == first.node)
    let penalized = RDCandidate(node: second.node, origin: second.origin, penaltyMs: 115, load: second.load)
    #expect(RDCandidate.ranked([penalized, first]) { _ in nil }.first?.node == first.node)
  }

  @Test func prefersAnEligibleNodeOnlyForNewPictures() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json }
    let fastest = try #require(await regions.rdGrant())
    await regions.setPreference(.official(id: cloud.example.regionId))
    let chosen = try #require(await regions.rdGrant())
    #expect(chosen.node.id == cloud.example.regionId)
    #expect(await regions.rdGrant(for: fastest.node)?.node == fastest.node)
    #expect(await regions.snapshot.rdNodes.first == fastest.node)
    await regions.setPreference(.official(id: "absent"))
    #expect(await regions.rdGrant()?.node == fastest.node)
    await regions.setPreference(.automatic)
    #expect(await regions.rdGrant()?.node == fastest.node)
    await regions.setPreference(.official(id: fastest.node.id))
    cloud.state.withLock { $0.secondToken = cloud.example.token }
    #expect(await regions.rdGrant()?.node == chosen.node)
    #expect(await regions.rdGrant(for: fastest.node) == nil)
  }

  @Test func renewalAndRefusalRetryStayWithThePreparedNode() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    let prepared = try #require(await regions.rdGrant())
    cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json }
    let preferred = try #require(await regions.rdGrant())
    #expect(preferred.node != prepared.node)
    #expect(await regions.snapshot.rdNodes == [preferred.node, prepared.node])
    func rotate(_ offset: Int) throws {
      let issued = cloud.example.now + offset
      let claims: JSONValue = [
        "k": "k1", "n": .string(prepared.node.id), "a": .string(prepared.account), "f": .string(prepared.family),
        "i": .int(issued), "e": .int(issued + 3_600_000), "rd": .int(Int(prepared.node.generation)),
      ]
      let payload = try JSONEncoder().encode(claims).base64URL
      cloud.state.withLock {
        $0.token = "kr2.\(payload).\(Data(repeating: 1, count: 64).base64URL)"
        $0.now = cloud.example.date.addingTimeInterval(Double(offset) / 1000)
      }
    }
    await regions.setPreference(.official(id: preferred.node.id))
    try rotate(1_000)
    let retried = try #require(await regions.rdGrant(renewing: prepared, refresh: true))
    #expect(retried.node == prepared.node)
    #expect(retried.binding == prepared.binding)
    #expect(await regions.rdGrant(renewing: retried, refresh: true) == nil)
    try rotate(3_540_000)
    let renewed = try #require(await regions.rdGrant(renewing: retried))
    #expect(renewed.node == prepared.node)
    #expect(renewed.binding == prepared.binding)
    #expect(renewed.expiresAt > retried.expiresAt)
    try rotate(7_080_000)
    let again = try #require(await regions.rdGrant(renewing: renewed))
    #expect(again.binding == prepared.binding)
    #expect(again.expiresAt > renewed.expiresAt)
  }

  @Test func forwardedListsCanOnlyNarrowTheLiveSet() async throws {
    let cloud = RDCloud()
    let key = Curve25519.Signing.PrivateKey()
    let (regions, _) = await cloud.connected(extraKeys: ["test": key.publicKey.rawRepresentation.base64URL])
    let first = try #require(await regions.rdGrant())
    cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json }
    let second = try #require(await regions.rdGrant())
    func forward(_ catalog: SignedRegionList, serial: Int) async throws {
      let data = try #require(Data(base64URL: catalog.payload))
      let json = try JSONDecoder().decode(JSONValue.self, from: data)
      var body = try #require(json.objectValue)
      body["serial"] = .int(serial)
      let payload = try JSONEncoder().encode(body).base64URL
      let signature = try key.signature(for: Data((RelayRegions.sponsorContext + payload).utf8)).base64URL
      let list = SignedRegionList(key: "test", payload: payload, signature: signature)
      await regions.hostSponsors("h", message: ["type": "relay.sponsors", "list": list.json, "regions": []])
    }
    try await forward(cloud.example.sponsors, serial: 1_797_500_001)
    #expect(await regions.rdValid(first))
    #expect(await !regions.rdValid(second))
    try await forward(cloud.example.multiSponsors, serial: 1_797_500_002)
    // The older main response still contains both markers.
    #expect(await regions.rdGrant() == nil)
    #expect(await regions.snapshot.rdNodes == [first.node])
    #expect(await regions.rdValid(first))
    #expect(await !regions.rdValid(second))
  }

  @Test func picksTheLowerLoadOfTwoSignedNodesWithMatchingTokens() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json }
    let grant = try #require(await regions.rdGrant())
    #expect(grant.node.id == cloud.example.secondId)
    #expect(grant.node.generation == 12)
    #expect(grant.token == cloud.example.secondToken)
    #expect(await regions.snapshot.rdNode == grant.node)
    cloud.state.withLock { $0.secondToken = cloud.example.token }
    let fallback = try #require(await regions.rdGrant())
    #expect(fallback.node.id == cloud.example.regionId)
    #expect(fallback.token == cloud.example.token)
    #expect(await !regions.rdValid(grant))
    #expect(await regions.snapshot.rdNodes == [fallback.node])
  }

  @Test func withdrawingOneMarkerOnlyInvalidatesItsViewers() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    let first = try #require(await regions.rdGrant())
    cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json }
    let second = try #require(await regions.rdGrant())
    #expect(await regions.rdValid(first))
    cloud.state.withLock { $0.sponsors = cloud.example.sponsors.json }
    let remaining = try #require(await regions.rdGrant())
    #expect(remaining.binding == first.binding)
    #expect(await regions.rdGrant(renewing: second) == nil)
    #expect(await regions.rdValid(first))
    #expect(await !regions.rdValid(second))
    cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json }
    let restored = try #require(await regions.rdGrant())
    #expect(restored.node == second.node)
    #expect(restored.binding != second.binding)
    #expect(await !regions.rdValid(second))
  }

  @Test func rechecksAtMainAndDropsWithdrawnOrDiskOnlyViews() async throws {
    let cloud = RDCloud()
    let file = FileManager.default.temporaryDirectory.appending(path: "rd-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let (regions, _) = await cloud.connected(file: file)
    let first = try #require(await regions.rdGrant())
    #expect(first.token == cloud.example.token)
    #expect(await regions.snapshot.rdNode == first.node)
    #expect(await regions.rdValid(first))
    let (cold, _) = await cloud.connected(file: file)
    #expect(await cold.snapshot.rdNode == nil)
    cloud.state.withLock { $0.status = 304 }
    #expect(await cold.rdGrant() == nil)
    cloud.state.withLock {
      $0.status = 200; $0.sponsors = nil
    }
    #expect(await regions.rdGrant() == nil)
    #expect(await !regions.rdValid(first))
    #expect(await regions.snapshot.rdNode == nil)
    #expect(cloud.state.withLock { $0.catalogs } == 3)
  }

  @Test func forwardedCatalogCannotGrantAndOlderSerialCannotRestoreAVerifiedNode() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    await regions.hostSponsors(
      "h", message: ["type": "relay.sponsors", "list": cloud.example.sponsors.json, "regions": []])
    #expect(await regions.snapshot.rdNode == nil)
    let file = FileManager.default.temporaryDirectory.appending(path: "rd-floor-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    try Data(#"{"sponsorSerial":1797500001}"#.utf8).write(to: file)
    let (newer, _) = await cloud.connected(file: file)
    #expect(await newer.rdGrant() == nil)
    #expect(await newer.snapshot.rdNode == nil)
  }

  @Test func refreshesMissingOrRefusedTokensOnceAndIgnoresWrongGeneration() async throws {
    let cloud = RDCloud()
    let (regions, _) = await cloud.connected()
    cloud.state.withLock { $0.token = cloud.example.ordinary }
    #expect(await regions.rdGrant() == nil)
    #expect(cloud.state.withLock { $0.exchanges } == 2)
    #expect(await regions.rdGrant(refresh: true) == nil)
    #expect(cloud.state.withLock { $0.exchanges } == 2)
    cloud.state.withLock {
      $0.now += 61; $0.token = cloud.example.token
    }
    let fresh = try #require(await regions.rdGrant(refresh: true))
    let credential = RelayToken.NodeToken(token: fresh.token, expiresAt: fresh.expiresAt)
    let node = fresh.node
    let next = RDNode(
      id: node.id, name: node.name, origin: node.origin, pin: node.pin, generation: node.generation + 1,
      maxStreams: node.maxStreams)
    #expect(RDGrant(node: next, credential: credential, now: cloud.example.date) == nil)
    #expect(RDGrant(node: node, credential: credential, now: fresh.expiresAt) == nil)
    #expect(await regions.rdGrant(refresh: true) == nil)
    #expect(cloud.state.withLock { $0.exchanges } == 3)
  }

  @Test func checksBothPoliciesAndTheUninterruptedSignIn() async throws {
    let cloud = RDCloud()
    let (regions, account) = await cloud.connected()
    let relay = HostRelay(id: "host", urls: [cloud.main], groups: [.community])
    #expect(await regions.rdAllowed(hostId: "h", hostRelay: relay))
    #expect(await !regions.rdAllowed(hostId: "h", hostRelay: HostRelay(id: "host", urls: ["https://own.test"])))
    await regions.hostOwnRelay("h", message: RelayOwnMessage(own: nil, groups: []))
    #expect(await !regions.rdAllowed(hostId: "h", hostRelay: relay))
    let before = try #require(await regions.rdGrant())
    await regions.setOfficialOnly(true)
    #expect(await regions.rdGrant() == nil)
    await regions.setOfficialOnly(false)
    let after = try #require(await regions.rdGrant())
    #expect(await !regions.rdValid(before))
    #expect(await regions.rdValid(after))
    await account.signOut()
    #expect(await !regions.rdValid(after))
    #expect(await regions.rdGrant() == nil)
    #expect(await regions.snapshot.rdNode == nil)
    _ = await account.signIn { [login = cloud.login] in login.approve($0) }
    let replacement = try #require(await regions.rdGrant())
    #expect(await !regions.rdValid(after))
    #expect(await regions.rdValid(replacement))
  }
}

extension TestHost {
  fileprivate func advertiseDesktopNode(_ main: String) {
    move(to: HostRelay(id: Relay.hostId(publicKey: key.publicKey), urls: [main], groups: [.community]))
  }

  fileprivate func move(to relay: HostRelay?) { self.relay = relay }
}

extension RDRegionTests {
  @Test(arguments: [
    "old-host", "old-catalog", "decline", "window-decline", "capacity", "two-nodes", "policy", "direct",
  ])
  func preparesOnlyAfterFallbackAndConsent(_ mode: String) async throws {
    let cloud = RDCloud()
    let (regions, account) = await cloud.connected()
    let id = try #require(account.pairingAccount.id)
    if mode == "old-catalog" { cloud.state.withLock { $0.sponsors = nil } }
    if mode == "two-nodes" { cloud.state.withLock { $0.sponsors = cloud.example.multiSponsors.json } }
    if mode == "policy" { await regions.setOfficialOnly(true) }
    let host = TestHost()
    await host.advertiseDesktopNode(cloud.main)
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    var features = mode == "old-host" ? [dataLaneFeature] : [dataLaneFeature, rdRelayFeature]
    if mode == "window-decline" { features.append(computerLiveFeature) }
    await host.offer(features: features)
    let address = DirectAddress(host: "192.168.1.10", port: 47123)
    if mode == "direct" { await host.advertise([address]) }
    let opened = Mutex(0)
    let control = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [address]),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key },
      relay: RemoteChannel.RelayAccess(
        main: cloud.main, token: { _ in nil }, regions: regions,
        open: { _, _ in throw TransportError.closed }),
      account: { id },
      connect: { _ in
        guard
          opened.withLock({
            $0 += 1; return $0 == 1 || mode == "direct"
          })
        else { throw TransportError.closed }
        return await host.connect()
      })
    for await message in control.messages() {
      if case .state(.connected) = message { break }
    }
    if mode == "direct" {
      let lane = try await ClientDataLane.dial(via: control)
      #expect(lane.routeKind == .lanDirect)
      lane.close()
      #expect(cloud.state.withLock { $0.exchanges } == 0)
    } else if mode == "window-decline" {
      let prompts = Mutex(0)
      do {
        let connection = try await ClientDataLane.openComputerLive(
          via: control, viewerId: UUID().uuidString.lowercased(),
          approveNode: { _ in
            prompts.withLock { $0 += 1 }
            return false
          })
        connection.lane.close()
        Issue.record("Declining a sponsored node must end the window dial")
      } catch let error as HostRequestError {
        #expect(error.computerLiveReason == "relay_declined")
      }
      #expect(prompts.withLock { $0 } == 1)
      #expect(await host.hellos.count == 1)
    } else {
      let prompts = Mutex(0)
      let viewer = RemoteDesktopBinarySession.open(via: control, approveNode: { node in
        if mode == "two-nodes" { #expect(node.id == cloud.example.secondId) }
        prompts.withLock { $0 += 1 }
        return mode != "decline"
      })
      var failure: DataLaneFailure?
      for await event in viewer.events {
        if case .error(let e) = event { failure = e.dataLaneFailure }
        if case .fallbackRpc = event { Issue.record("Unexpected RPC fallback") }
      }
      #expect(failure != nil)
      if mode == "capacity" { #expect(failure?.relay == .streams(3)) }
      if mode == "two-nodes" { #expect(failure?.relay == .streams(5)) }
      if mode == "old-host" { #expect(failure?.relay == .updateHost) }
      #expect(prompts.withLock { $0 } == (["decline", "capacity", "two-nodes"].contains(mode) ? 1 : 0))
    }
    let preparations = await host.desktopPreparations
    #expect(preparations.count == (["capacity", "two-nodes"].contains(mode) ? 1 : 0))
    if mode == "two-nodes" {
      #expect(preparations.first?["regionId"]?.stringValue == cloud.example.secondId)
      #expect(preparations.first?["generation"]?.intValue == 12)
    }
    await control.stop()
  }

  /// The answer may take a while, and a session that moved meanwhile would end the desktop with it.
  @Test func keepsItsPathWhileSomebodyIsAskedAboutTheNodeOfADesktop() async throws {
    let cloud = RDCloud()
    let (regions, account) = await cloud.connected()
    let id = try #require(account.pairingAccount.id)
    let host = TestHost()
    await host.advertiseDesktopNode(cloud.main)
    await host.speak(3)
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: [dataLaneFeature, rdRelayFeature])
    let dials = Mutex(0)
    let tries = Mutex(0)
    let control = RemoteChannel(
      host: KnownHost(
        name: "Studio", publicKey: host.key.publicKey, addresses: [DirectAddress(host: "192.168.1.10", port: 47123)]),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key },
      relay: RemoteChannel.RelayAccess(
        main: cloud.main, token: { _ in "kr1.main" }, regions: regions,
        open: { _, _ in
          tries.withLock { $0 += 1 }
          throw TransportError.closed
        }),
      account: { id }, timing: fastTiming,
      connect: { _ in
        let isFirst = dials.withLock { dials in
          dials += 1
          return dials == 1
        }
        guard isFirst else { throw TransportError.closed }
        return await host.connect()
      })
    for await message in control.messages() {
      if case .state(.connected) = message { break }
    }
    await control.comparePaths()
    #expect(tries.withLock { $0 } > 0)

    let asked = Mutex<[Int]>([])
    let viewer = RemoteDesktopBinarySession.open(via: control, approveNode: { _ in
      asked.withLock { asked in asked.append(tries.withLock { $0 }) }
      await control.comparePaths()
      asked.withLock { asked in asked.append(tries.withLock { $0 }) }
      return false
    })
    for await _ in viewer.events {}
    let counts = asked.withLock { $0 }
    try #require(counts.count == 2)
    #expect(counts[0] == counts[1])
    // The comparison was only put off.
    try await waitFor { tries.withLock { $0 } > counts[1] }
    await control.stop()
  }

  @Test(arguments: ["desktop-consent-timeout", "window-consent-timeout", "host-approval-timeout", "old-host-failed"])
  func reportsApprovalTimeoutAndFallsBackForOlderHosts(_ mode: String) async throws {
    let cloud = RDCloud()
    let (regions, account) = await cloud.connected()
    let id = try #require(account.pairingAccount.id)
    let time = DesktopClock()
    var timing = RemoteChannel.Timing()
    timing.desktop = time.clock
    let host = TestHost()
    await host.advertiseDesktopNode(cloud.main)
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    var features = [dataLaneFeature, rdRelayFeature]
    if mode == "window-consent-timeout" { features.append(computerLiveFeature) }
    await host.offer(features: features)
    if mode == "host-approval-timeout" { await host.setDesktopPrepareReason("approval-timeout") }
    if mode == "old-host-failed" { await host.setDesktopPrepareReason("failed") }
    let address = DirectAddress(host: "192.168.1.10", port: 47123)
    let opened = Mutex(0)
    let control = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [address]),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key },
      relay: RemoteChannel.RelayAccess(
        main: cloud.main, token: { _ in nil }, regions: regions,
        open: { _, _ in throw TransportError.closed }),
      account: { id }, timing: timing,
      connect: { _ in
        guard
          opened.withLock({
            $0 += 1; return $0 == 1
          })
        else { throw TransportError.closed }
        return await host.connect()
      })
    for await message in control.messages() {
      if case .state(.connected) = message { break }
    }

    let promptCancelled = Mutex(false)
    let prompts = Mutex(0)

    if mode == "window-consent-timeout" {
      do {
        let connection = try await ClientDataLane.openComputerLive(
          via: control,
          viewerId: UUID().uuidString.lowercased(),
          approveNode: { _ in
            prompts.withLock { $0 += 1 }
            return await withTaskCancellationHandler {
              try? await Task.sleep(for: .seconds(10))
              return true
            } onCancel: {
              promptCancelled.withLock { $0 = true }
            }
          },
          approvalTimeout: .milliseconds(40))
        connection.lane.close()
        Issue.record("Timed out approval must end the window dial")
      } catch let error as HostRequestError {
        #expect(error.dataLaneFailure?.relay == .approvalTimeout)
        #expect(error.computerLiveReason == "relay_approval_timeout")
      }
      #expect(prompts.withLock { $0 } == 1)
      #expect(promptCancelled.withLock { $0 })
      #expect(await host.desktopPreparations.isEmpty)
    } else {
      let nodeName = Mutex("")
      let viewer = RemoteDesktopBinarySession.open(
        via: control,
        approvalTimeout: mode == "desktop-consent-timeout" ? .milliseconds(50) : .seconds(10),
        approveNode: { node in
          prompts.withLock { $0 += 1 }
          nodeName.withLock { $0 = node.name }
          if mode == "desktop-consent-timeout" {
            return await withTaskCancellationHandler {
              try? await Task.sleep(for: .seconds(10))
              return true
            } onCancel: {
              promptCancelled.withLock { $0 = true }
            }
          }
          return true
        })
      if mode == "old-host-failed" {
        // It may reach the node a moment later, which is tried for twenty seconds.
        try await waitFor { await host.desktopPreparations.count == 1 }
        try await time.pass(.milliseconds(999))
        #expect(await host.desktopPreparations.count == 1)
        for number in 2...6 {
          try await time.pass(.seconds(number == 2 ? 0.001 : Double(1 << (number - 2))))
          try await waitFor { await host.desktopPreparations.count == number }
        }
      }
      var failure: DataLaneFailure?
      for await event in viewer.events {
        if case .error(let e) = event { failure = e.dataLaneFailure }
        if case .fallbackRpc = event { Issue.record("Unexpected RPC fallback") }
      }
      let relay = try #require(failure?.relay)
      #expect(prompts.withLock { $0 } == 1)
      switch mode {
      case "desktop-consent-timeout":
        #expect(relay == .approvalTimeout)
        #expect(promptCancelled.withLock { $0 })
        #expect(await host.desktopPreparations.isEmpty)
      case "host-approval-timeout":
        #expect(relay == .approvalTimeout)
        #expect(await host.desktopPreparations.count == 1)
      case "old-host-failed":
        #expect(relay == .nodeFailed(nodeName.withLock { $0 }))
        #expect(await host.desktopPreparations.count == 6)
      default:
        Issue.record("Unexpected mode \(mode)")
      }
    }
    await control.stop()
  }
}

/// What a viewer's session says, kept as it comes.
private final class Viewing: Sendable {
  private final class Events: Sendable {
    let list = Mutex<[RemoteDesktopBinaryInbound]>([])
    let log = Mutex<[String]>([])
  }

  let session: RemoteDesktopBinarySession
  private let events = Events()
  private let reading: Task<Void, Never>

  init(_ open: (_ log: @escaping @Sendable (TraceLine) -> Void) -> RemoteDesktopBinarySession) {
    let events = events
    session = open { line in events.log.withLock { $0.append(line.text) } }
    reading = Task { [session] in
      for await event in session.events { events.list.withLock { $0.append(event) } }
    }
  }

  deinit {
    reading.cancel()
    session.close()
  }

  private var all: [RemoteDesktopBinaryInbound] { events.list.withLock { $0 } }
  /// What it told the log.
  var log: [String] { events.log.withLock { $0 } }
  /// What the computer calls the viewer that was opened last.
  var viewerId: String? { session.viewerIds.last }
  var pictures: Int { all.filter { if case .video = $0 { true } else { false } }.count }
  var error: HostRequestError? {
    all.compactMap { if case .error(let error) = $0 { error } else { nil } }.first
  }
  /// How it ended, as the app tells the rule that opens it again; nil while it is open.
  var ending: RemoteDesktopReconnect.Ending? {
    all.compactMap {
      switch $0 {
      case .error(let error): .init(error)
      case .closed(let reason, let dropped, let route):
        .init(reason: reason, transportDropped: dropped, routeKind: route)
      case .control(.sessionClosed(_, let reason, _)): .init(reason)
      default: nil
      }
    }.first
  }
  /// Whether the computer's owner ended it, as far as this side knows.
  var isEndedByOwner: Bool {
    switch all.last {
    case .closed(let reason, _, _): reason == .hostDisconnected
    case .control(.sessionClosed(_, let reason, _)): reason == .hostDisconnected
    default: false
    }
  }
  /// Whether the picture has stopped while the computer has yet to say if it ended it.
  var isAsking: Bool { ending == nil && all.contains { if case .asking = $0 { true } else { false } } }
  /// What the computer let it do, in order, as it opened or after, and who was in control.
  var modes: [(mode: RemoteDesktopMode, controller: RemoteDesktopControllerInfo?, viewerId: String, isFirst: Bool)] {
    all.compactMap {
      switch $0 {
      case .control(.sessionReady(let id, let mode?, _, _, _, _, _, _, let controller, _, _, _)):
        (mode, controller, id, true)
      case .control(.modeChanged(let id, let mode, let controller)): (mode, controller, id, false)
      default: nil
      }
    }
  }
  /// Whether another one follows it by itself.
  @MainActor var comesBack: Bool {
    let rule = RemoteDesktopReconnect(readiness: { .over }, isAllowed: { true }, open: {}, giveUp: {})
    defer { rule.stop() }
    if pictures > 0 { rule.pictureCame() }
    return ending.map(rule.ended) ?? false
  }
}

/// A phone whose session goes over a relay that carries no picture, so a picture comes through a
/// node or peer to peer, with the same computer behind each way.
private final class NodeBench: Sendable {
  /// What the phone's owner chose.
  final class Phone: Sendable {
    let relayOn = Mutex(true)
    let account = Mutex<String?>(nil)
    /// What the owner says to a node, or nil as long as they say nothing.
    let answer = Mutex<Bool?>(true)
    /// The nodes the owner was asked about, in order, and the last one they agreed to, which the app
    /// remembers.
    let asked = Mutex<[RDNode]>([])
    let agreed = Mutex<RDNode?>(nil)
    /// How often it was looked up whether they had agreed to one, once that was known.
    let lookups = Mutex(0)
    /// How often a question was taken back.
    let withdrawn = Mutex(0)

    func hasAgreed(to node: RDNode) -> Bool {
      lookups.withLock { $0 += 1 }
      return agreed.withLock { $0 == node }
    }

    func ask(about node: RDNode) async -> Bool {
      let accepted = await reply(to: node)
      if accepted { agreed.withLock { $0 = node } }
      return accepted
    }

    func reply(to node: RDNode) async -> Bool {
      asked.withLock { $0.append(node) }
      while true {
        if let answer = answer.withLock({ $0 }) { return answer }
        guard (try? await Task.sleep(for: .milliseconds(5))) != nil else {
          withdrawn.withLock { $0 += 1 }
          return false
        }
      }
    }
  }

  /// Whether the two know peer to peer, and what becomes of a punch.
  enum P2P: Equatable {
    case unknown
    case known(FakePeers.Fate)
    static let blocked = P2P.known(.fails)
    static let open = P2P.known(.opens)
    static let hanging = P2P.known(.hangs)
  }

  let cloud = RDCloud()
  let phone = Phone()
  let regions: RelayRegionService
  let account: YuyuAccount
  let host = TestHost()
  let relays = FakeRelays()
  let desktop: FakeDesktop
  let node: FakeNode
  let peers: FakePeers
  let control: RemoteChannel
  let recorder: Recorder
  /// What the ways to the desktop go by, which stands still until a test turns it.
  let time = DesktopClock()

  /// Nothing answers at `addresses`. The node ends a viewer with `gone` once the computer's end went.
  /// `readsReplaces` is for a computer that reads which viewer another takes the place of.
  init(
    timing: RemoteChannel.Timing = fastTiming, p2p: P2P = .unknown, addresses: [DirectAddress] = [], gone: Int = 1000,
    readsReplaces: Bool = false
  ) async throws {
    var timing = timing
    timing.desktop = time.clock
    (regions, account) = await cloud.connected()
    let id = try #require(account.pairingAccount.id)
    phone.account.withLock { $0 = id }
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.speak(3)
    await host.advertise(addresses)
    await host.advertiseDesktopNode(cloud.main)
    await host.offer(
      features: [dataLaneFeature, rdRelayFeature] + (p2p == .unknown ? [] : [P2PConstants.dataFeature])
        + (readsReplaces ? [desktopReplacesFeature] : []))
    await host.setDesktopPrepareReason(nil)
    desktop = FakeDesktop(key: host.key)
    if readsReplaces { desktop.readReplaces() }
    node = FakeNode(desktop, gone: gone)
    peers = FakePeers(desktop)
    if case .known(let fate) = p2p { peers.punches(fate) }
    let relay = try #require(await host.relay)
    relays.online(relay.id, host: host)
    var access = RemoteChannel.RelayAccess(
      main: cloud.main, token: { _ in "token-a" }, regions: regions,
      allowed: { [phone] in phone.relayOn.withLock { $0 } }, open: relays.open)
    access.node = node.system(now: { [cloud] in cloud.state.withLock { $0.now } })
    control = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: addresses, relay: relay),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key }, relay: access,
      account: { [phone] in phone.account.withLock { $0 } }, timing: timing, peers: p2p == .unknown ? nil : peers,
      connect: { _ in throw TransportError.closed })
    recorder = Recorder(control.messages())
    try await recorder.until { $0.states.last == .connected }
  }

  /// How often the node was asked for anything, or the computer about it.
  var nodeContacts: Int { get async { await node.requests + host.desktopPreparations.count } }

  /// Opens a viewer.
  func watch(
    after last: RemoteDesktopBinarySession.Route? = nil, claim: RemoteDesktopControlClaim = .init(),
    takeOver: Bool = false, keepalive: ClientDataLane.Keepalive = .desktop
  ) -> Viewing {
    Viewing { log in
      RemoteDesktopBinarySession.open(
        via: control,
        params: RemoteDesktopBinaryOpenParams(mode: claim.mode, takeOver: takeOver, replaces: claim.replaces),
        after: last, approvalTimeout: .seconds(10), keepalive: keepalive,
        approveNode: { [phone] in await phone.ask(about: $0) },
        isNodeApproved: { [phone] in phone.hasAgreed(to: $0) }, log: log)
    }
  }

  /// Opens a viewer and waits until it punches and has found the node: from then on it goes by the
  /// time and by what a test has happen.
  func punching() async throws -> Viewing {
    let (punches, lookups) = (peers.count, phone.lookups.withLock { $0 })
    let viewer = watch()
    try await waitFor { peers.count == punches + 1 && phone.lookups.withLock { $0 } == lookups + 1 }
    return viewer
  }

  /// Opens a viewer and waits for its picture.
  func watched(after last: RemoteDesktopBinarySession.Route? = nil) async throws -> Viewing {
    let viewer = watch(after: last)
    try await waitFor { viewer.pictures == 1 }
    return viewer
  }

  /// Drops the session's connection, once both sides counted what went over it, and the phone gets
  /// through no more.
  func loseSession() async throws {
    #expect(try await control.request("echo", 0) == 0)
    relays.set(.down, for: cloud.main)
    await host.drop()
    try await recorder.until { $0.states.last == .reconnecting }
  }

  /// The same, until `away` has run.
  func dropSession(while away: () async throws -> Void = {}) async throws {
    let resumes = recorder.resumes
    try await loseSession()
    try await away()
    relays.set(.up, for: cloud.main)
    try await recorder.until { $0.resumes == resumes + 1 && $0.states.last == .connected }
  }

  /// Something on this side after which it may not have a picture any more.
  func withdraw(_ change: String) async {
    switch change {
    case "signed-out", "other-account":
      phone.account.withLock { $0 = change == "signed-out" ? nil : "account-2" }
      await control.accountChanged()
    case "relay-off":
      phone.relayOn.withLock { $0 = false }
      await control.relayChanged()
    case "official-only": await regions.setOfficialOnly(true)
    case "off-the-list":
      cloud.state.withLock { $0.sponsors = nil }
      _ = await regions.rdGrant()
    case "refused": node.close(RDRelayDial.withdrawn)
    default: Issue.record("Unknown change \(change)")
    }
  }
}

/// The desktop as the app shows it: the rule opens it again by the way it came, at ten times the pace.
@MainActor private final class Screen {
  private let bench: NodeBench
  private(set) var viewers: [Viewing] = []
  /// Whether it is left to the user.
  private(set) var isOver = false
  private var claim = RemoteDesktopControlClaim()
  /// The one that shows the desktop, or is to.
  private var current: Viewing?
  private var following: Task<Void, Never>?
  private var rule: RemoteDesktopReconnect!

  init(_ bench: NodeBench) {
    self.bench = bench
    let start = ContinuousClock.now
    rule = RemoteDesktopReconnect(
      clock: RemoteDesktopWatchdogClock(
        now: { (ContinuousClock.now - start) * 10 }, sleep: { try await Task.sleep(for: $0 / 10) }),
      readiness: { await bench.control.checkedReadiness() }, isAllowed: { true },
      open: { [weak self] in self?.open() }, giveUp: { [weak self] in self?.isOver = true })
    open()
  }

  /// How many viewers had a picture.
  var pictures: Int { viewers.filter { $0.pictures > 0 }.count }

  /// The user has it opened anew.
  func reconnect() {
    rule.stop()
    letGo()
    claim.openedByUser()
    isOver = false
    open()
  }

  /// The user wants the control.
  func takeOver() {
    claim.asked(for: .control)
    current?.session.send(.sessionTakeOver)
  }

  /// The app goes to the background, or is back.
  func setActive(_ active: Bool) {
    guard !active else { return rule.resume() }
    rule.stop()
    letGo()
  }

  private func letGo() {
    following?.cancel()
    claim.left(current?.session.viewerToReplace)
    current?.session.close()
    current = nil
  }

  private func open() {
    letGo()
    let viewer = bench.watch(after: viewers.last { $0.pictures > 0 }?.session.route, claim: claim)
    current = viewer
    viewers.append(viewer)
    following = Task { await follow(viewer) }
  }

  private func follow(_ viewer: Viewing) async {
    var (modes, hasPicture) = (0, false)
    while !Task.isCancelled {
      let ending = viewer.ending
      for given in viewer.modes.dropFirst(modes) {
        modes += 1
        let goesOn = claim.granted(
          given.mode, controller: given.controller, own: Set(viewers.flatMap(\.session.viewerIds)),
          isReplacing: viewer.session.isReplacing(given.viewerId))
        if goesOn, given.isFirst { viewer.session.send(.sessionTakeOver) }
      }
      if !hasPicture, viewer.pictures > 0 {
        hasPicture = true
        rule.pictureCame()
      }
      if let ending {
        letGo()
        isOver = !rule.ended(ending)
        return
      }
      try? await Task.sleep(for: .milliseconds(5))
    }
  }
}

extension RDRegionTests {
  @Test(arguments: ["resume", "asking", "unchanged"])
  func answersForTheSameDesktopConnectionOnly(_ change: String) async throws {
    var timing = fastTiming
    timing.waitingAnswer = .seconds(60)
    let bench = try await NodeBench(timing: timing)
    let viewer = try await bench.watched()
    let original = try #require(bench.phone.agreed.withLock { $0 })
    bench.cloud.state.withLock { $0.sponsors = bench.cloud.example.multiSponsors.json }
    let target = try #require(await bench.regions.rdGrant()?.node)
    try #require(original.id != target.id)
    let contacts = await bench.nodeContacts
    let request = try #require(RDNodeSwitch(via: bench.control, from: viewer.session))
    bench.phone.answer.withLock { $0 = nil }
    let pending = Task {
      try await request.awaitApproval(target) { await bench.phone.reply(to: $0) }
    }
    defer { pending.cancel() }
    try await waitFor { bench.phone.asked.withLock { $0.last == target } }
    switch change {
    case "resume":
      let returning = try #require(RDNodeSwitch(via: bench.control, from: nil))
      try await bench.dropSession {
        #expect(!request.isCurrent)
        #expect(RDNodeSwitch(via: bench.control, from: nil) == nil)
      }
      #expect(!returning.isCurrent)
      #expect(viewer.ending == nil)
    case "asking":
      await bench.host.silence()
      bench.desktop.closeStreams()
      try await waitFor { viewer.isAsking }
    default: break
    }
    bench.phone.answer.withLock { $0 = true }
    let outcome = try await pending.value
    if case .answered(true) = outcome {
      bench.phone.agreed.withLock { $0 = target }
      let next = bench.watch(after: .switching(to: target))
      try await waitFor { next.ending != nil || next.pictures > 0 }
      next.session.close()
    } else if case .timedOut = outcome {
      Issue.record("The prompt received an answer")
    }
    if change == "unchanged" {
      #expect(bench.phone.hasAgreed(to: target))
      #expect(await bench.nodeContacts > contacts)
    } else {
      #expect(bench.phone.hasAgreed(to: original))
      #expect(await bench.nodeContacts == contacts)
      #expect(bench.node.dials == 1)
    }
    viewer.session.close()
    await bench.control.stop()
  }

  /// The picture has a connection of its own, so the session coming back finds it where it was.
  @Test func keepsThePictureAndItsInputWhileTheSessionResumes() async throws {
    let bench = try await NodeBench()
    let viewer = try await bench.watched()
    bench.cloud.state.withLock { $0.sponsors = bench.cloud.example.multiSponsors.json }
    for number in 1...4 {
      let typed = RemoteDesktopInputEvent.text("\(number)")
      try await bench.dropSession {
        // The list has another node now, and names this one still.
        #expect(await bench.regions.rdGrant()?.node.id == bench.cloud.example.secondId)
        viewer.session.send(.input(typed))
        try await waitFor { bench.desktop.heard.last?["event"] == typed.json }
      }
    }
    #expect(viewer.ending == nil)
    #expect(bench.node.dials == 1)
    #expect(bench.phone.asked.withLock { $0.count } == 1)

    // The computer knows it on the connection the session went on with.
    viewer.session.close()
    try await waitFor { await bench.host.desktopCancels.count == 1 }
    #expect(await bench.host.desktopCancels.first?.viewerId == viewer.viewerId)
    #expect(await bench.host.desktopCancels.first?.hellos == 5)
    await bench.control.stop()
  }

  @Test func tellsTheComputerOnceItIsBackOfAPictureClosedMeanwhile() async throws {
    let bench = try await NodeBench()
    let viewer = try await bench.watched()
    try await bench.dropSession {
      viewer.session.close()
      try await waitFor { !bench.desktop.isWatched }
    }
    try await waitFor { await bench.host.desktopCancels.count == 1 }
    #expect(await bench.host.desktopCancels.first?.viewerId == viewer.viewerId)
    #expect(await bench.host.desktopCancels.first?.hellos == 2)
    await bench.control.stop()
  }

  /// `unanswered`: the round that names the session is still under way as its time is up.
  @Test(arguments: ["expired", "unanswered", "forgotten"], [false, true])
  func endsThePictureOnceTheSessionIsOver(_ how: String, p2p: Bool) async throws {
    var timing = fastTiming
    if how != "forgotten" { timing.resume = .milliseconds(200) }
    let bench = try await NodeBench(timing: timing, p2p: p2p ? .open : .unknown)
    let viewer = try await bench.watched()
    #expect(viewer.session.routeKind == (p2p ? .p2p : .rdRelay))
    if how == "forgotten" {
      await bench.host.forgetSessions()
    } else {
      bench.relays.set(how == "expired" ? .down : .silent, for: bench.cloud.main)
    }
    await bench.host.drop()
    try await waitFor(within: .milliseconds(1200)) { viewer.ending != nil }
    #expect(viewer.ending == .lost)
    try await waitFor { !bench.desktop.isWatched }
    await bench.control.stop()
  }

  @Test(
    arguments: ["signed-out", "other-account", "relay-off", "official-only", "off-the-list", "refused"], [false, true])
  func endsAtOnceAPictureThisPhoneMayNotHaveAnyMore(_ change: String, away: Bool) async throws {
    let bench = try await NodeBench()
    let viewer = try await bench.watched()
    if away { try await bench.loseSession() }
    #expect(viewer.ending == nil)
    await bench.withdraw(change)
    try await waitFor { viewer.ending != nil && !bench.desktop.isWatched }
    #expect(await !viewer.comesBack)
    await bench.control.stop()
  }

  /// It says so as the session resumes, or whenever it changes.
  @Test(arguments: ["no-nodes", "other-relay", "no-relay"], [false, true])
  func endsAtOnceAPictureTheComputerAllowsNoMore(_ change: String, away: Bool) async throws {
    let bench = try await NodeBench()
    let viewer = try await bench.watched()
    var relay = await bench.host.relay
    switch change {
    case "no-nodes": relay?.groups = []
    case "other-relay": relay?.id = Relay.hostId(publicKey: NoiseKeyPair().publicKey)
    default: relay = nil
    }
    if away {
      try await bench.dropSession { await bench.host.move(to: relay) }
    } else if change == "no-nodes" {
      try await bench.host.send(["type": "relay.own", "own": .null, "groups": []])
    } else {
      try await bench.host.send(
        ["type": "relay", "relay": relay.map { ["id": .string($0.id), "urls": [.string($0.urls[0])]] } ?? .null])
    }
    try await waitFor { viewer.ending != nil && !bench.desktop.isWatched }
    #expect(await !viewer.comesBack)
    try await waitFor { await bench.host.desktopCancels.count == 1 }
    #expect(await bench.host.desktopCancels.first?.hellos == (away ? 2 : 1))
    await bench.control.stop()
  }

  /// Older computers end the picture with each connection of the session. One that is slow to
  /// answer has the session go under the tries to bring it back too, which count for nothing.
  @Test func bringsThePictureBackHoweverOftenTheSessionDrops() async throws {
    let bench = try await NodeBench(p2p: .blocked)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    for number in 2...5 {
      try await bench.dropSession { bench.desktop.endAll() }
      try await waitFor { await screen.pictures == number }
    }
    await bench.host.holdDesktops(true)
    try await bench.dropSession { bench.desktop.endAll() }
    for number in 6...9 {
      try await waitFor { await bench.host.desktopPreparations.count == number }
      await bench.host.drop()
    }
    await bench.host.holdDesktops(false)
    try await waitFor { await screen.pictures == 6 }

    let viewers = await screen.viewers
    #expect(viewers.count == 10)
    #expect(viewers[0].session.dialStages == [.punchingP2p, .dialingRelay])
    // Each goes straight to the node there was a yes for, which is not asked about again.
    #expect(viewers.dropFirst().allSatisfy { $0.session.dialStages == [.dialingRelay] })
    let asked = bench.phone.asked.withLock { $0 }
    #expect(asked.allSatisfy { $0 == asked[0] })
    await bench.control.stop()
  }

  /// The node says no more than that the computer's end went. A computer that still answers where
  /// the picture was opened ended it itself.
  @Test(arguments: FakeNode.goneCodes) func leavesAPictureTheComputerEndedToTheUser(_ code: Int) async throws {
    let bench = try await NodeBench(gone: code)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    bench.desktop.endAll()
    try await waitFor { await screen.isOver }
    #expect(await screen.viewers.count == 1)
    await bench.control.stop()
  }

  /// Any other comes back by itself: an older computer ends the picture as the session goes on with
  /// another connection, and one whose line went loses both. None is opened on a connection that does
  /// not answer.
  @Test(arguments: ["moved", "gone", "silent", "cut"], FakeNode.goneCodes)
  func bringsBackAPictureThatEndedWithTheSessionsConnection(_ session: String, code: Int) async throws {
    var timing = fastTiming
    timing.waitingAnswer = .milliseconds(500)
    let bench = try await NodeBench(timing: timing, gone: code)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    switch session {
    case "moved":
      try await bench.dropSession()
      bench.desktop.endAll()
    case "gone": try await bench.dropSession { bench.desktop.endAll() }
    default:
      await bench.host.silence()
      if session == "cut" { bench.node.close(nil) } else { bench.desktop.endAll() }
    }
    try await waitFor { await screen.pictures == 2 }
    #expect(await screen.viewers.count == 2)
    await bench.control.stop()
  }

  /// The computer's last word may stay behind on a connection that is full, whose streams close all
  /// the same. Whether it ended the picture is asked there too.
  @Test(arguments: [true, false]) func asksAboutAPictureClosedOnAConnectionThatStays(answers: Bool) async throws {
    var timing = fastTiming
    timing.waitingAnswer = .milliseconds(500)
    let bench = try await NodeBench(timing: timing, p2p: .open)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    if !answers { await bench.host.silence() }
    bench.desktop.closeStreams()
    try await waitFor { if answers { await screen.isOver } else { await screen.pictures == 2 } }
    #expect(await screen.pictures == (answers ? 1 : 2))
    await bench.control.stop()
  }

  /// That a line went may show first in what does not get out, which is not the computer's doing.
  @Test func bringsBackAPictureWhoseLineTakesNothingMore() async throws {
    let bench = try await NodeBench(p2p: .open)
    let viewer = try await bench.watched()
    bench.peers.take(only: 0)
    viewer.session.send(.input(.text("1")))
    try await waitFor { viewer.ending != nil }
    #expect(viewer.ending == .lost)
    try await waitFor { !bench.desktop.isWatched }
    await bench.control.stop()
  }

  /// The app hears of it as soon as the computer is asked, which may take its time to answer.
  @Test func tellsThatTheComputerIsAskedAboutAPicture() async throws {
    var timing = fastTiming
    timing.waitingAnswer = .seconds(60)
    let bench = try await NodeBench(timing: timing, p2p: .open)
    let viewer = try await bench.watched()
    await bench.host.silence()
    bench.desktop.closeStreams()
    try await waitFor { viewer.isAsking }
    // Nothing is left to ask on once the session's connection goes.
    await bench.host.drop()
    try await waitFor { viewer.ending != nil }
    #expect(await viewer.comesBack)
    await bench.control.stop()
  }

  /// Nor is another way tried for one the computer ended, be it the first or one that comes back.
  @Test(arguments: FakeDesktop.Point.allCases, FakeNode.goneCodes)
  func leavesAPictureEndedWhileItOpensToTheUser(at point: FakeDesktop.Point, code: Int) async throws {
    for again in [false, true] {
      let bench = try await NodeBench(p2p: .blocked, gone: code)
      let last = again ? try await bench.watched().session.route : nil
      let dials = bench.node.dials
      bench.desktop.endViewers(at: point)
      let viewer = bench.watch(after: last)
      try await waitFor { viewer.ending != nil }
      #expect(viewer.ending == .over, "again: \(again)")
      #expect(bench.node.dials == dials + 1, "again: \(again)")
      await bench.control.stop()
    }
  }

  /// What the computer said before its end went counts, though the session cannot be asked.
  @Test(arguments: FakeNode.goneCodes) func hearsTheComputersLastWord(_ code: Int) async throws {
    let bench = try await NodeBench(gone: code)
    let viewer = try await bench.watched()
    try await bench.loseSession()
    try await bench.desktop.say(
      ["type": "session.closed", "viewerId": .string(try #require(viewer.viewerId)), "reason": "kicked_by_owner"])
    bench.desktop.endAll()
    try await waitFor { viewer.ending != nil }
    #expect(viewer.ending == .over)
    await bench.control.stop()
  }

  /// Nor need it be asked when that word stayed behind and its streams said why they closed.
  @Test(arguments: [FakeDesktop.Word.streams, .oneStream])
  func readsWhatItsStreamsClosedFor(_ word: FakeDesktop.Word) async throws {
    let bench = try await NodeBench(p2p: .open)
    let viewer = try await bench.watched()
    try await bench.loseSession()
    try await bench.desktop.disconnect(telling: word)
    try await waitFor { viewer.ending != nil }
    #expect(viewer.ending == .over)
    #expect(viewer.isEndedByOwner)
    await bench.control.stop()
  }

  /// Control that the computer's owner took does not come back with the picture.
  @Test(arguments: [false, true]) func bringsThePictureBackInControlUnlessItWasTaken(_ isTaken: Bool) async throws {
    let bench = try await NodeBench()
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    let viewer = try #require(await screen.viewers.first)
    if isTaken {
      try await bench.desktop.say(
        [
          "type": "mode.changed", "viewerId": .string(try #require(viewer.viewerId)), "mode": "view",
          "activeController": nil,
        ])
      try await waitFor { viewer.modes.last?.mode == .view }
    }
    bench.node.close(nil)
    try await waitFor { await screen.pictures == 2 }
    #expect(bench.desktop.openings.map { $0["mode"] } == ["control", isTaken ? "view" : "control"])
    await bench.control.stop()
  }

  /// What took the picture took the session's connection too, which only shows once it is asked.
  @Test func opensThePictureAgainOnlyOnceTheComputerAnswers() async throws {
    var timing = fastTiming
    timing.waitingAnswer = .milliseconds(500)
    let bench = try await NodeBench(timing: timing)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    await bench.host.silence()
    bench.desktop.endAll()
    try await waitFor { await screen.pictures == 2 }
    #expect(await screen.viewers.count == 2)

    // A try on a connection that is dead already ends with it, not after its own time.
    await bench.host.silence()
    let viewer = bench.watch()
    try await waitFor { viewer.ending != nil }
    #expect(viewer.ending == .cut)
    await bench.control.stop()
  }

  @Test func goesBackToItsNodeAndAsksAboutAnother() async throws {
    let bench = try await NodeBench(p2p: .blocked)
    let first = try await bench.watched()
    bench.node.close(nil)
    try await waitFor { first.ending == .lost }

    // Another node is the better one for a new picture.
    bench.cloud.state.withLock { $0.sponsors = bench.cloud.example.multiSponsors.json }
    await bench.regions.setPreference(.official(id: bench.cloud.example.secondId))
    let second = try await bench.watched(after: first.session.route)
    #expect(second.session.dialStages == [.dialingRelay])
    bench.node.close(nil)
    try await waitFor { second.ending == .lost }

    // The list takes the first one back.
    let node = bench.phone.asked.withLock { $0[0] }
    let official = try bench.cloud.signOfficial([
      [
        "id": .string(node.id), "url": "https://192.0.2.9:34443", "name": "Official", "pin": .string(node.pin),
        "state": "active", "group": "official",
      ]
    ])
    bench.cloud.state.withLock { $0.official = official }
    let third = bench.watch(after: second.session.route)
    try await bench.time.pass(RDViewerRace.headStart)
    try await waitFor { third.pictures == 1 }
    #expect(third.session.dialStages == [.punchingP2p, .dialingRelay])
    let example = bench.cloud.example
    #expect(bench.phone.asked.withLock { $0.map(\.id) } == [example.regionId, example.secondId])
    await bench.control.stop()
  }

  /// The node may count the connection that just went for a while. Its bandwidth does not come back.
  @Test func givesAFullNodeAMomentAndLeavesOneWithoutBandwidth() async throws {
    let bench = try await NodeBench(p2p: .blocked)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    bench.node.refuse([4431, 4431])
    bench.node.close(nil)
    try await waitFor { await screen.pictures == 2 }
    #expect(bench.node.dials == 4)

    bench.node.refuse([4430])
    bench.node.close(nil)
    try await waitFor { await screen.isOver }
    let name = bench.phone.asked.withLock { $0[0].name }
    #expect(await screen.viewers.last?.error?.dataLaneFailure?.relay == .bandwidth(name))
    // The ways that failed before are not tried after the node's answer.
    #expect(await screen.viewers.last?.session.dialStages == [.dialingRelay])
    #expect(bench.node.dials == 5)
    await bench.control.stop()
  }

  @Test func triesTheOtherWaysOnceItsNodeIsGone() async throws {
    let bench = try await NodeBench(p2p: .blocked)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    bench.node.setDown(true)
    bench.node.close(nil)
    try await waitFor { await screen.viewers.count == 2 }
    try await waitFor { await screen.viewers.last?.session.dialStages == [.punchingP2p, .dialingRelay] }
    // The node is back a moment later.
    bench.node.setDown(false)
    try await bench.time.pass(RDViewerRace.nodeAgain)
    try await waitFor { await screen.pictures == 2 }
    #expect(await screen.viewers.count == 2)
    #expect(bench.phone.asked.withLock { $0.count } == 1)
    await bench.control.stop()
  }

  /// A connection may carry nothing any more and still look open.
  @Test func noticesThatThePictureStoppedComing() async throws {
    let bench = try await NodeBench()
    let viewer = bench.watch(keepalive: .init(quiet: .milliseconds(200), answer: .milliseconds(300)))
    try await waitFor { viewer.pictures == 1 }
    // Nothing moves on the desktop, but its computer answers.
    try await Task.sleep(for: .milliseconds(700))
    #expect(viewer.ending == nil)
    bench.desktop.silence()
    try await waitFor { viewer.ending != nil }
    #expect(viewer.ending == .lost)
    await bench.control.stop()
  }

  @Test func keepsAPicturePeerToPeerAndGoesBackThatWayFirst() async throws {
    let bench = try await NodeBench(p2p: .open, addresses: [DirectAddress(host: "192.168.1.10", port: 47123)])
    let first = try await bench.watched()
    #expect(first.session.dialStages == [.dialingDirect, .punchingP2p])
    for _ in 1...2 { try await bench.dropSession() }
    #expect(first.ending == nil)

    bench.peers.closeAll()
    try await waitFor { first.ending != nil }
    #expect(first.ending == .lost)
    let second = try await bench.watched(after: first.session.route)
    #expect(second.session.dialStages == [.punchingP2p])
    #expect(bench.peers.count == 2)
    #expect(bench.node.dials == 0)
    await bench.control.stop()
  }

  /// The relay the session came by led the two to each other.
  @Test(arguments: ["signed-out", "other-account", "relay-off"], [false, true])
  func endsAtOnceAPicturePeerToPeerWithTheRelay(_ change: String, away: Bool) async throws {
    let bench = try await NodeBench(p2p: .open)
    let viewer = try await bench.watched()
    if away { try await bench.loseSession() }
    #expect(viewer.ending == nil)
    await bench.withdraw(change)
    try await waitFor { viewer.ending != nil && !bench.desktop.isWatched }
    await bench.control.stop()
  }

  @Test func closesTheOldRelayAndPeerWhenADataLaneNamesTheNewAccountFirst() async throws {
    let bench = try await NodeBench(p2p: .open)
    let viewer = try await bench.watched()
    let socket = try #require(bench.relays.sockets.first)
    #expect(!socket.isClosed)
    bench.phone.account.withLock { $0 = "account-2" }
    let lane = try await ClientDataLane.dial(via: bench.control, policy: .noOfficial)
    defer { lane.close() }
    await bench.control.accountChanged()
    #expect(socket.isClosed)
    try await waitFor { viewer.ending != nil && lane.isClosed && !bench.desktop.isWatched }
    await bench.control.stop()
  }

  /// A redial may name the new account before the channel is told of the change.
  @Test func endsAPicturePeerToPeerOnceARedialNamesAnotherAccount() async throws {
    let bench = try await NodeBench(p2p: .open)
    let viewer = try await bench.watched()
    try await bench.loseSession()
    #expect(viewer.ending == nil)
    bench.phone.account.withLock { $0 = "account-2" }
    // The first of these may have begun before the change.
    let dials = bench.relays.opened.count
    try await waitFor { bench.relays.opened.count >= dials + 2 }
    #expect(bench.peers.open == 0)
    await bench.control.accountChanged()
    try await waitFor { viewer.ending != nil && !bench.desktop.isWatched }
    await bench.control.stop()
  }

  @Test func replacesOnlyTheOldPeerBeforeTheAccountChangeNotification() async throws {
    let bench = try await NodeBench(p2p: .open)
    let old = try await bench.control.openP2pDataTransport()
    defer { old.close() }
    try await bench.dropSession()
    #expect(bench.peers.open == 1)

    bench.phone.account.withLock { $0 = "account-2" }
    try await bench.dropSession()
    #expect(await bench.host.hellos.last?["account"] == "account-2")
    #expect(bench.peers.open == 0)

    let current = try await bench.control.openP2pDataTransport()
    defer { current.close() }
    await bench.control.accountChanged()
    #expect(bench.peers.open == 1)
    #expect(try await bench.control.request("echo", "alive") == "alive")
    await bench.control.stop()
  }
}

/// A picture that comes back to a computer that reads whose place it takes, which decides by what its
/// owner did to that one. Older ones are asked, and told nothing.
extension RDRegionTests {
  @Test(arguments: [true, false]) func tellsTheComputerWhosePlaceItTakes(readsReplaces: Bool) async throws {
    let bench = try await NodeBench(readsReplaces: readsReplaces)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    for number in 2...3 {
      bench.node.close(nil)
      try await waitFor { await screen.pictures == number }
    }
    await screen.setActive(false)
    try await waitFor { !bench.desktop.isWatched }
    await screen.setActive(true)
    try await waitFor { await screen.pictures == 4 }
    // One that the user has opened takes nobody's place.
    await screen.reconnect()
    try await waitFor { await screen.pictures == 5 }

    let openings = bench.desktop.openings
    let ids = openings.map { $0["viewerId"] }
    let replaced: [JSONValue?] = readsReplaces ? [nil, ids[0], ids[1], ids[2], nil] : [nil, nil, nil, nil, nil]
    #expect(openings.map { $0["replaces"] } == replaced)
    #expect(openings.allSatisfy { $0["takeOver"] == nil && $0["mode"] == "control" })
    await bench.control.stop()
  }

  /// One that takes a place asks for no more than that, or it would undo what the owner did to it.
  @Test(arguments: [true, false]) func asksForNoControlBesideAPlace(readsReplaces: Bool) async throws {
    let bench = try await NodeBench(readsReplaces: readsReplaces)
    var claim = RemoteDesktopControlClaim()
    claim.left("rd_0123456789abcdef")
    for claim in [claim, RemoteDesktopControlClaim()] {
      let viewer = bench.watch(claim: claim, takeOver: true)
      try await waitFor { viewer.pictures == 1 }
      // It knows which one the computer was told about, for what that lets it do later.
      let id = try #require(viewer.viewerId)
      #expect(viewer.session.isReplacing(id) == (readsReplaces && claim.replaces != nil))
    }
    let openings = bench.desktop.openings
    #expect(openings.map { $0["replaces"] } == [readsReplaces ? "rd_0123456789abcdef" : nil, nil])
    #expect(openings.map { $0["takeOver"] } == [readsReplaces ? nil : true, true])
    await bench.control.stop()
  }

  /// What the owner of the computer ended stays so, however little of that this phone hears. When it
  /// hears nothing at all, the picture that would take its place is turned away.
  @Test(arguments: FakeDesktop.Word.allCases, [false, true])
  func leavesAPictureItsOwnerEndedToTheUser(telling word: FakeDesktop.Word, p2p: Bool) async throws {
    let bench = try await NodeBench(p2p: p2p ? .open : .unknown, readsReplaces: true)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    try await bench.desktop.disconnect(telling: word)
    try await waitFor { await screen.isOver }
    #expect(await screen.viewers.last?.isEndedByOwner == true)
    // Three seconds for the rule, which would have opened it again by then, the first time at once.
    try await Task.sleep(for: .milliseconds(300))
    let openings = bench.desktop.openings
    let replaced: [JSONValue?] = word == .none ? [nil, openings[0]["viewerId"]] : [nil]
    #expect(openings.map { $0["replaces"] } == replaced)
    #expect(await screen.pictures == 1)

    await screen.reconnect()
    try await waitFor { await screen.pictures == 2 }
    #expect(bench.desktop.openings.last?["replaces"] == nil)
    await bench.control.stop()
  }

  /// They may end it between two tries to bring it back, the first of which got as far as the
  /// computer. The next one still names the picture that was there.
  @Test func leavesAPictureEndedBetweenTwoTriesToTheUser() async throws {
    let bench = try await NodeBench(readsReplaces: true)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    bench.desktop.endViewers(at: .controlled, justOne: true)
    bench.node.close(nil)
    try await waitFor { bench.desktop.openings.count == 2 && !bench.desktop.isWatched }
    try await bench.desktop.disconnect(telling: .none)
    try await bench.time.pass(RDViewerRace.nodeAgain)
    try await waitFor { await screen.isOver }
    #expect(await screen.viewers.last?.isEndedByOwner == true)
    let openings = bench.desktop.openings
    let first = openings[0]["viewerId"]
    #expect(openings.map { $0["replaces"] } == [nil, first, first])
    #expect(await screen.pictures == 1)
    await bench.control.stop()
  }

  /// The same while the first picture opens, by one way after another.
  @Test func leavesAFirstPictureEndedAsItOpensToTheUser() async throws {
    let bench = try await NodeBench(p2p: .hanging, readsReplaces: true)
    bench.phone.answer.withLock { $0 = nil }
    bench.desktop.endViewers(at: .controlled, justOne: true)
    let viewer = bench.watch()
    try await waitFor { bench.peers.count == 1 }
    viewer.session.send(.sessionSetMode(.view))
    bench.peers.letThrough()
    try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
    try await bench.desktop.disconnect(telling: .none)
    bench.phone.answer.withLock { $0 = true }
    try await waitFor { viewer.ending != nil }
    #expect(viewer.ending == .over)
    #expect(viewer.isEndedByOwner)
    #expect(viewer.pictures == 0)
    let openings = bench.desktop.openings
    #expect(openings.map { $0["replaces"] } == [nil, openings[0]["viewerId"]])
    // What the user asked for by then goes with the opening, and not after it.
    #expect(openings.map { $0["mode"] } == ["view", "view"])
    #expect(bench.desktop.heard.isEmpty)
    await bench.control.stop()
  }

  /// A computer whose own line to the node went is no longer taken for one that ended the picture,
  /// and none that reads whose place the next one takes is asked.
  @Test(arguments: FakeNode.goneCodes) func comesBackOnceTheComputersLineWent(_ code: Int) async throws {
    let bench = try await NodeBench(gone: code, readsReplaces: true)
    // The first time, it goes before the picture is there.
    bench.desktop.endViewers(at: .connected, justOne: true)
    let screen = await Screen(bench)
    try await waitFor { await bench.host.desktopCancels.count == 1 }
    try await bench.time.pass(RDViewerRace.nodeAgain)
    try await waitFor { await screen.pictures == 1 }
    bench.desktop.endAll()
    try await waitFor { await screen.pictures == 2 }
    bench.desktop.closeStreams()
    try await waitFor { await screen.pictures == 3 }
    #expect(await screen.viewers.count == 3)
    await bench.control.stop()
  }

  /// One that its owner made read-only is only watched, though this phone did not hear of it: nothing
  /// asks for the control they took until the user wants it back.
  @Test func onlyWatchesWhatItsOwnerMadeReadOnly() async throws {
    let bench = try await NodeBench(readsReplaces: true)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    #expect(bench.desktop.controller == bench.desktop.openings[0]["viewerId"]?.stringValue)
    bench.desktop.makeReadOnly()
    for number in 2...3 {
      bench.node.close(nil)
      try await waitFor { await screen.pictures == number }
      try await Task.sleep(for: .milliseconds(100))
      #expect(bench.desktop.controller == nil)
    }
    #expect(bench.desktop.openings.map { $0["mode"] } == ["control", "control", "view"])
    #expect(bench.desktop.heard.isEmpty)

    await screen.takeOver()
    try await waitFor { bench.desktop.controller != nil }
    #expect(bench.desktop.heard.map { $0["type"] } == ["session.takeOver"])
    await bench.control.stop()
  }

  /// The computer may still count the picture whose line went as the one in control. One that reads
  /// whose place the new one takes hands it on; an older one is asked.
  @Test(arguments: [true, false]) func goesOnWithTheControlOfTheLastPicture(readsReplaces: Bool) async throws {
    let bench = try await NodeBench(readsReplaces: readsReplaces)
    bench.desktop.countLost()
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    bench.node.close(nil)
    try await waitFor { await screen.pictures == 2 }
    let last = try #require(bench.desktop.openings.last?["viewerId"]?.stringValue)
    try await waitFor { bench.desktop.controller == last }
    #expect(bench.desktop.heard.map { $0["type"] } == (readsReplaces ? [] : ["session.takeOver"]))
    await bench.control.stop()
  }

  /// What the computer shows its desktop with starts again with the next picture. A reason this app
  /// does not know leaves it to the user.
  @Test func comesBackOnceWhatShowsTheDesktopStopped() async throws {
    let bench = try await NodeBench(p2p: .open)
    let screen = await Screen(bench)
    try await waitFor { await screen.pictures == 1 }
    bench.desktop.closeStreams(for: "plugin_stopped")
    try await waitFor { await screen.pictures == 2 }
    bench.desktop.closeStreams(for: "something_new")
    try await waitFor { await screen.isOver }
    #expect(await screen.viewers.count == 2)
    #expect(await screen.viewers.last?.isEndedByOwner == false)
    await bench.control.stop()
  }
}

/// What the log tells of a desktop: how each way went and how long it took, on which network, and
/// nothing that says who or where somebody is.
extension RDRegionTests {
  @Test func leavesALineInTheLogForEachOpening() async throws {
    let bench = try await NodeBench(p2p: .hanging, readsReplaces: true)
    bench.phone.answer.withLock { $0 = nil }
    let first = try await bench.punching()
    try await bench.time.pass(RDViewerRace.punchFirst)
    try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
    bench.time.skip(.milliseconds(800))
    bench.phone.answer.withLock { $0 = true }
    try await waitFor { first.pictures == 1 }
    bench.time.skip(.seconds(5))
    bench.node.close(nil)
    try await waitFor { first.ending != nil }
    #expect(
      first.log == [
        """
        Desktop: picture after 3800 ms over rd-relay; direct no_addresses, p2p given up after 3800 ms, \
        relay unavailable, node through after 3800 ms (listed 0, asked 3000, agreed 3800, host there 3800, met 3800); \
        network unknown
        """,
        "Desktop: picture gone after 5000 ms over rd-relay (broke)",
      ])

    // Its node goes again before the picture is there, and is through a second later.
    bench.desktop.endViewers(at: .controlled, justOne: true)
    let second = bench.watch(after: first.session.route)
    try await waitFor { bench.desktop.openings.count == 2 && !bench.desktop.isWatched }
    try await bench.time.pass(RDViewerRace.nodeAgain)
    try await waitFor { second.pictures == 1 }
    try await bench.desktop.disconnect(telling: .streams)
    try await waitFor { second.ending != nil }
    #expect(
      second.log == [
        """
        Desktop: picture back after 1000 ms over rd-relay; direct no_addresses, p2p given up after 1000 ms, \
        relay unavailable, node through after 0 ms (try 2, listed 0, host there 0, met 0); network unknown
        """,
        "Desktop: picture gone after 0 ms over rd-relay (host_disconnected)",
      ])
    await bench.control.stop()
  }

  /// `why` names the side that did not have it.
  @Test(arguments: [
    ("bandwidth", "no_bandwidth_left"), ("declined", "declined"), ("signed-out", "host_signed_out"),
    ("closed", "closed"),
  ])
  func tellsTheLogWhyThereIsNoPicture(_ how: String, why: String) async throws {
    let bench = try await NodeBench(p2p: .blocked)
    switch how {
    case "bandwidth": bench.node.refuse([4430])
    case "declined": bench.phone.answer.withLock { $0 = false }
    case "signed-out": await bench.host.setDesktopPrepareReason(how)
    default: bench.phone.answer.withLock { $0 = nil }
    }
    let viewer = bench.watch()
    if how == "closed" {
      try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
      viewer.session.close()
    } else {
      try await waitFor { viewer.ending != nil }
    }
    let line = try #require(viewer.log.first)
    #expect(viewer.log.count == 1)
    #expect(line.hasPrefix("Desktop: no picture after 0 ms (\(why)); direct no_addresses, p2p "), "\(line)")
    #expect(line.contains(how == "closed" ? ", node under way (listed 0, asked 0);" : ", node \(why) after 0 ms"))
    let node = try #require(bench.phone.asked.withLock { $0.first })
    let account = try #require(bench.phone.account.withLock { $0 })
    let secrets =
      [node.name, node.id, node.origin, node.pin, bench.cloud.main, account, "Studio"] + viewer.session.viewerIds
    for secret in secrets { #expect(!line.contains(secret), "\(line)") }
    await bench.control.stop()
  }
}

/// The ways to a desktop side by side, with the computer, its node and the punch in this process.
extension RDRegionTests {
  /// A node that somebody else runs hears nothing before the user agreed to it: it is not looked up,
  /// not dialed and not asked, and the computer is not sent there either.
  @Test func aNodeHearsNothingUntilTheUserAgreesToIt() async throws {
    let bench = try await NodeBench(p2p: .hanging)
    bench.phone.answer.withLock { $0 = nil }
    let viewer = try await bench.punching()
    try await bench.time.pass(RDViewerRace.punchFirst - .milliseconds(1))
    try await Task.sleep(for: .milliseconds(100))
    // The punch may still do, so nobody is asked yet.
    #expect(bench.phone.asked.withLock { $0.isEmpty })
    try await bench.time.pass(.milliseconds(1))
    try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
    // However long the answer takes.
    bench.time.skip(.seconds(60))
    try await Task.sleep(for: .milliseconds(100))
    #expect(await bench.nodeContacts == 0)
    #expect(viewer.pictures == 0)

    bench.phone.answer.withLock { $0 = true }
    try await waitFor { viewer.pictures == 1 }
    #expect(viewer.session.routeKind == .rdRelay)
    #expect(bench.node.dials == 1)
    #expect(await bench.host.desktopPreparations.count == 1)
    #expect(bench.phone.asked.withLock { $0.count } == 1)
    await bench.control.stop()
  }

  /// The other way round: as soon as the punch is through, the question is taken back.
  @Test(arguments: [Duration.milliseconds(2500), .seconds(9)])
  func aNodeIsNotNeededOnceThePunchIsThrough(after wait: Duration) async throws {
    let bench = try await NodeBench(p2p: .hanging)
    bench.phone.answer.withLock { $0 = nil }
    let viewer = try await bench.punching()
    try await bench.time.pass(min(wait, RDViewerRace.punchFirst))
    let isAsked = wait > RDViewerRace.punchFirst
    if isAsked {
      try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
      bench.time.skip(wait - RDViewerRace.punchFirst)
    }
    bench.peers.letThrough()
    try await waitFor { viewer.pictures == 1 }
    #expect(viewer.session.routeKind == .p2p)
    if isAsked { try await waitFor { bench.phone.withdrawn.withLock { $0 } == 1 } }
    // Nor does a yes that comes too late change anything.
    bench.phone.answer.withLock { $0 = true }
    bench.time.skip(.seconds(30))
    try await Task.sleep(for: .milliseconds(100))
    #expect(bench.phone.asked.withLock { $0.count } == (isAsked ? 1 : 0))
    #expect(await bench.nodeContacts == 0)
    #expect(viewer.ending == nil)
    await bench.control.stop()
  }

  @Test func explicitSwitchNeverSubstitutesAnotherNode() async throws {
    let bench = try await NodeBench(p2p: .open)
    let example = bench.cloud.example
    bench.cloud.state.withLock { $0.sponsors = example.multiSponsors.json }
    let target = try #require(await bench.regions.rdGrant()?.node)
    bench.cloud.state.withLock { $0.secondToken = example.token }
    let viewer = bench.watch(after: .switching(to: target))
    try await waitFor { viewer.ending != nil }
    #expect(bench.phone.asked.withLock { $0.isEmpty })
    #expect(await bench.nodeContacts == 0)
    #expect(bench.peers.count == 0)
    await bench.control.stop()
  }

  @Test func refusesAPreferredNodeBeforeAnyContact() async throws {
    let bench = try await NodeBench(p2p: .blocked)
    let example = bench.cloud.example
    bench.cloud.state.withLock { $0.sponsors = example.multiSponsors.json }
    await bench.regions.setPreference(.official(id: example.regionId))
    bench.phone.answer.withLock { $0 = false }
    let viewer = bench.watch()
    try await waitFor { viewer.ending != nil }
    #expect(bench.phone.asked.withLock { $0.map(\.id) } == [example.regionId])
    #expect(viewer.error?.dataLaneFailure?.relay == .declined)
    #expect(await bench.nodeContacts == 0)
    await bench.control.stop()
  }

  /// A no sends nothing either, and the punch goes on.
  @Test func leavesARefusedNodeAloneAndGoesOnPunching() async throws {
    let bench = try await NodeBench(p2p: .hanging)
    bench.phone.answer.withLock { $0 = false }
    let viewer = try await bench.punching()
    try await bench.time.pass(RDViewerRace.punchFirst)
    try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
    bench.time.skip(.seconds(5))
    try await Task.sleep(for: .milliseconds(100))
    #expect(viewer.ending == nil)
    bench.peers.letThrough()
    try await waitFor { viewer.pictures == 1 }
    #expect(viewer.session.routeKind == .p2p)
    #expect(bench.phone.asked.withLock { $0.count } == 1)
    #expect(await bench.nodeContacts == 0)

    // With no other way left, it says so.
    viewer.session.close()
    try await waitFor { bench.peers.open == 0 }
    bench.peers.punches(.fails)
    let other = bench.watch()
    try await waitFor { other.ending != nil }
    #expect(other.error?.dataLaneFailure?.relay == .declined)
    #expect(await bench.nodeContacts == 0)
    await bench.control.stop()
  }

  /// Where nodes are not used at all, nobody is asked about one.
  @Test(arguments: ["signed-out", "relay-off", "official-only"])
  func asksNobodyWhereNodesAreOff(_ setting: String) async throws {
    let bench = try await NodeBench(p2p: .hanging)
    if setting == "official-only" {
      await bench.withdraw(setting)
    } else {
      // The session goes on over the relay it is on, as a change may come just then.
      if setting == "relay-off" { bench.phone.relayOn.withLock { $0 = false } }
      if setting == "signed-out" { bench.phone.account.withLock { $0 = nil } }
    }
    let viewer = bench.watch()
    try await waitFor { bench.peers.count == 1 }
    try await bench.time.pass(RDViewerRace.punchFirst)
    bench.time.skip(.seconds(30))
    try await Task.sleep(for: .milliseconds(100))
    bench.peers.closeAll()
    try await waitFor { viewer.ending != nil }
    #expect(viewer.error?.dataLaneFailure?.relay == .unavailable)
    #expect(bench.phone.asked.withLock { $0.isEmpty })
    #expect(await bench.nodeContacts == 0)
    await bench.control.stop()
  }

  /// When the grant or permission goes while the punch has its time, nobody is asked once that is up.
  @Test(arguments: ["official-only", "off-the-list", "expired", "relay-off", "signed-out"])
  func asksNobodyWhenTheGrantGoesWhilePunching(_ change: String) async throws {
    let bench = try await NodeBench(p2p: .hanging)
    let viewer = try await bench.punching()
    switch change {
    case "official-only", "off-the-list":
      await bench.withdraw(change)
    case "expired":
      bench.cloud.state.withLock { $0.now += 3601 }
    case "relay-off":
      bench.phone.relayOn.withLock { $0 = false }
    default:
      bench.phone.account.withLock { $0 = nil }
    }
    try await bench.time.pass(RDViewerRace.punchFirst)
    bench.peers.closeAll()
    try await waitFor { viewer.ending != nil }
    #expect(viewer.error?.dataLaneFailure?.relay == .unavailable)
    #expect(bench.phone.asked.withLock { $0.isEmpty })
    #expect(await bench.nodeContacts == 0)
    await bench.control.stop()
  }

  /// A node the user agreed to before is made ready while the punch has its time, and used after.
  /// The next desktop in the same network does not wait for a punch again.
  @Test func usesAnAgreedNodeOnceThePunchHadItsTime() async throws {
    let bench = try await NodeBench(p2p: .hanging)
    let node = try #require(await bench.regions.rdGrant()?.node)
    bench.phone.agreed.withLock { $0 = node }
    let first = try await bench.punching()
    try await waitFor { bench.desktop.isWatched }
    try await bench.time.pass(RDViewerRace.punchFirst - .milliseconds(1))
    #expect(first.session.viewerIds.isEmpty)
    #expect(bench.peers.open == 1)
    try await bench.time.pass(.milliseconds(1))
    try await waitFor { first.pictures == 1 }
    #expect(first.session.routeKind == .rdRelay)
    // Nothing is left of the punch, on either side.
    #expect(bench.peers.open == 0)
    try await waitFor { await bench.host.requests.contains { $0["type"] == "p2p.close" } }

    let second = try await bench.watched()
    #expect(second.session.routeKind == .rdRelay)
    #expect(bench.phone.asked.withLock { $0.isEmpty })
    await bench.control.stop()
  }

  /// Another network may let the next punch through, and so may this one once the app was away. One
  /// that went with the network or the session's connection says nothing of the next either, and one
  /// that got through makes up for the last.
  @Test(arguments: ["network", "away", "fails after the network", "late after the network", "session", "through"])
  func givesThePunchItsTimeAgain(after what: String) async throws {
    let bench = try await NodeBench(p2p: .hanging)
    bench.phone.answer.withLock { $0 = nil }
    let first = try await bench.punching()
    @Sendable func fails() async throws {
      bench.peers.closeAll()
      try await waitFor { bench.phone.asked.withLock { $0.count } == 1 }
    }
    switch what {
    case "network":
      try await fails()
      await bench.control.networkChanged()
    case "away":
      try await fails()
      await bench.control.setForeground(false)
      await bench.control.setForeground(true)
    case "fails after the network":
      await bench.control.networkChanged()
      try await fails()
    case "late after the network":
      try await bench.time.pass(.seconds(1))
      await bench.control.networkChanged()
      bench.phone.answer.withLock { $0 = true }
      try await bench.time.pass(RDViewerRace.punchFirst - .seconds(1))
      try await waitFor { first.pictures == 1 && bench.peers.open == 0 }
    case "session":
      try await bench.dropSession()
      try await waitFor { first.ending != nil }
      #expect(first.ending == .cut)
      #expect(bench.phone.asked.withLock { $0.isEmpty })
    default:
      try await fails()
      try await bench.time.pass(RDViewerRace.punchAgain)
      try await waitFor { bench.peers.count == 2 }
      bench.peers.letThrough()
      try await waitFor { first.pictures == 1 }
      bench.peers.closeAll()
      try await waitFor { first.ending != nil }
    }
    first.session.close()
    bench.phone.answer.withLock { $0 = nil }
    bench.phone.agreed.withLock { $0 = nil }

    let questions = bench.phone.asked.withLock { $0.count }
    let second = try await bench.punching()
    try await bench.time.pass(RDViewerRace.punchFirst - .milliseconds(1))
    try await Task.sleep(for: .milliseconds(100))
    #expect(bench.phone.asked.withLock { $0.count } == questions)
    try await bench.time.pass(.milliseconds(1))
    try await waitFor { bench.phone.asked.withLock { $0.count } == questions + 1 }
    #expect(second.ending == nil)
    await bench.control.stop()
  }

  /// Each way has a viewer of its own, and what is not used is closed on the computer too.
  @Test func leavesNothingOfANodeItDidNotNeed() async throws {
    let bench = try await NodeBench(p2p: .hanging)
    let node = try #require(await bench.regions.rdGrant()?.node)
    bench.phone.agreed.withLock { $0 = node }
    let viewer = bench.watch()
    try await waitFor { bench.desktop.isWatched }
    bench.peers.letThrough()
    try await waitFor { viewer.pictures == 1 }
    #expect(viewer.session.routeKind == .p2p)
    try await waitFor { await bench.host.desktopCancels.count == 1 && bench.desktop.viewers == 1 }
    let prepared = await bench.host.desktopPreparations.first?["viewerId"]?.stringValue
    #expect(await bench.host.desktopCancels.first?.viewerId == prepared)
    #expect(viewer.viewerId != prepared)
    #expect(bench.desktop.openings.map { $0["viewerId"]?.stringValue } == [viewer.viewerId])
    await bench.control.stop()
  }

  /// Closed while it still looks for a way, it leaves nothing either. A punch nobody waited for any
  /// more says nothing of the network, so the next one has its time and is not held back.
  @Test func leavesNothingWhenItIsClosedAsItOpens() async throws {
    let bench = try await NodeBench(p2p: .hanging)
    let node = try #require(await bench.regions.rdGrant()?.node)
    bench.phone.agreed.withLock { $0 = node }
    let first = bench.watch()
    try await waitFor { bench.desktop.isWatched && bench.peers.count == 1 }
    first.session.close()
    try await waitFor { await bench.host.desktopCancels.count == 1 && !bench.desktop.isWatched }
    try await waitFor { bench.peers.open == 0 }

    let second = bench.watch()
    try await waitFor { bench.peers.count == 2 && bench.desktop.isWatched }
    try await bench.time.pass(RDViewerRace.punchFirst - .milliseconds(1))
    #expect(second.session.viewerIds.isEmpty)
    await bench.control.stop()
  }

  /// A line that goes while the desktop opens on it leaves it the other ways. What was set meanwhile
  /// holds for the viewer that shows it in the end, and a click made meanwhile does not come later.
  @Test func goesOnWithTheNodeWhenThePunchBreaksAsItOpens() async throws {
    let bench = try await NodeBench(p2p: .hanging)
    bench.desktop.endViewers(at: .controlled, justOne: true)
    let viewer = bench.watch()
    try await waitFor { bench.peers.count == 1 }
    viewer.session.send(.sessionSetQuality(.crisp))
    viewer.session.send(.input(.text("early")))
    bench.peers.letThrough()
    try await waitFor { viewer.pictures == 1 }
    #expect(viewer.session.routeKind == .rdRelay)
    #expect(viewer.session.viewerIds.count == 2)
    #expect(bench.phone.asked.withLock { $0.count } == 1)
    let late = RemoteDesktopViewerToHostControl.input(.text("late"))
    viewer.session.send(late)
    let shown = try #require(viewer.viewerId)
    try await waitFor { bench.desktop.heard(from: shown).contains(late.json) }
    #expect(bench.desktop.openings.map { $0["quality"] } == ["crisp", "crisp"])
    #expect(bench.desktop.heard == [late.json])
    #expect(!bench.desktop.heard.contains { $0["event"] == RemoteDesktopInputEvent.text("early").json })
    await bench.control.stop()
  }

  /// The opening carries the last preset. Only other settings wait for the control stream.
  @MainActor @Test(arguments: [[], [.auto], [.auto, .auto], [.crisp], [.crisp, .auto]] as [[RemoteDesktopQuality]])
  func dropsEarlyClipboardWhileReplayingSettingsWhenViewerConnects(_ taps: [RemoteDesktopQuality]) async throws {
    let bench = try await NodeBench(p2p: .hanging)
    let viewer = try await bench.punching()
    let choice = RemoteDesktopQualityChoice(instance: "official", account: "me", host: "A", defaults: nil)
    let cursor = RemoteDesktopViewerToHostControl.sessionSetLocalCursor(localCursor: false)
    let pause = RemoteDesktopViewerToHostControl.videoPause(paused: false)
    viewer.session.send(cursor)
    for tap in taps where choice.select(tap) { viewer.session.send(.sessionSetQuality(tap)) }
    viewer.session.send(.clipboard(RemoteDesktopClipboardPart(id: 0, part: 0, parts: 1, text: "early", paste: true)))
    viewer.session.send(.inputReleaseAll)
    viewer.session.send(pause)
    bench.peers.letThrough()
    try await waitFor { viewer.pictures == 1 }
    let late = RemoteDesktopViewerToHostControl.input(.text("late"))
    viewer.session.send(late)
    let shown = try #require(viewer.viewerId)
    try await waitFor { bench.desktop.heard(from: shown).contains(late.json) }
    let expected = taps.last.map { JSONValue.string($0.rawValue) }
    #expect(bench.desktop.openings.map { $0["quality"] } == [expected])
    #expect(bench.desktop.heard(from: shown) == [cursor.json, pause.json, late.json])
    #expect(!bench.desktop.heard.contains { $0["type"] == "clipboard" })
    await bench.control.stop()
  }

  /// The same as the line takes nothing after the handshake, or after the first stream.
  @Test(arguments: [2, 3]) func goesOnWithTheNodeWhenThePunchTakesNothingMore(after messages: Int) async throws {
    let bench = try await NodeBench(p2p: .open)
    bench.peers.take(only: messages)
    let viewer = try await bench.watched()
    #expect(viewer.session.routeKind == .rdRelay)
    #expect(viewer.session.viewerIds.count == 2)
    #expect(bench.desktop.openings.count == messages - 1)
    await bench.control.stop()
  }

  /// The two met at the node, and the computer says nothing there for eight seconds.
  @Test func goesToTheNodeAgainWhenNoAnswerComesThere() async throws {
    let bench = try await NodeBench()
    bench.desktop.silenceNext()
    let viewer = bench.watch()
    try await waitFor { bench.desktop.isWatched }
    try await bench.time.pass(RDNodeWay.answer)
    try await waitFor { !bench.desktop.isWatched }
    try await bench.time.pass(RDViewerRace.nodeAgain)
    try await waitFor { viewer.pictures == 1 }
    #expect(bench.node.dials == 2)
    #expect(bench.phone.asked.withLock { $0.count } == 1)
    await bench.control.stop()
  }
}
