import CoreGraphics
import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopPointerTests {
  typealias Pointer = RemoteDesktopHardwarePointer
  typealias Event = RemoteDesktopInputEvent
  typealias Point = RemoteDesktopViewport.Point
  static let center = Point(x: 200, y: 100)

  struct Screen {
    var pointer = Pointer()
    var keyboard = Pointer.KeyboardAvoidance()
    var sticky = RemoteDesktopStickyModifiers()
    var context = Pointer.Context(
      viewport: .init(), video: .init(width: 800, height: 400), container: .init(width: 400, height: 200),
      lift: 0, keyboardTop: nil, canControl: true, hasPicture: true, live: true, isMac: true, screenWidth: 800)

    init(countsClicks: Bool = true) { pointer.countsClicks = countsClicks }

    mutating func redraw(_ cursor: RemoteDesktopCursorState, layout: Bool = false) {
      if layout { context.viewport.clampPan(videoSize: context.video, containerSize: context.container) }
      context.lift = keyboard.lift(for: pointer, in: context, cursor: cursor, layout: layout)
    }

    mutating func zoomTablet() {
      context.container = .init(width: 1024, height: 768)
      context.video = .init(width: 1920, height: 1080)
      context.screenWidth = 1920
      context.viewport = .init(scale: 2)
      context.viewport.covers = .init(top: 24, bottom: 84, shrinksVideo: true)
      context.controls = .init(
        layout: context.viewport.covers, safe: .init(top: 24, bottom: 20), toolbar: nil, floating: true)
    }

    mutating func send(
      _ action: Pointer.Action, at point: Point = RemoteDesktopPointerTests.center, keys: [RemoteDesktopModifier] = []
    ) -> [Event] {
      let sample = pointer.prepare(action, at: point, in: context)
      return pointer.handle(sample, modifiers: keys, sticky: &sticky)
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

  @Test(arguments: [false, true], [false, true])
  func mousePredictionPreservesHostVisibilityInBothTouchModes(trackpad: Bool, included: Bool) throws {
    var screen = Screen()
    var sync = RemoteDesktopTrackpadCursorSync()
    let point = Point(x: 100, y: 60)
    func overlay(enabled: Bool = true) -> RemoteDesktopCursorState? {
      screen.pointer.overlay(
        for: sync.cursor, included: included, in: screen.context, localCursorEnabled: enabled, touchSteering: trackpad)
    }
    for visible in [false, true] {
      let host = RemoteDesktopCursorState(x: 0.9, y: 0.8, visible: visible, shape: .ibeam)
      _ = sync.receiveHostCursor(host, at: 1, rttMs: 50, canControl: true)
      let target = try #require(screen.context.target(at: point))
      #expect(screen.send(.hover, at: point) == [.mouseMove(x: target.x, y: target.y)])
      sync.applyDirectPosition(x: target.x, y: target.y, at: 1.01)
      for echoed in [false, true] {
        if echoed { _ = sync.receiveHostCursor(host, at: 1.02, rttMs: 50, canControl: true) }
        #expect(sync.cursor.visible == visible)
        let local = overlay()
        let inFrame = included && visible
        #expect((local != nil) != inFrame)
        if !inFrame {
          #expect(local?.x == target.x && local?.y == target.y && local?.shape == .ibeam)
        }
        #expect((overlay(enabled: false) != nil) == !included)
      }
      screen.context.canControl = false
      _ = sync.receiveHostCursor(host, at: 1.03, rttMs: 50, canControl: false)
      #expect(screen.context.region == nil)
      #expect(overlay() == (visible && !included ? host : nil))
      screen.context.canControl = true
      sync.resetForDisplayChange()
      #expect(sync.cursor.visible)
    }
  }

  @Test func hidingToolbarExposesOnlyTheUncoveredPicture() throws {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    screen.context.viewport.covers = .init(bottom: 60, right: 72)
    let side = Point(x: 370, y: 80)
    let bottom = Point(x: 200, y: 155)
    #expect(screen.send(.hover, at: side).isEmpty && screen.send(.hover, at: bottom).isEmpty)
    screen.context.controls = .init(
      layout: screen.context.viewport.covers, safe: .init(bottom: 10, right: 12), toolbar: nil, floating: false)
    let target = try #require(screen.context.target(at: side))
    #expect(screen.send(.hover, at: side) == [.mouseMove(x: target.x, y: target.y)])
    #expect(screen.send(.buttons([.right], taps: 1), at: bottom).count == 1)
    _ = screen.send(.buttons([]), at: bottom)
    screen.context.keyboardTop = 145
    #expect(screen.send(.hover, at: bottom).isEmpty)
    #expect(screen.send(.hover, at: .init(x: 395, y: 80)).isEmpty)
    #expect(screen.send(.hover, at: side) == [.mouseMove(x: target.x, y: target.y)])
  }

  @Test func floatingToolbarLeavesBothSidesOfTheDesktopInteractive() throws {
    var screen = Screen()
    screen.zoomTablet()
    let bar = CGRect(x: 272, y: 684, width: 480, height: 64)
    let safe = RemoteDesktopViewport.Covers(top: 24, bottom: 20)
    let layout = screen.context.viewport.covers
    screen.context.controls = .init(layout: layout, safe: safe, toolbar: bar, floating: true)
    #expect(screen.context.region?.height == 724)
    for x in [124.0, 900.0] {
      let side = Point(x: x, y: 715)
      let target = try #require(screen.context.target(at: side))
      #expect(screen.send(.hover, at: side) == [.mouseMove(x: target.x, y: target.y)])
      #expect(screen.send(.buttons([.left], taps: 1), at: side).count == 1)
      #expect(screen.send(.buttons([]), at: side).count == 1)
      #expect(screen.send(.scroll(dx: 0, dy: 8, discrete: true, began: true), at: side).count == 1)
      _ = screen.send(.hover, at: .init(x: x, y: 680))
      #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
      _ = screen.send(.hover, at: .init(x: x, y: 744))
      #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) != nil)
    }
    let middle = Point(x: 500, y: 715)
    #expect(screen.context.target(at: middle) == nil)
    #expect(screen.send(.buttons([.left], taps: 1), at: middle).isEmpty)
    #expect(screen.send(.scroll(dx: 0, dy: 8, discrete: true, began: true), at: middle).isEmpty)
    screen.context.controls = .init(layout: layout, safe: safe, toolbar: nil, floating: true)
    #expect(screen.send(.hover, at: middle).count == 1)
    screen.context.keyboardTop = 400
    #expect(screen.send(.hover, at: middle).isEmpty)
  }

  @Test func edgePanFollowsTheToolbarTopOnlyDirectlyAboveIt() throws {
    var screen = Screen()
    screen.zoomTablet()
    let safe = RemoteDesktopViewport.Covers(top: 24, bottom: 20)
    let layout = screen.context.viewport.covers
    let bar = CGRect(x: 272, y: 684, width: 480, height: 64)
    screen.context.controls = .init(layout: layout, safe: safe, toolbar: bar, floating: true)
    let above = Point(x: 500, y: 680)
    func step() -> Pointer.Context? { screen.pointer.pan(in: screen.context, seconds: 1.0 / 60) }
    _ = screen.send(.buttons([.left], taps: 1), at: .init(x: 500, y: 400))
    _ = screen.send(.buttons([.left]), at: above)
    let first = try #require(step())
    #expect(abs(first.viewport.panY + 25.0 / 3) < 0.0001)
    screen.context = first
    #expect(screen.send(.scroll(dx: 0, dy: 8, discrete: true, began: true), at: above).count == 1)
    let second = try #require(step())
    #expect(second.viewport.panY < first.viewport.panY)
    _ = screen.send(.buttons([.left]), at: .init(x: 900, y: 680))
    #expect(step() == nil)
    _ = screen.send(.buttons([.left]), at: above)
    #expect(step() != nil)
    screen.context.controls = .init(layout: layout, safe: safe, toolbar: nil, floating: true)
    #expect(step() == nil)
    screen.context.keyboardTop = 684
    #expect(step() != nil)
    screen.context.keyboardTop = 400
    #expect(step() == nil)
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
    #expect(old.send(.buttons([])) == [button(.left, .up), button(.left, .doubleClick)])
  }

  @Test func clicksUseTheCurrentPointAndRestartAfterEdgePan() throws {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    let edge = Point(x: 398, y: 100)
    func click(_ taps: Int, at point: Point, count: Int) throws {
      let target = try #require(screen.context.target(at: point))
      let down = screen.send(.buttons([.left], taps: taps), at: point)
      screen.pointer.endHover()
      let up = screen.send(.buttons([]), at: point)
      #expect(down == [.mouseButton(button: .left, action: .down, x: target.x, y: target.y, clicks: count)])
      #expect(up == [.mouseButton(button: .left, action: .up, x: target.x, y: target.y, clicks: count)])
    }
    try click(1, at: edge, count: 1)
    for _ in 0..<6 {
      let next = screen.pointer.pan(in: screen.context, seconds: 1.0 / 60)
      screen.context = try #require(next)
      _ = screen.send(.hover, at: edge)
    }
    let moved = try #require(screen.context.target(at: edge))
    #expect(abs(moved.x - 0.81625) < 0.0001)
    try click(2, at: edge, count: 1)
    try click(3, at: .init(x: 397, y: 100), count: 2)
    try click(4, at: edge, count: 3)
  }

  @Test(arguments: [0.5, 1.0], [true, false])
  func slightMotionWithinAndBetweenPressesKeepsTheClickCount(offset: Double, counted: Bool) {
    for moveDuring in 0...2 {
      var screen = Screen(countsClicks: counted)
      var at = Self.center
      for taps in 1...4 {
        let count = counted ? taps : nil
        if moveDuring == 0 && taps == 2 {
          at.x += offset
          #expect(screen.send(.hover, at: at) == [.mouseMove(x: at.x / 400, y: 0.5)])
        }
        let time = Double(taps) / 10
        let down = screen.send(.buttons([.left], taps: taps, at: time), at: at)
        #expect(down == [.mouseButton(button: .left, action: .down, x: at.x / 400, y: 0.5, clicks: count)])
        if taps == moveDuring {
          at.x += offset
          if taps == 2 {
            #expect(screen.send(.buttons([.left], at: time + 0.02), at: at) == [.mouseMove(x: at.x / 400, y: 0.5)])
          }
        }
        var expected: [Event] = [.mouseButton(button: .left, action: .up, x: at.x / 400, y: 0.5, clicks: count)]
        if !counted && taps.isMultiple(of: 2) {
          expected.append(.mouseButton(button: .left, action: .doubleClick, x: at.x / 400, y: 0.5))
        }
        #expect(screen.send(.buttons([], at: time + 0.05), at: at) == expected)
      }
    }
  }

  @Test(arguments: [true, false])
  func draggingBySmallStepsAndBackBreaksTheRowButKeepsTheSelectionPress(counted: Bool) {
    var screen = Screen(countsClicks: counted)
    _ = screen.send(.buttons([.left], taps: 1))
    _ = screen.send(.buttons([]))
    let second = Event.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, clicks: counted ? 2 : nil)
    #expect(screen.send(.buttons([.left], taps: 2)) == [second])
    for dx in [1.0, 2, 3, 4, 5, 4, 3, 2, 1, 0] {
      let at = Point(x: 200 + dx, y: 100)
      #expect(screen.send(.buttons([.left]), at: at) == [.mouseMove(x: at.x / 400, y: 0.5)])
    }
    let release = Event.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5, clicks: counted ? 2 : nil)
    #expect(screen.send(.buttons([])) == [release])
    let first = Event.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, clicks: counted ? 1 : nil)
    #expect(screen.send(.buttons([.left], taps: 3)) == [first])
  }

  @Test(arguments: [1, 2, 3, 4], [false, true])
  func slowShortDragReleasesWithoutALegacyDoubleClick(distance: Int, counted: Bool) {
    var screen = Screen(countsClicks: counted)
    screen.context.video = .init(width: 2560, height: 1440)
    screen.context.screenWidth = 2560
    screen.context.container = .init(width: 640, height: 360)
    let start = Point(x: 320, y: 180)
    _ = screen.send(.buttons([.left], taps: 1, at: 1), at: start)
    _ = screen.send(.buttons([], at: 1.05), at: start)
    let down = screen.send(.buttons([.left], taps: 2, at: 1.1), at: start)
    #expect(down == [.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, clicks: counted ? 2 : nil)])
    for dx in 1...distance {
      let at = Point(x: start.x + Double(dx), y: start.y)
      let move = screen.send(.buttons([.left], at: 1.1 + Double(dx) * 0.2), at: at)
      #expect(move == [.mouseMove(x: at.x / 640, y: 0.5)])
    }
    let end = Point(x: start.x + Double(distance), y: start.y)
    let release = screen.send(.buttons([], at: 2.1), at: end)
    #expect(release == [.mouseButton(button: .left, action: .up, x: end.x / 640, y: 0.5, clicks: counted ? 2 : nil)])
    let next = screen.send(.buttons([.left], taps: counted ? 3 : 2, at: 2.2), at: end)
    #expect(next == [.mouseButton(button: .left, action: .down, x: end.x / 640, y: 0.5, clicks: counted ? 3 : nil)])
    #expect(
      screen.send(.buttons([], at: 2.25), at: end) == [
        .mouseButton(button: .left, action: .up, x: end.x / 640, y: 0.5, clicks: counted ? 3 : nil)
      ])
  }

  @Test func legacyDoubleClickIncludesTheTapDeadlineButNotALongPressThatReturns() {
    var screen = Screen(countsClicks: false)
    let up = Event.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5)
    let double = Event.mouseButton(button: .left, action: .doubleClick, x: 0.5, y: 0.5)
    _ = screen.send(.buttons([.left], taps: 1, at: 1))
    _ = screen.send(.buttons([], at: 1.05))
    _ = screen.send(.buttons([.left], taps: 2, at: 1.1))
    _ = screen.send(.buttons([.left], at: 1.2), at: .init(x: 204, y: 100))
    #expect(screen.send(.buttons([], at: 1.1 + RemoteDesktopTrackpadTouch.tapTime)) == [up, double])
    _ = screen.send(.buttons([.left], taps: 3, at: 1.6))
    _ = screen.send(.buttons([], at: 1.65))
    _ = screen.send(.buttons([.left], taps: 4, at: 1.7))
    _ = screen.send(.buttons([.left], at: 1.8), at: .init(x: 204, y: 100))
    #expect(screen.send(.buttons([], at: 2.7)) == [up])
  }

  /// UIKit can go on counting after the timeout, or start again at one.
  @Test(arguments: [1, 2], [true, false])
  func twoShortClicksAfterATimedOutPressMakeALegacyDoubleClick(timedOut: Int, startsAgain: Bool) {
    var screen = Screen(countsClicks: false)
    var time = 1.0
    let up = Event.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5)
    let double = Event.mouseButton(button: .left, action: .doubleClick, x: 0.5, y: 0.5)
    func press(_ taps: Int, for held: TimeInterval = 0.05) -> [Event] {
      let down = screen.send(.buttons([.left], taps: taps, at: time))
      #expect(down == [.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5)])
      let release = screen.send(.buttons([], at: time + held))
      time += held + 0.05
      return release
    }
    // The first two pairs are ordinary double clicks, with a single one between them.
    #expect([1, 2, 3, 4].map { press($0) } == [[up], [up, double], [up], [up, double]])
    time += 2
    if timedOut == 2 { #expect(press(1) == [up]) }
    #expect(press(timedOut, for: RemoteDesktopTrackpadTouch.tapTime + 0.1) == [up])
    let next = startsAgain ? 1 : timedOut + 1
    #expect((next..<next + 4).map { press($0) } == [[up], [up, double], [up], [up, double]])
  }

  @Test func legacyMacAddsDoubleClickOnlyAfterAnEvenUndraggedRelease() {
    let down = Event.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5)
    let up = Event.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5)
    let double = Event.mouseButton(button: .left, action: .doubleClick, x: 0.5, y: 0.5)
    for mac in [true, false] {
      var screen = Screen(countsClicks: false)
      screen.context.isMac = mac
      for count in 1...4 {
        #expect(screen.send(.buttons([.left], taps: count)) == [down])
        let events = screen.send(.buttons([]))
        #expect(events == (mac && count.isMultiple(of: 2) ? [up, double] : [up]))
      }
      #expect(screen.send(.buttons([])).isEmpty)
    }
    var dragged = Screen(countsClicks: false)
    _ = dragged.send(.buttons([.left], taps: 1))
    _ = dragged.send(.buttons([.left]), at: .init(x: 300, y: 150))
    _ = dragged.send(.buttons([]))
    _ = dragged.send(.buttons([.left], taps: 2))
    #expect(dragged.send(.buttons([])) == [up])
    for interruption in ["drag", "finger", "chord", "unplug"] {
      var screen = Screen(countsClicks: false)
      _ = screen.send(.buttons([.left], taps: 1))
      _ = screen.send(.buttons([]))
      #expect(screen.send(.buttons([.left], taps: 2)) == [down])
      switch interruption {
      case "drag":
        _ = screen.send(.buttons([.left]), at: .init(x: 300, y: 150))
        _ = screen.send(.buttons([.left]))
      case "finger": screen.pointer.fingerMoved()
      case "chord":
        _ = screen.send(.buttons([.left, .right]))
        _ = screen.send(.buttons([.left]))
      default:
        #expect(screen.pointer.release() == [.mouseButton(button: .left, action: .up)])
      }
      let release = screen.send(.buttons([]))
      let expected: [Event] =
        switch interruption {
        case "finger": [.mouseButton(button: .left, action: .up)]
        case "unplug": []
        default: [up]
        }
      #expect(release == expected)
    }
  }

  @Test(arguments: [RemoteDesktopModifier.shift, .meta])
  func legacyDoubleClickUsesScreenModifiersFromPressAndPhysicalKeysAtRelease(locked: RemoteDesktopModifier) {
    var screen = Screen(countsClicks: false)
    screen.sticky.lock(locked)
    let up = Event.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5)
    for taps in 1...2 {
      let down = Event.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, modifiers: [locked])
      #expect(screen.send(.buttons([.left], taps: taps)) == [down])
      let double = Event.mouseButton(button: .left, action: .doubleClick, x: 0.5, y: 0.5, modifiers: [locked])
      #expect(screen.send(.buttons([])) == (taps == 2 ? [up, double] : [up]))
    }
    #expect(screen.sticky.state(for: locked) == .locked)
    _ = screen.send(.buttons([.left], taps: 3))
    _ = screen.send(.buttons([]))
    screen.sticky.tap(.alt, at: 1)
    let pressed = screen.sticky.activeModifiers
    let fourth = screen.send(.buttons([.left], taps: 4), keys: [locked])
    #expect(fourth == [.mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, modifiers: pressed)])
    #expect(screen.sticky.state(for: .alt) == .off)
    screen.sticky.tap(.ctrl, at: 1.1)
    let release = screen.send(.buttons([]), keys: [.meta, .shift])
    let extra: RemoteDesktopModifier = locked == .meta ? .shift : .meta
    #expect(
      release == [
        .mouseButton(button: .left, action: .up, x: 0.5, y: 0.5, modifiers: [.meta, .shift]),
        .mouseButton(button: .left, action: .doubleClick, x: 0.5, y: 0.5, modifiers: pressed + [extra]),
      ])
    #expect(screen.sticky.state(for: .ctrl) == .armed)
    _ = screen.send(.buttons([.left], taps: 5))
    _ = screen.send(.buttons([]))
    _ = screen.send(.buttons([.left], taps: 6), keys: [.alt])
    #expect(
      screen.send(.buttons([])) == [
        up, .mouseButton(button: .left, action: .doubleClick, x: 0.5, y: 0.5, modifiers: [locked]),
      ])
    _ = screen.send(.buttons([.left], taps: 7))
    _ = screen.send(.buttons([]))
    _ = screen.send(.buttons([.left], taps: 8))
    _ = screen.send(.scroll(dx: 0, dy: 8, discrete: true, began: true))
    #expect(screen.send(.buttons([])) == [up])
  }

  @Test(arguments: [true, false])
  func lockedShiftDoesNotAddClicksOnWindowsOrCountingHosts(counted: Bool) {
    var screen = Screen(countsClicks: counted)
    screen.context.isMac = counted
    screen.sticky.lock(.shift)
    for taps in 1...2 {
      let count = counted ? taps : nil
      #expect(
        screen.send(.buttons([.left], taps: taps), keys: [.shift]) == [
          .mouseButton(button: .left, action: .down, x: 0.5, y: 0.5, modifiers: [.shift], clicks: count)
        ])
      #expect(screen.send(.buttons([])) == [.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5, clicks: count)])
    }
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

  @Test(arguments: [true, false], [Pointer.Button.left, .right])
  func dragMotionKeepsScrollingUntilRelease(discrete: Bool, button: Pointer.Button) {
    var screen = Screen()
    let clicks = button == .left ? 1 : nil
    let moved = Point(x: 201, y: 100)
    let more = Pointer.Action.scroll(dx: 0, dy: 8, discrete: discrete, began: false)
    #expect(
      screen.send(.buttons([button], taps: 1)) == [
        .mouseButton(button: button, action: .down, x: 0.5, y: 0.5, clicks: clicks)
      ])
    #expect(
      screen.send(.scroll(dx: 0, dy: 8, discrete: discrete, began: true)) == [
        .wheel(deltaX: 0, deltaY: -16, x: 0.5, y: 0.5)
      ])
    #expect(screen.send(.buttons([button]), at: moved) == [.mouseMove(x: 0.5025, y: 0.5)])
    #expect(screen.send(more, at: moved) == [.wheel(deltaX: 0, deltaY: -16, x: 0.5025, y: 0.5)])
    #expect(
      screen.send(.buttons([]), at: moved) == [
        .mouseButton(button: button, action: .up, x: 0.5025, y: 0.5, clicks: clicks)
      ])
    #expect(screen.send(more, at: moved).isEmpty)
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

  @Test(arguments: [false, true])
  func mouseTakeoverKeepsTheFirstHotspotAndPressPairAligned(press: Bool) throws {
    var screen = Screen()
    screen.zoomTablet()
    screen.context.viewport.pan(
      dx: 0, dy: -246, videoSize: screen.context.video, containerSize: screen.context.container)
    var sync = RemoteDesktopTrackpadCursorSync()
    let finger = try #require(screen.context.target(at: .init(x: 900, y: 680)))
    sync.applyDirectPosition(x: finger.x, y: finger.y, at: 1)
    screen.context.keyboardTop = 400
    screen.redraw(sync.cursor)
    #expect(screen.context.lift == 292)
    let start = Point(x: 900, y: 388)
    let target = try #require(screen.context.target(at: start))
    #expect(abs(target.y * 1080 - 1076.25) < 0.0001)
    if press {
      #expect(
        screen.send(.buttons([.left], taps: 1), at: start) == [
          .mouseButton(button: .left, action: .down, x: target.x, y: target.y, clicks: 1)
        ])
    } else {
      #expect(screen.send(.hover, at: start) == [.mouseMove(x: target.x, y: target.y)])
    }
    sync.applyDirectPosition(x: target.x, y: target.y, at: 2)
    screen.redraw(sync.cursor)
    #expect(screen.context.lift == 292)
    #expect(screen.context.target(at: start) == target)
    #expect(screen.context.target(at: .init(x: 900, y: 392))?.y == 1)
    #expect(screen.pointer.overlay(for: sync.cursor, included: false, in: screen.context) == sync.cursor)
    #expect(screen.pointer.pan(in: screen.context, seconds: 1.0 / 60) == nil)
    if press {
      #expect(
        screen.send(.buttons([]), at: start) == [
          .mouseButton(button: .left, action: .up, x: target.x, y: target.y, clicks: 1)
        ])
    }
  }

  @Test(arguments: ["leave", "finger", "outside", "unplug"], ["tap", "drag", "pending"])
  func touchAfterMouseUsesTheDesktopRowSeenAtTouchDown(exit: String, gesture: String) throws {
    var screen = Screen(countsClicks: gesture != "pending")
    screen.zoomTablet()
    screen.context.viewport.pan(
      dx: 0, dy: -246, videoSize: screen.context.video, containerSize: screen.context.container)
    var sync = RemoteDesktopTrackpadCursorSync()
    _ = screen.send(.hover, at: .init(x: 500, y: 680))
    screen.context.keyboardTop = 400
    screen.redraw(sync.cursor)
    #expect(screen.context.lift == 284)
    let high = Point(x: 500, y: 100)
    let moved = try #require(screen.context.target(at: high))
    _ = screen.send(.buttons([.left], taps: 1), at: high)
    sync.applyDirectPosition(x: moved.x, y: moved.y, at: 3)
    screen.pointer.endHover()
    screen.redraw(sync.cursor)
    #expect(screen.context.lift == 284)
    _ = screen.send(.buttons([]), at: high)
    _ = screen.send(.hover, at: high)
    let finger = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 500, y: 200))
    let seen = try #require(screen.context.target(at: finger.point))
    #expect(abs(seen.y * 1080 - 892.5) < 0.0001)
    switch exit {
    case "leave": screen.pointer.endHover()
    case "finger": screen.pointer.fingerMoved()
    case "outside": _ = screen.send(.hover, at: .init(x: 500, y: 420))
    default: _ = screen.pointer.release()
    }
    screen.redraw(sync.cursor)
    #expect(screen.pointer.location == nil && screen.context.lift == 284)
    var touch = RemoteDesktopCanvasTouch()
    let context = RemoteDesktopCanvasTouch.Context(
      isTrackpad: false, canControl: true, countsClicks: screen.pointer.countsClicks, viewport: screen.context.viewport,
      videoSize: screen.context.video, containerSize: screen.context.container, lift: screen.context.lift)
    #expect(touch.touchesBegan([finger], at: 4, in: context).isEmpty)
    #expect(screen.context.target(at: finger.point) == seen)
    if gesture == "drag" {
      let moved = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 560, y: 200))
      let drag = touch.touchesMoved([moved], at: 4.2, in: context)
      #expect(drag.first == .directDragDown(point: seen, order: .first))
      #expect(touch.touchesCancelled([moved], at: 4.25, in: context) == [.directDragUp(point: nil)])
      return
    }
    let actions = touch.touchesEnded([finger], at: 4.05, in: context)
    if gesture == "pending" {
      #expect(actions.isEmpty)
      let sample = screen.pointer.prepare(.buttons([.left], taps: 1), at: high, in: screen.context)
      #expect(touch.handOff(in: context) == [.desktopClick(point: seen)])
      let down = screen.pointer.handle(sample, modifiers: [], sticky: &screen.sticky)
      #expect(down == [.mouseButton(button: .left, action: .down, x: moved.x, y: moved.y)])
      #expect(touch.tick(at: 5, in: context).isEmpty)
    } else {
      #expect(actions == [.directClick(point: finger.point, order: .first)])
      for case .directClick(let point, let order) in actions {
        let target = screen.context.target(at: point)
        let sent = screen.pointer.fingerButton(
          .left, .click, at: target, order: order, onKey: false, modifiers: &screen.sticky, canControl: true)
        #expect(sent == .mouseButton(button: .left, action: .click, x: seen.x, y: seen.y, clicks: 1))
      }
    }
  }

  @Test func mouseLiftClampsAfterPinchAndSplitViewAndTracksKeyboardHeight() throws {
    var screen = Screen()
    screen.zoomTablet()
    screen.context.viewport.pan(
      dx: 0, dy: 246, videoSize: screen.context.video, containerSize: screen.context.container)
    let cursor = RemoteDesktopCursorState(x: 0.5, y: 0.5)
    _ = screen.send(.hover, at: .init(x: 900, y: 720))
    screen.context.keyboardTop = 400
    screen.redraw(cursor)
    #expect(screen.context.lift == 376)
    let anchor = Point(x: 500, y: 200)
    _ = screen.send(.hover, at: anchor)
    screen.redraw(cursor)
    #expect(screen.context.lift == 376)
    for scale in [1.1, 1.25] {
      screen.context.viewport.zoom(
        to: scale, anchor: .init(x: anchor.x, y: anchor.y + screen.context.lift),
        videoSize: screen.context.video, containerSize: screen.context.container)
      screen.redraw(cursor, layout: true)
      #expect(screen.context.lift == 284)
      #expect(screen.context.target(at: .init(x: 500, y: 396)) != nil)
    }
    screen.context.container.width = 640
    screen.redraw(cursor, layout: true)
    #expect(screen.context.lift == 209)
    let bottom = Point(x: 500, y: 396)
    let hit = try #require(screen.context.target(at: bottom))
    #expect(screen.send(.hover, at: bottom) == [.mouseMove(x: hit.x, y: hit.y)])
    screen.context.keyboardTop = 480
    screen.redraw(cursor)
    #expect(screen.context.lift == 129)
    screen.context.keyboardTop = 360
    screen.redraw(cursor)
    #expect(screen.context.lift == 131)
    screen.context.keyboardTop = 650
    screen.redraw(cursor)
    #expect(screen.context.lift == 0)
    #expect(screen.context.target(at: .init(x: 500, y: 630)) == nil)
    screen.context.keyboardTop = 400
    screen.redraw(cursor)
    #expect(screen.context.lift > 0)
    screen.context.keyboardTop = nil
    screen.redraw(cursor)
    #expect(screen.context.lift == 0)
  }

  @Test func steeringByFingerAboveTheKeyboardMovesTheLowerEdge() throws {
    var screen = Screen()
    screen.context.container = .init(width: 1024, height: 768)
    screen.context.video = .init(width: 1920, height: 1080)
    _ = screen.send(.hover, at: .init(x: 500, y: 640))
    screen.context.keyboardTop = 400
    screen.redraw(.init(x: 0.5, y: 0.5))
    let mouse = try #require(screen.context.region)
    #expect(screen.context.lift == 272 && mouse.y + mouse.height == 400)
    // The view hides the system pointer again only where this region differs from the last one.
    screen.pointer.fingerMoved()
    screen.redraw(.init(x: 0.5, y: 1), layout: true)
    let finger = try #require(screen.context.region)
    #expect(screen.context.lift == 280 && finger != mouse && finger.y + finger.height == 392)
    #expect(screen.context.target(at: .init(x: 500, y: 392))?.y == 1)
    #expect(screen.context.target(at: .init(x: 500, y: 396)) == nil)
  }

  @Test func keyboardEdgePanKeepsTheRowFor21FramesAndReachesTheBottom() throws {
    var screen = Screen()
    screen.zoomTablet()
    var sync = RemoteDesktopTrackpadCursorSync(cursor: .init(x: 0.25, y: 0.25))
    let start = Point(x: 500, y: 80)
    _ = screen.send(.hover, at: start)
    screen.context.keyboardTop = 400
    screen.redraw(sync.cursor)
    #expect(screen.context.lift == 0)
    _ = screen.send(.buttons([.left], taps: 1), at: start)
    let edge = Point(x: 1019, y: 370)
    func move(_ action: Pointer.Action, at point: Point) throws {
      let events = screen.send(action, at: point)
      let target = try #require(screen.context.target(at: point))
      #expect(events == [.mouseMove(x: target.x, y: target.y)])
      sync.applyDirectPosition(x: target.x, y: target.y, at: 1)
    }
    func tick(at point: Point) throws {
      let next = screen.pointer.pan(in: screen.context, seconds: 1.0 / 60)
      screen.context = try #require(next)
      screen.redraw(sync.cursor, layout: true)
      try move(.hover, at: point)
      screen.redraw(sync.cursor)
    }
    try move(.buttons([.left]), at: edge)
    for frame in 1...21 {
      if frame == 10 {
        let wheel = screen.send(.scroll(dx: 0, dy: 8, discrete: true, began: true), at: edge)
        #expect(wheel.count == 1)
      }
      let before = sync.cursor.x
      try tick(at: edge)
      #expect(sync.cursor.x > before && abs(sync.cursor.y * 1080 - 555) < 0.0001)
    }
    let bottom = Point(x: 1019, y: 396)
    try move(.buttons([.left]), at: bottom)
    for _ in 0..<120 {
      if screen.pointer.pan(in: screen.context, seconds: 1.0 / 60) == nil { break }
      try tick(at: bottom)
    }
    #expect(screen.pointer.pan(in: screen.context, seconds: 1.0 / 60) == nil)
    #expect(screen.context.target(at: .init(x: 1019, y: 400))?.y == 1)
    #expect(screen.context.target(at: bottom) != nil)
    let mouseLift = screen.context.lift
    screen.pointer.fingerMoved()
    screen.redraw(sync.cursor)
    #expect(screen.context.lift == mouseLift)
    screen.redraw(sync.cursor, layout: true)
    #expect(screen.context.lift > mouseLift)
  }

  @Test(arguments: [false, true])
  func stationaryMouseFollowsSplitViewAndReleasesAtTheVisiblePoint(drag: Bool) throws {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    screen.context.screenOrigin = .init(x: 50, y: 10)
    let start = Point(x: 300, y: 100)
    let press = screen.send(drag ? .buttons([.right], taps: 1) : .hover, at: start)
    #expect(press.count == 1 && screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
    screen.context.container.width = 240
    let outside = screen.pointer.relayout(in: screen.context)
    #expect(outside == nil && screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
    screen.context.container.width = 320
    screen.context.screenOrigin = .init(x: 32, y: 30)
    let point = Point(x: 318, y: 80)
    let target = try #require(screen.context.target(at: point))
    let resized = screen.pointer.relayout(in: screen.context)
    #expect(resized == target && screen.pointer.location == point)
    let next = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    screen.context = next
    let visible = try #require(next.target(at: point))
    #expect(visible.x > target.x)
    let overlay = screen.pointer.overlay(for: .init(x: 0, y: 0), included: false, in: next)
    #expect(overlay?.x == visible.x && overlay?.y == visible.y)
    if !drag {
      #expect(
        screen.send(.buttons([.right], taps: 1), at: point) == [
          .mouseButton(button: .right, action: .down, x: visible.x, y: visible.y)
        ])
    }
    #expect(
      screen.send(.buttons([]), at: point) == [
        .mouseButton(button: .right, action: .up, x: visible.x, y: visible.y)
      ])
    #expect(screen.pointer.release().isEmpty)
  }

  @Test func rightHalfSplitViewTracksStationaryMouseInScreenCoordinates() throws {
    let screenWidth = 1024.0
    func rightSplit(left: Double) -> Screen {
      var screen = Screen()
      screen.context.viewport = .init(scale: 2)
      screen.context.container = .init(width: screenWidth - left, height: 256)
      screen.context.screenOrigin = .init(x: left, y: 0)
      return screen
    }
    func moveLeftEdge(of screen: inout Screen, to left: Double) {
      screen.context.container.width = screenWidth - left
      screen.context.screenOrigin = .init(x: left, y: 0)
    }

    // Screen x = 820: narrowing left edge 512 -> 704 (width 320) lands at view x = 116, not near an edge.
    var middle = rightSplit(left: 512)
    let middleStart = Point(x: 820 - 512, y: 100)
    let middleInitial = try #require(middle.context.target(at: middleStart))
    #expect(middle.send(.hover, at: middleStart).count == 1)
    moveLeftEdge(of: &middle, to: 704)
    let middleExpected = Point(x: 116, y: 100)
    let middleTarget = try #require(middle.context.target(at: middleExpected))
    #expect(middle.pointer.relayout(in: middle.context) == middleTarget)
    #expect(middle.pointer.location == middleExpected)
    #expect(middle.pointer.pan(in: middle.context, seconds: 0.016) == nil)
    moveLeftEdge(of: &middle, to: 512)
    #expect(middle.pointer.relayout(in: middle.context) == middleInitial)
    #expect(middle.pointer.location == middleStart)

    // Screen x = 710: narrowing left edge 512 -> 704 hugs the left edge (x = 6) and pans left.
    var edge = rightSplit(left: 512)
    let edgeStart = Point(x: 710 - 512, y: 100)
    let edgeInitial = try #require(edge.context.target(at: edgeStart))
    #expect(edge.send(.hover, at: edgeStart).count == 1)
    moveLeftEdge(of: &edge, to: 704)
    let edgePoint = Point(x: 6, y: 100)
    let beforePan = try #require(edge.context.target(at: edgePoint))
    #expect(edge.pointer.relayout(in: edge.context) == beforePan)
    #expect(edge.pointer.location == edgePoint)
    let panned = try #require(edge.pointer.pan(in: edge.context, seconds: 0.016))
    let afterPan = try #require(panned.target(at: edgePoint))
    #expect(panned.viewport.panX > 0 && afterPan.x < beforePan.x)
    moveLeftEdge(of: &edge, to: 512)
    #expect(edge.pointer.relayout(in: edge.context) == edgeInitial)
    #expect(edge.pointer.location == edgeStart)

    // Screen x = 600: narrowing left edge 512 -> 704 leaves the pointer outside the window until widened back.
    var outside = rightSplit(left: 512)
    let outsideStart = Point(x: 600 - 512, y: 100)
    let outsideInitial = try #require(outside.context.target(at: outsideStart))
    #expect(outside.send(.hover, at: outsideStart).count == 1)
    moveLeftEdge(of: &outside, to: 704)
    #expect(outside.pointer.relayout(in: outside.context) == nil)
    #expect(outside.pointer.location == nil)
    #expect(outside.pointer.pan(in: outside.context, seconds: 0.016) == nil)
    #expect(outside.pointer.overlay(for: .init(x: 0, y: 0), included: false, in: outside.context) == nil)
    moveLeftEdge(of: &outside, to: 512)
    #expect(outside.pointer.relayout(in: outside.context) == outsideInitial)
    #expect(outside.pointer.location == outsideStart)
  }

  @Test(arguments: ["leave", "finger", "display", "control", "outside"])
  func wideningTheWindowCannotRestoreADepartedMouse(_ exit: String) {
    var screen = Screen()
    screen.context.viewport = .init(scale: 2)
    _ = screen.send(.hover, at: .init(x: 398, y: 100))
    screen.context.container.width = 300
    _ = screen.pointer.relayout(in: screen.context)
    switch exit {
    case "leave": screen.pointer.endHover()
    case "finger": screen.pointer.fingerMoved()
    case "display": _ = screen.pointer.release()
    case "control":
      screen.context.canControl = false
      _ = screen.pointer.relayout(in: screen.context)
      screen.context.canControl = true
    default: _ = screen.send(.hover, at: .init(x: 360, y: 100))
    }
    screen.context.container.width = 400
    let restored = screen.pointer.relayout(in: screen.context)
    #expect(restored == nil && screen.pointer.location == nil)
    #expect(screen.pointer.pan(in: screen.context, seconds: 0.016) == nil)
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
    #expect(fast.viewport.panX < slow.viewport.panX && slow.viewport.panX < 0)
    screen.context = fast
    for _ in 0..<120 {
      guard let next = screen.pointer.pan(in: screen.context, seconds: 0.016) else { break }
      screen.context = next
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
    screen.context = first
    let bottom = Point(x: 398, y: 198)
    _ = screen.send(.buttons([.right]), at: bottom)
    let drag = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    #expect(drag.viewport.panX < first.viewport.panX && drag.viewport.panY < first.viewport.panY)
    screen.context = drag
    _ = screen.send(.buttons([]), at: bottom)
    _ = screen.send(.scroll(dx: 0, dy: 1, discrete: true, began: true), at: edge)
    let wheel = try #require(screen.pointer.pan(in: screen.context, seconds: 0.016))
    #expect(wheel.viewport.panX < drag.viewport.panX && wheel.viewport.panY == drag.viewport.panY)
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

  @Test(arguments: [false, true])
  func handoffFreezesBothDesktopPointsBeforeKeyboardLift(trackpad: Bool) {
    var screen = Screen(countsClicks: false)
    var touch = RemoteDesktopCanvasTouch()
    var context = RemoteDesktopCanvasTouch.Context(
      isTrackpad: trackpad, canControl: true, videoSize: screen.context.video,
      containerSize: screen.context.container, lift: 10, cursor: .init(x: 0.125, y: 0.375))
    let finger = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 100, y: 90))
    _ = touch.touchesBegan([finger], at: 1, in: context)
    #expect(touch.touchesEnded([finger], at: 1.05, in: context).isEmpty)
    context.lift = 0
    context.cursor = .init(x: 0.8, y: 0.9)
    context.viewport = .init(scale: 2)
    screen.context.viewport = context.viewport
    let sample = screen.pointer.prepare(.buttons([.left], taps: 1), at: .init(x: 300, y: 100), in: screen.context)
    #expect(sample.takesOver)
    let actions = touch.handOff(in: context)
    let first = trackpad ? Point(x: 0.125, y: 0.375) : Point(x: 0.25, y: 0.5)
    #expect(actions == [.desktopClick(point: first)])
    var events: [Event] = []
    for case .desktopClick(let point) in actions {
      if let click = screen.pointer.fingerButton(
        .left, .click, at: point, order: .first, onKey: false, modifiers: &screen.sticky, canControl: true)
      {
        events.append(click)
      }
      screen.context.lift = 60
    }
    events += screen.pointer.handle(sample, modifiers: [], sticky: &screen.sticky)
    #expect(
      events == [
        .mouseButton(button: .left, action: .click, x: first.x, y: first.y),
        .mouseButton(button: .left, action: .down, x: 0.625, y: 0.5),
      ])
    #expect(touch.tick(at: 2, in: context).isEmpty && !touch.needsClock)
  }

  @Test(arguments: [false, true])
  func handoffDropsHeldFingerAndKeepsOnlyCompletedTap(trackpad: Bool) {
    let context = RemoteDesktopCanvasTouch.Context(
      isTrackpad: trackpad, canControl: true, cursor: .init(x: 0.5, y: 0.5))
    let finger = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 200, y: 200))
    let second = RemoteDesktopCanvasTouch.Finger(id: 2, point: .init(x: 201, y: 201))
    for tapped in [true, false] {
      var touch = RemoteDesktopCanvasTouch()
      if tapped {
        _ = touch.touchesBegan([finger], at: 1, in: context)
        _ = touch.touchesEnded([finger], at: 1.03, in: context)
      }
      _ = touch.touchesBegan([second], at: 1.1, in: context)
      let actions = touch.handOff(in: context)
      #expect(actions == (tapped ? [.desktopClick(point: .init(x: 0.5, y: 0.5))] : []))
      #expect(!touch.hasActiveFingers && !touch.needsClock)
      #expect(touch.touchesEnded([second], at: 1.12, in: context).isEmpty)
      #expect(touch.tick(at: 2, in: context).isEmpty)
    }
    var buffered = RemoteDesktopCanvasTouch()
    _ = buffered.touchesBegan([finger], at: 1, in: context)
    _ = buffered.touchesMoved([.init(id: 1, point: .init(x: 260, y: 200))], at: 1.02, in: context)
    #expect(buffered.handOff(in: context).isEmpty)
    #expect(!buffered.needsClock)
  }

  @Test func handoffReleasesSentDragAndIgnoresStaleMouseEdges() {
    var touch = RemoteDesktopCanvasTouch()
    let context = RemoteDesktopCanvasTouch.Context(isTrackpad: false, canControl: true)
    _ = touch.touchesBegan([.init(id: 1, point: .init(x: 200, y: 200))], at: 1, in: context)
    let drag = touch.touchesMoved([.init(id: 1, point: .init(x: 260, y: 200))], at: 1.2, in: context)
    #expect(drag.contains(.directDragDown(point: .init(x: 0.5, y: 0.5), order: .first)))
    #expect(touch.handOff(in: context) == [.directDragUp(point: nil)])
    #expect(touch.handOff(in: context).isEmpty)
    let screen = Screen()
    for action in [Pointer.Action.buttons([]), .scroll(dx: 0, dy: 8, discrete: false, began: false)] {
      #expect(!screen.pointer.prepare(action, at: Self.center, in: screen.context).takesOver)
    }
    var key = RemoteDesktopLeftKey()
    _ = key.down(.paired, at: 1)
    #expect(key.handOff().isEmpty)
    _ = key.down(.paired, at: 2)
    _ = key.up(at: 2.05)
    _ = key.down(.paired, at: 2.1)
    #expect(key.handOff() == [.click])
    #expect(key.deadline == nil)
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

  @Test(arguments: [false, true])
  func keyboardFinishesTapBeforeReverseKeyUps(withMouse: Bool) {
    var keyboard = RemoteDesktopHardwareKeys()
    var screen = Screen(countsClicks: false)
    var touch = RemoteDesktopCanvasTouch()
    var queue = RemoteDesktopInputQueue()
    let context = RemoteDesktopCanvasTouch.Context(isTrackpad: false, canControl: true)
    let finger = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 200, y: 200))
    let held: [RemoteDesktopModifier] = [.ctrl, .shift]
    if withMouse { _ = screen.send(.hover, keys: held) }
    // The field forwards special keys with flags, never a standalone down for the flags themselves.
    for usage in [224, 225] {
      let modifier = keyboard.event(usage: usage, action: .down, modifiers: held, composing: false, canControl: true)
      #expect(modifier == nil)
    }
    for (usage, code) in [(80, "ArrowLeft"), (43, "Tab"), (80, "ArrowLeft")] {
      let down = keyboard.event(
        usage: usage, action: .down, special: code, modifiers: held, composing: false, canControl: true)
      #expect(down == .key(code: code, action: .down, modifiers: held))
    }
    _ = touch.touchesBegan([finger], at: 1, in: context)
    _ = touch.touchesEnded([finger], at: 1.02, in: context)
    let releases = keyboard.releaseAll {
      for case .desktopClick(let point) in touch.handOff(in: context) {
        if let click = screen.pointer.fingerButton(
          .left, .click, at: point, order: .first, onKey: false, modifiers: &screen.sticky, canControl: true)
        {
          queue.add(click)
        }
      }
    }
    for event in releases { queue.add(event) }
    #expect(queue.next() == .mouseButton(button: .left, action: .click, x: 0.5, y: 0.5))
    #expect(queue.next() == .key(code: "Tab", action: .up))
    #expect(queue.next() == .key(code: "ArrowLeft", action: .up))
    #expect(queue.isEmpty && keyboard.releaseAll().isEmpty)
    let late = keyboard.event(usage: 80, action: .up, modifiers: [], composing: false, canControl: true)
    #expect(late == nil && touch.tick(at: 2, in: context).isEmpty)
  }

  @Test(arguments: [true, false])
  func keyboardKeepsTheMousePressAndItsOwnDragOrigin(counted: Bool) {
    for (down, move) in [(303.0, 306.0), (304.0, 299.0)] {
      var screen = Screen(countsClicks: counted)
      let first = Point(x: 300, y: 100)
      _ = screen.send(.buttons([.left], taps: 1), at: first)
      _ = screen.send(.buttons([]), at: first)
      screen.pointer.keyboardOpened()
      let second = Point(x: down, y: 100)
      let clicks = counted ? 2 : nil
      #expect(
        screen.send(.buttons([.left], taps: 2), at: second) == [
          .mouseButton(button: .left, action: .down, x: down / 400, y: 0.5, clicks: clicks)
        ])
      screen.pointer.keyboardOpened()
      #expect(screen.send(.buttons([.left]), at: .init(x: move, y: 100)) == [.mouseMove(x: move / 400, y: 0.5)])
      var expected: [Event] = [.mouseButton(button: .left, action: .up, x: down / 400, y: 0.5, clicks: clicks)]
      if !counted && abs(move - down) <= 4 {
        expected.append(.mouseButton(button: .left, action: .doubleClick, x: down / 400, y: 0.5))
      }
      #expect(screen.send(.buttons([]), at: second) == expected)
    }
  }

  @Test func keyboardPreservesPairsAndDropsOnlyUnsentLegacyDowns() {
    var inputs = RemoteDesktopInputQueue()
    let enter = Event.key(code: "Enter", action: .down)
    let enterUp = Event.key(code: "Enter", action: .up)
    let tab = Event.key(code: "Tab", action: .down)
    let tabUp = Event.key(code: "Tab", action: .up)
    inputs.add(enter)
    #expect(inputs.next() == enter)
    for event in [enter, tab, tabUp, .text("keep"), tab, tab] { inputs.add(event) }
    let releases = inputs.releaseKeyboardKeys([tabUp, enterUp])
    #expect(releases == [enterUp])
    for release in releases { inputs.add(release) }
    for event in [tab, tabUp, .text("keep"), enterUp] { #expect(inputs.next() == event) }
    #expect(inputs.isEmpty)
  }

  @Test func keyboardDropsOldModifiersUntilTheyAreReleased() {
    var screen = Screen(countsClicks: false)
    let held: [RemoteDesktopModifier] = [.ctrl, .shift]
    let wheel = Pointer.Action.scroll(dx: 0, dy: 5, discrete: false, began: true)
    #expect(screen.send(wheel, keys: held).count == 5)
    screen.pointer.keyboardOpened()
    #expect(
      screen.send(.buttons([.left], taps: 1), keys: held) == [
        .mouseButton(button: .left, action: .down, x: 0.5, y: 0.5)
      ])
    #expect(screen.send(.buttons([]), keys: held) == [.mouseButton(button: .left, action: .up, x: 0.5, y: 0.5)])
    #expect(screen.send(wheel, keys: held) == [.wheel(deltaX: 0, deltaY: -10, x: 0.5, y: 0.5)])
    screen.pointer.noteModifiers([.shift])
    #expect(
      screen.send(wheel, keys: held) == [
        .key(code: "MetaLeft", action: .down), .wheel(deltaX: 0, deltaY: -10, x: 0.5, y: 0.5),
        .key(code: "MetaLeft", action: .up),
      ])
    _ = screen.send(.hover)
    #expect(screen.send(wheel, keys: held).count == 5)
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
