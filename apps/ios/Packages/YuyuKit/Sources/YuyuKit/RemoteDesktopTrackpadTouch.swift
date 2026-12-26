import Foundation

/// What a finger on the picture comes down to while it works as a trackpad. A slide only ever moves
/// the pointer, however long the finger rested first, however slow it is and however soon it follows
/// a tap. The left button is held for a drag only when the second tap of two stays in place.
///
/// It hears of one finger at a time, with the times the touches carry, and has no clock of its own:
/// when `deadline` passes without a touch, call `wait(until:)`.
public struct RemoteDesktopTrackpadTouch: Sendable {
  public typealias Point = RemoteDesktopViewport.Point

  public enum Action: Hashable, Sendable {
    case click
    /// Follows the click before it, as the second one of a double click does. Only with `countsClicks`.
    case nextClick
    case doubleClick
    /// The left button goes down where the pointer is, and stays down until `release`.
    case press
    case release
    /// `dt` is how long the step takes at the speed the finger has had of late. The time since the
    /// touch before says little about that, since touches do not come evenly.
    case move(dx: Double, dy: Double, dt: Double)
  }

  /// A finger that is down for longer is no tap.
  static let tapTime: TimeInterval = 0.42
  /// A finger that has come this far slides. This and the next are UIKit's own.
  static let slideDistance = 10.0
  /// How soon after a tap the next one makes it a double tap, and how close to it.
  static let doubleTapTime: TimeInterval = 0.35
  static let doubleTapDistance = 50.0
  /// How long the second tap stays in place to press the button, and how far from where it came down
  /// that place may be, since a finger settles.
  static let holdTime: TimeInterval = 0.15
  static let holdDistance = 6.0
  /// A finger that comes no further is still, but for the way it settles and trembles. One that comes
  /// further within `holdTime` slides slowly.
  static let stillDistance = 1.5
  /// The finger's speed is its average over this long.
  static let speedTime: TimeInterval = 0.06
  /// Touches are only told of a finger that moves, so one that is silent for longer rested.
  static let restTime: TimeInterval = 0.1

  private struct Spot {
    var point: Point
    var time: TimeInterval
  }

  private enum Phase { case up, resting, sliding, dragging }

  /// The computer takes which click in a row one is, so each goes out as the finger lifts. For any
  /// other, a click waits for what follows, which may make it a double click or a drag.
  public let countsClicks: Bool
  private var phase = Phase.up
  /// False when this touch stopped a scroll glide, so lifting it never clicks.
  private var allowsTap = true
  /// The last tap, as long as the next one can follow it.
  private var tap: Spot?
  private var landing = Spot(point: Point(x: 0, y: 0), time: 0)
  /// Where the finger last came to rest.
  private var still = Spot(point: Point(x: 0, y: 0), time: 0)
  /// The finger's way over the last `speedTime`, or since it last rested.
  private var way: [Spot] = []
  /// How far along that way the pointer is.
  private var followed = Point(x: 0, y: 0)

  public init(countsClicks: Bool = false) {
    self.countsClicks = countsClicks
  }

  /// Whether the finger moves the pointer, so that it can no longer turn out to be a tap or one of two.
  public var isFollowing: Bool { phase == .sliding || phase == .dragging }

  /// When to call `wait(until:)`, if there is anything to wait for.
  public var deadline: TimeInterval? {
    guard let tap else { return nil }
    guard phase == .resting else { return tap.time + Self.doubleTapTime }
    return (hasLeftPlace ? landing.time : still.time) + Self.holdTime
  }

  /// Without `allowsTap`, landing stopped a scroll glide so this touch can slide but never taps or drags.
  public mutating func down(at point: Point, time: TimeInterval, allowsTap: Bool = true) -> [Action] {
    var actions = wait(until: time)
    if let tap, !allowsTap || Self.distance(tap.point, point) > Self.doubleTapDistance { actions += click() }
    phase = .resting
    self.allowsTap = allowsTap
    landing = Spot(point: point, time: time)
    still = landing
    way = [landing]
    return actions
  }

  public mutating func move(to point: Point, time: TimeInterval) -> [Action] {
    guard phase != .up else { return [] }
    let actions = wait(until: time)
    add(point, time)
    guard phase == .resting else { return actions + follow() }
    let distance = Self.distance(landing.point, point)
    let age = time - landing.time
    let slides =
      if distance >= Self.slideDistance {
        true
      } else if tap != nil, distance > Self.holdDistance {
        age > Self.holdTime
      } else {
        age > Self.tapTime && distance > Self.stillDistance
      }
    if slides { return actions + slide() }
    if Self.distance(still.point, point) > Self.stillDistance { still = Spot(point: point, time: time) }
    return actions
  }

  public mutating func up(at point: Point, time: TimeInterval) -> [Action] {
    guard phase != .up else { return [] }
    defer { phase = .up }
    add(point, time)
    switch phase {
    case .up: return []
    case .sliding: return follow()
    case .dragging: return follow() + [.release]
    case .resting:
      if Self.distance(landing.point, point) >= Self.slideDistance { return slide() }
      // A finger that only rested asks for nothing, but the tap before it still does.
      if time - landing.time > Self.tapTime { return click() }
      guard allowsTap else { return [] }
      let follows = tap != nil
      tap = follows && !countsClicks ? nil : Spot(point: point, time: time)
      if countsClicks { return [follows ? .nextClick : .click] }
      return follows ? [.doubleClick] : []
    }
  }

  /// Another finger joins this one, or something else takes it away.
  public mutating func cancel() -> [Action] {
    defer { phase = .up }
    return phase == .dragging ? [.release] : click()
  }

  /// Tells that `time` came without another touch.
  public mutating func wait(until time: TimeInterval) -> [Action] {
    guard let deadline, time >= deadline else { return [] }
    guard phase == .resting else { return click() }
    if hasLeftPlace { return slide() }
    tap = nil
    phase = .dragging
    followed = way.last?.point ?? landing.point
    return [.press]
  }

  /// Sends any waiting single click now, before another input acts on the computer.
  public mutating func settle() -> [Action] {
    click()
  }

  private var hasLeftPlace: Bool {
    Self.distance(landing.point, way.last?.point ?? landing.point) > Self.holdDistance
  }

  /// Nothing follows the last tap any more, so the click it waited with goes out.
  private mutating func click() -> [Action] {
    let waited = tap != nil && !countsClicks
    tap = nil
    return waited ? [.click] : []
  }

  /// The pointer follows from where the finger came down, not from where it was found to slide.
  private mutating func slide() -> [Action] {
    let actions = click()
    phase = .sliding
    followed = landing.point
    return actions + follow()
  }

  private mutating func follow() -> [Action] {
    let point = way.last?.point ?? followed
    let distance = Self.distance(followed, point)
    guard distance > 0 else { return [] }
    let step = Action.move(dx: point.x - followed.x, dy: point.y - followed.y, dt: min(1, distance / speed))
    followed = point
    return [step]
  }

  private mutating func add(_ point: Point, _ time: TimeInterval) {
    way.append(Spot(point: point, time: time))
    while way.count > 2, time - way[1].time >= Self.speedTime || way[1].time - way[0].time > Self.restTime {
      way.removeFirst()
    }
  }

  /// In points a second.
  private var speed: Double {
    guard let first = way.first, let last = way.last, last.time > first.time else { return 0 }
    let length = zip(way, way.dropFirst()).reduce(0) { $0 + Self.distance($1.0.point, $1.1.point) }
    return length / (last.time - first.time)
  }

  private static func distance(_ a: Point, _ b: Point) -> Double { hypot(a.x - b.x, a.y - b.y) }
}
