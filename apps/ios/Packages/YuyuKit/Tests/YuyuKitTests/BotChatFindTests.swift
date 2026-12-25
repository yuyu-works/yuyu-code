import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class FindStubChannel: HostChannel {
  private let handler: @Sendable (String, JSONValue) throws -> JSONValue
  private let recorded = Mutex<[(method: String, params: JSONValue)]>([])

  init(_ handler: @escaping @Sendable (String, JSONValue) throws -> JSONValue) {
    self.handler = handler
  }

  var requests: [(method: String, params: JSONValue)] {
    recorded.withLock { $0 }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    recorded.withLock { $0.append((method, params)) }
    return try handler(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private enum FindStubError: Error {
  case offline
}

@Suite("Bot chat Find in session")
struct BotChatFindTests {
  private func makeBot() -> BotView {
    BotView(
      id: "bot-1",
      name: "Helper",
      handle: "helper",
      mainSessionId: "sess-main",
      defaultChatId: "main",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "sess-main", title: "Main chat", archived: false, createdAt: 1, updatedAt: 200),
        BotChat(id: "side", kind: .user, sessionId: "sess-side", title: "Side chat", archived: false, createdAt: 2, updatedAt: 100),
        BotChat(id: "blank", kind: .user, sessionId: nil, title: "", archived: false, createdAt: 3, updatedAt: 50),
      ],
      createdAt: 1
    )
  }

  @Test func resolvesActiveBotChatSessionAndOmitsBlankChat() {
    let bot = makeBot()

    let mainTarget = BotFirstMessageTarget(hostId: "h1", botId: bot.id, chatId: "main")
    #expect(
      BotChatFindTarget.sessionId(
        bot: bot,
        hostId: "h1",
        requestedChatId: "main",
        allowDefaultFallback: true,
        firstSendState: BotFirstMessageState(target: mainTarget)
      ) == "sess-main"
    )

    let sideTarget = BotFirstMessageTarget(hostId: "h1", botId: bot.id, chatId: "side")
    #expect(
      BotChatFindTarget.sessionId(
        bot: bot,
        hostId: "h1",
        requestedChatId: "side",
        allowDefaultFallback: true,
        firstSendState: BotFirstMessageState(target: sideTarget)
      ) == "sess-side"
    )

    let blankTarget = BotFirstMessageTarget(hostId: "h1", botId: bot.id, chatId: "blank")
    #expect(
      BotChatFindTarget.sessionId(
        bot: bot,
        hostId: "h1",
        requestedChatId: "blank",
        allowDefaultFallback: false,
        firstSendState: BotFirstMessageState(target: blankTarget)
      ) == nil
    )
  }

  @Test func searchesThisBotChatSessionAndJumpsBetweenMatches() async throws {
    let bot = makeBot()
    let sideTarget = BotFirstMessageTarget(hostId: "h1", botId: bot.id, chatId: "side")
    let sessionId = try #require(
      BotChatFindTarget.sessionId(
        bot: bot,
        hostId: "h1",
        requestedChatId: "side",
        allowDefaultFallback: true,
        firstSendState: BotFirstMessageState(target: sideTarget)
      )
    )

    let channel = FindStubChannel { method, params in
      #expect(method == "sessions.find")
      let sid = params["sessionId"]?.stringValue
      if sid == "sess-side" {
        return [
          "matches": [
            ["pos": 2, "entryId": "e-side-old", "role": "user"],
            ["pos": 2, "entryId": "e-side-old", "role": "user"],
            ["pos": 9, "entryId": "e-side-new", "role": "agent"],
          ],
          "capped": false,
        ]
      }
      return ["matches": [], "capped": false]
    }
    let client = HostClient(channel: channel)

    var engine = SessionFindEngine()
    await engine.search(sessionId: sessionId, query: "deploy", client: client, loadedEntries: [])

    #expect(channel.requests.count == 1)
    #expect(channel.requests[0].method == "sessions.find")
    #expect(channel.requests[0].params["sessionId"] == .string("sess-side"))
    #expect(channel.requests[0].params["query"] == .string("deploy"))
    #expect(engine.matches == ["e-side-old", "e-side-new"])
    #expect(engine.currentTarget == SessionFindTarget(entryId: "e-side-new", pos: 9))

    // Step earlier -> jumps to older match with its host thread position.
    let earlier = engine.step(1)
    #expect(earlier == SessionFindTarget(entryId: "e-side-old", pos: 2))
    #expect(engine.currentEntryId == "e-side-old")

    // Step later -> jumps back to newest match.
    let later = engine.step(-1)
    #expect(later == SessionFindTarget(entryId: "e-side-new", pos: 9))
  }

  @Test func fallsBackToLoadedEntriesOffline() async {
    let channel = FindStubChannel { _, _ in throw FindStubError.offline }
    let client = HostClient(channel: channel)
    let loaded: [ThreadEntry] = [
      .user(UserEntry(id: "u1", content: [.text("Please deploy release v1")])),
      .agent(AgentEntry(id: "a1", markdown: "Checking build logs", attachments: [], streaming: false, at: nil)),
      .agent(AgentEntry(id: "a2", markdown: "Finished deploy release v2", attachments: [], streaming: false, at: nil)),
    ]

    var engine = SessionFindEngine()
    await engine.search(sessionId: "sess-main", query: "deploy release", client: client, loadedEntries: loaded)

    #expect(engine.matches == ["u1", "a2"])
    #expect(engine.currentTarget == SessionFindTarget(entryId: "a2", pos: nil))
    #expect(engine.step(1) == SessionFindTarget(entryId: "u1", pos: nil))
  }

  @Test func lifecycleClearsPreviousSessionOnChatBotHostSwitchAndLeave() {
    var lifecycle = BotChatFindLifecycle()

    // Initial bind has no prior session to clear.
    #expect(lifecycle.update(hostId: "h1", sessionId: "sess-main") == nil)
    #expect(lifecycle.activeTarget == RunningNowSessionKey(hostId: "h1", sessionId: "sess-main"))

    // Same target re-appearing does not spuriously close Find.
    #expect(lifecycle.update(hostId: "h1", sessionId: "sess-main") == nil)

    // Switching chat within the same Bot returns the previous chat's session.
    #expect(
      lifecycle.update(hostId: "h1", sessionId: "sess-side")
        == RunningNowSessionKey(hostId: "h1", sessionId: "sess-main")
    )

    // Switching to another Bot on another computer still remembers and returns the old (host, session).
    #expect(
      lifecycle.update(hostId: "h2", sessionId: "sess-other-bot")
        == RunningNowSessionKey(hostId: "h1", sessionId: "sess-side")
    )

    // Switching to a blank chat clears the previous session and holds nil.
    #expect(
      lifecycle.update(hostId: "h2", sessionId: nil)
        == RunningNowSessionKey(hostId: "h2", sessionId: "sess-other-bot")
    )
    #expect(lifecycle.activeTarget == nil)

    // Re-entering a session and leaving the screen closes Find on that session, and re-appearing re-arms it.
    #expect(lifecycle.update(hostId: "h2", sessionId: "sess-other-bot") == nil)
    #expect(lifecycle.leave() == RunningNowSessionKey(hostId: "h2", sessionId: "sess-other-bot"))
    #expect(lifecycle.leave() == nil)
    #expect(lifecycle.update(hostId: "h2", sessionId: "sess-other-bot") == nil)
    #expect(lifecycle.leave() == RunningNowSessionKey(hostId: "h2", sessionId: "sess-other-bot"))
  }
}
