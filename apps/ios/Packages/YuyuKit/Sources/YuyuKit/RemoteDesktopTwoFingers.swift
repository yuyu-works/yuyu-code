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

/// Coordinates single-finger and two-finger touch gestures on the remote desktop canvas without
/// UIKit or a wall clock. Feeds `RemoteDesktopTrackpadTouch`, `RemoteDesktopTapRow`,
/// `RemoteDesktopTwoFingers`, and `RemoteDesktopScroll` with touch timestamps in seconds.
public struct RemoteDesktopCanvasTouch: Sendable {
  public typealias Point = RemoteDesktopViewport.Point

  /// Input source of a touch. Only direct finger touches wait for a second finger to join.
  public enum TouchKind: Hashable, Sendable {
    case finger
    case indirectPointer
    case pencil
    case other

    /// Whether a second finger may still join within `RemoteDesktopTwoFingers.joinWindow`.
    public var waitsForSecondFinger: Bool { self == .finger }
  }

  /// Mouse button state attached to a touch event (none for direct finger or pencil touches).
  public enum PointerButtons: Hashable, Sendable {
    case none
    case primary
    case nonPrimary

    /// Direct/pencil touches and primary mouse clicks are accepted; secondary or auxiliary mouse
    /// button presses are ignored rather than converted into left clicks.
    public var isAccepted: Bool { self != .nonPrimary }
  }

  /// One active touch on the canvas, identified by an opaque per-touch token.
  public struct Finger: Hashable, Sendable {
    public var id: Int
    public var point: Point
    public var kind: TouchKind

    public init(id: Int, point: Point, kind: TouchKind = .finger) {
      self.id = id
      self.point = point
      self.kind = kind
    }
  }

  /// Snapshot of canvas and stream state needed to interpret touches.
  public struct Context: Equatable, Sendable {
    public var isTrackpad: Bool
    public var canControl: Bool
    public var countsClicks: Bool
    public var holdsMouseKey: Bool
    public var isMac: Bool
    /// Logical width reported by the active display (0 when unreported).
    public var screenWidth: Double
    /// Rendered picture geometry for hit-testing and coordinate mapping.
    public var viewport: RemoteDesktopViewport
    public var videoSize: RemoteDesktopViewport.Size
    public var containerSize: RemoteDesktopViewport.Size
    /// Vertical lift applied to `stage` while the on-screen keyboard is open.
    public var lift: Double
    /// The desktop hotspot shown when a trackpad tap lifts.
    public var cursor: Point?

    public init(
      isTrackpad: Bool = true,
      canControl: Bool = false,
      countsClicks: Bool = false,
      holdsMouseKey: Bool = false,
      isMac: Bool = true,
      screenWidth: Double = 0,
      viewport: RemoteDesktopViewport = RemoteDesktopViewport(),
      videoSize: RemoteDesktopViewport.Size = .init(width: 1920, height: 1080),
      containerSize: RemoteDesktopViewport.Size = .init(width: 400, height: 400),
      lift: Double = 0,
      cursor: Point? = nil
    ) {
      self.isTrackpad = isTrackpad
      self.canControl = canControl
      self.countsClicks = countsClicks
      self.holdsMouseKey = holdsMouseKey
      self.isMac = isMac
      self.screenWidth = screenWidth
      self.viewport = viewport
      self.videoSize = videoSize
      self.containerSize = containerSize
      self.lift = lift
      self.cursor = cursor
    }
  }

  public enum Action: Hashable, Sendable {
    case trackpad([RemoteDesktopTrackpadTouch.Action])
    case trackpadEnd
    /// Already normalized at lift, even when sent after the double-tap window.
    case directClick(point: Point, order: RemoteDesktopMouseButtons.Order)
    /// A completed tap already mapped to normalized desktop coordinates.
    case desktopClick(point: Point)
    case directDoubleClick(point: Point)
    case directRightClick(point: Point, isLongPress: Bool)
    case directDragDown(point: Point, order: RemoteDesktopMouseButtons.Order)
    case directDragMove(point: Point)
    case directDragUp(point: Point?)
    case steerBegin
    case steerMove(dx: Double, dy: Double, dt: Double)
    case steerEnd
    case trackpadRightClick
    case trackpadWheel(dx: Double, dy: Double)
    case directWheel(dx: Double, dy: Double, at: Point)
    case pinch(anchor: Point, factor: Double, dx: Double, dy: Double)
    case panViewport(dx: Double, dy: Double)
  }

  private struct FingerPair: Equatable, Sendable {
    var first: Int
    var second: Int
  }

