import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Test func routesLiveWindowsOutsideTheDesktopPlugin() {
  #expect(CoreLaneService(rawValue: "computer-live") != nil)
}

@Suite struct ComputerLiveLaneTests {
  let node = RDNode(
    id: "demo", name: "Example", origin: "https://192.0.2.1:35443", pin: "sample",
    generation: 4_294_967_298, maxStreams: 3)
  let viewer = UUID().uuidString.lowercased()

  @Test func scopesOneStreamToTheExactViewerAndPurpose() {
    let target = LaneTarget.core(service: .computerLive)
    let metadata: JSONObject = ["v": 1, "viewerId": .string(viewer)]
    #expect(target.json == ["kind": "core", "service": "computer-live"])
    let desktop = RDStreamScope(viewerId: viewer)
    #expect(!desktop.take(target, meta: metadata))
    let scope = RDStreamScope(viewerId: viewer, purpose: .computerLive)
    #expect(!scope.take(.core(service: .fileTransfer), meta: metadata))
    #expect(
      !scope.take(.plugin(pluginId: RemoteDesktopBinaryConstants.pluginId, channel: "rd/control"), meta: metadata))
    #expect(!scope.take(target, meta: ["v": 1, "viewerId": "other"]))
    #expect(!scope.take(target, meta: ["v": 2, "viewerId": .string(viewer)]))
    #expect(scope.take(target, meta: metadata))
    #expect(!scope.take(target, meta: metadata))
  }

  @Test func matchesTheDedicatedPurposeAndNegotiatesBothFeatures() throws {
    let binding = RDViewerBinding(node: node, viewerId: viewer, purpose: .computerLive)
    let desktop = RDViewerBinding(node: node, viewerId: viewer)
    for type in ["rd.prepare", "rd.prepared", "rd.cancel"] {
      #expect(binding.message(type)["purpose"] == "computer-live-v1")
      #expect(desktop.message(type)["purpose"] == nil)
    }
    #expect(!binding.matches(desktop.message("rd.prepared")))
    #expect(!desktop.matches(binding.message("rd.prepared")))
    #expect(binding.matches(binding.message("rd.prepared")))
    let client = ClientInfo(version: "1", platform: "iOS")
    let control = helloMessage(client, regions: true, deviceListWatch: true, p2p: true, computerLive: true)
    let data = helloMessage(client, role: .data, rd: binding)
    #expect(data["rd"] == binding.message())
    for hello in [control, data] {
      guard case .array(let features)? = hello["features"] else { Issue.record("Missing features"); return }
      #expect(features.prefix(16).contains("data-lane"))
      #expect(features.prefix(16).contains("computer-live-v1"))
      #expect(features.prefix(16).contains("rd-relay-v1"))
    }
  }

  @Test func refusesDedicatedDataWelcomeWithoutWindowSupport() async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: [dataLaneFeature, rdRelayFeature])
    let binding = RDViewerBinding(node: node, viewerId: viewer, purpose: .computerLive)
    do {
      let lane = try await ClientDataLane.performHandshake(
        transport: await host.connect(),
        hostKey: host.key.publicKey, deviceKey: key, client: ClientInfo(version: "1", platform: "iOS"),
        routeKind: .rdRelay, p2pFeature: false, rd: binding)
      lane.close()
      Issue.record("Missing computer-live-v1 must reject the data connection")
    } catch let error as HostRequestError {
      #expect(error.computerLiveReason == "update_host")
    }
  }

  @Test(arguments: [DataLaneRouteKind.mainRelay, .officialRelay, .communityRelay, .rdRelay])
  func rejectsOrdinaryCloudAndUnboundDedicatedRoutesBeforeHello(_ route: DataLaneRouteKind) async throws {
    let (socket, peer) = MemoryTransport.pair()
    defer { peer.close() }
    do {
      let lane = try await ClientDataLane.performHandshake(
        transport: socket, hostKey: NoiseKeyPair().publicKey, deviceKey: NoiseKeyPair(),
        client: ClientInfo(version: "1", platform: "iOS"), routeKind: route, p2pFeature: false, computerLive: true,
        welcomeTimeout: .milliseconds(50))
      lane.close()
      Issue.record("The ordinary relay must not reach the data hello")
    } catch let error as HostRequestError {
      #expect(error.computerLiveReason == "relay_restricted")
    }
    #expect(socket.isClosed)
  }

  @Test func reportsOnlyRouteDiagnosticsAndSafeControlReasons() {
    let failure = DataLaneFailure(direct: .timedOut, peer: .negotiation, relay: .unavailable)
    #expect(failure.restricted(.declined, p2p: nil).computerLiveReason == "relay_declined")
    #expect(failure.restricted(.approvalTimeout, p2p: nil).computerLiveReason == "relay_approval_timeout")
    #expect(failure.restricted(.bandwidth("Node"), p2p: nil).computerLiveReason == "busy")
    #expect(failure.restricted(.streams(3), p2p: nil).computerLiveReason == "account-limit")
    #expect(failure.restricted(.disabledByHost, p2p: nil).computerLiveReason == "policy")
    #expect(failure.restricted(.hostSignedOut, p2p: nil).computerLiveReason == "signed-out")
    #expect(failure.restricted(.accountMismatch, p2p: nil).computerLiveReason == "account_mismatch")
    #expect(failure.restricted(.nodeFailed("Node"), p2p: nil).computerLiveReason == "host_offline")
    #expect(
      HostRequestError(code: "forbidden", message: "private", reason: "unknown").computerLiveReason == "forbidden")
  }

  @Test(arguments: ["screen_recording", "permission_unknown", "approval_pending", "minimized", "not_visible"])
  func preservesWindowDenialsOnLaneAcknowledgements(_ reason: String) {
    let reply: JSONValue = [
      "type": "lane.ack", "ok": false, "stream": 1,
      "error": ["code": "forbidden", "message": "private", "data": ["reason": .string(reason)]],
    ]
    guard case .ackReject(_, let error)? = DataLaneControlMessage(json: reply) else {
      Issue.record("Expected a lane refusal")
      return
    }
    #expect(error?.computerLiveReason == reason)
  }

  @Test func closedWindowLanesReleaseTheirState() async throws {
    func closeWindow() throws -> @Sendable () -> Bool {
      let (socket, peer) = MemoryTransport.pair()
      defer { peer.close() }
      let lane = ClientDataLane(
        transport: socket, channel: NoiseChannel(ciphers: try connectedCiphers().device),
        routeKind: .lanDirect, welcomeVersion: 1, welcomeFeatures: [dataLaneFeature, computerLiveFeature])
      lane.restrictDesktop(to: viewer, purpose: .computerLive)
      lane.close()
      return { [weak lane] in lane == nil }
    }
    let released = try closeWindow()
    try await waitFor { released() }
  }

  @Test(arguments: [DataLaneRouteKind.lanDirect, .ownRelay])
  func opensOnlyOneWindowStreamOnAFreshLane(_ route: DataLaneRouteKind) async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: [dataLaneFeature, computerLiveFeature])
    let relays = FakeRelays()
    var known = KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: await host.addresses)
    if route == .ownRelay {
      let relay = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [ownRelay], pin: ownPin)
      known.relay = relay
      known.addresses = []
      await host.useRelay(relay)
      await host.advertise([])
      relays.own(ownRelay)
      relays.online(relay.id, host: host)
    }
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key },
      relay: route == .ownRelay ? .init(token: { _ in nil }, allowed: { false }, open: relays.open) : nil,
      connect: { _ in await host.connect() })
    let control = Recorder(channel.messages())
    try await control.until { $0.states.last == .connected }
    await host.deafen(true)
    let id = viewer
    let opening = Task { try await ClientDataLane.openComputerLive(via: channel, viewerId: id) }
    defer { opening.cancel() }
    try await waitFor { await host.unheard.contains { $0["type"] == "lane.open" } }
    let open = try #require(await host.unheard.first { $0["type"] == "lane.open" })
    #expect(open["target"] == ["kind": "core", "service": "computer-live"])
    #expect(open["meta"] == ["v": 1, "viewerId": .string(id)])
    try await host.send(["type": "lane.ack", "stream": 1, "ok": true, "initWindow": 262144])
    let (lane, stream) = try await opening.value
    defer { stream.cancel(); lane.close() }
    #expect(lane.routeKind == route)
    if route == .ownRelay {
      #expect(relays.connects.map(\.origin) == [ownRelay, ownRelay])
      #expect(relays.connects.allSatisfy { $0.token == nil })
      #expect(relays.pins.values.allSatisfy { $0 == ownPin })
    }
    #expect(lane.activeStreams == 1)
    let hello = try #require(await host.hellos.last)
    #expect(hello["role"] == "data")
    guard case .array(let features)? = hello["features"] else { Issue.record("Missing data hello features"); return }
    #expect(features.contains("computer-live-v1") && features.contains("data-lane"))
    await channel.stop()
  }

  @Test func neverOffersWindowDataToTheOrdinaryCloudRelay() async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: [dataLaneFeature, computerLiveFeature])
    let relay = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [Relay.main])
    await host.useRelay(relay)
    await host.advertise([])
    let relays = FakeRelays()
    relays.online(relay.id, host: host)
    let access = RemoteChannel.RelayAccess(main: Relay.main, token: { _ in "token-a" }, open: relays.open)
    let channel = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [], relay: relay),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key }, relay: access, peers: nil,
      connect: { _ in throw TransportError.closed })
    let control = Recorder(channel.messages())
    try await control.until { $0.states.last == .connected }
    #expect(relays.opened.count == 1)
    do {
      let connection = try await ClientDataLane.openComputerLive(via: channel, viewerId: viewer)
      connection.lane.close()
      Issue.record("No cloud fallback is permitted")
    } catch let error as HostRequestError {
      #expect(error.computerLiveReason == "relay_restricted")
      #expect(error.dataLaneFailure != nil)
    }
    #expect(relays.opened.count == 1)
    #expect(await host.hellos.count == 1)
    await channel.stop()
  }

  /// The ways to a desktop go on side by side. A window waits for each before it tries the next.
  @Test func triesTheWaysOfAWindowOneAfterAnother() async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.offer(features: [dataLaneFeature, computerLiveFeature])
    let relay = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [ownRelay], pin: ownPin)
    await host.useRelay(relay)
    let relays = FakeRelays()
    relays.own(ownRelay)
    relays.online(relay.id, host: host)
    let dials = Mutex(0)
    let isSilent = Mutex(false)
    let time = DesktopClock()
    var timing = fastTiming
    timing.desktop = time.clock
    let channel = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: await host.addresses, relay: relay),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key },
      relay: .init(token: { _ in nil }, allowed: { false }, open: relays.open), timing: timing,
      connect: { _ in
        dials.withLock { $0 += 1 }
        while isSilent.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(5)) }
        throw TransportError.closed
      })
    let control = Recorder(channel.messages())
    try await control.until { $0.states.last == .connected }
    let (dialed, joined) = (dials.withLock { $0 }, relays.connects.count)
    isSilent.withLock { $0 = true }
    let opening = Task {
      try await ClientDataLane.dial(
        via: channel, context: await channel.dataLaneContext(), policy: .noOfficial, computerLive: true)
    }
    defer { opening.cancel() }
    try await waitFor { dials.withLock { $0 } > dialed }
    // A moment for a dial that would go by the time, and one for what it would do then.
    try await Task.sleep(for: .milliseconds(100))
    time.skip(.seconds(5))
    try await Task.sleep(for: .milliseconds(100))
    #expect(relays.connects.count == joined)
    isSilent.withLock { $0 = false }
    let lane = try await opening.value
    #expect(lane.routeKind == .ownRelay)
    lane.close()
    await channel.stop()
  }
}
