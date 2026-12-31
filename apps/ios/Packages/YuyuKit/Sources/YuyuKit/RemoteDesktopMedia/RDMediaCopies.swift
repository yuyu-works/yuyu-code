import Foundation

private let copyLimit = 1000

/// One instance per reliable control stream, including across media retries.
struct RDMediaInputCopies {
  private static let barriers: Set<String> = [
    "clipboard", "clipboard.target", "clipboard.cancel", "input.releaseAll",
    "session.setMode", "session.takeOver", "session.selectDisplay", "video.pause",
  ]
  private static let delays: [Double] = [20, 50, 100]
  private struct Recent {
    let at: Double
    let move: Bool
    let bytes: Data
  }

  private var number: Int?
  private var after = 0
  private var open = false
  private var buttons: Set<String> = []
  private var recent: [Recent] = []
  private var pending: Data?
  private var repeatIndex = 0

  mutating func setOpen(_ open: Bool) {
    self.open = open
    if open {
      if number == nil { number = 0 }
    } else {
      pending = nil
    }
  }

  var nextDeadline: Double? {
    guard pending != nil, let last = recent.last else { return nil }
    return last.at + Self.delays[repeatIndex]
  }

  mutating func poll(now: Double) -> Data? {
    guard let nextDeadline, now >= nextDeadline else { return nil }
    let bytes = pending
    repeatIndex += 1
    if repeatIndex == Self.delays.count { pending = nil }
    return bytes
  }

  static func orders(_ message: JSONValue) -> Bool {
    guard let type = message["type"]?.stringValue else { return false }
    return type == "input" || barriers.contains(type)
  }

  /// Only one reliable writer prepares messages. A cancelled write leaves this number available.
  func prepare(_ message: JSONValue) -> JSONValue {
    guard let number, Self.orders(message), var reliable = message.objectValue else { return message }
    reliable["n"] = .int(number + 1)
    return .object(reliable)
  }

  mutating func sent(_ message: JSONValue, now: Double) -> Data? {
    let type = message["type"]?.stringValue
    let event = type == "input" ? message["event"] : nil
    if type == "input.releaseAll" { buttons.removeAll() }
    if event?["kind"] == "mouseButton", let button = event?["button"]?.stringValue {
      if event?["action"] == "down" { buttons.insert(button) }
      if event?["action"] == "up" { buttons.remove(button) }
    }
    guard let n = message["n"]?.intValue else { return nil }
    number = n
    let required = after
    let move = event?["kind"] == "mouseMove"
    // Even the first move waits for all earlier, unnumbered control messages.
    if n == 1 || !move { after = n }
    guard let event, n > 1, open else { return nil }

    let freeMove = move && buttons.isEmpty
    recent.removeAll { now - $0.at >= 100 || (freeMove && $0.move) }
    pending = nil
    guard let bytes = try? Self.encode(n: n, after: required, event: event), bytes.count + 2 <= copyLimit else {
      recent.removeAll()
      return nil
    }
    recent.append(Recent(at: now, move: move, bytes: bytes))
    // Two brackets plus one comma between entries.
    var size = 1 + recent.reduce(0) { $0 + $1.bytes.count + 1 }
    while recent.count > 8 || size > copyLimit {
      size -= recent.removeFirst().bytes.count + 1
    }
    var packet = Data(capacity: size)
    packet.append(UInt8(ascii: "["))
    for (index, item) in recent.enumerated() {
      if index > 0 { packet.append(UInt8(ascii: ",")) }
      packet.append(item.bytes)
    }
    packet.append(UInt8(ascii: "]"))
    pending = packet
    repeatIndex = 0
    return packet
  }

  // Dictionaries have no insertion order. Match the host's compact event bytes, encoding
  // each entry once so resending a drag does not serialize the preceding points again.
  private static let fields = [
    "kind", "button", "code", "action", "deltaX", "deltaY", "dx", "dy", "x", "y", "modifiers", "clicks", "text",
  ]

  private static func encode(n: Int, after: Int, event: JSONValue) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    var bytes = Data("{\"n\":\(n),\"after\":\(after),\"event\":".utf8)
    if let object = event.objectValue, object.keys.allSatisfy({ fields.contains($0) }) {
      bytes.append(UInt8(ascii: "{"))
      var first = true
      for key in fields {
        guard let value = object[key] else { continue }
        if !first { bytes.append(UInt8(ascii: ",")) }
        first = false
        bytes.append(contentsOf: "\"\(key)\":".utf8)
        bytes.append(try encoder.encode(value))
      }
      bytes.append(UInt8(ascii: "}"))
    } else {
      bytes.append(try encoder.encode(event))
    }
    bytes.append(UInt8(ascii: "}"))
    return bytes
  }
}

struct RDMediaCursorGate {
  private var latest = 0
  private var images: [String] = []

  mutating func image(_ id: String) {
    guard !images.contains(id) else { return }
    images.append(id)
    if images.count > 64 { images.removeFirst() }
  }

  mutating func reliable(_ state: JSONValue) -> Bool {
    guard let number = state["n"] else { return latest == 0 }
    guard let n = number.intValue, n > latest, n <= 9_007_199_254_740_991 else { return false }
    latest = n
    return true
  }

  mutating func copy(_ data: Data) -> JSONValue? {
    guard data.count <= copyLimit, !data.contains(0), String(data: data, encoding: .utf8) != nil,
      let state = try? JSONValue(parsing: data), state["type"] == "cursor.state", state["n"] != nil,
      state["x"]?.numberValue?.isFinite == true, state["y"]?.numberValue?.isFinite == true,
      state["visible"]?.boolValue != nil, let shape = state["shape"]?.stringValue,
      RemoteDesktopCursorState.Shape(rawValue: shape) != nil
    else { return nil }
    if let image = state["image"] {
      guard let id = image.stringValue, images.contains(id) else { return nil }
    }
    guard reliable(state) else { return nil }
    return state
  }
}
