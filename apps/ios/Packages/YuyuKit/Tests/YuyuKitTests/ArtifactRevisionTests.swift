import Testing
import YuyuKit

@Suite struct ArtifactRevisionTests {
  typealias Host = ArtifactRevision.Host

  private let side = ArtifactRevision.chat(hostId: "home", botId: "writer", chatId: "design")

  private func session(_ id: String, _ origin: SessionOrigin = .user, bot: BotSessionRef? = nil) throws
    -> SessionSummary
  {
    var summary: SessionSummary = try JSONValue.object([
      "id": .string(id), "agentId": "agent", "projectPath": "/repo", "scratch": false,
      "status": "ready", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1,
      "origin": .string(origin.rawValue), "missing": false,
    ]).decode()
    summary.bot = bot
    return summary
  }

  private func home() throws -> Host {
    let writer = BotView(
      id: "writer", name: "Writer", handle: "writer", mainSessionId: "first", defaultChatId: "main",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "first"), BotChat(id: "design", kind: .user, sessionId: "side"),
      ])
    let assistant = BotView(
      id: "assistant", name: "Assistant", handle: "assistant", defaultChatId: "main",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "start"), BotChat(id: "review", kind: .user, sessionId: "result"),
      ])
    let ref = BotSessionRef(botId: writer.id, role: .main)
    return try Host(
      id: "home", connected: true, personalBotId: assistant.id, bots: [writer, assistant], requests: [],
      summaries: [
        "first": session("first", .botMain, bot: ref), "side": session("side", .botMain, bot: ref),
        "plain": session("plain"), "result": session("result", .botMain, bot: .init(botId: assistant.id, role: .main)),
      ])
  }

  private func target(
    _ id: String, on host: Host, others: [Host] = [], assistant: String? = nil, thread: SessionView? = nil
  ) -> ArtifactRevision? {
    let hosts = [host] + others
    return ArtifactRevision.resolve(
      hostId: host.id, sessionId: id, assistantBotId: assistant, hosts: hosts,
      thread: { _, raw in raw == thread?.id ? thread : nil },
      homeHost: { ref in
        BotHomeHost.resolve(
          sessionHostId: host.id, bot: ref,
          hosts: hosts.map {
            BotHomeHostSnapshot(
              hostId: $0.id, botIds: Set($0.bots.map(\.id)), botRequestIds: Set($0.requests.map(\.id)))
          })
      })
  }

  @Test func matchesTheCreatingChatIncludingLegacyMain() throws {
    var host = try home()
    #expect(target("side", on: host) == side)
    let main = ArtifactRevision.chat(hostId: "home", botId: "writer", chatId: "main")
    #expect(target("first", on: host) == main)
    host.bots[0].chats = nil
    #expect(target("first", on: host) == main)
    #expect(target("side", on: host) == nil)
  }

  @Test func ordinarySessionsAndWritableChildrenKeepTheirComposer() throws {
    var host = try home()
    host.bots = []
    #expect(target("plain", on: host) == .session(hostId: "home", sessionId: "plain"))
    host.summaries["plain"]?.bot = .init(botId: "writer", role: .work, requestId: "req")
    host.summaries["plain"]?.parentId = "side"
    #expect(target("plain", on: host) == .session(hostId: "home", sessionId: "plain"))
  }

  @Test func assistantResultsRequireTheExactParentChat() throws {
    var host = try home()
    #expect(
      target("result", on: host, assistant: "assistant") == .chat(hostId: "home", botId: "assistant", chatId: "review"))
    #expect(target("result", on: host) == nil)
    #expect(target("side", on: host, assistant: "assistant") == nil)
    #expect(target("result", on: host, assistant: "writer") == nil)
    host.personalBotId = nil
    #expect(target("result", on: host, assistant: "assistant") == nil)
  }

  private var request: BotRequest {
    BotRequest(
      id: "req", botId: "writer", title: "Plan", source: .init(kind: .main, sessionId: "side"), sessionId: "job")
  }

  @Test func readOnlyWorkRequiresOneMatchingDispatch() throws {
    var host = try home()
    host.summaries["job"] = try session("job", .botWork, bot: .init(botId: "writer", role: .work, requestId: "req"))
    #expect(target("job", on: host) == nil)
    host.requests = [request]
    #expect(target("job", on: host) == side)
    host.requests[0].source = .init(kind: .main, chatId: "design")
    #expect(target("job", on: host) == side)
    host.requests[0].source.sessionId = "first"
    #expect(target("job", on: host) == nil)
    host.requests[0].source = .init(kind: .main)
    #expect(target("job", on: host) == nil)
    host.requests = [request, request]
    #expect(target("job", on: host) == nil)
    host.requests = [request]
    host.requests[0].sessionId = "other"
    #expect(target("job", on: host) == nil)
    host.requests[0] = request
    host.requests[0].archivedAt = 1
    #expect(target("job", on: host) == nil)
  }

  @Test func remoteWorkRequiresAnUnambiguousHomeAndSource() throws {
    var home = try home()
    home.requests = [request]
    home.requests[0].targetHostId = "worker"
    let ref = BotSessionRef(botId: "writer", role: .work, requestId: "req", homeHostId: "device")
    let worker = try Host(
      id: "worker", connected: true, personalBotId: nil, bots: [], requests: [],
      summaries: ["job": session("job", .botWork, bot: ref)])
    #expect(target("job", on: worker, others: [home]) == side)
    var other = home
    other.id = "other"
    #expect(target("job", on: worker, others: [home, other]) == nil)
    home.requests[0].source.hostId = "other"
    #expect(target("job", on: worker, others: [home]) == nil)
    home.requests[0].source.hostId = "home"
    home.requests[0].targetHostId = "other"
    #expect(target("job", on: worker, others: [home]) == nil)
    home.requests[0].targetHostId = "worker"
    home.connected = false
    #expect(target("job", on: worker, others: [home]) == nil)
  }

  @Test func missingArchivedAndAmbiguousChatsHaveNoTarget() throws {
    var host = try home()
    #expect(target("missing", on: host) == nil)
    host.bots[0].chats?.append(BotChat(id: "copy", kind: .user, sessionId: "side"))
    #expect(target("side", on: host) == nil)
    host.bots[0].chats?.removeLast()
    host.bots[0].chats?[1].archived = true
    #expect(target("side", on: host) == nil)
    host.bots.removeFirst()
    #expect(target("side", on: host) == nil)
    host.summaries["plain"]?.parentId = "first"
    host.summaries["first"]?.archivedAt = 1
    #expect(target("plain", on: host) == nil)
    host.summaries["plain"]?.parentId = nil
    host.summaries["plain"]?.archivedAt = 1
    #expect(target("plain", on: host) == nil)
    host.summaries["result"] = nil
    #expect(target("result", on: host, assistant: "assistant") == nil)
  }

  @Test func unavailableComposersHaveNoTarget() throws {
    var host = try home()
    var thread: SessionView = try JSONValue.object([
      "id": "side", "agentId": "agent", "projectPath": "/repo", "status": "ready", "config": [], "commands": [],
      "createdAt": 1, "updatedAt": 1, "origin": "bot_main", "queue": [], "queuePaused": false, "heldOutside": true,
    ]).decode()
    #expect(target("side", on: host, thread: thread) == nil)
    thread.heldOutside = false
    thread.bot = .init(botId: "other", role: .main)
    #expect(target("side", on: host, thread: thread) == nil)
    host.summaries["plain"]?.status = .authRequired
    #expect(target("plain", on: host) == nil)
    host.connected = false
    #expect(target("side", on: host) == nil)
  }

  @Test func revisionPreservesTheDraftAndOnlyPrependsOnce() {
    let draft = "  existing text\n"
    let quote = "Please revise: "
    #expect(ArtifactRevision.prepending(quote, to: "") == quote)
    let combined = ArtifactRevision.prepending(quote, to: draft)
    #expect(combined == quote + "\n" + draft)
    #expect(ArtifactRevision.prepending(quote, to: combined) == combined)
  }
}
