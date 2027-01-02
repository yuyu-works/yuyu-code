import Foundation
import Testing
import YuyuKit

@main struct BotUnreadWiringTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

extension ConnectionState {
  var isConnected: Bool { self == .connected }
}

@MainActor final class FakeBotUnreadHost: HostChannel {
  let botId: String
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

final class HostModel {
  var state: ConnectionState = .connected
  let client: HostClient
  let botScreens: BotScreens
  var cache = HostCache()

  init(channel: any HostChannel) {
    let client = HostClient(channel: channel)
    self.client = client
    self.botScreens = BotScreens(client: client)
    wireBotScreens()
  }

  func simulateReconnect() {
    cache.reconnected()
    let showToken = botScreens.reconnected()
    clearUnreadForVisibleBots(pendingToken: showToken)
  }
}

private func makeBotMainSummary(_ id: String, botId: String, attention: String) throws -> SessionSummary {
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
    "archivedAt": nil,
  ]
  return try json.decode()
}

@Suite struct HostModelBotUnreadWiringTests {
  @Test func markBotSeenWithMainReadAndSiblingUnreadClearsImmediatelyAndAfterHostReplies() async throws {
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let channel = FakeBotUnreadHost(botId: "b1", chats: [c1, c2], sessionAttentions: ["s1": SessionAttention.none, "s2": .unread])
    channel.holdMarkUnread = true
    let host = HostModel(channel: channel)
    channel.onEvent = { [weak host] event in host?.cache.apply(event) }
    host.cache.load(
      sessions: [
        try makeBotMainSummary("s1", botId: "b1", attention: "none"),
        try makeBotMainSummary("s2", botId: "b1", attention: "unread"),
      ],
      projects: [], agents: [], agentOptions: []
    )
    host.cache.apply(.botChanged(BotView(id: "b1", name: "Dev", handle: "dev", defaultChatId: "c1", chats: [c1, c2], unread: true)))
    host.simulateReconnect()

    host.markBotSeen("b1")

    let immediateBotUnread = host.cache.bots["b1"]?.unread
    let immediateS2 = host.cache.summaries["s2"]?.attention
    #expect(immediateBotUnread == false)
    #expect(immediateS2 == SessionAttention.none)

    await channel.waitForHeldMarkUnreadCount(1)
    let whileInFlightBotUnread = host.cache.bots["b1"]?.unread
    #expect(whileInFlightBotUnread == false)

    channel.releaseHeldMarkUnreads()
    await host.botScreens.flush()

    let finalBotUnread = host.cache.bots["b1"]?.unread
    let finalS2 = host.cache.summaries["s2"]?.attention
    let sentShowBotIds = channel.showCalls.compactMap(\.botId)
    let sentMarkUnreadIds = channel.markUnreadCalls.map(\.sessionId)
    #expect(finalBotUnread == false)
    #expect(finalS2 == SessionAttention.none)
    #expect(sentShowBotIds == ["b1"])
    #expect(sentMarkUnreadIds == ["s2"])
  }

  @Test func markBotSeenWithBothChatsUnreadClearsImmediatelyAndAfterHostReplies() async throws {
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let channel = FakeBotUnreadHost(botId: "b1", chats: [c1, c2], sessionAttentions: ["s1": .unread, "s2": .unread])
    let host = HostModel(channel: channel)
    channel.onEvent = { [weak host] event in host?.cache.apply(event) }
    host.cache.load(
      sessions: [
        try makeBotMainSummary("s1", botId: "b1", attention: "unread"),
        try makeBotMainSummary("s2", botId: "b1", attention: "unread"),
      ],
      projects: [], agents: [], agentOptions: []
    )
    host.cache.apply(.botChanged(BotView(id: "b1", name: "Dev", handle: "dev", defaultChatId: "c1", chats: [c1, c2], unread: true)))
    host.simulateReconnect()

    host.markBotSeen("b1")

    let immediateBotUnread = host.cache.bots["b1"]?.unread
    let immediateS1 = host.cache.summaries["s1"]?.attention
    let immediateS2 = host.cache.summaries["s2"]?.attention
    #expect(immediateBotUnread == false)
    #expect(immediateS1 == SessionAttention.none)
    #expect(immediateS2 == SessionAttention.none)

    await host.botScreens.flush()

    let finalBotUnread = host.cache.bots["b1"]?.unread
    let finalS1 = host.cache.summaries["s1"]?.attention
    let finalS2 = host.cache.summaries["s2"]?.attention
    #expect(finalBotUnread == false)
    #expect(finalS1 == SessionAttention.none)
    #expect(finalS2 == SessionAttention.none)
  }

  @Test func markBotSeenRestoresOnlyFailedChatAndBadgeOnHostModel() async throws {
    let c1 = BotChat(id: "c1", kind: .main, sessionId: "s1", updatedAt: 10)
    let c2 = BotChat(id: "c2", kind: .user, sessionId: "s2", updatedAt: 20)
    let channel = FakeBotUnreadHost(botId: "b1", chats: [c1, c2], sessionAttentions: ["s1": .unread, "s2": .unread])
    channel.failingMarkUnreadIds = ["s2"]
    let host = HostModel(channel: channel)
    channel.onEvent = { [weak host] event in host?.cache.apply(event) }
    host.cache.load(
      sessions: [
        try makeBotMainSummary("s1", botId: "b1", attention: "unread"),
        try makeBotMainSummary("s2", botId: "b1", attention: "unread"),
      ],
      projects: [], agents: [], agentOptions: []
    )
    host.cache.apply(.botChanged(BotView(id: "b1", name: "Dev", handle: "dev", defaultChatId: "c1", chats: [c1, c2], unread: true)))
    host.simulateReconnect()

    host.markBotSeen("b1")
    let immediateBotUnread = host.cache.bots["b1"]?.unread
    #expect(immediateBotUnread == false)

    await host.botScreens.flush()

    let finalS1 = host.cache.summaries["s1"]?.attention
    let finalS2 = host.cache.summaries["s2"]?.attention
    let finalBotUnread = host.cache.bots["b1"]?.unread
    #expect(finalS1 == SessionAttention.none)
    #expect(finalS2 == .unread)
    #expect(finalBotUnread == true)
  }
}
