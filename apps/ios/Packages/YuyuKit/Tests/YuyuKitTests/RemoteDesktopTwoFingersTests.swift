import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopTwoFingersTests {
  typealias Point = RemoteDesktopTwoFingers.Point

  /// Two fingers centered at `(x, y)` separated horizontally by `span` points.
  private static func pair(x: Double = 200, y: Double = 200, span: Double = 60) -> (Point, Point) {
    (Point(x: x - span / 2, y: y), Point(x: x + span / 2, y: y))
  }

  // MARK: - Slide vs Pinch Disambiguation

  @Test(arguments: [40.0, 80.0])
  func fingersWhoseDistanceDriftsWhileSlidingOnlySlide(endSpan: Double) {
    var fingers = RemoteDesktopTwoFingers()
    let start = Self.pair(y: 300, span: 60)
    fingers.land(start.0, start.1, at: 10.0)

    var totalDy = 0.0
    var totalDx = 0.0
    let steps = 100
    for i in 1...steps {
      let t = Double(i) / Double(steps)
      let current = Self.pair(y: 300 - 200 * t, span: 60 + (endSpan - 60) * t)
      if let step = fingers.move(current.0, current.1, at: 10.0 + t) {
        #expect(fingers.kind == .slide)
        totalDx += step.dx
        totalDy += step.dy
      }
    }
    #expect(fingers.kind == .slide)
    #expect(abs(totalDx) < 1e-9)
    // First 10 pt decide the gesture; remaining 190 pt scroll smoothly without a jump.
    #expect(abs(totalDy - (-190.0)) < 1e-6)
  }

  @Test func fingersThatSpreadOnlyPinchAndCarryMidpointAlong() {
    var fingers = RemoteDesktopTwoFingers()
    let start = Self.pair(x: 200, y: 200, span: 60)
    fingers.land(start.0, start.1, at: 10.0)

    var zoom = 1.0
    for i in 1...30 {
      let t = Double(i) / 30.0
      let current = Self.pair(x: 200, y: 200, span: 60 + 70 * t)
      if let step = fingers.move(current.0, current.1, at: 10.0 + 0.3 * t) {
        #expect(fingers.kind == .pinch)
        zoom *= step.factor
      }
    }
    #expect(fingers.kind == .pinch)
    // Zoom starts once spread crosses 10 pt (at span 70), so final zoom is 130 / 70.
    #expect(abs(zoom - 130.0 / 70.0) < 1e-9)

    // Sliding far afterwards keeps pinch intent and carries the pan delta.
    var panX = 0.0
    var panY = 0.0
    for i in 1...30 {
      let t = Double(i) / 30.0
      let current = Self.pair(x: 200 - 40 * t, y: 200 + 5 * t, span: 130)
      if let step = fingers.move(current.0, current.1, at: 10.3 + 0.3 * t) {
        #expect(fingers.kind == .pinch)
        panX += step.dx
        panY += step.dy
      }
    }
    #expect(abs(panX - (-40.0)) < 1e-9)
    #expect(abs(panY - 5.0) < 1e-9)
  }

  @Test func disambiguationUsesPointsNotSpanRatioRegardlessOfInitialSpan() {
    for span in [25.0, 60.0, 300.0] {
      for (slid, spread, expected) in [
        (12.0, 8.0, RemoteDesktopTwoFingers.Kind.slide),
        (12.0, -8.0, .slide),
        (8.0, 12.0, .pinch),
        (8.0, -12.0, .pinch),
        (9.0, 9.0, nil),
        (9.9, 0.0, nil),
        (0.0, 9.9, nil),
        (12.0, 12.0, nil),
      ] as [(Double, Double, RemoteDesktopTwoFingers.Kind?)] {
        var fingers = RemoteDesktopTwoFingers()
        let p0 = Self.pair(y: 200, span: span)
        fingers.land(p0.0, p0.1, at: 1.0)
        let p1 = Self.pair(y: 200 - slid, span: span + spread)
        let step = fingers.move(p1.0, p1.1, at: 1.1)
        #expect(fingers.kind == expected, "span=\(span) slid=\(slid) spread=\(spread)")
        #expect((step != nil) == (expected != nil))
      }
    }
  }

  @Test func intentStaysLockedAcrossFingerReplacementUntilReset() {
    var fingers = RemoteDesktopTwoFingers()
    let p0 = Self.pair(y: 300, span: 60)
    fingers.land(p0.0, p0.1, at: 10.0)
    let p1 = Self.pair(y: 280, span: 60)
    let first = fingers.move(p1.0, p1.1, at: 10.1)
    #expect(fingers.kind == .slide)
    #expect(abs((first?.dy ?? 0) - (-10.0)) < 1e-9)

    // Wide spread does not turn a slide into a pinch.
    let p2 = Self.pair(y: 280, span: 180)
    _ = fingers.move(p2.0, p2.1, at: 10.2)
    #expect(fingers.kind == .slide)

    // Replacing a finger re-lands without losing slide intent.
    fingers.land(Point(x: 120, y: 260), Point(x: 320, y: 100), at: 10.4)
    #expect(fingers.kind == .slide)
    let afterLand = fingers.move(Point(x: 120, y: 240), Point(x: 320, y: 80), at: 10.5)
    #expect(abs((afterLand?.dy ?? 0) - (-20.0)) < 1e-9)

    // Reset allows the next touch to decide anew.
    fingers.reset()
    #expect(fingers.kind == nil)
    let q0 = Self.pair(y: 200, span: 60)
    fingers.land(q0.0, q0.1, at: 11.0)
    let q1 = Self.pair(y: 200, span: 120)
    _ = fingers.move(q1.0, q1.1, at: 11.1)
    #expect(fingers.kind == .pinch)
  }

  @Test func firstStepStartsAtClearDistanceForAnyStepSize() {
    for stepSize in [0.5, 2.0, 7.0, 25.0] {
      var slideFingers = RemoteDesktopTwoFingers()
      var pinchFingers = RemoteDesktopTwoFingers()
      let start = Self.pair(y: 300, span: 60)
      slideFingers.land(start.0, start.1, at: 0)
      pinchFingers.land(start.0, start.1, at: 0)

      var slideDy = 0.0
      var zoom = 1.0
      var gone = 0.0
      var t = 0.0
      while gone < 100.0 {
        gone = min(100.0, gone + stepSize)
        t += 0.01
        let s = Self.pair(y: 300 - gone, span: 60)
        if let step = slideFingers.move(s.0, s.1, at: t) { slideDy += step.dy }
        let p = Self.pair(y: 300, span: 60 + gone)
        if let step = pinchFingers.move(p.0, p.1, at: t) { zoom *= step.factor }
      }
      #expect(slideFingers.kind == .slide)
      #expect(abs(slideDy - (-90.0)) < 1e-6, "stepSize=\(stepSize)")
      #expect(pinchFingers.kind == .pinch)
      #expect(abs(zoom - 160.0 / 70.0) < 1e-6, "stepSize=\(stepSize)")
    }
  }

  // MARK: - Release Speed & Glide

  @Test func releaseVelocityMatchesFingerSpeedAndSlowsWhenResting() {
    func releaseSpeed(restSeconds: Double) -> Point {
      var fingers = RemoteDesktopTwoFingers()
      let start = Self.pair(y: 300)
      fingers.land(start.0, start.1, at: 10.0)
      // 1 pt/ms upward over 100 ms.
      for i in 1...10 {
        let p = Self.pair(y: 300 - Double(i) * 10)
        _ = fingers.move(p.0, p.1, at: 10.0 + Double(i) * 0.01)
      }
      return fingers.lift(at: 10.1 + restSeconds)
    }

    // Immediate lift or lift within one frame (16 ms) preserves full speed.
    #expect(abs(releaseSpeed(restSeconds: 0.0).y - (-1.0)) < 1e-9)
    #expect(abs(releaseSpeed(restSeconds: 0.016).y - (-1.0)) < 1e-9)

    // Resting before lift reduces release speed, then drops to zero.
    let soon = -releaseSpeed(restSeconds: 0.016).y
    let later = -releaseSpeed(restSeconds: 0.030).y
    let late = -releaseSpeed(restSeconds: 0.045).y
    let stopped = -releaseSpeed(restSeconds: 0.100).y
    #expect(soon > later && later > late && late > 0)
    #expect(stopped == 0)
  }

  @Test func lateBatchedTouchesDoNotInflateReleaseSpeed() {
    var fingers = RemoteDesktopTwoFingers()
    let start = Self.pair(y: 400)
    fingers.land(start.0, start.1, at: 10.0)
    for i in 1...10 {
      let p = Self.pair(y: 400 - Double(i) * 10)
      _ = fingers.move(p.0, p.1, at: 10.0 + Double(i) * 0.01)
    }
    // 100 ms stall, then 10 updates arrive with the same timestamp (100 pt over 100 ms = 1 pt/ms).
    for i in 1...10 {
      let p = Self.pair(y: 300 - Double(i) * 10)
      _ = fingers.move(p.0, p.1, at: 10.2)
    }
    let speed = fingers.lift(at: 10.201)
    #expect(abs(speed.y - (-1.0)) < 1e-6)
  }

  @Test func slowSlideEmitsWholeUnitsWhoseSumMatchesFingerTravel() {
    for (isMac, scale) in [(true, 4.0), (false, 1.6)] {
      var fingers = RemoteDesktopTwoFingers()
      var scroll = RemoteDesktopScroll()
      let start = Self.pair(y: 300)
      fingers.land(start.0, start.1, at: 10.0)

      // 10 pt/s for 3 seconds = 30 pt total (first 10 pt decide, 20 pt scroll).
      var wheels: [Double] = []
      let ticks = 180
      for i in 1...ticks {
        let t = Double(i) / Double(ticks)
        let p = Self.pair(y: 300 - 30 * t)
        if let step = fingers.move(p.0, p.1, at: 10.0 + 3.0 * t) {
          let unit = scroll.by(x: -step.dx * scale, y: -step.dy * scale)
          if unit.y != 0 { wheels.append(unit.y) }
        }
      }
      #expect(!wheels.isEmpty)
      #expect(wheels.allSatisfy { $0.rounded() == $0 && $0 > 0 })
      let total = wheels.reduce(0, +)
      #expect(abs(total - 20.0 * scale) <= 1.0, "mac=\(isMac) total=\(total)")

      // Back and forth cancels fractional remainder cleanly.
      scroll.stop()
      var net = 0.0
      for _ in 0..<20 {
        net += scroll.by(x: 0, y: 0.7).y
        net += scroll.by(x: 0, y: -0.7).y
      }
      #expect(abs(net) <= 1.0)
    }
  }

  @Test func glideDeceleratesSmoothlyToStopAndMatchesExactIntegral() {
    let expectedDistance = (1.0 - RemoteDesktopScroll.slowest) / RemoteDesktopScroll.friction
    for frameRate in [60.0, 120.0] {
      var scroll = RemoteDesktopScroll()
      scroll.release(speed: Point(x: 0, y: -1.0), at: 10.0)
      #expect(scroll.isGliding)

      // First frame timestamp earlier than release does not move backwards or lose distance.
      let early = scroll.glide(at: 9.99)
      #expect(early.x == 0 && early.y == 0)
      #expect(scroll.isGliding)

      var time = 10.0
      var steps: [Double] = []
      var total = 0.0
      let dt = 1.0 / frameRate
      for _ in 0..<500 {
        guard scroll.isGliding else { break }
        time += dt
        let step = scroll.glide(at: time)
        steps.append(-step.y)
        total += -step.y
      }
      #expect(!scroll.isGliding)
      #expect(steps.count > 10)
      for i in 1..<steps.count {
        #expect(steps[i] <= steps[i - 1] + 1e-12)
      }
      #expect(abs(total - expectedDistance) < 1.0, "hz=\(frameRate) total=\(total)")
    }
  }

  @Test func glideCapsSpeedAndStopsImmediatelyWhenCancelled() {
    var capped = RemoteDesktopScroll()
    capped.release(speed: Point(x: 0, y: -50.0), at: 1.0)
    let first = capped.glide(at: 1.016)
    let maxStep =
      RemoteDesktopScroll.fastest * (1 - exp(-RemoteDesktopScroll.friction * 16)) / RemoteDesktopScroll.friction
    #expect(abs(-first.y - maxStep) < 1e-6)

    #expect(capped.stop() == true)
    #expect(!capped.isGliding)
    #expect(capped.stop() == false)
    #expect(capped.glide(at: 1.032) == Point(x: 0, y: 0))

    // Huge single step is clamped and non-finite inputs never poison remainder.
    var scroll = RemoteDesktopScroll()
    #expect(scroll.by(x: .nan, y: .infinity) == Point(x: 0, y: 0))
    #expect(scroll.by(x: 0, y: 30_000).y == RemoteDesktopScroll.longestStep)
    #expect(scroll.by(x: 0, y: -30_000).y == -RemoteDesktopScroll.longestStep)
    #expect(scroll.by(x: 0, y: 1.2).y == 1.0)
  }

  // MARK: - Scroll Scale

  @Test func scrollScaleMatchesDisplayWidthZoomAndHostOS() {
    #expect(abs(desktopScrollScale(screenWidth: 1600, shownWidth: 400, isMac: true) - 4.0) < 1e-9)
    #expect(abs(desktopScrollScale(screenWidth: 1600, shownWidth: 800, isMac: true) - 2.0) < 1e-9)
    #expect(abs(desktopScrollScale(screenWidth: 3200, shownWidth: 400, isMac: true) - 8.0) < 1e-9)
    #expect(abs(desktopScrollScale(screenWidth: 1600, shownWidth: 400, isMac: false) - 1.6) < 1e-9)

    let retina = RemoteDesktopDisplay(id: 0, index: 0, name: "Built-in", width: 3840, height: 2160, scaleFactor: 2.0)
    #expect(abs(desktopScrollScale(display: retina, shownWidth: 400, isMac: true) - 4.8) < 1e-9)
    #expect(abs(desktopScrollScale(display: retina, shownWidth: 800, isMac: true) - 2.4) < 1e-9)
    #expect(abs(desktopScrollScale(display: retina, shownWidth: 400, isMac: false) - 1.92) < 1e-9)

    // Missing, zero, negative, non-finite or absurd widths fall back to 1920.
    let usual = desktopScrollScale(display: nil, shownWidth: 400, isMac: true)
    #expect(abs(usual - 4.8) < 1e-9)
    for badWidth in [0.0, -1600, 1, 99, 1e9, .nan, .infinity, -.infinity] {
      #expect(abs(desktopScrollScale(screenWidth: badWidth, shownWidth: 400, isMac: true) - usual) < 1e-9)
    }
    for badScale in [0.0, -2.0, .nan, .infinity, 1e-300] {
      let broken = RemoteDesktopDisplay(id: 1, index: 1, name: "Bad", width: 2560, height: 1440, scaleFactor: badScale)
      #expect(abs(desktopScrollScale(display: broken, shownWidth: 400, isMac: true) - usual) < 1e-9)
    }
    // Missing or invalid shown width returns 0 rather than NaN or infinity.
    for badShown in [0.0, -10.0, 0.5, .nan, .infinity, -.infinity] {
      #expect(desktopScrollScale(screenWidth: 1920, shownWidth: badShown, isMac: true) == 0)
    }
  }
}

