import Foundation
import Testing

@testable import YuyuKit

@Suite struct BotUnreadOptimisticTests {
  private actor GatedShowChannel: HostChannel {
    private var waiting: CheckedContinuation<JSONValue, any Error>?
    private var started: CheckedContinuation<Void, Never>?
    private var hasStarted = false
    private(set) var calls: [(botId: String?, chatSessionId: String?)] = []

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      if method == "bots.show" {
        calls.append((params["botId"]?.stringValue, params["chatSessionId"]?.stringValue))
        hasStarted = true
        if let started {
          self.started = nil
          started.resume()
        }
        return try await withCheckedThrowingContinuation { continuation in
          waiting = continuation
        }
      }
      return .object([:])
    }

    func waitForStart() async {
      if hasStarted { return }
      await withCheckedContinuation { continuation in
        started = continuation
      }
    }

    func finishShow(error: (any Error)? = nil) {
      guard let continuation = waiting else { return }
      waiting = nil
      if let error {
        continuation.resume(throwing: error)
      } else {
        continuation.resume(returning: .object([:]))
      }
    }

    nonisolated func messages() -> AsyncStream<ChannelMessage> {
      AsyncStream { $0.finish() }
    }
  }

  private func botMainSummary(
    _ id: String,
    botId: String,
    attention: String = "none",
    archivedAt: Double? = nil
  ) throws -> SessionSummary {
    let json: JSONValue = [
      "id": .string(id),
      "agentId": "codex",
      "projectPath": "/tmp/project",
      "scratch": false,
      "title": .string("Chat \(id)"),
      "status": "ready",
      "attention": .string(attention),
      "permissionCount": 0,
      "createdAt": 1,
      "updatedAt": 2,
      "parentId": nil,
      "origin": "bot_main",
      "bot": ["botId": .string(botId), "role": "main"],
      "description": nil,
      "missing": false,
      "branch": nil,
      "pr": nil,
      "model": nil,
      "pinnedAt": nil,
      "archivedAt": archivedAt.map(JSONValue.double) ?? nil,
    ]
    return try json.decode()
  }

  private func bot(
    _ id: String,
    unread: Bool,
    chats: [BotChat],
    defaultChatId: String? = "c1"
  ) -> BotView {
    BotView(
      id: id,
      name: "Dev",
      handle: "dev",
      defaultChatId: defaultChatId,
      chats: chats,
      unread: unread
    )
  }

  @Test func openingOneChatClearsOnlyThatChatAndKeepsSiblingBadge() throws {
    var cache = HostCache()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    let s2 = try botMainSummary("s2", botId: "b1", attention: "unread")
    cache.load(sessions: [s1, s2], projects: [], agents: [], agentOptions: [])
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    cache.apply(.botChanged(bot("b1", unread: true, chats: [c1, c2])))

    let changedFirst = cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: 1)
    #expect(changedFirst)
    let s1AfterFirst = cache.summaries["s1"]?.attention
    let s2AfterFirst = cache.summaries["s2"]?.attention
    let botUnreadAfterFirst = cache.bots["b1"]?.unread
    #expect(s1AfterFirst == .none)
    #expect(s2AfterFirst == .unread)
    #expect(botUnreadAfterFirst == true)

    // Stale summary for the viewed chat before bots.show settles must not flash back.
    cache.apply(.sessionSummary(try botMainSummary("s1", botId: "b1", attention: "unread"), rev: nil))
    let s1WhilePending = cache.summaries["s1"]?.attention
    #expect(s1WhilePending == .none)

    cache.settleBotUnreadClear(token: 1, succeeded: true)
    let botUnreadAfterSettle = cache.bots["b1"]?.unread
    let s2AfterSettle = cache.summaries["s2"]?.attention
    #expect(botUnreadAfterSettle == true)
    #expect(s2AfterSettle == .unread)

    // Opening the last unread chat clears the Bot badge too.
    let changedSecond = cache.clearBotUnread("b1", chatSessionId: "s2", pendingToken: 2)
    #expect(changedSecond)
    let s2AfterSecond = cache.summaries["s2"]?.attention
    let botUnreadAfterSecond = cache.bots["b1"]?.unread
    #expect(s2AfterSecond == .none)
    #expect(botUnreadAfterSecond == false)
  }

  @Test func staleBotSnapshotsDoNotFlashBeforeSettleAndHostWinsAfter() throws {
    var cache = HostCache()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    let s2 = try botMainSummary("s2", botId: "b1", attention: "none")
    cache.load(sessions: [s1, s2], projects: [], agents: [], agentOptions: [])
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let unreadBot = bot("b1", unread: true, chats: [c1, c2])
    cache.apply(.botChanged(unreadBot))

    let cleared = cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: 1)
    #expect(cleared)
    let unreadInitially = cache.bots["b1"]?.unread
    #expect(unreadInitially == false)

    // Stale event and snapshot before bots.show settles do not flash unread back on.
    cache.apply(.botChanged(unreadBot))
    let afterStaleEvent = cache.bots["b1"]?.unread
    #expect(afterStaleEvent == false)

    let askedAt = cache.botChatsTaken
    cache.applyBotSnapshot(unreadBot, askedAt: askedAt)
    let afterStaleSnapshot = cache.bots["b1"]?.unread
    #expect(afterStaleSnapshot == false)

    // Settling succeeds without flashing back.
    cache.settleBotUnreadClear(token: 1, succeeded: true)
    let afterSettle = cache.bots["b1"]?.unread
    #expect(afterSettle == false)

    // Once settled, the host is authoritative even while viewing the Bot.
    cache.apply(.botChanged(unreadBot))
    let afterHostEvent = cache.bots["b1"]?.unread
    #expect(afterHostEvent == true)

    cache.apply(.botChanged(bot("b1", unread: false, chats: [c1, c2])))
    let askedAfterSettle = cache.botChatsTaken
    cache.applyBotSnapshot(unreadBot, askedAt: askedAfterSettle)
    let afterHostSnapshot = cache.bots["b1"]?.unread
    #expect(afterHostSnapshot == true)
  }

  @Test func siblingMessageArrivingWhileShowInFlightRestoresBotBadge() throws {
    var cache = HostCache()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    let s2 = try botMainSummary("s2", botId: "b1", attention: "none")
    cache.load(sessions: [s1, s2], projects: [], agents: [], agentOptions: [])
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let unreadBot = bot("b1", unread: true, chats: [c1, c2])
    cache.apply(.botChanged(unreadBot))

    _ = cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: 1)
    let initial = cache.bots["b1"]?.unread
    #expect(initial == false)

    // Host emits bot.changed(unread: true) slightly before session.summary(s2, unread).
    cache.apply(.botChanged(unreadBot))
    cache.apply(.sessionSummary(try botMainSummary("s2", botId: "b1", attention: "unread"), rev: nil))

    let s2Attention = cache.summaries["s2"]?.attention
    let botUnread = cache.bots["b1"]?.unread
    #expect(s2Attention == .unread)
    #expect(botUnread == true)
  }

  @Test func failedShowRestoresHostUnreadState() throws {
    var cache = HostCache()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    cache.load(sessions: [s1], projects: [], agents: [], agentOptions: [])
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    cache.apply(.botChanged(bot("b1", unread: true, chats: [c1])))

    _ = cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: 1)
    cache.settleBotUnreadClear(token: 1, succeeded: false)

    let s1Attention = cache.summaries["s1"]?.attention
    let botUnread = cache.bots["b1"]?.unread
    #expect(s1Attention == .unread)
    #expect(botUnread == true)
  }

  @Test func archivedChatIgnoredAndOffPageUnreadChatPreserved() throws {
    var cache = HostCache()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    let archived = try botMainSummary("s-arch", botId: "b1", attention: "unread", archivedAt: 100)
    let offPage = try botMainSummary("s-off", botId: "b1", attention: "unread")
    cache.load(sessions: [s1, archived, offPage], projects: [], agents: [], agentOptions: [])
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let cArch = BotChat(id: "c-arch", kind: .user, sessionId: "s-arch", archived: true, updatedAt: 5)
    cache.apply(.botChanged(bot("b1", unread: true, chats: [c1, cArch])))

    // Off-page open unread bot_main session keeps bot.unread on.
    _ = cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: 1)
    let unreadWithOffPage = cache.bots["b1"]?.unread
    #expect(unreadWithOffPage == true)

    // Once off-page chat is read, only the archived chat remains and bot.unread clears.
    cache.apply(.sessionSummary(try botMainSummary("s-off", botId: "b1", attention: "none"), rev: nil))
    _ = cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: 2)
    let unreadWithOnlyArchived = cache.bots["b1"]?.unread
    #expect(unreadWithOnlyArchived == false)
  }

  @MainActor
  private final class SettlementState {
    var cache = HostCache()
    var settled: [(Int, Bool)] = []
  }

  @MainActor
  @Test func botScreensSettlesPendingClearOnceShowBotReplies() async throws {
    let channel = GatedShowChannel()
    let client = HostClient(channel: channel)
    let screens = BotScreens(client: client)
    let state = SettlementState()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    state.cache.load(sessions: [s1], projects: [], agents: [], agentOptions: [])
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let unreadBot = bot("b1", unread: true, chats: [c1])
    state.cache.apply(.botChanged(unreadBot))

    screens.onShowSettled = { token, ok in
      state.settled.append((token, ok))
      state.cache.settleBotUnreadClear(token: token, succeeded: ok)
    }

    _ = screens.reconnected()
    let screen = UUID()
    let maybeToken = screens.appear(screen, botId: "b1", chatSessionId: "s1")
    let token = try #require(maybeToken)
    _ = state.cache.clearBotUnread("b1", chatSessionId: "s1", pendingToken: token)

    await channel.waitForStart()
    // Before host replies to bots.show, stale unread event is suppressed.
    state.cache.apply(.botChanged(unreadBot))
    let unreadBeforeReply = state.cache.bots["b1"]?.unread
    #expect(unreadBeforeReply == false)
    let settledCountBefore = state.settled.count
    #expect(settledCountBefore == 0)

    // Once host answers bots.show, settlement fires and later host updates win.
    await channel.finishShow()
    await screens.flush()
    let settledCountAfter = state.settled.count
    let settledToken = state.settled.first?.0
    let settledOk = state.settled.first?.1
    #expect(settledCountAfter == 1)
    #expect(settledToken == token)
    #expect(settledOk == true)

    state.cache.apply(.botChanged(unreadBot))
    let unreadAfterReply = state.cache.bots["b1"]?.unread
    #expect(unreadAfterReply == true)
  }
}
