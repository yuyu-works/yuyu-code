import Testing
import YuyuKit

@MainActor @Suite struct RemoteDesktopTypingTests {
  /// Does to the word what the app's field does under the system's pinyin keyboard.
  private final class Field: RemoteDesktopTypingField {
    let typing = RemoteDesktopTyping()
    var sticky = RemoteDesktopStickyModifiers()
    private(set) var computer: [RemoteDesktopInputEvent] = []

    init() { typing.field = self }

    private var letters = ""
    private(set) var markedLetters: String?
    private(set) var sent = ""

    func type(_ keys: String) {
      letters += keys
      markedLetters = letters
      typing.composing = letters
    }

    // Editing the field alone leaves the keyboard's copy of the word intact.
    func deleteBackward() {
      markedLetters = markedLetters.map { String($0.dropLast()) }
      typing.composing = markedLetters ?? ""
    }

    func choose(_ text: String) {
      computer.append(.text(text))
      sent += text
      dropLetters()
    }

    func keepLetters() {
      choose(typing.composing)
    }
    func dropLetters() {
      letters = ""
      markedLetters = nil
      typing.composing = ""
    }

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
      field.type("nihao")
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

  @Test func deletingTheLastLetterStartsAFreshWord() {
    let field = Field()
    field.type("n")
    #expect(field.press("Backspace").isEmpty)
    field.type("hao")
    #expect(field.typing.composing == "hao")
    #expect(field.computer.isEmpty)
    field.choose("好")
    #expect(field.computer == [.text("好")])
  }

  @Test func repeatedBackspaceKeepsSentTextAndWaitingModifiers() {
    let field = Field()
    field.choose("前")
    field.type("ni")
    field.sticky.lock(.meta)
    field.sticky.tap(.shift, at: 1)
    for left in ["n", ""] {
      #expect(field.press("Backspace").isEmpty)
      #expect(field.typing.composing == left)
      #expect(field.sent == "前")
      #expect(field.sticky.activeModifiers == [.meta, .shift])
    }
    #expect(field.press("Backspace") == [.key(code: "Backspace", action: .press, modifiers: [.meta, .shift])])
    #expect(field.sticky.activeModifiers == [.meta])
  }

  @Test func backspaceChecksTheFieldOnEveryPress() {
    let field = Field()
    field.type("n")
    field.typing.composing = ""
    #expect(field.press("Backspace").isEmpty)
    field.typing.composing = "n"
    #expect(field.press("Backspace") == [.key(code: "Backspace", action: .press)])
    field.type("ma")
    #expect(field.typing.composing == "ma")
    #expect(field.press("Escape").isEmpty)
    field.type("ni")
    #expect(field.typing.composing == "ni")
  }
}
