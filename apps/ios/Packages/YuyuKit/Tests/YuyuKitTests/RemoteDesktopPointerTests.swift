import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopPointerTests {
  typealias Pointer = RemoteDesktopHardwarePointer
  typealias Event = RemoteDesktopInputEvent
  typealias Point = RemoteDesktopViewport.Point
  static let center = Point(x: 200, y: 100)

  struct Screen {
    var pointer = Pointer()
    var sticky = RemoteDesktopStickyModifiers()
    var context = Pointer.Context(
      viewport: .init(), video: .init(width: 800, height: 400), container: .init(width: 400, height: 200),
      lift: 0, keyboardTop: nil, canControl: true, hasPicture: true, live: true, isMac: true, screenWidth: 800)

    init(countsClicks: Bool = true) { pointer.countsClicks = countsClicks }

    mutating func send(
      _ action: Pointer.Action, at point: Point = RemoteDesktopPointerTests.center, keys: [RemoteDesktopModifier] = []
    ) -> [Event] {
      pointer.handle(action, at: point, modifiers: keys, in: context, sticky: &sticky)
    }

    mutating func finger(_ action: Event.MouseAction) -> Event? {
      pointer.fingerButton(
        .left, action, at: .init(x: 0, y: 0), order: .first, onKey: false,
        modifiers: &sticky, canControl: true)
    }
  }

  @Test func hoverAndRightDragUseTheVisiblePicture() {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2, panX: 100)
    screen.context.lift = 10
    let start = Point(x: 100, y: 90)
    #expect(screen.send(.hover, at: start) == [.mouseMove(x: 0.25, y: 0.5)])
    #expect(
      screen.send(.buttons([.right], taps: 1), at: start) == [
        .mouseButton(button: .right, action: .down, x: 0.25, y: 0.5)
      ])
    #expect(screen.send(.buttons([.right]), at: .init(x: 300, y: 90)) == [.mouseMove(x: 0.5, y: 0.5)])
    #expect(
      screen.send(.buttons([]), at: .init(x: 420, y: 90)) == [
        .mouseButton(button: .right, action: .up)
      ])
    #expect(screen.send(.buttons([])).isEmpty)
  }

  @Test func onlyTheExposedPictureOwnsTheCursor() {
    var screen = Screen()
    screen.context.video.height = 200
    screen.context.viewport.covers.left = 40
    screen.context.keyboardTop = 130
    for outside in [Point(x: 20, y: 80), Point(x: 80, y: 30), Point(x: 100, y: 140)] {
      #expect(screen.context.target(at: outside) == nil)
      #expect(screen.send(.hover, at: outside).isEmpty)
      #expect(screen.send(.buttons([.left], taps: 1), at: outside).isEmpty)
      #expect(screen.send(.buttons([])).isEmpty)
    }
    _ = screen.send(.hover)
    for shape in [
      RemoteDesktopCursorState.Shape.arrow, .ibeam, .pointingHand, .crosshair, .resizeHorizontal, .resizeVertical,
    ] {
      let host = RemoteDesktopCursorState(x: 0, y: 0, shape: shape)
      let local = screen.pointer.overlay(for: host, included: false, in: screen.context)
      #expect(local == .init(x: 0.5, y: 0.5, shape: shape))
      #expect(screen.pointer.overlay(for: host, included: true, in: screen.context) == nil)
    }
    screen.pointer.leave()
    #expect(screen.pointer.location == nil)
  }

  @Test func hidingToolbarExposesOnlyTheUncoveredPicture() throws {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    screen.context.viewport.covers = .init(bottom: 60, right: 72)
    let side = Point(x: 370, y: 80)
    let bottom = Point(x: 200, y: 155)
    #expect(screen.send(.hover, at: side).isEmpty && screen.send(.hover, at: bottom).isEmpty)
    screen.context.visibleCovers = .init(bottom: 10, right: 12)
    let target = try #require(screen.context.target(at: side))
    #expect(screen.send(.hover, at: side) == [.mouseMove(x: target.x, y: target.y)])
    #expect(screen.send(.buttons([.right], taps: 1), at: bottom).count == 1)
    _ = screen.send(.buttons([]), at: bottom)
    screen.context.keyboardTop = 145
    #expect(screen.send(.hover, at: bottom).isEmpty)
    #expect(screen.send(.hover, at: .init(x: 395, y: 80)).isEmpty)
    #expect(screen.send(.hover, at: side) == [.mouseMove(x: target.x, y: target.y)])
  }

  @Test func chordsAndCountedClicksHaveMatchingReleases() {
    var screen = Screen()
    func button(_ key: Event.MouseButton, _ action: Event.MouseAction, _ count: Int? = nil) -> Event {
      .mouseButton(button: key, action: action, x: 0.5, y: 0.5, clicks: count)
    }
    for count in 1...3 {
      #expect(screen.send(.buttons([.left], taps: count)) == [button(.left, .down, count)])
      #expect(screen.send(.buttons([])) == [button(.left, .up, count)])
    }
    #expect(screen.send(.buttons([.left], taps: 1)) == [button(.left, .down, 1)])
    #expect(screen.send(.buttons([.right, .left])) == [button(.right, .down)])
    #expect(screen.send(.buttons([.middle, .left])) == [button(.right, .up), button(.middle, .down)])
    #expect(screen.send(.buttons([.middle])) == [button(.left, .up, 1)])
    #expect(screen.send(.buttons([])) == [button(.middle, .up)])
    var old = Screen(countsClicks: false)
    #expect(old.send(.buttons([.left], taps: 2)) == [button(.left, .down)])
    #expect(old.send(.buttons([])) == [button(.left, .up)])
  }

  @Test func wheelAndTrackpadFollowSystemTranslation() {
    var screen = Screen()
    let at = Point(x: 100, y: 150)
    let wheel = Pointer.Action.scroll(dx: 4, dy: -8, discrete: true, began: true)
    #expect(screen.send(wheel, at: at) == [.wheel(deltaX: -8, deltaY: 16, x: 0.25, y: 0.75)])
    screen.context.viewport = .init(scale: 2)
    #expect(screen.send(wheel) == [.wheel(deltaX: -4, deltaY: 8, x: 0.5, y: 0.5)])
    screen.context.isMac = false
    #expect(screen.send(wheel) == [.wheel(deltaX: -40, deltaY: 40, x: 0.5, y: 0.5)])
    #expect(screen.send(.scroll(dx: -2, dy: 1.5, discrete: false, began: true)).isEmpty)
    #expect(
      screen.send(.scroll(dx: -2, dy: 1.5, discrete: false, began: false)) == [
        .wheel(deltaX: 1, deltaY: -1, x: 0.5, y: 0.5)
      ])
    _ = screen.send(.buttons([.left], taps: 1))
    #expect(screen.send(.scroll(dx: 4, dy: 8, discrete: false, began: false)).isEmpty)
    #expect(screen.send(.buttons([])).count == 1)
  }

  @Test func queuedWheelStepsStayWithinTheHostLimit() {
    var screen = Screen()
    var queue = RemoteDesktopInputQueue()
    for began in [true, false] {
      for event in screen.send(.scroll(dx: -3500, dy: 0, discrete: false, began: began)) {
        queue.add(event)
      }
    }
    for _ in 0..<2 {
      #expect(queue.next() == .wheel(deltaX: 7000, deltaY: 0, x: 0.5, y: 0.5))
    }
    #expect(queue.isEmpty)
  }

  @Test func stationaryEdgePansFasterAndStopsAtTheLimit() throws {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    screen.context.viewport.covers.right = 40
    _ = screen.send(.hover, at: .init(x: 336, y: 100))
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
    _ = screen.send(.hover, at: .init(x: 340, y: 100))
    let slow = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    _ = screen.send(.hover, at: .init(x: 359, y: 100))
    let fast = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    #expect(fast.panX < slow.panX && slow.panX < 0)
    screen.context.viewport = fast
    for _ in 0..<120 {
      guard let next = screen.pointer.pan(in: screen.context, seconds: 0.016) else { break }
      screen.context.viewport = next
    }
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
    #expect(screen.context.target(at: .init(x: 360, y: 100))?.x == 1)
    screen.context.viewport = .init(scale: 2)
    screen.pointer.leave()
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
  }

  @Test func dragAndWheelKeepPanningFromTheLatestEdge() throws {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    let edge = Point(x: 398, y: 100)
    _ = screen.send(.hover, at: edge)
    _ = screen.send(.buttons([.right], taps: 1), at: edge)
    screen.pointer.endHover()
    let first = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    screen.context.viewport = first
    let bottom = Point(x: 398, y: 198)
    _ = screen.send(.buttons([.right]), at: bottom)
    let drag = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    #expect(drag.panX < first.panX && drag.panY < first.panY)
    screen.context.viewport = drag
    _ = screen.send(.buttons([]), at: bottom)
    _ = screen.send(.scroll(dx: 0, dy: 1, discrete: true, began: true), at: edge)
    let wheel = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    #expect(wheel.panX < drag.panX && wheel.panY == drag.panY)
    screen.pointer.endHover()
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
    _ = screen.send(.hover, at: edge)
    screen.pointer.fingerMoved()
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
    _ = screen.send(.hover, at: edge)
    screen.context.canControl = false
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
  }

  @Test func unplugOnlyReleasesHardwareAndDoesNotChangePreferences() {
    var screen = Screen()
    #expect(screen.finger(.down) != nil)
    #expect(screen.send(.hover) == [.mouseMove(x: 0.5, y: 0.5)])
    #expect(screen.send(.buttons([.left], taps: 1)).isEmpty)
    #expect(screen.send(.buttons([.left, .right])) == [.mouseButton(button: .right, action: .down, x: 0.5, y: 0.5)])
    #expect(screen.pointer.release() == [.mouseButton(button: .right, action: .up)])
    #expect(screen.pointer.release().isEmpty)
    #expect(screen.send(.buttons([.right])).isEmpty)
    #expect(screen.finger(.up) == .mouseButton(button: .left, action: .up, clicks: 1))
    _ = screen.send(.buttons([.left], taps: 1))
    #expect(screen.finger(.down) == nil)
    #expect(screen.finger(.up) == nil)
    #expect(screen.pointer.release() == [.mouseButton(button: .left, action: .up, clicks: 1)])
    for preference in [true, false] {
      #expect(!Pointer.showsKeys(preference, connected: true, native: true))
      #expect(Pointer.showsKeys(preference, connected: false, native: true) == preference)
      #expect(Pointer.showsKeys(preference, connected: true, native: false) == preference)
    }
  }

  @Test func releasingTheOtherDeviceDoesNotMoveThePointerBack() {
    var screen = Screen()
    _ = screen.finger(.down)
    _ = screen.send(.hover)
    #expect(screen.finger(.up) == .mouseButton(button: .left, action: .up, clicks: 1))
    #expect(screen.pointer.location == Self.center)
    _ = screen.send(.buttons([.right], taps: 1))
    _ = screen.finger(.down)
    #expect(screen.send(.buttons([])) == [.mouseButton(button: .right, action: .up)])
    #expect(screen.pointer.location == nil)
    #expect(screen.finger(.up) == .mouseButton(button: .left, action: .up, x: 0, y: 0, clicks: 1))
  }

  @Test func aMouseMoveEndsTheFingerClickRow() {
    var screen = Screen()
    _ = screen.finger(.click)
    _ = screen.send(.hover)
    let next = screen.pointer.fingerButton(
      .left, .click, at: .init(x: 1, y: 1), order: .next, onKey: false,
      modifiers: &screen.sticky, canControl: true)
    #expect(next == .mouseButton(button: .left, action: .click, x: 1, y: 1, clicks: 1))
  }

  @Test func stalePictureOrControlCannotStartOrResumeInput() {
    for reason in 0...2 {
      var screen = Screen()
      _ = screen.send(.buttons([.left], taps: 1))
      if reason == 0 { screen.context.live = false }
      if reason == 1 { screen.context.canControl = false }
      if reason == 2 { screen.context.hasPicture = false }
      #expect(screen.context.target(at: Self.center) == nil)
      #expect(screen.send(.hover) == [.mouseButton(button: .left, action: .up, clicks: 1)])
      #expect(screen.send(.buttons([.left], taps: 1)).isEmpty)
      #expect(screen.send(.scroll(dx: 5, dy: 5, discrete: false, began: true)).isEmpty)
      screen.context.live = true
      screen.context.canControl = true
      screen.context.hasPicture = true
      #expect(screen.send(.buttons([.left])).isEmpty)
      #expect(screen.send(.buttons([])).isEmpty)
      #expect(screen.send(.scroll(dx: 5, dy: 5, discrete: false, began: false)).isEmpty)
    }
  }

  @Test func keyboardClickAndWheelUseExistingInputEvents() {
    var screen = Screen()
    screen.context.isMac = false
    screen.sticky.tap(.alt, at: 0)
    #expect(
      screen.send(.buttons([.left], taps: 1), keys: [.meta, .shift]) == [
        .mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, modifiers: [.alt, .ctrl, .shift], clicks: 1)
      ])
    #expect(
      screen.send(.buttons([]), keys: [.shift]) == [
        .mouseButton(button: .left, action: .up, x: 0.5, y: 0.5, modifiers: [.shift], clicks: 1)
      ])
    #expect(
      screen.send(.buttons([.left], taps: 2)) == [
        .mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, modifiers: [.alt], clicks: 2)
      ])
    _ = screen.send(.buttons([]))
    screen.context.isMac = true
    var queue = RemoteDesktopInputQueue()
    let wheel = Pointer.Action.scroll(dx: 0, dy: 5, discrete: false, began: true)
    for event in screen.send(wheel, keys: [.ctrl, .shift]) { queue.add(event) }
    #expect(queue.next() == .key(code: "MetaLeft", action: .down))
    #expect(queue.next() == .key(code: "ShiftLeft", action: .down, modifiers: [.meta]))
    #expect(queue.next() == .wheel(deltaX: 0, deltaY: -10, x: 0.5, y: 0.5))
    #expect(queue.next() == .key(code: "ShiftLeft", action: .up, modifiers: [.meta]))
    #expect(queue.next() == .key(code: "MetaLeft", action: .up))
    #expect(queue.isEmpty)
  }
}
