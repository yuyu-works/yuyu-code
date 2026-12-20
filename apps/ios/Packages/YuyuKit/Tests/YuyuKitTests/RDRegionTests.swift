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
  let now: Int
  var date: Date { Date(timeIntervalSince1970: Double(now) / 1000) }
  var keys: [String: String] { [sponsors.key: regionKey] }

  static let shared = try! JSONDecoder().decode(RDExample.self, from: resource("rd"))
}

private final class RDCloud: Sendable {
  struct State {
    var sponsors: JSONValue? = RDExample.shared.sponsors.json
    var status = 200
    var token = RDExample.shared.token
    var exchanges = 0
    var catalogs = 0
    var now = RDExample.shared.date
  }

  let state = Mutex(State())
  let login = FakeAccountService()
  let example = RDExample.shared
  let main = "https://relay.example.test"

  func connected(file: URL? = nil) async -> (RelayRegionService, YuyuAccount) {
    let service = AccountService(
      base: login.base,
      fetch: { [self] request in
        let url = request.url!
        guard url.path == "/api/v1/relay/token" else { return try login.answer(request) }
        #expect(request.httpMethod == "POST")
        #expect(url.query == "rd=1")
        let value = state.withLock { s in
          s.exchanges += 1
          return s.token
        }
        let end = JSONValue.int(example.now + 3_600_000)
        let body: JSONValue = [
          "token": "kr1.main", "expiresAt": end,
          "nodeTokens": .object([example.regionId: ["token": .string(value), "expiresAt": end]]),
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
    let regions = RelayRegionService(
      main: main, keys: example.keys, file: file, accessToken: { _ in nil },
      exchange: { throw AccountNotSignedIn() },
      fetch: { [self] request in
        let url = request.url!
        if url.path == Relay.infoPath {
          return (
            Data(#"{"relay":"yuyu","protocol":1,"features":[]}"#.utf8),
            HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
          )
        }
        #expect(url.absoluteString == main + Relay.regionsPath)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kr1.main")
        let (status, catalog) = state.withLock { s in
          s.catalogs += 1
          return (s.status, s.sponsors)
        }
        let body: JSONValue = catalog.map { ["sponsors": $0] } ?? [:]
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
  @Test func verifiesOnlyTheOriginalSponsorContext() throws {
    let cloud = RDCloud()
    let example = cloud.example
    let list = try #require(RelayRegions.verify(example.sponsors, main: cloud.main, keys: example.keys, sponsors: true))
    let node = try #require(list.rdNode)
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
    #expect(list(["group": "official"])?.rdNode == nil)
    #expect(list(["group": "official"])?.regions.first?.group == .community)
    #expect(list(["operator": "host"])?.rdNode == nil)
    #expect(list(["state": "draining"])?.rdNode == nil)
    #expect(list(["id": "main"])?.rdNode == nil)
    #expect(list(["pin": "bad"])?.rdNode == nil)
    #expect(list(["url": "https://example.test:34443"])?.rdNode == nil)
    #expect(list([:], extra: [["id": .string(cloud.example.regionId)]])?.rdNode == nil)
    #expect(list([:], extra: [["rd": .null]])?.rdNode == nil)
    let invalid: [JSONObject] = [
      ["v": 2], ["generation": 0], ["generation": 9_007_199_254_740_992], ["generation": 1.5],
      ["port": 443], ["port": 34443], ["port": 65536], ["maxStreams": 0], ["maxStreams": 2_147_483_648],
    ]
    for change in invalid {
      let parsed = list(["rd": .object(marker.merging(change) { _, new in new })])
      #expect(parsed?.rdNode == nil)
      #expect(parsed?.regions.count == 1)
    }
    var large = marker
    large["generation"] = 4_294_967_297
    #expect(list(["rd": .object(large)])?.rdNode?.generation == 4_294_967_297)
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
    relay = HostRelay(id: Relay.hostId(publicKey: key.publicKey), urls: [main], groups: [.community])
  }
}

extension RDRegionTests {
  @Test(arguments: ["old-host", "old-catalog", "decline", "capacity", "policy", "direct"])
  func preparesOnlyAfterFallbackAndConsent(_ mode: String) async throws {
    let cloud = RDCloud()
    let (regions, account) = await cloud.connected()
    let id = try #require(account.pairingAccount.id)
    if mode == "old-catalog" { cloud.state.withLock { $0.sponsors = nil } }
    if mode == "policy" { await regions.setOfficialOnly(true) }
    let host = TestHost()
    await host.advertiseDesktopNode(cloud.main)
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: mode == "old-host" ? [dataLaneFeature] : [dataLaneFeature, rdRelayFeature])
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
    } else {
      let prompts = Mutex(0)
      let viewer = RemoteDesktopBinarySession.open(via: control) { _ in
        prompts.withLock { $0 += 1 }
        return mode != "decline"
      }
      var failure: DataLaneFailure?
      for await event in viewer.events {
        if case .error(let e) = event { failure = e.dataLaneFailure }
        if case .fallbackRpc = event { Issue.record("Unexpected RPC fallback") }
      }
      #expect(failure != nil)
      if mode == "capacity" { #expect(failure?.relay == .streams(3)) }
      if mode == "old-host" { #expect(failure?.relay == .updateHost) }
      #expect(prompts.withLock { $0 } == (["decline", "capacity"].contains(mode) ? 1 : 0))
    }
    let preparations = await host.desktopPreparations
    #expect(preparations.count == (mode == "capacity" ? 1 : 0))
    await control.stop()
  }
}
