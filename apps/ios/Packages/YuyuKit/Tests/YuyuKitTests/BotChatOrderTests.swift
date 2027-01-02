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

  @Test func firstDragKeepsScreenOrderWhenPeersShiftedTimestamps() throws {
    // Screen order (kept by HomePreview): main, A, B, C, D.
    // B received a newer message than A, so latest activity order puts B before A.
    let latest = [
      Chat(id: "main", createdAt: 1, at: 1),
      Chat(id: "B", createdAt: 3, at: 900),
      Chat(id: "A", createdAt: 2, at: 500),
      Chat(id: "C", createdAt: 4, at: 300),
      Chat(id: "D", createdAt: 5, at: 100),
    ]
    let screenOrder = ["main", "A", "B", "C", "D"]
    // Drag D directly after A -> final visible order [main, A, D, B, C].
    let listed = BotChatOrdering.baseChatsForMove(
      latest: latest,
      screenOrder: screenOrder,
      mainId: "main",
      before: nil,
      id: \.id,
      createdAt: \.createdAt,
      activityAt: \.at
    )
    let anchors = try #require(
      HomeReorder.resolveDropAnchors(
        finalOrder: ["main", "A", "D", "B", "C"], moved: "D", latestIds: listed.map(\.id)))
    let dropTarget = BotChatOrdering.targetForDrop(
      listed: listed, mainId: "main", moved: "D", prev: anchors.prev, next: anchors.next, chatId: \.id)
    let target = try #require(dropTarget)
    let moved = BotChatOrdering.move(
      listed: listed, id: "D", target: target, before: nil, chatId: \.id, createdAt: \.createdAt)
    let updated = try #require(moved)
    #expect(updated.ids == ["main", "A", "D", "B", "C"])
  }

  @Test func accountChangeOnlyClearsWhenSwitchingToAnotherAccount() {
    // Cold start or first sign-in keeps saved orders.
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: nil, next: "acc-1"))
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: nil, next: nil))
    var remembered = BotChatOrdering.rememberedAccountId(previous: nil, next: "acc-1")
    #expect(remembered == "acc-1")

    // Signing out or session expiry keeps orders AND remembers the previous account.
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: nil))
    remembered = BotChatOrdering.rememberedAccountId(previous: remembered, next: nil)
    #expect(remembered == "acc-1")

    // Signing back into the same account preserves orders.
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: "acc-1"))
    remembered = BotChatOrdering.rememberedAccountId(previous: remembered, next: "acc-1")
    #expect(remembered == "acc-1")

    // Signing out and then signing into a DIFFERENT account clears orders and updates memory.
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: nil))
    remembered = BotChatOrdering.rememberedAccountId(previous: remembered, next: nil)
    #expect(BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: "acc-2"))
    remembered = BotChatOrdering.rememberedAccountId(previous: remembered, next: "acc-2")
    #expect(remembered == "acc-2")

    // Direct switch from acc-2 to acc-3 clears orders.
    #expect(BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: "acc-3"))
  }

  @Test func seededInitialAccountOnUpgradeAllowsFirstSwitchAfterSignOutToClear() {
    // Upgrading while already signed into acc-1 starts with no saved lastAccountId.
    // Seeding with initialAccountId ("acc-1") at followAccount launch must keep existing orders
    // while recording "acc-1" so a later sign-out + sign-in as "acc-2" clears them.
    var remembered: String? = nil
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: "acc-1"))
    remembered = BotChatOrdering.rememberedAccountId(previous: remembered, next: "acc-1")
    #expect(remembered == "acc-1")

    // Sign out preserves orders and keeps "acc-1" remembered.
    #expect(!BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: nil))
    remembered = BotChatOrdering.rememberedAccountId(previous: remembered, next: nil)
    #expect(remembered == "acc-1")

    // Signing in as "acc-2" now clears.
    #expect(BotChatOrdering.shouldClearForAccountChange(lastSignedIn: remembered, next: "acc-2"))
  }
}