  private struct PendingTap: Sendable {
    let point: Point  // Local distance decides whether the next tap belongs to this one.
    let target: Point
    let time: TimeInterval
  }

  /// How far beside the picture a finger still counts as on its edge.
  public static let edgeSlack = 12.0
  /// How long a single finger rests in direct touch before triggering a right click.
  public static let longPressTime: TimeInterval = 0.42
  /// Maximum duration for a two-finger tap right click.
  public static let twoFingerTapTime: TimeInterval = 0.35
  /// Maximum distance between two direct taps to count as a double tap when the host does not count clicks.
  public static let directDoubleTapDistance = 50.0

  private var trackpad = RemoteDesktopTrackpadTouch()
  private var tapRow = RemoteDesktopTapRow()
  private var twoFingers = RemoteDesktopTwoFingers()
  private var scroll = RemoteDesktopScroll()
  private var countsClicks = false

  private var fingers: [Finger] = []
  private var maxFingerCount = 0
  private var firstDownPoint = Point(x: 0, y: 0)
  private var firstDownTime: TimeInterval = 0
  private var lastSinglePoint = Point(x: 0, y: 0)
  private var lastSingleTime: TimeInterval = 0
  private var caughtGlide = false
  private var usesTrackpadForTouch = false

  private var waitsForSecondFinger = false
  private var earlyTrackpadActions: [RemoteDesktopTrackpadTouch.Action] = []
  private var pendingDirectDrag = false

  private var isDirectDragging = false
  private var isDirectLongPressed = false
  private var directSlid = false
  /// True when a direct-mode finger landed while an on-screen mouse key was held, locking this
  /// touch to pointer steering even if the key is released before 10 pt or before lift.
  private var landedForSteering = false
  private var isSteering = false
  private var isViewOnlyPanning = false
  private var longPressDeadline: TimeInterval?
  private var pendingDirectTap: PendingTap?
  private var pendingTrackpadTarget: Point?

  private var enteredMultiTouch = false
  private var singleFingerActed = false
  private var activePair: FingerPair?
  private var twoFingerStartTime: TimeInterval = 0
  private var twoFingerOrigin = Point(x: 0, y: 0)
  private var scrollAnchor: Point?

  private var glideAnchor: Point?
  private var glideIsTrackpad = true
  private var glideCanScroll = false

  public init(countsClicks: Bool = false) {
    self.countsClicks = countsClicks
    self.trackpad = RemoteDesktopTrackpadTouch(countsClicks: countsClicks)
  }

  public var isGliding: Bool { scroll.isGliding }
  public var hasActiveFingers: Bool { !fingers.isEmpty }
  public var hasPendingClick: Bool {
    !countsClicks && (pendingDirectTap != nil || trackpad.deadline != nil)
  }
  public var isInMultiTouch: Bool { enteredMultiTouch }
  public var isTrackpadFollowing: Bool { trackpad.isFollowing && earlyTrackpadActions.isEmpty }
  public var isActivelyRecognizing: Bool {
    !fingers.isEmpty
      && (enteredMultiTouch || isTrackpadFollowing || isDirectDragging || isSteering || isViewOnlyPanning
        || isDirectLongPressed)
  }

  /// Whether a display-link tick is currently needed for glide, join window, tap settle, or long press.
  public var needsClock: Bool {
    scroll.isGliding
      || (waitsForSecondFinger && (!earlyTrackpadActions.isEmpty || pendingDirectDrag))
      || trackpad.deadline != nil
      || longPressDeadline != nil
      || (pendingDirectTap != nil && fingers.isEmpty)
  }

  /// Immediately stops any active scroll glide and discards fractional wheel remainder.
  /// Returns whether a glide was active.
  @discardableResult
  public mutating func stopGlide() -> Bool {
    glideAnchor = nil
    glideCanScroll = false
    return scroll.stop()
  }

  /// Flushes any buffered trackpad motion or waiting single tap before an external button or key acts.
  /// Leaves a pending direct drag untouched so pressing an on-screen mouse key still turns it into steering.
  public mutating func settleTap(in context: Context) -> [Action] {
    trackingFollowing {
      $0.performSettleTap(in: context)
    }
  }

  private mutating func performSettleTap(in context: Context) -> [Action] {
    tapRow.end()
    var out: [Action] = []
    if !earlyTrackpadActions.isEmpty {
      waitsForSecondFinger = false
      let buffered = earlyTrackpadActions
      earlyTrackpadActions = []
      out.append(.trackpad(buffered))
    }
    let settled = trackpad.settle()
    if !settled.isEmpty, context.canControl, !context.holdsMouseKey {
      out.append(.trackpad(settled))
    }
    if let pending = pendingDirectTap {
      pendingDirectTap = nil
      if context.canControl, !context.holdsMouseKey {
        out.append(.directClick(point: pending.target, order: .first))
      }
    }
    return out
  }

