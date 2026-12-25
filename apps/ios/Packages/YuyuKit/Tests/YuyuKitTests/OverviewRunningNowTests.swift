import Foundation
import Testing

@testable import YuyuKit

private func makeOverviewSession(
  id: String,
  status: SessionStatus = .ready,
  attention: SessionAttention = .none,
  permissionCount: Int = 0,
  origin: SessionOrigin = .user,
  updatedAt: Double = 2_000,
  archivedAt: Double? = nil,
  phase: String? = nil,
  backgroundTasks: Int = 0
) throws -> SessionSummary {
  let json: JSONObject = [
    "id": .string(id),
    "agentId": "claude-code",
    "projectPath": "/repo",
    "scratch": .bool(false),
    "title": .string(id),
    "status": .string(status.rawValue),
    "attention": .string(attention.rawValue),
    "permissionCount": .int(permissionCount),
    "createdAt": .double(1_000),
    "updatedAt": .double(updatedAt),
    "parentId": .null,
    "origin": .string(origin.rawValue),
    "description": .null,
    "missing": .bool(false),
    "branch": .null,
    "pr": .null,
    "model": .null,
    "pinnedAt": .null,
    "archivedAt": archivedAt.map(JSONValue.double) ?? .null,
    "phase": phase.map(JSONValue.string) ?? .null,
    "stillRunning": .object(["commands": .int(backgroundTasks), "subagents": .int(0)]),
  ]
  return try JSONValue.object(json).decode()
}

private func makeOverviewTask(
  id: String,
  status: TaskStatus = .running,
  running: Bool = false,
  needsYou: Bool = false,
  error: Bool = false,
  updatedAt: Double = 3_000,
  stepSessionId: String? = nil,
  stepState: StepState = .running
) throws -> TaskSummary {
  var steps: [JSONValue] = []
  if let stepSessionId {
    steps.append(
      .object([
        "id": "step-1",
        "name": "Build",
        "state": .string(stepState.rawValue),
        "rounds": .int(1),
        "agentId": "claude-code",
        "sessionId": .string(stepSessionId),
        "startedAt": .double(2_000),
        "endedAt": .null,
      ])
    )
  }
  let json: JSONObject = [
    "id": .string(id),
    "projectPath": "/repo",
    "title": .string(id),
    "workflowId": "wf-1",
    "workflowName": "Release",
    "status": .string(status.rawValue),
    "end": .null,
    "steps": .array(steps),
    "at": stepSessionId != nil ? .int(1) : .null,
    "needsYou": .bool(needsYou),
    "error": .bool(error),
    "running": .bool(running),
    "branch": .null,
    "worktreePath": .null,
    "agents": .array([.string("claude-code")]),
    "pinnedAt": .null,
    "archivedAt": .null,
    "unread": .bool(false),
    "createdAt": .double(1_000),
    "updatedAt": .double(updatedAt),
  ]
  return try JSONValue.object(json).decode()
}

