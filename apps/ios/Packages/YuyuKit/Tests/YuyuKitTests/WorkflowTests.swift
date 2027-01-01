import Foundation
import Observation
import Synchronization
import Testing

@testable import YuyuKit

// Workflow tasks and the workflow library as the agent host sends them (`src/shared/workflow.ts`)
// and validates their requests (`src/agent-host/validate.ts`).

private final class RecordingChannel: HostChannel {
  private let results: [String: JSONValue]
  private let asked = Mutex<[(String, JSONValue)]>([])

  init(_ results: [String: JSONValue] = [:]) {
    self.results = results
  }

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0.map { ($0.0, $0.1) } } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    return results[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private let workflow: JSONValue = [
  "format": 1, "name": "Feature development", "description": "Plan, build, review and ship.",
  "locales": ["zh-CN": ["name": "功能开发", "steps": ["plan": "计划"]]], "sendBackLimit": 3,
  "steps": [
    [
      "id": "plan", "name": "Plan", "prompt": "Write the plan.", "by": "agent", "handIn": "document",
      "outcomes": [["name": "Planned", "to": ["build"], "end": nil, "limit": nil]], "youReview": true,
      "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
    ],
    [
      "id": "build", "name": "Build", "prompt": "Build it.", "by": "agent", "handIn": "note",
      "outcomes": [["name": "Built", "to": ["review"], "end": nil, "limit": nil]], "youReview": false,
      "hint": "A strong coder", "reviewOf": [], "tools": ["mcp": ["github"], "skills": []],
    ],
    [
      "id": "review", "name": "Code review", "prompt": "Review it.", "by": "agent", "handIn": "outcome",
      "outcomes": [
        ["name": "Approved", "to": [], "end": "done", "limit": nil],
        ["name": "Changes needed", "to": ["build"], "end": nil, "limit": 2],
      ],
      "youReview": false, "hint": nil, "reviewOf": ["build"], "tools": ["mcp": [], "skills": []],
    ],
  ],
]

private func summaryFields(status: String = "running") -> JSONObject {
  [
    "id": "t-0123456789ab", "projectPath": "/Users/me/habit-tracker", "title": "Export shortcut",
    "workflowId": "feature-development", "workflowName": "Feature development", "status": .string(status),
    "end": nil,
    "steps": [
      [
        "id": "plan", "name": "Plan", "state": "done", "rounds": 1, "agentId": "claude-code", "sessionId": "s-plan",
        "startedAt": 1_000, "endedAt": 2_000,
      ],
      [
        "id": "build", "name": "Build", "state": "running", "rounds": 2, "agentId": "codex", "sessionId": "s-build",
        "startedAt": 3_000, "endedAt": nil,
      ],
      [
        "id": "review", "name": "Code review", "state": "not_reached", "rounds": 0, "agentId": nil, "sessionId": nil,
        "startedAt": nil, "endedAt": nil,
      ],
    ],
    "at": 2, "needsYou": true, "error": false, "running": true, "branch": "kettu/export-shortcut",
    "worktreePath": "/Users/me/.kettu/worktrees/export-shortcut", "agents": ["claude-code", "codex"],
    "pinnedAt": nil, "archivedAt": nil, "unread": false, "createdAt": 500, "updatedAt": 3_000,
  ]
}

private func taskView() -> JSONValue {
  var view = summaryFields()
  view["text"] = "Add an export shortcut to the habit list."
  view["pace"] = "balanced"
  view["paceReason"] = "A small change"
  view["workflow"] = workflow
  view["workflowHash"] = "abc123"
  view["pins"] = ["review": ["agentId": "codex", "model": nil, "effort": "high"]]
  view["notes"] = [["at": 2_500, "text": "Keep the old shortcut working."]]
  view["rounds"] = [
    [
      "id": "r1", "stepId": "plan", "n": 1, "state": "done",
      "by": ["agentId": "claude-code", "model": "opus", "effort": nil], "pickedBy": ["kind": "first"],
      "reason": nil, "sessionId": "s-plan", "branch": "kettu/export-shortcut", "queuedAt": 900,
      "startedAt": 1_000, "endedAt": 2_000, "outcome": "Planned", "note": "Two screens change.",
      "document": ["artifactId": "art_1", "version": 2, "title": "Export plan"], "sentBack": nil, "stuck": nil,
      "asking": false, "merge": nil,
    ],
    [
      "id": "r2", "stepId": "build", "n": 2, "state": "working",
      "by": ["agentId": "codex", "model": "gpt-5.5", "effort": "medium"],
      "pickedBy": ["kind": "agent", "stepId": "plan", "roundId": "r1", "agentId": "claude-code"],
      "reason": "Codex is free", "sessionId": "s-build", "branch": "kettu/export-shortcut", "queuedAt": 2_900,
      "startedAt": 3_000, "endedAt": nil, "outcome": nil, "note": nil, "document": nil,
      "sentBack": [
        "stepId": "review", "roundId": "r0", "outcome": "Changes needed", "note": "Handle empty lists.",
        "comments": [], "by": "agent", "count": 1, "limit": 2,
      ],
      "stuck": nil, "asking": true, "merge": nil,
    ],
  ]
  view["waiting"] = [
    [
      "stepId": "review", "since": 3_000, "blocked": ["kind": "limit", "agentId": "codex", "resetsAt": 9_000],
      "pick": nil,
    ]
  ]
  view["arrows"] = [["from": "plan", "outcome": "Planned", "to": ["build"], "back": false, "taken": 1, "limit": nil]]
  view["needs"] = [
    ["kind": "asking", "stepId": "build", "roundId": "r2", "sessionId": "s-build"],
    ["kind": "something_new", "stepId": "build"],
  ]
  view["from"] = ["sessionId": "s-parent"]
  return .object(view)
}

private func session(origin: String, task: JSONValue? = nil) -> JSONValue {
  var json: JSONObject = [
    "id": "s-build", "agentId": "codex", "projectPath": "/Users/me/habit-tracker", "scratch": false, "title": "Build",
    "status": "running", "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 2, "parentId": nil,
    "origin": .string(origin), "description": nil, "missing": false, "branch": nil, "pr": nil, "model": nil,
    "pinnedAt": nil, "archivedAt": nil,
  ]
  if let task { json["task"] = task }
  return .object(json)
}

private enum WorkflowFixtureError: Error { case missingRound }

// A card as `SuggestionService.view` sends it: `pace` and `paceReason` only for a record that has
// them, and no `device` until a paired device answered.
private func suggestionFields(answer: JSONValue = ["kind": "waiting"]) -> JSONObject {
  [
    "id": "wfs-abcdefgh2345", "sessionId": "s-parent", "purpose": "start",
    "source": ["kind": "library", "workflowId": "feature-development"], "workflow": workflow,
    "hash": "abc123", "approves": false, "task": "Add an export shortcut.", "title": nil, "agentId": "codex",
    "tools": [
      [
        "kind": "mcp", "ref": "github", "title": "github", "description": nil, "server": nil, "skill": nil,
        "setup": "none",
      ]
    ],
    "facts": ["pastMs": nil, "runs": 0, "worktree": true], "answer": answer, "createdAt": 1_000,
  ]
}

@Suite struct WorkflowSuggestionDecoding {
  @Test func readsACardWithoutAPaceFromTheListAndItsEvent() async throws {
    let channel = RecordingChannel(["workflows.suggestions": [.object(suggestionFields())]])
    let listed = try await HostClient(channel: channel).workflowSuggestions("s-parent")
    #expect(listed.map(\.id) == ["wfs-abcdefgh2345"])
    #expect(listed.first?.pace == nil && listed.first?.paceReason == nil && listed.first?.answer == .waiting)
    let event = WorkflowSuggestion(
      event: ["type": "workflows.suggestion", "suggestion": .object(suggestionFields())])
    #expect(event == listed.first)
  }

  @Test func readsThePaceAnOlderHostSends() throws {
    var fields = suggestionFields()
    fields["pace"] = "thorough"
    fields["paceReason"] = "It touches sign-in."
    let card: WorkflowSuggestion = try JSONValue.object(fields).decode()
    #expect(card.pace == .thorough && card.paceReason == "It touches sign-in.")
  }

  @Test(
    arguments: [
      ["kind": "superseded", "replacedBy": "wfs-bcdefgha3456", "at": 2_000],
      ["kind": "revoked", "by": "agent", "reason": "The task changed.", "at": 2_000],
    ] as [JSONValue])
  func aWithdrawnCardReadsButNoLongerWaits(_ answer: JSONValue) throws {
    let card: WorkflowSuggestion = try JSONValue.object(suggestionFields(answer: answer)).decode()
    if answer["kind"]?.stringValue == "revoked" {
      #expect(card.answer == .revoked(by: "agent", reason: "The task changed.", at: 2_000))
    } else {
      #expect(card.answer == .superseded(replacedBy: "wfs-bcdefgha3456", at: 2_000))
    }
  }
}

@Suite struct WorkflowDecoding {
  @Test func previewUsesInstructionInsteadOfAgentHint() throws {
    let raw =
      #"{"id":"a","name":"Review","prompt":" \n Check changes\nMore text","hint":"Choose an agent","by":"agent","handIn":"note","outcomes":[],"youReview":false,"reviewOf":[],"tools":{"mcp":[],"skills":[]}}"#
    var step = try JSONDecoder().decode(WorkflowStep.self, from: Data(raw.utf8))
    #expect(step.promptPreview == "Check changes")
    step.prompt = "  \n  "
    #expect(step.promptPreview == nil)
  }

  @Test func readsSuggestionsWithoutLegacyPace() async throws {
    let fixtures = try JSONDecoder().decode(JSONObject.self, from: resource("workflow-fixtures"))
    let list = try #require(fixtures["suggestions"])
    let client = HostClient(channel: RecordingChannel(["workflows.suggestions": list]))
    let cards = try await client.workflowSuggestions("s-1")
    try #require(cards.count == 2)
    #expect(cards[0].source == .library(workflowId: "plan"))
    #expect(cards[0].answer == .waiting)
    #expect(cards[0].pace == nil && cards[0].paceReason == nil)
    #expect(cards[1].source == .draft(draftId: "d-1"))
    #expect(cards[1].answer == .revoked(by: "agent", reason: nil, at: 1500))
  }

  @Test func readsSupersededSuggestionEventWithLegacyPace() throws {
    let fixtures = try JSONDecoder().decode(JSONObject.self, from: resource("workflow-fixtures"))
    let list: [JSONObject] = try #require(fixtures["suggestions"]).decode()
    var card = try #require(list.first)
    card["pace"] = "quick"
    card["paceReason"] = "Small change"
    card["answer"] = ["kind": "superseded", "replacedBy": "wfs-bbbbbbbbbbbb", "at": 1200]
    let event: JSONValue = ["type": "workflows.suggestion", "suggestion": .object(card)]
    let updated = try #require(WorkflowSuggestion(event: event))
    #expect(updated.answer == .superseded(replacedBy: "wfs-bbbbbbbbbbbb", at: 1200))
    #expect(updated.pace == .quick && updated.paceReason == "Small change")
  }

  @Test func readsTaskWithoutLegacyPace() throws {
    let fixtures = try JSONDecoder().decode(JSONObject.self, from: resource("workflow-fixtures"))
    let task: TaskView = try #require(fixtures["task"]).decode()
    #expect(task.pace == nil && task.paceReason == nil)
    #expect(task.workflow.steps.first?.id == "plan")
  }

  @Test func readsATaskWithItsRoundsWaitingStepsAndNeeds() throws {
    let task: TaskView = try taskView().decode()
    #expect(task.id == "t-0123456789ab" && task.title == "Export shortcut" && task.at == 2)
    #expect(task.steps.map(\.state) == [.done, .running, .notReached])
    #expect(task.workflow.stepName("plan", locale: "zh-CN") == "计划" && task.workflow.stepName("build") == "Build")
    #expect(task.pins["review"] == StepPick(agentId: "codex", model: nil, effort: "high"))
    #expect(task.rounds[1].pickedBy == .agent(stepId: "plan", roundId: "r1", agentId: "claude-code"))
    #expect(task.rounds[1].sentBack?.count == 1 && task.rounds[0].document?.version == 2)
    #expect(task.waiting[0].blocked == .limit(agentId: "codex", resetsAt: 9_000))
    // A need a newer host adds reads as unknown instead of failing the task.
    #expect(task.needs == [.asking(stepId: "build", roundId: "r2", sessionId: "s-build", question: nil), .unknown])
    #expect(task.from?.sessionId == "s-parent")
  }

  @Test func stopsWithoutAQuestionOnlyBeforeAnythingWasMade() throws {
    var fields = try #require(taskView().objectValue)
    fields["steps"] = [
      [
        "id": "plan", "name": "Plan", "state": "running", "rounds": 1, "agentId": "claude-code",
        "sessionId": "s-plan", "startedAt": 1_000, "endedAt": nil,
      ]
    ]
    fields["at"] = 1
    fields["needs"] = []
    func immediate(_ change: JSONObject) throws -> Bool {
      let task: TaskView = try JSONValue.object(fields.merging(change) { $1 }).decode()
      return task.canStopImmediately
    }
    #expect(try immediate(["deliverables": []]))
    // A host that does not say what was made says nothing about it.
    #expect(try !immediate([:]))
    #expect(try !immediate(["deliverables": [["kind": "link", "title": "Notes", "url": "https://example.org"]]]))
    #expect(try !immediate(["deliverables": [], "at": 2]))
    #expect(try !immediate(["deliverables": [], "status": "done"]))
    // What the step handed in waits for the person.
    #expect(try !immediate(["deliverables": [], "needs": [["kind": "review", "stepId": "plan", "roundId": "r1"]]]))
  }

  @Test func namesTheStepAWorkflowIsAtOrStoppedAt() throws {
    func step(_ id: String, _ state: String, _ startedAt: Double?, _ endedAt: Double?) -> JSONValue {
      [
        "id": .string(id), "name": .string(id), "state": .string(state), "rounds": startedAt == nil ? 0 : 1,
        "agentId": nil, "sessionId": nil, "startedAt": startedAt.map { .double($0) } ?? .null,
        "endedAt": endedAt.map { .double($0) } ?? .null,
      ]
    }
    func task(_ status: String, at: Int, _ steps: JSONValue...) throws -> TaskSummary {
      try JSONValue.object(summaryFields(status: status).merging(["at": .int(at), "steps": .array(steps)]) { $1 })
        .decode()
    }
    // A review sent it back to the build, which then was stopped: the review was the furthest step.
    let sentBack = try task(
      "cancelled", at: 3, step("plan", "done", 1, 2), step("build", "not_reached", 3, 9), step("review", "done", 5, 6))
    #expect(sentBack.currentWorkflowStep?.id == "build" && sentBack.workflowStepAt == 2)
    #expect(sentBack.steps.map(\.wasCut) == [false, true, false])
    // Of two that were cut, the later one.
    let both = try task(
      "cancelled", at: 3, step("plan", "done", 1, 2), step("build", "not_reached", 3, 9),
      step("docs", "not_reached", 3, 8))
    #expect(both.currentWorkflowStep?.id == "build" && both.steps.map(\.wasCut) == [false, true, true])
    // Between two steps, the one about to start.
    let between = try task(
      "running", at: 1, step("plan", "done", 1, 2), step("build", "waiting", nil, nil),
      step("review", "not_reached", nil, nil))
    #expect(between.currentWorkflowStep?.id == "build" && between.workflowStepAt == 2)
    let done = try task("done", at: 2, step("plan", "done", 1, 2), step("build", "done", 3, 4))
    #expect(done.workflowStepAt == 2)
  }

  @Test func readsATaskFromAHostThatOmitsPace() throws {
    guard case .object(var fields) = taskView() else { return }
    fields["pace"] = nil
    fields["paceReason"] = nil
    let task: TaskView = try JSONValue.object(fields).decode()
    #expect(task.pace == nil && task.paceReason == nil && task.title == "Export shortcut")
  }

  /// Fields the page can do without, left out or null as a later host may, as `pace` was.
  @Test(arguments: ["pins", "notes", "arrows", "waiting", "needs", "workflowHash", "locales", "description", "asking"])
  func readsATaskWithoutAFieldThePageCanDoWithout(field: String) throws {
    guard case .object(var fields) = taskView() else { return }
    for absent in [JSONValue?.none, JSONValue.null] {
      switch field {
      case "locales", "description":
        guard case .object(var flow)? = fields["workflow"] else { return }
        flow[field] = absent
        fields["workflow"] = .object(flow)
      case "asking":
        guard case .array(var rounds)? = fields["rounds"], case .object(var round) = rounds[0] else { return }
        round[field] = absent
        rounds[0] = .object(round)
        fields["rounds"] = .array(rounds)
      default: fields[field] = absent
      }
      let task: TaskView = try JSONValue.object(fields).decode()
      #expect(task.title == "Export shortcut" && task.rounds.count == 2)
    }
  }

  @Test func leavesOutANeedOrWaitingStepItCannotReadAndKeepsTheRest() throws {
    guard case .object(var fields) = taskView() else { return }
    fields["needs"] = [
      ["kind": "review", "stepId": "build"],
      ["kind": "person", "stepId": "build", "roundId": "r2"],
    ]
    fields["waiting"] = [["stepId": "review"]]
    let task: TaskView = try JSONValue.object(fields).decode()
    #expect(task.needs == [.person(stepId: "build", roundId: "r2")] && task.waiting.isEmpty)
    #expect(task.unreadableRecordCount == 2)
    #expect(task.needsYou)
  }

  @Test func answersAReadableStepAlongsideAnUnreadableRecord() throws {
    guard case .object(var fields) = taskView() else { return }
    fields["notes"] = [["at": 3000]]
    fields["needs"] = [["kind": "person", "stepId": "build", "roundId": "r2"]]
    let task: TaskView = try JSONValue.object(fields).decode()
    #expect(task.unreadableRecordCount == 1)
    #expect(task.needs == [.person(stepId: "build", roundId: "r2")])

    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let send = try String(contentsOf: root.appendingPathComponent("YuyuCode/Tasks/TaskAnswers.swift"), encoding: .utf8)
    #expect(!send.contains("current.unreadableRecordCount"))
    #expect(send.contains("matches.count == 1"))
  }

  @Test func unreadableNeedDoesNotClearTheHostsWaitingState() throws {
    guard case .object(var fields) = taskView() else { return }
    fields["needsYou"] = true
    fields["needs"] = [["kind": "review", "stepId": "build"]]
    let task: TaskView = try JSONValue.object(fields).decode()
    #expect(task.needsYou)
    #expect(task.unreadableRecordCount == 1)
    #expect(task.rounds.last?.state == .working)
    fields["needs"] = [["kind": "future"]]
    fields["notes"] = [["at": 2500, "text": "Keep this"], ["at": 3000]]
    fields["pins"] = ["build": ["agentId": "agent"], "review": false]
    let partial: TaskView = try JSONValue.object(fields).decode()
    #expect(partial.unreadableRecordCount == 3)
    #expect(partial.notes.count == 1 && partial.pins["build"]?.agentId == "agent")
    #expect(partial.needs == [.unknown])
  }

  @Test func missingRequiredStepsStillFailToDecode() throws {
    guard case .object(var fields) = taskView(), case .object(var flow)? = fields["workflow"] else {
      Issue.record("Missing workflow fixture")
      return
    }
    flow["steps"] = nil
    fields["workflow"] = .object(flow)
    #expect(throws: (any Error).self) { try JSONValue.object(fields).decode(as: TaskView.self) }
  }

  @Test func readsEndMergeWithAndWithoutAnErrorCode() throws {
    var fields: JSONObject = ["kind": "end_merge", "stepId": "finish", "conflicts": ["a"], "error": "blocked"]
    let legacy: TaskNeed = try JSONValue.object(fields).decode()
    #expect(legacy == .endMerge(stepId: "finish", conflicts: ["a"], error: "blocked", code: nil))
    fields["errorCode"] = "conflict"
    let current: TaskNeed = try JSONValue.object(fields).decode()
    #expect(current == .endMerge(stepId: "finish", conflicts: ["a"], error: "blocked", code: "conflict"))
  }

  @Test func readsTheCircuitBreakersNeedAndAStepsHandedFiles() throws {
    guard case .object(var fields) = taskView(), case .array(var rounds)? = fields["rounds"],
      case .object(var round) = rounds[0]
    else { return }
    round["deliverables"] = [
      ["kind": "file", "title": "Coverage", "detail": nil, "path": "/tmp/coverage.csv"],
      ["kind": "something_new"],
    ]
    rounds[0] = .object(round)
    fields["rounds"] = .array(rounds)
    fields["needs"] = [["kind": "circuit_breaker", "stepId": "build", "reason": "max_rounds"]]
    let task: TaskView = try JSONValue.object(fields).decode()
    #expect(task.needs == [.paused(stepId: "build", limit: nil)])
    #expect(task.rounds[0].handedFiles == [.file(title: "Coverage", detail: nil, path: "/tmp/coverage.csv")])
    #expect(task.rounds(leadingTo: "build").map(\.id) == ["r1"])
    #expect(task.rounds(leadingTo: "plan").isEmpty)
  }

  /// Older hosts can omit these fields together with pace.
  @Test(arguments: ["pins", "notes", "arrows", "waiting", "workflowHash", "locales", "description", "asking"])
  func readsALegacyTaskWithoutAnOptionalField(field: String) throws {
    guard case .object(var fields) = taskView() else { return }
    fields.removeValue(forKey: "pace")
    fields.removeValue(forKey: "paceReason")
    for absent in [JSONValue?.none, JSONValue.null] {
      switch field {
      case "locales", "description":
        guard case .object(var flow)? = fields["workflow"] else { return }
        flow[field] = absent
        fields["workflow"] = .object(flow)
      case "asking":
        guard case .array(var rounds)? = fields["rounds"], case .object(var round) = rounds[0] else { return }
        round[field] = absent
        rounds[0] = .object(round)
        fields["rounds"] = .array(rounds)
      default: fields[field] = absent
      }
      let task: TaskView = try JSONValue.object(fields).decode()
      #expect(task.pace == nil && task.paceReason == nil)
      #expect(task.title == "Export shortcut" && task.rounds.count == 2)
    }
  }

  @Test func keepsReadableNeedsWhenALegacyTaskHasDamagedRecords() throws {
    guard case .object(var fields) = taskView() else { return }
    fields.removeValue(forKey: "pace")
    fields.removeValue(forKey: "paceReason")
    fields["needs"] = [
      ["kind": "review", "stepId": "build"],
      ["kind": "person", "stepId": "build", "roundId": "r2"],
    ]
    fields["waiting"] = [["stepId": "review"]]
    let task: TaskView = try JSONValue.object(fields).decode()
    #expect(task.needs == [.person(stepId: "build", roundId: "r2")] && task.waiting.isEmpty)
  }

  @Test func tellsArrowsBackFromArrowsForward() throws {
    let flow: Workflow = try workflow.decode()
    let review = try #require(flow.steps.last)
    #expect(!flow.isBack(from: "review", review.outcomes[0]))
    #expect(flow.isBack(from: "review", review.outcomes[1]))
    #expect(!flow.isBack(from: "plan", flow.steps[0].outcomes[0]))
  }

  @Test func keepsStatesItDoesNotKnow() throws {
    var fields = summaryFields(status: "paused")
    fields["steps"] = [
      [
        "id": "plan", "name": "Plan", "state": "sleeping", "rounds": 0, "agentId": nil, "sessionId": nil,
        "startedAt": nil, "endedAt": nil,
      ]
    ]
    let task: TaskSummary = try JSONValue.object(fields).decode()
    #expect(task.status == .unknown && task.steps[0].state == .unknown)
  }

  @Test func readsAStepSessionAndAnOriginItDoesNotKnow() throws {
    let step: SessionSummary = try session(
      origin: "task", task: ["taskId": "t-0123456789ab", "stepId": "build", "roundId": "r2"]
    ).decode()
    #expect(step.origin == .task && step.task?.stepId == "build")
    let newer: SessionSummary = try session(origin: "something_new").decode()
    #expect(newer.origin == .unknown && newer.task == nil)
  }

  @Test func readsTheLibraryAndItsApprovals() throws {
    let entry: WorkflowEntry = try JSONValue.object([
      "id": "bug-triage", "source": "agent", "workflow": workflow, "name": "Bug triage", "problems": [],
      "approval": "pending", "hash": "def456",
      "origin": ["kind": "agent", "sessionId": "s-1", "agentId": "claude-code"],
      "file": "/Users/me/.kettu/workflows/bug-triage.yaml", "addedAt": 10, "pins": [:],
    ]).decode()
    #expect(entry.source == .agent && entry.approval == .pending && !entry.usable)
    #expect(entry.origin == .agent(sessionId: "s-1", agentId: "claude-code"))
    #expect(entry.approvedAt == nil && entry.changedAt == nil)
  }

  @Test func readsChangedWorkflowApprovalSnapshotAndTimestamps() throws {
    let entryJson: JSONValue = [
      "id": "release", "source": "github", "workflow": workflow, "name": "Release", "problems": [],
      "approval": "changed", "hash": "new-hash",
      "origin": ["kind": "github", "url": "https://github.com/acme/workflows/blob/main/release.yaml"],
      "file": "/Users/me/.kettu/workflows/release.yaml", "addedAt": 10, "approvedAt": 100, "changedAt": 250,
      "pins": [:],
    ]
    let full: WorkflowFile = try JSONValue.object([
      "entry": entryJson,
      "text": "format: 1\nname: Release v2\n",
      "approved": [
        "hash": "old-hash",
        "text": "format: 1\nname: Release\n",
        "workflow": workflow,
        "approvedAt": 100,
        "changedAt": 250,
      ],
    ]).decode()
    #expect(full.entry.approval == .changed && full.entry.approvedAt == 100 && full.entry.changedAt == 250)
    #expect(full.text == "format: 1\nname: Release v2\n")
    #expect(full.approved?.hash == "old-hash")
    #expect(full.approved?.text == "format: 1\nname: Release\n")
    #expect(full.approved?.workflow?.name == "Feature development")
    #expect(full.approved?.approvedAt == 100 && full.approved?.changedAt == 250)

    // A legacy approval record has no saved copy or approval time, and an older host omits `approved` altogether.
    let legacy: WorkflowFile = try JSONValue.object([
      "entry": entryJson,
      "text": "format: 1\n",
      "approved": [
        "hash": "old-hash",
        "text": nil,
        "workflow": nil,
        "approvedAt": nil,
        "changedAt": 250,
      ],
    ]).decode()
    #expect(legacy.approved?.hash == "old-hash" && legacy.approved?.text == nil && legacy.approved?.workflow == nil)
    #expect(legacy.approved?.approvedAt == nil && legacy.approved?.changedAt == 250)

    let olderHost: WorkflowFile = try JSONValue.object(["entry": entryJson, "text": "format: 1\n"]).decode()
    #expect(olderHost.approved == nil && olderHost.text == "format: 1\n")
  }

  @Test func readsTheChecksOfAReportCard() throws {
    let checks: [CheckLine] = try JSONValue.array([
      ["check": "outcome", "ok": true, "detail": nil], ["check": "document", "ok": false, "detail": "No document"],
    ]).decode()
    #expect(checks.map(\.ok) == [true, false] && checks[1].detail == "No document")
    let next: CheckNext = try JSONValue.object(["kind": "start", "steps": ["build", "test"]]).decode()
    #expect(next == .start(steps: ["build", "test"]))
  }

  @Test func localizesOutcomeNamesAndFallsBackToRawName() throws {
    let flowJson: JSONValue = [
      "format": 1, "name": "Frontend + Backend", "description": "Split and verify.",
      "locales": [
        "zh-CN": [
          "name": "前端 + 后端",
          "steps": ["integration": "集成测试", "review": "代码审查"],
          "outcomes": [
            "integration": ["Done": "完成", "Frontend problem": "前端有问题", "Empty": ""],
            "review": ["Changes needed": "需要修改"],
          ],
        ]
      ],
      "sendBackLimit": 3,
      "steps": [
        [
          "id": "integration", "name": "Integration test", "prompt": "Test it.", "by": "agent", "handIn": "outcome",
          "outcomes": [
            ["name": "Done", "to": ["review"], "end": nil, "limit": nil],
            ["name": "Frontend problem", "to": ["integration"], "end": nil, "limit": 2],
            ["name": "Backend problem", "to": ["integration"], "end": nil, "limit": 2],
          ],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "review", "name": "Code review", "prompt": "Review it.", "by": "agent", "handIn": "outcome",
          "outcomes": [
            ["name": "Approved", "to": [], "end": "done", "limit": nil],
            ["name": "Changes needed", "to": ["integration"], "end": nil, "limit": 2],
          ],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
      ],
    ]
    let flow: Workflow = try flowJson.decode()
    #expect(flow.outcomeName("integration", "Done", locale: "zh-CN") == "完成")
    #expect(flow.outcomeName("integration", "Frontend problem", locale: "zh-CN") == "前端有问题")
    #expect(flow.outcomeName("review", "Changes needed", locale: "zh-CN") == "需要修改")
    // Missing outcome translation, missing step, missing language, nil locale and blank text fall back to raw.
    #expect(flow.outcomeName("integration", "Backend problem", locale: "zh-CN") == "Backend problem")
    #expect(flow.outcomeName("missing", "Done", locale: "zh-CN") == "Done")
    #expect(flow.outcomeName("integration", "Done", locale: "fr") == "Done")
    #expect(flow.outcomeName("integration", "Done") == "Done")
    #expect(flow.outcomeName("integration", "Empty", locale: "zh-CN") == "Empty")
    // Stored step outcomes keep their original names.
    #expect(flow.steps[0].outcomes.map(\.name) == ["Done", "Frontend problem", "Backend problem"])
  }

  @Test func answerStepSendsRawOutcomeNameEvenWhenLocalized() async throws {
    let channel = RecordingChannel(["tasks.answer": taskView()])
    let client = HostClient(channel: channel)
    let flowJson: JSONValue = [
      "format": 1, "name": "Decide flow", "description": "Choose what to do.",
      "locales": [
        "zh-CN": [
          "outcomes": ["decide": ["Fix them now": "现在修复"]]
        ]
      ],
      "sendBackLimit": 3,
      "steps": [
        [
          "id": "decide", "name": "Decide", "prompt": "Pick one.", "by": "you", "handIn": "outcome",
          "outcomes": [["name": "Fix them now", "to": [], "end": "done", "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    let flow: Workflow = try flowJson.decode()
    let rawOutcome = try #require(flow.steps.first?.outcomes.first?.name)
    #expect(flow.outcomeName("decide", rawOutcome, locale: "zh-CN") == "现在修复")
    _ = try await client.answerStep(taskId: "t-1", roundId: "r-1", outcome: rawOutcome, note: nil)
    let sent = try #require(channel.requests.first)
    #expect(sent.method == "tasks.answer")
    #expect(sent.params["outcome"] == .string("Fix them now"))
  }

  @Test func resolvesLocaleKeysLikeDesktopFallbackOrder() throws {
    func decodeFlow(_ locales: [String: JSONValue]) throws -> Workflow {
      let json: JSONValue = [
        "format": 1, "name": "Own Flow", "description": "Own description.",
        "locales": .object(locales), "sendBackLimit": 3,
        "steps": [
          [
            "id": "check", "name": "Own Step", "prompt": "Check.", "by": "agent", "handIn": "outcome",
            "outcomes": [["name": "Own Outcome", "to": [], "end": "done", "limit": nil]],
            "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
          ]
        ],
      ]
      return try json.decode()
    }

    // Matches zh, zh-Hans, zh_CN, and mixed-case variants for workflow, step and outcome names.
    for (key, prefix) in [("zh", "通用"), ("zh-Hans", "简体"), ("zh_CN", "下划线"), ("ZH_cn", "大小写")] {
      let flow = try decodeFlow([
        key: [
          "name": .string("\(prefix)流"),
          "steps": ["check": .string("\(prefix)步")],
          "outcomes": ["check": ["Own Outcome": .string("\(prefix)结果")]],
        ]
      ])
      #expect(flow.text(locale: "zh-CN").name == "\(prefix)流")
      #expect(flow.stepName("check", locale: "zh-CN") == "\(prefix)步")
      #expect(flow.outcomeName("check", "Own Outcome", locale: "zh-CN") == "\(prefix)结果")
    }

    // Traditional Chinese (zh-TW / zh-Hant) never outranks Simplified Chinese for zh-CN.
    for simplifiedKey in ["zh", "zh-Hans", "zh_CN", "zh-SG"] {
      let flow = try decodeFlow([
        "zh-TW": [
          "name": "繁體流",
          "steps": ["check": "繁體步"],
          "outcomes": ["check": ["Own Outcome": "繁體結果"]],
        ],
        "zh-Hant": [
          "name": "繁體字流",
          "steps": ["check": "繁體字步"],
          "outcomes": ["check": ["Own Outcome": "繁體字結果"]],
        ],
        simplifiedKey: [
          "name": "简体流",
          "steps": ["check": "简体步"],
          "outcomes": ["check": ["Own Outcome": "简体结果"]],
        ],
      ])
      #expect(flow.text(locale: "zh-CN").name == "简体流")
      #expect(flow.stepName("check", locale: "zh-CN") == "简体步")
      #expect(flow.outcomeName("check", "Own Outcome", locale: "zh-CN") == "简体结果")
    }

    // Without Chinese, falls back to English.
    let englishOnly = try decodeFlow([
      "fr": [
        "name": "Flux FR",
        "steps": ["check": "Étape FR"],
        "outcomes": ["check": ["Own Outcome": "Résultat FR"]],
      ],
      "en": [
        "name": "English Flow",
        "steps": ["check": "English Step"],
        "outcomes": ["check": ["Own Outcome": "English Outcome"]],
      ],
    ])
    #expect(englishOnly.text(locale: "zh-CN").name == "English Flow")
    #expect(englishOnly.stepName("check", locale: "zh-CN") == "English Step")
    #expect(englishOnly.outcomeName("check", "Own Outcome", locale: "zh-CN") == "English Outcome")

    // Without Chinese or English, falls back to the workflow's own names.
    let frenchOnly = try decodeFlow([
      "fr": [
        "name": "Flux FR",
        "steps": ["check": "Étape FR"],
        "outcomes": ["check": ["Own Outcome": "Résultat FR"]],
      ]
    ])
    #expect(frenchOnly.text(locale: "zh-CN").name == "Own Flow")
    #expect(frenchOnly.stepName("check", locale: "zh-CN") == "Own Step")
    #expect(frenchOnly.outcomeName("check", "Own Outcome", locale: "zh-CN") == "Own Outcome")
  }
}

@Suite struct TaskList {
  @Observable @MainActor fileprivate final class StepHost { var tasks: [String: TaskSummary] = [:] }

  @Test(.timeLimit(.minutes(1))) @MainActor func findsStepWhenListArrivesAfterOpeningSession() async throws {
    let host = StepHost()
    let task: TaskSummary = try taskView().decode()
    let expected = SessionTaskRef(taskId: task.id, stepId: "build", roundId: "r2")
    var reads: [String] = []
    let found = await StepSessionLookup.find(
      session: "s-build", project: task.projectPath,
      tasks: {
        // Deliver the list on the main actor only after the first empty read.
        if host.tasks.isEmpty { Task { @MainActor in host.tasks = [task.id: task] } }
        return host.tasks
      }, generation: { 1 }, reference: { reads.contains(task.id) ? expected : nil }, load: { reads.append($0) })
    #expect(found == expected)
    #expect(reads == [task.id])
  }

  @Test func missingStepDoesNotRereadTheProjectOnEveryEvent() throws {
    var lookup = StepSessionLookup()
    var task: TaskSummary = try taskView().decode()
    func reads(_ generation: Int? = 1) -> [String] {
      lookup.candidates([task.id: task], session: "missing", project: task.projectPath, generation: generation)
    }
    #expect(reads() == [task.id])
    for _ in 0..<20 {
      task.updatedAt += 1
      #expect(reads().isEmpty)
    }
    task.steps[1].sessionId = "missing"
    #expect(reads() == [task.id])
    #expect(reads().isEmpty)
    #expect(reads(nil).isEmpty)
    #expect(reads(2) == [task.id])
  }

  @Test func followsTheTaskEventsAndKeepsThemInTheSavedLists() throws {
    var cache = HostCache()
    cache.apply(try HostEvent(json: ["type": "task.changed", "task": taskView()]))
    #expect(cache.tasks["t-0123456789ab"]?.needsYou == true)

    let restored = try JSONDecoder().decode(CachedLists.self, from: JSONEncoder().encode(cache.cached()))
    var again = HostCache()
    again.load(restored)
    #expect(again.tasks.keys.sorted() == ["t-0123456789ab"])

    cache.apply(try HostEvent(json: ["type": "task.removed", "taskId": "t-0123456789ab"]))
    #expect(cache.tasks.isEmpty)
  }

  @Test func keepsStepSessionsTheSessionListLeavesOut() throws {
    let ref: JSONValue = ["taskId": "t-0123456789ab", "stepId": "build", "roundId": "r2"]
    let step: SessionSummary = try session(origin: "task", task: ref).decode()
    var cache = HostCache()
    cache.load(sessions: [], projects: [], agents: [], agentOptions: [])
    cache.load(tasks: [try taskView().decode()])
    cache.add(sessions: [step])
    #expect(cache.summaries["s-build"]?.task?.taskId == "t-0123456789ab")

    // A reload lists no step sessions, so those known stay; their task going takes them with it.
    cache.load(sessions: [], projects: [], agents: [], agentOptions: [])
    #expect(cache.summaries["s-build"] != nil)
    cache.apply(try HostEvent(json: ["type": "task.removed", "taskId": "t-0123456789ab"]))
    #expect(cache.summaries["s-build"] == nil)

    cache.add(sessions: [step])
    cache.load(tasks: [])
    #expect(cache.summaries.isEmpty)
  }

  @Test func readsListsSavedBeforeTasks() throws {
    let saved = try JSONEncoder().encode(
      CachedLists(savedAt: .now, sessions: [], projects: [], agents: [], agentOptions: []))
    var old = try #require(try JSONSerialization.jsonObject(with: saved) as? [String: Any])
    old["tasks"] = nil
    let lists = try JSONDecoder().decode(CachedLists.self, from: JSONSerialization.data(withJSONObject: old))
    var cache = HostCache()
    cache.load(lists)
    #expect(cache.tasks.isEmpty && cache.loaded)
  }
}

@Suite struct TaskRequests {
  @Test func startsATaskWithOnlyTheFieldsChosen() async throws {
    let channel = RecordingChannel(["tasks.start": taskView()])
    let client = HostClient(channel: channel)
    _ = try await client.startTask(
      TaskStart(
        projectPath: "/Users/me/habit-tracker", workflowId: "feature-development", text: "Add an export shortcut",
        agentId: "claude-code", options: ["model": .string("opus"), "fast": .bool(true)],
        pins: ["ship": StepPick(agentId: "claude-code", model: "sonnet", effort: nil)],
        worktree: .init(base: "main", branch: nil), fromSession: "s-parent"))
    let params = try #require(channel.requests.first?.params)
    #expect(channel.requests.first?.method == "tasks.start")
    #expect(params["pace"] == nil && params["title"] == nil && params["paceReason"] == nil)
    #expect(params["options"] == ["model": "opus", "fast": true])
    // A pick names the agent's own model or effort with null, which the host requires.
    #expect(params["pins"] == ["ship": ["agentId": "claude-code", "model": "sonnet", "effort": nil]])
    #expect(params["worktree"] == ["base": "main"] && params["from"] == ["sessionId": "s-parent"])
  }

  @Test func sendsAutoAndTheDefaultAsNull() async throws {
    let channel = RecordingChannel(["tasks.pin": taskView(), "workflows.setSettings": ["suggest": true, "agents": []]])
    let client = HostClient(channel: channel)
    _ = try await client.pinStep(taskId: "t-0123456789ab", stepId: "review", pick: nil)
    _ = try await client.setWorkflowSettings(autoPick: ["codex": nil, "claude-code": true])
    #expect(channel.requests[0].params == ["taskId": "t-0123456789ab", "stepId": "review", "pick": nil])
    #expect(channel.requests[1].params == ["autoPick": ["codex": nil, "claude-code": true]])
  }

  /// A `you_review` step that hands in a note reaches review with no document, files or links.
  private func noteOnlyReview(note: JSONValue) throws -> TaskView {
    var view = try #require(taskView().objectValue)
    guard case .array(var rounds)? = view["rounds"], var round = rounds[1].objectValue else {
      throw WorkflowFixtureError.missingRound
    }
    round["state"] = "reviewing"
    round["endedAt"] = 4_000
    round["outcome"] = "Built"
    round["note"] = note
    round["document"] = nil
    round["deliverables"] = []
    round["asking"] = false
    round["sentBack"] = nil
    rounds[1] = .object(round)
    view["rounds"] = .array(rounds)
    view["needs"] = [["kind": "review", "stepId": "build", "roundId": "r2"]]
    return try JSONValue.object(view).decode()
  }

  @Test func readsTheWorktreesAnEndedTaskKept() throws {
    guard case .object(var fields) = taskView() else { return }
    #expect(try JSONValue.object(fields).decode(as: TaskView.self).keptWorktrees == nil)
    let holds: JSONValue = [
      ["repo": "/p", "path": "/w/2", "why": "uncommitted", "count": 3],
      ["repo": "/q", "path": "/w/2/q", "why": "failed", "message": "locked"],
    ]
    fields["keptWorktrees"] = [
      ["lane": "l2", "path": "/w/2", "branch": "kettu/x-2", "holds": holds],
      [
        "lane": "l3", "path": "/w/3", "branch": "kettu/x-3", "holds": [["repo": "/p", "path": "/w/3", "why": "later"]],
      ],
      ["lane": "l4"],
    ]
    let kept = try JSONValue.object(fields).decode(as: TaskView.self).keptWorktrees
    // One it cannot read is left out rather than failing the page, and a reason it does not know
    // counts as one that could not be checked.
    #expect(kept?.map(\.lane) == ["l2", "l3"])
    #expect(kept?.first?.holds.map(\.why) == [.uncommitted, .failed])
    #expect(kept?.first?.holds.first?.count == 3 && kept?.first?.isUnchecked == false)
    #expect(kept?.last?.isUnchecked == true)
  }

  @Test func readsANoteOnlyRoundWaitingForReview() throws {
    let withNote = try noteOnlyReview(note: "Shipped the shortcut; nothing else to attach.")
    #expect(withNote.needs == [.review(stepId: "build", roundId: "r2")])
    #expect(withNote.rounds[1].isNoteOnlyReview)
    #expect(withNote.rounds[1].note == "Shipped the shortcut; nothing else to attach.")
    // Without a note the round still waits for the person.
    let bare = try noteOnlyReview(note: nil)
    #expect(bare.needs == [.review(stepId: "build", roundId: "r2")])
    #expect(bare.rounds[1].note == nil && bare.rounds[1].document == nil)
    // An artifact-backed round keeps its document.
    let documented: TaskView = try taskView().decode()
    #expect(documented.rounds[0].document?.artifactId == "art_1" && !documented.rounds[0].isNoteOnlyReview)
    #expect(!documented.rounds[1].isNoteOnlyReview)
  }

  @Test func sendsDocumentBackWithoutWaitingForLocalComments() async throws {
    let channel = RecordingChannel(["tasks.review": taskView()])
    let documented: TaskView = try taskView().decode()
    let view = try noteOnlyReview(note: nil)
    let bare = view.rounds[1]
    var round = bare
    round.document = try #require(documented.rounds[0].document)
    #expect(!round.needsSendBackReason(note: nil))
    _ = try await HostClient(channel: channel).reviewRound(taskId: view.id, roundId: round.id, approve: false, note: nil)
    #expect(channel.requests.count == 1)
    #expect(
      channel.requests.first?.params == ["taskId": .string(view.id), "roundId": .string(round.id), "approve": false])
    #expect(bare.needsSendBackReason(note: nil))
    #expect(!bare.needsSendBackReason(note: "Fix the example"))
  }

  @Test func reviewsANoteOnlyRoundWithoutADocument() async throws {
    let channel = RecordingChannel(["tasks.review": taskView()])
    let client = HostClient(channel: channel)
    _ = try await client.reviewRound(taskId: "t-1", roundId: "r2", approve: true, note: nil)
    _ = try await client.reviewRound(taskId: "t-1", roundId: "r2", approve: false, note: "Add the empty case.")
    #expect(channel.requests[0].params == ["taskId": "t-1", "roundId": "r2", "approve": true])
    #expect(
      channel.requests[1].params == [
        "taskId": "t-1", "roundId": "r2", "approve": false, "note": "Add the empty case.",
      ])
  }

  @Test func leavesOutANoteNotWritten() async throws {
    let channel = RecordingChannel(["tasks.review": taskView()])
    _ = try await HostClient(channel: channel).reviewRound(taskId: "t-1", roundId: "r1", approve: true, note: nil)
    #expect(channel.requests[0].params == ["taskId": "t-1", "roundId": "r1", "approve": true])
  }

  @Test(arguments: ["prompt", "outcomes", "sendBackLimit"])
  func isolatesUnreadableWorkflowRows(missing: String) async throws {
    func entry(_ id: String, _ definition: JSONValue) -> JSONValue {
      [
        "id": .string(id), "name": .string(id), "source": "user", "workflow": definition,
        "problems": [], "approval": "approved", "hash": "reviewed", "pins": [:],
      ]
    }
    var broken = try #require(workflow.objectValue)
    if missing == "sendBackLimit" {
      broken.removeValue(forKey: missing)
    } else {
      guard case .array(var steps)? = broken["steps"], var step = steps.first?.objectValue else {
        Issue.record("Expected workflow steps")
        return
      }
      step.removeValue(forKey: missing)
      steps[0] = .object(step)
      broken["steps"] = .array(steps)
    }
    let list: JSONValue = [entry("before", workflow), entry("broken", .object(broken)), entry("after", workflow)]
    let client = HostClient(channel: RecordingChannel(["workflows.list": list]))
    let valid = try await client.workflows()
    #expect(valid.map(\.id) == ["before", "after"])
    let rows = try await client.workflowRows()
    #expect(rows.count == 3)
    #expect(rows[1].entry == nil)
    #expect(rows[1].name == "broken")
  }

  @Test func ambiguousWorkflowIdsHaveNoActionableEntry() async throws {
    func entry(_ id: String) -> JSONValue {
      [
        "id": .string(id), "name": "Workflow", "source": "user", "workflow": workflow,
        "problems": [], "approval": "approved", "hash": "reviewed", "pins": [:],
      ]
    }
    let list: JSONValue = [entry(""), entry("same"), ["id": "same"], entry("distinct")]
    let client = HostClient(channel: RecordingChannel(["workflows.list": list]))
    let rows = try await client.workflowRows()
    #expect(rows.map(\.id) == ["unreadable:0", "unreadable:1", "unreadable:2", "entry:distinct"])
    #expect(rows.compactMap(\.entry).map(\.id) == ["distinct"])
  }

  @Test func readsAWorkflowWithItsApprovedSnapshot() async throws {
    let channel = RecordingChannel([
      "workflows.read": [
        "entry": [
          "id": "release", "source": "user", "workflow": workflow, "name": "Release", "problems": [],
          "approval": "changed", "hash": "new-hash", "origin": nil,
          "file": "/Users/me/.kettu/workflows/release.yaml", "addedAt": 10, "approvedAt": 100, "changedAt": 200,
          "pins": [:],
        ],
        "text": "format: 1\nname: Release v2\n",
        "approved": [
          "hash": "old-hash",
          "text": "format: 1\nname: Release\n",
          "workflow": nil,
          "approvedAt": 100,
          "changedAt": 200,
        ],
      ]
    ])
    let file = try await HostClient(channel: channel).workflow("release")
    #expect(channel.requests.first?.method == "workflows.read")
    #expect(channel.requests.first?.params == ["workflowId": "release"])
    #expect(file.entry.approvedAt == 100 && file.entry.changedAt == 200)
    #expect(file.approved?.hash == "old-hash" && file.approved?.text == "format: 1\nname: Release\n")
  }

  @Test func togglesWorkflowEnabledState() async throws {
    let disabledEntry: JSONValue = [
      "id": "feature-development", "source": "official", "workflow": workflow, "name": "Feature development",
      "problems": [], "approval": "official", "hash": "h1", "origin": nil,
      "file": "/Users/me/.kettu/workflows/feature-development.yaml", "addedAt": 10, "pins": [:], "enabled": false,
    ]
    let channel = RecordingChannel(["workflows.setEnabled": disabledEntry])
    let updated = try await HostClient(channel: channel).setWorkflowEnabled("feature-development", enabled: false)
    #expect(channel.requests.first?.method == "workflows.setEnabled")
    #expect(channel.requests.first?.params == ["workflowId": "feature-development", "enabled": false])
    #expect(updated.enabled == false && !updated.isEnabled && !updated.usable)
  }
}

@Suite struct WorkflowUsabilityAndSelection {
  private func makeEntry(
    id: String,
    source: String = "user",
    approval: String = "approved",
    enabled: Bool? = true,
    readable: Bool = true,
    problems: [JSONValue] = []
  ) throws -> WorkflowEntry {
    var json: JSONObject = [
      "id": .string(id), "source": .string(source), "workflow": readable ? workflow : .null,
      "name": .string(id), "problems": .array(problems), "approval": .string(approval),
      "hash": .string("hash-\(id)"), "origin": .null, "file": .string("/Users/me/.kettu/workflows/\(id).yaml"),
      "addedAt": 10, "pins": [:],
    ]
    if let enabled { json["enabled"] = .bool(enabled) }
    return try JSONValue.object(json).decode()
  }

  private func isolatedDefaults() -> (defaults: UserDefaults, suite: String) {
    let suite = "YuyuKitTests.WorkflowChoice.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.removePersistentDomain(forName: suite)
    return (defaults, suite)
  }

  @Test func blockMatchesUsableForEnabledEntriesAndUnknownApproval() throws {
    let official = try makeEntry(id: "official", source: "official", approval: "official", enabled: true)
    let legacyApproved = try makeEntry(id: "legacy", approval: "approved", enabled: nil)
    let disabled = try makeEntry(id: "disabled", source: "official", approval: "official", enabled: false)
    let pending = try makeEntry(id: "pending", approval: "pending", enabled: true)
    let changed = try makeEntry(id: "changed", approval: "changed", enabled: true)
    let unknownApproval = try makeEntry(id: "future", approval: "quarantined", enabled: true)
    let unreadable = try makeEntry(id: "unreadable", approval: "approved", enabled: true, readable: false)
    let problematic = try makeEntry(
      id: "problematic", approval: "approved", enabled: true,
      problems: [["at": "steps[0]", "message": "Invalid step"]])

    #expect(official.usable && official.block == nil)
    #expect(legacyApproved.isEnabled && legacyApproved.usable && legacyApproved.block == nil)
    #expect(!disabled.isEnabled && !disabled.usable && disabled.block == nil)
    #expect(!pending.usable && pending.block == .pending && pending.block?.waits == true)
    #expect(!changed.usable && changed.block == .changed && changed.block?.waits == true)
    #expect(
      unknownApproval.approval == .unknown && !unknownApproval.usable
        && unknownApproval.block == .unavailable && unknownApproval.block?.waits == false)
    #expect(!unreadable.usable && unreadable.block == .unreadable && unreadable.block?.waits == false)
    #expect(!problematic.usable && problematic.block == .problems && problematic.block?.waits == false)

    for entry in [official, legacyApproved, disabled, pending, changed, unknownApproval, unreadable, problematic] {
      #expect(entry.usable == (entry.isEnabled && entry.block == nil))
    }
  }

  @Test func menuFilteringHidesDisabledAndKeepsEnabledBlockedRows() throws {
    let entries = try [
      makeEntry(id: "disabled-official", source: "official", approval: "official", enabled: false),
      makeEntry(id: "unknown-approval", approval: "revoked", enabled: true),
      makeEntry(id: "pending-wf", approval: "pending", enabled: true),
      makeEntry(id: "disabled-pending", approval: "pending", enabled: false),
      makeEntry(id: "usable-official", source: "official", approval: "official", enabled: true),
      makeEntry(id: "usable-approved", approval: "approved", enabled: nil),
    ]

    #expect(
      WorkflowMenu.entries(from: entries).map(\.id) == [
        "unknown-approval", "pending-wf", "usable-official", "usable-approved",
      ])
    #expect(WorkflowMenu.usableEntries(from: entries).map(\.id) == ["usable-official", "usable-approved"])
  }

  @Test func defaultSelectionSkipsDisabledAndUnapprovedOrUnknownEntries() throws {
    let entries = try [
      makeEntry(id: "disabled-first", source: "official", approval: "official", enabled: false),
      makeEntry(id: "unknown-second", approval: "future_state", enabled: true),
      makeEntry(id: "pending-third", approval: "pending", enabled: true),
      makeEntry(id: "changed-fourth", approval: "changed", enabled: true),
      makeEntry(id: "unreadable-fifth", approval: "approved", enabled: true, readable: false),
      makeEntry(
        id: "problem-sixth", approval: "approved", enabled: true,
        problems: [["at": "steps", "message": "Empty"]]),
      makeEntry(id: "usable-seventh", approval: "approved", enabled: true),
    ]

    #expect(WorkflowMenu.defaultEntry(in: entries)?.id == "usable-seventh")
    #expect(WorkflowMenu.resolve(rememberedId: nil, in: entries)?.entry.id == "usable-seventh")
    #expect(WorkflowMenu.resolve(rememberedId: "disabled-first", in: entries)?.entry.id == "usable-seventh")
    #expect(WorkflowMenu.resolve(rememberedId: "unknown-second", in: entries)?.entry.id == "usable-seventh")

    let unusableOnly = Array(entries.dropLast())
    #expect(WorkflowMenu.defaultEntry(in: unusableOnly) == nil)
    #expect(WorkflowMenu.resolve(rememberedId: "disabled-first", in: unusableOnly) == nil)
  }

  @Test func chooseUsableRejectsUnusableWorkflowsAndAcceptsChatOrUsable() throws {
    let (defaults, suite) = isolatedDefaults()
    defer { defaults.removePersistentDomain(forName: suite) }

    let entries = try [
      makeEntry(id: "disabled", source: "official", approval: "official", enabled: false),
      makeEntry(id: "unknown", approval: "future_state", enabled: true),
      makeEntry(id: "pending", approval: "pending", enabled: true),
      makeEntry(id: "usable", approval: "approved", enabled: true),
    ]

    var choice = WorkflowChoice(defaults: defaults)
    let acceptedDisabled = choice.chooseUsable("disabled", host: "h1", project: "/p1", entries: entries)
    let acceptedUnknown = choice.chooseUsable("unknown", host: "h1", project: "/p1", entries: entries)
    let acceptedPending = choice.chooseUsable("pending", host: "h1", project: "/p1", entries: entries)
    let acceptedMissing = choice.chooseUsable("missing", host: "h1", project: "/p1", entries: entries)
    #expect(!acceptedDisabled && !acceptedUnknown && !acceptedPending && !acceptedMissing)
    #expect(choice.chosen(host: "h1", project: "/p1") == nil)

    let acceptedUsable = choice.chooseUsable("usable", host: "h1", project: "/p1", entries: entries)
    #expect(acceptedUsable)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == "usable")

    let acceptedChat = choice.chooseUsable(nil, host: "h1", project: "/p1", entries: entries)
    #expect(acceptedChat)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == nil)
  }

  @Test func selectForWorkflowModeRecoversStaleDisabledAndUnknownChoices() throws {
    let (defaults, suite) = isolatedDefaults()
    defer { defaults.removePersistentDomain(forName: suite) }

    let disabled = try makeEntry(id: "wf-disabled", source: "official", approval: "official", enabled: false)
    let unknown = try makeEntry(id: "wf-unknown", approval: "held", enabled: true)
    let usable = try makeEntry(id: "wf-usable", approval: "approved", enabled: true)

    // Fresh project skips disabled and unknown entries when selecting a default workflow.
    var choice = WorkflowChoice(defaults: defaults)
    let picked = choice.selectForWorkflowMode(host: "h1", project: "/p1", entries: [disabled, unknown, usable])
    #expect(picked?.id == "wf-usable")
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == "wf-usable")

    // Previously persisted choice becoming disabled falls back and updates persistence.
    choice.choose("wf-disabled", host: "h1", project: "/p2")
    let recovered = choice.selectForWorkflowMode(host: "h1", project: "/p2", entries: [disabled, unknown, usable])
    #expect(recovered?.id == "wf-usable")
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p2") == "wf-usable")

    // Previously persisted choice with unknown approval and no usable fallback is cleared.
    choice.choose("wf-unknown", host: "h1", project: "/p3")
    let none = choice.selectForWorkflowMode(
      host: "h1", project: "/p3", entries: [disabled, unknown], loaded: true, error: nil)
    #expect(none == nil)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p3") == nil)

    // Before the library loads or after an empty fetch error, a persisted choice is not wiped.
    choice.choose("wf-usable", host: "h1", project: "/p4")
    let beforeLoad = choice.selectForWorkflowMode(host: "h1", project: "/p4", entries: [], loaded: false)
    #expect(beforeLoad == nil)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p4") == "wf-usable")
    let onError = choice.selectForWorkflowMode(
      host: "h1", project: "/p4", entries: [], loaded: true, error: "offline")
    #expect(onError == nil)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p4") == "wf-usable")
  }

  @Test func reconcileRecoversPersistedWorkflowAcrossLibraryUpdates() throws {
    let (defaults, suite) = isolatedDefaults()
    defer { defaults.removePersistentDomain(forName: suite) }

    var choice = WorkflowChoice(defaults: defaults)
    choice.choose("wf-a", host: "h1", project: "/p1")
    choice.choose("wf-other", host: "h1", project: "/p2")

    // Not loaded yet: keep persisted choice untouched.
    let whileLoading = choice.reconcile(host: "h1", project: "/p1", entries: [], loaded: false)
    #expect(whileLoading == "wf-a")
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == "wf-a")

    // Transient error with empty entries: keep persisted choice untouched.
    let onError = choice.reconcile(host: "h1", project: "/p1", entries: [], loaded: true, error: "timeout")
    #expect(onError == "wf-a")
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == "wf-a")

    // wf-a gets disabled on host: recover to usable wf-b without touching /p2.
    let disabledA = try makeEntry(id: "wf-a", approval: "approved", enabled: false)
    let usableB = try makeEntry(id: "wf-b", approval: "approved", enabled: true)
    let recovered = choice.reconcile(host: "h1", project: "/p1", entries: [disabledA, usableB], loaded: true)
    #expect(recovered == "wf-b")
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == "wf-b")
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p2") == "wf-other")

    // wf-b later transitions to an unknown approval state with no usable fallback: clear stale choice.
    let unknownB = try makeEntry(id: "wf-b", approval: "suspended", enabled: true)
    let cleared = choice.reconcile(host: "h1", project: "/p1", entries: [disabledA, unknownB], loaded: true)
    #expect(cleared == nil)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p1") == nil)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p2") == "wf-other")

    // A project with no persisted choice stays nil (Chat mode).
    let chatProject = choice.reconcile(host: "h1", project: "/p3", entries: [usableB], loaded: true)
    #expect(chatProject == nil)
    #expect(WorkflowChoice(defaults: defaults).chosen(host: "h1", project: "/p3") == nil)
  }
}

