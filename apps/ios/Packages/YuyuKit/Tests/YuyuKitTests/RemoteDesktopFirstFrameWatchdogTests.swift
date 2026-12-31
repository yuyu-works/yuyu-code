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

  private var pendingSleeperCount: Int {
    state.withLock { $0.sleepers.count }
  }

  @MainActor private weak var watchdog: RemoteDesktopFirstFrameWatchdog?

  var time: RemoteDesktopWatchdogClock {
    RemoteDesktopWatchdogClock(now: { self.now }, sleep: { try await self.sleep(for: $0) })
  }

  /// The one watchdog that goes by this clock.
  @MainActor
  func makeWatchdog() -> RemoteDesktopFirstFrameWatchdog {
    let watchdog = RemoteDesktopFirstFrameWatchdog(clock: time)
    self.watchdog = watchdog
    return watchdog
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

  /// Waits until the watchdog has done all that is due: it sleeps while armed, and nothing does
  /// otherwise. It makes its callbacks before either, on the main actor.
  @MainActor
  func waitUntilSettled(_ place: SourceLocation = #_sourceLocation) async {
    let deadline = ContinuousClock.now + .seconds(10)
    while pendingSleeperCount != (watchdog?.isArmed == true ? 1 : 0) {
      guard ContinuousClock.now < deadline else {
        Issue.record("The watchdog never settled.", sourceLocation: place)
        return
      }
      try? await Task.sleep(for: .milliseconds(1))
    }
    // A callback that should not come gets the chance to.
    for _ in 0..<20 {
      await Task.yield()
    }
  }

  /// Advances virtual time by `delta`, waking every due sleeper in deadline order and letting the
  /// watchdog settle before each step.
  @MainActor
  func advance(by delta: Duration, _ place: SourceLocation = #_sourceLocation) async {
    await waitUntilSettled(place)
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
      await waitUntilSettled(place)
    }
  }

  /// Jumps virtual time directly to `now + delta` before waking any due sleepers, simulating a
  /// delayed main-actor wake where the clock has already moved past one or more deadlines.
  @MainActor
  func jump(by delta: Duration, _ place: SourceLocation = #_sourceLocation) async {
    await waitUntilSettled(place)
    let woken = state.withLock { s -> [Sleeper] in
      s.now += delta
      let due = s.sleepers.filter { $0.deadline <= s.now }.sorted { $0.deadline < $1.deadline }
      s.sleepers.removeAll { $0.deadline <= s.now }
      return due
    }
    for sleeper in woken {
      sleeper.continuation.resume()
    }
    await waitUntilSettled(place)
  }
}

@Suite struct RemoteDesktopFirstFrameWatchdogTests {
  @MainActor private final class Waiting {
    let clock = VirtualWatchdogClock()
    lazy var watch = clock.makeWatchdog()
    lazy var recovery = RemoteDesktopKeyframeRecovery(clock: clock.time)
    var screen = RemoteDesktopDisplaySwitch()
    var requests: [Duration] = []
    var failures: [Duration] = []
    var rpc: Bool
    var viewer = "viewer"

    init(_ rpc: Bool) { self.rpc = rpc }

    func resetRequests() {
      watch.close()
      recovery.reset()
    }

    func request() {
      recovery.request(binary: !rpc, stillWaiting: { self.screen.needsPicture }, send: {
        self.requests.append(self.clock.now)
      })
    }

    func arm(recovered: Bool = false) {
      guard watch.prepareToArm(for: screen, viewerId: viewer, generation: 1, recovered: recovered) else { return }
      watch.arm(
        viewerId: viewer, generation: 1, isStillValid: { [viewer] in self.viewer == viewer && self.screen.needsPicture },
        canTimeout: { self.screen.canTimeout },
        onRequestKeyframe: request,
        onTimeout: { _ in self.failures.append(self.clock.now) })
    }

