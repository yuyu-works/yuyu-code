import Foundation
import Testing
import YuyuKit

@Suite("BotOrder")
struct BotOrderTests {
  @Test func emptyAndSingleListsOrderAndRejectMoves() {
    #expect(BotOrder.parse("") == [])
    #expect(BotOrder.parse("\n\n") == [])
    #expect(BotOrder.ordered([], saved: "") == [])
    #expect(BotOrder.move("h1/a", to: "h1/b", shownIds: [], saved: "") == nil)
    #expect(BotOrder.move(from: 0, to: 1, shownIds: [], saved: "") == nil)
    #expect(BotOrder.shift("h1/a", by: 1, shownIds: [], saved: "") == nil)

    let single = [BotOrder.Entry(id: "h1/a", createdAt: 10)]
    #expect(BotOrder.ordered(single, saved: "") == single)
    #expect(BotOrder.move("h1/a", to: "h1/a", shownIds: ["h1/a"], saved: "") == nil)
    #expect(BotOrder.move(from: 0, to: 0, shownIds: ["h1/a"], saved: "") == nil)
    #expect(BotOrder.shift("h1/a", by: -1, shownIds: ["h1/a"], saved: "") == nil)
    #expect(BotOrder.shift("h1/a", by: 1, shownIds: ["h1/a"], saved: "") == nil)
  }

  @Test func defaultOrderingSortsByCreatedAtThenIdAndRespectsSavedRanks() {
    let entries = [
      BotOrder.Entry(id: "h1/c", createdAt: 300),
      BotOrder.Entry(id: "h1/b", createdAt: 100),
      BotOrder.Entry(id: "h1/a", createdAt: 100),
      BotOrder.Entry(id: "h1/d", createdAt: 200),
    ]

    let defaultOrdered = BotOrder.ordered(entries, saved: "")
    #expect(defaultOrdered.map(\.id) == ["h1/a", "h1/b", "h1/d", "h1/c"])

    // Saved items lead in their persisted order; new unsaved items trail in default order.
    let saved = "h1/c\nh1/missing\nh1/d\nh1/c"
    let persistedOrdered = BotOrder.ordered(entries, saved: saved)
    #expect(persistedOrdered.map(\.id) == ["h1/c", "h1/d", "h1/a", "h1/b"])
  }

  @Test func moveFirstToLastLastToFirstAndMiddleSwapsPersistCleanly() {
    let entries = [
      BotOrder.Entry(id: "h1/a", createdAt: 1),
      BotOrder.Entry(id: "h1/b", createdAt: 2),
      BotOrder.Entry(id: "h1/c", createdAt: 3),
      BotOrder.Entry(id: "h1/d", createdAt: 4),
    ]
    let initial = entries.map(\.id)

    // First -> Last: [a, b, c, d] -> [b, c, d, a]
    let firstToLast = BotOrder.move("h1/a", to: "h1/d", shownIds: initial, saved: "")
    #expect(firstToLast == "h1/b\nh1/c\nh1/d\nh1/a")
    #expect(BotOrder.ordered(entries, saved: firstToLast!).map(\.id) == ["h1/b", "h1/c", "h1/d", "h1/a"])

    // Last -> First: [b, c, d, a] -> [a, b, c, d]
    let lastToFirst = BotOrder.move(
      from: 3,
      to: 0,
      shownIds: ["h1/b", "h1/c", "h1/d", "h1/a"],
      saved: firstToLast!
    )
    #expect(lastToFirst == "h1/a\nh1/b\nh1/c\nh1/d")
    #expect(BotOrder.ordered(entries, saved: lastToFirst!).map(\.id) == ["h1/a", "h1/b", "h1/c", "h1/d"])

    // Middle forward swap: b -> c gives [a, c, b, d]
    let middleForward = BotOrder.move(
      from: 1,
      to: 2,
      shownIds: ["h1/a", "h1/b", "h1/c", "h1/d"],
      saved: lastToFirst!
    )
    #expect(middleForward == "h1/a\nh1/c\nh1/b\nh1/d")
    #expect(BotOrder.ordered(entries, saved: middleForward!).map(\.id) == ["h1/a", "h1/c", "h1/b", "h1/d"])

    // Middle backward swap: b (index 2) -> c (index 1) restores [a, b, c, d]
    let middleBackward = BotOrder.move(
      "h1/b",
      to: "h1/c",
      shownIds: ["h1/a", "h1/c", "h1/b", "h1/d"],
      saved: middleForward!
    )
    #expect(middleBackward == "h1/a\nh1/b\nh1/c\nh1/d")
    #expect(BotOrder.ordered(entries, saved: middleBackward!).map(\.id) == ["h1/a", "h1/b", "h1/c", "h1/d"])
  }