@Suite struct TaskRecoveries {
  private func need(_ fields: JSONValue) throws -> TaskNeed { try fields.decode() }

  private func stuck(_ reason: String) throws -> TaskNeed {
    try need(["kind": "stuck", "stepId": "build", "roundId": "r2", "reason": .string(reason)])
  }

  private func blocked(_ reason: JSONValue) throws -> BlockedReason {
    guard case .blocked(_, let reason) = try need(["kind": "blocked", "stepId": "build", "reason": reason]) else {
      return .unknown
    }
    return reason
  }

  @Test(arguments: [("max_rounds", TaskRecovery.extendRounds(5)), ("max_duration", .extendMinutes(30))])
  func offersToContinueATaskPausedAtItsLimit(kind: String, recovery: TaskRecovery) throws {
    let paused = try need([
      "kind": "circuit_breaker", "stepId": "build", "reason": .string(kind), "rounds": 12, "elapsedMs": 90_000,
      "limit": 12,
    ])
    #expect(paused.recovery(hostVersion: "0.1.107") == recovery)
  }

  @Test func offersNothingForALimitTheComputerDoesNotDescribe() throws {
    let bare = try need(["kind": "circuit_breaker", "stepId": "build", "reason": "max_rounds"])
    #expect(bare == .paused(stepId: "build", limit: nil))
    #expect(bare.recovery(hostVersion: "0.1.107") == nil)
  }

