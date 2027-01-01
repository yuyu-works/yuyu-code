import Observation

/// The field that the phone's keyboard types into.
@MainActor
public protocol RemoteDesktopTypingField: AnyObject {
  var markedLetters: String? { get }
  func deleteBackward()
  /// Ends the word being put together with its letters as they are.
  func keepLetters()
  /// Ends it with nothing typed.
  func dropLetters()
}

/// What the phone's keyboard is in the middle of.
@Observable
@MainActor
public final class RemoteDesktopTyping {
  /// The letters of a word still being put together, as in Chinese, which the computer does not have yet.
  public var composing = ""
  @ObservationIgnored public weak var field: (any RemoteDesktopTypingField)?

  public init() {}

  /// Presses a key of the row above the keyboard. Backspace, Return and Escape are for a word still
  /// being put together, as on the keyboard itself. Any other key, or one without such a word, is
  /// the computer's.
  public func press(_ code: String, send: () -> Void) {
    if code == "Backspace" {
      guard let field, let letters = field.markedLetters, !letters.isEmpty else { return send() }
      // Deleting the last letter in the field alone leaves it in the keyboard's next word.
      if letters.count == 1, letters.first?.isASCII == true {
        field.dropLetters()
      } else {
        field.deleteBackward()
      }
      return
    }
    switch composing.isEmpty ? nil : code {
    case "Enter": field?.keepLetters()
    case "Escape": field?.dropLetters()
    default: send()
    }
  }
}

/// A physical key belongs to the computer only if its down went there. The field gets the rest.
public struct RemoteDesktopHardwareKeys: Sendable {
  /// First-down order, with one entry per physical key even during autorepeat.
  private var held: [(usage: Int, code: String)] = []
  private var pasteUsage: Int?
  private var modifiedVUsage: Int?

  public init() {}

  /// A computer without image sharing keeps the original sequence of physical key events.
  @MainActor public mutating func forwardKeyboardKey(
    usage: Int, action: RemoteDesktopInputEvent.KeyAction, special: String?, letterOrDigit: String?,
    modifiers: [RemoteDesktopModifier], composing: Bool, canControl: Bool, hostIsMacOS: Bool,
    clipboard: RemoteDesktopViewerClipboard, settle: () -> Void, sticky: () -> [RemoteDesktopModifier],
    paste: () -> Void,
    sendKey: (String, RemoteDesktopInputEvent.KeyAction, [RemoteDesktopModifier]) -> Void
  ) -> Bool {
    let mapped = RemoteDesktopModifier.fromKeyboard(modifiers, hostIsMacOS: hostIsMacOS)
    // A repeat must not turn a forwarded combination into a plain paste when Shift goes away.
    if action == .down, modifiedVUsage == usage { return true }
    var combined = mapped
    let primaryOnly = special == nil && letterOrDigit == nil && (mapped.contains(.ctrl) || mapped.contains(.meta))
    let checkShortcut =
      action == .down && (letterOrDigit == "KeyV" || primaryOnly) && pasteUsage != usage
      && !held.contains(where: { $0.usage == usage })
      && canControl && !composing && clipboard.handlesKeyboardPaste
    if checkShortcut {
      // Settle only the completed tap. Another finger may already be down for a new click or slide.
      settle()
      if !primaryOnly {
        for modifier in sticky() where !combined.contains(modifier) { combined.append(modifier) }
      }
    }
    if handlesPaste(
      usage: usage, action: action, letterOrDigit: letterOrDigit, modifiers: combined,
      composing: composing, canControl: checkShortcut && combined == [hostIsMacOS ? .meta : .ctrl], paste: paste)
    {
      return true
    }
    let event = self.event(
      usage: usage, action: action, special: special, letterOrDigit: letterOrDigit,
      modifiers: combined, composing: composing, canControl: canControl)
    guard case .key(let code, let edge, let held, _)? = event else { return false }
    if checkShortcut, code == "KeyV" { modifiedVUsage = usage }
    sendKey(code, edge, held)
    return true
  }

  /// A local paste takes the whole press, including repeats and an up after the modifier went up.
  public mutating func handlesPaste(
    usage: Int, action: RemoteDesktopInputEvent.KeyAction, letterOrDigit: String?,
    modifiers: [RemoteDesktopModifier], composing: Bool, canControl: Bool, paste: () -> Void
  ) -> Bool {
    if pasteUsage == usage {
      if action == .up { pasteUsage = nil }
      return true
    }
    guard action == .down, canControl, !composing, !held.contains(where: { $0.usage == usage }),
      letterOrDigit == "KeyV",
      modifiers == [.meta] || modifiers == [.ctrl]
    else { return false }
    pasteUsage = usage
    paste()
    return true
  }

  public mutating func event(
    usage: Int, action: RemoteDesktopInputEvent.KeyAction, special: String? = nil, letterOrDigit: String? = nil,
    modifiers: [RemoteDesktopModifier], composing: Bool, canControl: Bool
  ) -> RemoteDesktopInputEvent? {
    // The modifier may already be up, or a new composition may have started.
    if action == .up {
      if modifiedVUsage == usage { modifiedVUsage = nil }
      guard let index = held.firstIndex(where: { $0.usage == usage }) else { return nil }
      return .key(code: held.remove(at: index).code, action: .up)
    }
    guard action == .down, !composing, canControl else { return nil }
    let shortcut = modifiers.contains(.meta) || modifiers.contains(.ctrl)
    guard let code = special ?? (shortcut ? letterOrDigit : nil) else { return nil }
    if !held.contains(where: { $0.usage == usage }) { held.append((usage, code)) }
    return .key(code: code, action: .down, modifiers: modifiers)
  }

  public mutating func releaseAll(
    keepingV: Bool = false, cancelled: Set<Int> = [], after finishInput: () -> Void = {}
  ) -> [RemoteDesktopInputEvent] {
    finishInput()
    // The field can get repeats of the same physical V after a local focus change.
    pasteUsage = keepingV ? (pasteUsage ?? modifiedVUsage) : nil
    if let usage = pasteUsage, cancelled.contains(usage) { pasteUsage = nil }
    modifiedVUsage = nil
    defer { held.removeAll() }
    return held.reversed().map { .key(code: $0.code, action: .up) }
  }
}
