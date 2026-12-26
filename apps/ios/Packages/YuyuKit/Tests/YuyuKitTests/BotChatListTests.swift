import Testing
import YuyuKit

@Suite struct BotChatListTests {
  private func bot(_ count: Int) -> BotView {
    let chats = (1...count).map { i in
      BotChat(id: "\(i)", kind: i == 1 ? .main : .user, sessionId: "s\(i)", updatedAt: Double(i))
    }
    return BotView(id: "b", name: "Bot", handle: "bot", defaultChatId: "1", chats: chats)
  }

  private func session(_ id: String, _ status: SessionStatus, unread: Bool = false, at: Double = 0) throws
    -> SessionSummary
  {
    try JSONValue.object([
      "id": .string(id), "agentId": .string("agent"), "projectPath": .string("/repo"), "scratch": .bool(false),
      "status": .string(status.rawValue), "attention": .string(unread ? "unread" : "none"), "permissionCount": .int(0),
      "createdAt": .double(0), "updatedAt": .double(at), "origin": .string("bot_main"), "missing": .bool(false),
    ]).decode()
  }

  @Test(arguments: [3, 5]) func shortListsShowEveryChat(count: Int) {
    let list = BotChatList(bot(count)) { _ in nil }
    #expect(list.home.count == count)
    #expect(list.home == list.chats)
    #expect(list.menu(current: "2") == list.chats)
    #expect(list.chats.first?.id == "1")
  }

  @Test func prioritizesWaitingThenRunningThenUnreadAndReplacesOnlyTheLastMenuEntry() throws {
    let sessions = try [
      "s2": session("s2", .starting),
      "s3": session("s3", .awaitingPermission),
      "s4": session("s4", .ready, unread: true),
    ]
    let list = BotChatList(bot(18)) { sessions[$0] }
    #expect(list.chats.count == 18)
    #expect(list.home.map(\.id) == ["1", "3", "2", "4", "18"])
    #expect(list.menu(current: "5").map(\.id) == ["1", "3", "2", "4", "5"])
    #expect(list.menu(current: "4") == list.home)
    #expect(list.menu(current: "missing") == list.home)
  }

  @Test func homeKeepsAllRunningChatsInHostOrderAsTheyUpdate() throws {
    let ids = (2...7).map { "s\($0)" }
    var sessions = try Dictionary(
      uniqueKeysWithValues: ids.enumerated().map { i, id in
        (id, try session(id, .running, at: Double(i)))
      })
    let before = BotChatList(bot(18)) { sessions[$0] }
    sessions["s6"]?.updatedAt = 100
    let after = BotChatList(bot(18)) { sessions[$0] }
    #expect(before.home.map(\.id) == ["1", "2", "3", "4", "5", "6", "7"])
    #expect(after.home == before.home)
    #expect(after.menu(current: "7").map(\.id) == ["1", "2", "3", "4", "7"])
  }

  @Test func anArchivedMainYieldsToAnOpenPersonalChatEvenWhenAChannelIsNewer() {
    var bot = bot(3)
    bot.chats?[0].archived = true
    bot.chats?[2].kind = .channel
    let list = BotChatList(bot) { _ in nil }
    #expect(list.mainId == "2")
    #expect(list.home.map(\.id) == ["2", "3"])
    bot.chats?[1].archived = true
    let channels = BotChatList(bot) { _ in nil }
    #expect(channels.mainId == nil)
    #expect(channels.home.map(\.id) == ["3"])
    #expect(channels.home.first?.isDefaultCandidate == false)
  }
}
