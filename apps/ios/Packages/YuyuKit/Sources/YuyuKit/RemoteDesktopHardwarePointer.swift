import CoreGraphics
import Foundation

/// A physical pointer has its own button edges and a position in the view, independent of finger mode.
public struct RemoteDesktopHardwarePointer: Sendable {
  public typealias Event = RemoteDesktopInputEvent
  public typealias Button = Event.MouseButton
  public typealias Point = RemoteDesktopViewport.Point
  public typealias Size = RemoteDesktopViewport.Size

  public enum Action: Sendable {
    case hover
    /// Only the first contact has a tap count. Further buttons change the same contact's mask.
    case buttons(Set<Button>, taps: Int? = nil, at: TimeInterval = 0)
    case scroll(dx: Double, dy: Double, discrete: Bool, began: Bool)
  }

  /// A floating toolbar owns its buttons, while the desktop is still exposed on each side.
  public struct Controls: Sendable {
    fileprivate let covers: RemoteDesktopViewport.Covers
    fileprivate let floatingToolbar: CGRect?

    public init(
      layout: RemoteDesktopViewport.Covers, safe: RemoteDesktopViewport.Covers, toolbar: CGRect?, floating: Bool
    ) {
      covers = floating || toolbar == nil ? safe : layout
      floatingToolbar = floating ? toolbar : nil
    }
  }

  public struct Context: Sendable {
    public var viewport: RemoteDesktopViewport
    public var video: Size
    public var container: Size
    /// Where the view starts on the screen, so moving a split view keeps a stationary mouse placed.
    public var screenOrigin = Point(x: 0, y: 0)
    public var lift: Double
    public var keyboardTop: Double?
    /// Hit testing can expose a hidden toolbar without moving the picture underneath it.
    public var controls: Controls?
    public var canControl: Bool
    public var hasPicture: Bool
    public var live: Bool
    public var isMac: Bool
    public var screenWidth: Double

    public init(
      viewport: RemoteDesktopViewport, video: Size, container: Size, lift: Double, keyboardTop: Double?,
      canControl: Bool, hasPicture: Bool, live: Bool, isMac: Bool, screenWidth: Double,
      controls: Controls? = nil
    ) {
      self.viewport = viewport
      self.video = video
      self.container = container
      self.lift = lift
      self.keyboardTop = keyboardTop
      self.controls = controls
      self.canControl = canControl
      self.hasPicture = hasPicture
      self.live = live
      self.isMac = isMac
      self.screenWidth = screenWidth
    }

    fileprivate var picture: RemoteDesktopViewport.Rect {
      viewport.videoRect(videoSize: video, containerSize: container)
    }

    fileprivate var displayedPicture: RemoteDesktopViewport.Rect {
      var rect = picture
      rect.y -= lift
      return rect
    }

    /// The same bounds determine where the system cursor disappears and which clicks go through.
    public var region: RemoteDesktopViewport.Rect? {
      guard canControl, hasPicture, live, video.width > 0, video.height > 0 else { return nil }
      let rect = displayedPicture
      let covers = controls?.covers ?? viewport.covers
      let x = max(rect.x, covers.left)
      let y = max(rect.y, covers.top)
      let endX = min(rect.x + rect.width, container.width - covers.right)
      let endY = min(rect.y + rect.height, container.height - covers.bottom, keyboardTop ?? container.height)
      guard endX > x, endY > y else { return nil }
      return .init(x: x, y: y, width: endX - x, height: endY - y)
    }

    public func target(at point: Point) -> Point? {
      guard let region, point.x >= region.x, point.x <= region.x + region.width,
        point.y >= region.y, point.y <= region.y + region.height,
        controls?.floatingToolbar?.contains(CGPoint(x: point.x, y: point.y)) != true
      else { return nil }
      return viewport.normalizedPoint(
        for: .init(x: point.x, y: point.y + lift), videoSize: video, containerSize: container, clampToBounds: false)
    }
  }

  public static func showsKeys(_ preference: Bool, connected: Bool, native: Bool) -> Bool {
    preference && !(connected && native)
  }

