import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotChatPagesTests {
  private struct Channel: HostChannel {
    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      #expect(method == "bots.chats")
      #expect(params["botId"] == "b")
      #expect(params["limit"]?.intValue == 50)
      #expect(params["before"]?["at"]?.numberValue == 2)
      let archived = try #require(params["archived"]?.boolValue as Bool?)
      let prefix = archived ? "a" : "o"
      #expect(params["before"]?["id"]?.stringValue == prefix + "2")
      return [
        "chats": [
          [
            "id": .string(prefix + "1"), "sessionId": .string("s" + prefix + "1"),
            "title": "Needle", "updatedAt": 1, "archived": .bool(archived),
          ]
        ],
        "before": .null,
      ]
    }

    func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
  }

  private func window() throws -> BotView {
    let rows = (2...51).map { chat("o", $0) } + (2...21).map { chat("a", $0) }
    var bot = BotView(id: "b", name: "Bot", handle: "bot", defaultChatId: "o51", chats: rows)
    bot.chatPage = try JSONValue.object([
      "open": ["total": 51, "before": ["at": 2, "id": "o2"]],
      "archived": ["total": 21, "before": ["at": 2, "id": "a2"]],
      "removed": [],
    ]).decode()
    return try JSONDecoder().decode(BotView.self, from: JSONEncoder().encode(bot))
  }

  private func chat(_ prefix: String, _ i: Int) -> BotChat {
    BotChat(id: prefix + String(i), kind: .user, archived: prefix == "a", updatedAt: Double(i))
  }

  @Test func loadsBothListsWithoutChangingTheHomeLimit() async throws {
    var cache = HostCache()
    let bot = try window()
    cache.apply(.botChanged(bot))
    #expect(bot.openChatCount == 51)
    #expect(bot.archivedChatCount == 21)
    let list = BotChatList(bot) { _ in nil }
    #expect(list.home.count == 5)
    #expect(list.hiddenRunningCount == 0)
    let client = HostClient(channel: Channel())
    for archived in [false, true] {
      let before = try #require(bot.chatCursor(archived: archived))
      let askedAt = cache.botChatsTaken
      let result = try await client.botChats(bot.id, archived: archived, before: before)
      let applied = cache.appendBotChats(result, to: bot.id, archived: archived, before: before, askedAt: askedAt)
      #expect(applied)
      #expect(cache.bots["b"]?.chatCursor(archived: archived) == nil)
    }
    let full = try #require(cache.bots["b"])
    #expect(full.allChats.count == 72)
    #expect(Set(full.allChats.filter { $0.title == "Needle" }.map(\.id)) == ["a1", "o1"])
    #expect(BotChatList(full) { _ in nil }.home == list.home)
    cache.apply(.botChanged(bot))
    #expect(cache.bots["b"] == full)
    cache.markBotChat("o1", of: "b", archived: true)
    #expect(cache.bots["b"]?.chat(id: "o1")?.archived == true)
    cache.settleBotChat("o1", of: "b", archived: true, answer: nil)
    #expect(cache.bots["b"] == full)
  }

  @Test func oldHostsAndRetainedRowsNeedNoRequest() throws {
    var bot = try window()
    bot.chatPage = nil
    let legacy = try JSONDecoder().decode(BotView.self, from: JSONEncoder().encode(bot))
    #expect(legacy.openChatCount == 50)
    #expect(legacy.archivedChatCount == 20)
    #expect(legacy.chatCursor(archived: false) == nil)
    #expect(legacy.chatCursor(archived: true) == nil)
    bot = try window()
    bot.chats?.append(chat("o", 1))
    #expect(bot.chatCursor(archived: false) == nil)
    #expect(bot.chatCursor(archived: true) != nil)
  }

  @Test func rejectsChangedWindowsAndNonAdvancingPages() throws {
    var bot = try window()
    var cache = HostCache()
    cache.apply(.botChanged(bot))
    let askedAt = cache.botChatsTaken
    let cursor = try #require(bot.chatCursor(archived: false))
    let page = BotChatsResult(chats: [chat("o", 1)], before: nil)
    for invalid in [
      BotChatsResult(chats: page.chats, before: cursor),
      BotChatsResult(chats: [chat("o", 9)], before: nil),
      BotChatsResult(chats: [chat("a", 1)], before: nil),
      BotChatsResult(chats: [], before: nil),
    ] {
      let accepted = cache.appendBotChats(invalid, to: "b", archived: false, before: cursor, askedAt: askedAt)
      #expect(!accepted)
      #expect(cache.bots["b"] == bot)
    }
    bot.chatPage?.removed = ["o1"]
    bot.chatPage?.open.total = 50
    bot.chatPage?.open.before = nil
    cache.apply(.botChanged(bot))
    let accepted = cache.appendBotChats(page, to: "b", archived: false, before: cursor, askedAt: askedAt)
    #expect(!accepted)
    #expect(cache.bots["b"]?.chat(id: "o1") == nil)
  }

  @Test func mergesOverlapAndHonorsRemovalsAndNewIncarnations() throws {
    var bot = try window()
    bot.chatPage?.open.total = 52
    bot.chats?.append(chat("o", 1))
    var cache = HostCache()
    cache.apply(.botChanged(bot))
    let old = chat("o", 0)
    let cursor = try #require(bot.chatCursor(archived: false))
    let page = BotChatsResult(chats: [chat("o", 1), old, old], before: nil)
    let at = cache.botChatsTaken
    let applied = cache.appendBotChats(page, to: "b", archived: false, before: cursor, askedAt: at)
    #expect(applied)
    #expect(cache.bots["b"]?.allChats.count == 72)
    let loaded = cache
    bot.chatPage?.removed = ["o0"]
    bot.chatPage?.open.total = 51
    cache.apply(.botChanged(bot))
    #expect(cache.bots["b"]?.chat(id: "o0") == nil)
    cache = loaded
    bot = try window()
    bot.createdAt = 900
    cache.apply(.botChanged(bot))
    #expect(cache.bots["b"] == bot)
    #expect(cache.bots["b"]?.chat(id: "o0") == nil)
  }
  @Test func aPageDoesNotAcknowledgeAnAnswerOrResurrectAnOlderList() throws {
    let original = try window()
    var cache = HostCache()
    cache.apply(.botChanged(original))
    let asked = cache.botChatsTaken
    var renamed = original
    renamed.chats?[0].title = "Changed"
    renamed.updatedAt = 80
    cache.applyBotAnswer(renamed)
    let page = BotChatsResult(chats: [chat("o", 1)], before: nil)
    let cursor = try #require(original.chatCursor(archived: false))
    let stale = cache.appendBotChats(page, to: "b", archived: false, before: cursor, askedAt: asked)
    #expect(!stale)
    let current = cache.botChatsTaken
    let accepted = cache.appendBotChats(page, to: "b", archived: false, before: cursor, askedAt: current)
    #expect(accepted)
    cache.applyBotSnapshot(original, askedAt: asked)
    cache.apply(.botChanged(original))
    #expect(cache.bots["b"]?.chats?.first?.title == "Changed")
    #expect(cache.bots["b"]?.chat(id: "o1") != nil)
    cache.reconnected()
    cache.apply(.botChanged(original))
    #expect(cache.bots["b"] == original)
  }

  @Test func sameTimeUsesDescendingIdsAndADisjointWindowRestarts() throws {
    var bot = try window()
    bot.chatPage?.open.total = 103
    var cache = HostCache()
    cache.apply(.botChanged(bot))
    var older = chat("o", 1)
    older.updatedAt = 2
    let end = BotChatPage.Cursor(at: 2, id: "o1")
    let before = try #require(bot.chatCursor(archived: false))
    let asked = cache.botChatsTaken
    let applied = cache.appendBotChats(
      BotChatsResult(chats: [older], before: end), to: "b", archived: false, before: before, askedAt: asked)
    #expect(applied)
    cache.apply(.botChanged(bot))
    #expect(cache.bots["b"]?.chatCursor(archived: false) == end)
    let fresh = BotChatPage.Cursor(at: 54, id: "o54")
    bot.chats = (54...103).map { chat("o", $0) } + (2...21).map { chat("a", $0) }
    bot.chatPage?.open.before = fresh
    bot.defaultChatId = "o103"
    cache.apply(.botChanged(bot))
    #expect(cache.bots["b"]?.chatCursor(archived: false) == fresh)
  }

  @MainActor private final class LoaderState {
    var cache = HostCache()
    var calls = 0
  }

  @MainActor @Test func retriesWhenBotChangesDuringAPageLoadAndCapsAtTenRequests() async throws {
    let state = LoaderState()
    let initial = try window()
    state.cache.apply(.botChanged(initial))
    var shifted = initial
    shifted.chats = (3...52).map { chat("o", $0) } + (2...21).map { chat("a", $0) }
    shifted.defaultChatId = "o52"
    shifted.updatedAt = 200
    shifted.chatPage?.open.total = 52
    shifted.chatPage?.open.before = BotChatPage.Cursor(at: 3, id: "o3")

    try await BotChatPageLoader.load(
      archived: false,
      liveBot: { state.cache.bots["b"] },
      taken: { state.cache.botChatsTaken },
      fetch: { _, before in
        state.calls += 1
        if state.calls == 1 {
          // Host pushes a newer Bot state while page 1 is in flight.
          state.cache.apply(.botChanged(shifted))
          return BotChatsResult(chats: [chat("o", 1)], before: nil)
        }
        // The rows already loaded reach o2, so the new window keeps it and asks from there.
        #expect(before == BotChatPage.Cursor(at: 2, id: "o2"))
        return BotChatsResult(chats: [chat("o", 1)], before: nil)
      },
      append: { result, botId, before, askedAt in
        state.cache.appendBotChats(result, to: botId, archived: false, before: before, askedAt: askedAt)
      }
    )

    #expect(state.calls == 2)
    let loaded = try #require(state.cache.bots["b"])
    #expect(loaded.openChatCount == 52)
    #expect(loaded.chatCursor(archived: false) == nil)
    #expect(loaded.chat(id: "o1") != nil)
    #expect(loaded.chat(id: "o2") != nil)

    // A continuously changing Bot stops at the 10-request cap without throwing.
    let moving = LoaderState()
    moving.cache.apply(.botChanged(initial))
    try await BotChatPageLoader.load(
      archived: false,
      liveBot: { moving.cache.bots["b"] },
      taken: { moving.cache.botChatsTaken },
      fetch: { _, _ in
        moving.calls += 1
        var next = initial
        next.updatedAt = Double(100 + moving.calls)
        moving.cache.apply(.botChanged(next))
        return BotChatsResult(chats: [chat("o", 1)], before: nil)
      },
      append: { result, botId, before, askedAt in
        moving.cache.appendBotChats(result, to: botId, archived: false, before: before, askedAt: askedAt)
      }
    )
    #expect(moving.calls == BotChatPageLoader.maxPages)
  }

  @MainActor @Test func throwsWhenAPageIsRejectedWithoutAnyBotChange() async throws {
    let state = LoaderState()
    let initial = try window()
    state.cache.apply(.botChanged(initial))

    do {
      try await BotChatPageLoader.load(
        archived: false,
        liveBot: { state.cache.bots["b"] },
        taken: { state.cache.botChatsTaken },
        fetch: { _, _ in
          state.calls += 1
          return BotChatsResult(chats: [], before: nil)
        },
        append: { result, botId, before, askedAt in
          state.cache.appendBotChats(result, to: botId, archived: false, before: before, askedAt: askedAt)
        }
      )
      Issue.record("Expected corrupt page error when botChatsTaken did not change")
    } catch let error as CocoaError {
      #expect(error.code == .coderReadCorrupt)
    }
    #expect(state.calls == 1)
  }
}