@Suite struct RemoteDesktopCanvasTouchTests {
  typealias Point = RemoteDesktopCanvasTouch.Point
  typealias Finger = RemoteDesktopCanvasTouch.Finger
  typealias Action = RemoteDesktopCanvasTouch.Action
  typealias Context = RemoteDesktopCanvasTouch.Context

  /// Test harness mirroring a 400x400 canvas displaying a 16:9 stream (picture rect 400x225 at y=87.5).
  struct Harness {
    var engine: RemoteDesktopCanvasTouch
    var context: Context
    var time: TimeInterval = 10.0
    var actions: [Action] = []
    var canvasTrackpadFollowing = false
    private var active: [Finger] = []

    init(
      isTrackpad: Bool = true,
      canControl: Bool = true,
      countsClicks: Bool = false,
      isMac: Bool = true,
      screenWidth: Double = 1600
    ) {
      self.engine = RemoteDesktopCanvasTouch(countsClicks: countsClicks)
      self.context = Context(
        isTrackpad: isTrackpad,
        canControl: canControl,
        countsClicks: countsClicks,
        holdsMouseKey: false,
        isMac: isMac,
        screenWidth: screenWidth,
        viewport: RemoteDesktopViewport(),
        videoSize: .init(width: 1920, height: 1080),
        containerSize: .init(width: 400, height: 400),
        lift: 0
      )
    }

    mutating func zoom(to scale: Double, anchor: Point = Point(x: 200, y: 200)) {
      context.viewport.zoom(
        to: scale, anchor: anchor, videoSize: context.videoSize, containerSize: context.containerSize
      )
    }

    private mutating func apply(_ emitted: [Action]) {
      for action in emitted {
        actions.append(action)
        switch action {
        case .trackpad:
          if engine.isTrackpadFollowing { canvasTrackpadFollowing = true }
        case .trackpadEnd:
          canvasTrackpadFollowing = false
        case .pinch(let anchor, let factor, let dx, let dy):
          var next = context.viewport
          let stageAnchor = Point(x: anchor.x, y: anchor.y + context.lift)
          next.zoom(
            to: next.scale * factor, anchor: stageAnchor,
            videoSize: context.videoSize, containerSize: context.containerSize
          )
          next.pan(dx: dx, dy: dy, videoSize: context.videoSize, containerSize: context.containerSize)
          context.viewport = next
        case .panViewport(let dx, let dy):
          var next = context.viewport
          next.pan(dx: dx, dy: dy, videoSize: context.videoSize, containerSize: context.containerSize)
          context.viewport = next
        default:
          break
        }
      }
    }

    mutating func down(_ added: [Finger]) {
      let existing = active
      for finger in added where !active.contains(where: { $0.id == finger.id }) {
        active.append(finger)
      }
      apply(engine.touchesBegan(added, existing: existing, at: time, in: context))
    }

    mutating func move(_ moved: [Finger]) {
      for finger in moved {
        if let idx = active.firstIndex(where: { $0.id == finger.id }) {
          active[idx].point = finger.point
        }
      }
      apply(engine.touchesMoved(moved, at: time, in: context))
    }

    mutating func slide(to targets: [Finger], duration: TimeInterval, step: TimeInterval = 0.01) {
      let start = active
      let count = max(1, Int((duration / step).rounded()))
      let dt = duration / Double(count)
      for i in 1...count {
        let frac = Double(i) / Double(count)
        wait(dt)
        var next: [Finger] = []
        for target in targets {
          let origin = start.first(where: { $0.id == target.id })?.point ?? target.point
          next.append(
            Finger(
              id: target.id,
              point: Point(
                x: origin.x + (target.point.x - origin.x) * frac,
                y: origin.y + (target.point.y - origin.y) * frac
              )
            )
          )
        }
        move(next)
      }
    }

    mutating func up(_ ids: [Int]? = nil) {
      let removeIds = Set(ids ?? active.map(\.id))
      let ended = active.filter { removeIds.contains($0.id) }
      active.removeAll { removeIds.contains($0.id) }
      apply(engine.touchesEnded(ended, remaining: active, at: time, in: context))
    }

    mutating func cancel(_ ids: [Int]? = nil) {
      let removeIds = Set(ids ?? active.map(\.id))
      let cancelled = active.filter { removeIds.contains($0.id) }
      active.removeAll { removeIds.contains($0.id) }
      apply(engine.touchesCancelled(cancelled, at: time, in: context))
    }

    mutating func setControl(_ allowed: Bool) {
      let changed = RemoteDesktopCanvasTouch.controlChanged(from: context.canControl, to: allowed)
      context.canControl = allowed
      if changed { environmentChange(controlChanged: true) }
    }

    mutating func environmentChange(
      modeChanged: Bool = false,
      countsChanged: Bool = false,
      controlChanged: Bool = false,
      displayChanged: Bool = false
    ) {
      active.removeAll()
      apply(
        engine.handleEnvironmentChange(
          modeChanged: modeChanged,
          countsChanged: countsChanged,
          controlChanged: controlChanged,
          displayChanged: displayChanged,
          countsClicks: context.countsClicks
        )
      )
    }

    mutating func settleTap() {
      apply(engine.settleTap(in: context))
    }

    mutating func wait(_ seconds: TimeInterval, frameStep: TimeInterval = 0.016) {
      let end = time + seconds
      while time + frameStep < end {
        time += frameStep
        apply(engine.tick(at: time, in: context))
      }
      time = end
      apply(engine.tick(at: time, in: context))
    }

    mutating func flick(yStart: Double = 300, yEnd: Double = 200, duration: TimeInterval = 0.1) {
      down(Self.pair(y: yStart))
      slide(to: Self.pair(y: yEnd), duration: duration)
      up()
    }

    static func pair(x: Double = 200, y: Double = 200, span: Double = 60) -> [Finger] {
      [Finger(id: 1, point: Point(x: x - span / 2, y: y)), Finger(id: 2, point: Point(x: x + span / 2, y: y))]
    }

    var wheels: [(dx: Double, dy: Double, anchor: Point?)] {
      actions.compactMap {
        switch $0 {
        case .trackpadWheel(let dx, let dy): (dx, dy, nil)
        case .directWheel(let dx, let dy, let at): (dx, dy, at)
        default: nil
        }
      }
    }

    var scrolledY: Double {
      wheels.reduce(0) { $0 + $1.dy }
    }

    var pinches: [Action] {
      actions.filter { if case .pinch = $0 { true } else { false } }
    }
  }

  // MARK: - Core #1293 Verification Scenarios

