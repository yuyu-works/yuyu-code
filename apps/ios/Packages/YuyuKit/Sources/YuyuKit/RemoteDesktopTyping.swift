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
