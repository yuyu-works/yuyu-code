import Foundation
import Testing

@testable import YuyuKit

// What the app sends and decodes for an ordinary session, against the samples the host's own test
// (`src/agent-host/integration/mobile-contract.test.ts`) checks and Android's tests read too.

/// The keys of `json` that `value`'s type has no property for.
private func unread(_ json: JSONValue?, _ value: Any) -> Set<String> {
  guard case .object(let object)? = json else { return ["not an object"] }
  return Set(object.keys).subtracting(Mirror(reflecting: value).children.compactMap(\.label))
}

private func items(_ json: JSONValue?) -> [JSONValue] {
  if case .array(let items)? = json { items } else { [] }
}

@Suite struct SessionContractTests {
  private let samples: JSONValue

  init() throws {
    let url = try #require(
      Bundle.module.url(forResource: "session-contract", withExtension: "json", subdirectory: "Resources"))
    samples = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))
  }

  @Test func applicationPathIsOptional() throws {
    guard case .object(var json)? = samples["sessions.open"]?["computerAppEntry"] else {
      Issue.record("Missing application request")
      return
    }
    let entry = try #require(HostRequestEntry(kind: "computer_app", json: json))
    #expect(entry.appPath == #"C:\Program Files\Editor\editor.exe"#)
    json.removeValue(forKey: "appPath")
    let legacy = try #require(HostRequestEntry(kind: "computer_app", json: json))
    #expect(legacy.appPath == nil)
    #expect(legacy.subject == entry.subject)
  }

  /// Makes a request answered with its sample, a newer host's or an older one's, and checks its params.
  @discardableResult private func ask<T>(
    _ method: String, older: Bool = false, _ request: (HostClient) async throws -> T
  ) async throws -> T {
    let channel = CallRecorder([method: samples[method]?[older ? "olderResult" : "result"] ?? .null])
    let answer = try await request(HostClient(channel: channel))
    #expect(channel.requests.map(\.method) == [method])
    #expect(channel.last?.params == samples[method]?["params"])
    return answer
  }

  private func tool(_ entry: JSONObject?) throws -> ToolEntry {
    guard case .tool(let tool) = ThreadEntry(json: try #require(entry)) else {
      throw PatchError(message: "not a tool entry")
    }
    return tool
  }

  /// Sent by the host and missing from the app's types. Take one out once a type has it.
  private let summaryGaps: Set = ["routine", "effort", "modelWait", "userTurnAt"]
  private let snapshotGaps: Set = ["epoch"]
  private let viewGaps: Set = ["acpSessionId", "role", "modelWait"]

  @Test func listsSessions() async throws {
    let sync = try await ask("sessions.list") { try await $0.sessionsSync(since: 4, projectPath: "/work/app") }
    let sent = samples["sessions.list"]?["result"]
    let delta = try #require(sync.delta)
    #expect(unread(sent, delta).isEmpty)
    #expect(delta.revision == 9)
    #expect(delta.full)
    #expect(sync.runState)
    let summary = try #require(sync.sessions.first)
    #expect(unread(items(sent?["changed"]).first, summary) == summaryGaps)
    #expect(summary.title == "Run the login tests")
    #expect(summary.status == .ready)
    #expect(summary.acpSessionId == "acp-1")
    #expect(summary.updatedAt == 2000)
    #expect(summary.prs == [])
    #expect(summary.cache?.lastRequestAt == 5500)
    let lastTurn = try #require(summary.lastTurn)
    #expect(unread(items(sent?["changed"]).first?["lastTurn"], lastTurn) == [])
    #expect(lastTurn.reason == .cancelled)
    #expect(lastTurn.endedAt == 6000)
    #expect(lastTurn.workedMs == 700)
  }

  @Test func listsSessionsOfAnOlderHost() async throws {
    let sync = try await ask("sessions.list", older: true) {
      try await $0.sessionsSync(since: 4, projectPath: "/work/app")
    }
    #expect(sync.delta == nil)
    #expect(!sync.runState)
    let summary = try #require(sync.sessions.first)
    #expect(summary.id == "session-1")
    #expect(summary.status == .ready)
    #expect(summary.prs == nil)
    #expect(summary.lastTurn == nil)
    #expect(summary.turnStartedAt == nil)
    #expect(summary.cache == nil)
    #expect(summary.bot == nil)
  }

  @Test func onlyAnIncrementalSessionListNamesDeletedDrafts() throws {
    let full = SessionListSync(
      delta: SessionListDelta(revision: 10, full: true, changed: [], removed: ["missing"]),
      sessions: [], runState: false)
    let incremental = SessionListSync(
      delta: SessionListDelta(revision: 11, full: false, changed: [], removed: ["deleted"]),
      sessions: [], runState: false)
    let legacy = SessionListSync(delta: nil, sessions: [], runState: false)

    #expect(full.explicitlyRemovedSessionIds.isEmpty)
    #expect(incremental.explicitlyRemovedSessionIds == ["deleted"])
    #expect(legacy.explicitlyRemovedSessionIds.isEmpty)
  }

  @Test(arguments: [false, true]) func createsASession(older: Bool) async throws {
    let summary = try await ask("sessions.create", older: older) {
      try await $0.createSession(
        agentId: "fake-agent", projectPath: "/work/app",
        options: ["model": .string("balanced"), "fast": .bool(true)], prompt: [.text("Fix the login test")],
        preparedId: "prepared-1", parentId: "session-1", worktree: NewWorktree(base: "main", branch: "fix/login"),
        role: "reviewer",
        provider: .provider(SessionProviderView(providerId: "provider-1", model: "model-1", protocol: .responses)))
    }
    #expect(unread(samples["sessions.create"]?["result"], summary) == summaryGaps)
    #expect(summary.id == "session-2")
    #expect(summary.model == "balanced")
    #expect(summary.permissionCount == 0)
    #expect(summary.lastTurn == nil)
  }

  @Test(arguments: [false, true]) func sendsAMessageAndStops(older: Bool) async throws {
    let queued = try await ask("sessions.queue", older: older) {
      try await $0.queue(
        "session-1", content: [.text("Fix the login test")], comments: QueuedComments(count: 2, text: "Rename this"))
    }
    #expect(queued == "queued-1")
    try await ask("sessions.cancel", older: older) { try await $0.cancel("session-1") }
  }

  @Test(arguments: [false, true]) func opensASession(older: Bool) async throws {
    let snapshot = try await ask("sessions.open", older: older) { try await $0.open("session-1") }
    let sent = samples["sessions.open"]?["result"]
    #expect(unread(sent, snapshot) == snapshotGaps)
    #expect(snapshot.seq == 8)
    #expect(snapshot.older == nil)
    let view: SessionView = try JSONValue.object(snapshot.session).decode()
    #expect(unread(sent?["session"], view) == viewGaps)
    #expect(view.status == .awaitingPermission)
    #expect(view.turnStartedAt == 3000)
    #expect(!view.queuePaused)
    #expect(view.provider == nil)
    #expect((view.sideChat == nil) == older)
    guard !older else { return }
    #expect(view.config.first?.id == "mode")
    #expect(view.commands.first?.name == "basic-turn")
    #expect(view.queue.first?.id == "queued-1")
    #expect(view.queue.first?.content == [.text("/permission")])
    #expect(snapshot.entries.count == 3)
  }

  @Test(arguments: [false, true]) func readsHistory(older: Bool) async throws {
    let page = try await ask("sessions.page", older: older) { try await $0.page("session-1", before: 3, from: 1) }
    let sent = samples["sessions.page"]?["result"]
    #expect(unread(sent, page).isEmpty)
    #expect(page.older == nil)
    guard case .user(let user) = ThreadEntry(json: try #require(page.entries.first)) else {
      Issue.record("not a user entry")
      return
    }
    #expect(user.content == [.text("/permission")])
    #expect(user.at == 5000)
    #expect(user.device?.name == (older ? nil : "Phone"))
    if !older {
      guard case .agent(let agent) = ThreadEntry(json: page.entries[1]) else {
        Issue.record("not an agent entry")
        return
      }
      #expect(unread(items(sent?["entries"])[1], agent) == ["kind"])
      #expect(agent.markdown.hasPrefix("I need to run"))
      #expect(!agent.streaming)
    }
    let tool = try tool(page.entries.last)
    #expect(unread(items(sent?["entries"]).last, tool) == ["kind"])
    #expect(tool.status == .completed)
    #expect(tool.content.count == 1)
    #expect(tool.permission == nil)
    #expect(tool.permissionResult != nil)
  }

  @Test(arguments: [false, true]) func readsAnApprovalAndAnswersIt(older: Bool) async throws {
    let requests = try await ask("sessions.requests", older: older) { try await $0.requests("session-1") }
    let sent = samples["sessions.requests"]?["result"]
    #expect(unread(sent, requests).isEmpty)
    #expect(requests.askedAt == (older ? nil : ["tool-1": 4000]))
    #expect(requests.suggestions?.count == (older ? nil : 0))
    let tool = try tool(requests.entries.first)
    #expect(tool.toolKind == .execute)
    #expect(tool.rawInput == "pnpm test --filter login")
    #expect(tool.description == "Runs the login tests")
    let permission = try #require(tool.permission)
    #expect(unread(items(sent?["entries"]).first?["permission"], permission) == [])
    #expect(permission.risky == (older ? nil : false))
    #expect(permission.options.map(\.kind) == [.allowOnce, .allowAlways, .rejectOnce, .rejectAlways])
    try await ask("permissions.respond", older: older) {
      try await $0.respondToPermission(
        "session-1", requestId: permission.requestId, optionId: permission.options[0].id, note: "Only the login tests")
    }
  }
}
