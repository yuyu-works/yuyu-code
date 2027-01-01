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

/// Decides whether shortcuts can be sent on the current viewer and tags Mac Ctrl shortcuts with `literal: true`.
public struct RemoteDesktopShortcutInput: Sendable {
  private let allowed: Bool
  private let session: RemoteDesktopBinarySession?
  private let legacyLiteral: Bool

  public init(
    canControl: Bool,
    connection: ConnectionState,
    foreground: Bool,
    session: RemoteDesktopBinarySession?,
    supportsLiteralInput: Bool = false
  ) {
    allowed = canControl && connection == .connected && foreground
    self.session = session
    self.legacyLiteral = supportsLiteralInput
  }

  public var enabled: Bool { allowed && (session?.canSendShortcuts ?? true) }

  /// Whether the connected computer advertised `input.literal`.
  public var supportsLiteralInput: Bool {
    session?.supportsLiteralInput ?? legacyLiteral
  }

  public func visible(typing: Bool, dictating: Bool, panelOpen: Bool) -> Bool {
    enabled && !typing && !dictating && !panelOpen
  }

  /// Mac Ctrl shortcuts require `input.literal`; older macOS hosts gray them out.
  public func canSend(_ key: RemoteDesktopShortcut.Key, isMac: Bool) -> Bool {
    enabled && (!key.needsLiteralControl(isMac: isMac) || supportsLiteralInput)
  }

  public func canSend(_ item: RemoteDesktopShortcut, isMac: Bool) -> Bool {
    canSend(item.key(isMac: isMac), isMac: isMac)
  }

  /// A handled paste must not also paste the computer's previous clipboard contents.
  @discardableResult
  public func send(
    _ item: RemoteDesktopShortcut, isMac: Bool, paste: () -> Bool, legacy: (RemoteDesktopInputEvent) -> Void
  ) -> Bool {
    guard canSend(item, isMac: isMac) else { return false }
    if item.id == "paste", paste() { return true }
    return send(item.key(isMac: isMac), isMac: isMac, legacy: legacy)
  }

  /// Each combination owns its modifiers. It never consumes the keyboard's sticky keys.
  @discardableResult
  public func send(
    _ key: RemoteDesktopShortcut.Key, isMac: Bool = true, legacy: (RemoteDesktopInputEvent) -> Void
  ) -> Bool {
    guard canSend(key, isMac: isMac) else { return false }
    let literal = key.needsLiteralControl(isMac: isMac)
    let events = key.events(literal: literal)
    guard !events.isEmpty else { return false }
    if let session { return session.sendShortcut(events) }
    for event in events { legacy(event) }
    return true
  }
}

/// Local draft state for adding or editing a shortcut in the Manage sheet.
public struct RemoteDesktopShortcutDraft: Equatable, Sendable {
  public enum KeyTab: Hashable, Sendable {
    case lettersAndNumbers
    case functionKeys
    case other
  }

  /// Four modifier buttons shown in "Hold" ("Command/Option/Control/Shift" or "Win/Alt/Ctrl/Shift").
  public static let pickerOrder: [RemoteDesktopModifier] = [.meta, .alt, .ctrl, .shift]

  /// Canonical display and event modifier ordering for each target OS.
  public static func modifierOrder(isMac: Bool) -> [RemoteDesktopModifier] {
    isMac ? [.ctrl, .alt, .shift, .meta] : [.meta, .ctrl, .alt, .shift]
  }

  private var selected: Set<RemoteDesktopModifier> = []
  public private(set) var code: String?

  public init(key: RemoteDesktopShortcut.Key? = nil) {
    if let key {
      if key.code == "MetaLeft", key.modifiers.isEmpty {
        set(code: nil, modifiers: [.meta])
      } else {
        set(code: key.code, modifiers: key.modifiers)
      }
    }
  }

  public func modifiers(isMac: Bool) -> [RemoteDesktopModifier] {
    Self.modifierOrder(isMac: isMac).filter { selected.contains($0) }
  }