    func ready(_ id: String, rpc: Bool = false) throws {
      let json: JSONValue = [
        "type": "session.ready", "viewerId": .string(id), "activeDisplayIndex": 1,
        "displays": [["index": 1, "id": 42]],
      ]
      let change: RemoteDesktopDisplaySwitch.Change
      if rpc {
        change = screen.open(
          try json.decode(as: RemoteDesktopOpenResult.self), foreground: true, onViewerReplacement: resetRequests)
      } else {
        let control = try #require(RemoteDesktopHostToViewerControl(json: json))
        change = screen.receive(control, foreground: true, onViewerReplacement: resetRequests)
      }
      viewer = id
      self.rpc = rpc
      arm(recovered: change.recovered)
      if change.requestPicture || screen.coveredUntilPicture { request() }
    }

    func send(_ code: RemoteDesktopNoticeCode, afterSeq: Int? = nil) throws {
      var fields: JSONObject = [
        "type": .string(rpc ? "remoteDesktop.notice" : "notice"), "viewerId": .string(viewer),
        "code": .string(code.rawValue), "message": "",
      ]
      if let afterSeq { fields["afterSeq"] = .int(afterSeq) }
      let json = JSONValue.object(fields)
      let change: RemoteDesktopDisplaySwitch.Change
      if rpc {
        change = screen.receive(try RemoteDesktopEvent(json: json), foreground: true)
      } else {
        let control = try #require(RemoteDesktopHostToViewerControl(json: json))
        change = screen.receive(control, foreground: true)
      }
      apply(change)
    }

