import Foundation
import Testing

@testable import YuyuKit

@MainActor struct RDMediaSideSessionTests {
  @Test func onlyWrittenInputsTakeNumbersAndReachTheTrack() async throws {
    let host = try RDMediaDesktop(params: .init(clipboard: true))
    defer { host.device.resume(); host.close() }
    let peer = try await host.start(sharing: true)
    let id = try #require(host.viewer.stringValue)
    let session = host.session
    session.send(.input(.text("first")))
    try await waitForMedia { host.messages.last?["n"] == 1 }

    host.device.pause()
    session.send(.input(.key(code: "KeyA", action: .down)))
    try await waitForMedia { host.device.waitingForDrain }
    session.releaseKeyboardKeys([.key(code: "KeyA", action: .up)])
    session.send(.input(.key(code: "KeyB", action: .down)))
    try await host.barrier()
    #expect(peer.copies.isEmpty)
    host.device.resume()
    try await waitForMedia { host.messages.last?["n"] == 2 }
    session.releaseKeyboardKeys([.key(code: "KeyB", action: .up)])
    try await waitForMedia { host.messages.last?["n"] == 3 && peer.copies.count == 2 }

    host.device.pause()
    let stale = RemoteDesktopClipboardPart(id: 1, part: 0, parts: 1, text: "stale")
    session.sendPaste(.clipboard(stale), viewer: id, change: 40)
    try await waitForMedia { host.device.waitingForDrain }
    session.sendPaste(.input(.text("cancelled")), viewer: id)
    let pending = session.endPasteWindow(for: id)
    #expect(pending == 40)
    session.send(.input(.text("old display")))
    session.discardInputs()
    session.send(.inputReleaseAll)
    let fresh = RemoteDesktopClipboardPart(id: 3, part: 0, parts: 1, text: "fresh")
    session.sendPaste(.clipboard(fresh), viewer: id, change: 41)
    session.sendPaste(.input(.key(code: "KeyV", action: .press)), viewer: id)
    host.device.resume()
    try await waitForMedia { host.messages.last?["n"] == 6 && peer.copies.count == 3 }
    #expect(session.endPasteWindow(for: id) == nil)
    let written = host.messages.filter { $0["n"] != nil }
    #expect(written.compactMap { $0["n"]?.intValue } == Array(1...6))
    #expect(written.compactMap { $0["event"]?["code"]?.stringValue } == ["KeyB", "KeyB", "KeyV"])
    #expect(written.compactMap { $0["event"]?["action"]?.stringValue } == ["down", "up", "press"])
    #expect(written[3]["type"] == "input.releaseAll" && written[4]["text"] == "fresh")
    host.time.skip(.milliseconds(20))
    try await waitForMedia { peer.copies.count == 4 }
    for packet in peer.copies {
      let entries = try JSONValue(parsing: packet).decode(as: [JSONValue].self)
      for entry in entries {
        let n = try #require(entry["n"]?.intValue)
        try #require([2, 3, 6].contains(n))
        #expect(entry["event"] == written[n - 1]["event"])
        if n == 6 { #expect(entry["after"] == 5) }
      }
    }
  }

  @Test func clickCopyWaitsForTheImagePasteTarget() async throws {
    let host = try RDMediaDesktop(params: .init(clipboard: true))
    defer { host.device.resume(); host.close() }
    let peer = try await host.start(sharing: true)
    let id = try #require(host.viewer.stringValue)
    let clip = try await host.session.openClipboard(for: id)
    host.session.send(.input(.text("first")))
    try await waitForMedia { host.messages.last?["n"] == 1 }
    host.device.pause()
    host.session.targetClipboard(1, on: clip) { sent in #expect(sent) }
    try await waitForMedia { host.device.waitingForDrain }
    host.session.send(.input(.mouseButton(button: .left, action: .down)))
    try await host.barrier()
    #expect(peer.copies.isEmpty)
    host.device.resume()
    try await waitForMedia { host.messages.last?["event"]?["kind"] == "mouseButton" && !peer.copies.isEmpty }
    let marker = try #require(host.messages.first { $0["type"] == "clipboard.target" })
    let number = try #require(marker["n"])
    #expect(number == 2 && marker["id"] == 1 && host.messages.last?["n"] == 3)
    let packet = try #require(peer.copies.first)
    let batch = try JSONValue(parsing: packet).decode(as: [JSONValue].self)
    #expect(batch.count == 1 && batch.first?["event"] == host.messages.last?["event"])
    #expect(batch.first?["n"] == 3 && batch.first?["after"] == number)
  }

  @Test func inputsStayReliableAcrossAttemptsAndCopiesRepeat() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    let events: [RemoteDesktopInputEvent] = [
      .key(code: "KeyK", action: .press), .mouseMove(x: 0.3, y: 0.5), .mouseButton(button: .left, action: .down),
      .mouseButton(button: .left, action: .up), .wheel(deltaX: 0.5, deltaY: 1.25), .text("Hello"),
    ]
    for event in events { host.session.send(.input(event)) }
    try await waitForMedia { host.messages.last?["n"] == 6 && peer.copies.count == 5 }
    let reliable = host.messages.filter { $0["type"] == "input" }
    #expect(reliable.compactMap { $0["n"]?.intValue } == Array(1...6))
    #expect(reliable.compactMap { $0["event"] } == events.map(\.json))
    for (index, packet) in peer.copies.enumerated() {
      let batch = try JSONValue(parsing: packet).decode(as: [JSONValue].self)
      #expect(batch.last?["event"] == reliable[index + 1]["event"])
      #expect(batch.last?["n"] == .int(index + 2))
      #expect(batch.first?["n"] == 2)
    }
    for (i, ms) in [20, 30, 50].enumerated() {
      host.time.skip(.milliseconds(ms))
      try await waitForMedia { peer.copies.count == i + 6 && host.time.isSlept }
      #expect(peer.copies.last == peer.copies[4])
    }
    peer.event(.closed)
    try await waitForMedia { peer.closed && host.media.last?.isClosed == true && host.time.isSlept }
    host.session.send(.input(.text("between")))
    try await waitForMedia { host.messages.last?["n"] == 7 }
    host.time.skip(.seconds(30))
    let second = try await host.openTrack(attempt: 2)
    host.session.send(.input(.text("again")))
    try await waitForMedia { host.messages.last?["n"] == 8 && second.copies.count == 1 }
    let batch = try JSONValue(parsing: second.copies[0]).decode(as: [JSONValue].self)
    #expect(batch.first?["after"] == 7)
    #expect(peer.copies.count == 8)
  }

  @Test func closingDropsQueuedCopiesBeforeThePeerIsReleased() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    host.session.send(.input(.text("first")))
    try await waitForMedia { host.messages.last?["n"] == 1 }
    peer.holdNextSend()
    defer { peer.resumeSend() }
    host.session.send(.input(.text("already sent")))
    try await waitForMedia { peer.copies.count == 1 }
    host.session.send(.input(.text("queued")))
    host.session.close()
    peer.resumeSend()
    try await waitForMedia { peer.closed }
    #expect(peer.copies.count == 1)
  }

