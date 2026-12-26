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
    let maxStep = RemoteDesktopScroll.fastest * (1 - exp(-RemoteDesktopScroll.friction * 16)) / RemoteDesktopScroll.friction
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
