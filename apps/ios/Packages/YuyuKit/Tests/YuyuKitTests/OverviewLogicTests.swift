import Foundation
import Testing

@testable import YuyuKit

@Suite("Overview protocol & layout logic")
struct OverviewLogicTests {
  @Test func overviewLinksRetainTheOriginalComputerAndTarget() {
    #expect(OverviewLink(side: .overview, query: [:]) == .root(.overview))
    #expect(OverviewLink(side: .inbox, query: ["item": "msg"]) == .root(.inbox))
    #expect(OverviewLink(side: .inbox, query: ["host": "", "id": "msg"]) == .root(.inbox))
    #expect(
      OverviewLink(side: .inbox, query: ["host": "a", "id": "msg", "session": "old"])
        == .message(host: "a", item: "msg", session: "old"))
    #expect(
      OverviewLink(side: .overview, query: ["host": "b", "itemId": "msg", "sessionId": "s"])
        == .message(host: "b", item: "msg", session: "s"))
    #expect(
      OverviewLink(side: .overview, query: ["host": "b", "id": "s"]) == .session(host: "b", id: "s"))
    #expect(
      OverviewLink(side: .overview, query: ["host": "b", "task": "t"]) == .workflow(host: "b", id: "t"))
    #expect(
      OverviewLink(side: .overview, query: ["host": "b", "routine": "r"]) == .routine(host: "b", id: "r"))
  }


  @Test("TaskSummary decodes optional edges, displayName, and roundStartedAt and degrades on older hosts")
  func taskSummaryDecodingCompatibility() throws {
    let modernJSON = """
      {
        "id": "task-1",
        "projectPath": "/workspace/payments",
        "title": "Coupon stacking",
        "workflowId": "wf-multi",
        "workflowName": "Multi-surface",
        "workflowShortName": "Multi",
        "status": "running",
        "end": null,
        "at": 3,
        "needsYou": true,
        "needKinds": ["review"],
        "error": false,
        "running": true,
        "agents": ["claude-code", "codex"],
        "unread": false,
        "createdAt": 1000,
        "updatedAt": 2000,
        "sendBackLimit": 4,
        "steps": [
          { "id": "rule", "name": "Define rules", "displayName": "定规则", "mode": "review", "state": "done", "rounds": 1, "agentId": "claude-code", "sessionId": "s1", "startedAt": 1000, "endedAt": 1500 },
          { "id": "web", "name": "Web", "displayName": "网页", "mode": "review", "state": "needs_you", "rounds": 2, "agentId": "claude-code", "sessionId": "s2", "startedAt": 1500, "roundStartedAt": 1800, "endedAt": null }
        ],
        "edges": [
          { "from": "rule", "outcome": "Done", "label": "做完", "to": ["web"], "back": false, "taken": 1 },
          { "from": "web", "outcome": "Changes needed", "label": "要改", "to": ["rule"], "back": true, "taken": 1, "limit": 4 }
        ]
      }
      """
    let modern = try JSONDecoder().decode(TaskSummary.self, from: Data(modernJSON.utf8))
    #expect(modern.shownWorkflowName == "Multi")
    #expect(modern.sendBackLimit == 4)
    #expect(modern.steps[0].shownName == "定规则")
    #expect(modern.steps[1].effectiveRoundStartedAt == 1800)
    #expect(modern.edges?.count == 2)
    #expect(modern.edges?[1].isBack == true)
    #expect(modern.edges?[1].takenCount == 1)
    #expect(modern.edges?[1].shownLabel == "要改")

    let legacyJSON = """
      {
        "id": "task-old",
        "projectPath": "/workspace/payments",
        "title": "Legacy task",
        "workflowId": "wf-old",
        "workflowName": "Feature",
        "status": "running",
        "end": null,
        "at": 1,
        "needsYou": false,
        "error": false,
        "running": true,
        "agents": ["codex"],
        "unread": false,
        "createdAt": 1000,
        "updatedAt": 2000,
        "steps": [
          { "id": "s1", "name": "Plan", "state": "done", "rounds": 1, "agentId": "codex", "sessionId": "s1", "startedAt": 1000, "endedAt": 1200 },
          { "id": "s2", "name": "Build", "state": "running", "rounds": 1, "agentId": "codex", "sessionId": "s2", "startedAt": 1200, "endedAt": null }
        ]
      }
      """
    let legacy = try JSONDecoder().decode(TaskSummary.self, from: Data(legacyJSON.utf8))
    #expect(legacy.edges == nil)
    #expect(legacy.sendBackLimit == nil)
    #expect(legacy.steps[0].shownName == "Plan")
    #expect(legacy.steps[1].effectiveRoundStartedAt == 1200)

    var partial = modern
    partial.steps.append(modern.steps[0])
    let layout = OverviewFlowSummaryLayout.of(partial, mode: .compact)
    #expect(layout.nodes.map(\.id) == ["rule", "web"])
  }

  @Test("OverviewFlowSummaryLayout never guesses edges when edges is nil")
  func legacyFlowLayoutProducesNoEdges() throws {
    let json = """
      {
        "id": "t-legacy",
        "projectPath": "/p",
        "title": "Legacy",
        "workflowId": "wf",
        "workflowName": "Feature",
        "status": "running",
        "needsYou": false,
        "error": false,
        "running": true,
        "agents": [],
        "unread": false,
        "createdAt": 1,
        "updatedAt": 2,
        "steps": [
          { "id": "a", "name": "Step A", "state": "done", "rounds": 1 },
          { "id": "b", "name": "Step B", "state": "running", "rounds": 1 },
          { "id": "c", "name": "Step C", "state": "not_reached", "rounds": 0 }
        ]
      }
      """
    let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
    let compact = OverviewFlowSummaryLayout.of(task, mode: .compact)
    #expect(compact.hasTopology == false)
    #expect(compact.nodes.count == 3)
    #expect(compact.edges.isEmpty)
  }

  @Test("OverviewFlowSummaryLayout lays out 3-way parallel fork and send-back arcs")
  func parallelForkAndSendBackLayout() throws {
    let json = """
      {
        "id": "t-fork",
        "projectPath": "/p",
        "title": "Coupon",
        "workflowId": "wf",
        "workflowName": "Multi",
        "status": "running",
        "needsYou": true,
        "error": false,
        "running": true,
        "agents": ["claude-code", "codex"],
        "unread": false,
        "createdAt": 1,
        "updatedAt": 2,
        "sendBackLimit": 3,
        "steps": [
          { "id": "rule", "name": "Rule", "state": "done", "rounds": 1, "agentId": "claude-code" },
          { "id": "api", "name": "API", "state": "done", "rounds": 1, "agentId": "codex" },
          { "id": "web", "name": "Web", "state": "needs_you", "rounds": 1, "agentId": "claude-code" },
          { "id": "app", "name": "App", "state": "running", "rounds": 1, "agentId": "claude-code" },
          { "id": "join", "name": "Join", "state": "not_reached", "rounds": 0 }
        ],
        "edges": [
          { "from": "rule", "outcome": "Done", "to": ["api", "web", "app"], "back": false, "taken": 1 },
          { "from": "api", "outcome": "Done", "to": ["join"], "back": false, "taken": 0 },
          { "from": "web", "outcome": "Done", "to": ["join"], "back": false, "taken": 0 },
          { "from": "app", "outcome": "Done", "to": ["join"], "back": false, "taken": 0 },
          { "from": "join", "outcome": "Mismatch", "label": "对不上", "to": ["rule"], "back": true, "taken": 0, "limit": 3 },
          { "from": "web", "outcome": "Redo", "label": "要改", "to": ["rule"], "back": true, "taken": 1, "limit": 3 }
        ]
      }
      """
    let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
    let compact = OverviewFlowSummaryLayout.of(task, mode: .compact)
    #expect(compact.hasTopology == true)
    #expect(compact.nodes.count == 5)
    // Parallel steps share column 1 on distinct lanes.
    let parallelNodes = compact.nodes.filter { ["api", "web", "app"].contains($0.id) }
    #expect(Set(parallelNodes.map(\.column)) == [1])
    #expect(Set(parallelNodes.map(\.lane)).count == 3)
    // Compact mode draws only taken send-back arcs (1 taken, 1 untaken omitted).
    #expect(compact.edges.filter(\.back).count == 1)

    // Expanded mode draws all send-back arcs with formatted labels.
    let expanded = OverviewFlowSummaryLayout.of(task, mode: .expanded)
    let backLabels = Set(expanded.edges.filter(\.back).compactMap(\.label))
    #expect(backLabels.contains("对不上"))
    #expect(backLabels.contains("要改 1/3"))
  }

  @Test("OverviewFlowSummaryLayout aligns branch continuation to parent lane and routes top back-arc above")
  func branchContinuationKeepsParentLane() throws {
    let json = """
      {
        "id": "t-branch",
        "projectPath": "/p",
        "title": "Coupon",
        "workflowId": "wf",
        "workflowName": "Multi",
        "status": "running",
        "needsYou": true,
        "error": false,
        "running": true,
        "agents": ["claude-code", "codex"],
        "unread": false,
        "createdAt": 1,
        "updatedAt": 2,
        "steps": [
          { "id": "rule", "name": "Rule", "state": "done", "rounds": 1 },
          { "id": "api", "name": "API", "state": "done", "rounds": 1 },
          { "id": "web", "name": "Web", "state": "needs_you", "rounds": 1 },
          { "id": "app", "name": "App", "state": "running", "rounds": 1 },
          { "id": "load", "name": "Load", "state": "running", "rounds": 1 },
          { "id": "join", "name": "Join", "state": "not_reached", "rounds": 0 }
        ],
        "edges": [
          { "from": "rule", "outcome": "Done", "to": ["api", "web", "app"], "back": false, "taken": 1 },
          { "from": "api", "outcome": "Done", "to": ["load"], "back": false, "taken": 1 },
          { "from": "load", "outcome": "Fast", "to": ["join"], "back": false, "taken": 0 },
          { "from": "web", "outcome": "Done", "to": ["join"], "back": false, "taken": 0 },
          { "from": "app", "outcome": "Done", "to": ["join"], "back": false, "taken": 0 },
          { "from": "load", "outcome": "Too slow", "to": ["api"], "back": true, "taken": 0, "limit": 3 }
        ]
      }
      """
    let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
    let expanded = OverviewFlowSummaryLayout.of(task, mode: .expanded)
    let byId = Dictionary(uniqueKeysWithValues: expanded.nodes.map { ($0.id, $0) })
    let api = try #require(byId["api"])
    let load = try #require(byId["load"])
    let web = try #require(byId["web"])
    #expect(abs(load.y - api.y) < 0.5)
    #expect(load.y < web.y)
    let backEdge = try #require(expanded.edges.first { $0.back && $0.from == "load" && $0.to == "api" })
    #expect(backEdge.points[1].y < api.y)
  }

  @Test("Auto-archive summary stays visible in Inbox when backing session is archived")
  func autoArchiveSummaryVisibility() throws {
    let summaryItem = AgentInboxItem(
      id: "m-auto",
      sessionId: "s-archived",
      kind: .report,
      renderKind: .question,
      title: "Login flash fixed",
      taskTitle: "Fix login flash",
      createdAt: 1000,
      updatedAt: 1000,
      unread: true,
      autoArchiveSummary: true,
      notDone: "Hero image still jitters",
      sessionArchived: true
    )
    let normalItem = AgentInboxItem(
      id: "m-normal",
      sessionId: "s-archived",
      kind: .report,
      renderKind: .question,
      title: "Old update",
      taskTitle: "Fix login flash",
      createdAt: 900,
      updatedAt: 900,
      unread: false
    )
    var reducer = AgentInboxReducerState()
    reducer.applyList(hostId: "h1", items: [summaryItem, normalItem], muted: [])

    let threads = reducer.senderThreads(isSessionArchived: { _, sid in sid == "s-archived" })
    #expect(threads.count == 1)
    #expect(threads[0].latest.id == "m-auto")
    #expect(threads[0].latest.notDone == "Hero image still jitters")
  }

  @Test("SessionSummary decodes optional autoArchived metadata")
  func sessionAutoArchivedDecoding() throws {
    let json = """
      {
        "id": "s1",
        "agentId": "claude-code",
        "projectPath": "/repo",
        "scratch": false,
        "status": "ready",
        "attention": "none",
        "permissionCount": 0,
        "createdAt": 100,
        "updatedAt": 200,
        "origin": "user",
        "missing": false,
        "archivedAt": 250,
        "autoArchived": { "at": 250, "inboxItemId": "in-1" }
      }
      """
    let summary = try JSONDecoder().decode(SessionSummary.self, from: Data(json.utf8))
    #expect(summary.autoArchived?.at == 250)
    #expect(summary.autoArchived?.inboxItemId == "in-1")
  }

  @Test("Overview cannot reply to archived or read-only sessions, or stop a later turn")
  func sessionActionIdentity() throws {
    let json = """
      {
        "id":"s", "agentId":"a", "projectPath":"/repo", "scratch":false, "status":"running",
        "attention":"none", "permissionCount":0, "createdAt":1, "updatedAt":2, "origin":"user", "missing":false
      }
      """
    let old = try JSONDecoder().decode(SessionSummary.self, from: Data(json.utf8))
    #expect(old.acceptsOverviewReply)
    #expect(old.matchesOverviewTurn(old))
    var current = old
    current.updatedAt += 1
    #expect(!current.matchesOverviewTurn(old))
    current.turnStartedAt = 10
    let shown = current
    current.updatedAt += 1
    #expect(current.matchesOverviewTurn(shown))
    current.turnStartedAt = 20
    #expect(!current.matchesOverviewTurn(shown))
    current.archivedAt = 40
    #expect(!current.acceptsOverviewReply)
    current.archivedAt = nil
    for origin in [SessionOrigin.subagent, .botWork] {
      current.origin = origin
      #expect(!current.acceptsOverviewReply)
    }
  }

  @Test("OverviewAwayTracker activates after 15-minute threshold and suppresses dismissed batch")
  func awayTrackerLifecycle() {
    var tracker = OverviewAwayTracker()
    tracker.didLeaveForeground(at: 1_000)
    // Short leave (10 min < 15 min threshold): does not activate.
    tracker.didBecomeActive(at: 601_000)
    #expect(tracker.activeBatchKey(waitingIds: ["w1"], summaryIds: ["m1"]) == nil)

    // Leave for 20 minutes: activates.
    tracker.didLeaveForeground(at: 100_000)
    tracker.didBecomeActive(at: 1_300_000)
    let key = tracker.activeBatchKey(waitingIds: ["w1"], summaryIds: ["m1"])
    #expect(key != nil)
    #expect(tracker.awayDurationMs == 1_200_000)

    // Dismissing hides the same batch even if re-triggered with identical items.
    tracker.dismiss(batchKey: key!)
    #expect(tracker.activeBatchKey(waitingIds: ["w1"], summaryIds: ["m1"]) == nil)

    tracker.didLeaveForeground(at: 2_000_000)
    tracker.didBecomeActive(at: 3_200_000)
    #expect(tracker.activeBatchKey(waitingIds: ["w1"], summaryIds: ["m1"]) == nil)
    // New item in batch surfaces again.
    #expect(tracker.activeBatchKey(waitingIds: ["w1", "w2"], summaryIds: ["m1"]) != nil)
  }

  @Test("TaskFlowLayout keeps 2-step parallel branch in its parent column and routes joins clear of all boxes")
  func verticalFlowchartKeepsParallelBranchColumnAndAvoidsBoxes() throws {
    let workflowJSON = """
      {
        "format": 1,
        "name": "Multi-surface",
        "description": "Three-way parallel workflow where one branch has two steps.",
        "locales": {},
        "sendBackLimit": 3,
        "steps": [
          { "id": "rule", "name": "Rules", "prompt": "Define rules.", "by": "agent", "handIn": "document", "outcomes": [{ "name": "Done", "to": ["api", "web", "app"] }], "youReview": true, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "api", "name": "Backend", "prompt": "Build API.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["load"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "web", "name": "Web", "prompt": "Build Web.", "by": "agent", "handIn": "document", "outcomes": [{ "name": "Done", "to": ["join"] }], "youReview": true, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "app", "name": "Mobile", "prompt": "Build Mobile.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["join"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "load", "name": "Load test", "prompt": "Run load test.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Fast", "to": ["join"] }, { "name": "Too slow", "to": ["api"], "limit": 3 }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "join", "name": "Integration", "prompt": "Integrate.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Pass", "to": [], "end": "done" }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } }
        ]
      }
      """
    let workflow = try JSONDecoder().decode(Workflow.self, from: Data(workflowJSON.utf8))

    for metrics in [TaskFlowLayout.Metrics.standard, TaskFlowLayout.Metrics.compact] {
      let layout = TaskFlowLayout.of(workflow, metrics: metrics) { _ in 44 }
      let byId = Dictionary(uniqueKeysWithValues: layout.nodes.map { ($0.id, $0) })
      let api = try #require(byId["api"])
      let load = try #require(byId["load"])
      let web = try #require(byId["web"])
      let app = try #require(byId["app"])
      let join = try #require(byId["join"])

      // Load test stays strictly in Backend's column and width, NOT centered under Web.
      #expect(abs(load.x - api.x) < 0.5)
      #expect(abs(load.width - api.width) < 0.5)
      #expect(load.x + load.width < web.x)
      #expect(load.row == api.row + 1)
      #expect(join.row == load.row + 1)

      // Every join edge (load -> join, web -> join, app -> join) must not cut through any other box.
      let joinEdges = layout.edges.filter { !$0.back && $0.to == "join" }
      #expect(joinEdges.count == 3)
      for edge in joinEdges {
        for i in 0..<(edge.points.count - 1) {
          let a = edge.points[i]
          let b = edge.points[i + 1]
          let segMinX = min(a.x, b.x)
          let segMaxX = max(a.x, b.x)
          let segMinY = min(a.y, b.y)
          let segMaxY = max(a.y, b.y)
          for node in layout.nodes where node.id != edge.from && node.id != edge.to {
            // Strict interior intersection check (inset 1pt so touching borders doesn't false-trigger).
            let overlapsX = segMaxX > node.x + 1 && segMinX < node.x + node.width - 1
            let overlapsY = segMaxY > node.y + 1 && segMinY < node.y + node.height - 1
            #expect(!(overlapsX && overlapsY), "Edge \(edge.id) crossed box \(node.id)")
          }
        }
      }
      // Web and Mobile join directly down their clear corridors rather than detouring left of Backend.
      let webJoin = try #require(joinEdges.first { $0.from == "web" })
      let appJoin = try #require(joinEdges.first { $0.from == "app" })
      #expect(webJoin.points.allSatisfy { $0.x >= web.x })
      #expect(appJoin.points.allSatisfy { $0.x >= join.x && $0.x <= app.x + app.width })
    }
  }

  @Test("OverviewFlowSummaryLayout routes skip-column forward edge above intermediate steps with label")
  func horizontalSkipBridgeRoutesAboveWithLabel() throws {
    let json = """
      {
        "id": "t-skip",
        "projectPath": "/p",
        "title": "Onboarding",
        "workflowId": "wf",
        "workflowName": "Feature",
        "status": "running",
        "needsYou": false,
        "error": false,
        "running": true,
        "agents": ["claude-code"],
        "unread": false,
        "createdAt": 1,
        "updatedAt": 2,
        "steps": [
          { "id": "look", "name": "Research", "state": "done", "rounds": 1 },
          { "id": "draw", "name": "Design", "state": "done", "rounds": 1 },
          { "id": "plan", "name": "Plan", "state": "done", "rounds": 1 },
          { "id": "make", "name": "Build", "state": "running", "rounds": 2 }
        ],
        "edges": [
          { "from": "look", "outcome": "Design", "to": ["draw"], "back": false, "taken": 1 },
          { "from": "look", "outcome": "Small change", "label": "小改动", "to": ["make"], "back": false, "taken": 0 },
          { "from": "draw", "outcome": "Done", "to": ["plan"], "back": false, "taken": 1 },
          { "from": "plan", "outcome": "Done", "to": ["make"], "back": false, "taken": 1 }
        ]
      }
      """
    let task = try JSONDecoder().decode(TaskSummary.self, from: Data(json.utf8))
    let expanded = OverviewFlowSummaryLayout.of(task, mode: .expanded)
    let draw = try #require(expanded.nodes.first { $0.id == "draw" })
    let skipEdge = try #require(expanded.edges.first { !$0.back && $0.from == "look" && $0.to == "make" })
    #expect(skipEdge.label == "小改动")
    #expect(skipEdge.points[2].y < draw.y)
  }

  @Test("Overview reviews the newest open hand-off even when a report followed it")
  func waitingHandOff() throws {
    func item(_ id: String, _ kind: AgentInboxKind) -> AgentInboxItem {
      AgentInboxItem(
        id: id, sessionId: "s", kind: kind, renderKind: .question, title: id, taskTitle: "Task",
        createdAt: 1, updatedAt: 1, unread: true)
    }
    var thread = InboxSenderThread(
      hostId: "h", sender: AgentInboxSender(kind: .session, id: "s"), latest: item("report", .report),
      earlier: [item("archived", .handOff), item("open", .handOff), item("older", .handOff)],
      isMuted: false, supportsSenderActions: false)
    let waiting = try #require(OverviewWaitingDeduplicator.waitingThread(thread) { $0.id == "archived" })
    #expect(waiting.latest.id == "open")
    #expect(waiting.earlier.map(\.id) == ["report", "archived", "older"])
    #expect(OverviewWaitingDeduplicator.waitingThread(thread) { _ in true } == nil)
    thread.isMuted = true
    #expect(OverviewWaitingDeduplicator.waitingThread(thread) { _ in false } == nil)
  }

  private var workflowEntry: DeferredWorkflowAnswerCoordinator.PendingEntry {
    .init(
      key: "h/t/r", hostId: "h", taskId: "t", roundId: "r", title: "Review",
      actionLabel: "Approve", waitingMessage: "Sending in 5s", phase: .waiting)
  }

  @Test @MainActor
  func cancelledWorkflowApprovalDoesNotSend() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    let need = TaskNeed.review(stepId: "step", roundId: "r")
    var reservations = 0
    var sends = 0
    let result = await coordinator.submit(
      workflowEntry, need: need, answer: .review(approve: true), mayAllow: { false }, currentNeeds: { [need] },
      reserve: { reservations += 1; return true }, send: { sends += 1 })
    #expect(result == .cancelled)
    #expect(reservations == 0)
    #expect(coordinator.pending.isEmpty)
    await coordinator.flushAll()
    #expect(sends == 0)
  }

  @Test @MainActor
  func workflowRoundAnsweredDuringAuthenticationDoesNotSend() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    let need = TaskNeed.person(stepId: "step", roundId: "r")
    var open = [need]
    var sends = 0
    let result = await coordinator.submit(
      workflowEntry, need: need, answer: .outcome("Continue"),
      mayAllow: {
        await Task.yield()
        open = [.person(stepId: "step", roundId: "next")]
        return true
      },
      currentNeeds: { open },
      reserve: { Issue.record("An answered round must not be reserved"); return false },
      send: { sends += 1 })
    #expect(result == .handled)
    #expect(coordinator.pending.isEmpty)
    await coordinator.flushAll()
    #expect(sends == 0)
  }

  @Test @MainActor
  func undoWithinFiveSecondsOfWorkflowApprovalDoesNotSend() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    let need = TaskNeed.review(stepId: "step", roundId: "r")
    var checks = 0
    var reserved = false
    var sends = 0
    let result = await coordinator.submit(
      workflowEntry, need: need, answer: .review(approve: true),
      mayAllow: {
        checks += 1
        await Task.yield()
        #expect(!reserved)
        #expect(coordinator.pending.isEmpty)
        return true
      },
      currentNeeds: { [need] }, reserve: { reserved = true; return true },
      send: { sends += 1 }, onUndo: { reserved = false })
    #expect(result == .scheduled)
    #expect(checks == 1)
    #expect(reserved)
    #expect(DeferredWorkflowAnswerCoordinator.holdSeconds == 5)
    #expect(coordinator.pending[workflowEntry.key]?.phase == .waiting)
    let undone = coordinator.undo(key: workflowEntry.key)
    #expect(undone)
    await coordinator.flushAll()
    #expect(!reserved)
    #expect(sends == 0)
  }

  @Test("A second tap during Undo cannot replace the answer or its note")
  @MainActor
  func deferredAnswerKeepsFirstChoice() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    var answers: [String] = []
    for text in ["Send back with note", "Approve"] {
      coordinator.schedule(
        key: "h/t/r", hostId: "h", taskId: "t", roundId: "r", title: "Review",
        actionLabel: text, waitingMessage: text, send: { answers.append(text) })
    }
    #expect(coordinator.pending["h/t/r"]?.actionLabel == "Send back with note")
    await coordinator.flush(hostId: "h")
    #expect(answers == ["Send back with note"])
  }

  @Test("An expired background hold dismisses Undo and never sends on the next flush")
  @MainActor
  func deferredAnswerExpiredBeforeSend() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    var dismissed: [String] = []
    var sends = 0
    var undos = 0
    coordinator.onToastDismiss = { dismissed.append($0) }
    coordinator.schedule(
      key: "h/t/r", hostId: "h", taskId: "t", roundId: "r", title: "Review",
      actionLabel: "Accept", waitingMessage: "Waiting", send: { sends += 1 }, onUndo: { undos += 1 })
    coordinator.markExpiredInBackground(reason: "Expired")
    await coordinator.flushAll()
    #expect(dismissed == ["h/t/r"])
    #expect(sends == 0)
    #expect(undos == 1)
    #expect(coordinator.consumeDeferredFailures().map(\.reason) == ["Expired"])
  }

  @Test("Removing a pairing discards only its pending answers and its deferred failures")
  @MainActor
  func discardHostAnswers() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    coordinator.isForeground = false
    var sent: [String] = []
    var undone: [String] = []
    for host in ["old", "current"] {
      coordinator.schedule(
        key: "\(host)/t/r", hostId: host, taskId: "t", roundId: "r", title: "Review",
        actionLabel: "Accept", waitingMessage: "Waiting", send: { sent.append(host) },
        onUndo: { undone.append(host) })
    }
    coordinator.invalidate(hostId: "old", reason: "Offline")
    #expect(coordinator.deferredForegroundFailures.count == 1)
    coordinator.discard(hostId: "old")
    #expect(coordinator.consumeDeferredFailures().isEmpty)
    await coordinator.flushAll()
    #expect(sent == ["current"])
    #expect(undone == ["old"])
  }

  @Test("A late receipt from a removed pairing cannot complete a new answer under the same key")
  @MainActor
  func deferredAnswerLateReceipt() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    var completed: [String] = []
    coordinator.schedule(
      key: "h/t/r", hostId: "h", taskId: "t", roundId: "r", title: "Old",
      actionLabel: "Approve", waitingMessage: "Waiting",
      send: {
        coordinator.discard(hostId: "h")
        coordinator.schedule(
          key: "h/t/r", hostId: "h", taskId: "t", roundId: "r", title: "New",
          actionLabel: "Send back", waitingMessage: "Waiting", send: {},
          onSuccess: { completed.append("new") })
      },
      onSuccess: { completed.append("old") })
    await coordinator.flushAll()
    #expect(completed.isEmpty)
    #expect(coordinator.pending["h/t/r"]?.title == "New")
    await coordinator.flushAll()
    #expect(completed == ["new"])
  }

  @Test("DeferredWorkflowAnswerCoordinator flushes immediately on background and sends exactly once")
  @MainActor
  func deferredAnswerFlushesOnceOnBackground() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    var sendCount = 0
    var completed = false

    coordinator.schedule(
      key: "h1/t1/r1",
      hostId: "h1",
      taskId: "t1",
      roundId: "r1",
      title: "Coupon stacking rules",
      actionLabel: "Approve",
      waitingMessage: "Sending approval in 5s",
      holdDuration: .seconds(5),
      send: {
        sendCount += 1
        try? await Task.sleep(for: .milliseconds(25))
      },
      onSuccess: {
        completed = true
      }
    )

    // Still waiting during undo window; nothing sent yet.
    #expect(coordinator.pending["h1/t1/r1"]?.phase == .waiting)
    #expect(sendCount == 0)

    // Leaving foreground flushes immediately and sends exactly once.
    coordinator.isForeground = false
    await coordinator.flushAll()
    #expect(sendCount == 1)
    #expect(completed)
    #expect(coordinator.pending.isEmpty)

    // Repeated flushes or undo after send never trigger a duplicate request.
    await coordinator.flushAll()
    #expect(coordinator.undo(key: "h1/t1/r1") == false)
    #expect(sendCount == 1)
  }

  @Test("DeferredWorkflowAnswerCoordinator cancels cleanly on Undo and never sends")
  @MainActor
  func deferredAnswerUndoPreventsSend() async {
    let coordinator = DeferredWorkflowAnswerCoordinator()
    var sendCount = 0
    var undoCount = 0

    coordinator.schedule(
      key: "h1/t1/r1",
      hostId: "h1",
      taskId: "t1",
      roundId: "r1",
      title: "Coupon stacking rules",
      actionLabel: "Approve",
      waitingMessage: "Sending approval in 5s",
      holdDuration: .milliseconds(60),
      send: {
        sendCount += 1
      },
      onUndo: {
        undoCount += 1
      }
    )

    let didUndo = coordinator.undo(key: "h1/t1/r1")
    #expect(didUndo)
    #expect(undoCount == 1)
    #expect(coordinator.pending.isEmpty)

    // Wait past the original hold window and flush as if backgrounded.
    try? await Task.sleep(for: .milliseconds(90))
    await coordinator.flushAll()
    #expect(sendCount == 0)
  }

  @Test("DeferredWorkflowAnswerCoordinator records background failure and restores waiting state")
  @MainActor
  func deferredAnswerBackgroundFailureSurfacesOnForeground() async {
    struct Boom: LocalizedError {
      var errorDescription: String? { "Connection lost" }
    }

    let coordinator = DeferredWorkflowAnswerCoordinator()
    var undoCalled = false

    coordinator.schedule(
      key: "h1/t1/r1",
      hostId: "h1",
      taskId: "t1",
      roundId: "r1",
      title: "Coupon stacking rules",
      actionLabel: "Approve",
      waitingMessage: "Sending approval in 5s",
      holdDuration: .seconds(5),
      send: {
        throw Boom()
      },
      onUndo: {
        undoCalled = true
      }
    )

    coordinator.isForeground = false
    await coordinator.flushAll()

    #expect(undoCalled)
    #expect(coordinator.pending.isEmpty)
    let failures = coordinator.consumeDeferredFailures()
    #expect(failures.count == 1)
    #expect(failures.first?.title == "Coupon stacking rules")
    #expect(failures.first?.reason == "Connection lost")
    #expect(coordinator.consumeDeferredFailures().isEmpty)
  }

  @Test("OverviewWaitingDeduplicator collapses duplicates across sessions, tasks, and routines")
  func waitingCountsDeduplicateAcrossSources() {
    let blocking: [OverviewWaitingKey] = [
      // Same session with two pending asks -> 1
      .session(hostId: "mac", sessionId: "s-1"),
      .session(hostId: "mac", sessionId: "s-1"),
      // Workflow task waiting on review -> 1
      .task(hostId: "mac", taskId: "t-1"),
      // Routine run waiting on command -> 1
      .routine(hostId: "mac", routineId: "r-sweep"),
    ]
    let handOffs: [OverviewWaitingKey] = [
      // Same workflow task also sent a hand-off Inbox item -> deduplicated!
      OverviewWaitingKey.fromInboxSender(
        hostId: "mac",
        sender: AgentInboxSender(kind: .session, id: "s-step"),
        taskId: "t-1",
        routineId: nil,
        sessionId: "s-step"
      ),
      // Same routine also sent a hand-off Inbox item -> deduplicated!
      OverviewWaitingKey.fromInboxSender(
        hostId: "mac",
        sender: AgentInboxSender(kind: .routine, id: "r-sweep"),
        taskId: nil,
        routineId: "r-sweep",
        sessionId: "s-sweep"
      ),
      // Distinct routine hand-off not in blocking requests -> counted once!
      OverviewWaitingKey.fromInboxSender(
        hostId: "box",
        sender: AgentInboxSender(kind: .routine, id: "r-deps"),
        taskId: nil,
        routineId: "r-deps",
        sessionId: "g-box-deps"
      ),
    ]

    let unique = OverviewWaitingDeduplicator.uniqueKeys(blocking: blocking, handOffs: handOffs)
    #expect(unique.count == 4)
    #expect(
      unique == [
        .session(hostId: "mac", sessionId: "s-1"),
        .task(hostId: "mac", taskId: "t-1"),
        .routine(hostId: "mac", routineId: "r-sweep"),
        .routine(hostId: "box", routineId: "r-deps"),
      ])
  }

  @Test("TaskFlowLayout adaptive metrics widen columns when room allows on iPad")
  func adaptiveMetricsUseWiderColumnsOnTablet() throws {
    let workflowJSON = """
      {
        "format": 1,
        "name": "Multi-surface",
        "description": "Three-way parallel workflow.",
        "locales": {},
        "sendBackLimit": 3,
        "steps": [
          { "id": "rule", "name": "Rules", "prompt": "Define.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["api", "web", "app"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "api", "name": "Backend", "prompt": "API.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["load"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "web", "name": "Web", "prompt": "Web.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["join"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "app", "name": "Mobile", "prompt": "Mobile.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["join"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "load", "name": "Load test", "prompt": "Load.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Fast", "to": ["join"] }, { "name": "Too slow", "to": ["api"], "limit": 3 }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "join", "name": "Integration", "prompt": "Join.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Pass", "to": [], "end": "done" }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } }
        ]
      }
      """
    let workflow = try JSONDecoder().decode(Workflow.self, from: Data(workflowJSON.utf8))
    let iPadMetrics = TaskFlowLayout.Metrics.adaptive(forAvailableWidth: 584, workflow: workflow)
    let phoneMetrics = TaskFlowLayout.Metrics.adaptive(forAvailableWidth: 337, workflow: workflow)
    #expect(iPadMetrics.narrow >= 135)
    #expect(iPadMetrics.narrow > phoneMetrics.narrow)
    #expect(phoneMetrics.narrow == TaskFlowLayout.Metrics.compact.narrow)
  }

  @Test("OverviewDocumentExcerpt strips duplicate heading and extracts opening paragraph")
  func documentExcerptExtractsOpeningParagraph() {
    let md = """
      # Web checkout mockup

      Select up to **two coupons** directly on the checkout page without navigating away to a separate wallet view.

      - Entry point: inline row right above the order total
      - Incompatible coupons dim automatically with a short reason

      ## Edge cases

      Refunds split proportionally across items.
      """
    let excerpt = OverviewDocumentExcerpt.extract(markdown: md, title: "Web checkout mockup")
    #expect(excerpt != nil)
    #expect(excerpt?.contains("# Web checkout") == false)
    #expect(excerpt?.contains("Select up to two coupons directly") == true)
    #expect(excerpt?.contains("Entry point") == true)
    #expect(excerpt?.contains("Refunds split") == false)
  }

  @Test("HostClient.resumeInterrupted calls sessions.resumeInterrupted and decodes resumed")
  func resumeInterruptedCallsHostMethod() async throws {
    final class StubChannel: HostChannel, @unchecked Sendable {
      var lastMethod: String?
      var lastParams: JSONValue?
      func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        lastMethod = method
        lastParams = params
        return ["resumed": true]
      }
      func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
    }
    let ch = StubChannel()
    let client = HostClient(channel: ch)
    let resumed = try await client.resumeInterrupted("s-cut-1")
    #expect(resumed == true)
    #expect(ch.lastMethod == "sessions.resumeInterrupted")
    #expect(ch.lastParams?["sessionId"]?.stringValue == "s-cut-1")
  }

  @Test("TaskFlowLayout keeps back-edge count labels and skip pills clear of lines, boxes, and canvas edges")
  func verticalFlowLabelsClearLinesBoxesAndCanvasEdges() throws {
    // 1) 3-way parallel workflow with send-back count labels on both left and right sides.
    let forkJSON = """
      {
        "format": 1,
        "name": "Multi-surface",
        "description": "Three-way parallel workflow.",
        "locales": {},
        "sendBackLimit": 3,
        "steps": [
          { "id": "rule", "name": "Rules", "prompt": "Define.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["api", "web", "app"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "api", "name": "Backend", "prompt": "API.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["load"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "web", "name": "Web", "prompt": "Web.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["join"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "app", "name": "Mobile", "prompt": "Mobile.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["join"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "load", "name": "Load test", "prompt": "Load.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Fast", "to": ["join"] }, { "name": "Too slow", "to": ["api"], "limit": 3 }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "join", "name": "Integration", "prompt": "Join.", "by": "you", "handIn": "outcome", "outcomes": [{ "name": "Pass", "to": ["check"] }, { "name": "Mismatch", "to": ["rule"], "limit": 3 }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "check", "name": "Review", "prompt": "Review.", "by": "you", "handIn": "outcome", "outcomes": [{ "name": "Approve", "to": [], "end": "done" }, { "name": "Changes", "to": ["join"], "limit": 3 }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } }
        ]
      }
      """
    let forkWorkflow = try JSONDecoder().decode(Workflow.self, from: Data(forkJSON.utf8))
    let forkLabel: (String, [String], Bool) -> String = { _, outcomes, back in
      let name = outcomes.joined(separator: " / ")
      if back && (name == "Too slow" || name == "Changes") { return "\(name) 1/3" }
      return name
    }
    let forkMetrics = TaskFlowLayout.Metrics.adaptive(
      forAvailableWidth: 353, workflow: forkWorkflow, edgeLabel: forkLabel)
    let forkLayout = TaskFlowLayout.of(forkWorkflow, metrics: forkMetrics, edgeLabel: forkLabel) { _ in 38 }

    let tooSlow = try #require(forkLayout.edges.first { $0.back && $0.outcomes == ["Too slow"] })
    let changes = try #require(forkLayout.edges.first { $0.back && $0.outcomes == ["Changes"] })
    // Left back-edge label sits strictly inside canvas and >= 6pt left of its dashed lane.
    #expect(tooSlow.labelFrame.minX >= forkMetrics.pad - 0.5)
    #expect(tooSlow.labelFrame.maxX <= tooSlow.label.x - 5.5)
    // Right back-edge label sits >= 6pt right of its dashed lane and strictly inside right canvas edge.
    #expect(changes.labelFrame.minX >= changes.label.x + 5.5)
    #expect(changes.labelFrame.maxX <= forkLayout.width - forkMetrics.pad + 0.5)
    for edge in forkLayout.edges where edge.back {
      for node in forkLayout.nodes {
        let nodeRect = CGRect(x: node.x, y: node.y, width: node.width, height: node.height)
        #expect(!edge.labelFrame.intersects(nodeRect), "Back label \(edge.id) collided with node \(node.id)")
      }
    }

    // 2) Linear workflow with left skip-edge ("Small change") and right send-back ("Changes 1/3").
    let skipJSON = """
      {
        "format": 1,
        "name": "Feature",
        "description": "Skip and send-back.",
        "locales": {},
        "sendBackLimit": 3,
        "steps": [
          { "id": "look", "name": "Research", "prompt": "Look.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Design", "to": ["draw"] }, { "name": "Small change", "to": ["make"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "draw", "name": "Design", "prompt": "Draw.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["plan"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "plan", "name": "Plan", "prompt": "Plan.", "by": "agent", "handIn": "note", "outcomes": [{ "name": "Done", "to": ["make"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "make", "name": "Build", "prompt": "Build.", "by": "you", "handIn": "outcome", "outcomes": [{ "name": "Done", "to": ["check"] }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } },
          { "id": "check", "name": "Review", "prompt": "Review.", "by": "you", "handIn": "outcome", "outcomes": [{ "name": "Approve", "to": [], "end": "done" }, { "name": "Changes", "to": ["make"], "limit": 3 }], "youReview": false, "reviewOf": [], "tools": { "mcp": [], "skills": [] } }
        ]
      }
      """
    let skipWorkflow = try JSONDecoder().decode(Workflow.self, from: Data(skipJSON.utf8))
    let skipMetrics = TaskFlowLayout.Metrics.adaptive(
      forAvailableWidth: 353, workflow: skipWorkflow, edgeLabel: forkLabel)
    let skipLayout = TaskFlowLayout.of(skipWorkflow, metrics: skipMetrics, edgeLabel: forkLabel) { _ in 38 }
    let smallChange = try #require(skipLayout.edges.first { !$0.back && $0.outcomes == ["Small change"] })
    let skipChanges = try #require(skipLayout.edges.first { $0.back && $0.outcomes == ["Changes"] })
    // "Small change" pill clears left canvas edge AND every step box on its right.
    #expect(smallChange.labelFrame.minX >= skipMetrics.pad - 0.5)
    for node in skipLayout.nodes {
      #expect(smallChange.labelFrame.maxX <= node.x - 6)
    }
    #expect(skipChanges.labelFrame.minX >= skipChanges.label.x + 5.5)
    #expect(skipChanges.labelFrame.maxX <= skipLayout.width - skipMetrics.pad + 0.5)
  }

  @Test("OverviewFlowSummaryLayout sizes compact, expanded, and legacy boxes to fit localized labels")
  func horizontalBoxesGrowForLocalizedRoundLabels() throws {
    let baseSteps = """
      [
        { "id": "api", "name": "Backend", "state": "done", "rounds": 2, "agentId": "codex" },
        { "id": "load", "name": "Load test", "state": "done", "rounds": 2, "agentId": "codex" },
        { "id": "web", "name": "Web", "state": "needs_you", "rounds": 1, "agentId": "claude-code" }
      ]
      """
    let edgesJSON = """
      [
        { "from": "api", "outcome": "Done", "to": ["load"], "back": false, "taken": 2 },
        { "from": "load", "outcome": "Too slow", "to": ["api"], "back": true, "taken": 1, "limit": 3 }
      ]
      """
    let withEdges = try JSONDecoder().decode(
      TaskSummary.self,
      from: Data(
        """
        {
          "id": "t-w", "projectPath": "/p", "title": "Coupon", "workflowId": "wf", "workflowName": "Multi",
          "status": "running", "needsYou": true, "error": false, "running": false,
          "agents": ["codex"], "unread": false, "createdAt": 1, "updatedAt": 2,
          "steps": \(baseSteps), "edges": \(edgesJSON)
        }
        """.utf8))
    let legacyNoEdges = try JSONDecoder().decode(
      TaskSummary.self,
      from: Data(
        """
        {
          "id": "t-old", "projectPath": "/p", "title": "Coupon", "workflowId": "wf", "workflowName": "Multi",
          "status": "running", "needsYou": true, "error": false, "running": false,
          "agents": ["codex"], "unread": false, "createdAt": 1, "updatedAt": 2,
          "steps": \(baseSteps)
        }
        """.utf8))

    let zhRound: (Int) -> String = { "第 \($0) 轮" }
    let compact = OverviewFlowSummaryLayout.of(
      withEdges, mode: .compact, roundLabel: zhRound, waitingLabel: "等你审阅")
    let expanded = OverviewFlowSummaryLayout.of(
      withEdges, mode: .expanded, roundLabel: zhRound, waitingLabel: "等你审阅", secondaryLabel: { _ in "6 分钟" })
    let legacyCompact = OverviewFlowSummaryLayout.of(
      legacyNoEdges, mode: .compact, roundLabel: zhRound, waitingLabel: "等你审阅")

    let loadCompact = try #require(compact.nodes.first { $0.id == "load" })
    let loadExpanded = try #require(expanded.nodes.first { $0.id == "load" })
    let apiLegacy = try #require(legacyCompact.nodes.first { $0.id == "api" })

    // Compact "Load test 第 2 轮" and legacy "Backend 第 2 轮" must exceed their localized text width + chrome.
    let minLoadCompact =
      16 + 15 + OverviewFlowSummaryLayout.estimatedTextWidth("Load test", fontSize: 12)
      + 5 + OverviewFlowSummaryLayout.estimatedTextWidth("第 2 轮", fontSize: 10.5)
    let minApiLegacy =
      16 + 15 + OverviewFlowSummaryLayout.estimatedTextWidth("Backend", fontSize: 12)
      + 5 + OverviewFlowSummaryLayout.estimatedTextWidth("第 2 轮", fontSize: 10.5)
    #expect(loadCompact.width >= minLoadCompact)
    #expect(apiLegacy.width >= minApiLegacy)
    // Expanded Workflows filter card must grow beyond the old 112pt fixed width to fit "Load test 第 2 轮".
    #expect(loadExpanded.width > 125)
    #expect(!legacyCompact.hasTopology)
    #expect(legacyCompact.edges.isEmpty)
  }

  @Test(
    "InboxAttachmentResolver deduplicates PRs, prefers live session PR state, and handles facts[].url + empty value")
  func inboxAttachmentResolverPRDedupAndFactLinks() throws {
    let item = try JSONDecoder().decode(
      AgentInboxItem.self,
      from: Data(
        """
        {
          "id": "ib-sum-1",
          "sessionId": "s-arch-1",
          "kind": "report",
          "renderKind": "report",
          "title": "Login flicker fixed and merged",
          "context": "Theme is read upfront now.",
          "notDone": "Hero image still jitters slightly.",
          "taskTitle": "Fix login flicker",
          "createdAt": 1000,
          "updatedAt": 1000,
          "unread": true,
          "status": "open",
          "autoArchiveSummary": true,
          "sessionArchived": true,
          "wasArchived": true,
          "finished": {
            "steps": 18,
            "durationMs": 540000,
            "pullRequests": [
              { "url": "https://github.com/acme/shop-web/pull/218", "repo": "acme/shop-web", "number": 218, "state": "open" },
              { "url": "https://github.com/acme/shop-web/pull/219", "repo": "acme/shop-web", "number": 219, "state": "merged" }
            ]
          },
          "link": { "label": "PR #218", "url": "https://github.com/acme/shop-web/pull/218" },
          "facts": [
            { "label": "Pull request #218", "value": "acme/shop-web" },
            { "label": "PR #219", "value": "", "url": "https://github.com/acme/shop-web/pull/219" },
            { "label": "Preview", "value": "", "url": "https://preview.example.com/login" },
            { "label": "Changed 3 files", "value": "+24 -9" },
            { "label": "Build artifact ready", "value": "" }
          ]
        }
        """.utf8))

    // Live session summary updates PR #218 to merged; PR #219 keeps finished.pullRequests[].state == "merged".
    let summary = try JSONDecoder().decode(
      SessionSummary.self,
      from: Data(
        """
        {
          "id": "s-arch-1", "agentId": "codex", "projectPath": "/p/shop", "scratch": false,
          "status": "closed", "attention": "none", "permissionCount": 0,
          "createdAt": 1, "updatedAt": 2, "origin": "user", "missing": false,
          "archivedAt": 1500,
          "autoArchived": { "at": 1500, "inboxItemId": "ib-sum-1" },
          "prs": [
            { "url": "https://github.com/acme/shop-web/pull/218", "owner": "acme", "repo": "shop-web", "number": 218, "state": "merged", "failing": false }
          ]
        }
        """.utf8))

    let resolved = InboxAttachmentResolver.resolve(item: item, summary: summary, hasSessionTarget: true)

    let prs = resolved.compactMap { entry -> ResolvedInboxPullRequest? in
      if case .pullRequest(let pr) = entry { return pr }
      return nil
    }
    #expect(prs.count == 2)
    #expect(prs[0].number == 218)
    #expect(prs[0].isMerged)  // live session.prs overrides finished.pullRequests[].state
    #expect(prs[1].number == 219)
    #expect(prs[1].isMerged)  // finished.pullRequests[].state preserved when absent in session.prs

    let links = resolved.compactMap { entry -> (title: String, subtitle: String?, url: String)? in
      if case .link(_, let title, let subtitle, let url) = entry { return (title, subtitle, url) }
      return nil
    }
    // item.link and PR #219 fact were deduplicated into PR rows; only Preview remains as a link row.
    #expect(links.count == 1)
    #expect(links[0].title == "Preview")
    #expect(links[0].subtitle == "preview.example.com")
    #expect(links[0].url == "https://preview.example.com/login")

    let facts = resolved.compactMap { entry -> (label: String, value: String, opensSession: Bool)? in
      if case .fact(_, let label, let value, _, let opens) = entry { return (label, value, opens) }
      return nil
    }
    // Duplicate "Pull request #218" fact was dropped; empty-value fact stays without blank right half.
    #expect(facts.count == 2)
    #expect(facts[0].label == "Changed 3 files")
    #expect(facts[0].value == "+24 -9")
    #expect(facts[0].opensSession)
    #expect(facts[1].label == "Build artifact ready")
    #expect(facts[1].value == "")

    // Live summary.archivedAt wins over item.sessionArchived snapshot.
    #expect(InboxArchiveState.isSessionArchived(summary: summary, item: item))
    var unarchivedSummary = summary
    unarchivedSummary.archivedAt = nil
    #expect(!InboxArchiveState.isSessionArchived(summary: unarchivedSummary, item: item))
    #expect(InboxArchiveState.isSessionArchived(summary: nil, item: item))
  }

  @Test("LegacyUnarchiveFallback falls back for archived sessions on older hosts but never archived projects")
  func legacyUnarchiveFallbackBoundaries() {
    #expect(
      LegacyUnarchiveFallback.shouldFallback(
        for: HostRequestError(code: "restricted", message: "This session is archived.")))
    #expect(
      LegacyUnarchiveFallback.shouldFallback(
        for: HostRequestError(code: "invalid_params", message: "Unknown param: unarchive")))
    #expect(
      !LegacyUnarchiveFallback.shouldFallback(
        for: HostRequestError(code: "restricted", message: "This session's project is archived.")))
    #expect(
      !LegacyUnarchiveFallback.shouldFallback(
        for: HostRequestError(code: "restricted", message: "此会话所属的项目已归档。")))
    #expect(
      !LegacyUnarchiveFallback.shouldFallback(
        for: HostRequestError(code: "offline", message: "Computer is offline")))
  }
}
