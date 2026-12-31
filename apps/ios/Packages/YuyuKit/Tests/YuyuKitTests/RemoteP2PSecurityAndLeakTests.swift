import Foundation
import Synchronization
import Testing

@testable import YuyuKit

// MARK: - Shared Concurrency Test Primitives

/// An async gate that pauses an operation until released (or cancelled) and notifies tests when entered.
private final class TestGate: Sendable {
  private struct State {
    var entered = false
    var released = false
    var waiters: [UUID: CheckedContinuation<Void, any Error>] = [:]
    var enterWaiters: [CheckedContinuation<Void, Never>] = []
  }

  private let state = Mutex(State())

  func waitUntilEntered() async {
    await withCheckedContinuation { continuation in
      let already = state.withLock { state -> Bool in
        if state.entered { return true }
        state.enterWaiters.append(continuation)
        return false
      }
      if already { continuation.resume() }
    }
  }

  /// Waits until `release()` is called; optionally ignores task cancellation so tests can model
  /// an HTTP read that already finished before cancellation took effect.
  func wait(ignoreCancellation: Bool = false) async throws {
    if ignoreCancellation {
      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        let (already, enterWaiters) = state.withLock { state -> (Bool, [CheckedContinuation<Void, Never>]) in
          state.entered = true
          let ew = state.enterWaiters
          state.enterWaiters.removeAll()
          if state.released { return (true, ew) }
          let id = UUID()
          // Bridge to the throwing waiter map via a detached continuation wrapper.
          Task {
            _ = try? await withCheckedThrowingContinuation { (inner: CheckedContinuation<Void, any Error>) in
              let immediate = self.state.withLock { s -> Bool in
                if s.released { return true }
                s.waiters[id] = inner
                return false
              }
              if immediate { inner.resume() }
            }
            continuation.resume()
          }
          return (false, ew)
        }
        for waiter in enterWaiters { waiter.resume() }
        if already { continuation.resume() }
      }
      return
    }

    enum Entry { case waiting, open, cancelled }
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let (entry, enterWaiters) = state.withLock { state -> (Entry, [CheckedContinuation<Void, Never>]) in
          state.entered = true
          let ew = state.enterWaiters
          state.enterWaiters.removeAll()
          if state.released { return (.open, ew) }
          if Task.isCancelled { return (.cancelled, ew) }
          state.waiters[id] = continuation
          return (.waiting, ew)
        }
        for waiter in enterWaiters { waiter.resume() }
        switch entry {
        case .waiting: break
        case .open: continuation.resume()
        case .cancelled: continuation.resume(throwing: CancellationError())
        }
      }
    } onCancel: {
      let waiter = state.withLock { $0.waiters.removeValue(forKey: id) }
      waiter?.resume(throwing: CancellationError())
    }
  }

  func release() {
    let waiters = state.withLock { state -> [CheckedContinuation<Void, any Error>] in
      state.released = true
      defer { state.waiters.removeAll() }
      return Array(state.waiters.values)
    }
    for waiter in waiters { waiter.resume() }
  }
}

/// Wraps a `RelaySocket` so the first `receive()` pauses on `gate` mid-attempt.
private final class GatedAttemptSocket: RelaySocket {
  private let inner: any RelaySocket
  private let gate: TestGate?
  private let gatedOnce = Mutex(false)

  init(inner: any RelaySocket, gate: TestGate?) {
    self.inner = inner
    self.gate = gate
  }

  func open() async throws { try await inner.open() }
  func send(_ message: RelaySocketMessage) { inner.send(message) }
  func drained(below limit: Int) async { await inner.drained(below: limit) }

  func receive() async throws -> RelaySocketMessage {
    let message = try await inner.receive()
    if let gate {
      let shouldWait = gatedOnce.withLock { done -> Bool in
        guard !done else { return false }
        done = true
        return true
      }
      if shouldWait {
        do {
          try await gate.wait()
        } catch {
          inner.close()
          throw error
        }
      }
    }
    return message
  }

  func close() { inner.close() }
}

private func makeTestNoiseChannelPair() throws -> (client: NoiseChannel, host: NoiseChannel) {
  let hostKey = NoiseKeyPair()
  let deviceKey = NoiseKeyPair()
  var clientHS = try NoiseHandshake(
    pattern: .ik, role: .initiator(remoteStaticKey: hostKey.publicKey), staticKey: deviceKey)
  var hostHS = try NoiseHandshake(pattern: .ik, role: .responder(accept: { _ in true }), staticKey: hostKey)
  let msg1 = try clientHS.writeMessage()
  _ = try hostHS.readMessage(msg1)
  let msg2 = try hostHS.writeMessage()
  _ = try clientHS.readMessage(msg2)
  return (NoiseChannel(ciphers: try clientHS.split()), NoiseChannel(ciphers: try hostHS.split()))
}

// MARK: - Fake WebRTC Peer Primitives for Deterministic P2P Tests (#1065, #952)

private final class FakePeerDataChannel: PeerDataChannel {
  private struct State {
    var open: Bool
    var closed: Bool
    var buffered: Int
    var onOpen: (@Sendable () -> Void)?
    var onMessage: (@Sendable (Data) -> Void)?
    var onClose: (@Sendable () -> Void)?
    var onError: (@Sendable (String) -> Void)?
    var onBufferedAmountLow: (@Sendable () -> Void)?
    var onSetThreshold: (@Sendable (Int) -> Void)?
  }

