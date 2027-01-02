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
    #expect(s1AfterFirst == SessionAttention.none)
    #expect(s2AfterFirst == .unread)
    #expect(botUnreadAfterFirst == true)

    // Stale summary for the viewed chat before bots.show settles must not flash back.
    cache.apply(.sessionSummary(try botMainSummary("s1", botId: "b1", attention: "unread"), rev: nil))
    let s1WhilePending = cache.summaries["s1"]?.attention
    #expect(s1WhilePending == SessionAttention.none)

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
    #expect(s2AfterSecond == SessionAttention.none)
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

  /// Simulates a real host: `bots.show(botId, nil)` only clears the Bot's own unread flag and the
  /// first open (main) chat, while `sessions.markUnread` clears the requested chat unless configured
  /// to fail. Each request pushes the host's updated `session.summary` and `bot.changed` events.
  @MainActor
  private final class FakeBotUnreadHostChannel: HostChannel {
    var botId: String
    var chats: [BotChat]
    var sessionAttentions: [String: SessionAttention]
    var botOwnUnread: Bool
    var failingMarkUnreadIds: Set<String> = []
    var holdMarkUnread = false
    var onEvent: ((HostEvent) -> Void)?
    private(set) var showCalls: [(botId: String?, chatSessionId: String?)] = []
    private(set) var markUnreadCalls: [(sessionId: String, unread: Bool)] = []
    private var heldMarkUnreads: [(sessionId: String, continuation: CheckedContinuation<JSONValue, any Error>)] = []

    init(
      botId: String,
      chats: [BotChat],
      sessionAttentions: [String: SessionAttention],
      botOwnUnread: Bool = false
    ) {
      self.botId = botId
      self.chats = chats
      self.sessionAttentions = sessionAttentions
      self.botOwnUnread = botOwnUnread
    }

    nonisolated func messages() -> AsyncStream<ChannelMessage> {
      AsyncStream { $0.finish() }
    }

    private func makeSummary(_ id: String, attention: SessionAttention) -> SessionSummary {
      let attentionRaw = attention.rawValue
      let json: JSONValue = [
        "id": .string(id),
        "agentId": "codex",
        "projectPath": "/tmp/project",
        "scratch": false,
        "title": .string("Chat \(id)"),
        "status": "ready",
        "attention": .string(attentionRaw),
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
        "archivedAt": nil,
      ]
      return try! json.decode()
    }

    private func currentBotView() -> BotView {
      let hasUnreadChat = chats.contains { chat in
        !chat.archived && chat.sessionId.flatMap { sessionAttentions[$0] } == .unread
      }
      return BotView(
        id: botId,
        name: "Dev",
        handle: "dev",
        defaultChatId: chats.first?.id,
        chats: chats,
        unread: botOwnUnread || hasUnreadChat
      )
    }

    private func emitSession(_ id: String) {
      if let attention = sessionAttentions[id] {
        onEvent?(.sessionSummary(makeSummary(id, attention: attention), rev: nil))
      }
    }

    private func emitBot() {
      onEvent?(.botChanged(currentBotView()))
    }

    private func finishMarkUnread(_ sessionId: String) throws -> JSONValue {
      if failingMarkUnreadIds.contains(sessionId) {
        throw HostRequestError(code: "internal", message: "markUnread failed")
      }
      sessionAttentions[sessionId] = SessionAttention.none
      emitSession(sessionId)
      emitBot()
      return .object([:])
    }

    func releaseHeldMarkUnreads() {
      let pending = heldMarkUnreads
      heldMarkUnreads = []
      for item in pending {
        do {
          let result = try finishMarkUnread(item.sessionId)
          item.continuation.resume(returning: result)
        } catch {
          item.continuation.resume(throwing: error)
        }
      }
    }

    func waitForHeldMarkUnreadCount(_ expected: Int) async {
      for _ in 0..<200 {
        if heldMarkUnreads.count >= expected { return }
        try? await Task.sleep(for: .milliseconds(5))
      }
    }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      switch method {
      case "bots.show":
        let requestedBotId = params["botId"]?.stringValue
        let requestedChatSessionId = params["chatSessionId"]?.stringValue
        showCalls.append((requestedBotId, requestedChatSessionId))
        if requestedBotId == botId {
          botOwnUnread = false
          let targetSessionId =
            requestedChatSessionId ?? chats.first(where: { !$0.archived && $0.sessionId != nil })?.sessionId
          if let targetSessionId, sessionAttentions[targetSessionId] == .unread {
            sessionAttentions[targetSessionId] = SessionAttention.none
            emitSession(targetSessionId)
          }
          emitBot()
        }
        return .object([:])
      case "sessions.markUnread":
        let sessionId = params["sessionId"]?.stringValue ?? ""
        let unread = params["unread"]?.boolValue ?? false
        markUnreadCalls.append((sessionId, unread))
        if holdMarkUnread {
          return try await withCheckedThrowingContinuation { continuation in
            heldMarkUnreads.append((sessionId, continuation))
          }
        }
        return try finishMarkUnread(sessionId)
      default:
        return .object([:])
      }
    }
  }

  @MainActor
  @Test func markSeenWithMainReadAndSiblingUnreadClearsImmediatelyAndStaysClearAfterHostReplies() async throws {
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let channel = FakeBotUnreadHostChannel(
      botId: "b1",
      chats: [c1, c2],
      sessionAttentions: ["s1": SessionAttention.none, "s2": .unread]
    )
    channel.holdMarkUnread = true
    let client = HostClient(channel: channel)
    let screens = BotScreens(client: client)
    let state = SettlementState()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "none")
    let s2 = try botMainSummary("s2", botId: "b1", attention: "unread")
    state.cache.load(sessions: [s1, s2], projects: [], agents: [], agentOptions: [])
    state.cache.apply(.botChanged(bot("b1", unread: true, chats: [c1, c2])))

    channel.onEvent = { event in state.cache.apply(event) }
    screens.onShowSettled = { token, ok in state.cache.settleBotUnreadClear(token: token, succeeded: ok) }
    screens.onChatMarkReadSettled = { token, sid, ok in
      state.cache.settleBotUnreadChat(token: token, sessionId: sid, succeeded: ok)
    }
    _ = screens.reconnected()

    let unreadIds = state.cache.unreadOpenChatSessionIds(for: "b1")
    #expect(unreadIds == ["s2"])
    let maybePending = screens.markSeen("b1", chatSessionIds: unreadIds)
    let pending = try #require(maybePending)
    _ = state.cache.clearBotUnread(
      "b1",
      chatSessionIds: unreadIds,
      pendingToken: pending.token,
      waitingForShow: pending.waitingForShow,
      tracksIndividualSessions: !unreadIds.isEmpty
    )

    // Immediately clears both sibling chat and Bot badge.
    let s2Immediate = state.cache.summaries["s2"]?.attention
    let botImmediate = state.cache.bots["b1"]?.unread
    #expect(s2Immediate == SessionAttention.none)
    #expect(botImmediate == false)

    // Wait for bots.show to settle (host pushes bot.changed(unread: true) because s2 is still unread on host)
    // and sessions.markUnread("s2") to be in flight: badge must not flash back.
    await channel.waitForHeldMarkUnreadCount(1)
    let botWhileMarkUnreadInFlight = state.cache.bots["b1"]?.unread
    let s2WhileMarkUnreadInFlight = state.cache.summaries["s2"]?.attention
    #expect(botWhileMarkUnreadInFlight == false)
    #expect(s2WhileMarkUnreadInFlight == SessionAttention.none)

    // Host finishes sessions.markUnread("s2", unread: false) and replies.
    channel.releaseHeldMarkUnreads()
    await screens.flush()

    let s2Final = state.cache.summaries["s2"]?.attention
    let botFinal = state.cache.bots["b1"]?.unread
    let markReadIds = channel.markUnreadCalls.map(\.sessionId)
    #expect(s2Final == SessionAttention.none)
    #expect(botFinal == false)
    #expect(markReadIds == ["s2"])
  }

  @MainActor
  @Test func markSeenWithBothChatsUnreadClearsImmediatelyAndStaysClearAfterHostReplies() async throws {
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let channel = FakeBotUnreadHostChannel(
      botId: "b1",
      chats: [c1, c2],
      sessionAttentions: ["s1": .unread, "s2": .unread]
    )
    let client = HostClient(channel: channel)
    let screens = BotScreens(client: client)
    let state = SettlementState()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    let s2 = try botMainSummary("s2", botId: "b1", attention: "unread")
    state.cache.load(sessions: [s1, s2], projects: [], agents: [], agentOptions: [])
    state.cache.apply(.botChanged(bot("b1", unread: true, chats: [c1, c2])))

    channel.onEvent = { event in state.cache.apply(event) }
    screens.onShowSettled = { token, ok in state.cache.settleBotUnreadClear(token: token, succeeded: ok) }
    screens.onChatMarkReadSettled = { token, sid, ok in
      state.cache.settleBotUnreadChat(token: token, sessionId: sid, succeeded: ok)
    }
    _ = screens.reconnected()

    let unreadIds = state.cache.unreadOpenChatSessionIds(for: "b1")
    let maybePending = screens.markSeen("b1", chatSessionIds: unreadIds)
    let pending = try #require(maybePending)
    _ = state.cache.clearBotUnread(
      "b1",
      chatSessionIds: unreadIds,
      pendingToken: pending.token,
      waitingForShow: pending.waitingForShow,
      tracksIndividualSessions: !unreadIds.isEmpty
    )

    let s1Immediate = state.cache.summaries["s1"]?.attention
    let s2Immediate = state.cache.summaries["s2"]?.attention
    let botImmediate = state.cache.bots["b1"]?.unread
    #expect(s1Immediate == SessionAttention.none)
    #expect(s2Immediate == SessionAttention.none)
    #expect(botImmediate == false)

    await screens.flush()

    let s1Final = state.cache.summaries["s1"]?.attention
    let s2Final = state.cache.summaries["s2"]?.attention
    let botFinal = state.cache.bots["b1"]?.unread
    let markedSet = Set(channel.markUnreadCalls.map(\.sessionId))
    #expect(s1Final == SessionAttention.none)
    #expect(s2Final == SessionAttention.none)
    #expect(botFinal == false)
    #expect(markedSet == Set(["s1", "s2"]))
  }

  @MainActor
  @Test func markSeenRestoresOnlyFailedChatAndBadgeWhenOneMarkUnreadFails() async throws {
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let channel = FakeBotUnreadHostChannel(
      botId: "b1",
      chats: [c1, c2],
      sessionAttentions: ["s1": .unread, "s2": .unread]
    )
    channel.failingMarkUnreadIds = ["s2"]
    let client = HostClient(channel: channel)
    let screens = BotScreens(client: client)
    let state = SettlementState()
    let s1 = try botMainSummary("s1", botId: "b1", attention: "unread")
    let s2 = try botMainSummary("s2", botId: "b1", attention: "unread")
    state.cache.load(sessions: [s1, s2], projects: [], agents: [], agentOptions: [])
    state.cache.apply(.botChanged(bot("b1", unread: true, chats: [c1, c2])))

    channel.onEvent = { event in state.cache.apply(event) }
    screens.onShowSettled = { token, ok in state.cache.settleBotUnreadClear(token: token, succeeded: ok) }
    screens.onChatMarkReadSettled = { token, sid, ok in
      state.cache.settleBotUnreadChat(token: token, sessionId: sid, succeeded: ok)
    }
    _ = screens.reconnected()

    let unreadIds = state.cache.unreadOpenChatSessionIds(for: "b1")
    let maybePending = screens.markSeen("b1", chatSessionIds: unreadIds)
    let pending = try #require(maybePending)
    _ = state.cache.clearBotUnread(
      "b1",
      chatSessionIds: unreadIds,
      pendingToken: pending.token,
      waitingForShow: pending.waitingForShow,
      tracksIndividualSessions: !unreadIds.isEmpty
    )

    let botImmediate = state.cache.bots["b1"]?.unread
    #expect(botImmediate == false)

    await screens.flush()

    // s1 succeeded so it stays read; s2 failed so s2 and the Bot badge are restored.
    let s1Final = state.cache.summaries["s1"]?.attention
    let s2Final = state.cache.summaries["s2"]?.attention
    let botFinal = state.cache.bots["b1"]?.unread
    #expect(s1Final == SessionAttention.none)
    #expect(s2Final == .unread)
    #expect(botFinal == true)
  }
}
