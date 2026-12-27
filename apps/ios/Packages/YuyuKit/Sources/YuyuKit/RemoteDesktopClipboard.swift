import Foundation

/// A part of a text that goes from one clipboard to the other, over `rd/control`.
public struct RemoteDesktopClipboardPart: Hashable, Sendable {
  /// The longest text that is carried over, in UTF-16 units.
  public static let longestText = 1_000_000
  /// Of one part. Escaped in JSON, a unit takes up to six bytes of a message's 64 KiB.
  private static let longestPart = 10_000

  /// Which text it is a part of. The sender counts them up.
  public var id: Int
  public var part: Int
  public var parts: Int
  public var text: String
  /// The user pasted here: the computer is to paste the text as well.
  public var paste: Bool

  public init(id: Int, part: Int, parts: Int, text: String, paste: Bool = false) {
    self.id = id
    self.part = part
    self.parts = parts
    self.text = text
    self.paste = paste
  }

  public init?(json obj: JSONObject) {
    guard let id = obj["id"]?.intValue, id >= 0, let parts = obj["parts"]?.intValue, let part = obj["part"]?.intValue,
      part >= 0, part < parts, let text = obj["text"]?.stringValue, !text.isEmpty, text.utf16.count <= Self.longestPart
    else { return nil }
    self.init(id: id, part: part, parts: parts, text: text, paste: obj["paste"]?.boolValue == true)
  }

  public var json: JSONValue {
    var obj: JSONObject = [
      "type": "clipboard", "id": .int(id), "part": .int(part), "parts": .int(parts), "text": .string(text),
    ]
    if paste { obj["paste"] = .bool(true) }
    return .object(obj)
  }

  /// Cuts a text to parts, never inside a character's surrogate pair.
  public static func parts(of text: String, id: Int, paste: Bool) -> [Self] {
    let pieces = Self.pieces(of: text, limit: longestPart)
    return pieces.enumerated().map {
      Self(id: id, part: $0.offset, parts: pieces.count, text: $0.element, paste: paste)
    }
  }

  fileprivate static func pieces(of text: String, limit: Int) -> [String] {
    let units = Array(text.utf16)
    var pieces: [String] = []
    var at = 0
    while at < units.count {
      var end = min(at + limit, units.count)
      if end < units.count, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
      pieces.append(String(decoding: units[at..<end], as: UTF16.self))
      at = end
    }
    return pieces
  }
}

/// Shares the clipboard's text with the computer this device controls. The device's own is read only
/// when the user pastes, since the system may ask them about it each time.
public struct RemoteDesktopClipboardShare: Sendable {
  public enum Paste: Hashable, Sendable {
    /// The computer pastes what its own clipboard holds.
    case shortcut
    case type([String])
    case carry([RemoteDesktopClipboardPart])
    case tooLong
  }

  private var nextId = 0
  private var screenLocked = false
  /// The `changeCount` of what the computer's clipboard has too.
  private var both: Int?
  private var comingId = -1
  private var coming: [String] = []

  public init() {}

  /// A lock interrupts both directions, even if another notice replaces it on screen.
  public mutating func notice(_ code: RemoteDesktopNoticeCode) {
    switch code {
    case .screenLocked:
      screenLocked = true
      both = nil
      comingId = -1
      coming = []
    case .screenUnlocked:
      screenLocked = false
    default: break
    }
  }

  /// The user pasted. `change` counts what is copied here, and is nil without a text.
  public mutating func paste(change: Int?, read: () -> String?) -> Paste {
    guard let change, change != both else { return .shortcut }
    // Only remember a declined read while sharing is active.
    guard let text = read(), !text.isEmpty else {
      if !screenLocked { both = change }
      return .shortcut
    }
    guard text.utf16.count <= RemoteDesktopClipboardPart.longestText else { return .tooLong }
    if screenLocked {
      // Each UTF-16 unit can take three bytes of a text input's 4 KiB.
      return .type(RemoteDesktopClipboardPart.pieces(of: text, limit: 1_300))
    }
    both = change
    defer { nextId += 1 }
    return .carry(RemoteDesktopClipboardPart.parts(of: text, id: nextId, paste: true))
  }

  /// A part came of what was copied there. Gives the text once it is complete. They come in order,
  /// and a new text ends one that is not complete.
  public mutating func receive(_ part: RemoteDesktopClipboardPart) -> String? {
    guard !screenLocked else { return nil }
    if part.part == 0 {
      comingId = part.id
      coming = []
    }
    guard part.id == comingId, part.part == coming.count else { return nil }
    coming.append(part.text)
    guard coming.count == part.parts else { return nil }
    let text = coming.joined()
    coming = []
    comingId = -1
    return text.utf16.count <= RemoteDesktopClipboardPart.longestText ? text : nil
  }

  /// This device's clipboard holds a text of the computer's now.
  public mutating func took(change: Int) {
    both = change
  }
}
