import Foundation
import Testing
import YuyuKit

@Suite struct BotChatOrderTests {
  private struct Fixture: Decodable {
    let order: [OrderCase]
    let move: [MoveCase]
  }

  private struct Chat: Decodable {
    let id: String
    let createdAt: Double
    let at: Double
  }

  private struct OrderCase: Decodable {
    let name: String
    let chats: [Chat]
    let main: String?
    let order: BotChatOrder?
    let want: [String]
  }

  private struct MoveCase: Decodable {
    let name: String
    let listed: [Chat]
    let id: String
    let target: String
    let before: BotChatOrder?
    let want: BotChatOrder?
  }

  private func loadFixture() throws -> Fixture {
    let url = try #require(
      Bundle.module.url(forResource: "bot-chat-order-cases", withExtension: "json", subdirectory: "Resources"))
    return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
  }

  @Test(arguments: 0..<8)
  func orderCases(_ index: Int) throws {
    let fixture = try loadFixture()
    try #require(fixture.order.count == 8)
    let example = fixture.order[index]
    let got = BotChatOrdering.order(
      example.chats,
      mainId: example.main,
      order: example.order,
      id: \.id,
      createdAt: \.createdAt,
      activityAt: \.at
    ).map(\.id)
    #expect(got == example.want, "\(example.name)")
  }

  @Test(arguments: 0..<5)
  func moveCases(_ index: Int) throws {
    let fixture = try loadFixture()
    try #require(fixture.move.count == 5)
    let example = fixture.move[index]
    let got = BotChatOrdering.move(
      listed: example.listed,
      id: example.id,
      target: example.target,
      before: example.before,
      chatId: \.id,
      createdAt: \.createdAt
    )
    #expect(got == example.want, "\(example.name)")
  }

  @Test func mainChatCannotMoveOrBePassed() {
    let chats = [
      Chat(id: "main", createdAt: 1, at: 1),
      Chat(id: "a", createdAt: 2, at: 50),
      Chat(id: "b", createdAt: 3, at: 90),
      Chat(id: "c", createdAt: 4, at: 70),
    ]
    #expect(
      BotChatOrdering.targetForDrop(listed: chats, mainId: "main", moved: "main", prev: "a", next: "b", chatId: \.id)
        == nil)
    #expect(
      BotChatOrdering.targetForDrop(listed: chats, mainId: "main", moved: "b", prev: nil, next: "main", chatId: \.id)
        == nil)
    #expect(
      BotChatOrdering.targetForDrop(listed: chats, mainId: "main", moved: "c", prev: "main", next: "a", chatId: \.id)
        == "a")
    #expect(
      BotChatOrdering.targetForDrop(listed: chats, mainId: "main", moved: "a", prev: "c", next: nil, chatId: \.id)
        == "c")
  }

  @Test func pruneDropsRemovedBotsOnly() {
    let orders = [
      "h1/b1": BotChatOrder(ids: ["main", "a"], newest: 2),
      "h1/b2": BotChatOrder(ids: ["main", "b"], newest: 3),
      "h2/b1": BotChatOrder(ids: ["main", "c"], newest: 4),
    ]
    let kept = BotChatOrdering.prune(orders) { $0.hasPrefix("h1/") }
    #expect(Array(kept.keys) == ["h2/b1"])
  }
}