  /// A different device takes over. Keep a completed tap, discard buffered motion and long
  /// presses, and balance only drags that actually started.
  public mutating func handOff(in context: Context) -> [Action] {
    tapRow.end()
    guard hasActiveFingers || needsClock else { return [] }
    var out: [Action] = []
    if context.canControl && !context.holdsMouseKey {
      if let point = pendingDirectTap?.target {
        out.append(.desktopClick(point: point))
      } else if trackpad.settle().contains(.click) || earlyTrackpadActions.contains(.click) {
        if let point = pendingTrackpadTarget {
          out.append(.desktopClick(point: point))
        } else {
          out.append(.trackpad([.click]))
        }
      }
    }
    out += trackingFollowing { $0.resetGestures(controlChanged: !context.canControl, countsClicks: context.countsClicks) }
    return out
  }

  /// A touch that began while waiting for a picture must never become a remote drag or tap.
  public static func controlChanged(from previous: Bool, to current: Bool) -> Bool {
    previous != current
  }

  /// Resets gesture state on mode, control, click-counting, or display changes.
  public mutating func handleEnvironmentChange(
    modeChanged: Bool,
    countsChanged: Bool,
    controlChanged: Bool,
    displayChanged: Bool,
    countsClicks: Bool
  ) -> [Action] {
    guard modeChanged || countsChanged || controlChanged || displayChanged else { return [] }
    return trackingFollowing { $0.resetGestures(controlChanged: controlChanged, countsClicks: countsClicks) }
  }

  private mutating func resetGestures(controlChanged: Bool, countsClicks: Bool) -> [Action] {
    stopGlide()
    self.countsClicks = countsClicks
    tapRow.end()
    pendingDirectTap = nil
    pendingTrackpadTarget = nil
    longPressDeadline = nil
    waitsForSecondFinger = false
    earlyTrackpadActions = []
    pendingDirectDrag = false

    var out: [Action] = []
    if isSteering {
      isSteering = false
      out.append(.steerEnd)
    }
    if isDirectDragging {
      isDirectDragging = false
      if !controlChanged {
        out.append(.directDragUp(point: nil))
      }
    }
    if trackpad.isFollowing {
      let cancelled = trackpad.cancel()
      if !cancelled.isEmpty, !controlChanged {
        out.append(.trackpad(cancelled))
      }
    }
    trackpad = RemoteDesktopTrackpadTouch(countsClicks: countsClicks)
    resetActiveFingerSession()
    return out
  }

  public mutating func touchesBegan(
    _ added: [Finger],
    existing: [Finger] = [],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    trackingFollowing {
      $0.performTouchesBegan(added, existing: existing, at: time, in: context)
    }
  }

  private mutating func performTouchesBegan(
    _ added: [Finger],
    existing: [Finger],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    guard !added.isEmpty else { return [] }
    syncCountsClicks(context.countsClicks)
    updateFingerPositions(existing)

    let previousCount = fingers.count
    for finger in added where !fingers.contains(where: { $0.id == finger.id }) {
      fingers.append(finger)
    }
    maxFingerCount = max(maxFingerCount, fingers.count)

    if previousCount == 0 {
      let stoppedGlide = stopGlide()
      caughtGlide = stoppedGlide
      enteredMultiTouch = false
      singleFingerActed = false
      activePair = nil
      scrollAnchor = nil
      isDirectDragging = false
      isDirectLongPressed = false
      directSlid = false
      landedForSteering = false
      isSteering = false
      isViewOnlyPanning = false
      pendingDirectDrag = false
      earlyTrackpadActions = []
      longPressDeadline = nil
      usesTrackpadForTouch = context.canControl && context.isTrackpad
      firstDownTime = time

      if caughtGlide {
        tapRow.end()
        pendingDirectTap = nil
      }

      if fingers.count == 1 {
        let first = fingers[0]
        firstDownPoint = first.point
        lastSinglePoint = first.point
        lastSingleTime = time
        landedForSteering = !usesTrackpadForTouch && context.canControl && context.holdsMouseKey
        waitsForSecondFinger = context.canControl && !context.holdsMouseKey && first.kind.waitsForSecondFinger

        if usesTrackpadForTouch {
          let actions = trackpad.down(at: first.point, time: time, allowsTap: !caughtGlide)
          return actions.isEmpty ? [] : [.trackpad(actions)]
        }

        var out: [Action] = []
        if let pending = pendingDirectTap {
          let expired = time - pending.time >= RemoteDesktopTrackpadTouch.doubleTapTime
          let tooFar = Self.distance(first.point, pending.point) > Self.directDoubleTapDistance
          if expired || tooFar {
            pendingDirectTap = nil
            if context.canControl, !context.holdsMouseKey {
              out.append(.directClick(point: pending.target, order: .first))
            }
          }
        }
        if context.canControl, !context.holdsMouseKey, !caughtGlide {
          longPressDeadline = time + Self.longPressTime
        }
        return out
      }

      // Two or more fingers landed together on the same frame.
      return enterMultiTouch(at: time, in: context)
    }

    if fingers.count >= 2 {
      if !enteredMultiTouch {
        return enterMultiTouch(at: time, in: context)
      }
      stopGlide()
      let pair = FingerPair(first: fingers[0].id, second: fingers[1].id)
      if activePair != pair {
        activePair = pair
        twoFingers.land(fingers[0].point, fingers[1].point, at: time)
      }
    }
    return []
  }