  @Test func cursorCopiesRaceReliableStateButNeverKeepVideoAlive() async throws {
    let host = try RDMediaDesktop()
    defer { host.close() }
    let peer = try await host.start()
    func cursor(_ n: Int, _ withImage: Bool = false) -> JSONValue {
      var state: JSONObject = [
        "type": "cursor.state", "n": .int(n), "x": .double(Double(n) / 8), "y": 0, "visible": true, "shape": "arrow",
      ]
      if withImage { state["image"] = .string(CursorSample.id) }
      return .object(state)
    }
    func copy(_ json: JSONValue) throws {
      let bytes = try JSONEncoder().encode(json)
      try peer.receive(try #require(RDMediaSide.encode(bytes)))
    }
    func positions() -> [Double] {
      host.controls.compactMap { if case .cursorState(let cursor) = $0 { cursor.x * 8 } else { nil } }
    }
    try copy(cursor(1))
    try await host.say(cursor(1))
    try await host.say(cursor(2))
    try await host.barrier()
    try copy(cursor(2))
    try copy(cursor(3, true))
    try await host.barrier()
    #expect(positions() == [1, 2])
    // The pointer keeps moving by the reliable line until the phone has the picture.
    try await host.say(cursor(3, true))
    try await host.say(CursorSample.message())
    try await host.barrier()
    #expect(positions() == [1, 2, 3])
    try copy(cursor(4, true))
    try await host.barrier()
    #expect(positions() == [1, 2, 3, 4])
    host.time.skip(.seconds(3))
    try await waitForMedia { peer.sent.count > 1 && host.time.isSlept }
    try copy(cursor(6))
    try copy(cursor(5))
    try await host.barrier()
    #expect(positions() == [1, 2, 3, 4, 6])
    host.time.skip(.seconds(1))
    try await waitForMedia { peer.closed }
    #expect(host.session.videoRoute == .direct)
  }
}