@Suite("iPhone Overview Running Now classification")
struct OverviewRunningNowTests {
  @Test func erroredWorkflowIsPausedAndNotCountedAsRunning() throws {
    let pausedTask = try makeOverviewTask(id: "t-paused", status: .running, running: false, needsYou: false, error: true)
    let waitingTask = try makeOverviewTask(id: "t-wait", status: .running, running: false, needsYou: true, error: true)
    let activeTask = try makeOverviewTask(id: "t-run", status: .running, running: true, needsYou: false, error: false)

    #expect(OverviewRunningNowLogic.taskGroup(task: pausedTask, nodeNeedsYou: false) == .paused)
    #expect(OverviewRunningNowLogic.taskGroup(task: waitingTask, nodeNeedsYou: false) == .needsYou)
    #expect(OverviewRunningNowLogic.taskGroup(task: activeTask, nodeNeedsYou: false) == .running)

    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(hostId: "mac", tasks: [pausedTask, waitingTask, activeTask]),
    ])
    #expect(items.map(\.id) == ["task:mac/t-wait", "task:mac/t-run", "task:mac/t-paused"])
    #expect(items.count { $0.group == .running } == 1)
    #expect(items.count { $0.group == .paused } == 1)
  }

  @Test func awaitingPermissionSessionGroupsUnderNeedsYouWithoutPermissionCount() throws {
    let awaiting = try makeOverviewSession(
      id: "s-await", status: .awaitingPermission, attention: .none, permissionCount: 0, origin: .user
    )
    let botAwaiting = try makeOverviewSession(
      id: "s-bot-await", status: .awaitingPermission, attention: .none, permissionCount: 0, origin: .botMain
    )
    let active = try makeOverviewSession(
      id: "s-run", status: .running, attention: .none, permissionCount: 0, origin: .user
    )

    #expect(OverviewRunningNowLogic.sessionWaits(awaiting))
    #expect(OverviewRunningNowLogic.sessionGroup(awaiting, nodeRunning: true) == .needsYou)
    #expect(OverviewRunningNowLogic.sessionGroup(botAwaiting) == .needsYou)
    #expect(OverviewRunningNowLogic.sessionGroup(active) == .running)

    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(hostId: "mac", sessions: [awaiting, botAwaiting, active]),
    ])
    #expect(items.count { $0.group == .needsYou } == 2)
    #expect(items.count { $0.group == .running } == 1)
  }

  @Test func turnHeldOpenForBackgroundTasksIsNotCountedAsRunning() throws {
    let working = try makeOverviewSession(id: "s-work", status: .running, phase: "thinking", backgroundTasks: 1)
    let holding = try makeOverviewSession(
      id: "s-hold", status: .running, phase: "waiting_background", backgroundTasks: 1
    )
    let botHolding = try makeOverviewSession(
      id: "s-bot-hold", status: .running, origin: .botMain, phase: "waiting_background", backgroundTasks: 1
    )

    #expect(OverviewRunningNowLogic.sessionGroup(working) == .running)
    #expect(OverviewRunningNowLogic.sessionGroup(holding) == nil)
    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(hostId: "mac", sessions: [working, holding, botHolding])
    ])
    #expect(items.map(\.id) == ["session:mac/s-work"])

    // The row on Home still runs for what is at work under it.
    let row = { (children: [HomeChild], subagents: [SessionSummary]) in
      OverviewRunningNowLogic.nodeWorks(
        HomeTreeNode(kind: .session(holding), children: children, subagents: subagents))
    }
    #expect(!row([], []))
    #expect(!row([HomeChild(kind: .session(botHolding), level: 1)], []))
    #expect(row([HomeChild(kind: .session(working), level: 1)], []))
    #expect(row([], [working]))
  }

  @Test func activeBotDispatchesCountOnceAcrossHostsAndExcludeQueued() throws {
    let localRunning = BotRequest(
      id: "r-local", botId: "b1", title: "Local work", targetHostId: nil,
      sessionId: "s-local", status: .running, updatedAt: 500
    )
    let receivedCrossHost = BotRequest(
      id: "r-remote", botId: "b1", title: "Remote work", targetHostId: "host-b",
      sessionId: "s-remote", status: .received, updatedAt: 400
    )
    let queued = BotRequest(
      id: "r-queued", botId: "b1", title: "Queued work", targetHostId: "host-b",
      sessionId: nil, status: .queued, updatedAt: 300
    )
    let archived = BotRequest(
      id: "r-archived", botId: "b1", title: "Archived work", targetHostId: nil,
      sessionId: "s-old", status: .running, updatedAt: 200, archivedAt: 250
    )

    let localBotWork = try makeOverviewSession(id: "s-local", status: .running, origin: .botWork, updatedAt: 500)
    let remoteBotWork = try makeOverviewSession(id: "s-remote", status: .running, origin: .botWork, updatedAt: 400)

    #expect(OverviewRunningNowLogic.botDispatchTargetHostId(request: localRunning, homeHostId: "host-a") == "host-a")
    #expect(OverviewRunningNowLogic.botDispatchTargetHostId(request: receivedCrossHost, homeHostId: "host-a") == "host-b")
    #expect(OverviewRunningNowLogic.botDispatchGroup(request: queued) == nil)
    #expect(OverviewRunningNowLogic.botDispatchGroup(request: archived) == nil)

    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(
        hostId: "host-a",
        botRequests: [localRunning, receivedCrossHost, queued, archived],
        sessions: [localBotWork]
      ),
      OverviewRunningNowHostSnapshot(
        hostId: "host-b",
        sessions: [remoteBotWork]
      ),
    ])

    // Both local and cross-host dispatches deduplicate against their botWork sessions; queued & archived are omitted.
    #expect(items.count == 2)
    #expect(items.count { $0.group == .running } == 2)
    #expect(items.map(\.id) == ["botreq:host-a/r-local", "botreq:host-a/r-remote"])
    #expect(items.map(\.hostId) == ["host-a", "host-b"])
  }

  @Test func crossHostBotDispatchDowngradesToNeedsYouWhenTargetSessionAwaitsPermission() throws {
    let remoteReq = BotRequest(
      id: "r-remote", botId: "b1", title: "Remote work", targetHostId: "host-b",
      sessionId: "s-remote", status: .running, updatedAt: 400
    )
    let awaitingRemoteSession = try makeOverviewSession(
      id: "s-remote", status: .awaitingPermission, attention: .none, permissionCount: 0, origin: .botWork, updatedAt: 400
    )

    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(hostId: "host-a", botRequests: [remoteReq]),
      OverviewRunningNowHostSnapshot(hostId: "host-b", sessions: [awaitingRemoteSession]),
    ])

    #expect(items.count == 1)
    #expect(items[0].group == .needsYou)
    #expect(items[0].hostId == "host-b")
  }
}