  public func hasModifier(_ modifier: RemoteDesktopModifier) -> Bool {
    selected.contains(modifier)
  }

  public func key(isMac: Bool) -> RemoteDesktopShortcut.Key? {
    if let code {
      return .init(code: code, modifiers: modifiers(isMac: isMac))
    }
    if !isMac, selected == [.meta] {
      return .init(code: "MetaLeft", modifiers: [])
    }
    return nil
  }

  public mutating func toggle(_ modifier: RemoteDesktopModifier) {
    if !selected.insert(modifier).inserted {
      selected.remove(modifier)
    }
  }

  public mutating func select(_ nextCode: String) {
    code = code == nextCode ? nil : nextCode
  }

  public mutating func set(code: String?, modifiers: [RemoteDesktopModifier]) {
    self.code = code
    self.selected = Set(modifiers)
  }

  /// Maps a USB HID Keyboard Usage Page (0x07) code from an external keyboard (e.g. iPad)
  /// into a W3C `KeyboardEvent.code`. Accepts bare Left Win (`0xE3`) on Windows only; ignores
  /// all other pure modifier presses.
  @discardableResult
  public mutating func recordHardwareKey(
    hidUsage: Int, modifiers: [RemoteDesktopModifier], isMac: Bool = true
  ) -> Bool {
    if !isMac, hidUsage == 0xE3, modifiers.allSatisfy({ $0 == .meta }) {
      self.code = nil
      self.selected = [.meta]
      return true
    }
    guard let mapped = Self.code(forHidUsage: hidUsage) else { return false }
    self.code = mapped
    self.selected = Set(modifiers)
    return true
  }

  public static func code(forHidUsage usage: Int) -> String? {
    switch usage {
    case 0x04...0x1D:
      return "Key" + String(UnicodeScalar(UInt8(65 + usage - 0x04)))
    case 0x1E...0x26:
      return "Digit\(usage - 0x1E + 1)"
    case 0x27:
      return "Digit0"
    case 0x28: return "Enter"
    case 0x29: return "Escape"
    case 0x2A: return "Backspace"
    case 0x2B: return "Tab"
    case 0x2C: return "Space"
    case 0x2D: return "Minus"
    case 0x2E: return "Equal"
    case 0x2F: return "BracketLeft"
    case 0x30: return "BracketRight"
    case 0x31: return "Backslash"
    case 0x33: return "Semicolon"
    case 0x34: return "Quote"
    case 0x35: return "Backquote"
    case 0x36: return "Comma"
    case 0x37: return "Period"
    case 0x38: return "Slash"
    case 0x39: return "CapsLock"
    case 0x3A...0x45:
      return "F\(usage - 0x3A + 1)"
    case 0x46: return "PrintScreen"
    case 0x47: return "ScrollLock"
    case 0x48: return "Pause"
    case 0x49: return "Insert"
    case 0x4A: return "Home"
    case 0x4B: return "PageUp"
    case 0x4C: return "Delete"
    case 0x4D: return "End"
    case 0x4E: return "PageDown"
    case 0x4F: return "ArrowRight"
    case 0x50: return "ArrowLeft"
    case 0x51: return "ArrowDown"
    case 0x52: return "ArrowUp"
    case 0x54: return "NumpadDivide"
    case 0x55: return "NumpadMultiply"
    case 0x56: return "NumpadSubtract"
    case 0x57: return "NumpadAdd"
    case 0x58: return "NumpadEnter"
    case 0x59...0x61:
      return "Numpad\(usage - 0x59 + 1)"
    case 0x62: return "Numpad0"
    case 0x63: return "NumpadDecimal"
    case 0x68...0x73:
      return "F\(usage - 0x68 + 13)"
    default:
      return nil
    }
  }

  public static func tab(for code: String) -> KeyTab {
    if code.hasPrefix("Key") || code.hasPrefix("Digit") { return .lettersAndNumbers }
    if code.hasPrefix("F"), let n = Int(code.dropFirst()), (1...24).contains(n) { return .functionKeys }
    return .other
  }
}
