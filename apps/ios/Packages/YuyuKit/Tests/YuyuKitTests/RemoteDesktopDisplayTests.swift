import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopDisplayTests {
  private let zero = RemoteDesktopDisplay(id: 10, index: 0, name: "", width: 640, height: 480)
  private let main = RemoteDesktopDisplay(id: 11, index: 1, name: "", width: 640, height: 480, primary: true)
  private let side = RemoteDesktopDisplay(id: 12, index: 2, name: "", width: 640, height: 480)

  private func shownSide() throws -> RemoteDesktopDisplaySwitch {
    var screen = RemoteDesktopDisplaySwitch()
    _ = screen.receive(try binary("session.ready", index: 2, id: 12), foreground: true)
    screen.rendered()
    return screen
  }

  @Test(arguments: [false, true], [false, true])
  func lockRejectsOldPicturesOnEitherSideOfTheNotice(rpc: Bool, arrivedFirst: Bool) throws {
    var screen = try shownSide()
    var gate = RemoteDesktopFrameGate()
    let old = try frame(2, kind: .key, rpc: rpc)
    let pending = arrivedFirst ? gate.receive(old, display: screen, showingJPEG: false) : nil
    let change: RemoteDesktopDisplaySwitch.Change
    if rpc {
      let event = try RemoteDesktopEvent(json: [
        "type": "remoteDesktop.notice", "viewerId": "viewer", "code": "screen_locked", "afterSeq": 2,
      ])
      change = screen.receive(event, foreground: true)
    } else {
      let control = try #require(
        RemoteDesktopHostToViewerControl(json: [
          "type": "notice", "code": "screen_locked", "afterSeq": 2,
        ]))
      change = screen.receive(control, foreground: true)
    }
    #expect(change.releaseInput && change.requestPicture && change.armWatchdog)
    #expect(screen.needsPicture)
    if let pending { #expect(!screen.accepts(pending)) }
    gate.lost()
    for kind in [RemoteDesktopFrame.Kind.jpeg, .config, .key, .delta] {
      let stale = try frame(2, kind: kind, rpc: rpc)
      let rejected = gate.receive(stale, display: screen, showingJPEG: false)
      #expect(rejected == nil)
    }
    _ = try notice(.screenUnlocked, rpc: rpc, screen: &screen)
    #expect(screen.needsPicture && !screen.accepts(old))
    var next = old
    next.seq = 3
    let job = gate.receive(next, display: screen, showingJPEG: false)
    #expect(job?.step == .decode && job?.dropStaleDisplay == false && screen.needsPicture)
    screen.rendered()
    #expect(!screen.needsPicture && !screen.accepts(old))
  }

  @Test(arguments: [false, true])
  func lockAndDisplaySelectionWaitForTheRightKeyframe(lockFirst: Bool) throws {
    var screen = try shownSide()
    var gate = RemoteDesktopFrameGate()
    if lockFirst { _ = try notice(.screenLocked, rpc: false, screen: &screen) }
    screen.begin(index: 1)
    let selection = screen.generation
    if !lockFirst { _ = try notice(.screenLocked, rpc: false, screen: &screen) }
    #expect(screen.acceptsReply(selection))
    gate.lost()
    _ = screen.receive(try binary("displays.changed", index: 1, id: 11), foreground: true)
    let wrong = try frame(2, kind: .key)
    let delta = try frame(1, kind: .delta)
    let key = try frame(1, kind: .key)
    #expect(!screen.accepts(wrong))
    let skipped = gate.receive(delta, display: screen, showingJPEG: false)
    #expect(skipped?.step == .skip)
    let started = gate.receive(key, display: screen, showingJPEG: false)
    let pending = try #require(started)
    _ = try notice(.screenLocked, rpc: false, screen: &screen)
    #expect(!screen.accepts(pending) && screen.needsPicture)
    gate.lost()
    let retry = gate.receive(key, display: screen, showingJPEG: false)
    let replacement = try #require(retry)
    #expect(screen.accepts(replacement) && replacement.step == .decode && screen.needsPicture)
    screen.rendered()
    #expect(!screen.needsPicture && screen.activeIndex == 1)
  }

  @Test func lockKeepsTheLegacyScreenAndResetsTheCutoffOnlyForANewViewer() throws {
    var screen = try shownSide()
    let stale = try frame(2)
    screen.screenLocked(afterSeq: 2)
    screen.screenLocked(afterSeq: 1)
    screen.screenLocked()
    let omitted = RemoteDesktopEvent.displays(viewerId: "viewer", displays: [main], activeDisplayIndex: 2)
    let change = screen.receive(omitted, foreground: true)
    #expect(change.select == nil && !screen.missing && !screen.accepts(stale))
    var fresh = stale
    fresh.seq = 3
    #expect(screen.accepts(fresh) && screen.coveredUntilPicture)
    screen.reset()
    _ = screen.receive(try binary("session.ready", index: 2, id: 12), foreground: true)
    #expect(screen.accepts(stale) && screen.coveredUntilPicture)
    _ = try notice(.screenLocked, rpc: false, screen: &screen)
    #expect(screen.needsPicture && screen.accepts(stale))
    screen.rendered()
    #expect(!screen.coveredUntilPicture && !screen.needsPicture)
  }

  @Test(arguments: [false, true])
  func returningRechecksTheHostListBeforeUsingThePicture(legacy: Bool) throws {
    var screen = try shownSide()
    var gate = RemoteDesktopFrameGate()
    let pending = gate.receive(try frame(2), display: screen, showingJPEG: false)
    let old = try #require(pending)
    let other = try frame(0)
    screen.begin(index: 0)
    screen.reset()  // Lost before the manual switch rendered.
    #expect(!screen.accepts(old))
    #expect(screen.preferred(in: [zero, main, side]) == 2)
    #expect(screen.preferred(in: []) == nil)
    #expect(!screen.accepts(other))
    var moved = side
    moved.index = 3
    let monitors = [zero, main, moved]
    #expect(screen.preferred(in: monitors) == 3)
    let change: RemoteDesktopDisplaySwitch.Change
    if legacy {
      change = screen.open(
        .init(
          viewerId: "v", mode: .control, displays: monitors, activeDisplayIndex: 0, codec: .h264,
          hardwareEncoder: false, width: 640, height: 480), foreground: true)
    } else {
      let ready = try #require(
        RemoteDesktopHostToViewerControl(json: [
          "type": "session.ready", "viewerId": "v", "activeDisplayIndex": 0,
          "displays": [["index": 0, "id": 10], ["index": 1, "id": 11, "primary": true], ["index": 3, "id": 12]],
        ]))
      change = screen.receive(ready, foreground: true)
    }
    #expect(change.select == 3 && screen.needsPicture)
    #expect(!screen.accepts(other))
    screen.begin(index: 3)
    #expect(!screen.accepts(other))
    let confirmed = screen.receive(.displaysChanged(displays: monitors, activeDisplayIndex: 3), foreground: true)
    #expect(confirmed.select == nil && screen.needsPicture)
    let next = try frame(3)
    #expect(screen.accepts(next))
    screen.rendered()
    #expect(screen.shown?.index == 3 && screen.fitGeneration == 0)
  }

  @Test(arguments: ["session.ready", "displays.changed", "empty"], [0, 1])
  func automaticSelectionFollowsTheFullListUntilRender(_ source: String, reported: Int) throws {
    var screen = try shownSide()
    screen.reset()
    var sent: [Int] = []
    func receive(_ type: String, _ index: Int, _ list: [JSONValue]) throws {
      let control = try #require(
        RemoteDesktopHostToViewerControl(json: [
          "type": .string(type), "viewerId": "v", "activeDisplayIndex": .int(index), "displays": .array(list),
        ]))
      let change = screen.receive(control, foreground: true)
      if let target = change.select {
        sent.append(target)
        screen.begin(index: target, automatic: true)
      }
      #expect(screen.needsPicture && screen.shown?.index == 2)
    }
    let partial: [JSONValue] = [["index": 0, "id": 10], ["index": 1, "id": 11, "primary": true]]
    let full = partial + metadata(3, id: 12)
    try receive("session.ready", 0, partial)
    try receive("displays.changed", 0, partial)
    #expect(sent == [1])
    if source == "empty" { try receive("displays.changed", 1, []) }
    try receive(source == "session.ready" ? source : "displays.changed", reported, full)
    try receive("displays.changed", reported, full)
    #expect(sent == [1, 3])
    let rejected = try frame(1)
    #expect(!screen.accepts(rejected))
    try receive("displays.changed", 3, full)
    let restored = try frame(3)
    #expect(screen.accepts(restored) && sent == [1, 3])
    screen.rendered()
    #expect(screen.shown?.index == 3 && !screen.needsPicture && screen.fitGeneration == 0)
  }

  @Test func automaticTargetReRequestsWhenHostMovesAfterConfirmation() throws {
    var screen = try shownSide()
    screen.reset()
    let list = [main, side]
    let opened = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 2), foreground: true)
    #expect(opened.select == nil && screen.activeIndex == 2 && screen.needsPicture)
    // No automatic select is in flight (pendingReply == nil), so a host switch back to 1 must not be swallowed.
    let moved = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 1), foreground: true)
    #expect(moved.select == 2 && screen.activeIndex == 1 && screen.needsPicture)
  }

  @Test(arguments: [2, 3], [false, true])
  func restoringByIdentityKeepsTheCaptureCutoffUntilRender(index: Int, legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    _ = screen.receive(try binary("session.ready", index: 2, id: 12), foreground: true)
    let first = gate.receive(try frame(2, rpc: legacy), display: screen, showingJPEG: false, atUs: 120_000)
    let old = try #require(first)
    screen.rendered()
    let loss = screen.receive(
      .displaysChanged(displays: [], activeDisplayIndex: 2), foreground: true, atUs: 160_000)
    gate.lost()
    #expect(loss.clearPicture && loss.releaseInput && screen.needsPicture && !screen.accepts(old))
    var returned = side
    returned.index = index
    let restored = screen.receive(
      .displaysChanged(displays: [main, returned], activeDisplayIndex: 1), foreground: true, atUs: 170_000)
    #expect(restored.select == index && screen.needsPicture)
    screen.begin(index: index)
    let token = screen.generation
    let ack: RemoteDesktopDisplaySwitch.Change
    if legacy {
      let reply = try JSONValue.object(["activeDisplayIndex": .int(index)]).decode(
        as: RemoteDesktopSelectDisplayResult.self)
      ack = screen.selected(reply, foreground: true)
    } else {
      let ready = try #require(
        RemoteDesktopHostToViewerControl(json: [
          "type": "session.ready", "viewerId": "viewer", "activeDisplayIndex": .int(index),
        ]))
      ack = screen.receive(ready, foreground: true, atUs: 180_000)
    }
    #expect(!ack.releaseInput && !ack.clearPicture && !screen.missing && screen.active == returned)
    #expect(screen.generation == token && !screen.acceptsReply(token) && screen.needsPicture)
    let stale = gate.receive(
      try frame(index, capture: 60_000, rpc: legacy), display: screen, showingJPEG: false, atUs: 200_000)
    #expect(stale == nil && screen.needsPicture)
    let current = gate.receive(
      try frame(index, capture: 90_000, rpc: legacy), display: screen, showingJPEG: false, atUs: 210_000)
    let shown = try #require(current)
    #expect(screen.accepts(shown) && screen.needsPicture)
    screen.rendered()
    #expect(!screen.needsPicture && screen.shown == returned && screen.fitGeneration == 0)
  }

  @Test func absentReusedAndAmbiguousScreensGoToPrimaryAndFit() throws {
    var reused = side
    reused.id = 90
    var duplicate = side
    duplicate.index = 3
    let unknown = try JSONValue.object(["index": 2]).decode(as: RemoteDesktopDisplay.self)
    for extra: [RemoteDesktopDisplay] in [[], [reused], [side, duplicate], [unknown]] {
      var screen = try shownSide()
      let list = [zero, main] + extra
      #expect(screen.preferred(in: list) == 1)
      #expect(screen.preferred(in: [zero]) == 0)
      let report = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 2), foreground: true)
      #expect(report.select == 1)
      screen.begin(index: 1)
      let old = try frame(2)
      #expect(!screen.accepts(old))
      _ = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 1), foreground: true)
      screen.rendered()
      #expect(screen.shown == main && screen.fitGeneration == 1)
    }
  }

  @Test(arguments: [false, true])
  func absentListUsesTheDefaultButEmptyListWaits(legacy: Bool) throws {
    for empty in [false, true] {
      var screen = try shownSide()
      screen.reset()
      var fields: [String: JSONValue] = ["type": "session.ready", "viewerId": "v", "activeDisplayIndex": 0]
      if empty { fields["displays"] = [] }
      if legacy {
        _ = screen.open(try JSONValue.object(fields).decode(as: RemoteDesktopOpenResult.self), foreground: true)
      } else {
        let ready = try #require(RemoteDesktopHostToViewerControl(json: .object(fields)))
        _ = screen.receive(ready, foreground: true)
      }
      let first = try frame(0)
      #expect(screen.accepts(first) == !empty)
      if empty {
        let list = [zero, main]
        let back = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 0), foreground: true)
        #expect(back.select == 1)
        screen.begin(index: 1)
        screen.begin(index: 0)
        let late = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 1), foreground: true)
        #expect(late.select == nil && screen.activeIndex == 0)
        let other = try frame(1)
        #expect(!screen.accepts(other))
      }
      screen.rendered()
      #expect(screen.fitGeneration == 1)
    }
  }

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

  @Test(arguments: [RemoteDesktopFrame.Kind.jpeg, .key], [false, true])
  func reusedIndexNeedsANewCaptureBeforeInput(kind: RemoteDesktopFrame.Kind, legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    _ = screen.receive(try binary("session.ready", index: 2, id: 12), foreground: true)
    func job(_ capture: Int, _ arrival: Int64) throws -> RemoteDesktopFrameGate.Job? {
      gate.receive(
        try frame(2, kind: kind, capture: capture, rpc: legacy),
        display: screen, showingJPEG: false, atUs: arrival)
    }
    let first = try job(20_000, 120_000)
    let old = try #require(first)
    screen.rendered()
    if legacy {
      _ = screen.receive(try rpc(2, id: 90), foreground: true, atUs: 160_000)
    } else {
      _ = screen.receive(try binary("displays.changed", index: 2, id: 90), foreground: true, atUs: 160_000)
    }
    gate.lost()
    let stale = try job(50_000, 200_000)
    #expect(!screen.accepts(old) && stale == nil && screen.needsPicture && screen.shown?.id == 12)
    let received = try job(90_000, 210_000)
    let fresh = try #require(received)
    #expect(screen.accepts(fresh) && screen.needsPicture && screen.shown?.id == 12)
    screen.rendered()
    #expect(!screen.needsPicture && screen.shown?.id == 90)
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

  private func receiveDisplays(
    _ list: [RemoteDesktopDisplay], active index: Int, legacy: Bool, screen: inout RemoteDesktopDisplaySwitch
  ) -> RemoteDesktopDisplaySwitch.Change {
    if legacy {
      return screen.receive(.displays(viewerId: "viewer", displays: list, activeDisplayIndex: index), foreground: true)
    }
    return screen.receive(.displaysChanged(displays: list, activeDisplayIndex: index), foreground: true)
  }

  @Test(arguments: [false, true])
  func manualSelectionOutlivesAnOldListUntilRenderedOrRemoved(legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    let list = [main, side]
    _ = receiveDisplays(list, active: 1, legacy: legacy, screen: &screen)
    screen.rendered()
    screen.begin(index: 2)
    let token = screen.generation
    let pending = screen
    for id in [side.id, nil] {
      var stale = side
      stale.id = id
      let change = receiveDisplays([main, stale], active: 1, legacy: legacy, screen: &screen)
      #expect(screen.active == side && screen.acceptsReply(token))
      #expect(!change.clearPicture && !change.releaseInput && !change.requestPicture && change.select == nil)
    }
    let ack = receiveDisplays(list, active: 2, legacy: legacy, screen: &screen)
    #expect(!screen.acceptsReply(token) && !ack.clearPicture && ack.select == nil)
    let picture = try frame(2, rpc: legacy)
    #expect(screen.accepts(picture))
    var confirmed = screen
    let beforeRender = receiveDisplays(list, active: 1, legacy: legacy, screen: &confirmed)
    #expect(confirmed.active == side)
    #expect(!beforeRender.clearPicture && !beforeRender.releaseInput && !beforeRender.requestPicture)
    #expect(beforeRender.select == nil)

    screen.rendered()
    #expect(screen.shown == side && !screen.needsPicture)
    let next = receiveDisplays(list, active: 1, legacy: legacy, screen: &screen)
    #expect(screen.active == main && next.clearPicture && next.select == 2)

    var removed = pending
    let loss = receiveDisplays([main], active: 1, legacy: legacy, screen: &removed)
    #expect(removed.active == main && loss.clearPicture && loss.select == nil && !removed.acceptsReply(token))

    var swapped = pending
    var different = side
    different.id = 99
    let swap = receiveDisplays([main, different], active: 1, legacy: legacy, screen: &swapped)
    #expect(swapped.active == main && swap.clearPicture && swap.select == nil && !swapped.acceptsReply(token))
  }

  @Test(arguments: [false, true])
  func rapidManualSwitchesStayOnTheFinalPick(legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    let list = [main, side]
    _ = receiveDisplays(list, active: 1, legacy: legacy, screen: &screen)
    screen.rendered()
    screen.begin(index: 2)
    screen.begin(index: 1)
    screen.begin(index: 2)

    for reply in [2, 1, 2] {
      let change = receiveDisplays(list, active: reply, legacy: legacy, screen: &screen)
      #expect(screen.active == side && screen.activeIndex == 2)
      #expect(!change.clearPicture && !change.releaseInput && !change.requestPicture && change.select == nil)
    }
    let picture = try frame(2, kind: .key, rpc: legacy)
    #expect(screen.accepts(picture))
    screen.rendered()
    #expect(screen.shown == side && !screen.needsPicture)
  }

  @Test(arguments: [false, true])
  func earlyPictureThenStaleListAndLateConfirmationRendersPick(legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    let list = [main, side]
    _ = receiveDisplays(list, active: 1, legacy: legacy, screen: &screen)
    screen.rendered()
    screen.begin(index: 2)

    let job = try #require(gate.receive(try frame(2, kind: .key, rpc: legacy), display: screen, showingJPEG: false))
    screen.hostConfirmed()
    #expect(screen.accepts(job))

    let stale = receiveDisplays(list, active: 1, legacy: legacy, screen: &screen)
    #expect(screen.active == side && screen.accepts(job))
    #expect(!stale.clearPicture && !stale.releaseInput && !stale.requestPicture && stale.select == nil)

    let ack = receiveDisplays(list, active: 2, legacy: legacy, screen: &screen)
    #expect(screen.active == side && screen.accepts(job))
    #expect(!ack.clearPicture && !ack.releaseInput && !ack.requestPicture && ack.select == nil)

    screen.rendered()
    #expect(screen.shown == side && screen.active == side && !screen.needsPicture)
  }

  @Test(arguments: [false, true])
  func manualSelectionSurvivesMissingIdsInConfirmationOrBeforePick(legacy: Bool) throws {
    var mainNoId = main
    mainNoId.id = nil
    var sideNoId = side
    sideNoId.id = nil
    let withIds = [main, side]
    let withoutIds = [mainNoId, sideNoId]

    for hadIds in [true, false] {
      let initial = hadIds ? withIds : withoutIds
      let confirmed = hadIds ? withoutIds : withIds
      let expectedSide = confirmed[1]
      var screen = RemoteDesktopDisplaySwitch()
      _ = receiveDisplays(initial, active: 1, legacy: legacy, screen: &screen)
      screen.rendered()
      screen.begin(index: 2)

      let ack = receiveDisplays(confirmed, active: 2, legacy: legacy, screen: &screen)
      #expect(ack.select == nil && !screen.missing && screen.active == expectedSide)

      let stale = receiveDisplays(confirmed, active: 1, legacy: legacy, screen: &screen)
      #expect(screen.active == expectedSide && !stale.clearPicture && stale.select == nil)

      let picture = try frame(2, kind: .key, rpc: legacy)
      #expect(screen.accepts(picture))
      screen.rendered()
      #expect(screen.shown == expectedSide && screen.activeIndex == 2 && !screen.needsPicture)
    }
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

  @Test(arguments: [false, true])
  func unlockOffersRetryUntilTheNewPictureRenders(legacy: Bool) throws {
    var screen = try shownSide()
    _ = try notice(.screenLocked, rpc: legacy, screen: &screen, afterSeq: 1)
    #expect(screen.pictureNotice(.screenLocked).card == nil)
    _ = try notice(.screenUnlocked, rpc: legacy, screen: &screen)
    #expect(screen.pictureNotice(nil).card == .displayWaiting && screen.coveredUntilPicture)
    var gate = RemoteDesktopFrameGate()
    let next = gate.receive(try frame(2, kind: .key, rpc: legacy), display: screen, showingJPEG: false)
    #expect(next?.step == .decode && screen.pictureNotice(nil).card == .displayWaiting && screen.needsPicture)
    screen.rendered()
    #expect(screen.pictureNotice(nil).card == nil && !screen.coveredUntilPicture)
  }

  @Test(arguments: [false, true], [false, true])
  func emptyListAndSleepStillAllowWake(legacy: Bool, sleepFirst: Bool) throws {
    var screen = try shownSide()
    if sleepFirst { _ = try notice(.displayAsleep, rpc: legacy, screen: &screen) }
    if legacy {
      _ = screen.receive(try rpc(2, id: nil), foreground: true)
    } else {
      _ = screen.receive(try binary("displays.changed", index: 2, id: nil), foreground: true)
    }
    if !sleepFirst { _ = try notice(.displayAsleep, rpc: legacy, screen: &screen) }
    _ = try notice(.screenLocked, rpc: legacy, screen: &screen)
    #expect(screen.missing && screen.needsPicture && screen.pictureNotice(.screenLocked).card == .displayAsleep)
    #expect(!screen.canWake(hasControl: false, foreground: true))
    #expect(screen.canWake(hasControl: true, foreground: true))
    let event = screen.wake(hasControl: true, foreground: true)
    #expect(event == .key(code: "ShiftLeft", action: .press) && screen.needsPicture)
    _ = try notice(.noActiveDisplay, rpc: legacy, screen: &screen)
    #expect(screen.pictureNotice(nil).card == .noActiveDisplay && !screen.canWake(hasControl: true, foreground: true))
  }

  @Test(arguments: [false, true], [false, true])
  func noDisplayKeepsRetryThroughLockAndUnlock(legacy: Bool, sequenced: Bool) throws {
    var screen = try shownSide()
    _ = try notice(.noActiveDisplay, rpc: legacy, screen: &screen)
    for code in [RemoteDesktopNoticeCode.screenLocked, .screenUnlocked] {
      _ = try notice(code, rpc: legacy, screen: &screen, afterSeq: code == .screenLocked && sequenced ? 1 : nil)
      let card = try #require(screen.pictureNotice(code == .screenLocked ? code : nil).card)
      #expect(card == .noActiveDisplay && card.offersRetry && card.pictureMessage(hasControl: false) != nil)
      #expect(!screen.canTimeout && !screen.canWake(hasControl: true, foreground: true))
    }
    let restored: RemoteDesktopDisplaySwitch.Change
    if legacy {
      restored = screen.receive(try rpc(2, id: 12), foreground: true)
    } else {
      restored = screen.receive(try binary("displays.changed", index: 2, id: 12), foreground: true)
    }
    #expect(restored.recovered && screen.pictureNotice(nil).card != .noActiveDisplay)
    #expect(screen.coveredUntilPicture && screen.needsPicture)
    screen.rendered()
    #expect(!screen.coveredUntilPicture && screen.pictureNotice(nil).card == nil)
  }

  @Test(arguments: [false, true])
  func lockingReleasesHeldInputOnceAndAllowsNewPresses(legacy: Bool) throws {
    var screen = try shownSide()
    var pointer = RemoteDesktopHardwarePointer()
    var keys = RemoteDesktopHardwareKeys()
    var sticky = RemoteDesktopStickyModifiers()
    typealias Event = RemoteDesktopInputEvent
    func button(_ action: Event.MouseAction) -> Event? {
      pointer.fingerButton(
        .right, action, at: nil, order: .first, onKey: true, modifiers: &sticky, canControl: !screen.needsPicture)
    }
    func key(_ action: Event.KeyAction) -> Event? {
      keys.event(
        usage: 80, action: action, special: "ArrowLeft", modifiers: [], composing: false,
        canControl: !screen.needsPicture)
    }
    sticky.lock(.shift)
    #expect(button(.down) == .mouseButton(button: .right, action: .down, modifiers: [.shift]))
    #expect(key(.down) == .key(code: "ArrowLeft", action: .down))
    let change = try notice(.screenLocked, rpc: legacy, screen: &screen, afterSeq: legacy ? nil : 1)
    var queue = RemoteDesktopInputQueue()
    if change.releaseInput {
      for event in pointer.fingers.releaseAll(at: nil) + keys.releaseAll() { queue.add(event) }
      sticky.clear()
    }
    #expect(queue.next(canControl: !screen.needsPicture) == .mouseButton(button: .right, action: .up))
    #expect(queue.next(canControl: !screen.needsPicture) == .key(code: "ArrowLeft", action: .up))
    #expect(queue.isEmpty && !sticky.hasActiveModifiers && !screen.canTimeout)
    let next = try frame(2, kind: .key, rpc: legacy)
    try #require(screen.accepts(next))
    screen.rendered()
    #expect(button(.up) == nil && key(.up) == nil)
    for unlock in [false, true] {
      if unlock { _ = try notice(.screenUnlocked, rpc: legacy, screen: &screen) }
      #expect(button(.down) == .mouseButton(button: .right, action: .down))
      #expect(key(.down) == .key(code: "ArrowLeft", action: .down))
      #expect(button(.up) == .mouseButton(button: .right, action: .up))
      #expect(key(.up) == .key(code: "ArrowLeft", action: .up))
    }
  }

  @Test(arguments: [false, true])
  func lockWarningStaysUntilTheCoverLifts(legacy: Bool) throws {
    var screen = try shownSide()
    _ = try notice(.screenLocked, rpc: legacy, screen: &screen)
    #expect(!screen.canDismissNotice(.screenLocked))
    #expect(screen.canDismissNotice(.uipiBlocked))
    screen.rendered()
    #expect(screen.canDismissNotice(.screenLocked))
  }

  private func notice(
    _ code: RemoteDesktopNoticeCode, rpc: Bool, screen: inout RemoteDesktopDisplaySwitch, atUs: Int64 = 0,
    afterSeq: Int? = nil
  ) throws -> RemoteDesktopDisplaySwitch.Change {
    var fields: JSONObject = [
      "type": .string(rpc ? "remoteDesktop.notice" : "notice"), "code": .string(code.rawValue),
      "viewerId": "viewer", "message": "",
    ]
    if let afterSeq { fields["afterSeq"] = .int(afterSeq) }
    let json = JSONValue.object(fields)
    if rpc { return screen.receive(try RemoteDesktopEvent(json: json), foreground: true, atUs: atUs) }
    var decoder = RemoteDesktopControlDecoder()
    let payloads = try decoder.push(RemoteDesktopBinaryCodec.encodeControlMessage(json))
    let payload = try #require(payloads.first)
    let control = try #require(RemoteDesktopHostToViewerControl(json: payload))
    return screen.receive(control, foreground: true, atUs: atUs)
  }

  @MainActor @Test func shortcutsRecoverAfterPermissionLossAndLockOnTheSameConnection() async throws {
    let host = try ShortcutDisplayHost()
    defer { host.close() }
    let save = try #require(RemoteDesktopShortcut.preset("save", isMac: true))
    let expectedEdges = save.key(isMac: true).events.map(\.json)
    var expectedKeyEvents: [JSONValue] = []
    func check(_ allowed: Bool) async throws {
      let input = RemoteDesktopShortcutInput(
        canControl: host.display.allowsShortcuts, connection: .connected, foreground: true, session: host.session)
      #expect(input.enabled == allowed)
      #expect(input.visible(typing: false, dictating: false, panelOpen: false) == allowed)
      let sent = input.send(save, isMac: true, paste: { false }, legacy: { _ in Issue.record("Unexpected RPC") })
      #expect(sent == allowed)
      if allowed {
        expectedKeyEvents += expectedEdges
        try await host.wait { host.keyEvents.count >= expectedKeyEvents.count }
      }
      #expect(host.keyEvents == expectedKeyEvents)
    }

    try await host.wait { host.live && host.control != nil && host.video != nil }
    let viewer = try #require(host.control?.meta?["viewerId"])
    try await host.say(["type": "session.ready", "viewerId": viewer, "mode": "control"])
    try await host.sendPicture(seq: 1)
    try await check(true)

    // Losing Screen Recording permission disables shortcuts, and a new picture on the same connection restores them.
    try await host.say(["type": "notice", "code": "permission_lost", "message": "unavailable"])
    #expect(!host.display.allowsShortcuts && host.session.canSendShortcuts)
    try await check(false)
    try await host.sendPicture(seq: 2)
    #expect(host.display.allowsShortcuts && host.session.canSendShortcuts)
    try await check(true)

    // Locking the screen disables shortcuts even when a lock-screen picture renders; unlocking restores them.
    try await host.say(["type": "notice", "code": "screen_locked", "message": "locked"])
    #expect(!host.display.allowsShortcuts && !host.session.canSendShortcuts)
    try await check(false)
    try await host.sendPicture(seq: 3)
    #expect(!host.display.allowsShortcuts && !host.session.canSendShortcuts)
    try await check(false)
    try await host.say(["type": "notice", "code": "screen_unlocked", "message": "unlocked"])
    #expect(host.display.allowsShortcuts && host.session.canSendShortcuts)
    try await check(true)

    // Ending the video stream disables shortcuts on this viewer.
    let video = try #require(host.video)
    try await video.end()
    try await host.wait { host.session.clipboardViewer == nil }
    #expect(!host.session.canSendShortcuts)
    try await check(false)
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

  @Test(arguments: [false, true], [false, true])
  func captureFailureOverOldPictureEndsOnReadyOrRender(legacy: Bool, ready: Bool) throws {
    var screen = try shownSide()
    var gate = RemoteDesktopFrameGate()
    let pending = gate.receive(try frame(2, rpc: legacy), display: screen, showingJPEG: false)
    let old = try #require(pending)
    let code = try #require(RemoteDesktopNoticeCode(rawValue: "capture_failed"))
    let change = try notice(code, rpc: legacy, screen: &screen)
    #expect(change.releaseInput && !change.clearPicture && !screen.accepts(old))
    #expect(screen.needsPicture && !screen.canWake(hasControl: true, foreground: true))
    var queue = RemoteDesktopInputQueue()
    queue.add(.text("typing"))
    let sent = queue.next(canControl: !screen.needsPicture)
    #expect(sent == nil)
    _ = try notice(.displayWaiting, rpc: legacy, screen: &screen)
    _ = screen.receive(try binary("displays.changed", index: 2, id: 12), foreground: true)
    let card = try #require(screen.unavailable)
    #expect(card == code && card.offersRetry && card.endsWithPicture)
    #expect(card.pictureMessage(hasControl: false)?.isEmpty == false)
    #expect(RemoteDesktopNoticeCode.displayWaiting.effect(on: card, message: "") == .keep)
    if ready {
      let resumed = try notice(.displayReady, rpc: legacy, screen: &screen)
      #expect(resumed.recovered && resumed.armWatchdog && screen.unavailable == nil)
      #expect(RemoteDesktopNoticeCode.displayReady.effect(on: card, message: "") == .clear)
    }
    let next = gate.receive(try frame(2, capture: 30_000, rpc: legacy), display: screen, showingJPEG: false)
    let job = try #require(next)
    #expect(screen.accepts(job) && screen.needsPicture)
    #expect(screen.unavailable == (ready ? nil : code))
    screen.rendered()
    #expect(screen.unavailable == nil && !screen.needsPicture)
  }

  @Test(arguments: [false, true])
  func captureFailurePreventsFirstFrameTimeout(legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    var watch = RemoteDesktopFirstFrameWatchdogState()
    watch.arm(viewerId: "viewer", generation: 1, at: .zero)
    _ = watch.poll(at: .milliseconds(1500))
    _ = watch.poll(at: .seconds(4))
    let code = try #require(RemoteDesktopNoticeCode(rawValue: "capture_failed"))
    _ = try notice(code, rpc: legacy, screen: &screen, atUs: 10_000_000)
    let events = watch.poll(at: .seconds(15), canTimeout: screen.canTimeout)
    #expect(events.isEmpty && watch.phase == .idle && screen.unavailable == code)
    _ = try notice(.displayReady, rpc: legacy, screen: &screen)
    #expect(screen.canTimeout && screen.needsPicture)
  }

  @MainActor @Test(arguments: [false, true])
  func permissionLossUsesABannerOnlyOverCurrentVideo(legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    _ = screen.receive(try binary("session.ready", index: 2, id: 12), foreground: true)
    _ = try notice(.permissionLost, rpc: legacy, screen: &screen)
    let waiting = screen.pictureNotice(.permissionLost)
    #expect(waiting.card == .permissionLost && waiting.card?.offersRetry == true && waiting.banner == nil)
    let watch = RemoteDesktopFirstFrameWatchdog()
    #expect(!screen.canTimeout && !watch.prepareToArm(for: screen, viewerId: "viewer", generation: 1))
    let ready = try notice(.displayReady, rpc: legacy, screen: &screen)
    #expect(
      ready.armWatchdog
        && watch.prepareToArm(for: screen, viewerId: "viewer", generation: 1, recovered: ready.recovered))

    screen.rendered()
    let change = try notice(.permissionLost, rpc: legacy, screen: &screen)
    #expect(!change.clearPicture && screen.gotPicture && !screen.awaitingFrame)
    #expect(change.releaseInput && change.requestPicture && change.armWatchdog && screen.needsPicture)
    let live = screen.pictureNotice(.permissionLost)
    // Where to turn it on is for the card. The banner only has room to say what happened.
    let banner = try #require(live.banner)
    #expect(live.card == nil && banner == t("Screen Recording or control permission was revoked"))
    #expect(banner.count <= 50 && RemoteDesktopNoticeCode.permissionLost.pictureMessage(hasControl: false) != banner)
    let dismissed = screen.pictureNotice(nil)
    #expect(dismissed.card == nil && dismissed.banner == nil)

    screen.begin(index: 1)
    _ = try notice(.permissionLost, rpc: legacy, screen: &screen)
    #expect(screen.pictureNotice(.permissionLost).card == .permissionLost)
  }

  @Test(arguments: [false, true])
  func onlyANewViewerRetiresThePermissionNotice(legacy: Bool) throws {
    var screen = try shownSide()
    let lost = RemoteDesktopNoticeCode.permissionLost
    _ = try notice(lost, rpc: legacy, screen: &screen)
    var repeated: Set<String> = [lost.rawValue]
    screen.reset()
    #expect(screen.pictureNotice(lost).card == lost && screen.pictureNotice(nil).card == lost)
    let id: String
    if legacy {
      let result = try JSONValue.object(["viewerId": "new"]).decode(as: RemoteDesktopOpenResult.self)
      _ = screen.open(result, foreground: true)
      id = result.viewerId
    } else {
      let ready = try binary("session.ready", index: 2, id: 12)
      _ = screen.receive(ready, foreground: true)
      guard case .sessionReady(let viewer, _, _, _, _, _, _, _, _, _, _, _) = ready else {
        Issue.record("Expected a new viewer")
        return
      }
      id = viewer
    }
    let effect = RemoteDesktopNoticeCode.viewerReady(id, previous: nil, showing: lost, repeated: &repeated)
    #expect(effect == .clear && !repeated.contains(lost.rawValue) && screen.pictureNotice(nil).card == nil)
    screen.rendered()
    _ = try notice(lost, rpc: legacy, screen: &screen)
    let same = RemoteDesktopNoticeCode.viewerReady(id, previous: id, showing: lost, repeated: &repeated)
    #expect(same == .keep && screen.pictureNotice(lost).banner != nil)
    let lock = RemoteDesktopNoticeCode.viewerReady("next", previous: id, showing: .screenLocked, repeated: &repeated)
    #expect(lock == .clear)
  }

  @Test(arguments: [false, true], [RemoteDesktopFrame.Kind.jpeg, .key])
  func permissionLossHoldsInputUntilANewerPictureRenders(legacy: Bool, kind: RemoteDesktopFrame.Kind) throws {
    var screen = try shownSide()
    var gate = RemoteDesktopFrameGate()
    func receive(_ capture: Int, _ arrival: Int64) throws -> RemoteDesktopFrameGate.Job? {
      gate.receive(
        try frame(2, kind: kind, capture: capture, rpc: legacy), display: screen, showingJPEG: false, atUs: arrival)
    }
    func sent(_ event: RemoteDesktopInputEvent) -> Bool {
      var queue = RemoteDesktopInputQueue()
      queue.add(event)
      return queue.next(canControl: !screen.needsPicture) != nil
    }
    let pending = try receive(20_000, 120_000)
    let decoding = try #require(pending)
    #expect(sent(.text("typing")))
    _ = try notice(.permissionLost, rpc: legacy, screen: &screen, atUs: 160_000)
    gate.lost()
    #expect(!screen.accepts(decoding) && screen.pictureNotice(.permissionLost).banner != nil)
    #expect(screen.canDismissNotice(.permissionLost) && screen.pictureNotice(nil) == (nil, nil))
    #expect(sent(.key(code: "KeyA", action: .up)) && sent(.mouseButton(button: .left, action: .up)))
    for event in [
      RemoteDesktopInputEvent.mouseMove(x: 0.5, y: 0.5), .mouseButton(button: .left, action: .click),
      .wheel(deltaX: 0, deltaY: 40), .text("typing"), .key(code: "KeyA", action: .press),
    ] { #expect(!sent(event)) }

    // On the way when the permission went, then replayed by a computer that captures no more.
    for arrival in [170_000, 900_000] as [Int64] {
      let old = try receive(50_000, arrival)
      #expect(old == nil && screen.needsPicture)
    }
    _ = try notice(.permissionLost, rpc: legacy, screen: &screen, atUs: 950_000)
    let next = try receive(860_000, 960_000)
    let job = try #require(next)
    #expect(screen.accepts(job) && !job.dropStaleDisplay && screen.needsPicture)
    screen.rendered()
    #expect(sent(.text("typing")) && screen.pictureNotice(.permissionLost).banner != nil)
    #expect(screen.pictureNotice(nil) == (nil, nil))
  }

  @Test(arguments: [false, true], ["lock", "list", "switch", "sleep"])
  func missingPermissionStaysTheReasonUntilAPictureRenders(legacy: Bool, path: String) throws {
    var screen = try shownSide()
    _ = try notice(.permissionLost, rpc: legacy, screen: &screen)
    // The banner is dismissed, or gives way to the notice that comes next.
    var shown: RemoteDesktopNoticeCode?
    func list(_ id: Int?) throws {
      if legacy {
        _ = screen.receive(try rpc(2, id: id), foreground: true)
      } else {
        _ = screen.receive(try binary("displays.changed", index: 2, id: id), foreground: true)
      }
    }
    func check(_ comment: Comment) {
      let card = screen.pictureNotice(shown).card
      #expect(card == .permissionLost && card?.offersRetry == true, comment)
      #expect(!screen.canWake(hasControl: true, foreground: true) && screen.needsPicture, comment)
    }
    switch path {
    case "lock":
      shown = .screenLocked
      _ = try notice(.screenLocked, rpc: legacy, screen: &screen)
      check("locked")
      shown = nil
      _ = try notice(.screenUnlocked, rpc: legacy, screen: &screen)
      check("unlocked")
    case "list":
      try list(nil)
      check("no display")
      try list(12)
      check("the display is back")
    case "switch":
      screen.begin(index: 1)
      check("another display")
    default:
      shown = .displayAsleep
      _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
      check("asleep")
    }
    screen.rendered()
    #expect(screen.pictureNotice(nil) == (nil, nil) && !screen.needsPicture)
  }

  @Test(arguments: [false, true])
  func aReturningPictureSaysAgainThatItWaits(beforeReady: Bool) throws {
    var screen = try shownSide()
    var banner: RemoteDesktopNoticeCode?
    var told: Set<String> = []
    var repeated: Set<String> = []
    func take(_ code: RemoteDesktopNoticeCode) throws {
      _ = try notice(code, rpc: false, screen: &screen)
      switch code.effect(on: banner, message: "") {
      case .show, .showBriefly:
        told.insert(code.rawValue)
        if !code.isRepeat(code.rawValue, of: &repeated) { banner = code }
      case .clear: banner = nil
      case .keep: break
      }
    }
    func render() {
      if banner?.endsWithPicture == true { banner = nil }
      screen.rendered()
    }
    try take(.displayWaiting)
    try take(.encoderFallback)
    try take(.displayWaiting)
    #expect(banner == .displayWaiting)
    render()
    #expect(banner == nil)

    // The connection goes and comes back by itself.
    screen.reset()
    repeated = told
    if beforeReady { try take(.displayWaiting) }
    _ = screen.receive(try binary("session.ready", index: 2, id: 12), foreground: true)
    if !beforeReady { try take(.displayWaiting) }
    #expect(banner == .displayWaiting && screen.needsPicture)
    render()
    #expect(banner == nil)
    try take(.encoderFallback)
    #expect(banner == nil)
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func onlyControllerCanRetryWakeAfterFiveSeconds(legacy: Bool, sequenced: Bool) async throws {
    let time = DesktopClock()
    let watch = RemoteDesktopFirstFrameWatchdog(clock: time.clock)
    var screen = try shownSide()
    _ = try notice(.noActiveDisplay, rpc: legacy, screen: &screen)
    #expect(!screen.canWake(hasControl: true, foreground: true) && screen.unavailable?.offersRetry == true)
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    let card = try #require(screen.unavailable)
    #expect(card.pictureMessage(hasControl: true) != card.pictureMessage(hasControl: false))
    #expect(!card.offersRetry && !screen.canWake(hasControl: false, foreground: true))
    #expect(!screen.offersWakeRetry)
    let first = screen.wake(hasControl: true, foreground: true, now: time.now)
    #expect(first == .key(code: "ShiftLeft", action: .press))
    let due = try #require(screen.nextWakeAt)
    let timer = watch.retryWake(at: due) { screen.allowWakeRetry(at: due) }
    defer { timer.cancel() }
    try await waitFor { time.isSlept }
    time.skip(.seconds(2))
    _ = try notice(.screenLocked, rpc: legacy, screen: &screen, afterSeq: sequenced ? 7 : nil)
    #expect(screen.unavailable == (sequenced ? nil : .displayAsleep))
    #expect(screen.canTimeout == !sequenced && screen.nextWakeAt == due)
    let asleep = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    #expect(asleep.clearPicture == sequenced && screen.unavailable == .displayAsleep)
    _ = screen.receive(try binary("displays.changed", index: 2, id: 12), foreground: true)
    time.skip(.milliseconds(2999))
    let motion = screen.wake(hasControl: true, foreground: true, motion: .init(x: 1, y: 0), now: time.now)
    #expect(motion == nil && screen.nextWakeAt == .seconds(5))
    #expect(time.isSlept && !screen.canWake(hasControl: true, foreground: true))
    #expect(!screen.offersWakeRetry)
    time.skip(.milliseconds(1))
    try #require(!time.isSlept)
    await timer.value
    #expect(screen.canWake(hasControl: true, foreground: true) && screen.offersWakeRetry)
    #expect(!screen.canWake(hasControl: false, foreground: true))
    let second = screen.wake(hasControl: true, foreground: true, now: time.now)
    #expect(second == first)
    _ = try notice(.displayReady, rpc: legacy, screen: &screen)
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    #expect(!screen.offersWakeRetry)
    screen.allowWakeRetry(at: due)
    #expect(screen.nextWakeAt == .seconds(10))
    #expect(!screen.canWake(hasControl: true, foreground: true))
    screen.reset()
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    #expect(screen.canWake(hasControl: true, foreground: true))
  }

  @Test(arguments: [false, true])
  func pointerMotionKeepsWakeAndRetryOnTheSleepCard(legacy: Bool) throws {
    var screen = try shownSide()
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    let tap = screen.wake(hasControl: true, foreground: true, now: .zero)
    #expect(tap == .key(code: "ShiftLeft", action: .press) && !screen.offersWakeRetry)
    screen.allowWakeRetry(at: .seconds(5))
    #expect(screen.canWake(hasControl: true, foreground: true) && screen.offersWakeRetry)

    let delta = RemoteDesktopViewport.Point(x: 2, y: 1)
    let moved = screen.wake(hasControl: true, foreground: true, motion: delta, now: .seconds(5))
    #expect(moved == .mouseMoveRel(dx: 2, dy: 1))
    #expect(screen.pictureNotice(.displayAsleep).card == .displayAsleep && screen.offersWakeRetry)
    #expect(!screen.canWake(hasControl: true, foreground: true))
    let repeated = screen.wake(hasControl: true, foreground: true, motion: delta, now: .seconds(6))
    let early = screen.wake(hasControl: true, foreground: true, now: .milliseconds(9999))
    #expect(repeated == nil && early == nil && screen.offersWakeRetry)
    screen.allowWakeRetry(at: .seconds(10))
    #expect(screen.canWake(hasControl: true, foreground: true) && screen.offersWakeRetry)
    screen.rendered()
    #expect(!screen.offersWakeRetry && screen.pictureNotice(nil).card == nil)
  }

  @Test(arguments: [false, true])
  func movementAndExpiredWakeTimersDoNotOfferRetry(legacy: Bool) throws {
    var screen = try shownSide()
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    let motion = screen.wake(hasControl: true, foreground: true, motion: .init(x: 1, y: 0))
    #expect(motion == .mouseMoveRel(dx: 1, dy: 0))
    let motionDue = try #require(screen.nextWakeAt)
    screen.allowWakeRetry(at: motionDue)
    #expect(!screen.offersWakeRetry)
    _ = screen.wake(hasControl: true, foreground: true)
    let due = try #require(screen.nextWakeAt)
    screen.rendered()
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen)
    #expect(!screen.canWake(hasControl: true, foreground: true))
    screen.allowWakeRetry(at: due)
    #expect(!screen.offersWakeRetry && screen.canWake(hasControl: true, foreground: true))
  }

  @Test(arguments: [false, true])
  func lockSleepWakeAndUnlockKeepTheOldDesktopHidden(legacy: Bool) throws {
    var screen = try shownSide()
    var gate = RemoteDesktopFrameGate()
    func receive(_ capture: Int, _ arrival: Int64) throws -> RemoteDesktopFrameGate.Job? {
      gate.receive(try frame(2, capture: capture, rpc: legacy), display: screen, showingJPEG: false, atUs: arrival)
    }
    let pending = try receive(20_000, 120_000)
    let old = try #require(pending)
    var banner: RemoteDesktopNoticeCode?
    func take(_ code: RemoteDesktopNoticeCode, _ time: Int64) throws -> RemoteDesktopDisplaySwitch.Change {
      let change = try notice(code, rpc: legacy, screen: &screen, atUs: time, afterSeq: code == .screenLocked ? 0 : nil)
      if change.coverPicture || change.lostPicture { gate.lost() }
      switch code.effect(on: banner, message: "") {
      case .show, .showBriefly: banner = code
      case .clear: banner = nil
      case .keep: break
      }
      return change
    }
    let locked = try take(.screenLocked, 140_000)
    #expect(locked.coverPicture && locked.releaseInput && screen.coveredUntilPicture && !screen.accepts(old))
    _ = try take(.displayAsleep, 150_000)
    #expect(
      banner == .displayAsleep && screen.coveredUntilPicture && screen.canWake(hasControl: true, foreground: true))
    _ = screen.wake(hasControl: true, foreground: true)
    _ = try take(.screenLocked, 160_000)
    #expect(banner == .screenLocked && screen.unavailable == nil && screen.wakeSent && !screen.accepts(old))
    let stale = try receive(30_000, 180_000)
    #expect(stale == nil && screen.needsPicture)
    let fresh = try receive(90_000, 200_000)
    let lockPicture = try #require(fresh)
    #expect(screen.accepts(lockPicture) && screen.awaitingFrame && screen.coveredUntilPicture)
    if banner?.endsWithPicture == true { banner = nil }
    screen.rendered()
    #expect(!screen.awaitingFrame && !screen.coveredUntilPicture && !screen.wakeSent && banner == nil)
    _ = try take(.screenUnlocked, 210_000)
    let desktop = try receive(130_000, 240_000)
    #expect(desktop?.step == .jpeg && banner == nil && screen.unavailable == nil && !screen.needsPicture)
  }

  @Test(arguments: [RemoteDesktopNoticeCode.displayAsleep, .noActiveDisplay], [false, true])
  func onlySleepAllowsAnInitialWake(_ code: RemoteDesktopNoticeCode, rpc legacy: Bool) throws {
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
        #expect(screen.unavailable == code)
        #expect(screen.canWake(hasControl: true, foreground: true) == (code == .displayAsleep))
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
        let shift: JSONValue = ["type": "input", "event": ["kind": "key", "code": "ShiftLeft", "action": "press"]]
        #expect(sent == (code == .displayAsleep ? [shift] : []))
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
        if code == .displayAsleep && source != "display_ready" {
          // A sleeping monitor may still be in the same list.
          #expect(!change.recovered && screen.canWake(hasControl: true, foreground: true))
        } else {
          #expect(change.recovered && change.requestPicture && change.armWatchdog)
          #expect(screen.unavailable == nil && !screen.canWake(hasControl: true, foreground: true))
        }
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
      #expect(
        locked.releaseInput && !screen.allowsShortcuts && screen.needsPicture
          && !screen.canWake(hasControl: true, foreground: true))
      _ = try notice(code, rpc: true, screen: &screen)
      #expect(screen.canWake(hasControl: true, foreground: true) == (code == .displayAsleep))
    }
  }

  @Test(arguments: [false, true])
  func delayedPreSleepFramesDoNotRestoreInput(rpc: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    func receive(_ capture: Int, _ arrival: Int64, _ kind: RemoteDesktopFrame.Kind) throws -> RemoteDesktopFrameGate
      .Job?
    {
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
    let first = gate.receive(try frame(0, capture: 10_000), display: screen, showingJPEG: false, atUs: 110_000)
    #expect(first == nil && screen.needsPicture)
    let jpeg = gate.receive(try frame(0), display: screen, showingJPEG: false, atUs: 120_000)
    let old = try #require(jpeg)
    let loss = try notice(code, rpc: true, screen: &screen, atUs: 160_000)
    #expect(!loss.armWatchdog && !loss.releaseInput && loss.lostPicture)
    #expect(!screen.accepts(old) && screen.wakeSent == (code == .displayAsleep) && screen.needsPicture)
    _ = try notice(.displayReady, rpc: true, screen: &screen, atUs: 170_000)
    let stale = gate.receive(try frame(0, capture: 55_000), display: screen, showingJPEG: false, atUs: 190_000)
    #expect(stale == nil)
  }

  @Test(arguments: [false, true])
  func emptyDisplayChangeBeforeMetadataStillMeansMissing(rpc legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    if legacy {
      _ = screen.receive(try rpc(0, id: nil), foreground: true, atUs: 40_000)
    } else {
      _ = screen.receive(try binary("displays.changed", index: 0, id: nil), foreground: true, atUs: 40_000)
    }
    _ = try notice(.screenUnlocked, rpc: legacy, screen: &screen, atUs: 50_000)
    let missing = gate.receive(try frame(0, rpc: legacy), display: screen, showingJPEG: false, atUs: 60_000)
    #expect(missing == nil && screen.needsPicture)
    _ = screen.receive(try rpc(0, id: 1), foreground: true, atUs: 70_000)
    let old = gate.receive(
      try frame(0, capture: 30_000, rpc: legacy), display: screen, showingJPEG: false, atUs: 75_000)
    #expect(old == nil && screen.needsPicture)
    let new = gate.receive(
      try frame(0, capture: 80_000, rpc: legacy), display: screen, showingJPEG: false, atUs: 90_000)
    #expect(new?.step == .jpeg && screen.needsPicture)
  }

  @Test(arguments: ["displays.changed", "session.ready", "rpc", "sleep", "noScreen"])
  func sameScreenNeedsNewCaptureAndRender(_ source: String) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    let legacy = source == "rpc"
    let ready = try binary("session.ready", index: 0, id: 1)
    _ = screen.receive(ready, foreground: true)
    let first = gate.receive(try frame(0), display: screen, showingJPEG: false, atUs: 120_000)
    let old = try #require(first)
    screen.rendered()
    switch source {
    case "rpc": _ = screen.receive(try rpc(0, id: nil), foreground: true, atUs: 160_000)
    case "sleep", "noScreen":
      _ = try notice(source == "sleep" ? .displayAsleep : .noActiveDisplay, rpc: false, screen: &screen, atUs: 160_000)
    default: _ = screen.receive(try binary(source, index: 0, id: nil), foreground: true, atUs: 160_000)
    }
    gate.lost()
    for code in [RemoteDesktopNoticeCode.screenLocked, .screenUnlocked] {
      _ = try notice(code, rpc: legacy, screen: &screen, atUs: 170_000)
      #expect(screen.needsPicture && !screen.accepts(old))
    }
    if legacy {
      _ = screen.receive(try rpc(0, id: 1), foreground: true, atUs: 180_000)
    } else {
      _ = screen.receive(ready, foreground: true, atUs: 180_000)
    }
    func inputAllowed() -> Bool {
      var queue = RemoteDesktopInputQueue()
      queue.add(.mouseButton(button: .left, action: .click))
      queue.add(.wheel(deltaX: 0, deltaY: 40))
      return queue.next(canControl: !screen.needsPicture) != nil
    }
    for capture in [50_000, 60_000] {
      let stale = gate.receive(
        try frame(0, kind: .key, capture: capture, rpc: legacy), display: screen, showingJPEG: false, atUs: 200_000)
      #expect(stale == nil && gate.waitingForKey && !inputAllowed())
    }
    let received = gate.receive(
      try frame(0, kind: .key, capture: 90_000, rpc: legacy), display: screen, showingJPEG: false, atUs: 210_000)
    let fresh = try #require(received)
    #expect(screen.accepts(fresh) && fresh.step == .decode && !inputAllowed())
    screen.rendered()
    #expect(inputAllowed())
  }

  @Test(arguments: [false, true])
  func motionWakesEvenBeforeFirstPictureAfterSelection(rpc legacy: Bool) throws {
    var screen = RemoteDesktopDisplaySwitch()
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    screen.rendered()
    screen.begin(index: 1)
    _ = screen.receive(try rpc(1, id: 2), foreground: true)
    #expect(screen.awaitingFrame && !screen.acceptsReply(screen.generation))
    let delta = RemoteDesktopViewport.Point(x: 3, y: -2)
    let notAsleep = screen.wake(hasControl: true, foreground: true, motion: delta)
    #expect(notAsleep == nil)
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen, atUs: 10_000)
    let stationary = screen.wake(hasControl: true, foreground: true, motion: .init(x: 0, y: 0))
    let viewing = screen.wake(hasControl: false, foreground: true, motion: delta)
    let inactive = screen.wake(hasControl: true, foreground: false, motion: delta)
    #expect(stationary == nil && viewing == nil && inactive == nil)
    let movement = screen.wake(hasControl: true, foreground: true, motion: delta)
    let repeatMove = screen.wake(hasControl: true, foreground: true, motion: delta)
    #expect(movement == .mouseMoveRel(dx: 3, dy: -2) && repeatMove == nil && screen.needsPicture)
  }

  @Test func duplicateSleepKeepsPendingLegacyMotionOnlyForThisWait() throws {
    var screen = RemoteDesktopDisplaySwitch()
    _ = screen.receive(try rpc(0, id: 1), foreground: true)
    screen.rendered()
    _ = try notice(.displayAsleep, rpc: true, screen: &screen, atUs: 100_000)
    let motion = RemoteDesktopViewport.Point(x: 1, y: 0)
    let event = screen.wake(hasControl: true, foreground: true, motion: motion)
    let token = screen.generation
    _ = try notice(.displayAsleep, rpc: true, screen: &screen, atUs: 110_000)
    #expect(screen.generation != token && screen.wakeGeneration == token)
    #expect(event == .mouseMoveRel(dx: 1, dy: 0) && !screen.canWake(hasControl: true, foreground: true))
    _ = try notice(.displayReady, rpc: true, screen: &screen, atUs: 120_000)
    #expect(screen.wakeGeneration == nil)
    _ = try notice(.displayAsleep, rpc: true, screen: &screen, atUs: 130_000)
    let early = screen.wake(hasControl: true, foreground: true, motion: motion)
    #expect(early == nil && screen.wakeGeneration == nil)
    let due = try #require(screen.nextWakeAt)
    screen.allowWakeRetry(at: due)
    let next = screen.wake(hasControl: true, foreground: true, motion: motion)
    #expect(next == event && screen.wakeGeneration != token)
    screen.begin(index: 1)
    #expect(screen.wakeGeneration == nil)
  }

  @Test(arguments: [false, true], [RemoteDesktopFrame.Kind.jpeg, .key])
  func untimedRecoveryWaitsStrictlyMoreThanThreeSeconds(legacy: Bool, kind: RemoteDesktopFrame.Kind) throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    func receive(_ arrival: Int64) throws -> RemoteDesktopFrameGate.Job? {
      gate.receive(
        try frame(0, kind: kind, capture: 0, rpc: legacy), display: screen, showingJPEG: false, atUs: arrival)
    }
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    let first = try receive(10_000)
    #expect(first != nil)
    screen.rendered()
    let loss: Int64 = 20_000
    _ = screen.receive(.displaysChanged(displays: [], activeDisplayIndex: 0), foreground: true, atUs: loss)
    gate.lost()
    _ = screen.receive(try binary("displays.changed", index: 0, id: 1), foreground: true, atUs: loss + 500_000)
    for elapsed: Int64 in [2_900_000, 3_000_000] {
      let early = try receive(loss + elapsed)
      #expect(early == nil && screen.needsPicture && gate.waitingForKey)
    }
    let late = try receive(loss + 3_100_000)
    let job = try #require(late)
    #expect(screen.accepts(job) && job.step == (kind == .key ? .decode : .jpeg) && screen.needsPicture)
    screen.rendered()
    #expect(!screen.needsPicture)
  }

  @MainActor @Test(arguments: [true, false], [true, false])
  func stillDesktopRepliesOnlyToSentRecoveryRequests(legacy: Bool, untimed: Bool) async throws {
    let time = DesktopClock()
    let recovery = RemoteDesktopKeyframeRecovery(clock: time.clock)
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    var sent: [Duration] = []
    func receive(_ capture: Int) throws {
      let packet = try frame(0, kind: untimed ? .jpeg : .key, capture: capture, rpc: legacy)
      let generation = screen.generation
      let job = gate.receive(packet, display: screen, showingJPEG: false, atUs: Int64(time.now / .microseconds(1))) {
        wait in
        recovery.request(
          binary: !legacy, retryAfter: wait,
          stillWaiting: {
            screen.generation == generation && screen.needsPicture
          }, send: { sent.append(time.now) })
      }
      if let job, screen.accepts(job), job.step == .jpeg || job.step == .decode { screen.rendered() }
    }
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    time.skip(.milliseconds(120))
    try receive(untimed ? 0 : 20_000)
    time.skip(.milliseconds(40))
    let loss = try notice(.displayAsleep, rpc: legacy, screen: &screen, atUs: 160_000)
    gate.lost()
    #expect(!loss.armWatchdog && screen.needsPicture)
    time.skip(untimed ? .seconds(1) : .milliseconds(40))
    try receive(untimed ? 0 : 50_000)
    let first = time.now
    try #require(sent == [first])
    time.skip(.milliseconds(100))
    try receive(untimed ? 0 : 1)
    #expect(screen.needsPicture && sent.count == 1)
    let due = untimed ? Duration.microseconds(3_160_001) : first + (legacy ? .milliseconds(1200) : .milliseconds(300))
    try await waitFor { time.isSlept }
    time.skip(due - time.now - .microseconds(1))
    #expect(sent == [first])
    time.skip(.microseconds(1))
    try await waitFor { await recovery.isPending == false }
    try #require(sent == [first, due])
    time.skip(.milliseconds(100))
    try receive(untimed ? 0 : 2)
    #expect(!screen.needsPicture && !time.isSlept)
  }

  @MainActor @Test(arguments: [false, true], [false, true])
  func focusReturnRecoversAStillPicture(legacy: Bool, lostFocusFirst: Bool) async throws {
    let host: RDMediaDesktop? = if legacy { nil } else { try RDMediaDesktop(advertised: false) }
    defer { host?.close() }
    if let host { try await host.ready() }
    let recorder = CallRecorder()
    let client = RemoteDesktopClient(channel: recorder)
    let time = DesktopClock()
    let recovery = RemoteDesktopKeyframeRecovery(clock: time.clock)
    var scene = RemoteDesktopScene()
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    var attempts: [Duration] = []
    func request(_ delay: Duration) {
      let generation = screen.generation
      recovery.request(
        binary: !legacy, retryAfter: delay,
        stillWaiting: {
          scene.canResume(unlocked: true) && screen.generation == generation && screen.needsPicture
        },
        send: {
          attempts.append(time.now)
          if let host {
            host.session.send(.videoRequestKeyframe)
          } else {
            Task { try await client.requestKeyframe(viewerId: "viewer") }
          }
        })
    }
    func focus(_ foreground: Bool) {
      let previous = scene
      _ = scene.setSceneActive(
        true, foreground: foreground, started: true, unlocked: true, generation: 1, canOpen: false)
      if scene.needsKeyframe(after: previous, unlocked: true, display: screen) { request(.zero) }
    }
    func receive(_ capture: Int) throws {
      let packet = try frame(0, kind: lostFocusFirst ? .key : .jpeg, capture: capture, rpc: legacy)
      let job = gate.receive(
        packet, display: screen, showingJPEG: false, atUs: Int64(time.now / .microseconds(1)),
        requestKeyframe: { request($0) })
      if let job, screen.accepts(job) { screen.rendered() }
    }
    func receivedRequests() -> Int {
      if let host { return host.messages.filter { $0["type"] == "video.requestKeyframe" }.count }
      return recorder.requests.filter {
        $0.method == "remoteDesktop.requestKeyframe" && $0.params["viewerId"] == "viewer"
      }.count
    }

    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    _ = scene.setSceneActive(true, foreground: true, started: true, unlocked: true, generation: 1, canOpen: false)
    time.skip(.milliseconds(120))
    try receive(20_000)
    time.skip(.milliseconds(40))
    _ = try notice(.displayAsleep, rpc: legacy, screen: &screen, atUs: 160_000)
    gate.lost()
    if lostFocusFirst {
      focus(false)
      time.skip(.milliseconds(40))
      try receive(1)  // The restarted clock needs a second picture.
      #expect(attempts.isEmpty && !recovery.isPending)
      time.skip(.milliseconds(10))
    } else {
      time.skip(.seconds(1))
      try receive(0)
      try await waitForMedia { receivedRequests() == 1 }
      time.skip(.milliseconds(100))
      try receive(0)
      time.skip(.milliseconds(900))
      focus(false)
      time.skip(.seconds(2))
      try await waitForMedia { !recovery.isPending }
      #expect(attempts.count == 1)
    }
    let before = lostFocusFirst ? 0 : 1
    try #require(receivedRequests() == before && scene.active && screen.needsPicture)
    focus(true)
    try #require(attempts.count == before + 1 && attempts.last == time.now)
    try await waitForMedia { receivedRequests() == before + 1 }
    time.skip(.milliseconds(100))
    try receive(lostFocusFirst ? 2 : 0)
    focus(false)
    time.skip(.seconds(4))
    focus(true)
    #expect(!screen.needsPicture && !recovery.isPending && attempts.count == before + 1)
  }

  @MainActor @Test(arguments: ["viewer", "screen", "background", "rendered", "exit", "lock"])
  func delayedRecoveryChecksTheCurrentViewerAndScreen(_ change: String) async throws {
    let time = DesktopClock()
    let recovery = RemoteDesktopKeyframeRecovery(clock: time.clock)
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    var viewer: String? = "one"
    var scene = RemoteDesktopScene()
    var lock = AppLockState(isEnabled: false)
    _ = scene.setSceneActive(true, foreground: true, started: true, unlocked: true, generation: 1, canOpen: false)
    var requests = 0
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    _ = try notice(.displayAsleep, rpc: false, screen: &screen, atUs: 100_000)
    let generation = screen.generation
    let picture = try frame(0, capture: 0)
    _ = gate.receive(picture, display: screen, showingJPEG: false, atUs: 200_000) { delay in
      recovery.request(
        binary: true, retryAfter: delay,
        stillWaiting: {
          viewer == "one" && screen.generation == generation && scene.canResume(unlocked: lock.canProcessShares)
            && screen.needsPicture
        }, send: { requests += 1 })
    }
    try await waitFor { time.isSlept }
    switch change {
    case "viewer": viewer = "two"
    case "screen": screen.begin(index: 1)
    case "background", "lock":
      if change == "lock" { lock = AppLockState(isEnabled: true) }
      _ = scene.setSceneActive(
        change == "lock", foreground: false, started: true,
        unlocked: lock.canProcessShares, generation: 1, canOpen: false)
      if !scene.active { recovery.reset() }
    case "rendered": screen.rendered()
    default: viewer = nil
    }
    time.skip(.seconds(4))
    try await waitFor { await recovery.isPending == false }
    let previous = scene
    _ = scene.setSceneActive(
      true, foreground: true, started: viewer != nil,
      unlocked: lock.canProcessShares, generation: 1, canOpen: false)
    #expect(!scene.needsKeyframe(after: previous, unlocked: lock.canProcessShares, display: screen))
    #expect(!recovery.isPending && requests == 1)
  }

  @Test func restartedCaptureClockRequestsAnotherKeyframeOnAStillDesktop() throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    var requests: [RemoteDesktopViewerToHostControl] = []
    func receive(_ capture: Int, _ arrival: Int64) throws -> RemoteDesktopFrameGate.Job? {
      gate.receive(
        try frame(0, kind: .key, capture: capture), display: screen, showingJPEG: false, atUs: arrival,
        requestKeyframe: { _ in requests.append(.videoRequestKeyframe) })
    }
    _ = screen.receive(try binary("session.ready", index: 0, id: 1), foreground: true)
    let first = try receive(20_000, 120_000)
    #expect(first?.step == .decode && requests.isEmpty)
    screen.rendered()
    _ = try notice(.displayAsleep, rpc: false, screen: &screen, atUs: 160_000)
    gate.lost()
    // The clock restarted. Even after three seconds this timed frame only establishes the offset.
    let baseline = try receive(1, 3_260_000)
    #expect(baseline == nil && screen.needsPicture && gate.waitingForKey)
    // A still desktop sends no more frames unless it receives the request.
    var decoder = RemoteDesktopControlDecoder()
    let request = try #require(requests.first)
    let packets = try decoder.push(RemoteDesktopBinaryCodec.encodeControlMessage(request.json))
    try #require(packets == [["type": "video.requestKeyframe"]])
    let reply = try receive(2, 3_300_000)
    let job = try #require(reply)
    #expect(requests.count == 1 && job.step == .decode && screen.accepts(job) && screen.needsPicture)
    screen.rendered()
    #expect(!screen.needsPicture && screen.unavailable == nil)
  }
}