  public mutating func touchesMoved(
    _ moved: [Finger],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    trackingFollowing {
      $0.performTouchesMoved(moved, at: time, in: context)
    }
  }

  private mutating func performTouchesMoved(
    _ moved: [Finger],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    guard !moved.isEmpty else { return [] }
    updateFingerPositions(moved)

    if fingers.count >= 2 {
      guard enteredMultiTouch else { return [] }
      let a = fingers[0]
      let b = fingers[1]
      let pair = FingerPair(first: a.id, second: b.id)
      if activePair != pair {
        activePair = pair
        twoFingers.land(a.point, b.point, at: time)
        return []
      }
      guard let step = twoFingers.move(a.point, b.point, at: time) else { return [] }
      switch twoFingers.kind {
      case .pinch:
        return [.pinch(anchor: step.from, factor: step.factor, dx: step.dx, dy: step.dy)]
      case .slide:
        if !context.canControl {
          return [.panViewport(dx: step.dx, dy: step.dy)]
        }
        return scrollBy(dx: step.dx, dy: step.dy, isTrackpad: context.isTrackpad, anchor: scrollAnchor, in: context)
      case nil:
        return []
      }
    }

    guard fingers.count == 1, !enteredMultiTouch else { return [] }
    let current = fingers[0].point
    var out: [Action] = []

    if waitsForSecondFinger, time - firstDownTime >= RemoteDesktopTwoFingers.joinWindow {
      out += flushEarly(in: context)
    }

    if usesTrackpadForTouch {
      let actions = trackpad.move(to: current, time: time)
      lastSinglePoint = current
      lastSingleTime = time
      if waitsForSecondFinger {
        if !actions.isEmpty { earlyTrackpadActions += actions }
      } else if !actions.isEmpty {
        out.append(.trackpad(actions))
      }
      return out
    }

    if !context.canControl {
      let dx = current.x - lastSinglePoint.x
      let dy = current.y - lastSinglePoint.y
      lastSinglePoint = current
      lastSingleTime = time
      if !isViewOnlyPanning {
        if Self.distance(current, firstDownPoint) >= RemoteDesktopTrackpadTouch.slideDistance {
          isViewOnlyPanning = true
          if context.viewport.scale > 1.0 {
            out.append(.panViewport(dx: current.x - firstDownPoint.x, dy: current.y - firstDownPoint.y))
          }
        }
      } else if context.viewport.scale > 1.0, dx != 0 || dy != 0 {
        out.append(.panViewport(dx: dx, dy: dy))
      }
      return out
    }

    if isDirectLongPressed {
      lastSinglePoint = current
      lastSingleTime = time
      return out
    }

    let inDirectDragPath = directSlid || pendingDirectDrag || isDirectDragging
    if !inDirectDragPath && (landedForSteering || isSteering || context.holdsMouseKey) {
      waitsForSecondFinger = false
      longPressDeadline = nil
      let dt = max(0.004, time - lastSingleTime)
      if !isSteering {
        if Self.distance(current, firstDownPoint) >= RemoteDesktopTrackpadTouch.slideDistance {
          isSteering = true
          out.append(.steerBegin)
          out.append(
            .steerMove(
              dx: current.x - firstDownPoint.x,
              dy: current.y - firstDownPoint.y,
              dt: max(0.004, time - firstDownTime)
            )
          )
        }
      } else {
        let dx = current.x - lastSinglePoint.x
        let dy = current.y - lastSinglePoint.y
        if dx != 0 || dy != 0 {
          out.append(.steerMove(dx: dx, dy: dy, dt: dt))
        }
      }
      lastSinglePoint = current
      lastSingleTime = time
      return out
    }

    lastSinglePoint = current
    lastSingleTime = time
    if !directSlid {
      if Self.distance(current, firstDownPoint) >= RemoteDesktopTrackpadTouch.slideDistance {
        directSlid = true
        longPressDeadline = nil
        if waitsForSecondFinger {
          pendingDirectDrag = true
        } else {
          out += beginDirectDrag(to: current, in: context)
        }
      }
      return out
    }
    if pendingDirectDrag {
      return out
    }
    if isDirectDragging, let norm = normalizedPoint(for: current, in: context) {
      out.append(.directDragMove(point: norm))
    }
    return out
  }