  @Test func offersAStuckStepWhatItsReasonTakes() throws {
    #expect(try stuck("send_back_limit").recovery(hostVersion: "0.2.14") == .allowSendBack)
    #expect(try stuck("send_back_limit").recovery(hostVersion: "0.2.17") == .allowSendBack)
    #expect(try stuck("send_back_limit").recovery(hostVersion: "0.2.18") == .allowSendBack)
    #expect(try stuck("send_back_limit").recovery(hostVersion: YuyuHostVersion.SINCE_KETTU_0_1_112) == .allowSendBack)
    #expect(try stuck("paths_outside").recovery(hostVersion: "0.1.100") == nil)
    #expect(try stuck("something_new").recovery(hostVersion: "0.0.0") == nil)
  }

  @Test(
    arguments: [nil, "0.1.9", "0.1.52", "0.1.53", "0.2.13", "0.2.14-beta.1", "0.2.18-beta.1", "0.0.0", "bad", "1.2.3.4"] as [String?])
  func offersAStuckStepNothingOnAComputerWithoutTheRequests(version: String?) throws {
    #expect(try stuck("send_back_limit").recovery(hostVersion: version) == nil)
  }

  @Test func readsWhyAStepIsBlockedAndWhetherRetryHelps() throws {
    #expect(try blocked(["kind": "tools", "missing": ["figma"]]) == .tools(missing: ["figma"]))
    #expect(try blocked(["kind": "host_offline", "host": "nas", "hostId": nil]) == .hostOffline(host: "nas"))
    #expect(try blocked(["kind": "host_unknown", "host": "nas"]) == .hostUnknown(host: "nas"))
    let project = try blocked(["kind": "project_unknown", "host": "nas", "project": "web"])
    #expect(project == .projectUnknown(host: "nas", project: "web") && project.canRetry)
    let pool = try blocked([
      "kind": "pool_unavailable", "empty": false, "issues": [["agentId": "codex", "model": "m", "why": "limit"]],
    ])
    #expect(pool == .poolUnavailable(empty: false, issues: [.init(agentId: "codex", model: "m", why: "limit")]))
    #expect(!pool.canRetry)
    #expect(
      try blocked(["kind": "pool_conflict", "conflict": "review"])
        == .poolConflict(conflict: "review", agentId: nil, model: nil))
  }

  @Test(arguments: ["tools", "host_offline", "host_unknown", "project_unknown", "pool_unavailable", "pool_conflict"])
  func keepsABlockedStepWhoseReasonLacksItsFields(kind: String) throws {
    #expect(try blocked(["kind": .string(kind)]) == .unknown)
  }
}

