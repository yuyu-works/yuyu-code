import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopDisplayTests {
  private func metadata(_ index: Int, id: Int?) -> [JSONValue] {
    guard let id else { return [] }
    return [["id": .int(id), "index": .int(index), "width": 640, "height": 480]]
  }

  private func binary(_ type: String, index: Int, id: Int?) throws -> RemoteDesktopHostToViewerControl {
    let payload: JSONValue = [
      "type": .string(type), "viewerId": "viewer", "mode": "control", "activeDisplayIndex": .int(index),
      "displays": .array(metadata(index, id: id)),
    ]
    var stream = RemoteDesktopControlDecoder()
    let messages = try stream.push(RemoteDesktopBinaryCodec.encodeControlMessage(payload))
    let message = try #require(messages.first)
    return try #require(RemoteDesktopHostToViewerControl(json: message))
  }

  private func rpc(_ index: Int, id: Int?) throws -> RemoteDesktopEvent {
    try RemoteDesktopEvent(json: [
      "type": "remoteDesktop.displays", "viewerId": "viewer", "activeDisplayIndex": .int(index),
      "displays": .array(metadata(index, id: id)),
    ])
  }

  private func frame(
    _ index: Int, kind: RemoteDesktopFrame.Kind = .jpeg, capture: Int = 20_000, rpc: Bool = false
  ) throws -> RemoteDesktopFrame {
    if rpc {
      let event = try RemoteDesktopEvent(json: [
        "type": "remoteDesktop.frame", "viewerId": "viewer", "kind": .string(kind.rawValue),
        "seq": 2, "displayIndex": .int(index), "timestampUs": .int(capture), "data": "AQID",
      ])
      guard case .frame(let decoded) = event else { throw RemoteDesktopEvent.Malformed(type: "frame") }
      return decoded
    }
    let packet = RemoteDesktopVideoPacket(
      kind: kind, displayIndex: index, cursorIncluded: false, hardwareEncoded: true, seq: 2,
      timestampUs: UInt64(capture), width: 640, height: 480, payload: Data([1, 2, 3]))
    var stream = RemoteDesktopVideoStreamDecoder()
    let packets = try stream.push(RemoteDesktopBinaryCodec.encodeVideoPacket(packet))
    return try #require(packets.first).asFrame(viewerId: "viewer")
  }

  @Test(arguments: ["session.ready", "displays.changed", "rpc"])
  func replacementsRemovalAndDuplicateReports(_ source: String) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    func report(_ index: Int, id: Int?, foreground: Bool = true) throws -> RemoteDesktopDisplaySwitch.Change {
      if source == "rpc" { return screen.receive(try rpc(index, id: id), foreground: foreground) }
      return screen.receive(try binary(source, index: index, id: id), foreground: foreground)
    }
    if source == "rpc" {
      let open = try JSONValue.object([
        "viewerId": "viewer", "activeDisplayIndex": 0, "displays": .array(metadata(0, id: 1)),
      ]).decode(as: RemoteDesktopOpenResult.self)
      let initial = screen.open(open, foreground: true)
      #expect(initial.armWatchdog)
    } else {
      let initial = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
      #expect(initial.armWatchdog)
    }
    let first = gate.receive(try frame(0), display: screen, showingJPEG: false)
    let initialJob = try #require(first)
    #expect(screen.accepts(initialJob))
    screen.rendered()
    let same = try report(0, id: 1)
    #expect(!same.clearPicture && !same.releaseInput && !same.armWatchdog && !same.requestPicture)
    #expect(!screen.needsPicture && screen.accepts(initialJob))

    for (index, id, foreground) in [(0, 42, true), (1, 9, true), (0, 7, false)] {
      var buttons = RemoteDesktopMouseButtons()
      var sticky = RemoteDesktopStickyModifiers()
      var keys = RemoteDesktopHardwareKeys()
      _ = buttons.event(.left, .down, at: nil, modifiers: &sticky, canControl: !screen.needsPicture)
      _ = keys.event(
        usage: 6, action: .down, letterOrDigit: "KeyC", modifiers: [.meta], composing: false,
        canControl: !screen.needsPicture)
      let previous = gate.receive(try frame(screen.activeIndex), display: screen, showingJPEG: false)
      let late = try #require(previous)
      let changed = try report(index, id: id, foreground: foreground)
      #expect(changed.clearPicture && changed.releaseInput && screen.needsPicture)
      #expect(changed.armWatchdog == foreground && changed.requestPicture == foreground)
      #expect(!screen.accepts(late))
      var queue = RemoteDesktopInputQueue()
      queue.add(.mouseButton(button: .left, action: .down))
      if changed.releaseInput {
        for release in buttons.releaseAll(at: .init(x: 0, y: 0)) + keys.releaseAll() { queue.add(release) }
      }
      var sent: [JSONValue] = []
      while let event = queue.next(canControl: !screen.needsPicture) {
        sent.append(RemoteDesktopViewerToHostControl.input(event).json)
      }
      #expect(sent.count == 2 && sent.allSatisfy { $0["event"]?["action"] == "up" })
      let current = screen.generation
      let again = try report(index, id: id, foreground: foreground)
      #expect(!again.armWatchdog && !again.requestPicture && !again.clearPicture && screen.generation == current)
      let other = gate.receive(try frame(1 - index), display: screen, showingJPEG: false)
      #expect(other == nil && screen.needsPicture)
      if !foreground { screen.interrupted() }
      let valid = gate.receive(try frame(index, kind: .key), display: screen, showingJPEG: false)
      let job = try #require(valid)
      #expect(screen.accepts(job) && !job.dropStaleDisplay)
      screen.rendered()
      let stray = gate.receive(try frame(1 - index), display: screen, showingJPEG: false)
      #expect(stray == nil && !screen.needsPicture)
    }

    let missing = try report(0, id: nil)
    #expect(missing.releaseInput && missing.clearPicture && screen.needsPicture)
    let removed = gate.receive(try frame(0), display: screen, showingJPEG: false)
    #expect(removed == nil)
    let restored = try report(0, id: 7)
    #expect(restored.requestPicture && restored.armWatchdog && screen.needsPicture)
    let jpeg = gate.receive(try frame(0), display: screen, showingJPEG: false)
    let last = try #require(jpeg)
    #expect(screen.accepts(last) && last.step == .jpeg)
    screen.rendered()
    #expect(!screen.needsPicture)
  }

  @Test(arguments: [false, true])
  func earlyConfigCannotHideAnotherDisplaysPicture(alreadyShown: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    let jpeg = gate.receive(try frame(0), display: screen, showingJPEG: false)
    let old = try #require(jpeg)
    if alreadyShown { screen.rendered() }
    _ = gate.receive(try frame(1, kind: .config), display: screen, showingJPEG: alreadyShown)
    if alreadyShown { gate.lost() }
    let ready = screen.receive(
      try binary("session.ready", index: 1, id: 5), foreground: true, earlyIndices: gate.earlyIndices)
    #expect(ready.clearPicture && ready.armWatchdog && ready.requestPicture)
    #expect(!screen.accepts(old) && screen.needsPicture)
  }

  @Test func lateRepliesAndOtherScreensCannotUndoTheLatestSelection() throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    let early = gate.receive(try frame(1, kind: .config), display: screen, showingJPEG: false)
    let config = try #require(early)
    let ready = screen.receive(
      try binary("session.ready", index: 1, id: 5), foreground: true, earlyIndices: gate.earlyIndices)
    #expect(!ready.clearPicture && screen.accepts(config))
    screen.begin(index: 0)
    let first = screen.generation
    screen.begin(index: 1)
    let second = screen.generation
    #expect(!screen.acceptsReply(first) && screen.acceptsReply(second))
    let wrong = gate.receive(try frame(0), display: screen, showingJPEG: false)
    #expect(wrong == nil && screen.acceptsReply(second))
    let confirmation = screen.receive(try rpc(1, id: 5), foreground: true)
    #expect(!confirmation.clearPicture && !confirmation.armWatchdog && !screen.acceptsReply(second))
    let missing = try RemoteDesktopEvent(json: [
      "type": "remoteDesktop.displays", "viewerId": "viewer", "activeDisplayIndex": 1,
      "displays": .array(metadata(0, id: 20)),
    ])
    let change = screen.receive(missing, foreground: true)
    #expect(change.clearPicture && screen.active == nil)
  }

  private func notice(
    _ code: RemoteDesktopNoticeCode, rpc: Bool, screen: inout RemoteDesktopDisplaySwitch, atUs: Int64 = 0
  ) throws -> RemoteDesktopDisplaySwitch.Change {
    let json: JSONValue = [
      "type": .string(rpc ? "remoteDesktop.notice" : "notice"), "code": .string(code.rawValue),
      "viewerId": "viewer", "message": "",
    ]
    if rpc { return screen.receive(try RemoteDesktopEvent(json: json), foreground: true, atUs: atUs) }
    var decoder = RemoteDesktopControlDecoder()
    let payloads = try decoder.push(RemoteDesktopBinaryCodec.encodeControlMessage(json))
    let payload = try #require(payloads.first)
    let control = try #require(RemoteDesktopHostToViewerControl(json: payload))
    return screen.receive(control, foreground: true, atUs: atUs)
  }

  @Test(arguments: [true, false])
  func shortcutsNeedTheCurrentCanvasAfterDisplayLoss(rpc: Bool) throws {
    var display = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    var surface = RemoteDesktopShortcutSurface()
    let first = UUID()
    let second = UUID()
    let ready = try binary("session.ready", index: 0, id: 1)
    let paste = try #require(RemoteDesktopShortcut(id: "paste"))
    func check(_ allowed: Bool) {
      let input = RemoteDesktopShortcutInput(
        canControl: display.allowsShortcuts && surface.ready, connection: .connected, foreground: true, session: nil)
      var events: [RemoteDesktopInputEvent] = []
      var pastes = 0
      let tapped = input.send(paste, isMac: true, paste: { pastes += 1; return true }) { events.append($0) }
      let tried = input.send(.init(code: "KeyK")) { events.append($0) }
      #expect(input.visible(typing: false, dictating: false, panelOpen: false) == allowed)
      #expect(tapped == allowed && tried == allowed && pastes == (allowed ? 1 : 0))
      #expect(events.count == (allowed ? 2 : 0))
    }
    _ = display.receive(ready, foreground: true)
    surface.setForeground(true)
    surface.attach(first)
    let firstTicket = surface.ticket
    let initial = gate.receive(try frame(0, rpc: rpc), display: display, showingJPEG: false)
    try #require(initial?.step == .jpeg)
    display.rendered()
    surface.presented(firstTicket, on: first)
    check(true)
    let detached = surface.detach(first)
    #expect(detached)
    check(false)
    surface.attach(second)
    surface.presented(firstTicket, on: second)
    surface.presented(firstTicket, on: first)
    check(false)
    let secondTicket = surface.ticket
    let replacement = gate.receive(try frame(0, rpc: rpc), display: display, showingJPEG: true)
    try #require(replacement?.step == .jpeg)
    check(false)
    surface.presented(secondTicket, on: second)
    check(true)
    _ = try notice(.noActiveDisplay, rpc: rpc, screen: &display)
    surface.invalidate()
    gate.lost()
    check(false)
    _ = try notice(.screenLocked, rpc: rpc, screen: &display)
    _ = try notice(.screenUnlocked, rpc: rpc, screen: &display)
    check(false)
    _ = display.receive(ready, foreground: true)
    check(false)
    let current = gate.receive(try frame(0, rpc: rpc), display: display, showingJPEG: true)
    try #require(current?.step == .jpeg)
    check(false)
    display.rendered()
    surface.presented(secondTicket, on: second)
    check(false)
    let fresh = surface.ticket
    surface.presented(fresh, on: second)
    check(true)
  }

  @Test(arguments: [true, false])
  func lockSurvivesTheBannerAndFurtherPictures(rpc: Bool) throws {
    var display = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    let ready = try binary("session.ready", index: 0, id: 1)
    _ = display.receive(ready, foreground: true)
    #expect(!display.allowsShortcuts)
    for locked in [false, true] {
      if locked {
        let update = try notice(.screenLocked, rpc: rpc, screen: &display)
        #expect(update.releaseInput && !update.lostPicture)
        // Replacing or dismissing the banner does not grant access.
        _ = try notice(.displayReady, rpc: rpc, screen: &display)
        _ = display.receive(ready, foreground: true)
      }
      let work = gate.receive(try frame(0, rpc: rpc), display: display, showingJPEG: false)
      let job = try #require(work)
      #expect(display.accepts(job))
      display.rendered()
      #expect(display.gotPicture && display.allowsShortcuts == !locked)
      let input = RemoteDesktopShortcutInput(
        canControl: display.allowsShortcuts, connection: .connected, foreground: true, session: nil)
      var events: [RemoteDesktopInputEvent] = []
      let sent = input.send(.init(code: "KeyK")) { events.append($0) }
      #expect(sent == !locked && events.count == (locked ? 0 : 2))
    }
    _ = try notice(.screenUnlocked, rpc: rpc, screen: &display)
    #expect(display.allowsShortcuts)
    _ = try notice(.permissionLost, rpc: rpc, screen: &display)
    _ = try notice(.screenUnlocked, rpc: rpc, screen: &display)
    #expect(!display.allowsShortcuts)
  }

  @Test(arguments: [RemoteDesktopNoticeCode.displayAsleep, .noActiveDisplay], [false, true])
  func onlyOneWakeWhileWaitingForTheDisplay(_ code: RemoteDesktopNoticeCode, rpc legacy: Bool) throws {
    for path in ["first", "reconnect", "switch"] {
      for live in [false, true] {
        var screen = RemoteDesktopDisplaySwitch()
        var gate = RemoteDesktopFrameGate()
        let ready = try binary("session.ready", index: 0, id: 1)
        _ = screen.receive(ready, foreground: true)
        if path != "first" {
          let initial = gate.receive(try frame(0), display: screen, showingJPEG: false)
          let rendered = try #require(initial)
          #expect(screen.accepts(rendered))
          screen.rendered()
          if path == "reconnect" {
            screen.reset()
            _ = screen.receive(ready, foreground: true)
          } else {
            _ = screen.receive(try binary("displays.changed", index: 1, id: 2), foreground: true)
          }
        }
        let index = screen.activeIndex
        let video = gate.receive(try frame(index), display: screen, showingJPEG: false)
        let previous = try #require(video)
        if live { screen.rendered() }
        #expect(!screen.canWake(hasControl: true, foreground: true))
        let loss = try notice(code, rpc: legacy, screen: &screen)
        #expect(loss.releaseInput && loss.lostPicture && !loss.requestPicture)
        #expect(!screen.accepts(previous) && screen.needsPicture)
        // The banner can be dismissed independently of the host's condition.
        #expect(code.effect(on: nil, message: "") == .show && code.endsWithPicture)
        #expect(screen.unavailable == code && screen.canWake(hasControl: true, foreground: true))
        var queue = RemoteDesktopInputQueue()
        queue.add(.text("test"))
        queue.add(.mouseMove(x: 0.5, y: 0.5))
        queue.add(.mouseButton(button: .left, action: .click))
        queue.add(.key(code: "KeyV", action: .press, modifiers: [.meta]))
        queue.add(.key(code: "KeyC", action: .up))
        let release = queue.next(canControl: !screen.needsPicture)
        #expect(release == .key(code: "KeyC", action: .up) && queue.isEmpty)
        for (control, active) in [(false, true), (true, false)] {
          let blocked = screen.wake(hasControl: control, foreground: active)
          #expect(blocked == nil)
        }
        var sent: [JSONValue] = []
        for _ in 0..<3 {
          if let event = screen.wake(hasControl: true, foreground: true) {
            sent.append(RemoteDesktopViewerToHostControl.input(event).json)
          }
          let duplicate = try notice(code, rpc: legacy, screen: &screen)
          #expect(duplicate.lostPicture && !duplicate.releaseInput && !duplicate.armWatchdog)
        }
        #expect(sent == [["type": "input", "event": ["kind": "key", "code": "ShiftLeft", "action": "press"]]])
        #expect(!screen.canWake(hasControl: true, foreground: true) && screen.needsPicture)
      }
    }
  }

  @Test(arguments: ["video", "list", "rpc", "ready", "display_ready"])
  func recoveryDoesNotRequireTheBanner(_ source: String) throws {
    for code in [RemoteDesktopNoticeCode.displayAsleep, .noActiveDisplay] {
      var screen = RemoteDesktopDisplaySwitch()
      var gate = RemoteDesktopFrameGate()
      let ready = try binary("session.ready", index: 0, id: 1)
      _ = screen.receive(ready, foreground: true)
      if code == .noActiveDisplay {
        _ = screen.receive(try binary("displays.changed", index: 0, id: nil), foreground: true)
      }
      _ = try notice(code, rpc: false, screen: &screen)
      #expect(RemoteDesktopNoticeCode.displayReady.effect(on: code, message: "") == .clear)
      if source != "video" {
        let change: RemoteDesktopDisplaySwitch.Change
        switch source {
        case "list": change = screen.receive(try binary("displays.changed", index: 0, id: 1), foreground: true)
        case "rpc": change = screen.receive(try rpc(0, id: 1), foreground: true)
        case "ready": change = screen.receive(ready, foreground: true)
        default: change = try notice(.displayReady, rpc: true, screen: &screen)
        }
        #expect(change.recovered && change.requestPicture && change.armWatchdog)
        #expect(screen.unavailable == nil && !screen.canWake(hasControl: true, foreground: true))
      }
      let delta = gate.receive(try frame(0, kind: .delta), display: screen, showingJPEG: false)
      #expect(delta?.step == .skip && screen.needsPicture)
      let key = gate.receive(try frame(0, kind: .key), display: screen, showingJPEG: false)
      #expect(key?.step == .decode && screen.needsPicture)
      gate.lost()  // The key arrived without configuration and could not be decoded.
      let jpeg = gate.receive(try frame(0), display: screen, showingJPEG: false)
      let current = try #require(jpeg)
      #expect(screen.accepts(current) && current.step == .jpeg)
      screen.rendered()
      #expect(!screen.needsPicture && screen.unavailable == nil)
      let locked = try notice(.screenLocked, rpc: false, screen: &screen)
      #expect(locked.releaseInput && !screen.allowsShortcuts && !screen.needsPicture)
      #expect(!screen.canWake(hasControl: true, foreground: true))
      _ = try notice(code, rpc: true, screen: &screen)
      #expect(screen.canWake(hasControl: true, foreground: true))
    }
  }

  @Test(arguments: [false, true])
  func delayedPreSleepFramesDoNotRestoreInput(rpc: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    func receive(_ capture: Int, _ arrival: Int64, _ kind: RemoteDesktopFrame.Kind) throws -> RemoteDesktopFrameGate.Job? {
      gate.receive(
        try frame(0, kind: kind, capture: capture, rpc: rpc), display: screen, showingJPEG: true, atUs: arrival)
    }
    let first = try receive(10_000, 110_000, .jpeg)
    #expect(first?.step == .jpeg)
    screen.rendered()
    _ = try receive(20_000, 200_000, .jpeg)  // Longer transit must not move the clock baseline.
    _ = try notice(.displayAsleep, rpc: rpc, screen: &screen, atUs: 210_000)
    gate.lost()
    var inputs = RemoteDesktopInputQueue()
    for (capture, arrival, kind) in [(50_000, 3_210_000, RemoteDesktopFrame.Kind.jpeg), (60_000, 3_211_000, .key)] {
      let config = try receive(1, Int64(arrival - 1), .config)
      #expect(config?.step == .configure)
      let stale = try receive(capture, Int64(arrival), kind)
      #expect(stale == nil && gate.waitingForKey && screen.canWake(hasControl: true, foreground: true))
      inputs.add(.mouseButton(button: .left, action: .click))
      let blocked = inputs.next(canControl: !screen.needsPicture)
      #expect(blocked == nil)
    }
    let new = try receive(3_100_000, 3_212_000, .jpeg)
    let job = try #require(new)
    #expect(screen.accepts(job) && screen.needsPicture)
    screen.rendered()
    inputs.add(.mouseButton(button: .left, action: .click))
    let click = inputs.next(canControl: !screen.needsPicture)
    #expect(click != nil && !screen.canWake(hasControl: true, foreground: true))
  }

  @Test(arguments: [RemoteDesktopNoticeCode.displayAsleep, .noActiveDisplay])
  func anotherLossInvalidatesInFlightVideoWithoutAnotherWake(_ code: RemoteDesktopNoticeCode) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    _ = try notice(.displayAsleep, rpc: false, screen: &screen, atUs: 90_000)
    _ = screen.wake(hasControl: true, foreground: true)
    let jpeg = gate.receive(try frame(0), display: screen, showingJPEG: false, atUs: 120_000)
    let old = try #require(jpeg)
    let loss = try notice(code, rpc: true, screen: &screen, atUs: 160_000)
    #expect(!loss.armWatchdog && !loss.releaseInput && loss.lostPicture)
    #expect(!screen.accepts(old) && screen.wakeSent && screen.needsPicture)
    _ = try notice(.displayReady, rpc: true, screen: &screen, atUs: 170_000)
    let stale = gate.receive(try frame(0, capture: 55_000), display: screen, showingJPEG: false, atUs: 190_000)
    #expect(stale == nil)
  }

  @Test(arguments: [true, false])
  func recoveryAllowsRestartedClocksAndUntimedVideo(restarted: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    _ = gate.receive(try frame(0), display: screen, showingJPEG: false, atUs: 10_000)
    screen.rendered()
    _ = try notice(.displayAsleep, rpc: false, screen: &screen, atUs: 20_000)
    let early = gate.receive(try frame(0, capture: 0), display: screen, showingJPEG: false, atUs: 3_020_000)
    #expect(early == nil)
    let next = gate.receive(
      try frame(0, capture: restarted ? 1 : 0), display: screen, showingJPEG: false, atUs: 3_020_001)
    #expect(next?.step == .jpeg)
  }
}
