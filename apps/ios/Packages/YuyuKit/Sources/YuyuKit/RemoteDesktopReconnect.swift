import Foundation

/// A system overlay can take input focus without pausing an existing stream. Before the first
/// picture there may be no reconnect timer to repeat an open missed during that interval.
public struct RemoteDesktopScene: Sendable {
  public enum Opening: Equatable, Sendable {
    case stream(bypassBackoff: Bool)
    case legacy(RemoteDesktopRouteKind)
  }

  public private(set) var active = true
  public private(set) var foreground = false
  private var deferred: (generation: Int, opening: Opening)?

  public init() {}

  public func canResume(unlocked: Bool) -> Bool { foreground && unlocked }

  public mutating func setSceneActive(
    _ visible: Bool, foreground: Bool, started: Bool, unlocked: Bool, generation: Int, canOpen: Bool
  ) -> Opening? {
    self.foreground = foreground
    active = canResume(unlocked: unlocked) || (visible && started && active && unlocked)
    if !active { deferred = nil }
    guard foreground, let pending = deferred else { return nil }
    deferred = nil
    guard started, canOpen, pending.generation == generation else { return nil }
    return pending.opening
  }

  public func needsKeyframe(after previous: Self, unlocked: Bool, display: RemoteDesktopDisplaySwitch) -> Bool {
    previous.active && !previous.foreground && canResume(unlocked: unlocked) && display.needsPicture && !display.missing
  }

  public mutating func open(
    _ opening: Opening, generation: Int, unlocked: Bool, legacyDisplay: RemoteDesktopDisplaySwitch? = nil
  ) -> Bool {
    // A new connection invalidates an existing RPC viewer even under a temporary overlay.
    guard unlocked else { return false }
    guard foreground || (active && legacyDisplay?.renderedOnPage == true) else {
      if active && deferred?.generation != generation { deferred = (generation, opening) }
      return false
    }
    deferred = nil
    return true
  }

  /// Dictated words wait for an overlay or a reconnect to pass, but not once control went elsewhere.
  public func lostControl(unlocked: Bool, claim: RemoteDesktopControlClaim) -> Bool {
    canResume(unlocked: unlocked) && claim.mode == .view
  }

  public func input(
    unlocked: Bool, controlsSession: Bool, rendered: Bool, switching: Bool
  ) -> (hasControl: Bool, canKeepKeyboard: Bool) {
    return (canResume(unlocked: unlocked) && controlsSession, active && unlocked && controlsSession && rendered && !switching)
  }
}

/// Opens a remote desktop again after its connection went, while the last picture stays on screen,
/// for as long as somebody watches.
///
/// It waits for the computer first, since the same outage usually takes the session's connection
/// down too, and then tries at once and less and less often, as the desktop app does
/// (`src/shared/remote-desktop-comeback.ts`). A first picture that never came is only tried again
/// when a connection went under it.
@MainActor
public final class RemoteDesktopReconnect {
  /// How a picture, or a try at the next one, ended.
  public enum Ending: Equatable, Sendable {
    /// Its connection went, and nobody had ended the picture.
    case lost
    /// The session's connection went under the try, which says nothing of the ways to the computer.
    case cut
    /// The node has no room, as while it still counts the connection that just went.
    case full
    /// No way to the computer got through.
    case missed
    /// What the computer shows its desktop with stopped, and starts again with the next picture.
    case stopped
    /// Somebody ended it, or it takes the user to open it again.
    case over
  }

  /// The wait before each try. The last one goes on for good.
  static let waits: [Duration] = [.zero, .seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(10)]
  /// A picture that ran this long has the waits start over.
  static let proven: Duration = .seconds(30)
  /// How often it looks for the computer.
  static let step: Duration = .milliseconds(1500)
  /// How long a node gets to notice that a connection went.
  static let room: Duration = .seconds(5)

  private let clock: RemoteDesktopWatchdogClock
  private let readiness: @MainActor () async -> RemoteChannel.Readiness
  private let canResume: @MainActor () -> Bool
  private let isAllowed: @MainActor () -> Bool
  private let open: @MainActor () -> Void
  private let giveUp: @MainActor () -> Void
  /// Whether a picture is to be brought back.
  public private(set) var isActive = false
  /// Whether there was one since the user opened the desktop.
  private var hadPicture = false
  /// When the one there is came.
  private var shownAt: Duration?
  /// The tries since one last did well.
  private var tries = 0
  /// Until when a node without room is left alone.
  private var fullUntil: Duration = .zero
  private var waiting: Task<Void, Never>?

  /// - Parameters:
  ///   - readiness: whether the session's connection to the computer works.
  ///   - isAllowed: whether what the picture came by still holds, such as the account.
  ///   - open: tries once, in the place of a try that may still be under way; `ended(_:)`,
  ///     `pictureCame()` or `stop()` says how that went.
  ///   - giveUp: a wait ended with no picture, and no other try follows.
  public init(
    clock: RemoteDesktopWatchdogClock = .continuous,
    readiness: @escaping @MainActor () async -> RemoteChannel.Readiness,
    canResume: @escaping @MainActor () -> Bool = { true },
    isAllowed: @escaping @MainActor () -> Bool,
    open: @escaping @MainActor () -> Void,
    giveUp: @escaping @MainActor () -> Void
  ) {
    self.clock = clock
    self.readiness = readiness
    self.canResume = canResume
    self.isAllowed = isAllowed
    self.open = open
    self.giveUp = giveUp
  }

  /// A picture is there.
  public func pictureCame() {
    waiting?.cancel()
    waiting = nil
    isActive = false
    hadPicture = true
    shownAt = clock.now()
    fullUntil = .zero
  }

