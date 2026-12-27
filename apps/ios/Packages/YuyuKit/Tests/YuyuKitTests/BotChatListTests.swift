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

  private func sessions(_ count: Int, _ status: SessionStatus) throws -> [String: SessionSummary] {
    try Dictionary(
      uniqueKeysWithValues: (1...count).map { i in
        let id = "s\(i)"
        return (id, try session(id, status, at: Double(i)))
      })
  }

  @Test(arguments: [3, 5]) func shortListsShowEveryChat(count: Int) {
    let list = BotChatList(bot(count)) { _ in nil }
    #expect(list.home.count == count)
    #expect(list.home == list.chats)
    #expect(list.hiddenRunningCount == 0)
    #expect(list.menu(current: "2") == list.chats)
    #expect(list.chats.first?.id == "1")
  }

  @Test func sixthIdleChatStaysInTheFullList() {
    let list = BotChatList(bot(6)) { _ in nil }
    #expect(list.home.map(\.id) == ["1", "6", "5", "4", "3"])
    #expect(list.chats.map(\.id) == ["1", "6", "5", "4", "3", "2"])
    #expect(list.hiddenRunningCount == 0)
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
    #expect(list.hiddenRunningCount == 0)
    #expect(list.menu(current: "5").map(\.id) == ["1", "3", "2", "4", "5"])
    #expect(list.menu(current: "4") == list.home)
    #expect(list.menu(current: "missing") == list.home)
  }

  @Test func homeKeepsFiveInHostOrderAsRunningChatsUpdate() throws {
    var sessions = try sessions(15, .running)
    let before = BotChatList(bot(18)) { sessions[$0] }
    sessions["s6"]?.updatedAt = 100
    let after = BotChatList(bot(18)) { sessions[$0] }
    #expect(before.home.map(\.id) == ["1", "2", "3", "4", "5"])
    #expect(before.hiddenRunningCount == 10)
    #expect(before.chats.count == 18)
    #expect(before.chats.prefix(15).map(\.id) == (1...15).map { String($0) })
    #expect(after.home == before.home)
    #expect(after.chats == before.chats)
    #expect(after.hiddenRunningCount == 10)
    #expect(after.menu(current: "7").map(\.id) == ["1", "2", "3", "4", "7"])
  }

  @Test func idleMainAndWaitingChatsTakeSlotsBeforeRunningChats() throws {
    let sessions = try [
      "s1": session("s1", .ready),
      "s2": session("s2", .running),
      "s3": session("s3", .awaitingPermission),
      "s4": session("s4", .running),
      "s5": session("s5", .starting),
      "s6": session("s6", .running),
      "s7": session("s7", .awaitingPermission),
    ]
    let list = BotChatList(bot(8)) { sessions[$0] }
    #expect(list.home.map(\.id) == ["1", "3", "7", "2", "4"])
    #expect(list.chats.dropFirst(5).map(\.id) == ["5", "6", "8"])
    #expect(list.hiddenRunningCount == 2)
  }

  @Test func waitingChatsCanFillHomeWithoutCountingAsRunning() throws {
    var waiting = try sessions(7, .awaitingPermission)
    let list = BotChatList(bot(7)) { waiting[$0] }
    #expect(list.home.map(\.id) == ["1", "2", "3", "4", "5"])
    #expect(list.chats.count == 7)
    #expect(list.hiddenRunningCount == 0)
    waiting["s6"]?.status = .running
    let resumed = BotChatList(bot(7)) { waiting[$0] }
    #expect(resumed.home == list.home)
    #expect(resumed.hiddenRunningCount == 1)
  }

  @Test func archivingARunningChatFreesASlotAndRemovesItFromTheMenu() throws {
    var bot = bot(6)
    let running = try sessions(6, .running)
    let before = BotChatList(bot) { running[$0] }
    #expect(before.home.count == 5)
    #expect(before.hiddenRunningCount == 1)
    bot.chats?[1].archived = true
    let after = BotChatList(bot) { running[$0] }
    #expect(after.home.map(\.id) == ["1", "3", "4", "5", "6"])
    #expect(after.home == after.chats)
    #expect(after.hiddenRunningCount == 0)
    #expect(after.menu(current: "2") == after.home)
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