@Suite struct TaskRecoveryRequests {
  @Test func sendsOnlyWhatEachRequestTakes() async throws {
    let methods = ["tasks.extendCircuitBreaker", "tasks.extendSendBackLimit"]
    let channel = RecordingChannel(Dictionary(uniqueKeysWithValues: methods.map { ($0, taskView()) }))
    let client = HostClient(channel: channel)
    _ = try await client.extendCircuitBreaker(taskId: "t1", by: .extendRounds(5), note: nil)
    _ = try await client.extendCircuitBreaker(taskId: "t1", by: .extendMinutes(30), note: "go")
    _ = try await client.extendSendBackLimit(taskId: "t1", stepId: "build")
    #expect(channel.requests.map(\.method) == [methods[0], methods[0], methods[1]])
    #expect(
      channel.requests.map(\.params) == [
        ["taskId": "t1", "addRounds": 5], ["taskId": "t1", "addDurationMinutes": 30, "note": "go"],
        ["taskId": "t1", "stepId": "build"],
      ])
  }

  @Test func resolvesWorkflowStepTitleOnlyWhenTitleLocked() throws {
    let decoder = JSONDecoder()
    let unlocked = try decoder.decode(
      SessionTaskRef.self,
      from: Data(#"{"taskId":"t1","stepId":"build","roundId":"r1"}"#.utf8)
    )
    #expect(unlocked.titleLocked == nil)
    // Default composite session title must not replace the step name.
    #expect(unlocked.resolvedStepTitle(stepName: "Build", sessionTitle: "Export shortcut · Build") == "Build")
    #expect(
      unlocked.resolvedStepTitle(stepName: nil, sessionTitle: "Export shortcut · Build") == "Export shortcut · Build")

    let locked = try decoder.decode(
      SessionTaskRef.self,
      from: Data(#"{"taskId":"t1","stepId":"build","roundId":"r1","titleLocked":true}"#.utf8)
    )
    #expect(locked.titleLocked == true)
    #expect(locked.resolvedStepTitle(stepName: "Build", sessionTitle: "  Custom step name  ") == "Custom step name")
    #expect(locked.resolvedStepTitle(stepName: "Build", sessionTitle: "   ") == "Build")
  }
}