    func list(_ displays: JSONValue) throws {
      let json: JSONValue = [
        "type": .string(rpc ? "remoteDesktop.displays" : "displays.changed"), "viewerId": .string(viewer),
        "activeDisplayIndex": 1, "displays": displays,
      ]
      if rpc {
        apply(screen.receive(try RemoteDesktopEvent(json: json), foreground: true))
      } else {
        apply(screen.receive(try #require(RemoteDesktopHostToViewerControl(json: json)), foreground: true))
      }
    }

    private func apply(_ change: RemoteDesktopDisplaySwitch.Change) {
      if change.coverPicture || change.clearPicture { resetRequests() }
      if change.recovered { recovery.reset() }
      if change.armWatchdog { arm(recovered: change.recovered) }
      if change.requestPicture { request() }
    }

    func wake() {
      let event = screen.wake(hasControl: true, foreground: true, now: clock.now)
      #expect(event == .key(code: "ShiftLeft", action: .press))
      arm()
    }
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func wakingToALockScreenWaitsForUnlock(rpc: Bool, controller: Bool) async throws {
    let wait = Waiting(rpc)
    wait.screen.rendered()
    try wait.send(.displayAsleep)
    try wait.send(.screenLocked, afterSeq: 7)
    #expect(wait.screen.unavailable == nil && wait.watch.isArmed)
    try wait.send(.displayAsleep)
    #expect(wait.screen.unavailable == .displayAsleep && !wait.watch.isArmed)
    if controller { wait.wake() }
    let sent = wait.requests.count
    try wait.send(.screenLocked, afterSeq: 9)
    #expect(wait.screen.unavailable == nil && !wait.screen.canWake(hasControl: true, foreground: true))
    #expect(wait.requests.count == sent + 1 && wait.screen.afterSeq == 9)
    await wait.clock.advance(by: .seconds(20))
    #expect(wait.failures.isEmpty && wait.screen.coveredUntilPicture)
    #expect(Array(wait.requests.suffix(2)) == [.milliseconds(1500), .seconds(4)])
    try wait.send(.screenUnlocked)
    #expect(wait.screen.needsPicture && wait.screen.coveredUntilPicture && wait.requests.last == .seconds(20))
    await wait.clock.advance(by: .milliseconds(14999))
    #expect(wait.failures.isEmpty && Array(wait.requests.suffix(2)) == [.milliseconds(21500), .seconds(24)])
    await wait.clock.advance(by: .milliseconds(1))
    #expect(wait.failures == [.seconds(35)])
  }

  @MainActor @Test(arguments: [false, true])
  func legacyLockDoesNotWakeASleepingDisplay(rpc: Bool) throws {
    let wait = Waiting(rpc)
    try wait.send(.displayAsleep)
    try wait.send(.screenLocked)
    #expect(wait.screen.unavailable == .displayAsleep && !wait.watch.isArmed)
    #expect(wait.screen.canWake(hasControl: true, foreground: true))
    #expect(!wait.screen.canWake(hasControl: false, foreground: true))
    try wait.send(.screenUnlocked)
    #expect(wait.screen.unavailable == nil && wait.watch.isArmed && wait.screen.coveredUntilPicture)
    wait.watch.close()
  }

  @MainActor @Test(arguments: [false, true], ["unlock", "lateUnlock", "ready"])
  func recoveryStartsAFullPictureDeadline(rpc: Bool, path: String) async throws {
    for renders in [false, true] {
      let wait = Waiting(rpc)
      let waking = path == "ready"
      let start: Duration = waking ? .seconds(12) : path == "lateUnlock" ? .seconds(30) : .seconds(10)
      if path != "unlock" { wait.screen.rendered() }
      try wait.send(waking ? .displayAsleep : .screenLocked)
      if waking { wait.wake() }
      await wait.clock.advance(by: start)
      #expect(Array(wait.requests.suffix(2)) == [.milliseconds(1500), .seconds(4)])
      #expect(wait.failures.isEmpty && wait.screen.needsPicture)
      if !waking { #expect(wait.screen.coveredUntilPicture) }
      try wait.send(waking ? .displayReady : .screenUnlocked)
      #expect(wait.requests.last == start && wait.screen.needsPicture)
      await wait.clock.advance(by: .seconds(4))
      #expect(Array(wait.requests.suffix(2)) == [start + .milliseconds(1500), start + .seconds(4)])
      if renders {
        if !waking { await wait.clock.advance(by: .seconds(2)) }
        wait.screen.rendered()
        wait.watch.markFirstFrameReceived()
        #expect(!wait.screen.coveredUntilPicture)
      }
      await wait.clock.advance(by: start + .milliseconds(14999) - wait.clock.now)
      #expect(wait.failures.isEmpty)
      await wait.clock.advance(by: .milliseconds(1))
      #expect(wait.failures == (renders ? [] : [start + .seconds(15)]))
    }
  }

  @MainActor @Test(arguments: [false, true])
  func lockWaitsUnlessWakingAndDoesNotFollowANewViewer(rpc: Bool) async throws {
    let wait = Waiting(rpc)
    wait.screen.rendered()
    try wait.send(.screenLocked)
    await wait.clock.advance(by: .seconds(30))
    #expect(wait.failures.isEmpty && wait.screen.needsPicture && wait.screen.coveredUntilPicture)
    try wait.send(.displayAsleep)
    wait.wake()
    await wait.clock.advance(by: .seconds(15))
    #expect(wait.failures == [.seconds(45)])
    wait.screen.reset()
    wait.arm()
    await wait.clock.advance(by: .seconds(15))
    #expect(wait.failures == [.seconds(45), .seconds(60)])

    let waking = Waiting(rpc)
    try waking.send(.displayAsleep)
    waking.wake()
    try waking.send(.screenLocked)
    await waking.clock.advance(by: .seconds(15))
    #expect(waking.failures == [.seconds(15)])
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func permissionBannerWaitsForTheDisplaySwitchDeadline(rpc: Bool, renders: Bool) async throws {
    let wait = Waiting(rpc)
    try wait.ready("viewer", rpc: rpc)
    let displays = try #require(RemoteDesktopHostToViewerControl(json: [
      "type": "displays.changed", "activeDisplayIndex": 1, "displays": [["index": 1, "id": 42], ["index": 2, "id": 43]],
    ]))
    _ = wait.screen.receive(displays, foreground: true)
    wait.screen.rendered()
    wait.watch.markFirstFrameReceived()
    try wait.send(.permissionLost)
    let banner = try #require(wait.screen.pictureNotice(.permissionLost).banner)
    wait.screen.begin(index: 2)
    wait.arm()
    let switching = wait.screen.pictureNotice(.permissionLost)
    #expect(switching.banner == banner && switching.card == nil && wait.screen.needsPicture)
    if rpc {
      let reply = try JSONValue.object(["activeDisplayIndex": 2]).decode(as: RemoteDesktopSelectDisplayResult.self)
      _ = wait.screen.selected(reply, foreground: true)
    } else {
      let ack = try #require(RemoteDesktopHostToViewerControl(json: [
        "type": "session.ready", "viewerId": "viewer", "activeDisplayIndex": 2,
      ]))
      _ = wait.screen.receive(ack, foreground: true)
    }
    #expect(wait.screen.active?.id == 43 && !wait.screen.acceptsReply(wait.screen.generation))
    await wait.clock.advance(by: .milliseconds(14999))
    #expect(wait.screen.pictureNotice(.permissionLost).banner == banner && wait.failures.isEmpty)
    #expect(wait.requests == [.zero, .milliseconds(1500), .seconds(4)])
    if renders {
      wait.screen.rendered()
      wait.watch.markFirstFrameReceived()
    }
    await wait.clock.advance(by: .milliseconds(1))
    #expect(wait.failures == (renders ? [] : [.seconds(15)]))
    if !wait.failures.isEmpty { wait.screen.reset() }
    let result = wait.screen.pictureNotice(.permissionLost)
    #expect(result.banner == (renders ? banner : nil))
    #expect(result.card == (renders ? nil : .permissionLost))
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func permissionLossWithoutANewPictureEndsOnItsCard(rpc: Bool, locks: Bool) async throws {
    let wait = Waiting(rpc)
    try wait.ready("viewer", rpc: rpc)
    wait.screen.rendered()
    wait.watch.markFirstFrameReceived()
    try wait.send(.permissionLost)
    #expect(wait.requests == [.zero] && wait.screen.needsPicture)
    if locks {
      await wait.clock.advance(by: .seconds(5))
      try wait.send(.screenLocked)
      await wait.clock.advance(by: .seconds(20))
      #expect(wait.failures.isEmpty && wait.screen.pictureNotice(.screenLocked).card == .permissionLost)
      try wait.send(.screenUnlocked)
    }
    let start = wait.clock.now
    await wait.clock.advance(by: .milliseconds(14999))
    #expect(wait.failures.isEmpty)
    await wait.clock.advance(by: .milliseconds(1))
    #expect(wait.failures == [start + .seconds(15)])
    wait.screen.reset()
    #expect(wait.screen.pictureNotice(nil).card == .permissionLost)
    // Trying again, or a new viewer, asks the computer anew.
    var again = wait.screen
    again.forgetPermission()
    #expect(again.pictureNotice(nil).card == nil)
    try wait.ready("next", rpc: rpc)
    #expect(wait.screen.pictureNotice(nil).card == (locks ? .displayWaiting : nil))
    wait.watch.close()
  }

