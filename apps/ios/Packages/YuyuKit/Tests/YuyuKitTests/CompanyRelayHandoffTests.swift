import Foundation
import Synchronization
import Testing

@testable import YuyuKit

extension CompanyRelayDialTests {
  // Make the LAN handshake slower than the standby, without real-time sleeps.
  private struct Direct: Transport {
    let inner: any Transport
    let advance: @Sendable () -> Void

    func send(_ message: Data) throws { try inner.send(message) }
    func receive() async throws -> Data {
      let data = try await inner.receive()
      advance()
      return data
    }
    func close() { inner.close() }
  }

  @Test(arguments: [true, false])
  func revokingAfterTakeoverKeepsQueuedRequestsOnTheNextConnection(standby: Bool) async throws {
    let host = TestHost()
    let address = try #require(await host.addresses.first)
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.speak(3)
    await host.offer(features: standby ? [standbyFeature] : [])
    let origin = "https://standby.example.com:8443"
    let route = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [origin])
    await host.useRelay(route)
    let relays = FakeRelays()
    relays.own(origin)
    relays.online(route.id, host: host)
    let allowed = Mutex(true)
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, account: { "owner" }, allowed: { false },
      recheckOwnRelay: { _ in
        guard allowed.withLock({ $0 }) else { throw TransportError.closed }
      }, open: relays.open)
    let clock = Mutex(ContinuousClock.now)
    var timing = fastTiming
    timing.now = { clock.withLock { $0 } }
    timing.attempt = .seconds(30)
    timing.promote = .seconds(30)
    let channel = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [address]),
      client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { key }, relay: access,
      account: { "owner" }, timing: timing,
      connect: { _ in
        Direct(inner: await host.connect(), advance: { clock.withLock { $0 = $0 + .milliseconds(800) } })
      })
    let control = Recorder(channel.messages())
    try await control.until { $0.reaches.last == .direct(address) }
    if standby { try await waitFor { await channel.hasStandby } }
    await host.withholdNextMoveWelcome()
    let comparison = Task { await channel.comparePaths() }
    defer { comparison.cancel() }
    try await waitFor { await host.withheldMoveWelcome }
    #expect(await host.promotes.count == (standby ? 1 : 0))
    let calls = Task { await channel.requests([("echo", "first"), ("echo", "second")]) }
    defer { calls.cancel() }
    try await waitFor { await channel.queuedRequestCount == 2 }
    allowed.withLock { $0 = false }
    await channel.accountChanged()
    try await waitFor { await host.hellos.count >= 3 && control.reaches.count >= 2 }
    await comparison.value
    let answers = await calls.value
    #expect(try answers.map { try $0.get() } == ["first", "second"])
    #expect(control.reaches.last == .direct(address))
    #expect(relays.sockets.first?.isClosed == true)
    #expect(await host.requests.map { $0["params"] } == ["first", "second"])
    await channel.stop()
  }
}
