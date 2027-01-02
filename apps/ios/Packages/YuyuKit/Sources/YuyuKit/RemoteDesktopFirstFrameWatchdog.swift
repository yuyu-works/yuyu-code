import Foundation
import Synchronization

/// Structured reason code reported when a live Remote Desktop stream renders no first frame
/// within the watchdog deadline, matching desktop (`frame_timeout`).
public enum RemoteDesktopFirstFrameTimeoutReason: String, Codable, Hashable, Sendable {
  case frameTimeout = "frame_timeout"
}

/// Monotonic clock and sleep primitive injected into `RemoteDesktopFirstFrameWatchdog` so
/// production uses `ContinuousClock` while unit tests drive exact virtual time deterministically.
public struct RemoteDesktopWatchdogClock: Sendable {
  public var now: @Sendable () -> Duration
  public var sleep: @Sendable (Duration) async throws -> Void

  public init(
    now: @escaping @Sendable () -> Duration,
    sleep: @escaping @Sendable (Duration) async throws -> Void
  ) {
    self.now = now
    self.sleep = sleep
  }

  /// Production clock backed by `ContinuousClock` and `Task.sleep`.
  public static let continuous: RemoteDesktopWatchdogClock = {
    let origin = ContinuousClock.now
    return RemoteDesktopWatchdogClock(
      now: { origin.duration(to: ContinuousClock.now) },
      sleep: { try await Task.sleep(for: $0) }
    )
  }()
}

/// A still desktop may answer only explicit requests. Keep one retry for a rejected recovery
/// frame, independent of the first-picture timeout (which stays off while the host sleeps).
@MainActor public final class RemoteDesktopKeyframeRecovery {
  private let clock: RemoteDesktopWatchdogClock
  private var last: Duration?
  private var pending: Task<Void, Never>?
  var isPending: Bool { pending != nil }

  public init(clock: RemoteDesktopWatchdogClock = .continuous) { self.clock = clock }

  public func reset() {
    pending?.cancel()
    pending = nil
    last = nil
  }

  public func request(
    binary: Bool, retryAfter: Duration? = nil,
    stillWaiting: @escaping @MainActor () -> Bool, send: @escaping @MainActor () -> Void
  ) {
    // Check immediate recovery too, before it can spend the next send slot.
    guard retryAfter == nil || stillWaiting() else { return }
    let now = clock.now()
    let gap = binary ? RemoteDesktopBinaryConstants.keyframeRecoveryMinGap : .milliseconds(1200)
    let ready = (pending == nil || retryAfter == nil) && (last.map { now - $0 >= gap } ?? true)
    if ready {
      last = now
      send()
    }
    guard let retryAfter, !ready || retryAfter > .zero, let last else { return }
    let due = max(now + retryAfter, last + gap)
    pending?.cancel()
    pending = Task { [weak self, clock] in
      let wait = due - clock.now()
      if wait > .zero {
        do { try await clock.sleep(wait) } catch { return }
      }
      guard let self, !Task.isCancelled else { return }
      self.pending = nil
      // Another recovery request may have used the slot while the retry slept.
      self.request(binary: binary, retryAfter: .zero, stillWaiting: stillWaiting, send: send)
    }
  }
}