  @MainActor @Test(
    arguments: [false, true], ["list,sleep,lock", "list,lock,sleep", "sleep,lock,list", "lock,sleep,list"])
  func wakingAsksForOnePictureOnceTheDisplayIsBack(rpc: Bool, order: String) async throws {
    let wait = Waiting(rpc)
    try wait.ready("viewer", rpc: rpc)
    wait.screen.rendered()
    wait.watch.markFirstFrameReceived()
    for step in order.split(separator: ",") {
      switch step {
      case "list": try wait.list([])
      case "sleep": try wait.send(.displayAsleep)
      default: try wait.send(.screenLocked)
      }
    }
    wait.wake()
    let before = wait.requests.count
    await wait.clock.advance(by: .seconds(5))
    #expect(wait.requests.count == before && wait.screen.missing && wait.screen.needsPicture)
    try wait.list([["index": 1, "id": 42]])
    #expect(wait.requests.count == before + 1 && !wait.screen.missing)
    try wait.list([["index": 1, "id": 42]])
    #expect(wait.requests.count == before + 1)
    wait.screen.rendered()
    #expect(!wait.screen.needsPicture)
    wait.watch.close()
  }

  @Test @MainActor func switchingAgainRestartsTheFirstPictureDeadline() async {
    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    var change = RemoteDesktopDisplaySwitch()
    change.rendered()
    var timeouts = 0
    var retries = 0
    @MainActor func select() {
      change.begin()
      watchdog.arm(
        viewerId: "viewer", generation: 1,
        isStillValid: { change.needsPicture },
        onRequestKeyframe: { retries += 1 },
        onTimeout: { _ in timeouts += 1 })
    }
    select()
    await clock.waitUntilSettled()
    await clock.advance(by: .seconds(4))
    #expect(retries == 2)
    select()
    await clock.waitUntilSettled()
    await clock.advance(by: .seconds(14))
    #expect(retries == 4 && timeouts == 0)
    await clock.advance(by: .seconds(1))
    #expect(timeouts == 1)
    select()
    change.rendered()
    watchdog.markFirstFrameReceived()
    await clock.advance(by: .seconds(16))
    #expect(timeouts == 1)
    #expect(!change.needsPicture)
    change.reset()
    #expect(change.needsPicture)
  }

