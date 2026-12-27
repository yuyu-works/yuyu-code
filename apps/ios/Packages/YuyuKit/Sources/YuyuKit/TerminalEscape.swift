import Foundation

/// The terminal key bar's standalone Escape key.
@MainActor
public enum TerminalEscape {
  public static func press(
    hasMarkedText: Bool, setMarkedText: (String?, NSRange) -> Void, send: ([UInt8]) -> Void
  ) {
    guard hasMarkedText else { return send([0x1b]) }
    // SwiftTerm commits the word on unmarkText(). Replacing the mark with nil discards it.
    setMarkedText(nil, NSRange(location: 0, length: 0))
  }
}