  @Test(arguments: [true, false])
  func twoFingersSlidingWithDriftingSpanOnlyScrollAndKeepZoom(isTrackpad: Bool) {
    for endSpan in [40.0, 80.0] {
      var h = Harness(isTrackpad: isTrackpad)
      h.down(Harness.pair(y: 300, span: 60))
      h.slide(to: Harness.pair(y: 100, span: endSpan), duration: 1.0)
      h.up()

      #expect(!h.wheels.isEmpty)
      #expect(h.pinches.isEmpty)
      #expect(h.context.viewport.scale == 1.0)
      #expect(h.wheels.allSatisfy { $0.dy > 0 && $0.dx == 0 && $0.dy.rounded() == $0.dy })
      #expect(abs(h.scrolledY - 190.0 * 4.0) <= 1.0)
    }
  }

  @Test func directTouchZoomedTwoFingerSlideOnlyScrollsAtLandingMidpointAndLeavesPictureStill() {
    var h = Harness(isTrackpad: false)
    h.zoom(to: 2.0)
    let before = h.context.viewport

    h.down(Harness.pair(x: 300, y: 250, span: 60))
    h.slide(to: Harness.pair(x: 240, y: 150, span: 60), duration: 0.4)
    h.up()
    h.wait(2.0)

    #expect(!h.wheels.isEmpty)
    #expect(h.pinches.isEmpty)
    #expect(h.context.viewport == before)
    // With 2x zoom around (200, 200), rect is (-200, -25, 800, 450), so (300, 250) -> (0.625, 275/450).
    let expectedX = 0.625
    let expectedY = 275.0 / 450.0
    for wheel in h.wheels {
      #expect(wheel.anchor != nil)
      #expect(abs((wheel.anchor?.x ?? -1) - expectedX) < 1e-6)
      #expect(abs((wheel.anchor?.y ?? -1) - expectedY) < 1e-6)
    }

    // Two fingers landing outside the picture in direct touch emit no wheel events.
    var outside = Harness(isTrackpad: false)
    outside.down(Harness.pair(x: 200, y: 20, span: 60))
    outside.slide(to: Harness.pair(x: 200, y: 60, span: 60), duration: 0.3)
    outside.up()
    outside.wait(1.0)
    #expect(outside.wheels.isEmpty)
  }

  @Test func slowSlideThreeSecondsAtTenPointsPerSecondEmitsIntegersMatchingTravel() {
    for (isMac, scale) in [(true, 4.0), (false, 1.6)] {
      var h = Harness(isTrackpad: true, isMac: isMac)
      h.down(Harness.pair(y: 300))
      h.slide(to: Harness.pair(y: 270), duration: 3.0, step: 0.016)
      h.up()
      h.wait(1.0)

      #expect(!h.wheels.isEmpty)
      #expect(h.wheels.allSatisfy { $0.dy.rounded() == $0.dy && $0.dy > 0 })
      #expect(abs(h.scrolledY - 20.0 * scale) <= 1.0, "mac=\(isMac) scrolled=\(h.scrolledY)")
    }
  }

  @Test(arguments: [true, false], [true, false])
  func shortcutRowKeepsThePinchAnchor(isTrackpad: Bool, enabled: Bool) throws {
    for portrait in [false, true] {
      var h = Harness(isTrackpad: isTrackpad)
      let video = portrait ? CGSize(width: 1080, height: 1920) : CGSize(width: 1920, height: 1080)
      h.context.videoSize = .init(width: video.width, height: video.height)
      h.context.containerSize = .init(width: 375, height: 667)
      let center = Point(x: 187.5, y: 333.5)
      func target() throws -> Point {
        try #require(
          h.context.viewport.normalizedPoint(
            for: center, videoSize: h.context.videoSize, containerSize: h.context.containerSize, clampToBounds: false))
      }
      func relayout() -> Bool {
        let layout = RemoteDesktopControlLayout(
          size: CGSize(width: 375, height: 667), safe: .init(), video: video, cutoutOnRight: false,
          showsLatency: true, hasShortcuts: enabled)
        h.context.viewport.covers = layout.covers
        return layout.shortcuts != nil
      }
      #expect(relayout() == enabled)
      var last = try target()
      h.down(Harness.pair(x: center.x, y: center.y, span: 100))
      let steps = Array(101...210)
      for percent in steps + Array((99...209).reversed()) {
        h.wait(0.01)
        h.move(Harness.pair(x: center.x, y: center.y, span: 110 * Double(percent) / 100))
        let before = try target()
        #expect(relayout() == enabled)
        let after = try target()
        #expect(abs(before.y - after.y) < 0.000001)
        #expect(abs(last.y - after.y) < 0.01)
        #expect(abs(after.x - 0.5) < 0.000001)
        if !portrait { #expect(abs(after.y - 0.5) < 0.000001) }
        last = after
      }
      h.up()
      #expect(relayout() == enabled && h.wheels.isEmpty)
    }
  }