  @Test func screenLockWaitsForANewPictureAcrossReconnect() {
    var change = RemoteDesktopDisplaySwitch()
    let decoding = change.generation
    change.screenLocked()
    #expect(change.generation != decoding)
    #expect(change.coveredUntilPicture)
    #expect(change.needsPicture)
    change.reset()
    #expect(change.awaitingFrame && change.coveredUntilPicture)
    change.hostConfirmed()
    #expect(change.awaitingFrame)
    change.rendered()
    #expect(!change.awaitingFrame && !change.coveredUntilPicture)
    change.reset()
    #expect(!change.awaitingFrame)
  }

  @Test func displayChangeOrPictureOutranksALateSelectionReply() {
    var change = RemoteDesktopDisplaySwitch()
    change.begin()
    let original = change.generation
    #expect(change.acceptsReply(original))
    change.hostConfirmed()
    #expect(!change.acceptsReply(original))
    #expect(change.awaitingFrame)
    change.rendered()
    #expect(!change.awaitingFrame)

    change.begin()
    let next = change.generation
    #expect(!change.acceptsReply(original) && change.acceptsReply(next))
    change.rendered()
    #expect(!change.acceptsReply(next))
    change.begin()
    let failed = change.generation
    change.begin()
    #expect(change.generation != failed && !change.acceptsReply(failed))
    change.reset()
    #expect(!change.awaitingFrame)
  }