@MainActor private final class ShortcutDisplayHost {
  let lane: ClientDataLane
  let session: RemoteDesktopBinarySession
  var display = RemoteDesktopDisplaySwitch()
  private(set) var live = false
  private(set) var controls = 0
  private(set) var pictures = 0
  private(set) var control: MuxStream?
  private(set) var video: MuxStream?
  private(set) var messages: [JSONValue] = []
  private var serverTask: Task<Void, Never>?
  private var readerTask: Task<Void, Never>?

  init() throws {
    let (device, computer) = MemoryTransport.pair()
    let ciphers = try connectedCiphers()
    lane = ClientDataLane(
      transport: device, channel: NoiseChannel(ciphers: ciphers.device), routeKind: .direct,
      welcomeVersion: 1, welcomeFeatures: [dataLaneFeature])
    session = RemoteDesktopBinarySession.attach(lane: lane, params: .init(mode: .control))
    serverTask = Task { [weak self] in
      var incoming = NoiseChannel(ciphers: ciphers.host)
      let transport = NoiseStreamMuxTransport(transport: computer, channel: incoming)
      let mux = StreamMux(
        role: .responder, transport: transport,
        onIncoming: { [weak self] request in
          MainActor.assumeIsolated { self?.accept(request) }
        })
      defer { mux.close() }
      do {
        while let frame = try? await computer.receive() {
          switch try incoming.open(frame) {
          case .json(let json)?: mux.handleJson(json)
          case .bytes(let id, let data)?: mux.handleBytes(stream: id, data: data)
          case nil: continue
          }
        }
      } catch {}
    }
    readerTask = Task { [weak self, session] in
      for await event in session.events {
        guard let self else { return }
        switch event {
        case .phase(.live, _): live = true
        case .control(let msg):
          let change = display.receive(msg, foreground: true)
          if change.releaseInput { session.discardInputs() }
          controls += 1
        case .video:
          display.rendered()
          pictures += 1
        default: break
        }
      }
    }
  }