  public mutating func touchesEnded(
    _ ended: [Finger],
    remaining: [Finger] = [],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    trackingFollowing {
      $0.performTouchesEnded(ended, remaining: remaining, at: time, in: context)
    }
  }

  private mutating func performTouchesEnded(
    _ ended: [Finger],
    remaining: [Finger],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    guard !ended.isEmpty else { return [] }
    let hadPair = activePair != nil
    let wasSingle = fingers.count == 1 && !enteredMultiTouch

    updateFingerPositions(ended)
    updateFingerPositions(remaining)
    let endedIds = Set(ended.map(\.id))
    fingers.removeAll { endedIds.contains($0.id) }

    // Glide starts as soon as the first of the two sliding fingers lifts.
    if hadPair, fingers.count < 2 {
      activePair = nil
      if context.canControl, twoFingers.kind == .slide, context.isTrackpad || scrollAnchor != nil {
        let speed = twoFingers.lift(at: time)
        if speed.x != 0 || speed.y != 0 {
          scroll.release(speed: speed, at: time)
          glideAnchor = scrollAnchor
          glideIsTrackpad = context.isTrackpad
          glideCanScroll = true
        }
      }
    }

    if fingers.count >= 2 {
      let pair = FingerPair(first: fingers[0].id, second: fingers[1].id)
      if activePair != pair {
        activePair = pair
        twoFingers.land(fingers[0].point, fingers[1].point, at: time)
      }
      return []
    }

    if fingers.count == 1 {
      // Wait for the remaining finger of a multi-touch gesture to lift cleanly.
      return []
    }

    // All fingers lifted.
    var out: [Action] = []
    if enteredMultiTouch {
      let quick = time - twoFingerStartTime <= Self.twoFingerTapTime
      if context.canControl, !context.holdsMouseKey, !caughtGlide, !singleFingerActed,
        maxFingerCount == 2, twoFingers.kind == nil, quick
      {
        if context.isTrackpad {
          out.append(.trackpadRightClick)
        } else if scrollAnchor != nil {
          out.append(.directRightClick(point: twoFingerOrigin, isLongPress: false))
        }
      }
      resetActiveFingerSession()
      return out
    }

    guard wasSingle else {
      resetActiveFingerSession()
      return out
    }

    let liftPoint = ended.last?.point ?? lastSinglePoint
    lastSinglePoint = liftPoint
    lastSingleTime = time
    longPressDeadline = nil

    if usesTrackpadForTouch {
      if waitsForSecondFinger { out += flushEarly(in: context) }
      let actions = trackpad.up(at: liftPoint, time: time)
      pendingTrackpadTarget = !countsClicks && trackpad.deadline != nil ? context.cursor : nil
      if !actions.isEmpty { out.append(.trackpad(actions)) }
      resetActiveFingerSession()
      return out
    }

    if pendingDirectDrag {
      out += flushEarly(in: context)
    } else if !directSlid, !isDirectLongPressed, !landedForSteering, !isSteering, !isViewOnlyPanning,
      context.canControl, !context.holdsMouseKey,
      Self.distance(liftPoint, firstDownPoint) >= RemoteDesktopTrackpadTouch.slideDistance
    {
      directSlid = true
      waitsForSecondFinger = false
      out += beginDirectDrag(to: liftPoint, in: context)
    }
    waitsForSecondFinger = false

    let endedSteering = isSteering
    if isSteering {
      isSteering = false
      out.append(.steerEnd)
    }
    let endedDirectDrag = isDirectDragging
    if isDirectDragging {
      isDirectDragging = false
      out.append(.directDragUp(point: normalizedPoint(for: liftPoint, in: context)))
    }
    if isViewOnlyPanning {
      isViewOnlyPanning = false
    } else if !endedSteering, !landedForSteering, !endedDirectDrag, !isDirectLongPressed, !directSlid, !caughtGlide,
      context.canControl, !context.holdsMouseKey,
      time - firstDownTime <= RemoteDesktopTrackpadTouch.tapTime,
      let target = picturePoint(at: liftPoint, in: context)
    {
      if countsClicks {
        let follows = tapRow.tap(down: firstDownPoint, at: firstDownTime, up: liftPoint, at: time)
        out.append(.directClick(point: target, order: follows ? .next : .first))
      } else if let pending = pendingDirectTap,
        firstDownTime - pending.time < RemoteDesktopTrackpadTouch.doubleTapTime,
        Self.distance(liftPoint, pending.point) <= Self.directDoubleTapDistance
      {
        pendingDirectTap = nil
        out.append(.directDoubleClick(point: liftPoint))
      } else {
        if let pending = pendingDirectTap {
          out.append(.directClick(point: pending.target, order: .first))
        }
        pendingDirectTap = PendingTap(point: liftPoint, target: target, time: time)
      }
    } else if let pending = pendingDirectTap {
      pendingDirectTap = nil
      if context.canControl, !context.holdsMouseKey {
        out.append(.directClick(point: pending.target, order: .first))
      }
    }

    resetActiveFingerSession()
    return out
  }