  public private(set) var location: Point?
  /// Last mouse position in screen coordinates, so a window move or resize can re-project it.
  private var screenLocation: Point?
  public var countsClicks = false {
    didSet {
      fingers.countsClicks = countsClicks
      mouse.countsClicks = countsClicks
    }
  }
  public var fingers = RemoteDesktopMouseButtons()
  private var mouse = RemoteDesktopMouseButtons()
  private var click: (picture: RemoteDesktopViewport.Rect, origin: Point, downAt: TimeInterval)?
  private static let dragTolerance = 4.0
  private enum LegacyClick: Equatable, Sendable {
    case ready, doubleOnUp([RemoteDesktopModifier]), interrupted
  }
  private var legacyClick = LegacyClick.ready
  /// UIKit may go on counting after an interruption. The taps it counted before are not in this row.
  private var tapsBeforeRow = 0
  /// A trailing up from the other device must not pull the pointer back to its old position.
  private var lastMoveWasMouse = false
  private var mask: Set<Button> = []
  private var scrolling = false
  private var scroll = RemoteDesktopScroll()
  private var heldModifiers: [RemoteDesktopModifier] = []
  private var ignoredModifiers: Set<RemoteDesktopModifier> = []

  public init() {}

  /// An included cursor can still be hidden by Windows. Decide whether to draw from the
  /// host report before projecting the local mouse hotspot.
  public func overlay(
    for cursor: RemoteDesktopCursorState, included: Bool, in context: Context,
    localCursorEnabled: Bool = true, touchSteering: Bool = false
  ) -> RemoteDesktopCursorState? {
    let target = location.flatMap { context.target(at: $0) }
    let steering = context.canControl && (target != nil || touchSteering)
    guard !context.canControl || steering, !included || (localCursorEnabled && !cursor.visible),
      cursor.isDrawn(steering: steering, inPicture: included)
    else { return nil }
    guard let target else { return cursor }
    return .init(x: target.x, y: target.y, shape: cursor.shape)
  }

  private mutating func moved(to point: Point, in context: Context) {
    fingers.endRow()
    lastMoveWasMouse = true
    location = point
    screenLocation = Point(x: point.x + context.screenOrigin.x, y: point.y + context.screenOrigin.y)
  }

  /// A split view can move the window or temporarily put the picture out of reach without a physical mouse exit.
  public mutating func relayout(in context: Context) -> Point? {
    guard let screenLocation else { return nil }
    guard context.canControl, context.hasPicture, context.live else {
      leave()
      return nil
    }
    let point = Point(x: screenLocation.x - context.screenOrigin.x, y: screenLocation.y - context.screenOrigin.y)
    let target = context.target(at: point)
    location = target == nil ? nil : point
    if let click, click.picture != context.displayedPicture { endClicks() }
    return target
  }

  public mutating func fingerMoved() {
    lastMoveWasMouse = false
    leave()
  }

  /// UIKit can end hover when the button contact takes over. That contact still reports exits.
  public mutating func endHover() {
    if mask.isEmpty { leave() }
  }

  private mutating func endClicks() {
    mouse.endRow()
    click = nil
    legacyClick = .interrupted
  }

  /// A finger may take over motion while another device still holds a button.
  public mutating func leave() {
    screenLocation = nil
    location = nil
    scrolling = false
    scroll.stop()
    endClicks()
  }

  public mutating func release() -> [Event] {
    leave()
    mask.removeAll()
    return mouse.releaseAll(at: nil)
  }

  /// UIKit may keep reporting held modifiers after the software keyboard takes focus.
  /// Ignore each of those keys until a real keyboard or pointer event sees it up.
  public mutating func keyboardOpened() {
    ignoredModifiers = Set(heldModifiers)
  }

  public mutating func noteModifiers(_ keys: [RemoteDesktopModifier]) {
    heldModifiers = keys
    ignoredModifiers.formIntersection(keys)
  }

  public mutating func fingerButton(
    _ button: Button, _ action: Event.MouseAction, at point: Point?, order: RemoteDesktopMouseButtons.Order,
    onKey: Bool, modifiers: inout RemoteDesktopStickyModifiers, canControl: Bool
  ) -> Event? {
    guard !mouse.isDown(button), action != .up || fingers.isDown(button) else { return nil }
    if action != .up { fingerMoved() }
    return fingers.event(
      button, action, at: lastMoveWasMouse ? nil : point, order: order, onKey: onKey, modifiers: &modifiers,
      canControl: canControl)
  }

  /// Resolve both position and scroll scale against the picture under the mouse before a
  /// pending finger click can move that picture to keep its cursor above the keyboard.
  public struct Sample: Sendable {
    fileprivate let action: Action
    fileprivate let point: Point
    fileprivate let context: Context
    public let target: Point?
    public let takesOver: Bool
  }

