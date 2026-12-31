import Foundation
import Testing

@testable import YuyuKit

struct TaskNeedKindsTests {
  private let project = "/Users/me/habit-tracker"

  private func session(_ id: String, waiting: Bool, parentId: String? = nil, origin: String = "task") throws
    -> SessionSummary
  {
    try JSONValue.object([
      "id": .string(id), "agentId": "claude-code", "projectPath": .string(project), "scratch": false,
      "title": .string(id), "status": .string(waiting ? "awaiting_permission" : "running"),
      "attention": .string(waiting ? "permission" : "none"), "permissionCount": .int(waiting ? 1 : 0),
      "createdAt": 1_000, "updatedAt": 2_000, "parentId": parentId.map(JSONValue.string) ?? nil,
      "origin": .string(origin), "description": nil, "missing": false,
    ]).decode()
  }

  private func task(
    needsYou: Bool = true,
    needKinds: [String]? = nil,
    includeNeedKinds: Bool = true,
    steps: [JSONValue],
    edges: [JSONValue]? = nil
  ) throws -> TaskSummary {
    var obj: JSONObject = [
      "id": "t-1", "projectPath": .string(project), "title": "Export shortcut",
      "workflowId": "feature-development", "workflowName": "Feature development", "status": "running",
      "end": nil, "steps": .array(steps), "at": 2, "needsYou": .bool(needsYou), "error": false, "running": false,
      "branch": "kettu/export-shortcut", "worktreePath": nil, "agents": ["claude-code"], "pinnedAt": nil,
      "archivedAt": nil, "unread": false, "createdAt": 1_000, "updatedAt": 2_000,
    ]
    if let edges { obj["edges"] = .array(edges) }
    if includeNeedKinds, let needKinds {
      obj["needKinds"] = .array(needKinds.map(JSONValue.string))
    }
    return try JSONValue.object(obj).decode()
  }

  private func step(_ id: String, state: String = "needs_you", sessionId: String? = "s-build") -> JSONValue {
    [
      "id": .string(id), "name": .string(id.capitalized), "state": .string(state), "rounds": 1,
      "agentId": "claude-code", "sessionId": sessionId.map(JSONValue.string) ?? nil,
      "startedAt": 1_000, "endedAt": nil,
    ]
  }

  private func buildNode(task: TaskSummary, summaries: [String: SessionSummary]) -> HomeTreeNode {
    let built = HomeTreeBuilder.build(summaries: summaries, tasks: [task.id: task], projects: [])
    return built.nodes.first { $0.id == task.id }!
  }

  @Test func malformedEdgesDoNotHideStepsOrEarlierRounds() throws {
    let buildStep: JSONValue = [
      "id": "build", "name": "Build", "state": "running", "rounds": 2, "sessionId": "later",
      "roundSessions": [["sessionId": "earlier"]], "generatedTitle": "Build again", "startedAt": 100,
    ]
    let summary = try task(steps: [buildStep], edges: [["from": "build", "outcome": "done", "to": 1]])
    #expect(summary.edges == nil)
    #expect(summary.shownWorkflowName == summary.workflowName)
    let build = try #require(summary.steps.first)
    #expect(build.shownName == "Build")
    #expect(build.generatedTitle == "Build again")
    #expect(build.effectiveRoundStartedAt == 100)
    #expect(build.sessionIds == ["earlier", "later"])
  }