@Suite struct HeldByUserDecodingAndNeeds {
  private func decodeTask(
    status: String = "running",
    stepHeld: JSONValue? = nil,
    roundHeld: JSONValue? = nil,
    needs: [JSONValue] = []
  ) throws -> TaskView {
    try payload(status: status, stepHeld: stepHeld, roundHeld: roundHeld, needs: needs).decode()
  }

  private func payload(
    status: String = "running", stepHeld: JSONValue? = nil, roundHeld: JSONValue? = nil, needs: [JSONValue] = [],
    roundId: String = "r2", roundHost: String? = nil
  ) throws -> JSONValue {
    var fields = try #require(taskView().objectValue)
    fields["status"] = .string(status)
    if case .array(var steps)? = fields["steps"], var buildStep = steps[1].objectValue {
      if let stepHeld { buildStep["heldByUser"] = stepHeld }
      steps[1] = .object(buildStep)
      fields["steps"] = .array(steps)
    }
    if case .array(var rounds)? = fields["rounds"], var buildRound = rounds[1].objectValue {
      buildRound["id"] = .string(roundId)
      if let roundHost { buildRound["hostId"] = .string(roundHost) }
      if let roundHeld { buildRound["heldByUser"] = roundHeld }
      rounds[1] = .object(buildRound)
      fields["rounds"] = .array(rounds)
    }
    fields["needs"] = .array(needs)
    return .object(fields)
  }