  public func prepare(_ action: Action, at point: Point, in context: Context) -> Sample {
    let target = context.target(at: point)
    let active =
      switch action {
      case .hover: true
      case .buttons(let next, let taps, _): taps != nil || (!mask.isEmpty && !next.isStrictSubset(of: mask))
      case .scroll(_, _, _, let began): began || scrolling
      }
    return Sample(action: action, point: point, context: context, target: target, takesOver: active && target != nil)
  }

  public mutating func handle(
    _ sample: Sample, modifiers: [RemoteDesktopModifier]?, sticky: inout RemoteDesktopStickyModifiers
  ) -> [Event] {
    let context = sample.context
    let point = sample.point
    guard context.region != nil else { return release() }
    var target = sample.target
    // UIKit counts taps in the view. The desktop underneath may have moved between them.
    if let click,
      click.picture != context.displayedPicture
        || (!mask.isEmpty && hypot(point.x - click.origin.x, point.y - click.origin.y) > Self.dragTolerance)
    {
      endClicks()
    }
    if let modifiers { noteModifiers(modifiers) }
    let keys = RemoteDesktopModifier.fromKeyboard(
      heldModifiers.filter { !ignoredModifiers.contains($0) }, hostIsMacOS: context.isMac)
    switch sample.action {
    case .hover:
      guard let target else {
        leave()
        return []
      }
      moved(to: point, in: context)
      return [.mouseMove(x: target.x, y: target.y)]

    case .buttons(let next, let taps, let time):
      // Ignore the rest of a press that started outside, or before a reconnect.
      if taps != nil, target == nil {
        leave()
        return []
      }
      guard taps != nil || !mask.isEmpty else { return [] }
      let previous = mask
      mask = next
      if previous != next {
        scrolling = false
        scroll.stop()
      }
      if next.isEmpty, context.isMac, !countsClicks, let click, time > click.downAt + RemoteDesktopTrackpadTouch.tapTime
      {
        endClicks()
      }
      if next.count > 1 || target == nil { endClicks() }
      let onlyReleasing = next.isStrictSubset(of: previous)
      if onlyReleasing && !lastMoveWasMouse { target = nil }
      if target != nil { moved(to: point, in: context) } else { leave() }
      if previous == next, let target { return [.mouseMove(x: target.x, y: target.y)] }
      let buttons: [Button] = [.left, .right, .middle]
      var events: [Event] = []
      for button in buttons where previous.contains(button) && !next.contains(button) && mouse.isDown(button) {
        if let up = mouse.event(button, .up, at: target, modifiers: &sticky, canControl: true, keys: keys) {
          events.append(up)
          if button == .left, next.isEmpty, case .doubleOnUp(let screenKeys) = legacyClick, let target {
            let combined = screenKeys + keys.filter { !screenKeys.contains($0) }
            events.append(
              .mouseButton(button: .left, action: .doubleClick, x: target.x, y: target.y, modifiers: combined))
            legacyClick = .ready
          }
        }
      }
      guard let target else { return events }
      for button in buttons where next.contains(button) && !previous.contains(button) && !fingers.isDown(button) {
        let count = taps ?? 1
        let order: RemoteDesktopMouseButtons.Order = count > 1 ? .nextAtPointer : .first
        if button == .left, count == 1 || legacyClick == .interrupted { tapsBeforeRow = count - 1 }
        let place = count - tapsBeforeRow
        // The down consumes one-shot screen keys. Its matching double click must not consume them again.
        let pair = button == .left && context.isMac && !countsClicks && place > 1 && place.isMultiple(of: 2)
        let pending: LegacyClick = pair ? .doubleOnUp(sticky.activeModifiers) : .ready
        if let down = mouse.event(
          button, .down, at: target, order: order, modifiers: &sticky, canControl: true, keys: keys)
        {
          events.append(down)
          if button == .left && next.count == 1 {
            legacyClick = pending
            click = (context.displayedPicture, point, time)
          } else {
            endClicks()
          }
        }
      }
      return events

    case .scroll(let dx, let dy, let discrete, let began):
      guard let target else {
        leave()
        return []
      }
      if began {
        scrolling = true
        scroll.stop()
        endClicks()
      }
      guard scrolling else { return [] }
      moved(to: point, in: context)
      // UIKit delivers the system's content translation, including its own momentum.
      let scale = desktopScrollScale(
        screenWidth: context.screenWidth, shownWidth: context.picture.width, isMac: context.isMac)
      func units(_ translation: Double) -> Double {
        if discrete && !context.isMac { return translation == 0 ? 0 : translation > 0 ? -40 : 40 }
        return -translation * scale
      }
      let delta = scroll.by(x: units(dx), y: units(dy))
      guard delta.x != 0 || delta.y != 0 else { return [] }
      let wheel = Event.wheel(deltaX: delta.x, deltaY: delta.y, x: target.x, y: target.y)
      return Self.modifiedWheel(wheel, keys: keys)
    }
  }