  private func accept(_ request: MuxIncomingRequest) {
    guard case .plugin(RemoteDesktopBinaryConstants.pluginId, let channel) = request.target else {
      return request.reject()
    }
    switch channel {
    case RemoteDesktopBinaryConstants.controlChannel:
      let stream = request.accept()
      control = stream
      Task { [weak self] in
        var decoder = RemoteDesktopControlDecoder()
        for await event in stream.events {
          guard case .data(let bytes) = event else { continue }
          stream.consume(bytes.count)
          if let decoded = try? decoder.push(bytes) { self?.messages += decoded }
        }
      }
    case RemoteDesktopBinaryConstants.videoChannel:
      video = request.accept()
    default:
      request.reject()
    }
  }

  var keyEvents: [JSONValue] {
    messages.map { $0["event"] ?? .null }.filter { $0["kind"] == "key" }
  }

  func wait(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(3)
    while !condition() && ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(condition())
  }

  func say(_ json: JSONValue) async throws {
    let before = controls
    let stream = try #require(control)
    try await stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(json))
    try await wait { self.controls > before }
  }

  func sendPicture(seq: UInt32) async throws {
    let before = pictures
    let stream = try #require(video)
    let packet = RemoteDesktopVideoPacket(
      kind: .key, displayIndex: 0, cursorIncluded: false, hardwareEncoded: true, seq: seq,
      timestampUs: UInt64(seq) * 100_000, width: 1280, height: 800, payload: Data([1, 2, 3]))
    try await stream.write(RemoteDesktopBinaryCodec.encodeVideoPacket(packet))
    try await wait { self.pictures > before }
  }

  func close() {
    readerTask?.cancel()
    serverTask?.cancel()
    session.close()
    lane.close()
  }
}