  @Test(arguments: [true, false])
  func pinchStartingWhileTypingKeepsTheUnreservedPicture(isTrackpad: Bool) throws {
    var h = Harness(isTrackpad: isTrackpad)
    h.context.containerSize = .init(width: 375, height: 667)
    let center = Point(x: 187.5, y: 333.5)
    func layout(typing: Bool) -> RemoteDesktopControlLayout {
      RemoteDesktopControlLayout(
        size: CGSize(width: 375, height: 667), safe: .init(), video: CGSize(width: 1920, height: 1080),
        cutoutOnRight: false, showsLatency: true, hasShortcuts: true, eligible: !typing)
    }
    func target() throws -> Point {
      try #require(
        h.context.viewport.normalizedPoint(
          for: center, videoSize: h.context.videoSize, containerSize: h.context.containerSize, clampToBounds: false))
    }
    let fit = layout(typing: false)
    h.context.viewport.covers = fit.covers
    let typing = layout(typing: true)
    #expect(typing.shortcuts == nil && typing.free.maxY == 603 && typing.covers == fit.covers)
    h.context.viewport.covers = typing.covers
    let original = try target()
    h.down(Harness.pair(x: center.x, y: center.y, span: 100))
    h.wait(0.02)
    h.move(Harness.pair(x: center.x, y: center.y, span: 121))
    #expect(abs(h.context.viewport.scale - 1.1) < 0.000001)
    for active in [true, false, true, false] {
      let current = layout(typing: active)
      #expect(current.covers == typing.covers)
      #expect((current.shortcuts == nil) == active)
      h.context.viewport.covers = current.covers
      let now = try target()
      #expect(abs(now.x - original.x) < 0.000001 && abs(now.y - original.y) < 0.000001)
    }
    h.wait(0.02)
    h.move(Harness.pair(x: center.x, y: center.y, span: 231))
    let larger = layout(typing: false)
    #expect(larger.covers == typing.covers && larger.shortcuts != nil)
    #expect(larger.shortcutsCoversPicture(in: h.context.viewport))
    h.up()
    h.context.viewport.reset()
    let reset = layout(typing: false)
    #expect(reset.covers == fit.covers && reset.shortcuts != nil)
  }

  @Test(arguments: [true, false])
  func pinchContinuesWhenTheShortcutStripOverlaysZoomedPicture(isTrackpad: Bool) {
    for landscape in [false, true] {
      var h = Harness(isTrackpad: isTrackpad)
      let size = landscape ? CGSize(width: 844, height: 390) : CGSize(width: 390, height: 844)
      h.context.containerSize = .init(width: size.width, height: size.height)
      let y = landscape ? 195.0 : 360.0
      func pair(_ span: Double) -> [Finger] { Harness.pair(x: size.width / 2, y: y, span: span) }
      func relayout() -> Bool {
        let layout = RemoteDesktopControlLayout(
          size: size, safe: .init(bottom: 28), video: CGSize(width: 1920, height: 1080),
          cutoutOnRight: false, showsLatency: true, hasShortcuts: true)
        h.context.viewport.covers = layout.covers
        return layout.shortcutsCoversPicture(in: h.context.viewport)
      }
      _ = relayout()
      h.down(pair(100))
      var covered = false
      for span in [121.0, 220, 300, 330, 220, 100] {
        h.slide(to: pair(span), duration: 0.12)
        if relayout() { covered = true }
        #expect(abs(h.context.viewport.scale - max(1, span / 110)) < 0.0001)
      }
      h.up()
      #expect(covered && h.wheels.isEmpty)
    }
  }

  @Test(arguments: [true, false])
  func twoFingerPinchZoomsAndPansWithoutEmittingWheel(isTrackpad: Bool) {
    var h = Harness(isTrackpad: isTrackpad)
    h.down(Harness.pair(x: 200, y: 200, span: 60))
    h.slide(to: Harness.pair(x: 200, y: 200, span: 130), duration: 0.3)
    #expect(abs(h.context.viewport.scale - 130.0 / 70.0) < 1e-6)
    let panBefore = (h.context.viewport.panX, h.context.viewport.panY)

    h.slide(to: Harness.pair(x: 160, y: 205, span: 130), duration: 0.3)
    h.up()
    h.wait(0.5)

    #expect(h.wheels.isEmpty)
    #expect(abs((h.context.viewport.panX - panBefore.0) - (-40.0)) < 1e-5)
    #expect(abs((h.context.viewport.panY - panBefore.1) - 5.0) < 1e-5)

    // Unzoomed pinch inward + pan does not shift the unzoomed picture.
    var unzoomed = Harness(isTrackpad: isTrackpad)
    unzoomed.down(Harness.pair(x: 200, y: 200, span: 100))
    unzoomed.slide(to: Harness.pair(x: 230, y: 200, span: 60), duration: 0.2)
    unzoomed.up()
    #expect(unzoomed.wheels.isEmpty)
    #expect(unzoomed.context.viewport.scale == 1.0)
    #expect(unzoomed.context.viewport.panX == 0 && unzoomed.context.viewport.panY == 0)
  }

  @Test(arguments: [true, false])
  func secondFingerArrivingWithinPointZeroEightSecondsScrollsWithoutDragOrPointerMove(isTrackpad: Bool) {
    for counts in [false, true] {
      var h = Harness(isTrackpad: isTrackpad, countsClicks: counts)
      h.down([Finger(id: 1, point: Point(x: 180, y: 300))])
      // First finger slides 40 pt during the first 0.08 s.
      h.slide(to: [Finger(id: 1, point: Point(x: 180, y: 260))], duration: 0.08)
      // Second finger lands at 0.08 s.
      h.down([Finger(id: 2, point: Point(x: 230, y: 260))])
      h.slide(
        to: [Finger(id: 1, point: Point(x: 180, y: 160)), Finger(id: 2, point: Point(x: 230, y: 160))],
        duration: 0.5
      )
      h.up()

      #expect(!h.wheels.isEmpty)
      #expect(abs(h.scrolledY - 90.0 * 4.0) <= 1.0)
      // Direct touch never pressed left; trackpad never moved pointer.
      let hasPressOrMove = h.actions.contains {
        switch $0 {
        case .directDragDown, .directDragMove, .directDragUp: true
        case .trackpad(let steps):
          steps.contains {
            if case .move = $0 { return true }
            if case .press = $0 { return true }
            return false
          }
        default: false
        }
      }
      #expect(!hasPressOrMove, "trackpad=\(isTrackpad) counts=\(counts) actions=\(h.actions)")
    }
  }

  @Test func singleFingerFastSwipeWithoutSecondFingerPreservesFullTravel() {
    // 1. Direct touch: fast swipe lifted at 0.06 s (< 0.1 s) flushes full drag from down point to up point.
    var directQuick = Harness(isTrackpad: false)
    directQuick.down([Finger(id: 1, point: Point(x: 200, y: 250))])
    directQuick.slide(to: [Finger(id: 1, point: Point(x: 200, y: 190))], duration: 0.06)
    #expect(directQuick.actions.isEmpty)
    directQuick.up()
    let directKinds = directQuick.actions.map { action -> String in
      switch action {
      case .directDragDown: "down"
      case .directDragMove: "move"
      case .directDragUp: "up"
      default: "other"
      }
    }
    #expect(directKinds == ["down", "move", "up"])

    // 2. Direct touch: swipe held past 0.1 s flushes at 0.1 s from down point.
    var directHeld = Harness(isTrackpad: false)
    directHeld.down([Finger(id: 1, point: Point(x: 200, y: 250))])
    directHeld.slide(to: [Finger(id: 1, point: Point(x: 200, y: 210))], duration: 0.05)
    #expect(directHeld.actions.isEmpty)
    directHeld.wait(0.06)
    #expect(directHeld.actions.contains { if case .directDragDown = $0 { true } else { false } })
    directHeld.up()
    #expect(directHeld.actions.last.map { if case .directDragUp = $0 { true } else { false } } == true)

    // 3. Trackpad: fast swipe lifted at 0.06 s preserves exact total dx/dy.
    var padQuick = Harness(isTrackpad: true)
    padQuick.down([Finger(id: 1, point: Point(x: 200, y: 250))])
    padQuick.slide(to: [Finger(id: 1, point: Point(x: 250, y: 250))], duration: 0.06)
    #expect(padQuick.actions.isEmpty)
    padQuick.up()
    let movedX = padQuick.actions.reduce(0.0) { sum, action in
      guard case .trackpad(let steps) = action else { return sum }
      return sum
        + steps.reduce(0.0) { s, step in
          if case .move(let dx, _, _) = step { s + dx } else { s }
        }
    }
    #expect(abs(movedX - 50.0) < 1e-6)
  }

  // MARK: - Glide & Every Stop Condition

  @Test(arguments: [true, false])
  func flickGlidesSlowerAndSlowerAndStopsCleanlyOnCanvasTouchWithoutClick(isTrackpad: Bool) {
    let expectedGlide = 4.0 * (1.0 - RemoteDesktopScroll.slowest) / RemoteDesktopScroll.friction
    var full = Harness(isTrackpad: isTrackpad)
    full.flick()
    let slid = full.scrolledY
    let wheelCountBefore = full.wheels.count
    full.wait(5.0)
    let glideWheels = Array(full.wheels.dropFirst(wheelCountBefore))
    #expect(!glideWheels.isEmpty)
    #expect(glideWheels.allSatisfy { $0.dy > 0 && $0.dy.rounded() == $0.dy })
    for i in 8..<glideWheels.count {
      #expect(glideWheels[i].dy <= glideWheels[i - 8].dy)
    }
    #expect(abs((full.scrolledY - slid) - expectedGlide) <= 3.0)

    // Touching canvas during glide (tap, long press, two-finger tap) stops glide and emits NO click.
    for counts in [false, true] {
      for kind in ["tap", "longPress", "twoFingerTap"] {
        var h = Harness(isTrackpad: isTrackpad, countsClicks: counts)
        h.flick()
        h.wait(0.1)
        #expect(h.engine.isGliding)
        let beforeCatch = h.actions.count
        switch kind {
        case "tap":
          h.down([Finger(id: 10, point: Point(x: 200, y: 200))])
          h.wait(0.05)
          h.up()
        case "longPress":
          h.down([Finger(id: 10, point: Point(x: 200, y: 200))])
          h.wait(0.6)
          h.up()
        default:
          h.down([Finger(id: 10, point: Point(x: 170, y: 200)), Finger(id: 11, point: Point(x: 230, y: 200))])
          h.wait(0.05)
          h.up()
        }
        h.wait(3.0)
        #expect(!h.engine.isGliding)
        #expect(Array(h.actions.dropFirst(beforeCatch)).isEmpty, "kind=\(kind) trackpad=\(isTrackpad) counts=\(counts)")

        // Next ordinary tap clicks normally as a single click, NOT a double click.
        h.down([Finger(id: 20, point: Point(x: 200, y: 200))])
        h.wait(0.05)
        h.up()
        h.wait(0.5)
        let after = Array(h.actions.dropFirst(beforeCatch))
        if isTrackpad {
          #expect(after == [.trackpad([.click])], "kind=\(kind) counts=\(counts)")
        } else {
          #expect(after == [.directClick(point: Point(x: 0.5, y: 0.5), order: .first)], "kind=\(kind) counts=\(counts)")
        }
      }

      // Catching a glide and continuing into a two-finger slide still scrolls.
      var resume = Harness(isTrackpad: isTrackpad, countsClicks: counts)
      resume.flick()
      resume.wait(0.1)
      let beforeResume = resume.actions.count
      resume.down(Harness.pair(y: 300))
      #expect(!resume.engine.isGliding)
      resume.slide(to: Harness.pair(y: 220), duration: 0.3)
      resume.up()
      let resumedWheels = resume.actions.dropFirst(beforeResume).filter {
        switch $0 {
        case .trackpadWheel, .directWheel: true
        default: false
        }
      }
      #expect(!resumedWheels.isEmpty)
    }
  }

  @Test func glideStartsOnFirstFingerLiftAndSecondFingerDoesNotInterruptIt() {
    var h = Harness(isTrackpad: true)
    h.down(Harness.pair(y: 300))
    h.slide(to: Harness.pair(y: 200), duration: 0.1)
    let slid = h.scrolledY
    h.up([2])
    #expect(h.engine.isGliding)
    h.wait(0.04)
    h.move([Finger(id: 1, point: Point(x: 171, y: 200))])
    h.wait(0.02)
    h.up([1])
    #expect(h.scrolledY > slid)
    h.wait(5.0)
    let expected = 4.0 * (1.0 - RemoteDesktopScroll.slowest) / RemoteDesktopScroll.friction
    #expect(abs((h.scrolledY - slid) - expected) <= 3.0)
  }

  @Test func glideStopsImmediatelyOnEveryInterruptAndEmitsNoFurtherWheels() {
    let cases: [(String, (inout Harness) -> Void)] = [
      ("explicitStopButtonOrBackgroundOrDisappear", { _ = $0.engine.stopGlide() }),
      (
        "lostControlOrDisconnectOrViewOnly",
        {
          $0.context.canControl = false
          _ = $0.engine.handleEnvironmentChange(
            modeChanged: false, countsChanged: false, controlChanged: true, displayChanged: false,
            countsClicks: $0.context.countsClicks
          )
        }
      ),
      (
        "switchedTouchMode",
        {
          $0.context.isTrackpad.toggle()
          _ = $0.engine.handleEnvironmentChange(
            modeChanged: true, countsChanged: false, controlChanged: false, displayChanged: false,
            countsClicks: $0.context.countsClicks
          )
        }
      ),
      (
        "switchedDisplay",
        {
          _ = $0.engine.handleEnvironmentChange(
            modeChanged: false, countsChanged: false, controlChanged: false, displayChanged: true,
            countsClicks: $0.context.countsClicks
          )
        }
      ),
      (
        "canvasTouch",
        {
          $0.down([Finger(id: 99, point: Point(x: 200, y: 200))])
          $0.up()
        }
      ),
    ]

    for (name, interrupt) in cases {
      var h = Harness(isTrackpad: true)
      h.flick()
      h.wait(0.1)
      #expect(h.engine.isGliding, "\(name)")
      interrupt(&h)
      #expect(!h.engine.isGliding, "\(name)")
      let countAfterStop = h.actions.count
      h.wait(5.0)
      #expect(
        h.actions.count == countAfterStop, "\(name) emitted events after stop: \(h.actions.dropFirst(countAfterStop))")
    }
  }

  @Test func displayWidthFallbackDisplayChangeAndVideoResizeAdaptation() {
    // 1. Unreported / 0 display width falls back to 1920 (4.8 units/pt on 400pt canvas), not pictureSize.
    var fallback = Harness(isTrackpad: true, screenWidth: 0)
    fallback.down(Harness.pair(y: 300))
    fallback.slide(to: Harness.pair(y: 200), duration: 0.5)
    fallback.wait(0.1)
    fallback.up()
    #expect(abs(fallback.scrolledY - 90.0 * 4.8) <= 1.0)

    // 2. Changing screen width updates scroll scaling immediately.
    var switching = Harness(isTrackpad: true, screenWidth: 1600)
    switching.down(Harness.pair(y: 300))
    switching.slide(to: Harness.pair(y: 250), duration: 0.5)
    let firstHalf = switching.scrolledY
    switching.context.screenWidth = 800
    switching.slide(to: Harness.pair(y: 200), duration: 0.5)
    switching.wait(0.1)
    switching.up()
    #expect(abs(firstHalf - 40.0 * 4.0) <= 1.0)
    #expect(abs((switching.scrolledY - firstHalf) - 50.0 * 2.0) <= 1.0)

    // 3. Adaptive bitrate video size change does not interrupt fingers or glide.
    var adaptive = Harness(isTrackpad: true, screenWidth: 1600)
    adaptive.down(Harness.pair(y: 300))
    adaptive.slide(to: Harness.pair(y: 250), duration: 0.2)
    adaptive.context.videoSize = .init(width: 1280, height: 720)
    adaptive.slide(to: Harness.pair(y: 150), duration: 0.1)
    adaptive.context.videoSize = .init(width: 854, height: 480)
    adaptive.up()
    adaptive.wait(0.1)
    adaptive.context.videoSize = .init(width: 1920, height: 1080)
    adaptive.wait(5.0)
    let expected = 4.0 * (140.0 + (1.0 - RemoteDesktopScroll.slowest) / RemoteDesktopScroll.friction)
    #expect(abs(adaptive.scrolledY - expected) <= 4.0)
  }

  // MARK: - View-Only Mode & Two-Finger Tap Guards

  @Test(arguments: [true, false])
  func viewOnlyTwoFingerSlidePansZoomedPictureWithoutEmittingWheel(isTrackpad: Bool) {
    var h = Harness(isTrackpad: isTrackpad, canControl: false)
    h.zoom(to: 2.0)
    let startPanX = h.context.viewport.panX

    h.down(Harness.pair(x: 200, y: 200))
    h.setControl(false)
    h.slide(to: Harness.pair(x: 140, y: 200), duration: 0.2)
    h.up()
    h.wait(1.0)

    #expect(h.wheels.isEmpty)
    #expect(!h.engine.isGliding)
    #expect(abs((h.context.viewport.panX - startPanX) - (-50.0)) < 1e-6)
  }

  @Test func twoFingerTapRightClicksAndNeverFiresAfterDragOrLongPress() {
    // 1. Direct touch two-finger tap inside picture right-clicks at midpoint.
    var direct = Harness(isTrackpad: false)
    direct.down(Harness.pair(x: 220, y: 200))
    direct.wait(0.05)
    direct.up()
    #expect(direct.actions == [.directRightClick(point: Point(x: 220, y: 200), isLongPress: false)])

    // 2. Direct touch two-finger tap outside picture does nothing.
    var outside = Harness(isTrackpad: false)
    outside.down(Harness.pair(x: 200, y: 20))
    outside.wait(0.05)
    outside.up()
    #expect(outside.actions.isEmpty)

    // 3. Trackpad two-finger tap right-clicks at pointer (even outside picture).
    var pad = Harness(isTrackpad: true)
    pad.down(Harness.pair(x: 200, y: 20))
    pad.wait(0.05)
    pad.up()
    #expect(pad.actions == [.trackpadRightClick])

    // 4. First finger drags (> 0.1 s), second finger taps: must NOT emit an extra right-click.
    var afterDrag = Harness(isTrackpad: false)
    afterDrag.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    afterDrag.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.2)
    afterDrag.down([Finger(id: 2, point: Point(x: 280, y: 200))])
    afterDrag.wait(0.04)
    afterDrag.up()
    let dragRightClicks = afterDrag.actions.filter {
      if case .directRightClick = $0 { true } else { false }
    }
    #expect(dragRightClicks.isEmpty)

    // 5. First finger long-presses (> 0.42 s), second finger taps: must NOT emit a second right-click.
    var afterHold = Harness(isTrackpad: false)
    afterHold.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    afterHold.wait(0.45)
    afterHold.down([Finger(id: 2, point: Point(x: 260, y: 200))])
    afterHold.wait(0.04)
    afterHold.up()
    let holdRightClicks = afterHold.actions.filter {
      if case .directRightClick = $0 { true } else { false }
    }
    #expect(holdRightClicks.count == 1)
    #expect(holdRightClicks == [.directRightClick(point: Point(x: 200, y: 200), isLongPress: true)])
  }

  // MARK: - Review Regression & Invariant Guards

  @Test func steeringAndDirectDragStayLockedToOnePathAndNeverLeaveLeftButtonHeld() {
    // 1. Hold on-screen mouse key and steer on canvas, release mouse key, move slightly, then lift:
    //    must stay in steering and never start a direct drag or leave left button pressed.
    var steerThenReleaseKey = Harness(isTrackpad: false)
    steerThenReleaseKey.context.holdsMouseKey = true
    steerThenReleaseKey.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    steerThenReleaseKey.slide(to: [Finger(id: 1, point: Point(x: 230, y: 200))], duration: 0.05)
    steerThenReleaseKey.context.holdsMouseKey = false
    steerThenReleaseKey.slide(to: [Finger(id: 1, point: Point(x: 245, y: 200))], duration: 0.05)
    steerThenReleaseKey.up()

    let steerDowns = steerThenReleaseKey.actions.filter { if case .directDragDown = $0 { true } else { false } }
    let steerUps = steerThenReleaseKey.actions.filter { if case .directDragUp = $0 { true } else { false } }
    let steerBegins = steerThenReleaseKey.actions.filter { $0 == .steerBegin }
    let steerEnds = steerThenReleaseKey.actions.filter { $0 == .steerEnd }
    #expect(steerDowns.isEmpty)
    #expect(steerUps.isEmpty)
    #expect(steerBegins.count == 1)
    #expect(steerEnds.count == 1)

    // 2. Start direct drag (> 0.1 s), press on-screen key mid-drag, move, then lift:
    //    must stay in direct drag and emit matching directDragUp without switching to steering.
    var dragThenPressKey = Harness(isTrackpad: false)
    dragThenPressKey.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    dragThenPressKey.slide(to: [Finger(id: 1, point: Point(x: 230, y: 200))], duration: 0.15)
    dragThenPressKey.context.holdsMouseKey = true
    dragThenPressKey.slide(to: [Finger(id: 1, point: Point(x: 250, y: 200))], duration: 0.05)
    dragThenPressKey.up()

    let dragDowns = dragThenPressKey.actions.filter { if case .directDragDown = $0 { true } else { false } }
    let dragUps = dragThenPressKey.actions.filter { if case .directDragUp = $0 { true } else { false } }
    let dragSteers = dragThenPressKey.actions.filter { $0 == .steerBegin || $0 == .steerEnd }
    #expect(dragDowns.count == 1)
    #expect(dragUps.count == 1)
    #expect(dragSteers.isEmpty)

    // 3. Pending direct drag (< 0.1 s) when on-screen key is held by the time buffer flushes:
    //    switches to pointer steering instead of starting a direct drag.
    var pendingThenPressKey = Harness(isTrackpad: false)
    pendingThenPressKey.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    pendingThenPressKey.slide(to: [Finger(id: 1, point: Point(x: 225, y: 200))], duration: 0.05)
    pendingThenPressKey.context.holdsMouseKey = true
    pendingThenPressKey.wait(0.06)
    pendingThenPressKey.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.03)
    pendingThenPressKey.up()

    let pendingDowns = pendingThenPressKey.actions.filter { if case .directDragDown = $0 { true } else { false } }
    let pendingUps = pendingThenPressKey.actions.filter { if case .directDragUp = $0 { true } else { false } }
    #expect(pendingDowns.isEmpty)
    #expect(pendingUps.isEmpty)
    #expect(pendingThenPressKey.actions.filter { $0 == .steerBegin }.count == 1)
    #expect(pendingThenPressKey.actions.filter { $0 == .steerEnd }.count == 1)

    // 4. Finger lands while on-screen key is held, releases key before moving 10 pt:
    //    4a) continuing past 10 pt steers pointer and never starts direct drag.
    var landedKeySlide = Harness(isTrackpad: false)
    landedKeySlide.context.holdsMouseKey = true
    landedKeySlide.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    landedKeySlide.slide(to: [Finger(id: 1, point: Point(x: 205, y: 200))], duration: 0.03)
    landedKeySlide.context.holdsMouseKey = false
    landedKeySlide.slide(to: [Finger(id: 1, point: Point(x: 225, y: 200))], duration: 0.12)
    landedKeySlide.up()

    #expect(!landedKeySlide.actions.contains { if case .directDragDown = $0 { true } else { false } })
    #expect(!landedKeySlide.actions.contains { if case .directDragUp = $0 { true } else { false } })
    #expect(landedKeySlide.actions.filter { $0 == .steerBegin }.count == 1)
    #expect(landedKeySlide.actions.filter { $0 == .steerEnd }.count == 1)

    //    4b) lifting without moving 10 pt emits no click and no drag.
    var landedKeyLift = Harness(isTrackpad: false)
    landedKeyLift.context.holdsMouseKey = true
    landedKeyLift.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    landedKeyLift.slide(to: [Finger(id: 1, point: Point(x: 204, y: 200))], duration: 0.03)
    landedKeyLift.context.holdsMouseKey = false
    landedKeyLift.up()
    landedKeyLift.wait(0.5)
    #expect(landedKeyLift.actions.isEmpty)

    // 5. Finger lands without key, key is pressed before moving 10 pt: switches to steering.
    var keyBeforeTenPoints = Harness(isTrackpad: false)
    keyBeforeTenPoints.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    keyBeforeTenPoints.slide(to: [Finger(id: 1, point: Point(x: 205, y: 200))], duration: 0.03)
    keyBeforeTenPoints.context.holdsMouseKey = true
    keyBeforeTenPoints.slide(to: [Finger(id: 1, point: Point(x: 225, y: 200))], duration: 0.12)
    keyBeforeTenPoints.up()

    #expect(!keyBeforeTenPoints.actions.contains { if case .directDragDown = $0 { true } else { false } })
    #expect(keyBeforeTenPoints.actions.filter { $0 == .steerBegin }.count == 1)
    #expect(keyBeforeTenPoints.actions.filter { $0 == .steerEnd }.count == 1)
  }

  @Test func randomizedTouchKeyAndDisplaySequenceAlwaysBalancesDirectDragDownAndUp() {
    struct DeterministicRNG {
      var state: UInt64
      mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
      }
      mutating func int(in range: Range<Int>) -> Int {
        range.lowerBound + Int(next() % UInt64(range.count))
      }
      mutating func double(in range: ClosedRange<Double>) -> Double {
        let unit = Double(next() >> 11) / Double(1 << 53)
        return range.lowerBound + (range.upperBound - range.lowerBound) * unit
      }
    }

    enum PendingKeyScenario {
      case steerReleaseThenSlide
      case dragPressThenSlide
      case landedKeyReleaseBefore10ThenSlide
    }

    var rng = DeterministicRNG(state: 0x1293_1522_CAFE_BABE)
    var h = Harness(isTrackpad: false, canControl: true)
    var downIds: [Int] = []
    var positions: [Int: Point] = [:]
    var nextId = 1

    var multiSinceDown = false
    var singleDownPoint: Point?
    var singleLandedWithKey = false
    var singleSlidPast10 = false
    var forceSlideScenario: PendingKeyScenario?
    var forceSlidePending = false

    var activeDrag = false
    var activeSteer = false
    var dragDownCount = 0
    var dragUpCount = 0
    var steerBeginCount = 0
    var steerEndCount = 0
    var checkedUpTo = 0

    var steerReleaseSlideHits = 0
    var dragPressSlideHits = 0
    var landedKeyEarlyReleaseHits = 0

    func checkBalance(_ step: Int) {
      for action in h.actions[checkedUpTo...] {
        switch action {
        case .directDragDown:
          #expect(!activeDrag, "double directDragDown at step \(step)")
          #expect(!activeSteer, "directDragDown while steering at step \(step)")
          activeDrag = true
          dragDownCount += 1
        case .directDragUp:
          #expect(activeDrag, "stray directDragUp at step \(step)")
          activeDrag = false
          dragUpCount += 1
        case .steerBegin:
          #expect(!activeSteer, "double steerBegin at step \(step)")
          #expect(!activeDrag, "steerBegin while dragging at step \(step)")
          activeSteer = true
          steerBeginCount += 1
        case .steerEnd:
          #expect(activeSteer, "stray steerEnd at step \(step)")
          activeSteer = false
          steerEndCount += 1
        default:
          break
        }
        #expect(dragDownCount >= dragUpCount && dragDownCount - dragUpCount <= 1, "step=\(step)")
        #expect(steerBeginCount >= steerEndCount && steerBeginCount - steerEndCount <= 1, "step=\(step)")
      }
      checkedUpTo = h.actions.count
      if downIds.isEmpty {
        #expect(!activeDrag, "drag left held after all fingers cleared at step \(step)")
        #expect(!activeSteer, "steer left active after all fingers cleared at step \(step)")
      }
    }

    func resetSingleTracking() {
      multiSinceDown = false
      singleDownPoint = nil
      singleLandedWithKey = false
      singleSlidPast10 = false
      forceSlidePending = false
      forceSlideScenario = nil
    }

    for step in 0..<2000 {
      if forceSlidePending, downIds.count == 1, let id = downIds.first {
        forceSlidePending = false
        let scenario = forceSlideScenario
        forceSlideScenario = nil
        let current = positions[id] ?? Point(x: 200, y: 200)
        let origin = singleDownPoint ?? current
        // Move clearly past 10 pt from both current and origin while staying inside the picture.
        let dx = current.x > 200 ? -35.0 : 35.0
        var target = Point(x: min(360, max(40, current.x + dx)), y: current.y)
        if hypot(target.x - origin.x, target.y - origin.y) < 15.0 {
          target.y = origin.y > 200 ? origin.y - 30.0 : origin.y + 30.0
        }
        h.wait(0.12, frameStep: 0.016)
        positions[id] = target
        h.move([Finger(id: id, point: target)])
        if let downOrigin = singleDownPoint, hypot(target.x - downOrigin.x, target.y - downOrigin.y) >= 10.0 {
          singleSlidPast10 = true
        }
        checkBalance(step)
        switch scenario {
        case .steerReleaseThenSlide:
          steerReleaseSlideHits += 1
          #expect(activeSteer && !activeDrag, "step \(step) steer release must stay steering")
        case .dragPressThenSlide:
          dragPressSlideHits += 1
          #expect(activeDrag && !activeSteer, "step \(step) drag key press must stay dragging")
        case .landedKeyReleaseBefore10ThenSlide:
          landedKeyEarlyReleaseHits += 1
          #expect(!activeDrag, "step \(step) landed-with-key touch must not start direct drag after key release")
        case nil:
          break
        }
        continue
      }

      let op = rng.int(in: 0..<11)
      switch op {
      case 0, 1:
        // Add a finger (up to 3 active).
        if downIds.count < 3 {
          let id = nextId
          nextId += 1
          let p = Point(x: rng.double(in: 60...340), y: rng.double(in: 110...290))
          if downIds.isEmpty {
            multiSinceDown = false
            singleDownPoint = p
            singleLandedWithKey = h.context.holdsMouseKey
            singleSlidPast10 = false
          } else {
            multiSinceDown = true
          }
          downIds.append(id)
          positions[id] = p
          h.down([Finger(id: id, point: p)])
        }
      case 2, 3, 4:
        // Move active fingers after advancing time (sometimes a small <8 pt nudge, sometimes >10 pt).
        if !downIds.isEmpty {
          h.wait(rng.double(in: 0.04...0.18), frameStep: 0.016)
          let small = downIds.count == 1 && !singleSlidPast10 && rng.int(in: 0..<3) == 0
          let moved = downIds.map { id -> Finger in
            let p: Point
            if small, let cur = positions[id] {
              p = Point(x: min(360, max(40, cur.x + rng.double(in: -4...4))), y: cur.y)
            } else {
              p = Point(x: rng.double(in: 40...360), y: rng.double(in: 100...300))
            }
            positions[id] = p
            return Finger(id: id, point: p)
          }
          h.move(moved)
          if downIds.count == 1, !multiSinceDown, let origin = singleDownPoint, let cur = positions[downIds[0]],
            hypot(cur.x - origin.x, cur.y - origin.y) >= 10.0
          {
            singleSlidPast10 = true
          }
        }
      case 5, 6:
        // Lift one or all active fingers.
        if !downIds.isEmpty {
          h.wait(rng.double(in: 0.01...0.08), frameStep: 0.016)
          if rng.int(in: 0..<2) == 0 {
            let idx = rng.int(in: 0..<downIds.count)
            let id = downIds.remove(at: idx)
            positions.removeValue(forKey: id)
            h.up([id])
          } else {
            let ids = downIds
            downIds.removeAll()
            positions.removeAll()
            h.up(ids)
          }
          if downIds.isEmpty { resetSingleTracking() }
        }
      case 7, 8:
        // Toggle on-screen mouse key mid-gesture; if a single finger is down, force a >10 pt slide next step.
        let wasHolding = h.context.holdsMouseKey
        let wasSingle = downIds.count == 1 && !multiSinceDown
        let wasSteer = activeSteer
        let wasDrag = activeDrag
        let wasLandedKeyUnder10 = wasSingle && singleLandedWithKey && !singleSlidPast10 && wasHolding
        h.context.holdsMouseKey.toggle()
        if wasSingle {
          forceSlidePending = true
          if wasHolding && !h.context.holdsMouseKey && wasSteer {
            forceSlideScenario = .steerReleaseThenSlide
          } else if !wasHolding && h.context.holdsMouseKey && wasDrag {
            forceSlideScenario = .dragPressThenSlide
          } else if wasLandedKeyUnder10 && !h.context.holdsMouseKey {
            forceSlideScenario = .landedKeyReleaseBefore10ThenSlide
          } else {
            forceSlideScenario = nil
          }
        }
      case 9:
        // Host switches display (while control stays granted).
        h.context.screenWidth = rng.int(in: 0..<2) == 0 ? 1600 : 1280
        downIds.removeAll()
        positions.removeAll()
        resetSingleTracking()
        h.environmentChange(displayChanged: true)
      default:
        // Advance idle/hold clock.
        h.wait(rng.double(in: 0.02...0.20), frameStep: 0.016)
      }
      checkBalance(step)
    }

    if !downIds.isEmpty {
      h.up(downIds)
      downIds.removeAll()
      positions.removeAll()
      resetSingleTracking()
    }
    h.wait(0.5)
    checkBalance(2000)

    #expect(steerReleaseSlideHits >= 5, "steerReleaseSlideHits=\(steerReleaseSlideHits)")
    #expect(dragPressSlideHits >= 5, "dragPressSlideHits=\(dragPressSlideHits)")
    #expect(landedKeyEarlyReleaseHits >= 5, "landedKeyEarlyReleaseHits=\(landedKeyEarlyReleaseHits)")
    #expect(dragDownCount > 10)
    #expect(dragDownCount == dragUpCount)
    #expect(steerBeginCount == steerEndCount)
    #expect(!activeDrag && !activeSteer)
    #expect(!h.engine.hasActiveFingers)
  }
  @Test(arguments: [false, true], ["tap", "drag", "scroll", "twoFingerTap"])
  func restoringControlRequiresANewTouch(isTrackpad: Bool, gesture: String) {
    var h = Harness(isTrackpad: isTrackpad, canControl: false)
    let center = Point(x: 200, y: 200)
    let pair = gesture == "scroll" || gesture == "twoFingerTap"
    h.down(pair ? Harness.pair() : [Finger(id: 1, point: center)])
    h.wait(0.03)
    h.setControl(false)
    #expect(h.engine.hasActiveFingers)
    h.setControl(true)
    #expect(!h.engine.hasActiveFingers)
    if gesture == "scroll" {
      h.slide(to: Harness.pair(y: 265), duration: 0.12)
    } else if gesture == "drag" {
      h.slide(to: [Finger(id: 1, point: Point(x: 260, y: 200))], duration: 0.12)
    }
    h.up()
    h.settleTap()
    #expect(h.actions.isEmpty && !h.engine.isGliding)

    h.down([Finger(id: 3, point: center)])
    h.wait(0.04)
    h.up()
    h.settleTap()
    let expected: Action = isTrackpad ? .trackpad([.click]) : .directClick(point: Point(x: 0.5, y: 0.5), order: .first)
    #expect(h.actions == [expected])
  }

  @Test func displayChangeDuringSingleFingerTouchClearsFingersAndReleasesDrag() {
    // 1. Direct touch mid-drag when display switches: releases left button and leaves no ghost finger.
    var direct = Harness(isTrackpad: false)
    direct.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    direct.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.15)
    let beforeSwitch = direct.actions.count
    direct.environmentChange(displayChanged: true)

    let switchActions = Array(direct.actions.dropFirst(beforeSwitch))
    #expect(switchActions == [.directDragUp(point: nil)])
    #expect(!direct.engine.hasActiveFingers)

    // Next single-finger tap behaves as an ordinary single click, NOT a two-finger gesture.
    let beforeTap = direct.actions.count
    direct.down([Finger(id: 2, point: Point(x: 200, y: 200))])
    direct.wait(0.05)
    direct.up()
    direct.wait(0.4)
    #expect(Array(direct.actions.dropFirst(beforeTap)) == [.directClick(point: Point(x: 0.5, y: 0.5), order: .first)])

    // 2. Direct touch resting (not yet dragging) when display switches: leaves no ghost finger.
    var resting = Harness(isTrackpad: false)
    resting.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    resting.wait(0.03)
    resting.environmentChange(displayChanged: true)
    #expect(!resting.engine.hasActiveFingers)
    resting.down([Finger(id: 2, point: Point(x: 200, y: 200))])
    resting.wait(0.05)
    resting.up()
    resting.wait(0.4)
    #expect(resting.actions == [.directClick(point: Point(x: 0.5, y: 0.5), order: .first)])

    // 3. Trackpad mode mid-hold-drag when display switches: releases held button and clears finger.
    var pad = Harness(isTrackpad: true)
    pad.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    pad.wait(0.05)
    pad.up()
    pad.wait(0.1)
    pad.down([Finger(id: 2, point: Point(x: 200, y: 200))])
    pad.wait(0.2)
    let beforePadSwitch = pad.actions.count
    pad.environmentChange(displayChanged: true)
    #expect(Array(pad.actions.dropFirst(beforePadSwitch)) == [.trackpad([.release]), .trackpadEnd])
    #expect(!pad.engine.hasActiveFingers)
  }

  @Test func directTouchSlowDoubleTapWithoutClickCountingDoubleClicksAndFlushesOrphanFirstTap() {
    // 1. First tap lifts at 10.06, second tap lands 0.30 s later (10.36 < 10.41) and holds 0.06 s
    //    lifting at 10.42 (passing 10.41 while finger is down): must produce a single double-click.
    var slowDouble = Harness(isTrackpad: false, countsClicks: false)
    slowDouble.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    slowDouble.wait(0.06)
    slowDouble.up()
    slowDouble.wait(0.30)
    #expect(slowDouble.actions.isEmpty)
    slowDouble.down([Finger(id: 2, point: Point(x: 202, y: 201))])
    // Tick past 10.41 while the second finger is still down: must NOT flush first click early.
    slowDouble.wait(0.06)
    #expect(slowDouble.actions.isEmpty)
    slowDouble.up()
    slowDouble.wait(0.5)
    #expect(slowDouble.actions == [.directDoubleClick(point: Point(x: 202, y: 201))])

    // 2. Second tap held past tapTime without ticking long press (e.g. abrupt lift at 0.45 s):
    //    does not double-click, and flushes the pending first click instead of dropping it.
    var heldTooLong = Harness(isTrackpad: false, countsClicks: false)
    heldTooLong.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    heldTooLong.wait(0.06)
    heldTooLong.up()
    heldTooLong.wait(0.20)
    heldTooLong.down([Finger(id: 2, point: Point(x: 200, y: 200))])
    heldTooLong.time += 0.45
    heldTooLong.up()
    #expect(heldTooLong.actions == [.directClick(point: Point(x: 0.5, y: 0.5), order: .first)])

    // 3. Second tap cancelled by system: flushes the pending first click.
    var cancelledSecond = Harness(isTrackpad: false, countsClicks: false)
    cancelledSecond.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    cancelledSecond.wait(0.06)
    cancelledSecond.up()
    cancelledSecond.wait(0.20)
    cancelledSecond.down([Finger(id: 2, point: Point(x: 200, y: 200))])
    cancelledSecond.wait(0.04)
    cancelledSecond.cancel()
    #expect(cancelledSecond.actions == [.directClick(point: Point(x: 0.5, y: 0.5), order: .first)])
  }

  @Test func nonFingerTouchesSkipJoinWindowAndPointerButtonsRejectNonPrimary() {
    // Pure YuyuKit policy checks.
    #expect(RemoteDesktopCanvasTouch.TouchKind.finger.waitsForSecondFinger == true)
    #expect(RemoteDesktopCanvasTouch.TouchKind.indirectPointer.waitsForSecondFinger == false)
    #expect(RemoteDesktopCanvasTouch.TouchKind.pencil.waitsForSecondFinger == false)
    #expect(RemoteDesktopCanvasTouch.TouchKind.other.waitsForSecondFinger == false)

    #expect(RemoteDesktopCanvasTouch.PointerButtons.none.isAccepted == true)
    #expect(RemoteDesktopCanvasTouch.PointerButtons.primary.isAccepted == true)
    #expect(RemoteDesktopCanvasTouch.PointerButtons.nonPrimary.isAccepted == false)

    // Indirect pointer (mouse/trackpad) and Apple Pencil start moving/dragging immediately (< 0.1 s).
    for kind in [RemoteDesktopCanvasTouch.TouchKind.indirectPointer, .pencil] {
      var direct = Harness(isTrackpad: false)
      direct.down([Finger(id: 1, point: Point(x: 200, y: 200), kind: kind)])
      direct.wait(0.02)
      direct.move([Finger(id: 1, point: Point(x: 225, y: 200), kind: kind)])
      #expect(
        direct.actions.contains { if case .directDragDown = $0 { true } else { false } },
        "direct kind=\(kind)"
      )
      direct.up()

      var pad = Harness(isTrackpad: true)
      pad.down([Finger(id: 1, point: Point(x: 200, y: 200), kind: kind)])
      pad.wait(0.02)
      pad.move([Finger(id: 1, point: Point(x: 225, y: 200), kind: kind)])
      let moved = pad.actions.contains {
        if case .trackpad(let steps) = $0 {
          return steps.contains { if case .move = $0 { true } else { false } }
        }
        return false
      }
      #expect(moved, "trackpad kind=\(kind)")
      pad.up()
    }

    // Control: a direct finger still buffers for 0.1 s.
    var finger = Harness(isTrackpad: false)
    finger.down([Finger(id: 1, point: Point(x: 200, y: 200), kind: .finger)])
    finger.wait(0.02)
    finger.move([Finger(id: 1, point: Point(x: 225, y: 200), kind: .finger)])
    #expect(finger.actions.isEmpty)
  }

  @Test func trackpadFollowingAlwaysEndsOnStationaryLiftCancelSecondFingerAndDisplayChange() {
    // 1. Trackpad slide 40 pt, rest 0.2 s, lift in place: emits `.trackpadEnd` once at the end,
    //    and once cursor sync ends interaction and hold-off passes, host cursor updates apply.
    var h = Harness(isTrackpad: true)
    var cursorSync = RemoteDesktopTrackpadCursorSync()
    var syncedUpTo = 0
    func syncCursor() {
      for action in h.actions[syncedUpTo...] {
        switch action {
        case .trackpad(let steps):
          if h.engine.isTrackpadFollowing { cursorSync.beginInteraction() }
          for step in steps {
            if case .move(let dx, let dy, let dt) = step {
              _ = cursorSync.applyTrackpadDelta(
                dx: dx, dy: dy, dt: dt, logicalWidth: 1600, logicalHeight: 900, at: h.time
              )
            }
          }
        case .trackpadEnd:
          cursorSync.endInteraction(at: h.time)
        default:
          break
        }
      }
      syncedUpTo = h.actions.count
    }

    h.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    syncCursor()
    h.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.15)
    syncCursor()
    #expect(h.engine.isTrackpadFollowing)
    #expect(h.canvasTrackpadFollowing)
    #expect(cursorSync.isInteracting)

    h.wait(0.2)
    syncCursor()
    let beforeLift = h.actions.count
    h.up()
    syncCursor()

    let liftActions = Array(h.actions.dropFirst(beforeLift))
    #expect(liftActions == [.trackpadEnd])
    #expect(h.actions.filter { $0 == .trackpadEnd }.count == 1)
    #expect(h.actions.last == .trackpadEnd)
    #expect(!h.engine.isTrackpadFollowing)
    #expect(!h.canvasTrackpadFollowing)
    #expect(!cursorSync.isInteracting)

    let afterHoldOff = h.time + RemoteDesktopTrackpadCursorSync.holdOffDuration(rttMs: nil) + 0.05
    let hostCursor = RemoteDesktopCursorState(x: 0.12, y: 0.84, visible: true, shape: .arrow)
    let outcome = cursorSync.receiveHostCursor(hostCursor, at: afterHoldOff, rttMs: nil, canControl: true)
    #expect(outcome == .applied)
    #expect(cursorSync.cursor.x == 0.12 && cursorSync.cursor.y == 0.84)

    // 2. Cancel while following emits `.trackpadEnd` once.
    var cancelled = Harness(isTrackpad: true)
    cancelled.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    cancelled.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.15)
    #expect(cancelled.engine.isTrackpadFollowing)
    cancelled.cancel()
    #expect(cancelled.actions.filter { $0 == .trackpadEnd }.count == 1)
    #expect(cancelled.actions.last == .trackpadEnd)
    #expect(!cancelled.engine.isTrackpadFollowing && !cancelled.canvasTrackpadFollowing)

    // 3. Second finger landing while following emits `.trackpadEnd` once.
    var secondFinger = Harness(isTrackpad: true)
    secondFinger.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    secondFinger.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.15)
    #expect(secondFinger.engine.isTrackpadFollowing)
    secondFinger.down([Finger(id: 2, point: Point(x: 280, y: 200))])
    #expect(secondFinger.actions.filter { $0 == .trackpadEnd }.count == 1)
    #expect(secondFinger.actions.last == .trackpadEnd)
    #expect(!secondFinger.engine.isTrackpadFollowing && !secondFinger.canvasTrackpadFollowing)
    secondFinger.up()
    #expect(secondFinger.actions.filter { $0 == .trackpadEnd }.count == 1)

    // 4. Display change while following emits `.trackpadEnd` once.
    var displaySwitch = Harness(isTrackpad: true)
    displaySwitch.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    displaySwitch.slide(to: [Finger(id: 1, point: Point(x: 240, y: 200))], duration: 0.15)
    #expect(displaySwitch.engine.isTrackpadFollowing)
    displaySwitch.environmentChange(displayChanged: true)
    #expect(displaySwitch.actions.filter { $0 == .trackpadEnd }.count == 1)
    #expect(displaySwitch.actions.last == .trackpadEnd)
    #expect(!displaySwitch.engine.isTrackpadFollowing && !displaySwitch.canvasTrackpadFollowing)
  }

  @Test func randomizedTrackpadSequenceAlwaysMatchesCanvasFollowingState() {
    struct DeterministicRNG {
      var state: UInt64
      mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
      }
      mutating func int(in range: Range<Int>) -> Int {
        range.lowerBound + Int(next() % UInt64(range.count))
      }
      mutating func double(in range: ClosedRange<Double>) -> Double {
        let unit = Double(next() >> 11) / Double(1 << 53)
        return range.lowerBound + (range.upperBound - range.lowerBound) * unit
      }
    }

    var rng = DeterministicRNG(state: 0x1522_F011_0AE0_5A1E)
    var h = Harness(isTrackpad: true, canControl: true)
    var downIds: [Int] = []
    var positions: [Int: Point] = [:]
    var nextId = 1
    var stationaryLiftHits = 0

    func checkFollowing(_ step: Int) {
      #expect(
        h.canvasTrackpadFollowing == h.engine.isTrackpadFollowing,
        "step=\(step) canvas=\(h.canvasTrackpadFollowing) engine=\(h.engine.isTrackpadFollowing)"
      )
      if downIds.isEmpty {
        #expect(!h.engine.isTrackpadFollowing, "still following with no fingers at step \(step)")
        #expect(!h.canvasTrackpadFollowing, "canvas still following with no fingers at step \(step)")
      }
    }

    for step in 0..<2000 {
      let op = rng.int(in: 0..<12)
      switch op {
      case 0, 1:
        if downIds.count < 3 {
          let id = nextId
          nextId += 1
          let p = Point(x: rng.double(in: 60...340), y: rng.double(in: 110...290))
          downIds.append(id)
          positions[id] = p
          h.down([Finger(id: id, point: p)])
        }
      case 2, 3, 4:
        if !downIds.isEmpty {
          h.wait(rng.double(in: 0.04...0.18), frameStep: 0.016)
          let moved = downIds.map { id -> Finger in
            let p = Point(x: rng.double(in: 40...360), y: rng.double(in: 100...300))
            positions[id] = p
            return Finger(id: id, point: p)
          }
          h.move(moved)
        }
      case 5, 6:
        // Stationary lift after pausing while following, or ordinary partial/full lift.
        if !downIds.isEmpty {
          h.wait(rng.double(in: 0.05...0.25), frameStep: 0.016)
          checkFollowing(step)
          let wasFollowingSingle = downIds.count == 1 && h.engine.isTrackpadFollowing
          if rng.int(in: 0..<3) == 0 && downIds.count > 1 {
            let idx = rng.int(in: 0..<downIds.count)
            let id = downIds.remove(at: idx)
            positions.removeValue(forKey: id)
            h.up([id])
          } else {
            let ids = downIds
            downIds.removeAll()
            positions.removeAll()
            h.up(ids)
            if wasFollowingSingle {
              stationaryLiftHits += 1
            }
          }
        }
      case 7:
        if !downIds.isEmpty {
          let ids = downIds
          downIds.removeAll()
          positions.removeAll()
          h.cancel(ids)
        }
      case 8:
        h.context.holdsMouseKey.toggle()
      case 9:
        downIds.removeAll()
        positions.removeAll()
        h.environmentChange(displayChanged: true)
      case 10:
        h.context.countsClicks.toggle()
        if rng.int(in: 0..<2) == 0 {
          downIds.removeAll()
          positions.removeAll()
          h.environmentChange(countsChanged: true)
        }
      default:
        h.wait(rng.double(in: 0.02...0.22), frameStep: 0.016)
      }
      checkFollowing(step)
    }

    if !downIds.isEmpty {
      h.up(downIds)
      downIds.removeAll()
      positions.removeAll()
    }
    h.wait(0.5)
    checkFollowing(2000)

    #expect(stationaryLiftHits >= 5, "stationaryLiftHits=\(stationaryLiftHits)")
    #expect(!h.engine.hasActiveFingers)
  }

  @Test(arguments: ["panel", "settled", "off", "counted", "display", "control", "double"])
  func directTapKeepsItsLiftTargetAcrossActions(scenario: String) {
    let counts = scenario == "counted"
    var h = Harness(isTrackpad: false, countsClicks: counts)
    h.context.containerSize = .init(width: 1024, height: 768)
    func layout(open: Bool) -> RemoteDesktopControlLayout {
      .init(
        size: CGSize(width: 1024, height: 768), safe: .init(top: 24, bottom: 20),
        video: CGSize(width: 1920, height: 1080), cutoutOnRight: false, showsLatency: true,
        hasShortcuts: scenario != "off", showsMouseKeys: true, panelOpen: open)
    }
    let before = layout(open: false)
    let after = layout(open: true)
    #expect(before.covers == after.covers)
    let shifted = RemoteDesktopViewport.Covers(top: 24, bottom: 200, shrinksVideo: true)
    h.context.viewport.covers = scenario == "off" ? before.covers : shifted
    let center = Point(
      x: 512,
      y: h.context.viewport.videoRect(
        videoSize: h.context.videoSize, containerSize: h.context.containerSize
      ).y
        + h.context.viewport.videoRect(videoSize: h.context.videoSize, containerSize: h.context.containerSize).height
        / 2)
    #expect(center.y == (scenario == "off" ? 384 : 296))
    let finger = Finger(id: 1, point: center)
    h.down([finger])
    h.wait(0.05)
    h.up()
    h.wait(scenario == "settled" ? 0.36 : 0.15)
    #expect(h.actions.isEmpty == (!counts && scenario != "settled"))
    h.engine.stopGlide()
    h.context.viewport.covers = after.covers
    #expect(after.picture(in: .init()).midY == 384)
    if scenario == "display" { h.environmentChange(displayChanged: true) }
    if scenario == "control" { h.setControl(false) }
    if scenario == "double" {
      h.down([finger])
      h.wait(0.05)
      h.up()
    }
    h.wait(0.4)
    if scenario == "display" || scenario == "control" {
      #expect(h.actions.isEmpty)
    } else if scenario == "double" {
      #expect(h.actions == [.directDoubleClick(point: center)])
    } else {
      var buttons = RemoteDesktopMouseButtons()
      buttons.countsClicks = counts
      var sticky = RemoteDesktopStickyModifiers()
      let events = h.actions.compactMap { action -> RemoteDesktopInputEvent? in
        guard case .directClick(let point, let order) = action else { return nil }
        return buttons.event(
          .left, .click, at: point, order: order, modifiers: &sticky, canControl: h.context.canControl)
      }
      #expect(events == [.mouseButton(button: .left, action: .click, x: 0.5, y: 0.5, clicks: counts ? 1 : nil)])
    }
  }

  @Test func settleTapFlushesWaitingClickBeforeExternalKeysAndNeverDoubles() {
    // 1. Direct touch without click counting: tap A, wait 0.2 s, settleTap emits one directClick
    //    at A; waiting another 0.5 s emits nothing else; another settleTap emits nothing.
    let targetA = Point(x: 180, y: 170)
    let remoteA = Point(x: 180.0 / 400, y: (170 - 87.5) / 225)
    var direct = Harness(isTrackpad: false, countsClicks: false)
    direct.down([Finger(id: 1, point: targetA)])
    direct.wait(0.05)
    direct.up()
    direct.wait(0.2)
    #expect(direct.actions.isEmpty)

    direct.settleTap()
    #expect(direct.actions == [.directClick(point: remoteA, order: .first)])
    direct.wait(0.5)
    #expect(direct.actions == [.directClick(point: remoteA, order: .first)])
    direct.settleTap()
    #expect(direct.actions == [.directClick(point: remoteA, order: .first)])

    // 2. Trackpad without click counting: tap, wait 0.2 s, settleTap emits one `.click`; waiting
    //    another 0.5 s emits nothing else; another settleTap emits nothing.
    var pad = Harness(isTrackpad: true, countsClicks: false)
    pad.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    pad.wait(0.05)
    pad.up()
    pad.wait(0.2)
    #expect(pad.actions.isEmpty)

    pad.settleTap()
    #expect(pad.actions == [.trackpad([.click])])
    pad.wait(0.5)
    #expect(pad.actions == [.trackpad([.click])])
    pad.settleTap()
    #expect(pad.actions == [.trackpad([.click])])

    // 3. Trackpad buffered slide (< 0.1 s): settleTap flushes buffered pointer motion so the
    //    pointer reaches its latest spot before the key acts, and later lift still ends following.
    var padBuffered = Harness(isTrackpad: true, countsClicks: false)
    padBuffered.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    padBuffered.slide(to: [Finger(id: 1, point: Point(x: 230, y: 200))], duration: 0.05)
    #expect(padBuffered.actions.isEmpty)
    padBuffered.settleTap()
    let movedX = padBuffered.actions.reduce(0.0) { sum, action in
      guard case .trackpad(let steps) = action else { return sum }
      return sum
        + steps.reduce(0.0) { s, step in
          if case .move(let dx, _, _) = step { s + dx } else { s }
        }
    }
    #expect(abs(movedX - 30.0) < 1e-6)
    #expect(padBuffered.engine.isTrackpadFollowing && padBuffered.canvasTrackpadFollowing)
    padBuffered.wait(0.08)
    padBuffered.up()
    #expect(padBuffered.actions.filter { $0 == .trackpadEnd }.count == 1)
    #expect(!padBuffered.engine.isTrackpadFollowing && !padBuffered.canvasTrackpadFollowing)

    // 4. Direct touch pending drag (< 0.1 s): settleTap leaves it untouched so pressing a mouse
    //    key still switches it to pointer steering when the join window ends.
    var directPendingDrag = Harness(isTrackpad: false, countsClicks: false)
    directPendingDrag.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    directPendingDrag.slide(to: [Finger(id: 1, point: Point(x: 225, y: 200))], duration: 0.05)
    #expect(directPendingDrag.actions.isEmpty)
    directPendingDrag.settleTap()
    #expect(directPendingDrag.actions.isEmpty)
    directPendingDrag.context.holdsMouseKey = true
    directPendingDrag.wait(0.06)
    directPendingDrag.up()
    #expect(!directPendingDrag.actions.contains { if case .directDragDown = $0 { true } else { false } })
    #expect(directPendingDrag.actions.filter { $0 == .steerBegin }.count == 1)
    #expect(directPendingDrag.actions.filter { $0 == .steerEnd }.count == 1)

    // 5. Idle or click-counting host with no waiting tap: settleTap emits nothing.
    var idleDirect = Harness(isTrackpad: false, countsClicks: false)
    idleDirect.settleTap()
    #expect(idleDirect.actions.isEmpty)

    var idlePad = Harness(isTrackpad: true, countsClicks: false)
    idlePad.settleTap()
    #expect(idlePad.actions.isEmpty)

    var counted = Harness(isTrackpad: true, countsClicks: true)
    counted.down([Finger(id: 1, point: Point(x: 200, y: 200))])
    counted.wait(0.05)
    counted.up()
    let afterCounted = counted.actions.count
    counted.settleTap()
    #expect(counted.actions.count == afterCounted)
  }
}

