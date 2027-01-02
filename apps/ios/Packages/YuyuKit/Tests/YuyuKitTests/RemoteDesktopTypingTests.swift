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

  @Test(arguments: [true, false])
  func shortcutReleasesInEitherOrder(commandFirst: Bool) {
    var keys = RemoteDesktopHardwareKeys()
    let down = keys.event(
      usage: 6, action: .down, letterOrDigit: "KeyC", modifiers: [.meta], composing: false, canControl: true)
    let up = keys.event(
      usage: 6, action: .up, letterOrDigit: "KeyC", modifiers: commandFirst ? [] : [.meta],
      composing: false, canControl: true)
    let messages = [down, up].compactMap { $0 }.map { RemoteDesktopViewerToHostControl.input($0).json }
    #expect(messages == [
      ["type": "input", "event": ["kind": "key", "code": "KeyC", "action": "down", "modifiers": ["meta"]]],
      ["type": "input", "event": ["kind": "key", "code": "KeyC", "action": "up"]],
    ])
    #expect(keys.releaseAll().isEmpty)
  }

  @Test func inactiveWindowKeepsMarkedTextWithoutSendingInput() {
    let field = Field()
    var scene = RemoteDesktopScene()
    var keys = RemoteDesktopHardwareKeys()
    func update(_ foreground: Bool, visible: Bool = true, unlocked: Bool = true,
      controls: Bool = true, switching: Bool = false) -> Bool {
      _ = scene.setSceneActive(visible, foreground: foreground, started: true, unlocked: unlocked,
        generation: 1, canOpen: false)
      let input = scene.input(unlocked: unlocked, controlsSession: controls, rendered: true, switching: switching)
      if !input.canKeepKeyboard { field.dropLetters() }
      return input.hasControl
    }
    _ = update(true)
    field.type("ni")
    let active = update(false)
    let key = keys.event(usage: 80, action: .down, special: "ArrowLeft", modifiers: [], composing: false,
      canControl: active)
    #expect(!active && key == nil && field.computer.isEmpty)
    #expect(field.markedLetters == "ni" && field.typing.composing == "ni")
    if update(true), field.markedLetters == "ni" { field.choose("你") }
    #expect(field.computer == [.text("你")])
    for change in ["background", "lock", "disconnect", "switch"] {
      _ = update(true)
      field.type("hao")
      _ = update(false, visible: change != "background", unlocked: change != "lock",
        controls: change != "disconnect", switching: change == "switch")
      #expect(field.markedLetters == nil && field.typing.composing.isEmpty)
    }
  }

  @Test func markedAndOrdinaryKeysStayWithTheField() {
    let field = Field()
    var keys = RemoteDesktopHardwareKeys()
    field.type("ni")
    let shortcut = keys.event(
      usage: 6, action: .down, letterOrDigit: "KeyC", modifiers: [.meta],
      composing: field.markedLetters != nil, canControl: true)
    let arrow = keys.event(
      usage: 80, action: .down, special: "ArrowLeft", modifiers: [], composing: true, canControl: true)
    field.dropLetters()
    let late = keys.event(
      usage: 6, action: .up, letterOrDigit: "KeyC", modifiers: [.meta], composing: false, canControl: true)
    let ordinary = keys.event(
      usage: 6, action: .down, letterOrDigit: "KeyC", modifiers: [.shift], composing: false, canControl: true)
    let blocked = keys.event(
      usage: 6, action: .down, letterOrDigit: "KeyC", modifiers: [.meta], composing: false, canControl: false)
    #expect([shortcut, arrow, late, ordinary, blocked].allSatisfy { $0 == nil })
    #expect(keys.releaseAll().isEmpty)
  }

  @Test func leavingDuringAShortcutReleasesEveryHeldKeyOnce() {
    var keys = RemoteDesktopHardwareKeys()
    let down = keys.event(
      usage: 6, action: .down, letterOrDigit: "KeyC", modifiers: [.meta], composing: false, canControl: true)
    let arrow = keys.event(
      usage: 80, action: .down, special: "ArrowLeft", modifiers: [], composing: false, canControl: true)
    #expect(down == .key(code: "KeyC", action: .down, modifiers: [.meta]))
    #expect(arrow == .key(code: "ArrowLeft", action: .down))
    var queue = RemoteDesktopInputQueue()
    for release in keys.releaseAll() { queue.add(release) }
    var sent: [RemoteDesktopInputEvent] = []
    while let next = queue.next(canControl: false) { sent.append(next) }
    #expect(sent.count == 2)
    #expect(sent.contains(.key(code: "KeyC", action: .up)))
    #expect(sent.contains(.key(code: "ArrowLeft", action: .up)))
    let late = keys.event(
      usage: 6, action: .up, letterOrDigit: "KeyC", modifiers: [.meta], composing: false, canControl: true)
    #expect(late == nil)
    #expect(keys.releaseAll().isEmpty)
  }

  @Test func successiveShortcutsReleaseTheOriginalCodes() {
    var keys = RemoteDesktopHardwareKeys()
    for (usage, code, modifier) in [(6, "KeyC", RemoteDesktopModifier.meta), (30, "Digit1", .ctrl)] {
      let down = keys.event(
        usage: usage, action: .down, letterOrDigit: code, modifiers: [modifier], composing: false, canControl: true)
      let up = keys.event(usage: usage, action: .up, modifiers: [], composing: true, canControl: false)
      #expect(down == .key(code: code, action: .down, modifiers: [modifier]))
      #expect(up == .key(code: code, action: .up))
    }
    #expect(keys.releaseAll().isEmpty)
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