  @Test @MainActor func receivesFirstFrameOnTimeCancelsWatchdogWithoutTimeout() async {
    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilSettled()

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
    let watchdog = clock.makeWatchdog()
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilSettled()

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

  @MainActor @Test(arguments: [false, true])
  func replacementLeavesTheOldLockBehind(rpc: Bool) async throws {
    let wait = Waiting(false)
    try wait.ready("A")
    try wait.send(.screenLocked, afterSeq: 90)
    await wait.clock.advance(by: .milliseconds(100))
    try wait.ready("B", rpc: rpc)
    #expect(wait.screen.active?.id == 42 && wait.screen.coveredUntilPicture)
    #expect(wait.watch.isArmed(viewerId: "B", generation: 1))
    let start = wait.clock.now
    let generation = wait.screen.generation
    await wait.clock.advance(by: .milliseconds(100))
    try wait.ready("B", rpc: rpc)
    #expect(wait.screen.generation == generation)
    await wait.clock.advance(by: .milliseconds(1399))
    #expect(wait.requests == [.zero, start])
    await wait.clock.advance(by: .milliseconds(1))
    #expect(wait.requests == [.zero, start, start + .milliseconds(1500)])
    await wait.clock.advance(by: .milliseconds(2500))
    #expect(wait.requests == [.zero, start, start + .milliseconds(1500), start + .seconds(4)])
    await wait.clock.advance(by: .milliseconds(10999))
    #expect(wait.failures.isEmpty)
    await wait.clock.advance(by: .milliseconds(1))
    #expect(wait.failures == [start + .seconds(15)])
    await wait.clock.advance(by: .seconds(20))
    #expect(wait.failures.count == 1)
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func replacementHonorsOnlyItsOwnLockAndSequence(rpc: Bool, locksAgain: Bool) async throws {
    let wait = Waiting(false)
    try wait.send(.screenLocked, afterSeq: 90)
    try wait.ready("A")
    #expect(wait.screen.afterSeq == 90 && !wait.screen.canTimeout)
    try wait.ready("B", rpc: rpc)
    #expect(wait.screen.afterSeq == nil && wait.screen.coveredUntilPicture)
    var gate = RemoteDesktopFrameGate()
    var picture = RemoteDesktopFrame(
      viewerId: "B", kind: .key, displayIndex: 1, seq: 2, timestampUs: 1, width: 640, height: 480, data: Data([1]))
    if locksAgain {
      try wait.send(.screenLocked, afterSeq: 2)
      try wait.ready("B", rpc: rpc)
      await wait.clock.advance(by: .seconds(20))
      #expect(wait.failures.isEmpty && wait.screen.afterSeq == 2)
      let stale = gate.receive(picture, display: wait.screen, showingJPEG: false)
      #expect(stale == nil)
    }
    picture.seq = 3
    let next = gate.receive(picture, display: wait.screen, showingJPEG: false)
    let job = try #require(next)
    #expect(job.step == .decode && wait.screen.accepts(job) && wait.screen.coveredUntilPicture)
    wait.screen.rendered()
    wait.watch.markFirstFrameReceived()
    #expect(!wait.screen.coveredUntilPicture && !wait.screen.needsPicture)
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func replacementDoesNotInheritSleepOrWakeDelay(rpc: Bool, woke: Bool) async throws {
    let wait = Waiting(false)
    try wait.ready("A")
    try wait.send(.displayAsleep)
    if woke {
      wait.wake()
      #expect(wait.screen.nextWakeAt == .seconds(5))
    }
    await wait.clock.advance(by: .seconds(2))
    try wait.ready("B", rpc: rpc)
    #expect(wait.screen.unavailable == nil && !wait.screen.wakeSent && wait.screen.nextWakeAt == nil)
    #expect(wait.watch.isArmed(viewerId: "B", generation: 1))
    try wait.send(.displayAsleep)
    #expect(!wait.watch.isArmed && wait.screen.canWake(hasControl: true, foreground: true))
    await wait.clock.advance(by: .seconds(3))
    wait.wake()
    #expect(wait.screen.nextWakeAt == .seconds(10))
    wait.watch.close()
  }

  @Test(arguments: [("B", 1), ("A", 2)])
  @MainActor func replacementGetsItsOwnFirstFrameDeadline(viewerId: String, generation: Int) async {
    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    var current = ("A", 1)
    var requests: [String] = []
    var timeouts: [String] = []

    @MainActor func ready(_ id: String, _ gen: Int) {
      current = (id, gen)
      guard watchdog.prepareToArm(for: .init(), viewerId: id, generation: gen) else { return }
      watchdog.arm(
        viewerId: id, generation: gen,
        isStillValid: { current == (id, gen) },
        onRequestKeyframe: { requests.append(id) },
        onTimeout: { _ in timeouts.append(id) })
    }

    ready("A", 1)
    await clock.advance(by: .seconds(1))
    ready(viewerId, generation)
    await clock.advance(by: .milliseconds(1499))
    #expect(requests.isEmpty)
    await clock.advance(by: .milliseconds(1))
    #expect(requests == [viewerId])
    await clock.advance(by: .milliseconds(2500))
    #expect(requests == [viewerId, viewerId])
    await clock.advance(by: .milliseconds(10999))
    #expect(timeouts.isEmpty)
    await clock.advance(by: .milliseconds(1))
    #expect(timeouts == [viewerId])
    #expect(watchdog.phase == .timedOut(viewerId: viewerId, generation: generation, reason: .frameTimeout))
  }

  @Test @MainActor func repeatedReadyKeepsTheOriginalDeadline() async {
    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    var requests = 0
    var timeouts = 0
    @MainActor func ready() {
      guard watchdog.prepareToArm(for: .init(), viewerId: "B", generation: 1) else { return }
      watchdog.arm(
        viewerId: "B", generation: 1,
        onRequestKeyframe: { requests += 1 },
        onTimeout: { _ in timeouts += 1 })
    }
    ready()
    await clock.advance(by: .seconds(1))
    ready()
    await clock.advance(by: .seconds(14))
    #expect(requests == 2 && timeouts == 1)
  }

  @Test func legacyFallbackNeedsATimerEvenOnTheSameDisplay() throws {
    var screen = RemoteDesktopDisplaySwitch()
    let ready = try #require(RemoteDesktopHostToViewerControl(json: ["type": "session.ready", "viewerId": "A"]))
    _ = screen.receive(ready, foreground: true)
    let open = try JSONValue.object(["viewerId": "B"]).decode(as: RemoteDesktopOpenResult.self)
    let fallback = screen.open(open, foreground: true)
    #expect(fallback.armWatchdog)
    #expect(!fallback.clearPicture && !fallback.requestPicture)
    #expect(!screen.open(open, foreground: false).armWatchdog)
    screen.rendered()
    #expect(!screen.open(open, foreground: true).armWatchdog)
  }

  @Test @MainActor func reconnectMidFlightRestarts15SecondCountdownFromScratch() async {
    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    var keyframeEvents: [(viewerId: String, generation: Int)] = []
    var timeoutEvents: [(viewerId: String, generation: Int, reason: RemoteDesktopFirstFrameTimeoutReason)] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeEvents.append(("v-1", 1)) },
      onTimeout: { timeoutEvents.append(("v-1", 1, $0)) }
    )
    await clock.waitUntilSettled()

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
    await clock.waitUntilSettled()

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
    await clock.waitUntilSettled()
    await clock.advance(by: .seconds(10))
    watchdog.arm(
      viewerId: "v-4",
      generation: 4,
      onRequestKeyframe: { keyframeEvents.append(("v-4", 4)) },
      onTimeout: { timeoutEvents.append(("v-4", 4, $0)) }
    )
    await clock.waitUntilSettled()
    await clock.advance(by: .seconds(6))
    #expect(timeoutEvents.count == 1)
    await clock.advance(by: .seconds(9))
    #expect(timeoutEvents.count == 2)
    #expect(timeoutEvents.last?.viewerId == "v-4")
    #expect(timeoutEvents.last?.reason == .frameTimeout)
  }

  @Test @MainActor func closeStopsAllPendingCallbacksPermanently() async {
    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilSettled()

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
    let watchdog = clock.makeWatchdog()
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
    await clock.waitUntilSettled()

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
    await clock.waitUntilSettled()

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
    let watchdog = clock.makeWatchdog()
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-p2p",
      generation: 1,
      onRequestKeyframe: {},
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilSettled()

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

  @Test @MainActor func lateWakePreservesRelativeRetryAndTimeoutIntervals() async {
    // Case 1: First wake delayed to 4 s must emit only attempt 1, then wait a full 2.5 s before
    // attempt 2 (so rate-limiting never drops retry 2) and 11 s before timeout.
    let clock4s = VirtualWatchdogClock()
    let watchdog4s = clock4s.makeWatchdog()
    var retryTimes4s: [Duration] = []
    var timeouts4s: [(at: Duration, reason: RemoteDesktopFirstFrameTimeoutReason)] = []

    watchdog4s.arm(
      viewerId: "v-late-4s",
      generation: 1,
      onRequestKeyframe: { retryTimes4s.append(clock4s.now) },
      onTimeout: { timeouts4s.append((clock4s.now, $0)) }
    )
    await clock4s.waitUntilSettled()

    await clock4s.jump(by: .seconds(4))
    #expect(retryTimes4s == [.seconds(4)])
    #expect(timeouts4s.isEmpty)
    #expect(watchdog4s.isArmed)

    await clock4s.advance(by: .milliseconds(2499))
    #expect(retryTimes4s == [.seconds(4)])
    #expect(timeouts4s.isEmpty)

    await clock4s.advance(by: .milliseconds(1))
    #expect(retryTimes4s == [.seconds(4), .milliseconds(6500)])
    #expect(timeouts4s.isEmpty)

    await clock4s.advance(by: .milliseconds(10999))
    #expect(timeouts4s.isEmpty)
    #expect(watchdog4s.isArmed)

    await clock4s.advance(by: .milliseconds(1))
    #expect(timeouts4s.count == 1)
    #expect(timeouts4s[0].at == .milliseconds(17500))
    #expect(timeouts4s[0].reason == .frameTimeout)

    // Case 2: First wake delayed to 15 s must still emit only attempt 1 (not attempt 2 or timeout),
    // preserving both recovery windows: +2.5 s to attempt 2 (17.5 s) and +11 s to timeout (28.5 s).
    let clock15s = VirtualWatchdogClock()
    let watchdog15s = clock15s.makeWatchdog()
    var retryTimes15s: [Duration] = []
    var timeouts15s: [(at: Duration, reason: RemoteDesktopFirstFrameTimeoutReason)] = []

    watchdog15s.arm(
      viewerId: "v-late-15s",
      generation: 1,
      onRequestKeyframe: { retryTimes15s.append(clock15s.now) },
      onTimeout: { timeouts15s.append((clock15s.now, $0)) }
    )
    await clock15s.waitUntilSettled()

    await clock15s.jump(by: .seconds(15))
    #expect(retryTimes15s == [.seconds(15)])
    #expect(timeouts15s.isEmpty)
    #expect(watchdog15s.isArmed)

    await clock15s.advance(by: .milliseconds(2500))
    #expect(retryTimes15s == [.seconds(15), .milliseconds(17500)])
    #expect(timeouts15s.isEmpty)

    await clock15s.advance(by: .milliseconds(10999))
    #expect(timeouts15s.isEmpty)

    await clock15s.advance(by: .milliseconds(1))
    #expect(timeouts15s.count == 1)
    #expect(timeouts15s[0].at == .milliseconds(28500))
    #expect(timeouts15s[0].reason == .frameTimeout)

    // Case 3: A first frame arriving after a late 15 s wake cancels before attempt 2 or timeout.
    let clockRecover = VirtualWatchdogClock()
    let watchdogRecover = clockRecover.makeWatchdog()
    var recoverRetries = 0
    var recoverTimeouts = 0

    watchdogRecover.arm(
      viewerId: "v-late-recover",
      generation: 1,
      onRequestKeyframe: { recoverRetries += 1 },
      onTimeout: { _ in recoverTimeouts += 1 }
    )
    await clockRecover.waitUntilSettled()

    await clockRecover.jump(by: .seconds(15))
    #expect(recoverRetries == 1)
    #expect(recoverTimeouts == 0)

    await clockRecover.advance(by: .seconds(1))
    #expect(watchdogRecover.markFirstFrameReceived(viewerId: "v-late-recover", generation: 1))
    await clockRecover.advance(by: .seconds(30))
    #expect(recoverRetries == 1)
    #expect(recoverTimeouts == 0)
  }

  @Test func pureStateMachineLatePollEmitsSingleStepAndSchedulesRelativeNextDeadline() {
    var state = RemoteDesktopFirstFrameWatchdogState()
    let token = state.arm(viewerId: "v-1", generation: 1, at: .zero)

    let first = state.poll(at: .seconds(4), token: token)
    #expect(first == [.requestKeyframe(viewerId: "v-1", generation: 1, attempt: 1)])
    #expect(state.nextDeadline == .milliseconds(6500))

    let second = state.poll(at: .seconds(15), token: token)
    #expect(second == [.requestKeyframe(viewerId: "v-1", generation: 1, attempt: 2)])
    #expect(state.nextDeadline == .seconds(26))

    let beforeFinal = state.poll(at: .milliseconds(25999), token: token)
    #expect(beforeFinal.isEmpty)

    let final = state.poll(at: .seconds(26), token: token)
    #expect(final == [.timedOut(viewerId: "v-1", generation: 1, reason: .frameTimeout)])
    #expect(state.nextDeadline == nil)
  }

  @Test @MainActor func runnerClosesWithoutCallbacksWhenIsStillValidTurnsFalse() async {
    @MainActor final class Validity {
      var valid = true
    }

    let clock = VirtualWatchdogClock()
    let watchdog = clock.makeWatchdog()
    let validity = Validity()
    var keyframeRequests = 0
    var timeouts: [RemoteDesktopFirstFrameTimeoutReason] = []

    watchdog.arm(
      viewerId: "v-1",
      generation: 1,
      isStillValid: { validity.valid },
      onRequestKeyframe: { keyframeRequests += 1 },
      onTimeout: { timeouts.append($0) }
    )
    await clock.waitUntilSettled()

    validity.valid = false
    await clock.advance(by: .milliseconds(1500))
    #expect(keyframeRequests == 0)
    #expect(timeouts.isEmpty)
    #expect(watchdog.phase == .closed)
    #expect(!watchdog.isArmed)

    await clock.advance(by: .seconds(20))
    #expect(keyframeRequests == 0)
    #expect(timeouts.isEmpty)
  }
}
