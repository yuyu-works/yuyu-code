import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopClicksTests {
  typealias Event = RemoteDesktopInputEvent
  typealias Point = RemoteDesktopViewport.Point

  static let place = Point(x: 0.4, y: 0.6)

  /// The fields a computer gets of each event, but for the ones it always gets.
  static func brief(_ events: [Event]) -> [String] {
    events.map {
      guard case .object(let json) = $0.json else { return "" }
      let held = if case .array(let names)? = json["modifiers"] { names.compactMap(\.stringValue) } else { [String]() }
      let count = json["clicks"]?.intValue.map { " \($0)" } ?? ""
      return held.map { "\($0)+" }.joined() + (json["action"]?.stringValue ?? "") + count
    }
  }

  /// A phone with a finger on the picture as a trackpad, and one on the on-screen left button.
  struct Phone {
    var buttons = RemoteDesktopMouseButtons()
    var sticky = RemoteDesktopStickyModifiers()
    var canControl = true
    var pointer = RemoteDesktopClicksTests.place
    var sent: [Event] = []

    init(counts: Bool) { buttons.countsClicks = counts }

    mutating func send(
      _ action: Event.MouseAction, _ order: RemoteDesktopMouseButtons.Order = .first, onKey: Bool = false,
      with button: Event.MouseButton = .left
    ) {
      let event = buttons.event(
        button, action, at: pointer, order: order, onKey: onKey, modifiers: &sticky, canControl: canControl)
      if let event { sent.append(event) }
    }

    mutating func touch(_ actions: [RemoteDesktopTrackpadTouch.Action]) {
      for action in actions {
        switch action {
        case .click: send(.click)
        case .nextClick: send(.click, .next)
        case .doubleClick: send(.doubleClick)
        case .press: send(.down, .drag)
        case .release: send(.up)
        case .move: pointer.x += 0.001
        }
      }
    }

    mutating func key(_ actions: [RemoteDesktopLeftKey.Action]) {
      for action in actions {
        switch action {
        case .click: send(.click, onKey: true)
        case .doubleClick: send(.doubleClick, onKey: true)
        case .press: send(.down, onKey: true)
        case .nextPress: send(.down, .next, onKey: true)
        case .release: send(.up, onKey: true)
        }
      }
    }
  }

  static func touch(_ steps: [RemoteDesktopTrackpadTouch.Action], counts: Bool, command: Bool = false) -> [String] {
    var phone = Phone(counts: counts)
    if command { phone.sticky.tap(.meta, at: 0) }
    phone.touch(steps)
    return brief(phone.sent)
  }

  /// Presses and releases the on-screen button at these times, and tells when each event goes out.
  static func key(_ way: RemoteDesktopLeftKey.Way, _ times: [Double]) -> [String] {
    var key = RemoteDesktopLeftKey()
    var phone = Phone(counts: way == .counted)
    var told: [String] = []
    func tell(_ time: Double) {
      told += brief(phone.sent).map { "\($0) @\(Int((time * 100).rounded()))" }
      phone.sent = []
    }
    for (index, time) in times.enumerated() {
      while let deadline = key.deadline, deadline < time {
        phone.key(key.settle())
        tell(deadline)
      }
      phone.key(index.isMultiple(of: 2) ? key.down(way, at: time) : key.up(at: time))
      tell(time)
    }
    if let deadline = key.deadline {
      phone.key(key.settle())
      tell(deadline)
    }
    return told
  }

  // MARK: - A finger on the picture

  @Test func theComputerIsToldWhichClickEachOneIs() {
    #expect(Self.touch([.click, .nextClick, .nextClick], counts: true) == ["click 1", "click 2", "click 3"])
    #expect(Self.touch([.click, .click], counts: true) == ["click 1", "click 1"])
    #expect(Self.touch([.click, .press, .release], counts: true) == ["click 1", "down 1", "up 1"])
    // No computer takes a higher count.
    let many = Self.touch([.click] + Array(repeating: .nextClick, count: 11), counts: true)
    #expect(many.suffix(4) == ["click 9", "click 9", "click 9", "click 9"])

    #expect(Self.touch([.doubleClick, .click], counts: false) == ["doubleClick", "click"])
    #expect(Self.touch([.press, .release], counts: false) == ["down", "up"])
  }

  @Test func theNextClicksTakeTheFirstOnesModifiersAndPlace() {
    #expect(
      Self.touch([.click, .nextClick, .click], counts: true, command: true) == [
        "meta+click 1", "meta+click 2", "click 1",
      ])
    #expect(
      Self.touch([.click, .press, .release, .click], counts: true, command: true)
        == ["meta+click 1", "meta+down 1", "up 1", "click 1"])
    #expect(Self.touch([.doubleClick, .click], counts: false, command: true) == ["meta+doubleClick", "click"])

    var phone = Phone(counts: true)
    phone.send(.click)
    phone.pointer = Point(x: 0.41, y: 0.61)
    phone.send(.click, .next)
    phone.send(.click)
    let places = phone.sent.map(\.json).map { $0["x"]?.numberValue }
    #expect(places == [0.4, 0.4, 0.41])
  }

  @Test func losingControlEndsTheClickRow() {
    var phone = Phone(counts: true)
    phone.sticky.tap(.meta, at: 0)
    phone.send(.click)

    phone.canControl = false
    phone.send(.click, .next)

    phone.canControl = true
    phone.pointer = Point(x: 0.8, y: 0.2)
    phone.send(.click, .next)

    #expect(Self.brief(phone.sent) == ["meta+click 1", "click 1"])
    #expect(phone.sent.last?.json["x"]?.numberValue == 0.8)
  }

  @Test func onlyLeftClicksMakeARow() {
    var phone = Phone(counts: true)
    phone.send(.click)
    phone.send(.click, with: .right)
    phone.send(.click, .next)
    phone.send(.down, .next, onKey: true)
    phone.buttons.endRow()
    phone.send(.click, .next)
    #expect(Self.brief(phone.sent) == ["click 1", "click", "click 1", "down 1", "click 1"])
  }

  @Test func aViewerThatOnlyWatchesSendsNothing() {
    for counts in [true, false] {
      var phone = Phone(counts: counts)
      phone.canControl = false
      phone.sticky.tap(.meta, at: 0)
      phone.touch([.click, .nextClick, .doubleClick, .press, .release])
      phone.key([.click, .press, .nextPress, .doubleClick, .release])
      phone.send(.click, with: .right)
      #expect(phone.sent == [])
      #expect(phone.buttons.releaseAll(at: Self.place) == [])
      #expect(phone.sticky.hasActiveModifiers)
    }
  }

  @Test func whatIsDownIsLetGoAsItWentDown() {
    var phone = Phone(counts: true)
    phone.send(.down, onKey: true)
    phone.send(.up, onKey: true)
    phone.send(.down, .next, onKey: true)
    #expect(Self.brief(phone.buttons.releaseAll(at: Self.place)) == ["up 2"])
    #expect(phone.buttons.releaseAll(at: Self.place) == [])
  }

  @Test func directTapsFollowWhenSoonAndClose() {
    var taps = RemoteDesktopTapRow()
    let at = Point(x: 100, y: 100)
    let near = Point(x: 125, y: 125)
    let atLimit = Point(x: 136, y: 100)
    let outsideLimit = Point(x: 136.1, y: 100)
    #expect(!taps.isFollowed(at: at, time: 1))
    var follows = [taps.tap(down: at, at: 1, up: at, at: 1.06)]
    follows.append(taps.tap(down: near, at: 1.3, up: near, at: 1.36))
    follows.append(taps.tap(down: at, at: 1.6, up: at, at: 1.66))
    #expect(follows == [false, true, true])
    #expect(taps.isFollowed(at: atLimit, time: 1.9))
    #expect(!taps.isFollowed(at: outsideLimit, time: 1.9))
    #expect(!taps.isFollowed(at: near, time: 2.1))
    taps.end()
    #expect(!taps.isFollowed(at: at, time: 1.7))
  }

  @Test func directTapRowsMeasureFromTheirFirstTap() {
    var taps = RemoteDesktopTapRow()
    let first = Point(x: 100, y: 100)
    let second = Point(x: 130, y: 100)
    let third = Point(x: 160, y: 100)
    let besideThird = Point(x: 175, y: 100)

    let firstFollows = taps.tap(down: first, at: 1, up: first, at: 1.05)
    let secondFollows = taps.tap(down: second, at: 1.2, up: second, at: 1.25)
    let thirdFollows = taps.tap(down: third, at: 1.4, up: third, at: 1.45)
    let fourthFollows = taps.tap(down: besideThird, at: 1.6, up: besideThird, at: 1.65)
    #expect(!firstFollows)
    #expect(secondFollows)
    #expect(!thirdFollows)
    #expect(fourthFollows)
  }

  // MARK: - The on-screen left button

  @Test func theButtonGoesDownAndUpWithTheFingerWhereClicksAreCounted() {
    #expect(Self.key(.counted, [0, 0.1]) == ["down 1 @0", "up 1 @10"])
    #expect(
      Self.key(.counted, [0, 0.1, 0.3, 0.4, 0.6, 0.7])
        == ["down 1 @0", "up 1 @10", "down 2 @30", "up 2 @40", "down 3 @60", "up 3 @70"])
    #expect(Self.key(.counted, [0, 0.1, 0.6, 0.7]) == ["down 1 @0", "up 1 @10", "down 1 @60", "up 1 @70"])
    #expect(Self.key(.counted, [0, 2]) == ["down 1 @0", "up 1 @200"])

    // Something else came in between, as a move of the pointer does.
    var key = RemoteDesktopLeftKey()
    #expect(key.down(.counted, at: 0) == [.press])
    #expect(key.up(at: 0.1) == [.release])
    #expect(key.settle() == [])
    #expect(key.down(.counted, at: 0.2) == [.press])
  }

  @Test func theButtonWaitsOnAMacThatDoesNotCount() {
    #expect(Self.key(.paired, [0, 0.1]) == ["click @35"])
    #expect(Self.key(.paired, [0, 0.1, 0.3, 0.4]) == ["doubleClick @40"])
    #expect(Self.key(.paired, [0, 0.1, 0.3, 0.4, 0.5, 0.6]) == ["doubleClick @40", "click @85"])
    #expect(Self.key(.paired, [0, 1]) == ["down @18", "up @100"])
    #expect(Self.key(.paired, [0, 0.1, 0.3, 1]) == ["click @48", "down @48", "up @100"])
    #expect(Self.key(.plain, [0, 0.1, 0.3, 0.4]) == ["down @0", "up @10", "down @30", "up @40"])
  }

  // MARK: - What the computer takes

  @Test func readsWhetherTheComputerCountsClicks() throws {
    let lists: [(JSONValue?, Bool)] = [
      (["input.clicks"], true), (["other", 3, "input.clicks"], true), ([], false), (["other"], false), (nil, false),
      (.null, false), ("input.clicks", false), (["input.clicks": true], false), (3, false),
    ]
    for (list, counts) in lists {
      var ready: JSONObject = ["type": "session.ready", "viewerId": "v"]
      var open: JSONObject = ["viewerId": "v", "mode": "control"]
      ready["capabilities"] = list
      open["capabilities"] = list
      guard
        case .sessionReady(_, _, _, _, _, _, _, _, _, _, _, let capabilities)? = RemoteDesktopHostToViewerControl(
          json: .object(ready))
      else {
        Issue.record("no session.ready with \(String(describing: list))")
        continue
      }
      #expect(capabilities.countsClicks == counts, "\(String(describing: list))")
      let result = try JSONValue.object(open).decode(as: RemoteDesktopOpenResult.self)
      #expect(result.capabilities.countsClicks == counts, "\(String(describing: list))")
      let text = try JSONDecoder().decode(
        RemoteDesktopOpenResult.self, from: JSONEncoder().encode(JSONValue.object(open)))
      #expect(text == result)
    }
  }

  @Test func aNewConnectionGoesByWhatItsComputerTakesAndStartsOver() {
    var phone = Phone(counts: false)
    for list in [["input.clicks"], ["input.clicks"], nil, ["input.clicks"], ["other"]] as [JSONValue?] {
      var ready: JSONObject = ["type": "session.ready", "viewerId": "v"]
      ready["capabilities"] = list
      guard
        case .sessionReady(_, _, _, _, _, _, _, _, _, _, _, let capabilities)? = RemoteDesktopHostToViewerControl(
          json: .object(ready))
      else {
        Issue.record("no session.ready")
        return
      }
      phone.buttons.forget()
      phone.buttons.countsClicks = capabilities.countsClicks
      // No click follows one that another connection was sent.
      phone.send(.click, .next)
      phone.send(.click, .next)
    }
    #expect(
      Self.brief(phone.sent) == [
        "click 1", "click 2", "click 1", "click 2", "click", "click", "click 1", "click 2", "click", "click",
      ])
  }

  @Test func clearingHeldInputReleasesTheClickAndStartsOver() {
    var phone = Phone(counts: true)
    phone.send(.down, onKey: true)
    phone.sent += phone.buttons.releaseAll(at: Self.place)
    phone.send(.down, .next, onKey: true)
    #expect(Self.brief(phone.sent) == ["down 1", "up 1", "down 1"])

    var leftKey = RemoteDesktopLeftKey()
    #expect(leftKey.down(.counted, at: 0) == [.press])
    #expect(leftKey.down(.counted, at: 0.2) == [.nextPress])
    leftKey = RemoteDesktopLeftKey()
    #expect(leftKey.down(.counted, at: 0.3) == [.press])
  }
}