  public mutating func touchesCancelled(
    _ cancelled: [Finger],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    trackingFollowing {
      $0.performTouchesCancelled(cancelled, at: time, in: context)
    }
  }

  private mutating func performTouchesCancelled(
    _ cancelled: [Finger],
    at time: TimeInterval,
    in context: Context
  ) -> [Action] {
    guard !cancelled.isEmpty else { return [] }
    let cancelledIds = Set(cancelled.map(\.id))
    fingers.removeAll { cancelledIds.contains($0.id) }
    guard fingers.isEmpty else { return [] }

    var out: [Action] = []
    waitsForSecondFinger = false
    earlyTrackpadActions = []
    pendingDirectDrag = false
    longPressDeadline = nil
    if usesTrackpadForTouch {
      let actions = trackpad.cancel()
      if !actions.isEmpty { out.append(.trackpad(actions)) }
    }
    if isSteering {
      isSteering = false
      out.append(.steerEnd)
    }
    if isDirectDragging {
      isDirectDragging = false
      out.append(.directDragUp(point: nil))
    }
    if let pending = pendingDirectTap {
      pendingDirectTap = nil
      if context.canControl, !context.holdsMouseKey {
        out.append(.directClick(point: pending.target, order: .first))
      }
    }
    resetActiveFingerSession()
    return out
  }

  /// Advances time-driven actions (join window expiry, trackpad timers, direct long press,
  /// direct single-tap settle, and inertial scroll glide).
  public mutating func tick(at time: TimeInterval, in context: Context) -> [Action] {
    trackingFollowing {
      $0.performTick(at: time, in: context)
    }
  }

  private mutating func performTick(at time: TimeInterval, in context: Context) -> [Action] {
    guard time.isFinite else { return [] }
    var out: [Action] = []

    if waitsForSecondFinger, time - firstDownTime >= RemoteDesktopTwoFingers.joinWindow {
      out += flushEarly(in: context)
    }

    if let deadline = trackpad.deadline, time >= deadline {
      let actions = trackpad.wait(until: time)
      if !actions.isEmpty { out.append(.trackpad(actions)) }
    }

    if let deadline = longPressDeadline, time >= deadline {
      longPressDeadline = nil
      if !enteredMultiTouch, !directSlid, !caughtGlide, context.canControl, !context.holdsMouseKey,
        fingers.count == 1
      {
        if let pending = pendingDirectTap {
          pendingDirectTap = nil
          out.append(.directClick(point: pending.target, order: .first))
        }
        isDirectLongPressed = true
        out.append(.directRightClick(point: firstDownPoint, isLongPress: true))
      }
    }

    if fingers.isEmpty, let pending = pendingDirectTap,
      time >= pending.time + RemoteDesktopTrackpadTouch.doubleTapTime
    {
      pendingDirectTap = nil
      if context.canControl, !context.holdsMouseKey {
        out.append(.directClick(point: pending.target, order: .first))
      }
    }

    if scroll.isGliding {
      if !context.canControl || !glideCanScroll {
        stopGlide()
      } else {
        let step = scroll.glide(at: time)
        if step.x != 0 || step.y != 0 {
          out += scrollBy(dx: step.x, dy: step.y, isTrackpad: glideIsTrackpad, anchor: glideAnchor, in: context)
        }
        if !scroll.isGliding {
          glideAnchor = nil
          glideCanScroll = false
        }
      }
    }

    return out
  }

  // MARK: - Private Helpers

