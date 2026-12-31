import Foundation
import Synchronization
import Testing

@testable import YuyuKit

extension CompanyRelayDialTests {
  // Make the LAN handshake slower than the standby, without real-time sleeps.
  private struct Direct: Transport {
    let inner: any Transport
    let advance: @Sendable () async -> Void

    func send(_ message: Data) throws { try inner.send(message) }
    func receive() async throws -> Data {
      let data = try await inner.receive()
      await advance()
      return data
    }
    func close() { inner.close() }
  }

  @Test(arguments: [true, false])
  func revokingAfterTakeoverKeepsQueuedRequestsOnTheNextConnection(standby: Bool) async throws {
    try await checkHandoff(standby: standby, slowWelcome: false)
  }

  @Test(arguments: [true, false])
  func queuedRequestsSurviveTheReconnectIndicatorTimeoutAfterTakeover(standby: Bool) async throws {
    try await checkHandoff(standby: standby, slowWelcome: true)
  }

  @Test(arguments: [true, false])
  func queuedCallsStayWithTheCompanyAccountThatMadeThem(signOut: Bool) async throws {
    try await checkHandoff(standby: true, slowWelcome: true, action: signOut ? .signOut : .switchAccount)
  }

  @Test func cancellingTheQueuedBatchJustBeforeWelcomePreventsItsFirstWrite() async throws {
    try await checkHandoff(standby: true, slowWelcome: true, action: .cancel)
  }

  @Test func withdrawnAutomaticPromotionProtectsTheFirstRedialAfterADirectDrop() async throws {
    try await checkHandoff(standby: true, slowWelcome: true, automatic: true)
  }

  private enum Action { case keep, signOut, switchAccount, cancel }

  private func checkHandoff(
    standby: Bool, slowWelcome: Bool, action: Action = .keep, automatic: Bool = false
  ) async throws {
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
    let owner = Mutex<String?>("owner")
    let account: @Sendable () -> String? = { owner.withLock { $0 } }
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, account: account, allowed: { false },
      recheckOwnRelay: { _ in
        guard allowed.withLock({ $0 }) else { throw TransportError.closed }
      }, open: relays.open)
    let clock = Mutex(ContinuousClock.now)
    let welcome = Latch()
    if slowWelcome { welcome.shut() }
    defer { welcome.open() }
    var timing = fastTiming
    timing.now = { clock.withLock { $0 } }
    if slowWelcome { timing.reconnecting = .milliseconds(20) }
    timing.attempt = .seconds(30)
    timing.promote = .seconds(30)
    let channel = RemoteChannel(
      host: KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [address]),
      client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { key }, relay: access,
      account: account, timing: timing,
      connect: { _ in
        Direct(inner: await host.connect()) {
          clock.withLock { $0 = $0 + .milliseconds(800) }
          // The third hello is the fresh LAN connection after the desktop took over.
          if slowWelcome, await host.hellos.count == 3 { await welcome.pass() }
        }
      })
    let control = Recorder(channel.messages())
    try await control.until { $0.reaches.last == .direct(address) }
    if standby { try await waitFor { await channel.hasStandby } }
    await host.withholdNextMoveWelcome()
    let takeover = Task {
      if automatic { await host.drop() } else { await channel.comparePaths() }
    }
    defer { takeover.cancel() }
    try await waitFor { await host.withheldMoveWelcome }
    #expect(await host.promotes.count == (standby ? 1 : 0))
    let calls = Task { await channel.requests([("echo", "first"), ("echo", "second")]) }
    defer { calls.cancel() }
    try await waitFor { await channel.queuedRequestCount == 2 }
    allowed.withLock { $0 = false }
    await channel.companyRelaysChanged()
    if slowWelcome {
      try await waitFor { welcome.held == 1 && control.states.last == .unreachable }
      #expect(await channel.queuedRequestCount == 2)
      #expect(await host.requests.isEmpty)
      switch action {
      case .keep: break
      case .cancel: calls.cancel()
      case .signOut:
        owner.withLock { $0 = nil }
        await channel.accountChanged()
        #expect(await channel.queuedRequestCount == 0)
      case .switchAccount:
        // The welcome can beat the account change notification to the channel.
        owner.withLock { $0 = "other" }
      }
      welcome.open()
    }
    try await waitFor { await host.hellos.count >= 3 && control.reaches.count >= 2 }
    await takeover.value
    let answers = await calls.value
    #expect(control.reaches.last == .direct(address))
    #expect(relays.sockets.first?.isClosed == true)
    if action == .keep {
      #expect(try answers.map { try $0.get() } == ["first", "second"])
      #expect(await host.requests.map { $0["params"] } == ["first", "second"])
    } else {
      #expect(answers.count == 2)
      for answer in answers {
        guard case .failure(let error) = answer, error is CancellationError else {
          Issue.record("An obsolete call survived the handoff")
          continue
        }
      }
      #expect(await host.requests.isEmpty)
    }
    await channel.stop()
  }
}