  let label: String
  private let state: Mutex<State>

  init(
    label: String = P2PConstants.dataLabel,
    isOpen: Bool = false,
    bufferedAmount: Int = 0,
    onSetThreshold: (@Sendable (Int) -> Void)? = nil
  ) {
    self.label = label
    self.state = Mutex(
      State(open: isOpen, closed: false, buffered: bufferedAmount, onSetThreshold: onSetThreshold))
  }

  var isOpen: Bool { state.withLock { $0.open && !$0.closed } }
  var hasOpenCallback: Bool { state.withLock { $0.onOpen != nil } }
  var isClosed: Bool { state.withLock { $0.closed } }
  var bufferedAmount: Int { state.withLock { $0.buffered } }

  func setBufferedAmount(_ bytes: Int) {
    let cb = state.withLock { state -> (@Sendable () -> Void)? in
      state.buffered = bytes
      return state.onBufferedAmountLow
    }
    if bytes == 0 { cb?() }
  }

  func setBufferedAmountLowThreshold(_ bytes: Int) {
    let hook = state.withLock { $0.onSetThreshold }
    hook?(bytes)
  }

  func setCallbacks(
    onOpen: (@Sendable () -> Void)?,
    onMessage: (@Sendable (Data) -> Void)?,
    onClose: (@Sendable () -> Void)?,
    onError: (@Sendable (String) -> Void)?,
    onBufferedAmountLow: (@Sendable () -> Void)?
  ) {
    state.withLock { state in
      state.onOpen = onOpen
      state.onMessage = onMessage
      state.onClose = onClose
      state.onError = onError
      state.onBufferedAmountLow = onBufferedAmountLow
    }
  }

  func fireOpen() {
    let cb = state.withLock { state -> (@Sendable () -> Void)? in
      guard !state.closed else { return nil }
      state.open = true
      return state.onOpen
    }
    cb?()
  }

  func send(_ data: Data) throws {
    let ok = state.withLock { $0.open && !$0.closed }
    guard ok else { throw TransportError.closed }
  }

  func close() {
    let cb = state.withLock { state -> (@Sendable () -> Void)? in
      guard !state.closed else { return nil }
      state.closed = true
      state.open = false
      return state.onClose
    }
    cb?()
  }
}

private final class FakePeerConnection: PeerConnection {
  private struct State {
    var connState: PeerConnectionState = .new
    var iceState: PeerIceState = .new
    var closed = false
    var createdChannel: FakePeerDataChannel?
    var onChannelCreated: (@Sendable (FakePeerDataChannel) -> Void)?
  }

  private let state: Mutex<State>
  private let channelFactory: @Sendable (String) -> FakePeerDataChannel

  init(
    channelFactory: @escaping @Sendable (String) -> FakePeerDataChannel,
    onChannelCreated: (@Sendable (FakePeerDataChannel) -> Void)? = nil
  ) {
    self.channelFactory = channelFactory
    self.state = Mutex(State(onChannelCreated: onChannelCreated))
  }

  var connectionState: PeerConnectionState { state.withLock { $0.connState } }
  var iceConnectionState: PeerIceState { state.withLock { $0.iceState } }
  var localDescription: PeerSessionDescription? { nil }
  var isClosed: Bool { state.withLock { $0.closed } }

  func setCallbacks(
    onLocalDescription: (@Sendable (PeerSessionDescription) -> Void)?,
    onIceCandidate: (@Sendable (PeerIceCandidate) -> Void)?,
    onDataChannel: (@Sendable (any PeerDataChannel) -> Void)?,
    onConnectionStateChange: (@Sendable (PeerConnectionState) -> Void)?,
    onIceStateChange: (@Sendable (PeerIceState) -> Void)?
  ) {}

  func createDataChannel(label: String, ordered: Bool) throws -> any PeerDataChannel {
    let ch = channelFactory(label)
    let cb = state.withLock { state -> (@Sendable (FakePeerDataChannel) -> Void)? in
      state.createdChannel = ch
      return state.onChannelCreated
    }
    cb?(ch)
    return ch
  }

  func setLocalDescription(type: PeerSessionDescription.Kind) throws {}
  func setRemoteDescription(_ description: PeerSessionDescription) throws {}
  func addIceCandidate(_ candidate: PeerIceCandidate) throws {}

  func close() {
    state.withLock { state in
      state.closed = true
      state.connState = .closed
      state.iceState = .closed
    }
  }
}

private final class FakePeerSystem: PeerSystem {
  private let makePC: @Sendable () -> FakePeerConnection

  init(makePC: @escaping @Sendable () -> FakePeerConnection) {
    self.makePC = makePC
  }

  func stunServers() async -> [String] { [] }
  func createPeerConnection(iceServers: [String]) throws -> any PeerConnection { makePC() }
}

// MARK: - #1118: Stale In-Flight Relay Token Exchange Guards