  /// Emits `.trackpadEnd` after the step's actions whenever `isTrackpadFollowing` turns from true
  /// to false, so the canvas always ends its cursor-sync interaction even on a stationary lift.
  private mutating func trackingFollowing(_ step: (inout Self) -> [Action]) -> [Action] {
    let wasFollowing = isTrackpadFollowing
    var out = step(&self)
    if wasFollowing && !isTrackpadFollowing {
      out.append(.trackpadEnd)
    }
    return out
  }

  private mutating func syncCountsClicks(_ next: Bool) {
    guard countsClicks != next else { return }
    countsClicks = next
    trackpad = RemoteDesktopTrackpadTouch(countsClicks: next)
    tapRow.end()
    pendingDirectTap = nil
  }

  private mutating func updateFingerPositions(_ updates: [Finger]) {
    for update in updates {
      if let index = fingers.firstIndex(where: { $0.id == update.id }) {
        fingers[index].point = update.point
      }
    }
  }

  private mutating func resetActiveFingerSession() {
    fingers = []
    maxFingerCount = 0
    enteredMultiTouch = false
    singleFingerActed = false
    activePair = nil
    scrollAnchor = nil
    twoFingers.reset()
    caughtGlide = false
    waitsForSecondFinger = false
    earlyTrackpadActions = []
    pendingDirectDrag = false
    isDirectDragging = false
    isDirectLongPressed = false
    directSlid = false
    landedForSteering = false
    isSteering = false
    isViewOnlyPanning = false
    longPressDeadline = nil
  }

  private mutating func enterMultiTouch(at time: TimeInterval, in context: Context) -> [Action] {
    var out: [Action] = []
    singleFingerActed =
      isDirectDragging || isDirectLongPressed || directSlid || landedForSteering || trackpad.isFollowing
      || !earlyTrackpadActions.isEmpty || pendingDirectDrag || isSteering || isViewOnlyPanning
    landedForSteering = false

    waitsForSecondFinger = false
    longPressDeadline = nil
    pendingDirectDrag = false
    directSlid = false
    isViewOnlyPanning = false
    tapRow.end()

    if let pending = pendingDirectTap {
      pendingDirectTap = nil
      if context.canControl, !context.holdsMouseKey {
        out.append(.directClick(point: pending.target, order: .first))
      }
    }

    if !earlyTrackpadActions.isEmpty {
      let nonMoves = earlyTrackpadActions.filter {
        if case .move = $0 { false } else { true }
      }
      earlyTrackpadActions = []
      if !nonMoves.isEmpty { out.append(.trackpad(nonMoves)) }
    }

    if usesTrackpadForTouch {
      let cancelled = trackpad.cancel()
      if !cancelled.isEmpty { out.append(.trackpad(cancelled)) }
    }

    if isSteering {
      isSteering = false
      out.append(.steerEnd)
    }

    if isDirectDragging {
      isDirectDragging = false
      out.append(.directDragUp(point: normalizedPoint(for: lastSinglePoint, in: context)))
    }

    enteredMultiTouch = true
    twoFingerStartTime = time
    let a = fingers[0]
    let b = fingers[1]
    twoFingerOrigin = Point(x: (a.point.x + b.point.x) / 2, y: (a.point.y + b.point.y) / 2)
    scrollAnchor = context.isTrackpad ? nil : picturePoint(at: twoFingerOrigin, in: context)
    activePair = FingerPair(first: a.id, second: b.id)
    twoFingers.reset()
    twoFingers.land(a.point, b.point, at: time)
    return out
  }

  private mutating func flushEarly(in context: Context) -> [Action] {
    guard waitsForSecondFinger else { return [] }
    waitsForSecondFinger = false
    var out: [Action] = []
    if !earlyTrackpadActions.isEmpty {
      let buffered = earlyTrackpadActions
      earlyTrackpadActions = []
      out.append(.trackpad(buffered))
    }
    if pendingDirectDrag {
      pendingDirectDrag = false
      out += beginDirectDrag(to: lastSinglePoint, in: context)
    }
    return out
  }

  private mutating func beginDirectDrag(to current: Point, in context: Context) -> [Action] {
    var out: [Action] = []
    if context.holdsMouseKey || landedForSteering {
      directSlid = false
      pendingDirectDrag = false
      waitsForSecondFinger = false
      landedForSteering = true
      isSteering = true
      out.append(.steerBegin)
      let dx = current.x - firstDownPoint.x
      let dy = current.y - firstDownPoint.y
      if dx != 0 || dy != 0 {
        out.append(.steerMove(dx: dx, dy: dy, dt: max(0.004, lastSingleTime - firstDownTime)))
      }
      return out
    }
    if let pending = pendingDirectTap {
      pendingDirectTap = nil
      out.append(.directClick(point: pending.target, order: .first))
    }
    guard let start = picturePoint(at: firstDownPoint, in: context) else { return out }
    isDirectDragging = true
    let follows = countsClicks && tapRow.isFollowed(at: firstDownPoint, time: firstDownTime)
    tapRow.end()
    out.append(.directDragDown(point: start, order: follows ? .drag : .first))
    if let now = normalizedPoint(for: current, in: context), now != start {
      out.append(.directDragMove(point: now))
    }
    return out
  }

