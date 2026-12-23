import Foundation

/// Opens a remote desktop again after its connection went, while the last picture stays on screen.
///
/// As on HarmonyOS it waits for the computer first, since the same outage usually takes the
/// session's connection down too. It gives up a minute after the picture went, or after three tries
/// that brought none though the computer was there. Every picture starts over. A first picture that
/// never came is only tried again when a connection went under it.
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
    /// Somebody ended it, or it takes the user to open it again.
    case over
  }

  static let window: Duration = .seconds(60)
  static let maxTries = 3
  /// How often it looks for the computer.
  static let step: Duration = .milliseconds(1500)
  /// How long a node gets to notice that a connection went.
  static let room: Duration = .seconds(5)

  private let clock: RemoteDesktopWatchdogClock
  private let readiness: @MainActor () async -> RemoteChannel.Readiness
  private let isAllowed: @MainActor () -> Bool
  private let open: @MainActor () -> Void
  private let giveUp: @MainActor () -> Void
  /// When the picture went; nil while none is to be brought back.
  private var since: Duration?
  private var tries = 0
  /// Until when a node without room is left alone.
  private var fullUntil: Duration = .zero
  private var waiting: Task<Void, Never>?

  /// - Parameters:
  ///   - isAllowed: whether what the picture came by still holds, such as the account.
  ///   - open: tries once; `ended(_:hadPicture:)` or `stop()` says how that went.
  ///   - giveUp: a wait ended with no picture, and no other try follows.
  public init(
    clock: RemoteDesktopWatchdogClock = .continuous,
    readiness: @escaping @MainActor () async -> RemoteChannel.Readiness,
    isAllowed: @escaping @MainActor () -> Bool,
    open: @escaping @MainActor () -> Void,
    giveUp: @escaping @MainActor () -> Void
  ) {
    self.clock = clock
    self.readiness = readiness
    self.isAllowed = isAllowed
    self.open = open
    self.giveUp = giveUp
  }

  public var isActive: Bool { since != nil }

  /// Says whether another try follows. When none does, how it ended is for the user to see.
  public func ended(_ ending: Ending, hadPicture: Bool) -> Bool {
    let now = clock.now()
    if hadPicture {
      since = nil
      tries = 0
    } else if ending == .lost || ending == .missed {
      tries += 1
    }
    if ending == .lost || ending == .cut { since = since ?? now }
    guard ending != .over, tries < Self.maxTries, let since, now - since < Self.window, isAllowed() else {
      stop()
      return false
    }
    if ending == .full { fullUntil = now + Self.room }
    look(after: ending == .full ? Self.room : Self.step)
    return true
  }

  /// Brings back a picture the app let go of, as in the background.
  public func resume() {
    since = clock.now()
    tries = 0
    look(after: .zero)
  }

  /// The session is on a connection again.
  public func sessionConnected() {
    guard waiting != nil, clock.now() >= fullUntil else { return }
    look(after: .zero)
  }

  /// A picture came, or none is wanted any more.
  public func stop() {
    waiting?.cancel()
    waiting = nil
    since = nil
    tries = 0
    fullUntil = .zero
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
  private func look() async -> Duration? {
    let readiness = await readiness()
    guard !Task.isCancelled, let since else { return nil }
    guard readiness != .over, clock.now() - since < Self.window, isAllowed() else {
      stop()
      giveUp()
      return nil
    }
    guard readiness == .ready else { return Self.step }
    waiting = nil
    open()
    return nil
  }
}

extension RemoteDesktopReconnect.Ending {
  /// How a picture, or a try at one, ended with `error`. What takes somebody to change it on this
  /// device, the computer or the node would only be refused again.
  public init(_ error: HostRequestError) {
    self =
      switch error.dataLaneFailure?.relay {
      case .streams: .full
      case .bandwidth, .declined, .approvalTimeout, .hostSignedOut, .accountMismatch, .disabledByHost, .updateHost:
        .over
      case .nodeFailed, .unavailable, .failed, nil: error.code == "forbidden" ? .over : .missed
      }
  }

  /// How one ended whose stream closed.
  public init(transportDropped: Bool, routeKind: RemoteDesktopRouteKind?) {
    self = !transportDropped ? .over : routeKind == nil ? .cut : .lost
  }
}

/// The mode a remote desktop asks for as it opens, from one picture to the next. Control that the
/// computer's owner or another device took is only asked for again once the user wants it back.
public struct RemoteDesktopControlClaim: Sendable {
  public private(set) var mode: RemoteDesktopMode = .control

  public init() {}

  /// The user asked for `mode`.
  public mutating func asked(for mode: RemoteDesktopMode) { self.mode = mode }

  /// The computer gave this device `mode`, and says who is in control. Returns whether that is still
  /// one of `viewerIds`, its own: the last picture was in control, and the new one goes on with it.
  @discardableResult
  public mutating func granted(
    _ mode: RemoteDesktopMode, controller: RemoteDesktopControllerInfo?, own viewerIds: Set<String>
  ) -> Bool {
    if self.mode == .control, mode == .view, let controller, viewerIds.contains(controller.viewerId) { return true }
    self.mode = mode
    return false
  }
}