  private func target(
    _ view: TaskView, host: String = "home", connected: Bool = true, running: Bool = false
  ) -> StepHoldTarget? {
    StepHoldTarget(
      view: view, ref: SessionTaskRef(taskId: "t-0123456789ab", stepId: "build", roundId: "r2"),
      taskHostId: host, sessionHostId: "home", sessionId: "s-build", connected: connected,
      isActivelyRunning: running, stepName: "Build")
  }

  @Test func stepHoldRequiresTheCurrentComputerAndIdleStep() throws {
    let held = try decodeTask(stepHeld: "talking", roundHeld: "talking")
    #expect(target(held)?.state == .talking(stepName: "Build"))
    #expect(target(held, running: true) == nil)
    #expect(target(held, connected: false) == nil)
    #expect(target(held, host: "other") == nil)
    let legacy = try decodeTask()
    #expect(target(legacy) == nil)
    let cancelled = try decodeTask(status: "cancelled")
    #expect(target(cancelled, running: true)?.state == .workflowStopped(canReturnToOrigin: true))
    #expect(target(cancelled)?.origin == "s-parent")
    var changed = held
    changed.summary.steps[1].hostId = "other"
    #expect(target(changed) == nil)
    changed = held
    changed.rounds[1].state = .done
    #expect(target(changed) == nil)
    changed = held
    changed.summary.archivedAt = 4_000
    #expect(target(changed) == nil)
    var reused = held
    var next = held.rounds[1]
    next.id = "r3"
    next.n = 3
    reused.rounds.append(next)
    #expect(target(reused)?.roundId == "r3")
    #expect(target(held)?.matches(reused) == false)
  }

