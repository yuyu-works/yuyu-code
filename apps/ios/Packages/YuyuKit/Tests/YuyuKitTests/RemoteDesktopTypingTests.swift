import Testing
import YuyuKit

@MainActor @Suite struct RemoteDesktopTypingTests {
  /// Does to the word what the app's field does under the system's pinyin keyboard.
  private final class Field: RemoteDesktopTypingField {
    let typing = RemoteDesktopTyping()
    var sticky = RemoteDesktopStickyModifiers()
    private(set) var computer: [RemoteDesktopInputEvent] = []

    init() { typing.field = self }

    func deleteBackward() { typing.composing.removeLast() }
    func keepLetters() {
      computer.append(.text(typing.composing))
      typing.composing = ""
    }
    func dropLetters() { typing.composing = "" }

    /// Taps a key of the row, and says what the computer got of it.
    func press(_ code: String) -> [RemoteDesktopInputEvent] {
      computer = []
      typing.press(code) {
        computer.append(.key(code: code, action: .press, modifiers: sticky.consumeForInput()))
      }
      return computer
    }
  }

  @Test func aWordNotOnScreenYetKeepsBackspaceReturnAndEscapeFromTheComputer() {
    for (code, left, sent) in [
      ("Backspace", "niha", []), ("Enter", "", [.text("nihao")]), ("Escape", "", []),
    ] as [(String, String, [RemoteDesktopInputEvent])] {
      let field = Field()
      field.typing.composing = "nihao"
      field.sticky.tap(.meta, at: 1)
      #expect(field.press(code) == sent)
      #expect(field.typing.composing == left)
      // The key was not the computer's, so what waits for one still does.
      #expect(field.sticky.activeModifiers == [.meta])
    }
  }

  @Test func withoutSuchAWordTheKeysReachTheComputerWithTheirModifiers() {
    let field = Field()
    for code in ["Backspace", "Enter", "Escape"] {
      #expect(field.press(code) == [.key(code: code, action: .press)])
      field.sticky.tap(.meta, at: 1)
      #expect(field.press(code) == [.key(code: code, action: .press, modifiers: [.meta])])
      #expect(!field.sticky.hasActiveModifiers)
    }
  }
}