  @Test func filteredComputerReorderPreservesHiddenComputerSlots() {
    let saved = "h1/a\nh2/x\nh1/b\nh2/y\nh1/c"
    let shownHost1 = ["h1/a", "h1/b", "h1/c"]

    // Move h1/c to the front while viewing only Host 1.
    let updated = BotOrder.move("h1/c", to: "h1/a", shownIds: shownHost1, saved: saved)
    #expect(updated == "h1/c\nh2/x\nh1/a\nh2/y\nh1/b")

    // Re-viewing All computers keeps Host 2's Bots in their exact slots.
    let allEntries = [
      BotOrder.Entry(id: "h1/a", createdAt: 1),
      BotOrder.Entry(id: "h1/b", createdAt: 2),
      BotOrder.Entry(id: "h1/c", createdAt: 3),
      BotOrder.Entry(id: "h2/x", createdAt: 4),
      BotOrder.Entry(id: "h2/y", createdAt: 5),
    ]
    #expect(
      BotOrder.ordered(allEntries, saved: updated!).map(\.id)
        == ["h1/c", "h2/x", "h1/a", "h2/y", "h1/b"]
    )
  }

  @Test func moveDeduplicatesCorruptedSavedOrderAndAppendsUnsavedBots() {
    // Saved has duplicates, blank lines, and is missing newly created h1/c.
    let corruptedSaved = "\nh1/a\n\nh1/b\nh1/a\nh2/z\n"
    let shown = ["h1/a", "h1/b", "h1/c"]

    let updated = BotOrder.move("h1/c", to: "h1/a", shownIds: shown, saved: corruptedSaved)
    #expect(updated == "h1/c\nh1/a\nh2/z\nh1/b")
    #expect(BotOrder.parse(updated!) == ["h1/c", "h1/a", "h2/z", "h1/b"])
  }

  @Test func shiftSupportsVoiceOverLeftAndRightMovesWithBoundaryGuards() {
    let shown = ["h1/a", "h1/b", "h1/c"]
    let saved = "h1/a\nh2/x\nh1/b\nh1/c"

    // Boundary guards and invalid inputs.
    #expect(BotOrder.shift("h1/a", by: -1, shownIds: shown, saved: saved) == nil)
    #expect(BotOrder.shift("h1/c", by: 1, shownIds: shown, saved: saved) == nil)
    #expect(BotOrder.shift("h1/b", by: 0, shownIds: shown, saved: saved) == nil)
    #expect(BotOrder.shift("h1/missing", by: 1, shownIds: shown, saved: saved) == nil)

    // Move h1/b left -> [h1/b, h1/a, h1/c] with h2/x preserved at index 1.
    let movedLeft = BotOrder.shift("h1/b", by: -1, shownIds: shown, saved: saved)
    #expect(movedLeft == "h1/b\nh2/x\nh1/a\nh1/c")

    // Move h1/a right -> [h1/b, h1/c, h1/a] with h2/x still preserved at index 1.
    let movedRight = BotOrder.shift("h1/a", by: 1, shownIds: ["h1/b", "h1/a", "h1/c"], saved: movedLeft!)
    #expect(movedRight == "h1/b\nh2/x\nh1/c\nh1/a")
  }

  @Test func aComputersOwnOrderFillsTheSlotsItsBotsHold() {
    let entries = [
      BotOrder.Entry(id: "h1/a", createdAt: 1),
      BotOrder.Entry(id: "h2/x", createdAt: 2),
      BotOrder.Entry(id: "h1/b", createdAt: 3),
      BotOrder.Entry(id: "h2/y", createdAt: 4),
      BotOrder.Entry(id: "h1/new", createdAt: 5),
    ]
    func shown(_ saved: String, _ kept: [String: [String]]) -> [String] {
      BotOrder.ordered(
        entries, id: \.id, createdAt: \.createdAt, saved: saved,
        hostId: { String($0.id.prefix(2)) }, kept: kept
      ).map(\.id)
    }

    // A Bot the computer's order does not name comes last among its own.
    #expect(shown("", ["h1": ["h1/b", "h1/gone", "h1/a"]]) == ["h1/b", "h2/x", "h1/a", "h2/y", "h1/new"])
    // How the computers' Bots mix stays this device's, whatever it saved of their own order.
    let saved = "h2/y\nh1/a\nh1/b\nh1/new\nh2/x"
    #expect(
      shown(saved, ["h1": ["h1/new", "h1/b", "h1/a"], "h2": ["h2/x", "h2/y"]])
        == ["h2/x", "h1/new", "h1/b", "h1/a", "h2/y"])
    // Until a computer has an order, this device's own stands.
    #expect(shown(saved, ["h1": []]) == ["h2/y", "h1/a", "h1/b", "h1/new", "h2/x"])
  }

  @Test func hostCacheFollowsTheOrderTheHostKeeps() throws {
    func list(_ json: String) throws -> BotList {
      try JSONDecoder().decode(BotList.self, from: Data(json.utf8))
    }
    var cache = HostCache()
    // Unset and from before the host kept one are apart.
    cache.load(bots: try list(#"{"bots":[],"requests":[]}"#))
    #expect(cache.botOrder == nil)
    cache.load(bots: try list(#"{"bots":[],"requests":[],"order":[]}"#))
    #expect(cache.botOrder == [])
    cache.load(bots: try list(#"{"bots":[],"requests":[],"order":["bot-b","bot-a"]}"#))
    #expect(cache.botOrder == ["bot-b", "bot-a"])

    let event = #"{"type":"bot.orderChanged","order":["bot-a","bot-b"]}"#
    cache.apply(try HostEvent(json: try JSONValue(parsing: Data(event.utf8))))
    #expect(cache.botOrder == ["bot-a", "bot-b"])

    let saved = try JSONEncoder().encode(cache.cached(at: Date(timeIntervalSince1970: 1000)))
    var restored = HostCache()
    restored.load(try JSONDecoder().decode(CachedLists.self, from: saved))
    #expect(restored.botOrder == ["bot-a", "bot-b"])
  }

  @Test func invalidIndexAndUnknownIdMovesReturnNil() {
    let shown = ["h1/a", "h1/b", "h1/c"]
    #expect(BotOrder.move(from: -1, to: 1, shownIds: shown, saved: "") == nil)
    #expect(BotOrder.move(from: 0, to: 3, shownIds: shown, saved: "") == nil)
    #expect(BotOrder.move(from: 1, to: 1, shownIds: shown, saved: "") == nil)
    #expect(BotOrder.move("h1/a", to: "h1/unknown", shownIds: shown, saved: "") == nil)
    #expect(BotOrder.move("h1/unknown", to: "h1/a", shownIds: shown, saved: "") == nil)
    #expect(BotOrder.serialize(["h1/a", "", "h1/b", "h1/a"]) == "h1/a\nh1/b")
  }
}