  @Test func askingOnlyWithWaitingStepSessionDelegatesToSession() throws {
    let stepSession = try session("s-build", waiting: true)
    let t = try task(needKinds: ["asking"], steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(!node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func askingAndReviewKeepsTaskOwnNeed() throws {
    let stepSession = try session("s-build", waiting: true)
    let reviewSession = try session("s-design", waiting: false)
    let t = try task(
      needKinds: ["asking", "review"],
      steps: [step("design", sessionId: "s-design"), step("build", sessionId: "s-build")]
    )
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession, reviewSession.id: reviewSession])
    #expect(node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 2)
  }

  @Test func questionKeepsTaskOwnNeed() throws {
    let stepSession = try session("s-build", waiting: false)
    let t = try task(needKinds: ["question"], steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func legacyHostWithWaitingStepSessionDelegatesToSession() throws {
    let stepSession = try session("s-build", waiting: true)
    let t = try task(includeNeedKinds: false, steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(t.needKinds == nil)
    #expect(!node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func legacyHostWithoutWaitingStepSessionKeepsTaskOwnNeed() throws {
    let stepSession = try session("s-build", waiting: false)
    let t = try task(includeNeedKinds: false, steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(t.needKinds == nil)
    #expect(node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func unknownNeedKindKeepsTaskOwnNeed() throws {
    let stepSession = try session("s-build", waiting: false)
    let t = try task(needKinds: ["future_kind"], steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(t.needKinds == ["future_kind"])
    #expect(node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func askingOnlyWithUnloadedStepSessionStaysVisible() throws {
    let t = try task(needKinds: ["asking"], steps: [step("build")])
    let node = buildNode(task: t, summaries: [:])
    #expect(node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func askingOnlyWithWaitingSubagentCountsOnce() throws {
    let stepSession = try session("s-build", waiting: false)
    let subagent = try session("s-sub", waiting: true, parentId: "s-build", origin: "subagent")
    let t = try task(needKinds: ["asking"], steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession, subagent.id: subagent])
    #expect(!node.ownWaits)
    #expect(node.needsYou)
    #expect(node.requests == 1)
  }

  @Test func askingOnlyWithLoadedIdleStepSessionClearsStaleTask() throws {
    let stepSession = try session("s-build", waiting: false)
    let t = try task(needKinds: ["asking"], steps: [step("build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(!node.ownWaits)
    #expect(!node.needsYou)
    #expect(node.requests == 0)
  }

  @Test func followedWorkflowWaitingForHumanInputTransitionsToNeedsYou() throws {
    let humanStep: JSONValue = [
      "id": "review", "name": "Review", "state": "needs_you", "rounds": 1,
      "agentId": nil, "sessionId": nil, "startedAt": 1_000, "endedAt": nil,
    ]
    let doneStep = step("build", state: "done", sessionId: "s-build")
    let t = try task(needsYou: true, needKinds: ["review"], steps: [doneStep, humanStep])
    let node = buildNode(task: t, summaries: [:])
    #expect(node.ownWaits)
    #expect(node.needsYou)
    #expect(!node.running)

    // Reuses the waiting task row when present.
    let waitingRow = SessionsSnapshot.Row(
      hostId: "h1", itemId: t.id, isTask: true, title: t.title, steps: [.done, .needsYou],
      waits: true, line: "Review is waiting for you", since: 2_000)
    let fromWaiting = try #require(node.followTaskState(hostId: "h1", waiting: [waitingRow]))
    #expect(fromWaiting.phase == .needsYou)
    #expect(fromWaiting.line == "Review is waiting for you")
    #expect(fromWaiting.since == nil)
    #expect(fromWaiting.count == 1)
    #expect(fromWaiting.steps == [.done, .needsYou])

    // Falls back to the node's own needsYou state when waiting rows are not populated yet.
    let fromNode = try #require(node.followTaskState(hostId: "h1", waiting: []))
    #expect(fromNode.phase == .needsYou)
    #expect(fromNode.line == "Review is waiting for you")
    #expect(fromNode.since == nil)
    #expect(fromNode.count == 1)
    #expect(fromNode.steps == [.done, .needsYou])
  }

  @Test func followedWorkflowWithStepSessionPermissionTransitionsToNeedsYou() throws {
    let stepSession = try session("s-build", waiting: true)
    let t = try task(
      needsYou: true, needKinds: ["asking"], steps: [step("build", state: "needs_you", sessionId: "s-build")])
    let node = buildNode(task: t, summaries: [stepSession.id: stepSession])
    #expect(!node.ownWaits)
    #expect(node.needsYou)

    var sessionRow = SessionsSnapshot.Row(
      hostId: "h1", itemId: "s-build", isTask: false, title: "Build", agentId: "claude-code",
      waits: true, line: "swift test", since: 2_000)
    sessionRow.ask = "Run tests"

    let state = try #require(node.followTaskState(hostId: "h1", waiting: [sessionRow]))
    #expect(state.phase == .needsYou)
    #expect(state.line == "Run tests")
    #expect(state.since == nil)
    #expect(state.steps == [.needsYou])

    // Without a matching child waiting row, still reports waiting with the step prompt.
    let fallback = try #require(node.followTaskState(hostId: "h1", waiting: []))
    #expect(fallback.phase == .needsYou)
    #expect(fallback.line == "Build is waiting for you")
    #expect(fallback.since == nil)
  }

  @Test func followedWorkflowTransitionsBetweenWorkingAndRestingAndIgnoresStaleWaitingRow() throws {
    let runningStep = step("build", state: "running", sessionId: "s-build")
    let runningTaskJSON: JSONObject = [
      "id": "t-1", "projectPath": .string(project), "title": "Export shortcut",
      "workflowId": "feature-development", "workflowName": "Feature development", "status": "running",
      "end": nil, "steps": .array([runningStep]), "at": 1, "needsYou": false, "error": false, "running": true,
      "branch": "kettu/export-shortcut", "worktreePath": nil, "agents": ["claude-code"], "pinnedAt": nil,
      "archivedAt": nil, "unread": false, "createdAt": 1_000, "updatedAt": 2_000,
    ]
    let runningTask: TaskSummary = try JSONValue.object(runningTaskJSON).decode()
    let runningNode = buildNode(task: runningTask, summaries: [:])
    let staleWaitingRow = SessionsSnapshot.Row(
      hostId: "h1", itemId: runningTask.id, isTask: true, title: runningTask.title, steps: [.needsYou],
      waits: true, line: "Stale waiting row", since: 1_500)

    let working = try #require(runningNode.followTaskState(hostId: "h1", waiting: [staleWaitingRow]))
    #expect(working.phase == .working)
    #expect(working.line == "Build")
    #expect(working.since == Date(timeIntervalSince1970: 1))
    #expect(working.steps == [.running])

    var doneTaskJSON = runningTaskJSON
    doneTaskJSON["status"] = "done"
    doneTaskJSON["running"] = false
    doneTaskJSON["steps"] = .array([step("build", state: "done", sessionId: "s-build")])
    let doneTask: TaskSummary = try JSONValue.object(doneTaskJSON).decode()
    let doneNode = buildNode(task: doneTask, summaries: [:])
    let resting = try #require(doneNode.followTaskState(hostId: "h1", waiting: [staleWaitingRow]))
    #expect(resting.phase == .resting)
    #expect(resting.since == nil)
    #expect(resting.steps == [.done])
  }
}
