import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite(.timeLimit(.minutes(1))) struct CompanyRelayLaneTests {
  private let first = "https://first.example.com:8443"
  private let second = "https://second.example.com:8443"

  /// The policy notification can arrive later. The dial must check the current list itself.
  private final class RevokingSocket: RelaySocket {
    let socket: any RelaySocket
    let revoke: @Sendable () -> Void

    init(_ socket: any RelaySocket, revoke: @escaping @Sendable () -> Void) {
      self.socket = socket
      self.revoke = revoke
    }

    func open() async throws { try await socket.open() }
    func drained(below limit: Int) async { await socket.drained(below: limit) }
    func close() { socket.close() }
    func receive() async throws -> RelaySocketMessage { try await socket.receive() }

    func send(_ message: RelaySocketMessage) {
      socket.send(message)
      switch message {
      case .text: revoke()  // After connect, before the caller can read joined.
      case .data: Issue.record("The revoked relay received a data handshake")
      }
    }
  }

  private struct Connection: Sendable {
    let channel: RemoteChannel
    let host: TestHost
    let relays: FakeRelays
    let control: Recorder
    let revokeSecond: @Sendable () -> Void

    func window(revokeBeforeAck: Bool = false) async throws -> (ClientDataLane, MuxStream) {
      await host.deafen(true)
      let opening = Task { try await ClientDataLane.openComputerLive(via: channel, viewerId: UUID().uuidString) }
      defer { opening.cancel() }
      try await waitFor { await host.unheard.contains { $0["type"] == "lane.open" } }
      let request = try #require(await host.unheard.first { $0["type"] == "lane.open" })
      let stream = try #require(request["stream"])
      await host.deafen(false)
      if revokeBeforeAck { revokeSecond() }
      try await host.send(["type": "lane.ack", "stream": stream, "ok": true, "initWindow": 262144])
      let opened = try await opening.value
      return (opened.lane, opened.stream)
    }
  }

  private func connect(
    dataVia origin: String, revokeBeforeJoin: Bool = false, compare: Bool = false, standby: Bool = false,
    alternate: String? = nil, signedOut: Bool = false, handshake: Latch? = nil,
    preference: RelayRoutePreference = .follow
  ) async throws -> Connection {
    var company = ServerInstance(
      id: "company", instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab",
      origin: "https://company.example.com", mode: .selfHosted, name: "Company",
      egress: .internalOnly, recovery: .companyOptional, minimumClientVersion: "1.0.0",
      modules: ["account"], identityProviders: [], endpoints: InstanceEndpoints(account: "https://company.example.com"))
    company.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [first, second])
    let current = Mutex(InstancePolicy.evaluate(instance: company, appVersion: "1.0.0"))
    let setup = AccountSetup()
    let owner = signedOut ? setup.account().pairingAccount : await setup.signedIn().pairingAccount
    try #require((owner.id == nil) == signedOut)
    let check = InstanceEgressGuard.relayCheck(
      instance: company, policy: { current.withLock { $0 } }, account: { owner })
    company.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [first])
    let remaining = InstancePolicy.evaluate(instance: company, appVersion: "1.0.0")
    let revoke: @Sendable () -> Void = { current.withLock { $0 = remaining } }

    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    if compare || standby { await host.speak(3) }
    await host.offer(features: [dataLaneFeature, computerLiveFeature] + (standby ? [standbyFeature] : []))
    let route = HostRelay(
      id: Relay.hostId(publicKey: host.key.publicKey), urls: [origin],
      owns: alternate.map { [OwnRelayEndpoint(url: origin), OwnRelayEndpoint(url: $0)] })
    await host.useRelay(route)
    let relays = FakeRelays()
    relays.own(origin)
    if let handshake { relays.set(.held(handshake), for: origin) }
    if let alternate { relays.own(alternate) }
    relays.online(route.id, host: host)
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, account: { owner.id }, allowed: { false }, recheckOwnRelay: check,
      open: { url, pin in
        try check(url)
        let socket = try relays.open(url, pin)
        if revokeBeforeJoin { return RevokingSocket(socket, revoke: revoke) }
        return socket
      })

    // Only the direct control welcome introduces the relay. Later sockets cannot use the LAN.
    let address = try #require(await host.addresses.first)
    let direct = Mutex(true)
    let channel = RemoteChannel(
      host: KnownHost(
        name: "Studio", publicKey: host.key.publicKey, addresses: [address], relayRoutePreference: preference),
      client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { key },
      relay: access, account: { owner.id }, timing: fastTiming,
      connect: { _ in
        guard direct.withLock({ $0 }) else { throw TransportError.closed }
        return await host.connect()
      })
    let control = Recorder(channel.messages())
    try await control.until { $0.states.last == .connected && $0.reaches.last == .direct(address) }
    direct.withLock { $0 = false }
    return Connection(channel: channel, host: host, relays: relays, control: control, revokeSecond: revoke)
  }

  @Test func switchesOwnersDuringTheHandshakeWithoutSendingThePreviousAccountsHello() async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.advertise([])
    let route = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [second])
    await host.useRelay(route)
    let relays = FakeRelays()
    relays.own(second)
    relays.online(route.id, host: host)
    let handshake = Latch()
    handshake.shut()
    defer { handshake.open() }
    relays.set(.held(handshake), for: second)
    let owner = Mutex("account-a")
    let account: @Sendable () -> String? = { owner.withLock { $0 } }
    let permitted = try #require(URL(string: second))
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, account: account, allowed: { false },
      recheckOwnRelay: { url in
        guard url.host() == permitted.host(), url.port == permitted.port else { throw TransportError.closed }
      }, open: relays.open)
    let channel = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [], relay: route),
      client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { key },
      relay: access, account: account, timing: fastTiming, connect: { _ in throw TransportError.closed })
    let control = Recorder(channel.messages())
    try await waitFor { handshake.held > 0 }
    let oldSocket = try #require(relays.sockets.first)
    // Both accounts may reach the same relay. The first dial still belongs to the previous user.
    owner.withLock { $0 = "account-b" }
    await channel.accountChanged()
    handshake.open()
    try await control.until { $0.states.last == .connected }
    let hellos = await host.hellos
    #expect(hellos.count == 1)
    #expect(hellos.first?["account"] == "account-b")
    #expect(oldSocket.isClosed)
    #expect(try await channel.request("echo", "new") == "new")
    await channel.stop()
  }

  @Test func checksRelayAgainWhileComparingAPathBesideTheLAN() async throws {
    let session = try await connect(dataVia: second, compare: true)
    let handshake = Latch()
    handshake.shut()
    defer { handshake.open() }
    session.relays.set(.held(handshake), for: second)
    let comparison = Task { await session.channel.comparePaths() }
    try await waitFor { handshake.held > 0 }
    let probe = try #require(session.relays.sockets.last)
    try #require(!probe.isClosed)
    session.revokeSecond()
    await session.channel.accountChanged()
    #expect(probe.isClosed)
    handshake.open()
    await comparison.value
    #expect(try await session.channel.request("echo", "direct") == "direct")
    #expect(session.control.reaches.count == 1)
    await session.channel.stop()
  }

  @Test func changingTheCompanyListWhileSignedOutKeepsAnApprovedStandbyHandshake() async throws {
    let handshake = Latch()
    handshake.shut()
    defer { handshake.open() }
    let session = try await connect(dataVia: first, standby: true, signedOut: true, handshake: handshake)
    try await waitFor { handshake.held == 1 }
    let kept = try #require(session.relays.sockets.first)
    session.revokeSecond()
    await session.channel.companyRelaysChanged()
    handshake.open()
    try await waitFor { await session.channel.hasStandby }
    #expect(!kept.isClosed)
    #expect(session.relays.sockets.count == 1)
    #expect(try await session.channel.request("echo", "direct") == "direct")
    await session.channel.stop()
  }

  @Test func withdrawnManualChoiceKeepsAnApprovedStandbyHandshake() async throws {
    try await checkWithdrawnChoice(from: .follow)
  }

  @Test(arguments: [true, false])
  func aWithdrawnChoiceKeepsTheOnlyUsableRoute(manual: Bool) async throws {
    try await checkWithdrawnChoice(from: manual ? .preferOwn(origin: first) : .auto)
  }

  private func checkWithdrawnChoice(from preference: RelayRoutePreference) async throws {
    let handshake = Latch()
    handshake.shut()
    defer { handshake.open() }
    let session = try await connect(
      dataVia: first, standby: true, alternate: second, handshake: handshake, preference: preference)
    try await waitFor { handshake.held == 1 }
    let kept = try #require(session.relays.sockets.first)
    session.revokeSecond()
    await session.channel.setRelayRoutePreference(.preferOwn(origin: second))
    handshake.open()
    try await waitFor { await session.channel.hasStandby }
    #expect(!kept.isClosed)
    #expect(session.relays.connects.map(\.origin) == [first])
    #expect(try await session.channel.request("echo", "direct") == "direct")
    await session.channel.stop()
  }

  @Test func choosingAnotherAllowedRelayStillReplacesTheStandby() async throws {
    let session = try await connect(
      dataVia: first, standby: true, alternate: second, preference: .preferOwn(origin: first))
    try await waitFor { await session.channel.hasStandby }
    let previous = try #require(session.relays.sockets.first)
    await session.channel.setRelayRoutePreference(.preferOwn(origin: second))
    try await waitFor { await session.channel.hasStandby }
    #expect(previous.isClosed)
    #expect(session.relays.connects.last?.origin == second)
    #expect(try await session.channel.request("echo", "direct") == "direct")
    await session.channel.stop()
  }

  @Test func withdrawnManualChoiceDoesNotReplaceAnApprovedStandby() async throws {
    let session = try await connect(dataVia: first, standby: true, alternate: second)
    try await waitFor { await session.channel.hasStandby }
    let kept = try #require(session.relays.sockets.first)
    try #require(kept.url.host() == "first.example.com")
    session.revokeSecond()
    // A selection made on a page opened before the list changed arrives after withdrawal.
    await session.channel.setRelayRoutePreference(.preferOwn(origin: second))
    await session.channel.accountChanged()
    #expect(await session.channel.hasStandby)
    #expect(!kept.isClosed)
    #expect(try await session.channel.request("echo", "direct") == "direct")
    await session.channel.stop()
  }

  @Test func withdrawnPreferenceLeavesOnlyAllowedDataRoutes() async throws {
    let session = try await connect(dataVia: second, alternate: first)
    session.revokeSecond()
    await session.channel.setRelayRoutePreference(.preferOwn(origin: second))
    let context = await session.channel.dataLaneContext()
    #expect(context.allowedRdRelays.map(\.origin) == [first])
    await session.channel.stop()
  }

  @Test func withdrawingStandbyKeepsThePrimaryConnectionBeforeTheNotificationArrives() async throws {
    let session = try await connect(dataVia: second, standby: true)
    try await waitFor { await session.channel.hasStandby }
    let standby = try #require(session.relays.sockets.last)
    session.revokeSecond()
    await session.channel.comparePaths()
    #expect(standby.isClosed)
    #expect(await !session.channel.hasStandby)
    #expect(try await session.channel.request("echo", "direct") == "direct")
    #expect(session.control.reaches.count == 1)
    await session.channel.stop()
  }

  @Test func rejectsARelayRevokedBetweenConnectAndJoinedBeforeTheDataHandshake() async throws {
    let session = try await connect(dataVia: second, revokeBeforeJoin: true)
    await #expect(throws: HostRequestError.self) {
      let lane = try await ClientDataLane.dial(via: session.channel, policy: .noOfficial, timeout: .seconds(2))
      lane.close()
    }
    #expect(session.relays.connects.map(\.origin) == [second])
    #expect(session.relays.sockets.first?.isClosed == true)
    #expect(await session.host.hellos.count == 1)
    await session.channel.stop()
  }

  @Test func rechecksTheWinnerAfterTheOtherDialsFinish() async throws {
    let relays = FakeRelays()
    let host = TestHost()
    let id = Relay.hostId(publicKey: host.key.publicKey)
    relays.own(second)
    relays.online(id, host: host)
    let withdrawn = Mutex(false)
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil },
      recheckOwnRelay: { _ in
        if withdrawn.withLock({ $0 }) { throw TransportError.closed }
      }, open: relays.open)
    let result = try await access.dial(
      id: id, timeout: .seconds(2), stagger: .zero,
      plan: { ([RelayEndpoint(origin: second, sendsToken: false)], .auto) },
      attempted: { _, attempt, _ in
        if case .joined = attempt { withdrawn.withLock { $0 = true } }
      })
    #expect(withdrawn.withLock { $0 })
    #expect(relays.sockets.first?.isClosed == true)
    if case .joined(let socket, _) = result.result {
      socket.close()
      Issue.record("A withdrawn relay was handed to the caller")
    }
  }

  @Test func rechecksTheRelayBeforeHandingOverTheDesktopLane() async throws {
    let session = try await connect(dataVia: second)
    let handshake = Latch()
    handshake.shut()
    defer { handshake.open() }
    session.relays.set(.held(handshake), for: second)
    let opening = Task { try await ClientDataLane.dial(via: session.channel, timeout: .seconds(3)) }
    defer { opening.cancel() }
    try await waitFor { handshake.held > 0 }
    session.revokeSecond()
    handshake.open()
    await #expect(throws: HostRequestError.self) {
      let lane = try await opening.value
      lane.close()
    }
    #expect(session.relays.sockets.first?.isClosed == true)
    await session.channel.stop()
  }

  @Test func rechecksTheRelayWhenTheWindowStreamIsAcknowledged() async throws {
    let session = try await connect(dataVia: second)
    // The list changed while lane.open was pending. The channel has not received accountChanged yet.
    await #expect(throws: HostRequestError.self) {
      let (lane, stream) = try await session.window(revokeBeforeAck: true)
      stream.cancel()
      lane.close()
    }
    #expect(session.relays.connects.map(\.origin) == [second])
    #expect(session.relays.sockets.first?.isClosed == true)
    #expect(try await session.channel.request("echo", "direct") == "direct")
    await session.channel.stop()
  }

  @Test func rechecksTheRelayWhenTheDesktopVideoStreamIsAcknowledged() async throws {
    let session = try await connect(dataVia: second)
    let lane = try await ClientDataLane.dial(via: session.channel)
    defer { lane.close() }
    let socket = try #require(session.relays.sockets.last)
    await session.host.deafen(true)
    let desktop = RemoteDesktopBinarySession.attach(lane: lane)
    defer { desktop.close() }
    // The control stream is already open when the company withdraws the relay used for video.
    for index in 0..<2 {
      try await waitFor { await session.host.unheard.filter { $0["type"] == "lane.open" }.count > index }
      let requests = await session.host.unheard.filter { $0["type"] == "lane.open" }
      let stream = try #require(requests.dropFirst(index).first?["stream"])
      if index == 1 { session.revokeSecond() }
      try await session.host.send(["type": "lane.ack", "stream": stream, "ok": true, "initWindow": 262144])
    }
    await session.host.deafen(false)
    try await waitFor { desktop.isClosed || desktop.canSwitchNode }
    #expect(desktop.isClosed)
    #expect(socket.isClosed)
    #expect(try await session.channel.request("echo", "direct") == "direct")
    await session.channel.stop()
  }

  enum Viewer: CaseIterable, Sendable { case desktop, window }

  @Test(arguments: Viewer.allCases)
  func closesAnActiveDataLaneOnTheRevokedRelay(_ viewer: Viewer) async throws {
    let session = try await connect(dataVia: second)
    let lane: ClientDataLane
    let stream: MuxStream?
    switch viewer {
    case .desktop:
      lane = try await ClientDataLane.dial(via: session.channel)
      stream = nil
    case .window:
      let (opened, active) = try await session.window()
      lane = opened
      stream = active
      #expect(lane.activeStreams == 1)
    }
    defer { stream?.cancel(); lane.close() }
    let socket = try #require(session.relays.sockets.last)
    try #require(lane.routeKind == .ownRelay && !socket.isClosed)
    #expect(session.relays.connects.map(\.origin) == [second])
    session.revokeSecond()
    await session.channel.accountChanged()
    try await waitFor(within: .seconds(2)) { socket.isClosed && lane.isClosed }
    #expect(socket.isClosed)
    #expect(lane.isClosed)
    await session.channel.stop()
  }

  @Test func keepsTheLANControlConnectionWhenTheDataRelayIsRevoked() async throws {
    let session = try await connect(dataVia: second)
    let control = await session.channel.dataLaneContext()
    let reach = try #require(control.currentReach)
    let lane = try await ClientDataLane.dial(via: session.channel)
    defer { lane.close() }
    session.revokeSecond()
    await session.channel.accountChanged()
    try #require(await session.channel.isOn(control.controlConnection))
    #expect(try await session.channel.request("echo", 1) == 1)
    #expect(session.control.reaches == [reach])
    await session.channel.stop()
  }

  @Test func keepsAnActiveLaneOnTheOtherApprovedRelay() async throws {
    let session = try await connect(dataVia: first)
    let lane = try await ClientDataLane.dial(via: session.channel)
    defer { lane.close() }
    let socket = try #require(session.relays.sockets.last)
    try #require(lane.routeKind == .ownRelay && !socket.isClosed)
    #expect(session.relays.connects.map(\.origin) == [first])
    session.revokeSecond()
    await session.channel.accountChanged()
    #expect(!socket.isClosed)
    #expect(!lane.isClosed)
    await session.channel.stop()
  }
}
