import Foundation

/// The mouse buttons as the computer is told of them. For one that takes `clicks`, it says which left
/// click in a row each one is, so that none has to wait for the next.
public struct RemoteDesktopMouseButtons: Sendable {
  public typealias Button = RemoteDesktopInputEvent.MouseButton
  public typealias Point = RemoteDesktopViewport.Point

  /// What a click or press is to the click before it.
  public enum Order: Hashable, Sendable {
    case first
    /// The next one in its row.
    case next
    /// A physical mouse keeps the count but always clicks at the current hotspot.
    case nextAtPointer
    /// Starts a drag after it, which is a first click, or the computer would select by words.
    case drag
  }

  /// Computers take no higher count.
  static let maxClicks = 9

  /// The left clicks in a row so far. The ones that follow go where the first went, with its modifiers,
  /// since a key that was tapped once gave them to that one only.
  private struct Row {
    var clicks: Int
    var point: Point?
    var modifiers: [RemoteDesktopModifier]
    var onKey: Bool
  }

  /// The computer has `input.clicks`.
  public var countsClicks = false {
    didSet { if countsClicks != oldValue { row = nil } }
  }
  /// The buttons the computer was told are down, each with the click it went down as, if that was told.
  private var held: [Button: Int?] = [:]
  private var row: Row?

  public init() {}

  func isDown(_ button: Button) -> Bool { held.keys.contains(button) }

  /// What to send, if anything. `onKey` tells the on-screen buttons from a finger on the picture, whose
  /// clicks make no row together.
  public mutating func event(
    _ button: Button, _ action: RemoteDesktopInputEvent.MouseAction, at point: Point?, order: Order = .first,
    onKey: Bool = false, modifiers sticky: inout RemoteDesktopStickyModifiers, canControl: Bool,
    keys: [RemoteDesktopModifier] = []
  ) -> RemoteDesktopInputEvent? {
    guard canControl || (action == .up && held.keys.contains(button)) else {
      row = nil
      return nil
    }
    if action == .up {
      return .mouseButton(
        button: button, action: .up, x: point?.x, y: point?.y, modifiers: keys,
        clicks: held.removeValue(forKey: button) ?? nil)
    }
    let counts = countsClicks && button == .left && action != .doubleClick
    let before = counts && order != .first && row?.onKey == onKey ? row : nil
    let continues = order == .next || order == .nextAtPointer
    let clicks = continues ? min(Self.maxClicks, (before?.clicks ?? 0) + 1) : 1
    let place = order == .next ? before?.point ?? point : point
    let modifiers = before?.modifiers ?? sticky.consumeForInput()
    row = counts && order != .drag ? Row(clicks: clicks, point: place, modifiers: modifiers, onKey: onKey) : nil
    if action == .down {
      held.updateValue(counts ? clicks : nil, forKey: button)
    } else {
      held.removeValue(forKey: button)
    }
    return .mouseButton(
      button: button, action: action, x: place?.x, y: place?.y,
      modifiers: modifiers + keys.filter { !modifiers.contains($0) }, clicks: counts ? clicks : nil)
  }

  /// Lets go of all that is down.
  public mutating func releaseAll(at point: Point?) -> [RemoteDesktopInputEvent] {
    defer { forget() }
    return held.map { .mouseButton(button: $0.key, action: .up, x: point?.x, y: point?.y, clicks: $0.value) }
  }

  /// No click follows the last one any more.
  public mutating func endRow() { row = nil }

  public mutating func forget() {
    held.removeAll()
    row = nil
  }
}

/// The on-screen left button, told as what the computer is sent. It has no clock of its own: when
/// `deadline` passes without a touch, call `settle()`.
public struct RemoteDesktopLeftKey: Sendable {
  public enum Way: Hashable, Sendable {
    /// Every press and release goes out at once.
    case plain
    /// For a Mac that does not count, which takes two presses for a double click only when they are
    /// sent as one. A quick press therefore waits a moment for a second one.
    case paired
    /// Goes out at once too, with which press in a row it is.
    case counted
  }

