import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite("HostConnectionRecovery")
struct HostConnectionRecoveryTests {
  /// Follows `HostModel`'s base-list reload over a live `RemoteChannel`, so end-to-end tests go
  /// through a list that fails and Retry with real Noise transports.
  private actor LiveHostReloadHarness {
    let channel: RemoteChannel
    let client: HostClient
    private(set) var recovery = HostConnectionRecovery()
    private(set) var reloadAttempts = 0
    private(set) var reloadSuccesses = 0
    private(set) var gaps: [HostList: HostListGap] = [:]
    private(set) var cache = HostCache()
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

    func retry() {
      switch recovery.retry(hasRemote: true) {
      case .none:
        return
      case .reloadInPlace(let generation):
        startReload(generation: generation)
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
      let lists = await client.lists(since: nil)
      guard !Task.isCancelled, recovery.isCurrentReload(generation) else { return }
      cache.load(lists)
      guard !lists.isInterrupted else { return }
      gaps = lists.gaps
      guard gaps.isEmpty else {
        recovery.reloadFailed(generation: generation)
        return
      }
      if recovery.reloadSucceeded(generation: generation) { reloadSuccesses += 1 }
    }
  }

  /// Configures `TestHost` to answer the 4 base list RPCs, failing the first `projects.list`.
  private static func answerListsFailingProjectsOnce(on host: TestHost) async {
    let failed = Mutex(false)
    await host.onRequest { method, _, _ in
      if method == "projects.list",
        failed.withLock({
          let first = !$0; $0 = true; return first
        })
      {
        return .failure(HostRequestError(code: "internal", message: "Transient projects.list failure"))
      }
      switch method {
      case "sessions.list": return .success((try? .array([JSONValue(parsing: Data(summaryText("a").utf8))])) ?? [])
      case "projects.list", "agents.list", "agents.options": return .success(.array([]))
      default: return nil
      }
    }
  }

  @Test func aListThatFailsLeavesTheHostConnectedAndRetryReadsItAgain() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    await Self.answerListsFailingProjectsOnce(on: setup.host)

    let harness = LiveHostReloadHarness(channel: setup.channel())
    await harness.start()

    // The host stays connected and the other lists are there; only the projects are missing.
    try await waitFor { await harness.gaps == [.projects: .whole] }
    #expect(await harness.state == .connected)
    #expect(await harness.cache.known == [.sessions, .agents, .agentOptions])
    #expect(await harness.cache.summaries.keys.sorted() == ["a"])

    // Retry reads them again on the same connection, which the open sessions go on using.
    await harness.retry()
    try await waitFor { await harness.reloadSuccesses == 1 }
    #expect(await harness.state == .connected)
    #expect(await harness.gaps.isEmpty)
    #expect(await harness.cache.known.contains(.projects))
    #expect(await setup.host.connections == 1)
    #expect(await harness.reloadAttempts == 2)

    await harness.stop()
  }

  @Test func retryRecoversWhenLiveSessionGoesSilentlyHalfOpenAfterReloadFailure() async throws {
    let setup = await Setup()
    await setup.host.speak(3)
    await Self.answerListsFailingProjectsOnce(on: setup.host)

    let harness = LiveHostReloadHarness(channel: setup.channel())
    await harness.start()
    try await waitFor { await harness.gaps == [.projects: .whole] }
    #expect(await harness.state == .connected)

    // Socket #1 becomes silently half-open: the request Retry sends has the channel check it,
    // connect again and read the lists there.
    await setup.host.silence()
    await harness.retry()
    try await waitFor {
      let state = await harness.state
      let successes = await harness.reloadSuccesses
      return state == .connected && successes == 1
    }
    #expect(await setup.host.connections == 2)
    #expect(await harness.gaps.isEmpty)

    await harness.stop()
  }

  @Test func offlineRetryWithNoLiveSessionPreservesNormalRetryTransport() {
    var recovery = HostConnectionRecovery()
    #expect(recovery.channelStateChanged(.unreachable, resuming: false) == nil)
    #expect(recovery.displayedState == .unreachable)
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
    #expect(recovery.displayedState == .connected)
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
    #expect(recovery.displayedState == .connected)

    #expect(recovery.retry(hasRemote: false) == .reloadInPlace(generation: 2))
    #expect(recovery.displayedState == .connected)
    #expect(recovery.reloadSucceeded(generation: 2) == true)
    #expect(recovery.needsReload == false)
  }