/// Host state and rendered frames can arrive before the legacy selection RPC returns.
/// Only a picture unlocks input. A new selection invalidates any unfinished decodes.
public struct RemoteDesktopDisplaySwitch: Sendable {
  public private(set) var generation = 0
  public private(set) var awaitingFrame = false
  public private(set) var gotPicture = false
  /// Whether the active display's picture is on screen, even one that may be the last to come.
  public var showsPicture: Bool { gotPicture && !awaitingFrame }
  /// Input and the first-picture deadline wait for this.
  public var needsPicture: Bool { !showsPicture || permissionLost }
  /// Shortcuts stay off while waiting for a picture, missing permission, or on the lock screen.
  public var allowsShortcuts: Bool { !needsPicture && !hostLocked }
  /// The host lost a permission and no picture captured since has rendered. A lock, another display,
  /// an empty list or a dismissed banner does not change that. A new viewer or picture does.
  public private(set) var permissionLost = false
  public private(set) var coveredUntilPicture = false
  private var viewerId: String?
  private var hostLocked = false
  private(set) var afterSeq: Int?
  private var pendingReply: Int?
  private(set) var hasTarget = false
  public private(set) var missing = false
  private var selection: Int?
  /// Only a rendered picture can replace the screen to return to.
  public var shown: RemoteDesktopDisplay?
  private(set) var renderedOnPage = false
  public private(set) var fitGeneration = 0
  /// The host's condition survives dismissing or replacing the banner.
  public private(set) var unavailable: RemoteDesktopNoticeCode?
  public var canTimeout: Bool {
    !missing && (hostLocked ? unavailable == .displayAsleep && tappedWake : unavailable == nil)
  }
  /// Duplicate sleep notices invalidate decodes, but not a wake queued for the same wait.
  public private(set) var wakeGeneration: Int?
  public var wakeSent: Bool { wakeGeneration != nil }
  private var tappedWake = false
  private var retryAvailable = false
  public private(set) var nextWakeAt: Duration?
  public var offersWakeRetry: Bool { retryAvailable && unavailable == .displayAsleep }
  // A list or ready can hide the wake prompt before any fresh picture has arrived.
  private(set) var lostAtUs: Int64?
  public private(set) var displays: [RemoteDesktopDisplay] = []
  public private(set) var activeIndex = 0
  public var active: RemoteDesktopDisplay? { displays.first { $0.index == activeIndex } }
  public var canSwitchDisplay: Bool {
    displays.count > 1 || (showsPicture && displays.contains { $0.index >= 0 && $0.index != activeIndex })
  }

  public init() {}

  private func unique(_ id: Int?, in list: [RemoteDesktopDisplay]) -> RemoteDesktopDisplay? {
    guard let id else { return nil }
    let matches = list.filter { $0.id == id }
    return matches.count == 1 ? matches.first : nil
  }

  public func preferred(in list: [RemoteDesktopDisplay]) -> Int? {
    guard let shown else { return nil }
    let valid = list.filter { $0.index >= 0 }
    return (unique(shown.id, in: valid) ?? valid.first(where: \.primary) ?? valid.first)?.index
  }

  /// Before ready, configuration and video may arrive first. Once known, the index is binding.
  public func accepts(_ frame: RemoteDesktopFrame) -> Bool {
    if let afterSeq, frame.seq <= afterSeq { return false }
    if shown != nil && (!hasTarget || missing) { return !hasTarget && frame.kind == .config }
    // After sleep or loss of all displays, video itself may be the only recovery signal.
    return !hasTarget || (frame.displayIndex == activeIndex && (!missing || unavailable != nil))
  }

  public struct Change: Sendable {
    public var select: Int?
    public var coverPicture = false
    public var clearPicture = false
    public var releaseInput = false
    public var armWatchdog = false
    public var requestPicture = false
    public var lostPicture = false
    public var recovered = false
    /// Whatever is on screen stays, but only a picture captured from now on gives input back.
    public var checksPermission = false
  }

  // One dial can get a ready on several routes before it opens video. Process the new
  // display list only after retiring the previous viewer's lock and wake state.
  private mutating func ready(_ id: String, onReplacement: () -> Void) {
    guard !id.isEmpty else { return }
    if let viewerId, viewerId != id {
      reset()
      onReplacement()
    }
    if viewerId != id { forgetPermission() }
    viewerId = id
  }

  public mutating func receive(
    _ control: RemoteDesktopHostToViewerControl, foreground: Bool, earlyIndices: Set<Int> = [], atUs: Int64 = 0,
    legacyVideo: Bool = false, onViewerReplacement: () -> Void = {}
  ) -> Change {
    switch control {
    case .sessionReady(let id, _, let displays, let index, _, _, _, _, _, _, _, _):
      ready(id, onReplacement: onViewerReplacement)
      return update(
        displays ?? [], index: index, foreground: foreground, earlyIndices: earlyIndices,
        atUs: atUs, explicitList: displays != nil, legacyVideo: legacyVideo)
    case .displaysChanged(let displays, let index):
      return update(
        displays, index: index, foreground: foreground, earlyIndices: earlyIndices, atUs: atUs, explicitList: true,
        legacyVideo: legacyVideo)
    case .notice(let code, _, _, let afterSeq):
      return notice(code, afterSeq: afterSeq, foreground: foreground, atUs: atUs)
    default: return Change()
    }
  }