  /// The wheel has no modifiers field. Queue both key edges with it, even on a legacy connection.
  private static func modifiedWheel(_ wheel: Event, keys: [RemoteDesktopModifier]) -> [Event] {
    guard !keys.isEmpty else { return [wheel] }
    var events: [Event] = []
    var held: [RemoteDesktopModifier] = []
    func code(_ key: RemoteDesktopModifier) -> String {
      switch key {
      case .meta: "MetaLeft"
      case .ctrl: "ControlLeft"
      case .alt: "AltLeft"
      case .shift: "ShiftLeft"
      }
    }
    for key in keys {
      events.append(.key(code: code(key), action: .down, modifiers: held))
      held.append(key)
    }
    events.append(wheel)
    while let key = held.popLast() {
      events.append(.key(code: code(key), action: .up, modifiers: held))
    }
    return events
  }

  /// Changing input devices must leave the desktop under the first press in place.
  public struct KeyboardAvoidance: Sendable {
    private var keyboardTop: Double?
    private var mouseLayout: Context?

    public init() {}

    public mutating func lift(
      for pointer: RemoteDesktopHardwarePointer, in context: Context, cursor: RemoteDesktopCursorState,
      layout: Bool = false
    ) -> Double {
      let changed = keyboardTop != context.keyboardTop
      keyboardTop = context.keyboardTop
      let last = mouseLayout
      mouseLayout = pointer.location == nil ? nil : context
      guard let top = keyboardTop else { return 0 }
      if !changed, pointer.location != nil {
        guard let last,
          last.container != context.container || last.video != context.video
            || last.viewport.scale != context.viewport.scale || last.viewport.covers != context.viewport.covers
        else { return context.lift }
        let picture = context.picture
        return max(0, min(context.lift, picture.y + picture.height - top))
      }
      guard changed || layout else { return context.lift }
      let picture = context.picture
      let safeTop = context.viewport.covers.top
      let y = pointer.location?.y ?? (picture.y + cursor.y * picture.height)
      let whole = max(0, picture.y + picture.height + (pointer.location == nil ? 8 : 0) - top)
      let room = max(0, picture.y - safeTop - 4)
      let near = min(56, max(16, (top - safeTop) / 3))
      return min(whole, max(room, y + near - top))
    }
  }

  /// Returns nil once the pointer or the picture can go no farther. The mouse can stay still.
  public func pan(in context: Context, seconds: Double) -> Context? {
    guard let point = location, context.viewport.scale > 1, let region = context.region,
      context.target(at: point) != nil
    else { return nil }
    func step(_ offset: Double, _ length: Double) -> Double {
      let distance = min(offset, length - offset)
      guard distance < 24 else { return 0 }
      let speed = 600 * (1 - distance / 24)
      return (offset < length / 2 ? speed : -speed) * min(seconds, 0.05)
    }
    var next = context
    let dx = step(point.x - region.x, region.width)
    var edge = region.y + region.height
    if let bar = context.controls?.floatingToolbar, point.x >= bar.minX, point.x < bar.maxX, point.y < bar.minY {
      edge = min(edge, Double(bar.minY))
    }
    var dy = step(point.y - region.y, edge - region.y)
    if context.keyboardTop != nil {
      let picture = context.displayedPicture
      let bottom = picture.y + picture.height
      dy = min(region.y - picture.y, max(edge - bottom, dy))
    }
    next.viewport.pan(dx: dx, dy: dy, videoSize: context.video, containerSize: context.container)
    if context.keyboardTop != nil {
      // The viewport stops at the toolbar. Translate the stage by any remaining distance
      // so the last desktop row can reach the keyboard without resizing the picture.
      next.lift = max(0, context.lift + (next.viewport.panY - (context.viewport.panY + dy)))
    }
    return next.viewport == context.viewport && next.lift == context.lift ? nil : next
  }
}
