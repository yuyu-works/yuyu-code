import Foundation

/// The host can keep streaming while a window replaces its local video surface.
/// Take a ticket before decoding and confirm it only after the canvas displays the result.
public struct RemoteDesktopShortcutSurface: Sendable {
  private var canvas: UUID?
  private var foreground = false
  public private(set) var ticket: UUID?
  public private(set) var ready = false

  public init() {}

  public mutating func attach(_ id: UUID) {
    canvas = id
    invalidate()
  }

  public mutating func detach(_ id: UUID) -> Bool {
    guard canvas == id else { return false }
    canvas = nil
    invalidate()
    return true
  }

  public mutating func setForeground(_ active: Bool) {
    guard foreground != active else { return }
    foreground = active
    invalidate()
  }

  public mutating func invalidate() {
    ready = false
    ticket = foreground && canvas != nil ? UUID() : nil
  }

  public func canSkipDisplay(_ job: RemoteDesktopFrameGate.Job) -> Bool {
    ready && job.dropStaleDisplay
  }

  public mutating func presented(_ frame: UUID?, on id: UUID) {
    guard let frame, ticket == frame, canvas == id else { return }
    ready = true
  }
}

/// The strip and the editor's test button must agree about whether the current viewer can send.
public struct RemoteDesktopShortcutInput: Sendable {
  private let allowed: Bool
  private let session: RemoteDesktopBinarySession?

  public init(canControl: Bool, connection: ConnectionState, foreground: Bool, session: RemoteDesktopBinarySession?) {
    allowed = canControl && connection == .connected && foreground
    self.session = session
  }

  public var enabled: Bool { allowed && (session?.canSendShortcuts ?? true) }

  public func visible(typing: Bool, dictating: Bool, panelOpen: Bool) -> Bool {
    enabled && !typing && !dictating && !panelOpen
  }

  /// A handled paste must not also paste the computer's previous clipboard contents.
  @discardableResult
  public func send(
    _ item: RemoteDesktopShortcut, isMac: Bool, paste: () -> Bool, legacy: (RemoteDesktopInputEvent) -> Void
  ) -> Bool {
    guard enabled else { return false }
    if item.id == "paste", paste() { return true }
    return send(item.key(isMac: isMac), legacy: legacy)
  }

  /// Each combination owns its modifiers. It never consumes the keyboard's sticky keys.
  @discardableResult
  public func send(_ key: RemoteDesktopShortcut.Key, legacy: (RemoteDesktopInputEvent) -> Void) -> Bool {
    guard enabled else { return false }
    let events = key.events
    guard !events.isEmpty else { return false }
    if let session { return session.sendShortcut(events) }
    for event in events { legacy(event) }
    return true
  }
}

/// Local to the editor. Only the explicit test button sends input.
public struct RemoteDesktopShortcutDraft: Sendable {
  public static let order: [RemoteDesktopModifier] = [.ctrl, .alt, .shift, .meta]
  private var manual: Set<RemoteDesktopModifier> = []
  private var automaticShift = false
  public var modifiers: [RemoteDesktopModifier] {
    Self.order.filter { manual.contains($0) || ($0 == .shift && automaticShift) }
  }
  public private(set) var code: String?
  public var key: RemoteDesktopShortcut.Key? { code.map { .init(code: $0, modifiers: modifiers) } }

  public init() {}

  public mutating func toggle(_ modifier: RemoteDesktopModifier) {
    if modifier == .shift, automaticShift {
      automaticShift = false
    } else if !manual.insert(modifier).inserted {
      manual.remove(modifier)
    }
  }

  public mutating func select(_ special: String) {
    automaticShift = false
    code = code == special ? nil : special
  }

  /// Treat each typed character as new input even when it has the same physical key as the last.
  public mutating func type(_ text: String) {
    automaticShift = false
    code = nil
    guard let character = text.last, let byte = character.asciiValue else { return }
    switch byte {
    case 65...90, 97...122: code = "Key" + character.uppercased()
    case 32: code = "Space"
    default:
      guard let pair = Self.symbols.first(where: { $0.plain == character || $0.shifted == character }) else { return }
      code = pair.code
      automaticShift = character == pair.shifted && !manual.contains(.shift)
    }
  }

  private static let symbols: [(plain: Character, shifted: Character, code: String)] = [
    ("1", "!", "Digit1"), ("2", "@", "Digit2"), ("3", "#", "Digit3"), ("4", "$", "Digit4"),
    ("5", "%", "Digit5"), ("6", "^", "Digit6"), ("7", "&", "Digit7"), ("8", "*", "Digit8"),
    ("9", "(", "Digit9"), ("0", ")", "Digit0"), ("`", "~", "Backquote"),
    ("-", "_", "Minus"), ("=", "+", "Equal"), ("[", "{", "BracketLeft"), ("]", "}", "BracketRight"),
    ("\\", "|", "Backslash"), (";", ":", "Semicolon"), ("'", "\"", "Quote"),
    (",", "<", "Comma"), (".", ">", "Period"), ("/", "?", "Slash"),
  ]
}