  public mutating func open(
    _ result: RemoteDesktopOpenResult, foreground: Bool, atUs: Int64 = 0, onViewerReplacement: () -> Void = {}
  ) -> Change {
    ready(result.viewerId, onReplacement: onViewerReplacement)
    var change = update(
      result.displays, index: result.activeDisplayIndex, foreground: foreground, atUs: atUs,
      explicitList: result.hasDisplayList)
    // A legacy open can replace a ready binary viewer without changing displays.
    change.armWatchdog = foreground && needsPicture
    return change
  }

  public mutating func selected(_ result: RemoteDesktopSelectDisplayResult, foreground: Bool, atUs: Int64 = 0) -> Change
  {
    guard var display = result.display, display.id != nil || display.width > 0 || display.height > 0 else {
      return update([], index: result.activeDisplayIndex, foreground: foreground)
    }
    var list = displays
    display.index = result.activeDisplayIndex
    if let offset = list.firstIndex(where: { $0.index == display.index }) {
      list[offset] = display
    } else {
      list.append(display)
    }
    return update(list, index: display.index, foreground: foreground, atUs: atUs)
  }

  public mutating func receive(_ event: RemoteDesktopEvent, foreground: Bool, atUs: Int64 = 0) -> Change {
    switch event {
    case .displays(_, let displays, let index):
      return update(displays, index: index, foreground: foreground, atUs: atUs, explicitList: true, legacyVideo: true)
    case .notice(_, let code, _, _, let afterSeq):
      return notice(code, afterSeq: afterSeq, foreground: foreground, atUs: atUs)
    default: return Change()
    }
  }

  public func canDismissNotice(_ code: RemoteDesktopNoticeCode) -> Bool {
    code != .screenLocked || !coveredUntilPicture
  }

  /// A display switch waits for a new frame without losing the last rendered picture's
  /// permission banner. A fresh denial or a timeout still calls for the full card.
  public func pictureNotice(_ code: RemoteDesktopNoticeCode?) -> (card: RemoteDesktopNoticeCode?, banner: String?) {
    if permissionLost || code == .permissionLost {
      let covered = !gotPicture || missing || coveredUntilPicture || unavailable != nil
      // The banner has no room for where to turn it on, which the card says.
      if !covered, code == .permissionLost { return (nil, t("Screen Recording or control permission was revoked")) }
      // Without the banner, a display switch would leave nothing to read or tap.
      return (covered || awaitingFrame ? .permissionLost : nil, nil)
    }
    if unavailable == nil, coveredUntilPicture, !hostLocked, viewerId != nil { return (.displayWaiting, nil) }
    return (unavailable, nil)
  }

  public func canWake(hasControl: Bool, foreground: Bool) -> Bool {
    foreground && hasControl && unavailable == .displayAsleep && needsPicture && !permissionLost && nextWakeAt == nil
  }

  public mutating func allowWakeRetry(at deadline: Duration) {
    guard nextWakeAt == deadline else { return }
    nextWakeAt = nil
    // Moving the pointer toward Retry can start another wake cooldown.
    retryAvailable = tappedWake
  }

  public mutating func wake(
    hasControl: Bool, foreground: Bool, motion: RemoteDesktopViewport.Point? = nil,
    now: Duration = RemoteDesktopWatchdogClock.continuous.now()
  ) -> RemoteDesktopInputEvent? {
    guard canWake(hasControl: hasControl, foreground: foreground) else { return nil }
    let event: RemoteDesktopInputEvent
    if let motion {
      guard motion.x.isFinite, motion.y.isFinite, motion.x != 0 || motion.y != 0 else { return nil }
      event = .mouseMoveRel(dx: motion.x, dy: motion.y)
    } else {
      tappedWake = true
      event = .key(code: "ShiftLeft", action: .press)
    }
    wakeGeneration = generation
    nextWakeAt = now + .seconds(5)
    return event
  }

  /// Invalidate decodes without cancelling a pending display selection or a wake.
  public mutating func screenLocked(afterSeq: Int? = nil) {
    hostLocked = true
    if let afterSeq {
      self.afterSeq = max(self.afterSeq ?? 0, afterSeq)
      // A sequenced lock means the display woke. Still-sleeping hosts immediately say so again.
      if unavailable == .displayAsleep { unavailable = nil }
    }
    generation &+= 1
    coveredUntilPicture = true
    awaitingFrame = true
  }

