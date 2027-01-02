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
  stepHostId: String? = nil,
  stepState: StepState = .running
) throws -> TaskSummary {
  var steps: [JSONValue] = []
  if let stepSessionId {
    var stepObj: JSONObject = [
      "id": "step-1",
      "name": "Build",
      "state": .string(stepState.rawValue),
      "rounds": .int(1),
      "agentId": "claude-code",
      "sessionId": .string(stepSessionId),
      "startedAt": .double(2_000),
      "endedAt": .null,
    ]
    if let stepHostId { stepObj["hostId"] = .string(stepHostId) }
    steps.append(.object(stepObj))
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
    let pausedTask = try makeOverviewTask(
      id: "t-paused", status: .running, running: false, needsYou: false, error: true)
    let waitingTask = try makeOverviewTask(id: "t-wait", status: .running, running: false, needsYou: true, error: true)
    let activeTask = try makeOverviewTask(id: "t-run", status: .running, running: true, needsYou: false, error: false)

    #expect(OverviewRunningNowLogic.taskGroup(task: pausedTask, nodeNeedsYou: false) == .paused)
    #expect(OverviewRunningNowLogic.taskGroup(task: waitingTask, nodeNeedsYou: false) == .needsYou)
    #expect(OverviewRunningNowLogic.taskGroup(task: activeTask, nodeNeedsYou: false) == .running)

    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(hostId: "mac", tasks: [pausedTask, waitingTask, activeTask])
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
      OverviewRunningNowHostSnapshot(hostId: "mac", sessions: [awaiting, botAwaiting, active])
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
    #expect(
      OverviewRunningNowLogic.botDispatchTargetHostId(request: receivedCrossHost, homeHostId: "host-a") == "host-b")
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
      id: "s-remote", status: .awaitingPermission, attention: .none, permissionCount: 0, origin: .botWork,
      updatedAt: 400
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

@Suite("Home running work")
struct HomeRunningTests {
  @Test func foldedAndExpandedRowsAccountForEveryListedItem() {
    let running = HomeRunning(
      items: [
        .node("mac/pin"), .node("mac/task"), .chat(bot: "mac/b", id: "main"),
        .chat(bot: "mac/b", id: "chat-2"),
        .work(bot: "mac/b", target: "mac", session: nil, title: "Build", updatedAt: 123),
        .work(bot: "mac/b", target: "away", session: "remote", title: "Test", updatedAt: 456), .unlisted,
      ],
      hosts: ["mac"], bots: ["mac/b"], nodes: ["mac/pin", "mac/task"])
    let bot = running.bots["mac/b"]
    #expect(running.total == 7)
    #expect(running.nodes == ["mac/pin", "mac/task"])
    #expect(bot?.chats == ["main", "chat-2"])
    #expect(bot?.work == 1)
    #expect(running.nodes.count + (bot?.total ?? 0) == running.total - 2)
  }

  @Test(arguments: ["mac", "other"])
  func dispatchAndProjectSessionShareOneRow(target: String) throws {
    let job = BotRequest(
      id: "job", botId: "b", title: "Build", targetHostId: target, sessionId: "work", status: .running)
    let work = try makeOverviewSession(id: "work", status: .running, origin: .botWork)
    let items = OverviewRunningNowLogic.collect(
      hosts: ["mac", "other"].map { id in
        OverviewRunningNowHostSnapshot(
          hostId: id, botRequests: id == "mac" ? [job] : [], sessions: id == target ? [work] : [])
      })
    #expect(items.count == 1)
    let jobs = items.filter { $0.group == .running }.map {
      HomeRunning.Item.work(
        bot: "mac/b", target: $0.hostId, session: $0.sessionId, title: job.title, updatedAt: $0.updatedAt)
    }
    let row = "\(target)/work"
    let listed = HomeRunning(items: jobs, hosts: ["mac", "other"], bots: ["mac/b"], nodes: [row])
    #expect(listed.total == 1)
    #expect(listed.nodes == [row])
    #expect(listed.bots["mac/b"]?.total == 0)
    let hidden = HomeRunning(items: jobs, hosts: ["mac", "other"], bots: ["mac/b"], nodes: [])
    #expect(hidden.nodes.isEmpty)
    #expect(hidden.bots["mac/b"]?.work == 1)
  }

  @Test func botKeepsWorkingWhenOnlyTheProjectCountsItsDispatch() throws {
    let running = HomeRunning(
      items: [.work(bot: "mac/b", target: "other", session: "work", title: "Build", updatedAt: 123)],
      hosts: ["mac", "other"], bots: ["mac/b"], nodes: ["other/work"])
    let bot = try #require(running.bots["mac/b"])
    #expect(bot.isWorking)
    #expect(bot.projectWork?.title == "Build")
    #expect(bot.projectWork?.updatedAt == 123)
    #expect(bot.work == 0)
    #expect(bot.total == 0)
    #expect(running.nodes.count == running.total)
    #expect(!HomeRunning.Bot().isWorking)
  }

  @Test func delegatedPermissionRunsUntilItReachesTheUser() throws {
    var work = try makeOverviewSession(
      id: "work", status: .awaitingPermission, attention: .permission, permissionCount: 1, origin: .botWork)
    work.bot = BotSessionRef(botId: "b", role: .work, requestId: "job")
    var job = BotRequest(id: "job", botId: "b", title: "Build", sessionId: "work", status: .running)
    #expect(OverviewRunningNowLogic.sessionGroup(work) == .running)
    #expect(OverviewRunningNowLogic.botDispatchGroup(request: job, targetSession: work) == .running)
    job.status = .waitingUser
    let items = OverviewRunningNowLogic.collect(hosts: [
      OverviewRunningNowHostSnapshot(hostId: "mac", botRequests: [job], sessions: [work])
    ])
    #expect(!items.contains { $0.group == .running })
  }

  @Test(arguments: [false, true])
  func escalationClaimsOnlyItsTargetBeforeRunningDispatches(escalationFirst: Bool) throws {
    let running = BotRequest(
      id: "job", botId: "b", title: "Build", targetHostId: "remote", sessionId: "work", status: .running)
    var approval = running
    approval.id = "ask"
    approval.status = .approvalTimeout
    approval.escalatedEntryId = "permission"
    let local = try makeOverviewSession(id: "work", status: .running)
    let remote = try makeOverviewSession(id: "work", status: .running, origin: .botWork)
    func collect(_ request: BotRequest) -> [String] {
      let home = OverviewRunningNowHostSnapshot(hostId: "mac", botRequests: [running], sessions: [local])
      let target = OverviewRunningNowHostSnapshot(hostId: "remote", botRequests: [request], sessions: [remote])
      return OverviewRunningNowLogic.collect(hosts: escalationFirst ? [target, home] : [home, target]).map(\.id)
    }
    #expect(collect(approval) == ["session:mac/work"])
    approval.supersededBy = "replacement"
    #expect(Set(collect(approval)) == ["botreq:mac/job", "session:mac/work"])
  }

  @Test func dispatchHeldOnlyForBackgroundTasksDoesNotRun() throws {
    let work = try makeOverviewSession(
      id: "work", status: .running, origin: .botWork, phase: "waiting_background", backgroundTasks: 1)
    let job = BotRequest(id: "job", botId: "b", title: "Build", sessionId: "work", status: .running)
    #expect(OverviewRunningNowLogic.botDispatchGroup(request: job, targetSession: work) == nil)
  }

  @Test(arguments: [false, true])
  func remoteWorkflowStepIsDeduplicatedAcrossHostOrder(remoteFirst: Bool) throws {
    let task = try makeOverviewTask(
      id: "t-remote", status: .running, running: true, stepSessionId: "s-step", stepHostId: "worker")
    let remoteStepSession = try makeOverviewSession(id: "s-step", status: .running, origin: .user)
    let owner = OverviewRunningNowHostSnapshot(hostId: "owner", tasks: [task])
    let worker = OverviewRunningNowHostSnapshot(hostId: "worker", sessions: [remoteStepSession])
    let collected = OverviewRunningNowLogic.collect(hosts: remoteFirst ? [worker, owner] : [owner, worker])
    let ids = collected.map(\.id)
    #expect(ids == ["task:owner/t-remote"])
  }
}
