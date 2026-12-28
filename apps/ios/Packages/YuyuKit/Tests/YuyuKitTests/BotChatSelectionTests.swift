import Testing

@testable import YuyuKit

@MainActor @Suite struct BotChatSelectionTests {
  @Test func aDetailPickInvalidatesOnlyTheCreatingWindow() {
    let first = BotChatSelection()
    let second = BotChatSelection()
    let opening = first.capture()
    let other = second.capture()
    #expect(opening())
    first.picked()
    #expect(!opening())
    #expect(other())

    let next = first.capture()
    first.picked()
    #expect(!opening())
    #expect(!next())
    let current = first.capture()
    #expect(current())
    #expect(other())
  }

  @Test func theRequestCannotKeepItsWindowAlive() {
    var window: BotChatSelection? = BotChatSelection()
    let opening = window?.capture()
    window = nil
    #expect(opening?() == false)
  }
}