  private mutating func notice(
    _ code: RemoteDesktopNoticeCode, afterSeq: Int?, foreground: Bool, atUs: Int64
  ) -> Change {
    switch code {
    case .captureFailed where unavailable == nil:
      unavailable = code
      interrupted()
      return Change(releaseInput: true)
    case .permissionLost:
      endWait()
      if !showsPicture { unavailable = code }
      guard !permissionLost else { return Change() }
      permissionLost = true
      // The host can replay its last capture, so pictures already decoding or sent do not count.
      generation &+= 1
      lostAtUs = max(0, atUs)
      return Change(releaseInput: true, armWatchdog: foreground, requestPicture: foreground, checksPermission: true)
    case .screenLocked:
      if unavailable == .captureFailed { unavailable = nil }
      screenLocked(afterSeq: afterSeq)
      return Change(coverPicture: true, releaseInput: true, armWatchdog: foreground, requestPicture: foreground)
    case .displayAsleep, .noActiveDisplay:
      let first = unavailable == nil || unavailable == .captureFailed || unavailable == .permissionLost
      if code != .displayAsleep { endWait() }
      unavailable = code
      lostAtUs = max(0, atUs)
      interrupted()
      return Change(clearPicture: first, releaseInput: first, lostPicture: true)
    case .screenUnlocked where hostLocked:
      hostLocked = false
      guard needsPicture, !missing, unavailable == nil || unavailable == .displayAsleep else { return Change() }
      fallthrough
    case .displayReady where unavailable != nil:
      endWait()
      if shown == nil { missing = false }
      return Change(armWatchdog: foreground, requestPicture: foreground, recovered: true)
    default: return Change()
    }
  }

  private mutating func endWait() {
    unavailable = nil
    wakeGeneration = nil
    tappedWake = false
    retryAvailable = false
  }

  /// The user opened the picture again, which says anew whether a permission is missing.
  public mutating func forgetPermission() { permissionLost = false }

  /// A general status has no active index. It can offer an initial list, never restore a removed target.
  public mutating func offer(_ initial: [RemoteDesktopDisplay]) {
    if !hasTarget && displays.isEmpty { displays = initial }
  }

  private mutating func update(
    _ list: [RemoteDesktopDisplay], index: Int, foreground: Bool, earlyIndices: Set<Int> = [],
    atUs: Int64 = 0, explicitList: Bool = false, legacyVideo: Bool = false
  ) -> Change {
    let first = !hasTarget
    let following =
      showsPicture
      || (coveredUntilPicture && gotPicture && selection == nil && !missing
        && (shown == nil || shown?.index == activeIndex))
    let previous = active ?? (legacyVideo && following ? shown : nil)
    // An older host can keep streaming the current index after omitting it from the menu.
    let next = list.first { $0.index == index }
    if legacyVideo, !first, following, index == activeIndex, next == nil, list.contains(where: { $0.index >= 0 }) {
      let changed = displays != list
      displays = list
      return Change(releaseInput: changed)
    }
    // An index-only confirmation neither replaces the known list nor recovers a missing screen.
    if !first, !explicitList, list.isEmpty {
      if !missing, index == activeIndex, awaitingFrame { hostConfirmed() }
      return Change()
    }
    if let selection, let picked = list.first(where: { $0.index == selection }),
      picked.id == nil || previous?.id == nil || picked.id == previous?.id
    {
      // Keep a manual pick until its picture is drawn. A late list can omit IDs.
      guard selection == index else { return Change() }
    } else {
      selection = nil
    }
    let target = selection ?? preferred(in: list)
    let correction = target == index ? nil : target
    if correction == activeIndex, awaitingFrame, pendingReply != nil, !missing,
      previous?.id == list.first(where: { $0.index == activeIndex })?.id
    {
      displays = list
      return Change()
    }
    // Some older viewers get no monitor metadata at open. An explicit removal is different.
    let removed = next == nil && (explicitList || !list.isEmpty || (!first && (previous != nil || missing)))
    // An empty list can precede the no-display notice or be the only indication of loss.
    // Keep the same capture cutoff as sleep until a replacement picture actually renders.
    let reused = !first && index == activeIndex && previous != nil && next != nil && previous?.id != next?.id
    if atUs > 0, (removed && !missing) || reused { lostAtUs = atUs }
    let replaced =
      correction != nil
      || (first
        ? earlyIndices.contains(where: { $0 != index }) || removed
        : index != activeIndex || previous?.id != next?.id || missing != removed
          || (showsPicture && shown?.id != nil && unique(shown?.id, in: list) == nil))
    let resized =
      previous?.width != next?.width || previous?.height != next?.height || previous?.scaleFactor != next?.scaleFactor
    // A sleeping display or one that cannot be captured can still appear in every list.
    let recovered = unavailable != nil && !list.isEmpty && (unavailable == .noActiveDisplay || replaced)
    if recovered { endWait() }
    if replaced { begin() }
    if awaitingFrame { hostConfirmed() }
    hasTarget = true
    missing = removed || correction != nil
    displays = list
    activeIndex = index
    if first && !needsPicture { rendered() }
    return Change(
      select: correction,
      clearPicture: replaced, releaseInput: replaced || (!first && resized),
      armWatchdog: foreground && needsPicture && (first || replaced || recovered),
      requestPicture: foreground && (replaced || recovered || (first && shown != nil && needsPicture)),
      recovered: recovered)
  }

