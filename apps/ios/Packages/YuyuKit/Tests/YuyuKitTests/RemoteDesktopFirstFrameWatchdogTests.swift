import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class VirtualWatchdogClock: Sendable {
  private struct Sleeper: Sendable {
    let id: UInt64
    let deadline: Duration
    let continuation: CheckedContinuation<Void, any Error>
  }

  private struct State: Sendable {
    var now: Duration = .zero
    var nextId: UInt64 = 1
    var sleepers: [Sleeper] = []
  }

  private let state = Mutex(State())

  var now: Duration {
    state.withLock { $0.now }
  }

  var pendingSleeperCount: Int {
    state.withLock { $0.sleepers.count }
  }

  var watchdogClock: RemoteDesktopWatchdogClock {
    RemoteDesktopWatchdogClock(
      now: { [self] in self.now },
      sleep: { [self] delay in try await self.sleep(for: delay) }
    )
  }

  func sleep(for delay: Duration) async throws {
    guard delay > .zero else { return }
    let id = state.withLock { s -> UInt64 in
      let allocated = s.nextId
      s.nextId &+= 1
      return allocated
    }
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
        let cancelledImmediately = state.withLock { s -> Bool in
          if Task.isCancelled { return true }
          s.sleepers.append(Sleeper(id: id, deadline: s.now + delay, continuation: continuation))
          return false
        }
        if cancelledImmediately {
          continuation.resume(throwing: CancellationError())
        }
      }
    } onCancel: {
      let cancelled = state.withLock { s -> CheckedContinuation<Void, any Error>? in
        guard let idx = s.sleepers.firstIndex(where: { $0.id == id }) else { return nil }
        return s.sleepers.remove(at: idx).continuation
      }
      cancelled?.resume(throwing: CancellationError())
    }
  }

  @MainActor
  func waitUntilWaiting(expectedCount: Int = 1) async {
    for _ in 0..<200 {
      if pendingSleeperCount >= expectedCount { return }
      await Task.yield()
    }
  }

  /// Advances virtual time by `delta`, waking every due sleeper in deadline order and letting
  /// `@MainActor` tasks settle after each wake-up.
  @MainActor
  func advance(by delta: Duration) async {
    let target = state.withLock { $0.now + delta }
    while true {
      let next = state.withLock { s -> Sleeper? in
        guard let earliest = s.sleepers.min(by: { $0.deadline < $1.deadline }),
          earliest.deadline <= target
        else {
          s.now = target
          return nil
        }
        s.now = earliest.deadline
        s.sleepers.removeAll { $0.id == earliest.id }
        return earliest
      }
      guard let next else { break }
      next.continuation.resume()
      await drainMainActor()
    }
    await drainMainActor()
  }

  @MainActor
  private func drainMainActor() async {
    for _ in 0..<20 {
      await Task.yield()
    }
  }
}

@Suite struct RemoteDesktopFirstFrameWatchdogTests {
  @Test @MainActor func receivesFirstFrameOnTimeCancelsWatchdogWithoutTimeout() async {
    let clock = VirtualWatchdogClock()
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: clock.watchdogClock)
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilWaiting()

    // First keyframe nudge arrives at 1.5 s.
    await clock.advance(by: .milliseconds(1500))
    #expect(keyframeRequests == 1)
    #expect(timeouts.isEmpty)

    // First frame renders at 3.0 s before the second retry (4.0 s) and 15 s timeout.
    await clock.advance(by: .milliseconds(1500))
    #expect(watchdog.markFirstFrameReceived(viewerId: "v-1", generation: 1))
    #expect(watchdog.phase == .satisfied(viewerId: "v-1", generation: 1))
    #expect(!watchdog.isArmed)

