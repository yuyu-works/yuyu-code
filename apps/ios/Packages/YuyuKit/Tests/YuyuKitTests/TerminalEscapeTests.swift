import Testing
import YuyuKit

@MainActor @Suite struct TerminalEscapeTests {
  @MainActor private final class Input {
    var marked: String?
    var sent: [[UInt8]] = []

    func escape() {
      TerminalEscape.press(
        hasMarkedText: marked != nil,
        setMarkedText: { text, _ in
          #expect(self.marked != nil)
          self.marked = text
        },
        send: { self.sent.append($0) })
    }
  }

  @Test(arguments: ["nihao", "你hao"])
  func escapeCancelsCompositionBeforeSending(_ word: String) {
    let input = Input()
    input.marked = word
    input.escape()
    #expect(input.marked == nil)
    #expect(input.sent.isEmpty)

    input.escape()
    #expect(input.sent == [[0x1b]])
  }

  @Test func escapeUsesOnlyTheCurrentTerminal() {
    let first = Input()
    first.marked = "ni"
    let second = Input()
    second.escape()
    #expect(second.sent == [[0x1b]])
    #expect(first.marked == "ni")
    #expect(first.sent.isEmpty)
  }
}