  public mutating func begin(index: Int? = nil, automatic: Bool = false) {
    if let index {
      selection = automatic ? nil : index
      endWait()
      activeIndex = index
      hasTarget = true
      missing = false
    }
    generation &+= 1
    awaitingFrame = true
    pendingReply = generation
  }

  public func accepts(_ job: RemoteDesktopFrameGate.Job) -> Bool { job.generation == generation }

  public func acceptsReply(_ token: Int) -> Bool {
    token == pendingReply && awaitingFrame
  }

  public mutating func hostConfirmed() { pendingReply = nil }

  public mutating func rendered() {
    if hasTarget {
      renderedOnPage = true
      if shown != nil && unique(shown?.id, in: displays)?.index != activeIndex { fitGeneration &+= 1 }
      shown = active
      if unique(shown?.id, in: displays) == nil { shown?.id = nil }
      selection = nil
    }
    lostAtUs = nil
    forgetPermission()
    endWait()
    missing = false
    gotPicture = true
    pendingReply = nil
    coveredUntilPicture = false
    awaitingFrame = false
  }

  /// Invalidate unfinished decodes even when the same viewer resumes on a new connection.
  public mutating func interrupted() {
    generation &+= 1
    gotPicture = false
    pendingReply = nil
  }

  public mutating func reset() {
    viewerId = nil
    selection = nil
    displays = []
    lostAtUs = nil
    endWait()
    interrupted()
    afterSeq = nil
    nextWakeAt = nil
    hostLocked = false
    awaitingFrame = coveredUntilPicture
    hasTarget = false
    missing = false
  }
}

/// Pure, clock-agnostic state machine for the Remote Desktop first-frame watchdog.
///
/// Matches the cross-platform schedule (`1.5 s` and `4.0 s` on-time keyframe recovery nudges,
/// then a `15.0 s` `frame_timeout` deadline) using relative step waits (`1.5 s`, `+2.5 s`,
/// `+11.0 s`) so a delayed wake never collapses two keyframe retries or skips straight to timeout.
public struct RemoteDesktopFirstFrameWatchdogState: Equatable, Sendable {
  /// How long a stream the host called ready may render no picture before ending (`15 s`).
  public static let defaultTimeout: Duration = .seconds(15)
  /// On-time offsets from arming at which keyframe recovery is requested (`1.5 s`, `4.0 s`).
  public static let defaultKeyframeRetryOffsets: [Duration] = [
    .milliseconds(1500),
    .milliseconds(4000),
  ]

  public enum Phase: Equatable, Sendable {
    case idle
    case armed(viewerId: String, generation: Int, stepDeadline: Duration, nextRetryIndex: Int)
    case satisfied(viewerId: String, generation: Int)
    case timedOut(viewerId: String, generation: Int, reason: RemoteDesktopFirstFrameTimeoutReason)
    case closed
  }

  public enum Event: Equatable, Sendable {
    case requestKeyframe(viewerId: String, generation: Int, attempt: Int)
    case timedOut(viewerId: String, generation: Int, reason: RemoteDesktopFirstFrameTimeoutReason)
  }

  public let timeout: Duration
  public let keyframeRetryOffsets: [Duration]
  public private(set) var phase: Phase = .idle
  public private(set) var activeToken: UInt64 = 0

