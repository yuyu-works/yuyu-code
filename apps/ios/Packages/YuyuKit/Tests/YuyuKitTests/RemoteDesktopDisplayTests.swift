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

  private func frame(_ index: Int, kind: RemoteDesktopFrame.Kind = .jpeg) throws -> RemoteDesktopFrame {
    let packet = RemoteDesktopVideoPacket(
      kind: kind, displayIndex: index, cursorIncluded: false, hardwareEncoded: true, seq: 2,
      timestampUs: 20_000, width: 640, height: 480, payload: Data([1, 2, 3]))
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

  @Test func lateRepliesAndOtherScreensCannotUndoTheLatestSelection() throws {
    var screen = RemoteDesktopDisplaySwitch()
    var gate = RemoteDesktopFrameGate()
    let early = gate.receive(try frame(1, kind: .config), display: screen, showingJPEG: false)
    let config = try #require(early)
    let ready = screen.receive(
      try binary("session.ready", index: 1, id: 5), foreground: true, lastFrameIndex: gate.lastFrameIndex)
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
}
