import Foundation

/// Converts timestamps in seconds (`UITouch.timestamp` / `CADisplayLink.timestamp`) to
/// milliseconds for the shared two-finger gesture constants.
private func milliseconds(_ seconds: TimeInterval) -> Double {
  seconds * 1000.0
}

/// How many wheel units a page scrolls for each point the fingers go, so that it stays under them.
/// `shownWidth` is how wide the picture of the screen is on this device, with its zoom. A unit is
/// a point of the desktop on a Mac; elsewhere 40 units are a notch of a mouse wheel, about 100
/// pixels.
public func desktopScrollScale(
  screenWidth: Double,
  shownWidth: Double,
  isMac: Bool
) -> Double {
  guard shownWidth.isFinite, shownWidth >= 1 else { return 0 }
  let width =
    screenWidth.isFinite && screenWidth >= 100 && screenWidth <= 32_768
    ? screenWidth : RemoteDesktopTwoFingers.usualScreen
  return width / shownWidth * (isMac ? 1.0 : 0.4)
}

/// Convenience overload reading the computer-reported logical width from a display descriptor.
/// Falls back to 1920 when the display is absent or reports an invalid width or scale factor.
public func desktopScrollScale(
  display: RemoteDesktopDisplay?,
  shownWidth: Double,
  isMac: Bool
) -> Double {
  let width: Double
  if let display, display.width > 0, display.scaleFactor > 0, display.scaleFactor.isFinite {
    width = Double(display.width) / display.scaleFactor
  } else {
    width = 0
  }
  return desktopScrollScale(screenWidth: width, shownWidth: shownWidth, isMac: isMac)
}

/// Tells two fingers that slide from two that pinch. Distances are in view points and times are
/// in seconds (`UITouch.timestamp`). Nothing here has a clock of its own.
public struct RemoteDesktopTwoFingers: Sendable {
  public typealias Point = RemoteDesktopViewport.Point

  public enum Kind: Hashable, Sendable {
    case slide
    case pinch
  }

  public struct Step: Hashable, Sendable {
    /// Where the middle of the fingers was before this step.
    public var from: Point
    /// How far the middle moved in this step, in points.
    public var dx: Double
    public var dy: Double
    /// How many times as far apart the fingers are now (`to.span / from.span`).
    public var factor: Double

    public init(from: Point, dx: Double, dy: Double, factor: Double) {
      self.from = from
      self.dx = dx
      self.dy = dy
      self.factor = factor
    }
  }

  /// Two fingers that slide never keep quite the same distance, and two that pinch never stay in
  /// one place. Once they go further than this, whichever they did more of is what they do.
  public static let clearDistance = 10.0
  /// How long a first finger waits for a second one to join before acting on its own, in seconds.
  public static let joinWindow: TimeInterval = 0.1
  /// For a computer that does not say how wide its screen is.
  public static let usualScreen = 1920.0
  /// The speed of the fingers is their average over at least this long (ms), or late touches look fast.
  static let speedTime = 60.0
  /// Moves wait for the next frame and a lift does not, so lifting this soon (ms) after a move is not resting.
  static let frame = 16.0

  private struct Pair: Sendable {
    var x: Double
    var y: Double
    var span: Double

    init(_ a: Point, _ b: Point) {
      self.x = (a.x + b.x) / 2
      self.y = (a.y + b.y) / 2
      self.span = max(1, hypot(a.x - b.x, a.y - b.y))
    }

    init(x: Double, y: Double, span: Double) {
      self.x = x
      self.y = y
      self.span = max(1, span)
    }
  }

  private struct Spot: Sendable {
    var x: Double
    var y: Double
    var time: Double
  }

  /// What the fingers do, once that is clear. Stays the same until `reset()`.
  public private(set) var kind: Kind?
  private var landed = Pair(x: 0, y: 0, span: 1)
  private var last = Pair(x: 0, y: 0, span: 1)
  /// Where the middle of the fingers was, from `speedTime` ago on (timestamps in ms).
  private var way: [Spot] = []

  public init() {}

  public mutating func reset() {
    kind = nil
    way = []
  }

  /// One of the fingers came or went, so that the middle is somewhere else now. Keeps `kind`.
  public mutating func land(_ a: Point, _ b: Point, at time: TimeInterval) {
    guard Self.isFinite(a), Self.isFinite(b), time.isFinite else { return }
    let ms = milliseconds(time)
    let pair = Pair(a, b)
    landed = pair
    last = pair
    way = [Spot(x: pair.x, y: pair.y, time: ms)]
  }

  /// Returns `nil` until it is clear what the fingers do. The first step counts from where that
  /// became clear, so that neither the page nor the picture jumps.
  public mutating func move(_ a: Point, _ b: Point, at time: TimeInterval) -> Step? {
    guard Self.isFinite(a), Self.isFinite(b), time.isFinite else { return nil }
    let ms = milliseconds(time)
    var from = last
    let to = Pair(a, b)
    last = to
    way.append(Spot(x: to.x, y: to.y, time: ms))
    trim(at: ms)
    if kind == nil {
      let slid = slid(to)
      let spread = spread(to)
      let far = max(slid, spread)
      if far <= Self.clearDistance || slid == spread { return nil }
      kind = slid > spread ? .slide : .pinch
      let before = max(self.slid(from), self.spread(from))
      let part = before < Self.clearDistance && far > before ? (Self.clearDistance - before) / (far - before) : 0
      from = Pair(
        x: from.x + (to.x - from.x) * part,
        y: from.y + (to.y - from.y) * part,
        span: from.span + (to.span - from.span) * part
      )
    }
    return Step(
      from: Point(x: from.x, y: from.y),
      dx: to.x - from.x,
      dy: to.y - from.y,
      factor: to.span / from.span
    )
  }

