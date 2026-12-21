import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite("HostConnectionRecovery")
struct HostConnectionRecoveryTests {
  /// Simulates `HostModel`'s base-list reload loop over a live `RemoteChannel` so end-to-end tests
  /// exercise the exact `#367` failure and Retry recovery path with real Noise transports.
  private actor LiveHostReloadHarness {
    let channel: RemoteChannel
    let client: HostClient
    private(set) var recovery = HostConnectionRecovery()
    private(set) var reloadAttempts = 0
    private(set) var reloadSuccesses = 0
    private var resuming = false
    private var reloadTask: Task<Void, Never>?
    private var consumerTask: Task<Void, Never>?

    init(channel: RemoteChannel) {
      self.channel = channel
      self.client = HostClient(channel: channel)
    }

    func start() {
      let messages = channel.messages()
      consumerTask = Task { [weak self] in
        for await message in messages {
          guard let self else { return }
          await self.handle(message)
        }
      }
    }

    func stop() async {
      consumerTask?.cancel()
      consumerTask = nil
      recovery.stop()
      reloadTask?.cancel()
      reloadTask = nil
      await channel.stop()
    }

    var state: ConnectionState { recovery.displayedState }
    var channelState: ConnectionState { recovery.channelState }

    func retry() {
      switch recovery.retry(hasRemote: true) {
      case .none, .reloadInPlace:
        return
      case .retryTransport:
        let remote = channel
        Task { await remote.retry() }
      case .reconnectTransport:
        let remote = channel
        Task { await remote.reconnect() }
      }
    }

    private func handle(_ message: ChannelMessage) {
      switch message {
      case .resumed:
        resuming = true
      case .state(let next):
        let generation = recovery.channelStateChanged(next, resuming: resuming)
        if next != .connected {
          reloadTask?.cancel()
          reloadTask = nil
        }
        if next == .connected {
          resuming = false
          if let generation {
            startReload(generation: generation)
          }
        }
      default:
        break
      }
    }

    private func startReload(generation: Int) {
      reloadTask?.cancel()
      reloadTask = Task { [weak self] in
        guard let self else { return }
        await self.reload(generation: generation)
      }
    }

    private func reload(generation: Int) async {
      reloadAttempts += 1
      do {
        async let sessions = client.sessionsSync()
        async let projects = client.projects()
        async let agents = client.agents()
        async let options = client.agentOptions()
        _ = try await (sessions, projects, agents, options)
        guard !Task.isCancelled, recovery.reloadSucceeded(generation: generation) else { return }
        reloadSuccesses += 1
      } catch {
        guard !Task.isCancelled else { return }
        recovery.reloadFailed(generation: generation)
      }
    }
  }

  /// Configures `TestHost` to answer the 4 base list RPCs, optionally failing one RPC on connection 1.
  private static func installBaseListResponder(on host: TestHost, failOnFirstConnection: Bool) async {
    await host.onRequest { method, _, connection in
      if failOnFirstConnection && connection == 1 && method == "projects.list" {
        return .failure(HostRequestError(code: "internal", message: "Transient projects.list failure"))
      }
      switch method {
      case "sessions.list", "projects.list", "agents.list", "agents.options":
        return .success(.array([]))
      default:
        return nil
      }
    }
  }

  @Test func issue367RetryRecoversWhenCurrentGenerationReloadFailsWithLiveSession() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    await Self.installBaseListResponder(on: setup.host, failOnFirstConnection: true)

    let harness = LiveHostReloadHarness(channel: setup.channel())
    await harness.start()

    // Connection #1 succeeds, current-generation reload fails on `projects.list` -> displayed state
    // transitions to `.unreachable` while the underlying RemoteChannel still holds a live session.
    try await waitFor {
      let state = await harness.state
      let attempts = await harness.reloadAttempts
      return state == .unreachable && attempts == 1
    }
    #expect(await harness.channelState == .connected)
    #expect(await setup.host.connections == 1)

    // Tapping Retry must NOT silently no-op on `session == nil`; it reconnects cleanly, re-runs
    // the base list RPCs on connection #2, and transitions back to `.connected`.
    await harness.retry()
    try await waitFor {
      let state = await harness.state
      let successes = await harness.reloadSuccesses
      return state == .connected && successes == 1
    }
    #expect(await setup.host.connections == 2)
    #expect(await harness.reloadAttempts == 2)
    #expect(await setup.host.hellos.last?["resume"] == nil)

