import Foundation
import Testing

@testable import YuyuKit

private extension RDMediaInputCopies {
  mutating func take(_ message: JSONValue, now: Double) -> (reliable: JSONValue, copy: Data?) {
    let reliable = prepare(message)
    return (reliable, sent(reliable, now: now))
  }
}

struct RDMediaCopiesTests {
  @Test func sideWireVectors() throws {
    let vectors = try rdMediaVectors()
    let sides = try #require(try vectors["sides"]?.decode(as: [JSONValue].self))
    for side in sides {
      let payload = try #require(try side["payload"]?.decode(as: Data.self))
      let encoded = RDMediaSide.encode(payload)
      if side["bytes"] == .null {
        #expect(encoded == nil)
      } else {
        let expected = try #require(try side["bytes"]?.decode(as: Data.self))
        #expect(encoded == expected)
        let slice = (Data([0]) + expected).dropFirst()
        #expect(RDMediaSide.decode(slice) == payload)
      }
    }
    #expect(RDMediaSide.decode(Data()) == nil)
    #expect(RDMediaSide.decode(Data([3, 1])) == nil)
    #expect(RDMediaSide.decode(Data(repeating: 4, count: 1101)) == nil)
    #expect(RDMediaSide.decode(Data([4])) == Data())
  }

  @Test func inputVectorsIncludeEachReliableWriteAndRepeat() throws {
    let vectors = try rdMediaVectors()
    let inputs = try #require(vectors["inputs"])
    let steps = try #require(try inputs["steps"]?.decode(as: [JSONValue].self))
    let expected = try #require(try inputs["send"]?.decode(as: [JSONValue].self))
    var copies = RDMediaInputCopies()
    var sent: [JSONValue] = []
    func record(_ data: Data, at: Double) {
      sent.append(["at": .int(Int(at)), "bytes": .string(data.base64EncodedString())])
    }

    for step in steps {
      let now = try #require(step["at"]?.numberValue)
      while let at = copies.nextDeadline, at <= now {
        let repeated = copies.poll(now: at)
        let data = try #require(repeated)
        record(data, at: at)
      }
      if let open = step["open"]?.boolValue { copies.setOpen(open) }
      if let message = step["message"], message != .null {
        let result = copies.take(message, now: now)
        #expect(result.reliable == step["reliable"])
        if let data = result.copy { record(data, at: now) }
      }
    }
    #expect(copies.nextDeadline == nil)
    try #require(sent.count == expected.count)
    for (actual, wanted) in zip(sent, expected) {
      #expect(actual == wanted)
    }
  }

  @Test func cursorVectorsShareOneSequence() throws {
    let vectors = try rdMediaVectors()
    let steps = try #require(try vectors["cursors"]?.decode(as: [JSONValue].self))
    var gate = RDMediaCursorGate()
    for step in steps {
      if let id = step["image"]?.stringValue {
        gate.image(id)
      } else if let state = step["reliable"] {
        let accept = gate.reliable(state)
        #expect(accept == step["accept"]?.boolValue)
      } else {
        let data = try #require(try step["copy"]?.decode(as: Data.self))
        let cursor = gate.copy(data)
        #expect((cursor != nil) == step["accept"]?.boolValue)
        if let cursor { #expect(try JSONValue(parsing: data) == cursor) }
      }
    }
  }

  @Test func onlyAbsoluteMovesCanSkipAndAllBarriersStayReliable() throws {
    let barriers = [
      "clipboard", "clipboard.target", "clipboard.cancel", "input.releaseAll",
      "session.setMode", "session.takeOver", "session.selectDisplay", "video.pause",
    ]
    let relative = RemoteDesktopViewerToHostControl.input(.mouseMoveRel(dx: 1, dy: 2)).json
    let expected: JSONValue = ["kind": "mouseMoveRel", "dx": 1, "dy": 2]
    for type in barriers {
      var copies = RDMediaInputCopies()
      let message: JSONValue = ["type": .string(type)]
      let old = copies.take(message, now: 0)
      #expect(old.reliable == message && old.copy == nil)
      copies.setOpen(true)
      let first = copies.take(message, now: 1)
      #expect(first.reliable["n"] == 1 && first.copy == nil)
      _ = copies.take(relative, now: 2)
      let packet = try #require(copies.take(relative, now: 3).copy)
      let events = try JSONValue(parsing: packet).decode(as: [JSONValue].self)
      #expect(events.map { $0["after"] } == [1, 2])
      #expect(events.map { $0["event"] } == [expected, expected])
    }
  }

  @Test func inputWindowIsBoundedByCountAgeAndUTF8Bytes() throws {
    var copies = RDMediaInputCopies()
    copies.setOpen(true)
    let key = RemoteDesktopViewerToHostControl.input(.key(code: "KeyA", action: .press)).json
    for _ in 0..<10 { _ = copies.take(key, now: 0) }
    let full = try #require(copies.take(key, now: 0).copy)
    let events = try JSONValue(parsing: full).decode(as: [JSONValue].self)
    #expect(events.compactMap { $0["n"]?.intValue } == Array(4...11))
    let expired = try #require(copies.take(key, now: 100).copy)
    #expect(try JSONValue(parsing: expired).decode(as: [JSONValue].self).count == 1)

    let text = RemoteDesktopViewerToHostControl.input(.text(String(repeating: "\u{20ac}", count: 160))).json
    _ = copies.take(text, now: 101)
    let trimmed = try #require(copies.take(text, now: 102).copy)
    #expect(trimmed.count <= 1000)
    #expect(try JSONValue(parsing: trimmed).decode(as: [JSONValue].self).compactMap { $0["n"]?.intValue } == [14])
    let long = RemoteDesktopViewerToHostControl.input(.text(String(repeating: "\u{20ac}", count: 340))).json
    let reliable = copies.take(long, now: 103)
    #expect(reliable.reliable["n"] == 15 && reliable.copy == nil)
    #expect(copies.nextDeadline == nil)
    let next = try #require(copies.take(key, now: 104).copy)
    #expect(try JSONValue(parsing: next).decode(as: [JSONValue].self).first?["after"] == 15)
    copies.setOpen(false)
    #expect(copies.nextDeadline == nil)
  }

  @Test func rejectedCursorCopiesNeverAdvanceTheReliableSequence() throws {
    let state: JSONObject = ["type": "cursor.state", "x": 0, "y": 1, "visible": true, "shape": "arrow"]
    let numbered = state.merging(changes: ["n": 1])
    let invalid: [JSONObject] = [
      ["n": 0], ["n": 1.5], ["n": 9_007_199_254_740_992], ["n": true], ["type": "session.closed"],
      ["shape": "unknown"], ["visible": 1], ["x": "1"], ["y": nil], ["image": nil], ["image": "unseen"],
      ["padding": .string(String(repeating: " ", count: 1000))],
    ]
    var gate = RDMediaCursorGate()
    for message in [state] + invalid.map({ numbered.merging(changes: $0) }) {
      let data = try JSONEncoder().encode(message)
      let copy = gate.copy(data)
      #expect(copy == nil)
    }
    for n in 0..<64 { gate.image(String(n)) }
    gate.image("0")
    gate.image("64")
    let evicted = try JSONEncoder().encode(numbered.merging(changes: ["image": "0"]))
    let stale = gate.copy(evicted)
    #expect(stale == nil)
    let accept = gate.reliable(.object(numbered))
    #expect(accept)
  }
}