  @Test @MainActor func keepGoingRechecksTheRoundAndSendsOnceWithoutANote() async throws {
    let held = try payload(stepHeld: "stopped", roundHeld: "stopped")
    let view: TaskView = try held.decode()
    let shown = try #require(target(view))
    #expect(shown.state == .stopped)
    let channel = RecordingChannel(["tasks.get": held, "tasks.retry": taskView()])
    let client = HostClient(channel: channel)
    let actions = StepHoldActions()
    let result = try await actions.send(
      shown, stop: false, client: client, canSend: { true },
      verify: {
        #expect(actions.busy)
        let duplicate = try? await actions.send(
          shown, stop: false, client: client, canSend: { true }, verify: { true },
          stopWorkflow: { try await client.cancelTask($0) })
        #expect(duplicate == nil)
        return true
      }, stopWorkflow: { try await client.cancelTask($0) })
    #expect(result?.id == shown.taskId)
    #expect(!actions.busy)
    #expect(channel.requests.map(\.method) == ["tasks.get", "tasks.retry"])
    #expect(channel.requests.last?.params == ["taskId": .string(shown.taskId), "stepId": "build"])

    for changed in [
      taskView(), try payload(roundHeld: "talking"), try payload(roundHeld: "stopped", roundId: "r3"),
      try payload(roundHeld: "stopped", roundHost: "other"),
    ] {
      let moved = RecordingChannel(["tasks.get": changed])
      let other = HostClient(channel: moved)
      for stop in [false, true] {
        _ = try await actions.send(
          shown, stop: stop, client: other, canSend: { true }, verify: { true },
          stopWorkflow: { try await other.cancelTask($0) })
      }
      #expect(moved.requests.map(\.method) == ["tasks.get", "tasks.get"])
    }
  }

  @Test @MainActor func failedHoldRequestReleasesBothButtonsAndDisconnectBlocksTheWrite() async throws {
    let held = try payload(roundHeld: "stopped")
    let view: TaskView = try held.decode()
    let shown = try #require(target(view))
    let actions = StepHoldActions()
    let failed = RecordingChannel(["tasks.get": held])
    do {
      _ = try await actions.send(
        shown, stop: false, client: HostClient(channel: failed), canSend: { true }, verify: { true },
        stopWorkflow: { _ in nil })
      Issue.record("Expected the missing retry reply to fail")
    } catch {
      #expect(failed.requests.map(\.method) == ["tasks.get", "tasks.retry"])
    }
    #expect(!actions.busy)
    let channel = RecordingChannel(["tasks.get": held, "tasks.cancel": try payload(status: "cancelled")])
    let client = HostClient(channel: channel)
    _ = try await actions.send(
      shown, stop: true, client: client, canSend: { channel.requests.isEmpty }, verify: { false },
      stopWorkflow: { try await client.cancelTask($0) })
    #expect(channel.requests.map(\.method) == ["tasks.get"])
    _ = try await actions.send(
      shown, stop: true, client: client, canSend: { true }, verify: { false },
      stopWorkflow: { try await client.cancelTask($0) })
    #expect(channel.requests.map(\.method) == ["tasks.get", "tasks.get", "tasks.cancel"])
  }