    await harness.stop()
  }

  @Test func retryRecoversWhenLiveSessionGoesSilentlyHalfOpenAfterReloadFailure() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    await Self.installBaseListResponder(on: setup.host, failOnFirstConnection: true)

    var timing = fastTiming
    timing.quiet = .seconds(60)
    timing.answer = .seconds(60)
    timing.waitingQuiet = .seconds(60)
    timing.waitingAnswer = .seconds(60)

    let harness = LiveHostReloadHarness(channel: setup.channel(timing: timing))
    await harness.start()

    try await waitFor {
      let state = await harness.state
      let attempts = await harness.reloadAttempts
      return state == .unreachable && attempts == 1
    }
    #expect(await harness.channelState == .connected)

    // Socket #1 becomes silently half-open (dead without closing) while `session != nil`.
    await setup.host.silence()

    let started = ContinuousClock.now
    await harness.retry()
    try await waitFor {
      let state = await harness.state
      let successes = await harness.reloadSuccesses
      return state == .connected && successes == 1
    }
    #expect(ContinuousClock.now - started < .seconds(2))
    #expect(await setup.host.connections == 2)
    #expect(await harness.reloadAttempts == 2)

    await harness.stop()
  }

  @Test func offlineRetryWithNoLiveSessionPreservesNormalRetryTransport() {
    var recovery = HostConnectionRecovery()
    #expect(recovery.channelStateChanged(.unreachable, resuming: false) == nil)
    #expect(recovery.displayedState == .unreachable)
    #expect(recovery.channelState == .unreachable)
    #expect(recovery.retry(hasRemote: true) == .retryTransport)

    #expect(
      recovery.channelStateChanged(.hostOffline(since: Date(timeIntervalSince1970: 1_000)), resuming: false) == nil)
    #expect(recovery.retry(hasRemote: true) == .retryTransport)
  }

  @Test func staleGenerationReloadFailureIsIgnoredAndNeverClobbersNewConnectedState() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)

    // Disconnect and reconnect rapidly before generation 1 finishes.
    #expect(recovery.channelStateChanged(.reconnecting, resuming: false) == nil)
    let gen3 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen3 == 3)
    #expect(recovery.displayedState == .connected)

    // Late error from stale generation 1 MUST be ignored (preserves #25 / PR #56 protection).
    #expect(recovery.reloadFailed(generation: 1) == false)
    #expect(recovery.displayedState == .connected)
    #expect(recovery.reloadGeneration == 3)
    #expect(recovery.needsReload == true)

    // Late success from stale generation 1 MUST also be ignored.
    #expect(recovery.reloadSucceeded(generation: 1) == false)
    #expect(recovery.needsReload == true)

    // Current generation 3 completes cleanly.
    #expect(recovery.reloadSucceeded(generation: 3) == true)
    #expect(recovery.needsReload == false)
    #expect(recovery.displayedState == .connected)
  }

  @Test func resumedReconnectAfterFailedReloadStillTriggersBaseListReload() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)

    // Reload fails while connected.
    #expect(recovery.reloadFailed(generation: 1) == true)
    #expect(recovery.displayedState == .unreachable)
    #expect(recovery.needsReload == true)

    // If transport drops and later resumes the same device session before the user taps Retry,
    // `needsReload` remains true so the resumed `.connected` transition still re-fetches base lists.
    #expect(recovery.channelStateChanged(.reconnecting, resuming: false) == nil)
    let resumedGen = recovery.channelStateChanged(.connected, resuming: true)
    #expect(resumedGen == 3)
    #expect(recovery.reloadSucceeded(generation: 3) == true)
    #expect(recovery.needsReload == false)

    // Once a reload has succeeded, a normal resumed drop/reconnect skips redundant full reload.
    #expect(recovery.channelStateChanged(.reconnecting, resuming: false) == nil)
    #expect(recovery.channelStateChanged(.connected, resuming: true) == nil)
  }

  @Test func nonRemoteChannelReloadsInPlaceOnRetry() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)
    #expect(recovery.reloadFailed(generation: 1) == true)
    #expect(recovery.displayedState == .unreachable)

    #expect(recovery.retry(hasRemote: false) == .reloadInPlace(generation: 2))
    #expect(recovery.displayedState == .connected)
    #expect(recovery.reloadSucceeded(generation: 2) == true)
    #expect(recovery.needsReload == false)
  }

  @Test func healthyConnectedRetryIsNoOpUnlessForcedForUpdateRestart() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)
    #expect(recovery.reloadSucceeded(generation: 1) == true)

    #expect(recovery.retry(hasRemote: true) == .none)
    #expect(recovery.retry(hasRemote: true, forceReconnect: true) == .reconnectTransport)
  }
}