  public init(
    timeout: Duration = RemoteDesktopFirstFrameWatchdogState.defaultTimeout,
    keyframeRetryOffsets: [Duration] = RemoteDesktopFirstFrameWatchdogState.defaultKeyframeRetryOffsets
  ) {
    let safeTimeout = timeout > .zero ? timeout : Self.defaultTimeout
    self.timeout = safeTimeout
    var normalized: [Duration] = []
    for offset in keyframeRetryOffsets.sorted() where offset > .zero && offset < safeTimeout {
      if normalized.last != offset {
        normalized.append(offset)
      }
    }
    self.keyframeRetryOffsets = normalized
  }

  public var isArmed: Bool {
    if case .armed = phase { return true }
    return false
  }

  /// Next monotonic deadline while armed, or `nil` when idle, satisfied, timed out, or closed.
  public var nextDeadline: Duration? {
    guard case .armed(_, _, let stepDeadline, _) = phase else { return nil }
    return stepDeadline
  }

  /// Remaining delay from `now` until the next deadline, clamped to `.zero`.
  public func remainingDelay(from now: Duration) -> Duration? {
    guard let deadline = nextDeadline else { return nil }
    let remaining = deadline - now
    return remaining > .zero ? remaining : .zero
  }

  /// Arms (or re-arms after reconnect/resume) the watchdog starting at `now`.
  @discardableResult
  public mutating func arm(viewerId: String, generation: Int, at now: Duration) -> UInt64 {
    activeToken &+= 1
    let firstDeadline = now + stepDelay(forStepIndex: 0)
    phase = .armed(viewerId: viewerId, generation: generation, stepDeadline: firstDeadline, nextRetryIndex: 0)
    return activeToken
  }

  /// Cancels the armed countdown once a first frame is rendered.
  ///
  /// When `viewerId` or `generation` is provided, a mismatched call is ignored so a late frame
  /// from an earlier session cannot disarm a newer attempt.
  @discardableResult
  public mutating func markFirstFrameReceived(viewerId: String? = nil, generation: Int? = nil) -> Bool {
    guard case .armed(let armedViewerId, let armedGeneration, _, _) = phase else { return false }
    if let viewerId, viewerId != armedViewerId { return false }
    if let generation, generation != armedGeneration { return false }
    activeToken &+= 1
    phase = .satisfied(viewerId: armedViewerId, generation: armedGeneration)
    return true
  }

  /// Closes and clears any armed countdown so no further retries or timeouts can fire.
  public mutating func close() {
    activeToken &+= 1
    phase = .closed
  }

  /// Evaluates the current deadline at `now`, emitting at most one step per wake and scheduling
  /// the next step relative to `now` so delayed wakes preserve inter-retry and timeout intervals.
  public mutating func poll(
    at now: Duration,
    token: UInt64? = nil,
    canRequestKeyframe: Bool = true,
    canTimeout: Bool = true
  ) -> [Event] {
    if let token, token != activeToken { return [] }
    guard case .armed(let viewerId, let generation, let stepDeadline, let nextRetryIndex) = phase else {
      return []
    }
    guard now >= stepDeadline else { return [] }

    if nextRetryIndex < keyframeRetryOffsets.count {
      let attempt = nextRetryIndex + 1
      let nextDeadline = now + stepDelay(forStepIndex: attempt)
      phase = .armed(
        viewerId: viewerId,
        generation: generation,
        stepDeadline: nextDeadline,
        nextRetryIndex: attempt
      )
      if canRequestKeyframe {
        return [.requestKeyframe(viewerId: viewerId, generation: generation, attempt: attempt)]
      }
      return []
    }

    activeToken &+= 1
    if canTimeout {
      phase = .timedOut(viewerId: viewerId, generation: generation, reason: .frameTimeout)
      return [.timedOut(viewerId: viewerId, generation: generation, reason: .frameTimeout)]
    }
    phase = .idle
    return []
  }

  private func stepDelay(forStepIndex stepIndex: Int) -> Duration {
    if stepIndex < keyframeRetryOffsets.count {
      let previous = stepIndex == 0 ? Duration.zero : keyframeRetryOffsets[stepIndex - 1]
      return keyframeRetryOffsets[stepIndex] - previous
    }
    let lastRetry = keyframeRetryOffsets.last ?? .zero
    return timeout - lastRetry
  }
}

/// Clock-injectable `@MainActor` runner driving `RemoteDesktopFirstFrameWatchdogState` for a
/// Remote Desktop viewer stream.
@MainActor
public final class RemoteDesktopFirstFrameWatchdog {
  public private(set) var state: RemoteDesktopFirstFrameWatchdogState
  private let clock: RemoteDesktopWatchdogClock
  private let activeTask = Mutex<Task<Void, Never>?>(nil)
  private var taskToken: UInt64 = 0