@Suite struct RemoteDesktopMouseKeysPreferenceTests {
  private let visibleCursor = RemoteDesktopCursorState(x: 0.5, y: 0.5, visible: true, shape: .arrow)

  @Test func directTouchStartsWithoutMouseButtonsOrPointerAndKeepsItsOwnChoice() throws {
    let suite = "RemoteDesktopMouseKeysPreferenceTests.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }

    // First time in direct touch (including iPad default): no buttons, no pointer.
    let initialDirect = RemoteDesktopMouseKeysPreference.isShown(isDirectTouch: true, in: defaults)
    #expect(!initialDirect)
    #expect(
      !RemoteDesktopMouseKeysPreference.showsPointer(
        isDirectTouch: true, canControl: true, showsMouseKeys: initialDirect,
        cursor: visibleCursor, cursorIncluded: false
      )
    )

    // First time in pointer mode: buttons on, pointer shown.
    let initialPointer = RemoteDesktopMouseKeysPreference.isShown(isDirectTouch: false, in: defaults)
    #expect(initialPointer)
    #expect(
      RemoteDesktopMouseKeysPreference.showsPointer(
        isDirectTouch: false, canControl: true, showsMouseKeys: initialPointer,
        cursor: visibleCursor, cursorIncluded: false
      )
    )

    // Toggling each mode keeps them independent.
    RemoteDesktopMouseKeysPreference.setShown(true, isDirectTouch: true, in: defaults)
    RemoteDesktopMouseKeysPreference.setShown(false, isDirectTouch: false, in: defaults)

    let savedDirect = RemoteDesktopMouseKeysPreference.isShown(isDirectTouch: true, in: defaults)
    let savedPointer = RemoteDesktopMouseKeysPreference.isShown(isDirectTouch: false, in: defaults)
    #expect(savedDirect)
    #expect(!savedPointer)
    // Turning on mouse buttons in direct touch reveals the pointer for those buttons.
    #expect(
      RemoteDesktopMouseKeysPreference.showsPointer(
        isDirectTouch: true, canControl: true, showsMouseKeys: savedDirect,
        cursor: visibleCursor, cursorIncluded: false
      )
    )
    // Pointer mode always shows the pointer even when on-screen buttons are off.
    #expect(
      RemoteDesktopMouseKeysPreference.showsPointer(
        isDirectTouch: false, canControl: true, showsMouseKeys: savedPointer,
        cursor: visibleCursor, cursorIncluded: false
      )
    )
  }

  @Test func existingSharedPreferenceAppliesOnlyToPointerMode() throws {
    for saved in [true, false] {
      let suite = "RemoteDesktopMouseKeysLegacy.\(UUID().uuidString)"
      let defaults = try #require(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }

      defaults.set(saved, forKey: "remoteDesktop.mouseButtons")
      #expect(RemoteDesktopMouseKeysPreference.isShown(isDirectTouch: false, in: defaults) == saved)
      #expect(RemoteDesktopMouseKeysPreference.isShown(isDirectTouch: true, in: defaults) == false)
    }
  }

  @Test func remoteDesktopViewSelectsPerModePreferenceWithoutExposingBothToPanelOrCanvas() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    let rdRoot = iosRoot.appendingPathComponent("YuyuCode/RemoteDesktop")

    let view = try String(contentsOf: rdRoot.appendingPathComponent("RemoteDesktopView.swift"), encoding: .utf8)
    #expect(view.contains("RemoteDesktopMouseKeysPreference.pointerKey"))
    #expect(view.contains("RemoteDesktopMouseKeysPreference.touchKey"))
    #expect(view.contains("showsMouseKeys: showsMouseKeysBinding"))

    let panel = try String(contentsOf: rdRoot.appendingPathComponent("RemoteDesktopPanel.swift"), encoding: .utf8)
    let canvas = try String(contentsOf: rdRoot.appendingPathComponent("RemoteDesktopCanvasView.swift"), encoding: .utf8)
    #expect(!panel.contains("touchMouseButtons"))
    #expect(!canvas.contains("touchMouseButtons"))
  }
}