  private mutating func scrollBy(
    dx: Double,
    dy: Double,
    isTrackpad: Bool,
    anchor: Point?,
    in context: Context
  ) -> [Action] {
    guard context.canControl else { return [] }
    if !isTrackpad, anchor == nil { return [] }
    let shownWidth = pictureRect(in: context).width
    let scale = desktopScrollScale(screenWidth: context.screenWidth, shownWidth: shownWidth, isMac: context.isMac)
    guard scale.isFinite, scale > 0 else { return [] }
    let delta = scroll.by(x: -dx * scale, y: -dy * scale)
    guard delta.x != 0 || delta.y != 0 else { return [] }
    if isTrackpad {
      return [.trackpadWheel(dx: delta.x, dy: delta.y)]
    }
    guard let anchor else { return [] }
    return [.directWheel(dx: delta.x, dy: delta.y, at: anchor)]
  }

  private func stagePoint(_ point: Point, in context: Context) -> Point {
    Point(x: point.x, y: point.y + context.lift)
  }

  private func pictureRect(in context: Context) -> RemoteDesktopViewport.Rect {
    context.viewport.videoRect(videoSize: context.videoSize, containerSize: context.containerSize)
  }

  private func normalizedPoint(for point: Point, in context: Context) -> Point? {
    context.viewport.normalizedPoint(
      for: stagePoint(point, in: context),
      videoSize: context.videoSize,
      containerSize: context.containerSize,
      clampToBounds: true
    )
  }

  public func picturePoint(at point: Point, in context: Context) -> Point? {
    let rect = pictureRect(in: context)
    guard rect.width > 0, rect.height > 0 else { return nil }
    let sp = stagePoint(point, in: context)
    let inside =
      sp.x >= rect.x - Self.edgeSlack && sp.x <= rect.x + rect.width + Self.edgeSlack
      && sp.y >= rect.y - Self.edgeSlack && sp.y <= rect.y + rect.height + Self.edgeSlack
    return inside ? normalizedPoint(for: point, in: context) : nil
  }

  private static func distance(_ a: Point, _ b: Point) -> Double {
    hypot(a.x - b.x, a.y - b.y)
  }
}

/// Per-mode storage keys, defaults, and pointer-visibility rule for on-screen mouse buttons.
public enum RemoteDesktopMouseKeysPreference: Sendable {
  /// Pointer mode (trackpad) preference key, preserving existing saved choices. Defaults to on.
  public static let pointerKey = "remoteDesktop.mouseButtons"
  /// Direct touch preference key. Defaults to off so direct touch has no mouse unless requested.
  public static let touchKey = "remoteDesktop.touchMouseButtons"

  public static func key(isDirectTouch: Bool) -> String {
    isDirectTouch ? touchKey : pointerKey
  }

  public static func defaultShown(isDirectTouch: Bool) -> Bool {
    !isDirectTouch
  }

  public static func isShown(isDirectTouch: Bool, in defaults: UserDefaults) -> Bool {
    let storageKey = key(isDirectTouch: isDirectTouch)
    guard defaults.object(forKey: storageKey) != nil else {
      return defaultShown(isDirectTouch: isDirectTouch)
    }
    return defaults.bool(forKey: storageKey)
  }

  public static func setShown(_ shown: Bool, isDirectTouch: Bool, in defaults: UserDefaults) {
    defaults.set(shown, forKey: key(isDirectTouch: isDirectTouch))
  }

  /// Pointer mode always shows the local pointer; direct touch only shows it while on-screen
  /// mouse buttons are turned on (since those buttons act at the pointer).
  public static func showsPointer(
    isDirectTouch: Bool,
    canControl: Bool,
    showsMouseKeys: Bool,
    cursor: RemoteDesktopCursorState,
    cursorIncluded: Bool
  ) -> Bool {
    let steering = canControl && (!isDirectTouch || showsMouseKeys)
    let byFinger = canControl && !steering
    return !byFinger && cursor.isDrawn(steering: steering, inPicture: cursorIncluded)
  }
}
