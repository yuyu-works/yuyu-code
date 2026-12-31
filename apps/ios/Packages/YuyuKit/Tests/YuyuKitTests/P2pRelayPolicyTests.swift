import Synchronization
import Testing

@testable import YuyuKit

@Suite struct P2pRelayPolicyTests {
  @Test(arguments: [false, true])
  func withdrawingAnUnusedRelayKeepsTheSignedOutPeer(whileOpening: Bool) async throws {
    let host = TestHost()
    let key = NoiseKeyPair()
    await host.pair(key.publicKey)
    await host.speak(3)
    await host.offer(features: [dataLaneFeature, P2PConstants.dataFeature])
    let origin = "https://unused.example.com:8443"
    await host.useRelay(HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [origin]))
    let permitted = Mutex(true)
    let signedOut: @Sendable () -> String? = { nil }
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, account: signedOut, allowed: { false },
      recheckOwnRelay: { _ in
        guard permitted.withLock({ $0 }) else { throw TransportError.closed }
      }, open: { _, _ in throw TransportError.closed })
    let peers = FakePeers(FakeDesktop(key: host.key))
    if whileOpening { peers.punches(.hangs) }
    let address = try #require(await host.addresses.first)
    let channel = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [address]),
      client: ClientInfo(version: "1", platform: "iOS"), deviceKey: { key }, relay: access,
      account: signedOut, timing: fastTiming, peers: peers, connect: { _ in await host.connect() })
    let control = Recorder(channel.messages())
    try await control.until { $0.states.last == .connected && $0.reaches.last == .direct(address) }
    try #require(await channel.dataLaneContext().ownRelay?.origin == origin)

    let opening = Task { try await channel.openP2pDataTransport() }
    defer { opening.cancel() }
    if whileOpening {
      try await waitFor { peers.count == 1 }
    } else {
      _ = try await opening.value
    }
    // The account is still nil. Only the relay named by the LAN welcome has been withdrawn.
    permitted.withLock { $0 = false }
    await channel.companyRelaysChanged()
    #expect(await channel.dataLaneContext().ownRelay == nil)
    #expect(peers.open == 1)
    peers.letThrough()
    let first = try await opening.value
    defer { first.close() }
    let second = try await channel.openP2pDataTransport()
    defer { second.close() }
    #expect(peers.count == 1)
    #expect(try await channel.request("echo", "direct") == "direct")
    await channel.stop()
  }
}