  /// One of the two lifts. Returns how fast they went, in points per millisecond. Touches only
  /// tell of a finger that moves, so without one the fingers rest.
  public mutating func lift(at time: TimeInterval) -> Point {
    guard time.isFinite else {
      way = []
      return Point(x: 0, y: 0)
    }
    let ms = milliseconds(time)
    trim(at: ms)
    let samples = way
    way = []
    guard samples.count >= 2, let first = samples.first, let last = samples.last else {
      return Point(x: 0, y: 0)
    }
    let took = max(last.time, ms - Self.frame) - first.time
    guard took > 0 else { return Point(x: 0, y: 0) }
    return Point(x: (last.x - first.x) / took, y: (last.y - first.y) / took)
  }

  private func slid(_ pair: Pair) -> Double {
    hypot(pair.x - landed.x, pair.y - landed.y)
  }

  private func spread(_ pair: Pair) -> Double {
    abs(pair.span - landed.span)
  }

  private mutating func trim(at ms: Double) {
    while way.count > 1, ms - way[1].time >= Self.speedTime {
      way.removeFirst()
    }
  }

  private static func isFinite(_ point: Point) -> Bool {
    point.x.isFinite && point.y.isFinite
  }
}

/// What a page scrolls by, first with the fingers and then on its own.
/// Has no clock of its own; timestamps are in seconds and release speeds in points per millisecond.
public struct RemoteDesktopScroll: Sendable {
  public typealias Point = RemoteDesktopViewport.Point

  /// System lists slow down by this much per millisecond (friction 0.75 * 4.2 / 1000).
  public static let friction = 4.2 * 0.75 / 1000.0
  /// Fastest release speed in points per millisecond.
  public static let fastest = 9.0
  /// Slower than this (pt/ms), a page has all but stopped.
  public static let slowest = 0.015
  /// A computer takes no longer step than this at once.
  public static let longestStep = 10_000.0

  /// Less than a unit each way, which the computer has not heard of.
  private var rest = Point(x: 0, y: 0)
  /// In points per millisecond, as of `time`.
  private var speed = Point(x: 0, y: 0)
  /// Timestamp of `speed`, in milliseconds.
  private var time = 0.0

  public init() {}

  public var isGliding: Bool { speed.x != 0 || speed.y != 0 }

  /// Stops any active glide and discards accumulated fractional remainder.
  /// Returns whether a glide was active.
  @discardableResult
  public mutating func stop() -> Bool {
    let wasGliding = isGliding
    rest = Point(x: 0, y: 0)
    speed = Point(x: 0, y: 0)
    return wasGliding
  }

  /// Returns whole units, since a computer rounds each step and a slow finger would scroll
  /// nothing. The fractional remainder waits for the next step and keeps sign so reversing takes
  /// it back.
  public mutating func by(x: Double, y: Double) -> Point {
    let dx = x.isFinite ? x : 0
    let dy = y.isFinite ? y : 0
    let sumX = rest.x + dx
    let sumY = rest.y + dy
    let wholeX = sumX.rounded(.towardZero)
    let wholeY = sumY.rounded(.towardZero)
    rest = Point(x: sumX - wholeX, y: sumY - wholeY)
    let outX = wholeX == 0 ? 0 : max(-Self.longestStep, min(Self.longestStep, wholeX))
    let outY = wholeY == 0 ? 0 : max(-Self.longestStep, min(Self.longestStep, wholeY))
    return Point(x: outX, y: outY)
  }

  /// The fingers let go of the page at `speed` (in points per millisecond) at `time` (in seconds).
  public mutating func release(speed: Point, at time: TimeInterval) {
    guard speed.x.isFinite, speed.y.isFinite, time.isFinite else {
      self.speed = Point(x: 0, y: 0)
      return
    }
    self.time = milliseconds(time)
    let magnitude = hypot(speed.x, speed.y)
    guard magnitude > 0 else {
      self.speed = Point(x: 0, y: 0)
      return
    }
    pace(speed, part: min(1.0, Self.fastest / magnitude))
  }

  /// Returns how far the page went on its own since the last time, in points.
  public mutating func glide(at time: TimeInterval) -> Point {
    guard isGliding, time.isFinite else { return Point(x: 0, y: 0) }
    let ms = milliseconds(time)
    let dt = max(0, ms - self.time)
    if ms > self.time { self.time = ms }
    let current = speed
    let left = exp(-Self.friction * dt)
    pace(current, part: left)
    return Point(
      x: current.x * (1 - left) / Self.friction,
      y: current.y * (1 - left) / Self.friction
    )
  }

  private mutating func pace(_ velocity: Point, part: Double) {
    let next = Point(x: velocity.x * part, y: velocity.y * part)
    speed = hypot(next.x, next.y) > Self.slowest ? next : Point(x: 0, y: 0)
  }
}