  public init(
    timeout: Duration = RemoteDesktopFirstFrameWatchdogState.defaultTimeout,
    keyframeRetryOffsets: [Duration] = RemoteDesktopFirstFrameWatchdogState.defaultKeyframeRetryOffsets,
    clock: RemoteDesktopWatchdogClock = .continuous
  ) {
    self.state = RemoteDesktopFirstFrameWatchdogState(
      timeout: timeout,
      keyframeRetryOffsets: keyframeRetryOffsets
    )
    self.clock = clock
  }

  nonisolated deinit {
    activeTask.withLock { $0 }?.cancel()
  }

  public var phase: RemoteDesktopFirstFrameWatchdogState.Phase { state.phase }
  public var isArmed: Bool { state.isArmed }

  public func isArmed(viewerId: String, generation: Int) -> Bool {
    if case .armed(viewerId, generation, _, _) = state.phase { return true }
    return false
  }

  @discardableResult
  public func retryWake(at due: Duration, _ retry: @escaping @MainActor () -> Void) -> Task<Void, Never> {
    return Task { [clock] in
      do { try await clock.sleep(max(.zero, due - clock.now())) } catch { return }
      retry()
    }
  }

  /// A resumed display gets its own full deadline, even if Wake already started a timer.
  public func prepareToArm(
    for display: RemoteDesktopDisplaySwitch, viewerId: String, generation: Int, recovered: Bool = false
  ) -> Bool {
    if recovered { close() }
    return display.needsPicture && !display.missing && !isArmed(viewerId: viewerId, generation: generation)
      && (display.unavailable == nil || display.wakeSent)
  }

  /// Starts or restarts the first-frame countdown for `(viewerId, generation)`.
  public func arm(
    viewerId: String,
    generation: Int,
    isStillValid: @escaping @MainActor () -> Bool = { true },
    canRequestKeyframe: @escaping @MainActor () -> Bool = { true },
    canTimeout: @escaping @MainActor () -> Bool = { true },
    onRequestKeyframe: @escaping @MainActor () -> Void,
    onTimeout: @escaping @MainActor (RemoteDesktopFirstFrameTimeoutReason) -> Void
  ) {
    cancelActiveTask()
    let token = state.arm(viewerId: viewerId, generation: generation, at: clock.now())
    taskToken = token
    let nextTask = Task { @MainActor [weak self] in
      defer {
        if let self, self.taskToken == token {
          self.activeTask.withLock { $0 = nil }
        }
      }
      while !Task.isCancelled {
        guard let self, self.state.activeToken == token,
          let delay = self.state.remainingDelay(from: self.clock.now())
        else { return }
        if delay > .zero {
          do {
            try await self.clock.sleep(delay)
          } catch {
            return
          }
        }
        guard !Task.isCancelled, self.state.activeToken == token else { return }
        guard isStillValid() else {
          self.close()
          return
        }
        let previousPhase = self.state.phase
        let events = self.state.poll(
          at: self.clock.now(),
          token: token,
          canRequestKeyframe: canRequestKeyframe(),
          canTimeout: canTimeout()
        )
        for event in events {
          guard !Task.isCancelled else { return }
          switch event {
          case .requestKeyframe:
            onRequestKeyframe()
          case .timedOut(_, _, let reason):
            onTimeout(reason)
          }
        }
        if delay == .zero && self.state.phase == previousPhase {
          return
        }
      }
    }
    activeTask.withLock { $0 = nextTask }
  }

  /// Records that a first frame was rendered, cancelling any pending retry or timeout timer.
  @discardableResult
  public func markFirstFrameReceived(viewerId: String? = nil, generation: Int? = nil) -> Bool {
    if state.markFirstFrameReceived(viewerId: viewerId, generation: generation) {
      cancelActiveTask()
      return true
    }
    if viewerId == nil && generation == nil {
      cancelActiveTask()
    }
    return false
  }

  /// Cancels any active timer and clears watchdog state so no further callbacks fire.
  public func close() {
    cancelActiveTask()
    state.close()
  }

  private func cancelActiveTask() {
    let previous = activeTask.withLock { current -> Task<Void, Never>? in
      let existing = current
      current = nil
      return existing
    }
    previous?.cancel()
  }
}