    // Advancing well past 15 s triggers neither a second nudge nor a timeout.
    await clock.advance(by: .seconds(20))
    #expect(keyframeRequests == 1)
    #expect(timeouts.isEmpty)
  }

  @Test @MainActor func timesOutAt15SecondsWithFrameTimeoutMatchingDesktop() async {
    #expect(RemoteDesktopFirstFrameWatchdogState.defaultTimeout == .seconds(15))
    #expect(
      RemoteDesktopFirstFrameWatchdogState.defaultKeyframeRetryOffsets == [
        .milliseconds(1500),
        .milliseconds(4000),
      ])
    #expect(RemoteDesktopFirstFrameTimeoutReason.frameTimeout.rawValue == "frame_timeout")

    let clock = VirtualWatchdogClock()
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: clock.watchdogClock)
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilWaiting()

    await clock.advance(by: .milliseconds(1499))
    #expect(keyframeRequests == 0)
    #expect(timeouts.isEmpty)

    await clock.advance(by: .milliseconds(1))
    #expect(keyframeRequests == 1)
    #expect(timeouts.isEmpty)

    await clock.advance(by: .milliseconds(2499))
    #expect(keyframeRequests == 1)
    #expect(timeouts.isEmpty)

    await clock.advance(by: .milliseconds(1))
    #expect(keyframeRequests == 2)
    #expect(timeouts.isEmpty)

    await clock.advance(by: .milliseconds(10999))
    #expect(keyframeRequests == 2)
    #expect(timeouts.isEmpty)
    #expect(watchdog.isArmed)

    await clock.advance(by: .milliseconds(1))
    #expect(keyframeRequests == 2)
    #expect(timeouts == [.frameTimeout])
    #expect(timeouts.first?.rawValue == "frame_timeout")
    #expect(watchdog.phase == .timedOut(viewerId: "v-1", generation: 1, reason: .frameTimeout))
    #expect(!watchdog.isArmed)

    // No duplicate callbacks after firing once.
    await clock.advance(by: .seconds(30))
    #expect(keyframeRequests == 2)
    #expect(timeouts.count == 1)
  }

  @Test @MainActor func reconnectMidFlightRestarts15SecondCountdownFromScratch() async {
    let clock = VirtualWatchdogClock()
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: clock.watchdogClock)
    var keyframeEvents: [(viewerId: String, generation: Int)] = []
    var timeoutEvents: [(viewerId: String, generation: Int, reason: RemoteDesktopFirstFrameTimeoutReason)] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeEvents.append(("v-1", 1)) },
      onTimeout: { timeoutEvents.append(("v-1", 1, $0)) }
    )
    await clock.waitUntilWaiting()

    // 14 s elapses (1 s before v-1 would time out), then a reconnect restarts the watchdog.
    await clock.advance(by: .seconds(14))
    #expect(keyframeEvents.count == 2)
    #expect(timeoutEvents.isEmpty)

    watchdog.close()
    watchdog.arm(
      viewerId: "v-2",
      generation: 2,
      onRequestKeyframe: { keyframeEvents.append(("v-2", 2)) },
      onTimeout: { timeoutEvents.append(("v-2", 2, $0)) }
    )
    await clock.waitUntilWaiting()

    // Crossing v-1's original 15 s deadline must not fire v-1's timeout.
    await clock.advance(by: .seconds(1))
    #expect(timeoutEvents.isEmpty)
    #expect(watchdog.isArmed)

    // v-2 gets its own 1.5 s and 4.0 s nudges and times out at +15.0 s from reconnect.
    await clock.advance(by: .milliseconds(500))
    #expect(keyframeEvents.count == 3)
    #expect(keyframeEvents.last?.viewerId == "v-2")

    await clock.advance(by: .milliseconds(2500))
    #expect(keyframeEvents.count == 4)

    await clock.advance(by: .milliseconds(10999))
    #expect(timeoutEvents.isEmpty)

    await clock.advance(by: .milliseconds(1))
    #expect(timeoutEvents.count == 1)
    #expect(timeoutEvents[0].viewerId == "v-2")
    #expect(timeoutEvents[0].generation == 2)
    #expect(timeoutEvents[0].reason == .frameTimeout)

    // Direct re-arm without an intervening close() also cancels the prior timer cleanly.
    watchdog.arm(
      viewerId: "v-3",
      generation: 3,
      onRequestKeyframe: { keyframeEvents.append(("v-3", 3)) },
      onTimeout: { timeoutEvents.append(("v-3", 3, $0)) }
    )
    await clock.waitUntilWaiting()
    await clock.advance(by: .seconds(10))
    watchdog.arm(
      viewerId: "v-4",
      generation: 4,
      onRequestKeyframe: { keyframeEvents.append(("v-4", 4)) },
      onTimeout: { timeoutEvents.append(("v-4", 4, $0)) }
    )
    await clock.waitUntilWaiting()
    await clock.advance(by: .seconds(6))
    #expect(timeoutEvents.count == 1)
    await clock.advance(by: .seconds(9))
    #expect(timeoutEvents.count == 2)
    #expect(timeoutEvents.last?.viewerId == "v-4")
    #expect(timeoutEvents.last?.reason == .frameTimeout)
  }

  @Test @MainActor func closeStopsAllPendingCallbacksPermanently() async {
    let clock = VirtualWatchdogClock()
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: clock.watchdogClock)
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilWaiting()

    await clock.advance(by: .seconds(2))
    #expect(keyframeRequests == 1)

    watchdog.close()
    #expect(watchdog.phase == .closed)
    #expect(!watchdog.isArmed)

    await clock.advance(by: .seconds(60))
    #expect(keyframeRequests == 1)
    #expect(timeouts.isEmpty)
  }

  @Test @MainActor func pausedOrDisconnectedEligibilityPreservesStreamSemantics() async {
    @MainActor final class Eligibility {
      var connected = false
      var paused = false
    }

    let clock = VirtualWatchdogClock()
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: clock.watchdogClock)
    let eligibility = Eligibility()
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    // Briefly disconnected at 1.5 s: skips first nudge without aborting the 4.0 s nudge or 15 s deadline.
    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      canRequestKeyframe: { !eligibility.paused && eligibility.connected },
      canTimeout: { !eligibility.paused },
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilWaiting()

    await clock.advance(by: .milliseconds(1500))
    #expect(keyframeRequests == 0)
    #expect(watchdog.isArmed)

    eligibility.connected = true
    await clock.advance(by: .milliseconds(2500))
    #expect(keyframeRequests == 1)

    // Pausing before 15 s suppresses the timeout without failing, and resuming re-arms a fresh 15 s window.
    eligibility.paused = true
    await clock.advance(by: .seconds(11))
    #expect(timeouts.isEmpty)
    #expect(watchdog.phase == .idle)

    eligibility.paused = false
    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      canRequestKeyframe: { !eligibility.paused && eligibility.connected },
      canTimeout: { !eligibility.paused },
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilWaiting()

    await clock.advance(by: .seconds(15))
    #expect(keyframeRequests == 3)
    #expect(timeouts == [.frameTimeout])
  }

  @Test @MainActor func noStunReasonCodeMatchesDesktopAndClosesWatchdogWithoutFrameTimeout() async {
    // Reason code and 15 s P2P open timeout align with desktop (`no_stun`, 15_000 ms).
    #expect(P2pFailureReason.noStun.rawValue == "no_stun")
    #expect(P2PConstants.openTimeout == .seconds(15))

    let hostOnly = ["candidate:1 1 UDP 2122252543 192.168.1.10 50001 typ host"]
    #expect(
      P2PValidation.diagnoseNatFromCandidates(hostOnly, hadStunServers: false, fallback: .timeout) == .noStun)
    #expect(
      P2PValidation.diagnoseNatFromCandidates(hostOnly, hadStunServers: false, fallback: .iceFailed) == .noStun)
    #expect(P2pPunchError.fromPeer(.timeout, candidates: hostOnly, hadStun: false).reason == .noStun)
    #expect(P2pPunchError.fromPeer(.iceFailed, candidates: hostOnly, hadStun: false).reason == .noStun)

    let restricted = ClientDataLane.officialRelayRestrictedError(p2pReason: .noStun)
    #expect(restricted.isOfficialRelayRestricted)
    #expect(restricted.p2pReason == .noStun)
    #expect(restricted.p2pReason?.rawValue == "no_stun")

    // When a stream tears down on a `no_stun` route restriction, the watchdog closes and never
    // overwrites the restriction with `frame_timeout`.
    let clock = VirtualWatchdogClock()
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: clock.watchdogClock)
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-p2p",
      generation: 1,
      onRequestKeyframe: {},
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilWaiting()

    await clock.advance(by: .seconds(3))
    watchdog.close()

    await clock.advance(by: .seconds(20))
    #expect(timeouts.isEmpty)
    #expect(watchdog.phase == .closed)
  }

  @Test func pureStateMachineEnforcesDeadlinesTokensAndViewerMatching() {
    var state = RemoteDesktopFirstFrameWatchdogState()
    #expect(state.phase == .idle)
    #expect(state.nextDeadline == nil)

    let token1 = state.arm(viewerId: "v-1", generation: 1, at: .seconds(10))
    #expect(state.nextDeadline == .milliseconds(11500))
    #expect(state.remainingDelay(from: .seconds(10)) == .milliseconds(1500))

    // Mismatched viewer or generation must not cancel the active countdown.
    let wrongViewer = state.markFirstFrameReceived(viewerId: "v-other", generation: 1)
    let wrongGeneration = state.markFirstFrameReceived(viewerId: "v-1", generation: 99)
    #expect(!wrongViewer)
    #expect(!wrongGeneration)
    #expect(state.isArmed)

    // Stale token polls emit nothing.
    let stalePoll = state.poll(at: .seconds(30), token: token1 &+ 99)
    #expect(stalePoll.isEmpty)
    #expect(state.isArmed)

    // Exact deadline progression with a valid token.
    let beforeFirstRetry = state.poll(at: .milliseconds(11499), token: token1)
    #expect(beforeFirstRetry.isEmpty)
    let firstRetry = state.poll(at: .milliseconds(11500), token: token1)
    #expect(firstRetry == [.requestKeyframe(viewerId: "v-1", generation: 1, attempt: 1)])
    #expect(state.nextDeadline == .seconds(14))

    let secondRetry = state.poll(at: .seconds(14), token: token1)
    #expect(secondRetry == [.requestKeyframe(viewerId: "v-1", generation: 1, attempt: 2)])
    #expect(state.nextDeadline == .seconds(25))

    let timedOut = state.poll(at: .seconds(25), token: token1)
    #expect(timedOut == [.timedOut(viewerId: "v-1", generation: 1, reason: .frameTimeout)])
    #expect(state.nextDeadline == nil)
    let afterTimeout = state.poll(at: .seconds(40), token: token1)
    #expect(afterTimeout.isEmpty)
  }
}
