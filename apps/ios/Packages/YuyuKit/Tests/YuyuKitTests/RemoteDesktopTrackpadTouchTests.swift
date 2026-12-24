import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopTrackpadTouchTests {
  typealias Action = RemoteDesktopTrackpadTouch.Action

  /// What a hand does, one finger at a time.
  enum Step: Sendable {
    case tap
    case down
    case rest(Double)
    case slide(Double, speed: Double)
    case up
    case cancel
  }

  /// Plays the steps as UIKit reports them, 60 times a second and not at all while a finger is still,
  /// and lets the time in between pass as the app does.
  static func play(_ steps: Step..., counts: Bool = false) -> [Action] {
    var trackpad = RemoteDesktopTrackpadTouch(countsClicks: counts)
    var actions: [Action] = []
    var time = 100.0
    var x = 200.0
    func at() -> RemoteDesktopTrackpadTouch.Point { .init(x: x, y: 300) }
    func pass(_ seconds: Double) {
      time += seconds
      while let deadline = trackpad.deadline, deadline < time { actions += trackpad.wait(until: deadline) }
    }
    for step in steps {
      switch step {
      case .tap:
        actions += trackpad.down(at: at(), time: time)
        pass(0.06)
        actions += trackpad.up(at: at(), time: time)
      case .down: actions += trackpad.down(at: at(), time: time)
      case .rest(let seconds): pass(seconds)
      case .slide(let distance, let speed):
        let count = Int((distance.magnitude / speed * 60).rounded())
        for _ in 0..<count {
          pass(1.0 / 60)
          x += distance / Double(count)
          actions += trackpad.move(to: at(), time: time)
        }
      case .up: actions += trackpad.up(at: at(), time: time)
      case .cancel: actions += trackpad.cancel()
      }
    }
    return actions
  }

  static func buttons(_ actions: [Action]) -> [Action] {
    actions.filter { if case .move = $0 { false } else { true } }
  }

  /// How far the finger took the pointer, before anything speeds that up.
  static func way(_ actions: [Action]) -> Double {
    actions.reduce(0) { if case .move(let dx, _, _) = $1 { $0 + dx } else { $0 } }
  }

  // MARK: - Moving the pointer

  @Test(arguments: [0, 0.1, 0.5, 2]) func aSlideOnlyMovesThePointerHoweverLongTheFingerRested(rest: Double) {
    for speed in [20.0, 60, 300, 1200] {
      let actions = Self.play(.down, .rest(rest), .slide(40, speed: speed), .rest(1), .slide(-10, speed: speed), .up)
      #expect(Self.buttons(actions) == [], "at \(speed) pt/s")
      // From where the finger came down, not from where it was found to slide.
      #expect(abs(Self.way(actions) - 30) < 1e-9, "at \(speed) pt/s")
    }
  }

  @Test(arguments: [0.1, 0.2, 0.3]) func aSlideSoonAfterATapOnlyMovesThePointer(gap: Double) {
    for speed in [15.0, 20, 60, 300, 1200] {
      let actions = Self.play(.tap, .rest(gap), .down, .slide(40, speed: speed), .up)
      // The tap clicks where the pointer was, so before it moves.
      #expect(actions.first == .click, "at \(speed) pt/s")
      #expect(Self.buttons(actions) == [.click], "at \(speed) pt/s")
      #expect(abs(Self.way(actions) - 40) < 1e-9, "at \(speed) pt/s")
    }
  }

  // MARK: - Dragging

  @Test func theSecondTapStaysToHoldTheButtonUntilItLifts() {
    let actions = Self.play(
      .tap, .rest(0.1), .down, .rest(0.2), .slide(60, speed: 200), .rest(3), .slide(9, speed: 20), .up)
    #expect(actions.first == .press)
    #expect(actions.last == .release)
    #expect(Self.buttons(actions) == [.press, .release])
    #expect(abs(Self.way(actions) - 69) < 1e-9)

    // It settles a little as it comes down.
    let settling = Self.play(.tap, .rest(0.1), .down, .slide(4, speed: 60), .rest(0.2), .slide(60, speed: 200), .up)
    #expect(Self.buttons(settling) == [.press, .release])
    #expect(abs(Self.way(settling) - 60) < 1e-9)

    // Not long enough, or not in place.
    #expect(Self.buttons(Self.play(.tap, .rest(0.1), .down, .rest(0.1), .slide(60, speed: 200), .up)) == [.click])
    let away = Self.play(.tap, .rest(0.1), .down, .slide(8, speed: 200), .rest(0.4), .slide(60, speed: 200), .up)
    #expect(Self.buttons(away) == [.click])
  }

  @Test func aDragThatIsTakenAwayLetsGoOnce() {
    let cancelled = Self.play(
      .tap, .rest(0.1), .down, .rest(0.2), .slide(30, speed: 200), .cancel, .slide(30, speed: 200), .up, .rest(1))
    #expect(Self.buttons(cancelled) == [.press, .release])
    #expect(cancelled.last == .release)
    #expect(Self.play(.tap, .rest(0.1), .down, .rest(0.2), .cancel) == [.press, .release])
  }

  // MARK: - Tapping

  @Test func tapsClick() {
    // A click waits for a second tap as long as one may come.
    #expect(Self.play(.tap, .rest(0.34)) == [])
    #expect(Self.play(.tap, .rest(0.36)) == [.click])
    #expect(Self.play(.tap, .rest(0.3), .tap, .rest(1)) == [.doubleClick])
    #expect(Self.play(.tap, .rest(0.4), .tap, .rest(1)) == [.click, .click])
    #expect(Self.play(.tap, .rest(0.1), .tap, .rest(0.1), .tap, .rest(1)) == [.doubleClick, .click])

    // Fingers slip.
    #expect(Self.play(.down, .slide(8, speed: 100), .up, .rest(1)) == [.click])
    #expect(Self.play(.tap, .rest(0.1), .down, .slide(8, speed: 100), .up, .rest(1)) == [.doubleClick])

    // One that only rests asks for nothing, even if it trembles.
    #expect(Self.play(.down, .rest(0.5), .slide(1, speed: 60), .slide(-1, speed: 60), .up, .rest(1)) == [])
  }

  @Test func aSecondFingerTakesNoClickAway() {
    #expect(Self.play(.down, .rest(0.05), .cancel, .up, .rest(1)) == [])
    // The click comes at once, before what the two fingers do, and only once.
    #expect(Self.play(.tap, .rest(0.1), .down, .cancel) == [.click])
    #expect(Self.play(.tap, .rest(0.1), .cancel) == [.click])
    #expect(Self.play(.tap, .rest(0.1), .down, .cancel, .up, .rest(1)) == [.click])
  }

  // MARK: - A computer that counts clicks

  @Test func countedTapsClickAsTheFingerLifts() {
    #expect(Self.play(.tap, counts: true) == [.click])
    #expect(Self.play(.tap, .rest(1), counts: true) == [.click])
    #expect(Self.play(.tap, .rest(0.3), .tap, counts: true) == [.click, .nextClick])
    #expect(
      Self.play(.tap, .rest(0.1), .tap, .rest(0.1), .tap, .rest(1), counts: true) == [.click, .nextClick, .nextClick])
    #expect(Self.play(.tap, .rest(0.4), .tap, counts: true) == [.click, .click])
    #expect(Self.play(.down, .rest(0.5), .up, .rest(1), counts: true) == [])
    // One that rested in between, or moved the pointer, makes the next a first one.
    #expect(Self.play(.tap, .rest(0.1), .down, .slide(40, speed: 1200), .up, .tap, counts: true).last == .click)
  }

  @Test func aCountedTapIsNotClickedAgainByWhatFollows() {
    let drag = Self.play(.tap, .rest(0.1), .down, .rest(0.2), .slide(60, speed: 200), .up, .rest(1), counts: true)
    #expect(Self.buttons(drag) == [.click, .press, .release])
    let slide = Self.play(.tap, .rest(0.1), .down, .slide(40, speed: 300), .up, .rest(1), counts: true)
    #expect(Self.buttons(slide) == [.click])
    #expect(abs(Self.way(slide) - 40) < 1e-9)
    // A second finger.
    #expect(Self.play(.tap, .rest(0.1), .down, .cancel, .rest(1), counts: true) == [.click])
    #expect(Self.play(.down, .rest(0.05), .cancel, .rest(1), counts: true) == [])
    #expect(Self.play(.tap, .rest(0.1), .down, .cancel, .tap, counts: true) == [.click, .click])
  }

  // MARK: - Speed

  /// How far the pointer goes when a finger that rested slides 240 points evenly, and its touches
  /// come after these times. Each tells where the finger is by then, or where it was when that touch
  /// was due.
  static func reach(speed: Double, every times: [Double], asDue: Bool = false, rest: Double = 0) -> Double {
    var trackpad = RemoteDesktopTrackpadTouch()
    var actions = trackpad.down(at: .init(x: 0, y: 0), time: 0)
    let step = speed * times.reduce(0, +) / Double(times.count)
    var time = rest
    for index in 0..<Int((240 / step).rounded()) {
      time += times[index % times.count]
      let x = asDue ? Double(index + 1) * step : (time - rest) * speed
      actions += trackpad.move(to: .init(x: x, y: 0), time: time)
    }
    return actions.reduce(0) {
      guard case .move(let dx, let dy, let dt) = $1 else { return $0 }
      return $0 + RemoteDesktopTrackpadMath.acceleratedDelta(dx: dx, dy: dy, dt: dt).dx
    }
  }

  @Test(arguments: [100.0, 200, 400, 600, 800]) func unevenTouchesTakeThePointerAsFarAsEvenOnes(speed: Double) {
    let even = Self.reach(speed: speed, every: [1.0 / 60])
    for times in [[0.004, 0.0293], [0.002, 0.002, 0.046], [0.0083], [0.0083, 0.025], [0.012, 0.0214, 0.0166]] {
      for asDue in [false, true] {
        let uneven = Self.reach(speed: speed, every: times, asDue: asDue)
        #expect(abs(uneven / even - 1) < 0.1, "\(times), as due \(asDue): \(uneven) for \(even)")
      }
    }
    let rested = Self.reach(speed: speed, every: [1.0 / 60], rest: 2)
    #expect(abs(rested / even - 1) < 0.1, "rested: \(rested) for \(even)")
  }
}