  @Test func listsThatCannotBeReadLeaveTheHostConnected() {
    var recovery = HostConnectionRecovery()
    let generation = recovery.channelStateChanged(.connected, resuming: false)
    let failed = recovery.reloadFailed(generation: generation!)
    #expect(failed)
    #expect(recovery.displayedState == .connected)
    // Retry reads them again on the connection there is, which the sessions on screen go on using.
    let retry = recovery.retry(hasRemote: true)
    #expect(retry == .reloadInPlace(generation: 2))
  }

  @Test func healthyConnectedRetryIsNoOpUnlessForcedForUpdateRestart() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)
    #expect(recovery.reloadSucceeded(generation: 1) == true)

    #expect(recovery.retry(hasRemote: true) == .none)
    #expect(recovery.retry(hasRemote: true, forceReconnect: true) == .reconnectTransport)
  }

  @Test func requestReloadInvalidatesInFlightAndSurvivesDisconnectResume() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)
    #expect(recovery.reloadSucceeded(generation: 1) == true)
    #expect(recovery.needsReload == false)

    // Clearing lists on account change invalidates any in-flight generation and arms needsReload.
    recovery.invalidateInFlightReload()
    #expect(recovery.reloadGeneration == 2)
    #expect(recovery.needsReload == true)
    #expect(recovery.needsSecondaryReload == true)
    #expect(!recovery.isCurrentReload(1))
    #expect(recovery.isCurrentReload(2))

    // Requesting a full in-place reload bumps generation again and keeps needsReload true.
    let gen3 = recovery.requestReload()
    #expect(gen3 == 3)
    #expect(recovery.needsReload == true)
    #expect(recovery.needsSecondaryReload == true)
    #expect(!recovery.isCurrentReload(2))
    #expect(recovery.isCurrentReload(3))

    // If the connection drops mid-reload and later resumes, needsReload forces a full reload.
    #expect(recovery.channelStateChanged(.reconnecting, resuming: false) == nil)
    #expect(recovery.requestReload() == nil)
    let resumedGen = recovery.channelStateChanged(.connected, resuming: true)
    #expect(resumedGen == 5)
    #expect(recovery.reloadSucceeded(generation: 5) == true)
    #expect(recovery.needsReload == false)
  }

  @Test func resumedReconnectReRunsInterruptedSecondaryReload() {
    var recovery = HostConnectionRecovery()
    let gen1 = recovery.channelStateChanged(.connected, resuming: false)
    #expect(gen1 == 1)
    #expect(recovery.needsReload == true)
    #expect(recovery.needsSecondaryReload == true)

    // Phase 1 finishes: needsReload clears, but Phase 2 secondary reload is still owed.
    #expect(recovery.reloadSucceeded(generation: 1) == true)
    #expect(recovery.needsReload == false)
    #expect(recovery.needsSecondaryReload == true)
    #expect(recovery.resumedSecondaryReloadGeneration() == 1)

    // Connection drops before Phase 2 finishes; stale gen 1 secondary completion is rejected.
    #expect(recovery.channelStateChanged(.reconnecting, resuming: false) == nil)
    #expect(recovery.secondaryReloadSucceeded(generation: 1) == false)
    #expect(recovery.needsSecondaryReload == true)

    // Clean resume skips Phase 1 full reload (returns nil) but reports Phase 2 is still owed.
    #expect(recovery.channelStateChanged(.connected, resuming: true) == nil)
    let owedGen = recovery.resumedSecondaryReloadGeneration()
    #expect(owedGen == 2)

    // Completing Phase 2 on the resumed generation clears the owed flag.
    #expect(recovery.secondaryReloadSucceeded(generation: 2) == true)
    #expect(recovery.needsSecondaryReload == false)
    #expect(recovery.resumedSecondaryReloadGeneration() == nil)

    // A later clean resume no longer re-runs Phase 2.
    #expect(recovery.channelStateChanged(.reconnecting, resuming: false) == nil)
    #expect(recovery.channelStateChanged(.connected, resuming: true) == nil)
    #expect(recovery.resumedSecondaryReloadGeneration() == nil)
  }

  /// Mirrors `HostModel`'s direct-connection account-change reload lifecycle (`resetForAccountChange`,
  /// `remote.accountChanged()`, `completeAccountChange` -> `requestReload()` -> `lists` + `work`).
  private actor AccountChangeReloadHarness {
    let channel: RemoteChannel
    let client: HostClient
    private(set) var recovery = HostConnectionRecovery()
    private(set) var reloadSuccesses = 0
    private(set) var cache = HostCache()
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

    func handleAccountChange() async {
      let wasConnected = recovery.displayedState == .connected
      reloadTask?.cancel()
      reloadTask = nil
      recovery.invalidateInFlightReload()
      cache = HostCache()
      let clearGeneration = recovery.reloadGeneration

      await channel.accountChanged()

      guard wasConnected, recovery.displayedState == .connected,
        recovery.reloadGeneration == clearGeneration,
        let generation = recovery.requestReload()
      else { return }
      startReload(generation: generation)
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
      async let listsRead = client.lists(since: nil)
      async let workRead = client.work()
      let (lists, work) = await (listsRead, workRead)
      guard !Task.isCancelled, recovery.isCurrentReload(generation) else { return }
      cache.load(lists)
      guard !lists.isInterrupted else { return }
      if case .success(let tasks) = work.tasks { cache.load(tasks: tasks) }
      if case .success(let bots) = work.bots, bots.hasSnapshot { cache.load(bots: bots) }
      guard !work.isInterrupted else { return }
      if lists.gaps.isEmpty && work.gaps.isEmpty, recovery.reloadSucceeded(generation: generation) {
        reloadSuccesses += 1
      }
    }
  }

  @Test func accountChangeWhileDirectConnectionStaysUpReloadsAllFiveLists() async throws {
    let setup = await Setup()
    let currentAccount = Mutex<String?>("acct-a")
    let requestedMethods = Mutex<[String]>([])

    await setup.host.speak(3)
    await setup.host.onRequest { method, _, _ in
      requestedMethods.withLock { $0.append(method) }
      switch method {
      case "sessions.list":
        return .success((try? .array([JSONValue(parsing: Data(summaryText("a").utf8))])) ?? [])
      case "projects.list", "agents.list", "agents.options", "tasks.list":
        return .success(.array([]))
      case "bots.list":
        return .success(["bots": [], "requests": [], "channels": []])
      default:
        return nil
      }
    }

    let host = setup.host
    let device = setup.device
    let channel = RemoteChannel(
      host: setup.known,
      client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { device },
      store: setup.store,
      account: { currentAccount.withLock { $0 } },
      timing: fastTiming,
      connect: { address in
        guard address.host == "127.0.0.1" else { throw TransportError.closed }
        return await host.connect()
      }
    )

    let harness = AccountChangeReloadHarness(channel: channel)
    await harness.start()
    try await waitFor { await harness.reloadSuccesses == 1 }
    #expect(await setup.host.connections == 1)
    #expect(await harness.cache.summaries.keys.sorted() == ["a"])

    let transitions: [(nextAccount: String?, expectedReloads: Int)] = [
      (nil, 2),       // A -> nil (sign out)
      ("acct-a", 3),  // nil -> A (sign in)
      ("acct-b", 4),  // A -> B (account switch on unowned direct host)
    ]

    for transition in transitions {
      requestedMethods.withLock { $0.removeAll() }
      currentAccount.withLock { $0 = transition.nextAccount }
      await harness.handleAccountChange()

      try await waitFor { await harness.reloadSuccesses == transition.expectedReloads }
      // Direct connection stays up across all three account transitions (no reconnect).
      #expect(await setup.host.connections == 1)
      #expect(await harness.state == .connected)

      let methods = Set(requestedMethods.withLock { $0 })
      #expect(methods.contains("sessions.list"))
      #expect(methods.contains("projects.list"))
      #expect(methods.contains("agents.list"))
      #expect(methods.contains("bots.list"))
      #expect(methods.contains("tasks.list"))

      let known = await harness.cache.known
      #expect(known.contains(.sessions))
      #expect(known.contains(.projects))
      #expect(known.contains(.agents))
      #expect(known.contains(.bots))
      #expect(known.contains(.tasks))
      #expect(await harness.cache.summaries.keys.sorted() == ["a"])
    }

    await harness.stop()
  }
}