  /// Says whether another try follows. When none does, how it ended is for the user to see.
  public func ended(_ ending: Ending) -> Bool {
    let now = clock.now()
    let wasShown = shownAt.map { now - $0 }
    shownAt = nil
    if let wasShown, wasShown >= Self.proven { tries = 0 }
    let follows =
      switch ending {
      case .lost, .cut: true
      case .stopped: hadPicture
      // No way there is what a picture that is on its way back goes on against.
      case .full, .missed: hadPicture && wasShown == nil
      case .over: false
      }
    guard follows, isAllowed() else {
      stop()
      return false
    }
    isActive = true
    switch ending {
    case .full:
      fullUntil = now + Self.room
      look(after: Self.room)
    case .cut: look(after: Self.step)
    default: tryAgain()
    }
    return true
  }

  /// Brings back a picture the app let go of, as in the background.
  public func resume() {
    isActive = true
    hadPicture = true
    shownAt = nil
    tries = 0
    tryAgain()
  }

  /// The session is on a connection again.
  public func sessionConnected() {
    guard waiting != nil, clock.now() >= fullUntil else { return }
    look(after: .zero)
  }

  /// A quiet resume has no connected event. Leave the timer in place unless the picture can open.
  public func quietWelcome() async {
    guard waiting != nil, clock.now() >= fullUntil else { return }
    _ = await look(early: true)
  }

  /// This device is on another network, where a way may do that did not before. A try that is under
  /// way began on the one before, and is not waited for.
  public func networkChanged() {
    guard isActive else { return }
    tries = 0
    fullUntil = .zero
    tryAgain()
  }

  /// None is wanted any more.
  public func stop() {
    waiting?.cancel()
    waiting = nil
    isActive = false
    hadPicture = false
    shownAt = nil
    tries = 0
    fullUntil = .zero
  }

  private func tryAgain() {
    look(after: Self.waits[min(tries, Self.waits.count - 1)])
    tries += 1
  }

  private func look(after delay: Duration) {
    waiting?.cancel()
    waiting = Task { [weak self, clock] in
      var delay: Duration? = delay
      while let wait = delay, (try? await clock.sleep(wait)) != nil, !Task.isCancelled {
        delay = await self?.look()
      }
    }
  }

  /// Opens the picture if the computer is there. Returns when to look again, if it does.
  private func look(early: Bool = false) async -> Duration? {
    guard canResume() else { return Self.step }
    let pending = waiting
    let readiness = await readiness()
    guard !Task.isCancelled, isActive, waiting == pending else { return nil }
    guard canResume() else { return Self.step }
    guard readiness != .over, isAllowed() else {
      stop()
      giveUp()
      return nil
    }
    guard readiness == .ready else { return Self.step }
    if early { pending?.cancel() }
    waiting = nil
    open()
    return nil
  }
}

extension RemoteDesktopReconnect.Ending {
  /// How a picture, or a try at one, ended with `error`. What takes somebody to change it on this
  /// device, the computer or the node would only be refused again. A no to the node leaves the
  /// other ways.
  public init(_ error: HostRequestError) {
    self =
      switch error.dataLaneFailure?.relay {
      case .streams: .full
      case .bandwidth, .approvalTimeout, .hostSignedOut, .accountMismatch, .disabledByHost, .updateHost: .over
      case .declined, .nodeFailed, .unavailable, .failed, nil: error.code == "forbidden" ? .over : .missed
      }
  }

  /// How one ended that the computer closed for `reason`.
  public init(_ reason: RemoteDesktopCloseReason) { self = reason == .pluginStopped ? .stopped : .over }

  /// How one ended whose streams closed, with the computer's reason when it gave one.
  public init(reason: RemoteDesktopCloseReason? = nil, transportDropped: Bool, routeKind: RemoteDesktopRouteKind?) {
    self = reason.map { Self($0) } ?? (!transportDropped ? .over : routeKind == nil ? .cut : .lost)
  }
}

/// What a remote desktop asks the computer for as it opens, from one picture to the next. Control
/// that the computer's owner or another device took is only asked for again once the user wants it
/// back.
public struct RemoteDesktopControlClaim: Sendable {
  public private(set) var mode: RemoteDesktopMode = .control
  /// The viewer the next one takes the place of, so that the computer holds it to what its owner did
  /// to that one: a picture they ended does not come back, and one they made read-only is only
  /// watched. Nil once the user has the desktop opened, whatever became of the last picture.
  public private(set) var replaces: String?

  public init() {}

  /// The user asked for `mode`.
  public mutating func asked(for mode: RemoteDesktopMode) { self.mode = mode }

  /// The user has the desktop opened, which they may after somebody ended it.
  public mutating func openedByUser() { replaces = nil }

  /// The picture went, and the next one takes the place of `viewerId`.
  public mutating func left(_ viewerId: String?) { replaces = viewerId ?? replaces }

  /// The computer gave this device `mode`, and says who is in control. Returns whether that is still
  /// one of `viewerIds`, its own: the last picture was in control, and the new one goes on with it.
  /// A computer that was told which viewer `isReplacing` another did all of that itself, and is not
  /// asked for more.
  @discardableResult
  public mutating func granted(
    _ mode: RemoteDesktopMode, controller: RemoteDesktopControllerInfo?, own viewerIds: Set<String>,
    isReplacing: Bool
  ) -> Bool {
    if self.mode == .control, mode == .view, !isReplacing, let controller, viewerIds.contains(controller.viewerId) {
      return true
    }
    self.mode = mode
    return false
  }
}