@Suite struct RelayTokenEpochGuardTests {
  private static func infoResponse(for request: URLRequest) -> (Data, HTTPURLResponse) {
    let body = Data(#"{"relay":"kettu","features":["relay-tokens","regions"]}"#.utf8)
    let http = HTTPURLResponse(
      url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
    return (body, http)
  }

  /// #1118: If `setActive(false)` (sign-out) or an account switch (`setActive(false)` ->
  /// `setActive(true)`) happens while Account A's relay token exchange is in flight, Account A's
  /// late response must never write into `self.relay`, expose Account A's `relayTokenGroups`, or
  /// clobber Account B's in-flight exchange task.
  @Test func staleRelayTokenExchangeDiscardedAfterSignOutAndAccountSwitch() async throws {
    let fixedNow = Date(timeIntervalSince1970: 1_800_000_000)
    let exchangeAGate = TestGate()
    let exchangeBGate = TestGate()
    let exchangeCState = Mutex(0)
    let tokenA = RelayToken(
      token: "kr1.account-a-token",
      expiresAt: fixedNow.addingTimeInterval(3600),
      relayGroups: [.official, .community]
    )
    let tokenB = RelayToken(
      token: "kr1.account-b-token",
      expiresAt: fixedNow.addingTimeInterval(3600),
      relayGroups: [.community]
    )

    let service = RelayRegionService(
      main: mainRelay,
      file: nil,
      accessToken: { _ in "access-token" },
      exchange: {
        let call = exchangeCState.withLock { count -> Int in
          count += 1
          return count
        }
        switch call {
        case 1:
          // Simulate an exchange whose HTTP read finishes even after task cancellation.
          try? await exchangeAGate.wait(ignoreCancellation: true)
          return tokenA
        case 2:
          try? await exchangeBGate.wait(ignoreCancellation: true)
          return tokenB
        default:
          return tokenB
        }
      },
      fetch: { request in Self.infoResponse(for: request) },
      now: { fixedNow },
      active: true
    )

    // Part 1: Sign-out during in-flight exchange A.
    let callA = Task { await service.token(refused: nil) }
    await exchangeAGate.waitUntilEntered()

    await service.setActive(false)
    exchangeAGate.release()

    let resultA = await callA.value
    #expect(resultA == nil)
    let snapshotAfterSignOut = await service.snapshot
    #expect(snapshotAfterSignOut.relayTokenGroups == nil)
    #expect(await service.allowed(["https://hk.relay.kettu.test", mainRelay]) == [mainRelay])

    // Part 2: Account switch (Account A -> Account B) while a new exchange A is still in flight.
    let switchGateA = TestGate()
    let switchGateB = TestGate()
    let switchCalls = Mutex(0)
    let switchService = RelayRegionService(
      main: mainRelay,
      file: nil,
      accessToken: { _ in "access-token" },
      exchange: {
        let call = switchCalls.withLock { count -> Int in
          count += 1
          return count
        }
        if call == 1 {
          try? await switchGateA.wait(ignoreCancellation: true)
          return tokenA
        } else {
          try? await switchGateB.wait(ignoreCancellation: true)
          return tokenB
        }
      },
      fetch: { request in Self.infoResponse(for: request) },
      now: { fixedNow },
      active: true
    )

    let switchCallA = Task { await switchService.token(refused: nil) }
    await switchGateA.waitUntilEntered()

    // Switch accounts: deactivate old account and immediately activate new account.
    await switchService.setActive(false)
    await switchService.setActive(true)

    // Account B starts its own exchange before Account A's late response lands.
    let switchCallB = Task { await switchService.token(refused: nil) }
    await switchGateB.waitUntilEntered()

    // Account A's stale HTTP response arrives first; must be ignored and must not clear B's task.
    switchGateA.release()
    let lateA = await switchCallA.value
    #expect(lateA == nil)
    #expect(await switchService.snapshot.relayTokenGroups == nil)

    // Account B's exchange completes and populates the cache cleanly.
    switchGateB.release()
    let freshB = await switchCallB.value
    #expect(freshB == tokenB.token)
    #expect(await switchService.snapshot.relayTokenGroups == [.community])
    #expect(await switchService.token(refused: nil) == tokenB.token)
  }

  @Test func clearingRelayTokenInvalidatesAnAccessTokenReadWhileRelayStaysActive() async throws {
    let access = TestGate()
    let exchanges = Mutex(0)
    let service = RelayRegionService(
      main: mainRelay, file: nil,
      accessToken: { _ in
        try? await access.wait(ignoreCancellation: true)
        return "access"
      },
      exchange: {
        exchanges.withLock { $0 += 1 }
        return RelayToken(token: "kr1.new", expiresAt: Date.now.addingTimeInterval(3600), relayGroups: [.community])
      },
      fetch: { Self.infoResponse(for: $0) }, active: true)
    let previous = Task { await service.token(refused: nil) }
    await access.waitUntilEntered()
    await service.clearRelayToken()
    access.release()
    #expect(await previous.value == nil)
    #expect(exchanges.withLock { $0 } == 0)
    #expect(await service.token(refused: nil) == "kr1.new")
    #expect(exchanges.withLock { $0 } == 1)
  }

  /// #1118 + #1119: `YuyuAccount.relayToken()` rejects an in-flight response if the user signs
  /// out before the HTTP request finishes, and `YuyuAccount.currentAccountId` updates
  /// synchronously before any `statuses()` subscriber observes the change.
  @Test func kettuAccountDropsStaleRelayTokenAndSyncsCurrentAccountIdBeforeWatchers() async throws {
    let relayTokenGate = TestGate()
    let base = URL(string: "https://www.kettu.test")!

    let service = AccountService(
      base: base,
      fetch: { request in
        let path = request.url?.path() ?? ""
        switch path {
        case "/api/oauth/token":
          let body = Data(
            #"{"access_token":"access-a","token_type":"Bearer","expires_in":3600,"refresh_token":"refresh-a"}"#.utf8)
          return (
            body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
          )
        case "/api/oauth/revoke":
          return (
            Data(), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
          )
        case "/api/v1/me":
          let body = Data(
            """
            {"account":{"id":"account-a","email":"ada@example.com","name":"Ada","avatarUrl":null,\
            "createdAt":"2026-11-01T00:00:00.000Z"},"subscription":{"status":"none"},\
            "plan":{"id":"free","name":"Free","maxDevices":3,"storageBytes":104857600},\
            "usage":{"devices":1,"storageBytes":0}}
            """.utf8)
          return (
            body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
          )
        case "/api/v1/relay/token":
          try? await relayTokenGate.wait(ignoreCancellation: true)
          let exp = Int((Date.now.timeIntervalSince1970 + 3600) * 1000)
          let body = Data(
            #"{"token":"kr1.stale-account-a","expiresAt":\#(exp),"relayGroups":["official","community"]}"#.utf8)
          return (
            body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
          )
        default:
          return (
            Data(), HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!
          )
        }
      }
    )

    let secrets = MemorySecrets()
    let account = YuyuAccount(
      service: service,
      store: AccountStore(store: secrets),
      client: AccountClientInfo(name: "iPhone", os: "iOS 26.1", arch: "arm64", version: "1.0.0"),
      language: { "en" }
    )

    // Register two independent watchers to verify currentAccountId is already updated on every wakeup.
    let watcher1Seen = Mutex<[(AccountStatus, String?)]>([])
    let watcher2Seen = Mutex<[(AccountStatus, String?)]>([])
    let watch1 = Task {
      for await status in account.statuses() {
        watcher1Seen.withLock { $0.append((status, account.currentAccountId)) }
      }
    }
    let watch2 = Task {
      for await status in account.statuses() {
        watcher2Seen.withLock { $0.append((status, account.currentAccountId)) }
      }
    }
    defer {
      watch1.cancel()
      watch2.cancel()
    }

    #expect(account.currentAccountId == nil)
    let signedIn = await account.signIn { url in
      #expect(account.currentAccountId == nil)
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
      let state = items.first(where: { $0.name == "state" })?.value ?? ""
      return URL(string: "\(AccountService.redirectURI)?code=code-a&state=\(state)")!
    }
    guard case .signedIn(let profile) = signedIn else {
      Issue.record("Expected sign-in to succeed")
      return
    }
    #expect(account.currentAccountId == profile.profile.id)
    let restored = YuyuAccount(
      service: service, store: AccountStore(store: secrets),
      client: AccountClientInfo(name: "iPhone", os: "iOS 26.1", arch: "arm64", version: "1.0.0"),
      language: { "en" })
    #expect(restored.currentAccountId == profile.profile.id)

    try await waitFor {
      watcher1Seen.withLock { $0.contains { $0.0 == signedIn } }
        && watcher2Seen.withLock { $0.contains { $0.0 == signedIn } }
    }
    #expect(watcher1Seen.withLock { $0.last?.1 } == profile.profile.id)
    #expect(watcher2Seen.withLock { $0.last?.1 } == profile.profile.id)

    // Start relayToken() exchange and pause inside the HTTP call.
    let tokenTask = Task { try await account.relayToken() }
    await relayTokenGate.waitUntilEntered()

    // Sign out while `/api/v1/relay/token` is still in flight.
    await account.signOut()
    #expect(account.currentAccountId == nil)

    // Both watchers must observe `currentAccountId == nil` the instant `.signedOut` is delivered.
    try await waitFor {
      watcher1Seen.withLock { $0.last?.0.account == nil }
        && watcher2Seen.withLock { $0.last?.0.account == nil }
    }
    #expect(watcher1Seen.withLock { $0.last?.1 } == nil)
    #expect(watcher2Seen.withLock { $0.last?.1 } == nil)

    // Release the late HTTP response from Account A; `relayToken()` must discard it and throw.
    relayTokenGate.release()
    do {
      _ = try await tokenTask.value
      Issue.record("Expected AccountNotSignedIn for stale in-flight relayToken exchange")
    } catch is AccountNotSignedIn {
      // Expected.
    } catch {
      Issue.record("Expected AccountNotSignedIn, got \(error)")
    }
  }
}

// MARK: - #1119: Active/In-Flight Official Relay & Account Change Teardown

@Suite struct RemoteChannelAccountAndRelayRaceTests {
  /// #1119 Race 1A: Turning off the official relay while an official-relay dial/handshake is in
  /// flight (`session == nil`) cancels `activeAttempt` and never leaves an official session open.
  @Test func cancelsInFlightOfficialRelayAttemptWhenRelayTurnedOff() async throws {
    let gate = TestGate()
    let relayOn = Mutex(true)
    let setup = await Setup(addresses: [])
    let hostRelay = HostRelay(id: Relay.hostId(publicKey: setup.known.publicKey), urls: [mainRelay])
    let relays = FakeRelays()
    relays.online(hostRelay.id, host: setup.host)
    await setup.host.useRelay(hostRelay)

    var known = setup.known
    known.relay = hostRelay
    let access = RemoteChannel.RelayAccess(
      main: mainRelay,
      token: { _ in "token-a" },
      allowed: { relayOn.withLock { $0 } },
      open: { url, pin in
        GatedAttemptSocket(inner: try relays.open(url, pin), gate: gate)
      }
    )

    var timing = fastTiming
    timing.attempt = .seconds(5)
    let channel = RemoteChannel(
      host: known,
      client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { setup.device },
      relay: access,
      account: { "acct-a" },
      timing: timing
    )
    let recorder = Recorder(channel.messages())

    await gate.waitUntilEntered()
    #expect(!recorder.states.contains(.connected))

    relayOn.withLock { $0 = false }
    await channel.relayChanged()
    gate.release()

    try await waitFor { relays.sockets.allSatisfy { $0.isClosed } }
    try? await Task.sleep(for: .milliseconds(80))
    #expect(!recorder.states.contains(.connected))
    await channel.stop()
  }

  /// #1119 Race 1B: Even if `relay.allowed()` flips off right before `.welcomed` returns (without
  /// `relayChanged()` running first), `run()` re-verifies relay permission before promoting
  /// `.welcomed` to `self.session` and closes the transport immediately.
  @Test func rejectsWelcomedOfficialRelaySessionWhenRelayFlagFlippedMidAttempt() async throws {
    let gate = TestGate()
    let relayOn = Mutex(true)
    let setup = await Setup(addresses: [])
    let hostRelay = HostRelay(id: Relay.hostId(publicKey: setup.known.publicKey), urls: [mainRelay])
    let relays = FakeRelays()
    relays.online(hostRelay.id, host: setup.host)
    await setup.host.useRelay(hostRelay)

    var known = setup.known
    known.relay = hostRelay
    let access = RemoteChannel.RelayAccess(
      main: mainRelay,
      token: { _ in "token-a" },
      allowed: { relayOn.withLock { $0 } },
      open: { url, pin in
        GatedAttemptSocket(inner: try relays.open(url, pin), gate: gate)
      }
    )

    var timing = fastTiming
    timing.attempt = .seconds(5)
    let channel = RemoteChannel(
      host: known,
      client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { setup.device },
      relay: access,
      account: { "acct-a" },
      timing: timing
    )
    let recorder = Recorder(channel.messages())

    await gate.waitUntilEntered()
    // Flip allowed() off WITHOUT calling relayChanged() and let the handshake/welcome finish.
    relayOn.withLock { $0 = false }
    gate.release()

    try await waitFor { relays.sockets.allSatisfy { $0.isClosed } }
    try? await Task.sleep(for: .milliseconds(80))
    #expect(!recorder.states.contains(.connected))
    await channel.stop()
  }

  /// #1119 Race 1C: Signing out or switching accounts while an official-relay attempt is in flight
  /// cancels/rejects the attempt and never leaves an old-account or official-relay session open.
  @Test func cancelsAndRejectsInFlightOfficialAttemptOnSignOutAndAccountSwitch() async throws {
    for (nextAccount, callAccountChanged) in [
      (nil as String?, true),
      ("acct-b", true),
      ("acct-b", false),
    ] {
      let gate = TestGate()
      let currentAccount = Mutex<String?>("acct-a")
      let tokens = Mutex<[String?]>(["token-a"])
      let setup = await Setup(addresses: [])
      let hostRelay = HostRelay(id: Relay.hostId(publicKey: setup.known.publicKey), urls: [mainRelay])
      let relays = FakeRelays()
      relays.online(hostRelay.id, host: setup.host)
      await setup.host.useRelay(hostRelay)
      await setup.host.signIn("acct-a")

      var known = setup.known
      known.relay = hostRelay
      known.account = "acct-a"
      let access = RemoteChannel.RelayAccess(
        main: mainRelay,
        token: { _ in tokens.withLock { $0.first ?? nil } },
        allowed: { true },
        open: { url, pin in
          GatedAttemptSocket(inner: try relays.open(url, pin), gate: gate)
        }
      )

      var timing = fastTiming
      timing.attempt = .seconds(5)
      let channel = RemoteChannel(
        host: known,
        client: ClientInfo(version: "1.2.3", platform: "ios"),
        deviceKey: { setup.device },
        relay: access,
        account: { currentAccount.withLock { $0 } },
        timing: timing
      )
      let recorder = Recorder(channel.messages())

      await gate.waitUntilEntered()
      currentAccount.withLock { $0 = nextAccount }
      tokens.withLock { $0 = nextAccount == nil ? [nil] : ["token-b"] }
      if callAccountChanged {
        await channel.accountChanged()
      }
      gate.release()

      try await waitFor { relays.sockets.allSatisfy { $0.isClosed } }
      try? await Task.sleep(for: .milliseconds(80))
      #expect(!recorder.states.contains(.connected))
      await channel.stop()
    }
  }

  /// #1119: Turning off the official relay mid-attempt on a dual-relay host cancels the official
  /// dial and immediately reconnects over the owner-hosted relay without waiting for backoff.
  @Test func turningOffOfficialRelayMidAttemptSwitchesToOwnRelayPromptly() async throws {
    let gate = TestGate()
    let relayOn = Mutex(true)
    let setup = await Setup(addresses: [])
    let hostRelay = HostRelay(
      id: Relay.hostId(publicKey: setup.known.publicKey),
      urls: [mainRelay],
      own: OwnRelayEndpoint(url: ownRelay, pin: ownPin)
    )
    let relays = FakeRelays()
    relays.own(ownRelay)
    relays.online(hostRelay.id, host: setup.host)
    await setup.host.useRelay(hostRelay)

    var known = setup.known
    known.relay = hostRelay
    known.relayRoutePreference = .official
    var access = RemoteChannel.RelayAccess(
      main: mainRelay,
      token: { _ in "token-a" },
      allowed: { relayOn.withLock { $0 } },
      open: { url, pin in
        let raw = try relays.open(url, pin)
        let isOfficial = url.host() == URL(string: mainRelay)?.host()
        return GatedAttemptSocket(inner: raw, gate: isOfficial ? gate : nil)
      }
    )
    access.stagger = .seconds(5)

    var timing = fastTiming
    timing.attempt = .seconds(5)
    timing.backoff = .seconds(5)
    let channel = RemoteChannel(
      host: known,
      client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { setup.device },
      relay: access,
      account: { "acct-a" },
      timing: timing
    )
    let recorder = Recorder(channel.messages())

    await gate.waitUntilEntered()
    relayOn.withLock { $0 = false }
    await channel.relayChanged()
    gate.release()

    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.reaches.last == .relay(origin: ownRelay, region: nil, own: true))
    let officialSockets = relays.sockets.filter { $0.url.host() == URL(string: mainRelay)?.host() }
    try await waitFor { officialSockets.allSatisfy { $0.isClosed } }
    await channel.stop()
  }
}

// MARK: - #1065: P2P drained(below:) Cancellation & MuxStream.cancel() Wakeup

@Suite struct P2PDrainCancellationAndStreamCancelTests {
  /// #1065 Part 1: `DataChannelTransport.drained(below:)` wakes immediately on task cancellation
  /// (and returns immediately when called on an already-cancelled task) without closing the channel.
  @Test func dataChannelTransportDrainedRespectsTaskCancellation() async throws {
    let channel = FakePeerDataChannel(isOpen: true, bufferedAmount: DataLaneConstants.transportHighWater * 2)
    let transport = DataChannelTransport(channel: channel)
    defer { transport.close() }

    // 1. Live task waiting in drained(below:) wakes immediately on cancel without closing channel.
    let waitTask = Task {
      await transport.drained(below: DataLaneConstants.transportHighWater)
    }
    try? await Task.sleep(for: .milliseconds(30))
    waitTask.cancel()

    let finished = Mutex(false)
    let monitor = Task {
      await waitTask.value
      finished.withLock { $0 = true }
    }
    try await waitFor { finished.withLock { $0 } }
    await monitor.value
    #expect(!channel.isClosed)

    // 2. Calling drained(below:) from an already-cancelled task returns immediately.
    let preCancelledFinished = Mutex(false)
    let preCancelled = Task {
      while !Task.isCancelled { await Task.yield() }
      await transport.drained(below: DataLaneConstants.transportHighWater)
      preCancelledFinished.withLock { $0 = true }
    }
    preCancelled.cancel()
    try await waitFor { preCancelledFinished.withLock { $0 } }
    await preCancelled.value
    #expect(!channel.isClosed)
  }

  /// #1065 Part 2: `MuxStream.cancel()` wakes a writer blocked in `transport.drained(below:)` and
  /// releases the write turn, and cancelling the writer task also wakes `drained(below:)` with
  /// `CancellationError`.
  @Test func muxStreamCancelAndTaskCancelWakeBackPressuredWriter() async throws {
    let target = LaneTarget.plugin(pluginId: "sh.kettu.remote-desktop", channel: "rd/video")

    // Part A: stream.cancel() wakes writer blocked in DataChannelTransport.drained(below:).
    do {
      let fakeChannel = FakePeerDataChannel(isOpen: true, bufferedAmount: DataLaneConstants.transportHighWater * 2)
      let dcTransport = DataChannelTransport(channel: fakeChannel)
      defer { dcTransport.close() }
      let (clientNoise, _) = try makeTestNoiseChannelPair()
      let muxTransport = NoiseStreamMuxTransport(transport: dcTransport, channel: clientNoise)
      let mux = StreamMux(role: .initiator, transport: muxTransport, defaultWindowBytes: 65_536)

      // Open stream and immediately acknowledge so it has send credit and hits drained(below:).
      let openTask = Task { try await mux.openStream(target: target, initWindow: 65_536) }
      try await waitFor { mux.activeCount == 1 }
      mux.handleJson(DataLaneControlMessage.ackOk(stream: 1, initWindow: 65_536).json)
      let stream = try await openTask.value

      let writeTask = Task<Void, any Error> {
        try await stream.write(Data(repeating: 0xAB, count: 1024))
      }
      try? await Task.sleep(for: .milliseconds(40))

      // Cancel the stream without cancelling the writer task or draining bufferedAmount.
      let cancelErr = HostRequestError(code: "cancelled", message: "Stream aborted while back-pressured")
      stream.cancel(cancelErr)

      do {
        try await writeTask.value
        Issue.record("Expected HostRequestError after stream.cancel()")
      } catch let err as HostRequestError {
        #expect(err.code == "cancelled")
      } catch {
        Issue.record("Expected HostRequestError, got \(error)")
      }

      // Subsequent write must fail immediately (proving the write turn was released).
      do {
        try await stream.write(Data([0x01]))
        Issue.record("Expected closed error on subsequent write")
      } catch let err as HostRequestError {
        #expect(err.code == "cancelled")
      }
    }

    // Part B: Cancelling the writer task directly wakes drained(below:) with CancellationError.
    do {
      let fakeChannel = FakePeerDataChannel(isOpen: true, bufferedAmount: DataLaneConstants.transportHighWater * 2)
      let dcTransport = DataChannelTransport(channel: fakeChannel)
      defer { dcTransport.close() }
      let (clientNoise, _) = try makeTestNoiseChannelPair()
      let muxTransport = NoiseStreamMuxTransport(transport: dcTransport, channel: clientNoise)
      let mux = StreamMux(role: .initiator, transport: muxTransport, defaultWindowBytes: 65_536)

      let openTask = Task { try await mux.openStream(target: target, initWindow: 65_536) }
      try await waitFor { mux.activeCount == 1 }
      mux.handleJson(DataLaneControlMessage.ackOk(stream: 1, initWindow: 65_536).json)
      let stream = try await openTask.value

      let writeTask = Task<Void, any Error> {
        try await stream.write(Data(repeating: 0xCD, count: 1024))
      }
      try? await Task.sleep(for: .milliseconds(40))
      writeTask.cancel()

      do {
        try await writeTask.value
        Issue.record("Expected CancellationError when writer task is cancelled")
      } catch is CancellationError {
        // Expected.
      } catch {
        Issue.record("Expected CancellationError, got \(error)")
      }
      #expect(!fakeChannel.isClosed)
      stream.cancel()
    }
  }
}

// MARK: - #952: PeerOffer.handleChannelOpen() Atomic Settlement & Waiter Resumption

@Suite struct PeerOfferOpenRaceTests {
  /// #952: A caller invoking `PeerOffer.waitForOpen()` during the window while
  /// `handleChannelOpen()` is executing `shared.attach(channel)` must still be resumed cleanly
  /// once `state.result` is published instead of hanging forever.
  @Test func waitForOpenDuringAttachWindowResumesWithoutHanging() async throws {
    let enteredAttach = Mutex(false)
    let releaseAttach = DispatchSemaphore(value: 0)
    let createdChannel = Mutex<FakePeerDataChannel?>(nil)

    let system = FakePeerSystem {
      FakePeerConnection(
        channelFactory: { label in
          FakePeerDataChannel(
            label: label,
            onSetThreshold: { _ in
              // Runs synchronously inside `SharedPeerConnection.attach(channel)`.
              enteredAttach.withLock { $0 = true }
              _ = releaseAttach.wait(timeout: .now() + .seconds(5))
            }
          )
        },
        onChannelCreated: { ch in
          createdChannel.withLock { $0 = ch }
        }
      )
    }

    let offer = PeerOffer(system: system, label: .data, timeout: .seconds(5), send: { _ in })
    defer { offer.close() }

    try await waitFor { createdChannel.withLock { $0 }?.hasOpenCallback == true }
    let channel = try #require(createdChannel.withLock { $0 })

    // Trigger `handleChannelOpen()` on a background thread so it pauses inside `attach(channel)`.
    DispatchQueue.global().async {
      channel.fireOpen()
    }
    try await waitFor { enteredAttach.withLock { $0 } }

    // Now invoke `waitForOpen()` right inside the attach window (between lock 1 and lock 2).
    let waitTask = Task { try await offer.waitForOpen() }
    try? await Task.sleep(for: .milliseconds(40))
    releaseAttach.signal()

    let transport = try await waitTask.value
    #expect(offer.isReusable)

    // Subsequent `waitForOpen()` after settlement returns immediately with the same transport.
    let second = try await offer.waitForOpen()
    #expect(second === transport)
  }

  /// #952: Calling `PeerOffer.close()` while `handleChannelOpen()` is inside `attach(channel)`
  /// fails any waiting `waitForOpen()` with `.closed` and tears down the peer connection.
  @Test func closeDuringAttachWindowFailsWaiterAndClosesPeerConnection() async throws {
    let enteredAttach = Mutex(false)
    let releaseAttach = DispatchSemaphore(value: 0)
    let createdChannel = Mutex<FakePeerDataChannel?>(nil)
    let createdPC = Mutex<FakePeerConnection?>(nil)

    let system = FakePeerSystem {
      let pc = FakePeerConnection(
        channelFactory: { label in
          FakePeerDataChannel(
            label: label,
            onSetThreshold: { _ in
              enteredAttach.withLock { $0 = true }
              _ = releaseAttach.wait(timeout: .now() + .seconds(5))
            }
          )
        },
        onChannelCreated: { ch in
          createdChannel.withLock { $0 = ch }
        }
      )
      createdPC.withLock { $0 = pc }
      return pc
    }

    let offer = PeerOffer(system: system, label: .data, timeout: .seconds(5), send: { _ in })
    try await waitFor { createdChannel.withLock { $0 }?.hasOpenCallback == true }
    let channel = try #require(createdChannel.withLock { $0 })
    let pc = try #require(createdPC.withLock { $0 })

    DispatchQueue.global().async {
      channel.fireOpen()
    }
    try await waitFor { enteredAttach.withLock { $0 } }

    let waitTask = Task { try await offer.waitForOpen() }
    try? await Task.sleep(for: .milliseconds(30))
    offer.close()
    releaseAttach.signal()

    do {
      _ = try await waitTask.value
      Issue.record("Expected P2pPunchError(.closed)")
    } catch let error as P2pPunchError {
      #expect(error.reason == .closed)
    } catch {
      Issue.record("Expected P2pPunchError, got \(error)")
    }

    try await waitFor { pc.isClosed && channel.isClosed }
    #expect(!offer.isReusable)
  }
}

// MARK: - #951: RemoteChannel.requests(_:) Batch Holding Race with stop() / unreachable

@Suite struct RemoteChannelBatchHoldingTests {
  /// #951: Racing `RemoteChannel.stop()` against `RemoteChannel.requests(_:)` while child tasks
  /// are entering `held(...)` must resume every continuation cleanly and never hang.
  @Test func stopRacingWithBatchHoldingResumesAllContinuations() async throws {
    for _ in 0..<25 {
      let connectGate = TestGate()
      let setup = await Setup()
      let channel = RemoteChannel(
        host: setup.known,
        client: ClientInfo(version: "1.2.3", platform: "ios"),
        deviceKey: { setup.device },
        timing: fastTiming,
        connect: { _ in
          try await connectGate.wait()
          throw TransportError.closed
        }
      )
      _ = channel.messages()
      await connectGate.waitUntilEntered()

      let batch: [(method: String, params: JSONValue)] = [
        ("m1", .null), ("m2", .null), ("m3", .null), ("m4", .null),
      ]
      let batchTask = Task { await channel.requests(batch) }
      let stopTask = Task {
        await Task.yield()
        await channel.stop()
      }

      let results = await batchTask.value
      await stopTask.value
      connectGate.release()

      #expect(results.count == batch.count)
      for result in results {
        if case .success = result {
          Issue.record("Expected failure result when channel stops during batch holding")
        }
      }
    }
  }

  /// #951: If a channel transitions to `.unreachable` (calling `failQueued()`) while a batch is
  /// partially registered in `holding`, all calls in that batch fail cleanly without stranding
  /// subsequent child tasks on an unreachable batch count.
  @Test func unreachableTransitionDuringBatchHoldingDoesNotHang() async throws {
    for _ in 0..<15 {
      let setup = await Setup()
      let failGate = TestGate()
      let channel = RemoteChannel(
        host: setup.known,
        client: ClientInfo(version: "1.2.3", platform: "ios"),
        deviceKey: { setup.device },
        timing: fastTiming,
        connect: { _ in
          try await failGate.wait()
          throw TransportError.closed
        }
      )
      let recorder = Recorder(channel.messages())
      await failGate.waitUntilEntered()

      let batch: [(method: String, params: JSONValue)] = [
        ("a", .null), ("b", .null), ("c", .null), ("d", .null),
      ]
      let batchTask = Task { await channel.requests(batch) }
      failGate.release()

      let results = await batchTask.value
      #expect(results.count == batch.count)
      for result in results {
        if case .success = result {
          Issue.record("Expected failure result when channel becomes unreachable")
        }
      }
      try await recorder.until { $0.states.last == .unreachable }
      await channel.stop()
    }
  }
}

// MARK: - #950: ClientDataLane Deallocation (No StreamMux Retain Cycle)

private final class WeakBox<T: AnyObject & Sendable>: Sendable {
  private struct Inner {
    weak var value: T?
  }

  private let inner = Mutex(Inner())

  var value: T? {
    get { inner.withLock { $0.value } }
    set { inner.withLock { $0.value = newValue } }
  }
}

@Suite struct ClientDataLaneMemoryLeakTests {
  /// #950: Closing a `ClientDataLane` (even after stream churn exercising `onActiveCountChange`
  /// and with an `onEnded` callback) must release `ClientDataLane`, its `StreamMux`, and its
  /// underlying `Transport` with zero retain cycles.
  @Test func clientDataLaneDeallocatesCleanlyAfterClose() async throws {
    let target = LaneTarget.plugin(pluginId: "sh.kettu.remote-desktop", channel: "rd/control")
    let (clientTransport, hostTransport) = MemoryTransport.pair()
    let (clientChannel, hostChannel) = try makeTestNoiseChannelPair()

    let hostTask = Task {
      var recv = hostChannel
      var send = hostChannel
      while let frame = try? await hostTransport.receive() {
        guard case .json(let json) = try? recv.open(frame),
          case .open(let streamId, _, _, _) = DataLaneControlMessage(json: json)
        else { continue }
        let ack = DataLaneControlMessage.ackOk(stream: streamId, initWindow: 4096).json
        if let frames = try? send.seal(.json(ack)) {
          for frame in frames { try? hostTransport.send(frame) }
        }
      }
    }
    defer {
      hostTask.cancel()
      hostTransport.close()
    }

    let endedCount = Mutex(0)
    let weakLane = WeakBox<ClientDataLane>()
    let weakMux = WeakBox<StreamMux>()

    do {
      var lane: ClientDataLane? = ClientDataLane(
        transport: clientTransport,
        channel: clientChannel,
        routeKind: .lanDirect,
        welcomeVersion: 4,
        welcomeFeatures: [dataLaneFeature],
        idleTimeout: .seconds(60),
        quietInterval: .seconds(60),
        onEnded: { endedCount.withLock { $0 += 1 } }
      )
      weakLane.value = lane
      weakMux.value = lane?.mux

      // Exercise `onActiveCountChange` callback through `selfBox` while active.
      let stream = try await lane!.openStream(target: target, initWindow: 4096)
      #expect(lane?.activeStreams == 1)
      stream.cancel()
      #expect(lane?.activeStreams == 0)

      lane?.close()
      lane = nil
    }

    // Close peer side and wait for background readLoop/keepalive/idle tasks to unwind.
    hostTransport.close()
    try await waitFor { weakLane.value == nil && weakMux.value == nil }
    #expect(endedCount.withLock { $0 } == 1)
    #expect(weakLane.value == nil)
    #expect(weakMux.value == nil)
  }
}