  public enum Action: Hashable, Sendable {
    case click
    case doubleClick
    case press
    /// A press that follows the one before it.
    case nextPress
    case release
  }

  /// How long a press lasts before the button goes down for good.
  static let holdTime: TimeInterval = 0.18
  /// How long a quick press waits for a second one.
  static let pauseTime: TimeInterval = 0.25
  /// How soon after a press the next one follows it. Computers take a mouse's two for a double click so.
  static let rowTime: TimeInterval = 0.5

  private enum Phase {
    case settled
    /// Down, but not for long enough to be a hold. `again` follows another quick press.
    case undecided(again: Bool, since: TimeInterval)
    /// Up again after a quick press.
    case tapped(TimeInterval)
    /// Went down and was counted.
    case counted(TimeInterval)
  }

  private var phase = Phase.settled

  public init() {}

  public var hasPendingClick: Bool {
    switch phase {
    case .tapped, .undecided(true, _): true
    default: false
    }
  }

  /// Finish the first tap without deciding whether the finger still down will tap or drag.
  public mutating func settleClick() -> [Action] {
    if case .undecided(true, let since) = phase {
      phase = .undecided(again: false, since: since)
      return [.click]
    }
    return hasPendingClick ? settle() : []
  }

  /// When to call `settle()`, if there is anything to wait for.
  public var deadline: TimeInterval? {
    switch phase {
    case .settled, .counted: nil
    case .undecided(_, let since): since + Self.holdTime
    case .tapped(let time): time + Self.pauseTime
    }
  }

  public mutating func down(_ way: Way, at time: TimeInterval) -> [Action] {
    switch way {
    case .plain:
      return settle() + [.press]
    case .paired:
      var again = false
      if case .tapped = phase { again = true }
      phase = .undecided(again: again, since: time)
      return []
    case .counted:
      var again = false
      if case .counted(let last) = phase { again = time - last <= Self.rowTime }
      phase = .counted(time)
      return [again ? .nextPress : .press]
    }
  }

  public mutating func up(at time: TimeInterval) -> [Action] {
    guard case .undecided(let again, _) = phase else { return [.release] }
    phase = again ? .settled : .tapped(time)
    return again ? [.doubleClick] : []
  }

  /// Only a completed tap survives another device taking over. Never turn a resting finger into a press.
  public mutating func handOff() -> [Action] {
    defer { phase = .settled }
    switch phase {
    case .tapped, .undecided(true, _): return [.click]
    default: return []
    }
  }

  /// Time is up, or something else is about to be sent, so what the button did so far goes out.
  public mutating func settle() -> [Action] {
    defer { phase = .settled }
    switch phase {
    case .settled, .counted: return []
    case .tapped: return [.click]
    case .undecided(let again, _): return again ? [.click, .press] : [.press]
    }
  }
}

/// Tells which taps follow one another when the finger clicks right where it is. The time matches the
/// trackpad, while the distance matches direct touch on HarmonyOS.
public struct RemoteDesktopTapRow: Sendable {
  public typealias Point = RemoteDesktopViewport.Point

  private var first: Point?
  private var lastTime: TimeInterval?

  public init() {}

  /// Whether a finger that comes down there follows the current row of taps.
  public func isFollowed(at point: Point, time: TimeInterval) -> Bool {
    guard let first, let lastTime else { return false }
    return time - lastTime < RemoteDesktopTrackpadTouch.doubleTapTime
      && hypot(point.x - first.x, point.y - first.y) <= 36
  }

  /// Takes a tap that came down and lifted there, and tells whether it follows the current row.
  public mutating func tap(down: Point, at downTime: TimeInterval, up: Point, at upTime: TimeInterval) -> Bool {
    let follows = isFollowed(at: down, time: downTime)
    if !follows { first = up }
    lastTime = upTime
    return follows
  }

  public mutating func end() {
    first = nil
    lastTime = nil
  }
}