  @Test func decodesHeldByUserOnRoundViewAndStepSummary() throws {
    let omitted = try decodeTask()
    #expect(omitted.steps[1].heldByUser == nil)
    #expect(omitted.rounds[1].heldByUser == nil)

    let explicitNull = try decodeTask(stepHeld: .null, roundHeld: .null)
    #expect(explicitNull.steps[1].heldByUser == nil)
    #expect(explicitNull.rounds[1].heldByUser == nil)

    let stopped = try decodeTask(stepHeld: "stopped", roundHeld: "stopped")
    #expect(stopped.steps[1].heldByUser == .stopped)
    #expect(stopped.rounds[1].heldByUser == .stopped)

    let talking = try decodeTask(stepHeld: "talking", roundHeld: "talking")
    #expect(talking.steps[1].heldByUser == .talking)
    #expect(talking.rounds[1].heldByUser == .talking)

    // Unknown values from a newer host fall back to `.talking` rather than failing decoding.
    let unknown = try decodeTask(stepHeld: "paused_elsewhere", roundHeld: "future_hold_mode")
    #expect(unknown.steps[1].heldByUser == .talking)
    #expect(unknown.rounds[1].heldByUser == .talking)
  }

  @Test func roundTripsHeldByUserThroughCachedTaskSummary() throws {
    let stopped = try decodeTask(stepHeld: "stopped", roundHeld: "stopped")
    let data = try JSONEncoder().encode(stopped.summary)
    let restored = try JSONDecoder().decode(TaskSummary.self, from: data)
    #expect(restored.steps[1].heldByUser == .stopped)
    #expect(restored.steps[0].heldByUser == nil)
  }

  @Test func hidesNeedsForHeldStepsAndCancelledTasks() throws {
    let stuckBuild: JSONValue = [
      "kind": "stuck", "stepId": "build", "roundId": "r2", "reason": "no_report", "detail": nil,
    ]
    let reviewPlan: JSONValue = ["kind": "review", "stepId": "plan", "roundId": "r1"]

    // Unheld running task keeps both needs.
    let unheld = try decodeTask(needs: [stuckBuild, reviewPlan])
    #expect(unheld.actionableNeeds().count == 2)

    // Held on the round suppresses its stuck panel while keeping sibling step needs.
    let roundHeld = try decodeTask(roundHeld: "stopped", needs: [stuckBuild, reviewPlan])
    #expect(roundHeld.actionableNeeds() == [.review(stepId: "plan", roundId: "r1")])

    // Held on the step summary suppresses needs for that step too.
    let stepHeld = try decodeTask(stepHeld: "talking", needs: [stuckBuild, reviewPlan])
    #expect(stepHeld.actionableNeeds() == [.review(stepId: "plan", roundId: "r1")])

    // Cancelled task exposes no actionable needs.
    let cancelled = try decodeTask(status: "cancelled", needs: [stuckBuild, reviewPlan])
    #expect(cancelled.actionableNeeds().isEmpty)
  }

  @Test func holdingTheStepWithdrawsTheVisibleReviewEvenWhenRawNeedsDoNotChange() throws {
    let review: JSONValue = ["kind": "review", "stepId": "build", "roundId": "r2"]
    let waiting = try decodeTask(needs: [review])
    let held = try decodeTask(stepHeld: "talking", needs: [review])
    #expect(waiting.needs == held.needs)
    #expect(waiting.actionableNeeds() == [.review(stepId: "build", roundId: "r2")])
    #expect(held.actionableNeeds().isEmpty)
  }

  @Test func cancelledWorkflowNeverEntersNeedsYouEvenWithStaleStepWait() throws {
    var taskFields = summaryFields(status: "cancelled")
    taskFields["needsYou"] = true
    let task: TaskSummary = try JSONValue.object(taskFields).decode()
    var stepSessionFields = try #require(
      session(origin: "task", task: ["taskId": .string(task.id), "stepId": "build", "roundId": "r2"]).objectValue)
    stepSessionFields["permissionCount"] = 1
    stepSessionFields["attention"] = "permission"
    let stepSession: SessionSummary = try JSONValue.object(stepSessionFields).decode()

    let summaries = [stepSession.id: stepSession]
    let built = HomeTreeBuilder.build(summaries: summaries, tasks: [task.id: task], projects: [])
    #expect(task.inWorkflowHistory(summaries))
    #expect(built.nodes.isEmpty)

    // A cached row can still exist while Home moves the stopped task to history.
    let node = HomeTreeBuilder.taskNode(task, summaries: summaries, index: built.index)
    #expect(node.children.contains { $0.session?.id == stepSession.id && $0.waits })
    #expect(!node.ownWaits)
    #expect(!node.needsYou)
    #expect(node.requests == 0)
  }

  @Test func resolvesStepHoldBarVisibilityAcrossIdleAndActiveTurns() {
    // Held and idle -> shown.
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .running, heldByUser: .stopped, isActivelyRunning: false, stepName: "Build",
        canReturnToOrigin: true
      ) == .stopped
    )
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .running, heldByUser: .talking, isActivelyRunning: false, stepName: "Build",
        canReturnToOrigin: true
      ) == .talking(stepName: "Build")
    )

    // Held while a turn is actively running -> hidden until the turn finishes.
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .running, heldByUser: .stopped, isActivelyRunning: true, stepName: "Build",
        canReturnToOrigin: true
      ) == nil
    )
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .running, heldByUser: .talking, isActivelyRunning: true, stepName: "Build",
        canReturnToOrigin: true
      ) == nil
    )

    // Workflow stopped -> stays visible whether idle or actively chatting in the step session.
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .cancelled, heldByUser: nil, isActivelyRunning: true, stepName: "Build",
        canReturnToOrigin: true
      ) == .workflowStopped(canReturnToOrigin: true)
    )
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .cancelled, heldByUser: nil, isActivelyRunning: false, stepName: "Build",
        canReturnToOrigin: false
      ) == .workflowStopped(canReturnToOrigin: false)
    )

    // Unheld running step -> hidden.
    #expect(
      StepHoldBarState.resolve(
        taskStatus: .running, heldByUser: nil, isActivelyRunning: false, stepName: "Build",
        canReturnToOrigin: true
      ) == nil
    )
  }

  private func decodeDelivery(
    taskId: String = "t-0123456789ab",
    status: String = "cancelled",
    deliverables: [JSONValue] = [],
    written: JSONValue? = nil
  ) throws -> TaskDeliveryEntry {
    let json: JSONValue = [
      "id": "d-1",
      "taskId": .string(taskId),
      "title": "Export shortcut",
      "status": .string(status),
      "steps": 3,
      "durationMs": 1_080_000,
      "deliverables": .array(deliverables),
      "written": written ?? .null,
      "publishAsked": .null,
    ]
    return try json.decode()
  }

  @Test func hidesDuplicateCancelledDeliveryOnlyWhenBareAndCoveredByStartedSuggestion() throws {
    let startedCard: WorkflowSuggestion = try JSONValue.object(
      suggestionFields(answer: ["kind": "started", "taskId": "t-0123456789ab", "items": []])
    ).decode()
    let otherTaskCard: WorkflowSuggestion = try JSONValue.object(
      suggestionFields(answer: ["kind": "started", "taskId": "t-other", "items": []])
    ).decode()
    let waitingCard: WorkflowSuggestion = try JSONValue.object(
      suggestionFields(answer: ["kind": "waiting"])
    ).decode()

    // Bare cancelled delivery with matching started suggestion and task in host -> hidden.
    let bareCancelled = try decodeDelivery(status: "cancelled")
    #expect(bareCancelled.isHiddenByStartedSuggestion(suggestions: [startedCard], hasTaskInHost: true))

    // Missing from host.tasks -> shown (the suggestion card no longer renders the stopped row).
    #expect(!bareCancelled.isHiddenByStartedSuggestion(suggestions: [startedCard], hasTaskInHost: false))

    // No matching suggestion card in conversation -> shown.
    #expect(!bareCancelled.isHiddenByStartedSuggestion(suggestions: [], hasTaskInHost: true))
    #expect(!bareCancelled.isHiddenByStartedSuggestion(suggestions: [otherTaskCard, waitingCard], hasTaskInHost: true))

    // Cancelled delivery with deliverables -> shown as full card.
    let withDeliverable = try decodeDelivery(
      status: "cancelled",
      deliverables: [["kind": "document", "artifactId": "art_1", "version": 1, "title": "Design"]]
    )
    #expect(!withDeliverable.isHiddenByStartedSuggestion(suggestions: [startedCard], hasTaskInHost: true))

    // Cancelled delivery with agent-written workflow -> shown as full card.
    let withWritten = try decodeDelivery(
      status: "cancelled",
      written: ["agentId": "claude-code"]
    )
    #expect(!withWritten.isHiddenByStartedSuggestion(suggestions: [startedCard], hasTaskInHost: true))

    // Done and dropped deliveries are never hidden.
    let done = try decodeDelivery(status: "done")
    let dropped = try decodeDelivery(status: "dropped")
    #expect(!done.isHiddenByStartedSuggestion(suggestions: [startedCard], hasTaskInHost: true))
    #expect(!dropped.isHiddenByStartedSuggestion(suggestions: [startedCard], hasTaskInHost: true))
  }
}

@Test func retryOnlyMatchesTheDisplayedWaitAndRound() throws {
  let need = TaskNeed.blocked(stepId: "build", reason: .tools(missing: ["git"]))
  var shown = try taskView().decode(as: TaskView.self)
  shown.needs = [need]
  shown.waiting[0].stepId = "build"
  shown.waiting[0].blocked = .tools(missing: ["git"])
  var current = shown
  #expect(current.matchesRetry(shown, need))
  current.waiting[0].since += 1
  #expect(!current.matchesRetry(shown, need))
  current = shown
  current.rounds[1].id = "another"
  #expect(!current.matchesRetry(shown, need))
  current = shown
  current.summary.createdAt += 1
  #expect(!current.matchesRetry(shown, need))
  current = shown
  current.summary.steps[1].sessionId = "another"
  #expect(!current.matchesRetry(shown, need))
}
