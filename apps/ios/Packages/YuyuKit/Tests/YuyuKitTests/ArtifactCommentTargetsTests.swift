import Testing
import YuyuKit

@Suite struct ArtifactCommentTargetsTests {
  private let folder = "/data/bots/writer/workspace"

  private func session(
    _ id: String, _ origin: SessionOrigin, in project: String, used: Double = 1, parent: String? = nil,
    archived: Bool = false
  ) throws -> SessionSummary {
    var summary: SessionSummary = try JSONValue.object([
      "id": .string(id), "agentId": "agent", "projectPath": .string(project), "scratch": false,
      "status": "ready", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1,
      "origin": .string(origin.rawValue), "missing": false,
    ]).decode()
    summary.updatedAt = used
    summary.parentId = parent
    summary.archivedAt = archived ? 5 : nil
    return summary
  }

  private var writer: BotView {
    BotView(
      id: "writer", name: "Writer", handle: "writer", mainSessionId: "main", defaultChatId: "main",
      chats: [
        BotChat(id: "main", kind: .main, sessionId: "main"), BotChat(id: "design", kind: .user, sessionId: "design"),
        BotChat(id: "old", kind: .user, sessionId: "old", archived: true),
        BotChat(id: "group", kind: .channel, sessionId: "group"),
      ])
  }

  private func targets(_ sessions: [SessionSummary], editing: [String] = [], author: String, bots: [BotView])
    -> [String]
  {
    Comments.sendTargets(sessions, project: folder, editing: editing, author: author, bots: bots).map(\.id)
  }

  @Test func aBotsArtifactGoesToItsOpenChats() throws {
    let sessions = try [
      session("main", .botMain, in: folder, used: 9), session("design", .botMain, in: folder, used: 3),
      session("old", .botMain, in: folder, used: 8), session("group", .botMain, in: folder, used: 7),
      session("left", .botMain, in: folder, used: 6), session("work", .botWork, in: folder, used: 5),
      session("nightly", .routine, in: folder, used: 4),
      session("helper", .subagent, in: folder, used: 2, parent: "main"),
    ]
    #expect(targets(sessions, author: "design", bots: [writer]) == ["design", "main"])
    #expect(targets(sessions, editing: ["main"], author: "design", bots: [writer]) == ["main", "design"])
    #expect(targets(sessions, author: "old", bots: [writer]) == ["main", "design"])
    #expect(targets(sessions, author: "design", bots: []).isEmpty)
  }

  @Test func aProjectsArtifactKeepsItsOwnSessions() throws {
    let sessions = try [
      session("plain", .user, in: folder, used: 1), session("newer", .user, in: folder, used: 9),
      session("gone", .user, in: folder, archived: true), session("child", .user, in: folder, parent: "plain"),
      session("elsewhere", .user, in: "/repo"), session("main", .botMain, in: "/other", used: 20),
    ]
    #expect(targets(sessions, author: "plain", bots: [writer]) == ["plain", "newer"])
    #expect(targets(sessions, author: "plain", bots: []) == ["plain", "newer"])
  }
}
