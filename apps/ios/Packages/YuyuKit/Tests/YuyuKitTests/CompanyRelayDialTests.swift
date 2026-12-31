import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite(.timeLimit(.minutes(1))) struct CompanyRelayDialTests {
  private let origin = "https://route.example.com:8443"

  // Hold a reply after the network supplied it. Closing must invalidate even a buffered reply.
  private final class DelayedReply: RelaySocket {
    let socket: any RelaySocket
    let reply: Int
    let gate: Latch
    private let count = Mutex(0)

    init(_ socket: any RelaySocket, reply: Int, gate: Latch) {
      self.socket = socket
      self.reply = reply
      self.gate = gate
    }

    func open() async throws { try await socket.open() }
    func drained(below limit: Int) async { await socket.drained(below: limit) }
    func close() { socket.close() }
    func send(_ message: RelaySocketMessage) { socket.send(message) }

    func receive() async throws -> RelaySocketMessage {
      let message = try await socket.receive()
      let index = count.withLock { n in
        n += 1
        return n
      }
      if index == reply { await gate.pass() }
      return message
    }
  }

  private final class Route: Sendable {
    let relays = FakeRelays()
    let host = TestHost()
    let key = NoiseKeyPair()
    let allowed = Mutex(true)
    let gate = Latch()
    let origin: String

    init(_ origin: String) { self.origin = origin }

    func prepare(reply: Int) async -> (RemoteChannel, RemoteChannel.RelayAccess, HostRelay) {
      await host.pair(key.publicKey)
      await host.advertise([])
      let route = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [origin])
      await host.useRelay(route)
      relays.own(origin)
      relays.online(route.id, host: host)
      let access = RemoteChannel.RelayAccess(
        token: { _ in nil }, account: { "owner" }, allowed: { false },
        recheckOwnRelay: { [self] _ in
          guard allowed.withLock({ $0 }) else { throw TransportError.closed }
        },
        open: { [self] url, pin in
          let socket = try relays.open(url, pin)
          if relays.sockets.count == 1 { return DelayedReply(socket, reply: reply, gate: gate) }
          return socket
        })
      let channel = RemoteChannel(
        host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [], relay: route),
        client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { [key] in key },
        relay: access, account: { "owner" }, timing: fastTiming, connect: { _ in throw TransportError.closed })
      return (channel, access, route)
    }
  }

  // The first reply is joined, the second completes the handshake, the third is welcome.
  @Test(arguments: [1, 2, 3])
  func withdrawingAndRestoringDuringDialRequiresAFreshSocket(reply: Int) async throws {
    let path = Route(origin)
    path.gate.shut()
    defer { path.gate.open() }
    let (channel, _, _) = await path.prepare(reply: reply)
    let control = Recorder(channel.messages())
    try await waitFor { path.gate.held == 1 }
    let old = try #require(path.relays.sockets.first)
    path.allowed.withLock { $0 = false }
    await channel.accountChanged()
    #expect(old.isClosed)
    path.allowed.withLock { $0 = true }
    await channel.accountChanged()
    path.gate.open()
    try await control.until { $0.states.last == .connected }
    #expect(path.relays.sockets.count >= 2)
    #expect(try await channel.request("echo", "new") == "new")
    await channel.stop()
  }

  @Test func joinedSocketStaysTrackedUntilItsCallerRegistersTheLane() async throws {
    let path = Route(origin)
    let (channel, access, route) = await path.prepare(reply: 0)
    let result = try await access.dial(
      id: route.id, timeout: .seconds(2), stagger: .zero,
      plan: { ([RelayEndpoint(origin: origin, sendsToken: false)], .auto) })
    guard case .joined(let socket, _) = result.result else {
      Issue.record("Expected a joined relay")
      return
    }
    defer { socket.close() }
    path.allowed.withLock { $0 = false }
    await channel.accountChanged()
    #expect(path.relays.sockets.first?.isClosed == true)
    path.allowed.withLock { $0 = true }
    await channel.accountChanged()
    #expect(await !channel.keepRelayLane(RelayTransport(socket), origin: origin, owner: "owner"))
    await channel.stop()
  }

  @Test func updatingAnotherOriginKeepsTheAllowedHandshake() async throws {
    let path = Route(origin)
    path.gate.shut()
    defer { path.gate.open() }
    let (channel, _, _) = await path.prepare(reply: 2)
    let control = Recorder(channel.messages())
    try await waitFor { path.gate.held == 1 }
    await channel.accountChanged()
    path.gate.open()
    try await control.until { $0.states.last == .connected }
    #expect(path.relays.sockets.map(\.isClosed) == [false])
    await channel.stop()
  }

  @Test(arguments: [false, true])
  func updatingTheListKeepsTheDirectDial(selectWithdrawn: Bool) async throws {
    try await checkDirectDial(from: .follow, selectWithdrawn: selectWithdrawn)
  }

  @Test func switchingFromFastestToAWithdrawnRelayKeepsTheDirectDial() async throws {
    try await checkDirectDial(from: .auto, selectWithdrawn: true)
  }

  private func checkDirectDial(from preference: RelayRoutePreference, selectWithdrawn: Bool) async throws {
    let path = Route(origin)
    let address = try #require(await path.host.addresses.first)
    let (_, access, _) = await path.prepare(reply: 0)
    path.gate.shut()
    defer { path.gate.open() }
    let channel = RemoteChannel(
      host: KnownHost(
        name: "Studio", publicKey: path.host.key.publicKey, addresses: [address], relayRoutePreference: preference),
      client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { path.key },
      relay: access, account: { "owner" }, timing: fastTiming,
      connect: { _ in
        let socket = await path.host.connect()
        await path.gate.pass()
        return socket
      })
    let control = Recorder(channel.messages())
    try await waitFor { path.gate.held == 1 }
    path.allowed.withLock { $0 = false }
    if selectWithdrawn { await channel.setRelayRoutePreference(.preferOwn(origin: origin)) }
    await channel.companyRelaysChanged()
    path.gate.open()
    try await control.until { $0.states.last == .connected }
    #expect(await path.host.connections == 1)
    await channel.stop()
  }
}
