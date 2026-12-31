import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class VersionChannel: HostChannel {
  private let handler: @Sendable (String, JSONValue) throws -> JSONValue
  private let asked = Mutex<[(String, JSONValue)]>([])

  init(_ handler: @escaping @Sendable (String, JSONValue) throws -> JSONValue) {
    self.handler = handler
  }

  var requests: [(method: String, params: JSONValue)] {
    asked.withLock { $0.map { ($0.0, $0.1) } }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    return try handler(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func stepJSON(
  id: String,
  name: String,
  prompt: String = "Do work.",
  by: String = "agent",
  youReview: Bool = false,
  mcp: [String] = [],
  skills: [String] = [],
  host: String? = nil
) -> JSONValue {
  var obj: JSONObject = [
    "id": .string(id),
    "name": .string(name),
    "prompt": .string(prompt),
    "by": .string(by),
    "handIn": "note",
    "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]],
    "youReview": .bool(youReview),
    "hint": .null,
    "reviewOf": [],
    "tools": [
      "mcp": .array(mcp.map(JSONValue.string)),
      "skills": .array(skills.map(JSONValue.string)),
    ],
  ]
  if let host { obj["host"] = .string(host) }
  return .object(obj)
}

private func workflowJSON(name: String = "Ship", steps: [JSONValue]) -> JSONValue {
  [
    "format": 2,
    "name": .string(name),
    "description": "Ship releases.",
    "locales": [:],
    "sendBackLimit": 3,
    "steps": .array(steps),
  ]
}

private func entryJSON(
  id: String = "ship",
  approval: String = "approved",
  hash: String = "hash-current",
  workflow: JSONValue? = workflowJSON(steps: [stepJSON(id: "plan", name: "Plan", youReview: true)]),
  problems: [JSONValue] = [],
  pending: JSONValue? = nil,
  edited: JSONValue? = nil,
  replacedCopy: String? = nil
) -> JSONValue {
  var obj: JSONObject = [
    "id": .string(id),
    "source": "community",
    "workflow": workflow ?? .null,
    "name": "Ship",
    "problems": .array(problems),
    "approval": .string(approval),
    "hash": .string(hash),
    "origin": [
      "kind": "community",
      "listingId": "wf-ship",
      "version": "1.0.0",
      "handle": "yuyu",
      "slug": "ship",
    ],
    "file": "/workflows/ship.yaml",
    "pins": ["plan": ["agentId": "claude-code", "model": nil, "effort": nil]],
    "enabled": true,
  ]
  if let pending { obj["pending"] = pending }
  if let edited { obj["edited"] = edited }
  if let replacedCopy { obj["replacedCopy"] = .string(replacedCopy) }
  return .object(obj)
}

private func pendingMetaJSON(
  hash: String = "hash-v2",
  version: String? = "2.0.0",
  at: Double = 2000,
  edited: Bool? = false,
  keepable: Bool? = true
) -> JSONValue {
  var obj: JSONObject = [
    "hash": .string(hash),
    "version": version.map(JSONValue.string) ?? .null,
    "at": .double(at),
  ]
  if let edited { obj["edited"] = .bool(edited) }
  if let keepable { obj["keepable"] = .bool(keepable) }
  return .object(obj)
}

private func pendingReadJSON(
  hash: String = "hash-v2",
  version: String? = "2.0.0",
  at: Double = 2000,
  edited: Bool? = false,
  keepable: Bool? = true,
  text: String = "name: Ship v2\n",
  workflow: JSONValue? = workflowJSON(steps: [
    stepJSON(id: "plan", name: "Plan", prompt: "Write a tighter plan.", youReview: true),
    stepJSON(id: "deploy", name: "Deploy", prompt: "Deploy safely.", mcp: ["github"], skills: ["release"]),
  ]),
  problems: JSONValue? = .array([])
) -> JSONValue {
  var obj: JSONObject = [
    "hash": .string(hash),
    "version": version.map(JSONValue.string) ?? .null,
    "at": .double(at),
    "text": .string(text),
    "workflow": workflow ?? .null,
  ]
  if let edited { obj["edited"] = .bool(edited) }
  if let keepable { obj["keepable"] = .bool(keepable) }
  if let problems { obj["problems"] = problems }
  return .object(obj)
}

@Suite struct WorkflowVersionReviewTests {
  @Test func approvingPendingVersionSendsPendingHashNotCurrentHashAndSupportsUndo() async throws {
    let channel = VersionChannel { method, _ in
      switch method {
      case "workflows.read":
        return [
          "entry": entryJSON(
            approval: "approved",
            hash: "hash-current",
            pending: pendingMetaJSON(hash: "hash-v2", edited: true, keepable: true)
          ),
          "text": "name: Ship v1\n",
          "approved": .null,
          "pending": pendingReadJSON(hash: "hash-v2", edited: true, keepable: true),
        ]
      case "workflows.approve":
        return entryJSON(
          approval: "approved",
          hash: "hash-v2",
          pending: .null,
          replacedCopy: "copy-42"
        )
      case "workflows.undoApprove":
        return entryJSON(
          approval: "approved",
          hash: "hash-current",
          pending: pendingMetaJSON(hash: "hash-v2", edited: true, keepable: true)
        )
      default:
        return .null
      }
    }
    let client = HostClient(channel: channel)
    let file = try await client.workflow("ship")

    let decision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v2",
      file: file,
      isOnline: true,
      isBusy: false,
      isPaused: false,
      readError: nil
    )
    #expect(decision.canApprove)
    #expect(decision.approveHash == "hash-v2")
    #expect(decision.approveHash != file.entry.hash)
    #expect(
      WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
        shownHash: "hash-v2",
        latestEntry: file.entry,
        file: file,
        isOnline: true
      ))

    let receipt = try await client.approveWorkflowReceipt("ship", hash: decision.approveHash!)
    #expect(receipt.entry.hash == "hash-v2")
    #expect(receipt.entry.pending == nil)
    #expect(receipt.replacedCopy == "copy-42")

    let undone = try await client.undoWorkflowApprove("ship", copyId: "copy-42")
    #expect(undone.hash == "hash-current")
    #expect(undone.pending?.hash == "hash-v2")

    let requests = channel.requests
    #expect(requests.map(\.method) == ["workflows.read", "workflows.approve", "workflows.undoApprove"])
    #expect(requests[1].params == ["workflowId": "ship", "hash": "hash-v2"])
    #expect(requests[2].params == ["workflowId": "ship", "copyId": "copy-42"])
  }

  @Test func conflictWhileApprovingRejectsStaleHashAndRequiresFreshReviewWithoutResending() async throws {
    let readCount = Mutex(0)
    let channel = VersionChannel { method, _ in
      switch method {
      case "workflows.read":
        let count = readCount.withLock { value in
          value += 1
          return value
        }
        let stagedHash = count == 1 ? "hash-v2" : "hash-v3"
        let stagedVersion = count == 1 ? "2.0.0" : "2.0.1"
        return [
          "entry": entryJSON(
            approval: "approved",
            hash: "hash-current",
            pending: pendingMetaJSON(hash: stagedHash, version: stagedVersion, edited: false, keepable: true)
          ),
          "text": "name: Ship v1\n",
          "pending": pendingReadJSON(hash: stagedHash, version: stagedVersion, edited: false, keepable: true),
        ]
      case "workflows.approve":
        throw HostRequestError(code: "conflict", message: "The file changed since you saw it.")
      default:
        return .null
      }
    }
    let client = HostClient(channel: channel)
    let firstFile = try await client.workflow("ship")
    let firstDecision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v2",
      file: firstFile,
      isOnline: true,
      isBusy: false,
      isPaused: false,
      readError: nil
    )
    #expect(firstDecision.approveHash == "hash-v2")

    var sawConflict = false
    do {
      _ = try await client.approveWorkflowReceipt("ship", hash: firstDecision.approveHash!)
    } catch let error as HostRequestError where error.code == "conflict" {
      sawConflict = true
    }
    #expect(sawConflict)
    // Only one approve call was made; no automatic retry with the stale hash.
    #expect(channel.requests.filter { $0.method == "workflows.approve" }.count == 1)

    let reloaded = try await client.workflow("ship")
    #expect(
      !WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
        shownHash: "hash-v2",
        latestEntry: reloaded.entry,
        file: reloaded,
        isOnline: true
      ))
    let pausedReload = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v2",
      file: reloaded,
      isOnline: true,
      isBusy: false,
      isPaused: true,
      readError: nil
    )
    #expect(pausedReload.changedWhileOpening)
    #expect(!pausedReload.canApprove)

    let settledReload = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v3",
      file: reloaded,
      isOnline: true,
      isBusy: false,
      isPaused: false,
      readError: nil
    )
    #expect(settledReload.canApprove)
    #expect(settledReload.approveHash == "hash-v3")
  }

  @Test func editedAndKeepableOffersKeepMineAndSendsKeepMineRpc() async throws {
    let channel = VersionChannel { method, _ in
      switch method {
      case "workflows.read":
        return [
          "entry": entryJSON(
            approval: "approved",
            hash: "hash-mine",
            pending: pendingMetaJSON(hash: "hash-upstream", edited: true, keepable: true)
          ),
          "text": "name: Mine\n",
          "pending": pendingReadJSON(hash: "hash-upstream", edited: true, keepable: true),
        ]
      case "workflows.keepMine":
        return entryJSON(approval: "approved", hash: "hash-mine", pending: .null)
      default:
        return .null
      }
    }
    let client = HostClient(channel: channel)
    let file = try await client.workflow("ship")
    let decision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-upstream",
      file: file,
      isOnline: true,
      isBusy: false,
      isPaused: false,
      readError: nil
    )
    #expect(decision.choosesVersion)
    #expect(decision.canApprove)
    #expect(decision.canKeepMine)
    #expect(decision.keepMineHash == "hash-upstream")
    #expect(WorkflowVersionReviewPolicy.bannerKind(for: file.entry.pending!) == .edited)
    #expect(WorkflowVersionReviewPolicy.editNoteKind(for: file.pending!) == .copyKeptUndoable)

    let kept = try await client.keepMyWorkflow("ship", hash: decision.keepMineHash!)
    #expect(kept.pending == nil)
    #expect(channel.requests.last?.method == "workflows.keepMine")
    #expect(channel.requests.last?.params == ["workflowId": "ship", "hash": "hash-upstream"])
  }

  @Test func editedOmittedAndKeepableFalseHidesKeepMineAndWarnsMayReplaceEdits() throws {
    let file: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(
        approval: "approved",
        hash: "hash-current",
        pending: pendingMetaJSON(hash: "hash-v2", edited: nil, keepable: false)
      ),
      "text": "name: Ship v1\n",
      "pending": pendingReadJSON(hash: "hash-v2", edited: nil, keepable: false),
    ]).decode(as: WorkflowFile.self)

    let decision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v2",
      file: file,
      isOnline: true,
      isBusy: false,
      isPaused: false,
      readError: nil
    )
    #expect(!decision.choosesVersion)
    #expect(!decision.canKeepMine)
    #expect(decision.keepMineHash == nil)
    #expect(decision.canApprove)
    #expect(WorkflowVersionReviewPolicy.editNoteKind(for: file.pending!) == .mayReplaceEdits)
    #expect(WorkflowVersionReviewPolicy.bannerKind(for: file.entry.pending!) == .named("2.0.0"))
  }

  @Test func unreadableOrProblematicPendingBlocksApproval() throws {
    let unreadableWorkflow: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-bad")),
      "text": "name: Ship v1\n",
      "pending": pendingReadJSON(hash: "hash-bad", workflow: nil, problems: .array([])),
    ]).decode(as: WorkflowFile.self)
    let d1 = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-bad", file: unreadableWorkflow, isOnline: true, isBusy: false, isPaused: false, readError: nil)
    #expect(d1.unreadable)
    #expect(!d1.canApprove)
    #expect(d1.approveHash == nil)

    let withProblems: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-prob")),
      "text": "name: Ship v1\n",
      "pending": pendingReadJSON(
        hash: "hash-prob",
        problems: .array([["at": "steps[0].tools.mcp[0]", "message": "MCP server missing"]])
      ),
    ]).decode(as: WorkflowFile.self)
    let d2 = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-prob", file: withProblems, isOnline: true, isBusy: false, isPaused: false, readError: nil)
    #expect(!d2.unreadable)
    #expect(d2.problems.count == 1)
    #expect(!d2.canApprove)
    #expect(d2.approveHash == nil)

    let malformedProblems: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-corrupt-problems")),
      "text": "name: Ship v1\n",
      "pending": pendingReadJSON(hash: "hash-corrupt-problems", problems: .string("bad")),
    ]).decode(as: WorkflowFile.self)
    let d3 = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-corrupt-problems", file: malformedProblems, isOnline: true, isBusy: false, isPaused: false,
      readError: nil)
    #expect(malformedProblems.pending?.unreadablePayload == true)
    #expect(d3.unreadable)
    #expect(!d3.canApprove)

    let missingActiveText: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-v2")),
      "text": .null,
      "pending": pendingReadJSON(hash: "hash-v2"),
    ]).decode(as: WorkflowFile.self)
    let d4 = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v2", file: missingActiveText, isOnline: true, isBusy: false, isPaused: false, readError: nil)
    #expect(d4.unreadable)
    #expect(!d4.canApprove)

    // Offline disables both approve and keepMine.
    let validFile: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-v2", edited: true, keepable: true)),
      "text": "name: Ship v1\n",
      "pending": pendingReadJSON(hash: "hash-v2", edited: true, keepable: true),
    ]).decode(as: WorkflowFile.self)
    let offline = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-v2", file: validFile, isOnline: false, isBusy: false, isPaused: false, readError: nil)
    #expect(!offline.canApprove)
    #expect(!offline.canKeepMine)
  }

  @Test func unapprovedCurrentAndPendingNeverCrossHashes() throws {
    let file: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(
        approval: "changed",
        hash: "hash-current-unapproved",
        pending: pendingMetaJSON(hash: "hash-upstream-v2", edited: true, keepable: true)
      ),
      "text": "name: My edited copy\n",
      "pending": pendingReadJSON(hash: "hash-upstream-v2", edited: true, keepable: true),
    ]).decode(as: WorkflowFile.self)

    let currentHash = WorkflowVersionReviewPolicy.currentApprovalHash(for: file.entry)
    let pendingDecision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-upstream-v2",
      file: file,
      isOnline: true,
      isBusy: false,
      isPaused: false,
      readError: nil
    )
    #expect(currentHash == "hash-current-unapproved")
    #expect(pendingDecision.approveHash == "hash-upstream-v2")
    #expect(currentHash != pendingDecision.approveHash)
    #expect(
      !WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
        shownHash: "hash-current-unapproved",
        latestEntry: file.entry,
        file: file,
        isOnline: true
      ))
  }

  @Test func olderHostAndMalformedPendingValuesDecodeSafely() throws {
    // Older host omits pending, edited, keepable, problems.
    let olderRead: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: nil),
      "text": "name: Legacy\n",
    ]).decode(as: WorkflowFile.self)
    #expect(olderRead.entry.pending == nil)
    #expect(olderRead.pending == nil)
    #expect(!olderRead.entry.choosesVersion)

    // Older host with pending but without edited/keepable/problems.
    let legacyPendingRead: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: ["hash": "hash-legacy", "version": "1.1.0", "at": 100]),
      "text": "name: Old\n",
      "pending": [
        "hash": "hash-legacy",
        "version": "1.1.0",
        "at": 100,
        "text": "name: New\n",
        "workflow": workflowJSON(steps: [stepJSON(id: "plan", name: "Plan")]),
      ],
    ]).decode(as: WorkflowFile.self)
    #expect(legacyPendingRead.pending?.hash == "hash-legacy")
    #expect(legacyPendingRead.pending?.choosesVersion == false)
    #expect(legacyPendingRead.pending?.problems.isEmpty == true)

    // Malformed edited/keepable on entry.pending drops pending without breaking entry.
    for badPending in [
      JSONValue.object(["hash": "h2", "edited": "yes"]),
      JSONValue.object(["hash": "h2", "keepable": 1]),
      JSONValue.object(["hash": "", "keepable": true]),
      JSONValue.string("corrupt"),
    ] {
      let decoded: WorkflowEntry = try entryJSON(pending: badPending).decode(as: WorkflowEntry.self)
      #expect(decoded.id == "ship")
      #expect(decoded.pending == nil)
    }

    // Malformed read.pending does not break reading the current file and blocks version approval.
    let badRead: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: pendingMetaJSON(hash: "h2")),
      "text": "name: Active\n",
      "pending": ["hash": "h2", "text": 123],
    ]).decode(as: WorkflowFile.self)
    #expect(badRead.text == "name: Active\n")
    #expect(badRead.pending == nil)
    let badDecision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "h2", file: badRead, isOnline: true, isBusy: false, isPaused: false, readError: nil)
    #expect(badDecision.unreadable)
    #expect(!badDecision.canApprove)
  }

  @Test func versionDiffSummarizesStepsPromptsToolsReviewGatesAndHosts() throws {
    let prev: Workflow = try workflowJSON(steps: [
      stepJSON(id: "plan", name: "Plan", prompt: "Old plan.", youReview: true, mcp: ["docs"]),
      stepJSON(id: "legacy", name: "Legacy", by: "you"),
    ]).decode(as: Workflow.self)
    let next: Workflow = try workflowJSON(steps: [
      stepJSON(
        id: "plan", name: "Plan", prompt: "New plan.", youReview: false,
        mcp: ["docs", "github"], skills: ["release"], host: "build-box"
      ),
      stepJSON(id: "confirm", name: "Confirm", prompt: "Ask user.", by: "you"),
    ]).decode(as: Workflow.self)

    let diff = WorkflowVersionDiff.compute(
      current: prev,
      next: next,
      pins: [
        "plan": StepPick(agentId: "claude-code", model: nil, effort: nil),
        "legacy": StepPick(agentId: "codex", model: nil, effort: nil),
      ]
    )
    #expect(diff.hasBaseline)
    #expect(diff.stepsAdded.map(\.id) == ["confirm"])
    #expect(diff.stepsRemoved.map(\.id) == ["legacy"])
    #expect(diff.stepsModified.map(\.id) == ["plan"])
    #expect(diff.promptChanged)
    #expect(diff.toolsAddedMcp == ["github"])
    #expect(diff.toolsAddedSkills == ["release"])
    #expect(diff.reviewGateRemoved)
    #expect(diff.remoteHostChanged)
    #expect(diff.confirmationStepIds == ["confirm"])
    #expect(diff.pinsKept == ["plan"])
    #expect(diff.pinsDropped == ["legacy"])
  }

  @Test func workflowPageRequiresComparisonAuthAndConflictReload() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let src = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/WorkflowPage.swift"),
      encoding: .utf8
    )
    #expect(src.contains("WorkflowVersionReviewPolicy.evaluate"))
    #expect(src.contains("WorkflowVersionReviewPolicy.verifyBeforeApprovePending"))
    #expect(src.contains("WorkflowVersionReviewPolicy.currentApprovalHash"))
    #expect(src.contains("approveWorkflowReceipt"))
    #expect(src.contains("keepMyWorkflow"))
    #expect(src.contains("undoWorkflowApprove"))
    #expect(src.contains("AnswerPause.slide + AnswerPause.length"))
    #expect(src.contains("AppLock.mayAllow()"))
    #expect(src.contains("handleConflictReload"))
    // Pending banner opens the comparison sheet and never embeds an approve button directly.
    let bannerStart = try #require(src.range(of: "private func pendingUpdateBanner"))
    let bannerEnd = try #require(src.range(of: "private func handleApprovedPending"))
    let bannerBody = String(src[bannerStart.lowerBound..<bannerEnd.lowerBound])
    #expect(bannerBody.contains("Compare new version"))
    #expect(bannerBody.contains(".pendingVersion(hash: pending.hash)"))
    #expect(!bannerBody.contains("approveWorkflow"))
  }

  @Test func publicStepToolsAndWorkflowStepDefaultInitCompileAndWork() {
    let defaultTools = StepTools()
    #expect(defaultTools.mcp.isEmpty)
    #expect(defaultTools.skills.isEmpty)

    let step = WorkflowStep(
      id: "plan",
      name: "Plan",
      prompt: "Draft the plan.",
      by: .agent,
      handIn: .note,
      outcomes: [],
      youReview: true
    )
    #expect(step.tools == StepTools(mcp: [], skills: []))
  }

  @Test func incompleteStagedVersionsBlockApproveAndKeepMineAndDuplicateCurrentIdsDoNotCrash() throws {
    let validStep = stepJSON(id: "plan", name: "Plan", prompt: "Draft plan.", by: "agent", youReview: true)
    let dupStep = stepJSON(id: "plan", name: "Plan 2", prompt: "Second plan.", by: "agent", youReview: false)
    let unknownByStep = stepJSON(id: "plan", name: "Plan", prompt: "Draft plan.", by: "robot", youReview: true)

    var badMcpStep = try #require(validStep.objectValue)
    badMcpStep["tools"] = .object(["mcp": .array([.string("github"), .int(123)]), "skills": .array([])])

    var badPermObjStep = try #require(validStep.objectValue)
    badPermObjStep["permission"] = .object(["cap": .string("auto")])

    var badPermValStep = try #require(validStep.objectValue)
    badPermValStep["permission"] = .string("full-access")

    var badAllowedPathsStep = try #require(validStep.objectValue)
    badAllowedPathsStep["allowedPaths"] = .array([.string("src/**"), .int(42)])

    var blankIdStep = try #require(validStep.objectValue)
    blankIdStep["id"] = .string("   ")

    let badWorkflows: [JSONValue] = [
      workflowJSON(steps: []),
      workflowJSON(steps: [.object(blankIdStep)]),
      workflowJSON(steps: [validStep, dupStep]),
      workflowJSON(steps: [unknownByStep]),
      workflowJSON(steps: [.object(badMcpStep)]),
      workflowJSON(steps: [.object(badPermObjStep)]),
      workflowJSON(steps: [.object(badPermValStep)]),
      workflowJSON(steps: [.object(badAllowedPathsStep)]),
    ]

    for badWf in badWorkflows {
      let file: WorkflowFile = try JSONValue.object([
        "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-v2", edited: true, keepable: true)),
        "text": "name: Ship\n",
        "pending": [
          "hash": "hash-v2",
          "version": "2.0.0",
          "at": 2000,
          "edited": true,
          "keepable": true,
          "text": "name: Ship v2\n",
          "workflow": badWf,
          "problems": [],
        ],
      ]).decode(as: WorkflowFile.self)

      #expect(file.pending?.unreadablePayload == true)
      #expect(file.pending?.isApprovable == false)
      let decision = WorkflowVersionReviewPolicy.evaluate(
        expectedHash: "hash-v2",
        file: file,
        isOnline: true,
        isBusy: false,
        isPaused: false,
        readError: nil
      )
      #expect(decision.incomplete)
      #expect(decision.unreadable)
      #expect(!decision.canApprove)
      #expect(!decision.canKeepMine)
      #expect(decision.approveHash == nil)
      #expect(decision.keepMineHash == nil)
      #expect(!WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
        shownHash: "hash-v2", latestEntry: file.entry, file: file, isOnline: true))
    }

    // Optional descriptive metadata omitted (description, locales, hint, version) stays approvable.
    var stepWithPermission = try #require(validStep.objectValue)
    stepWithPermission.removeValue(forKey: "hint")
    stepWithPermission["permission"] = .string("ask")
    stepWithPermission["allowedPaths"] = .array([.string("src/**")])
    let minimalWf: JSONValue = .object([
      "format": 2,
      "name": "Ship Minimal",
      "sendBackLimit": 3,
      "steps": .array([.object(stepWithPermission)]),
    ])
    let minimalFile: WorkflowFile = try JSONValue.object([
      "entry": entryJSON(pending: ["hash": "hash-min", "at": 2000, "edited": false, "keepable": false]),
      "text": "name: Ship\n",
      "pending": [
        "hash": "hash-min",
        "at": 2000,
        "edited": false,
        "keepable": false,
        "text": "name: Ship Minimal\n",
        "workflow": minimalWf,
        "problems": [],
      ],
    ]).decode(as: WorkflowFile.self)
    let minimalDecision = WorkflowVersionReviewPolicy.evaluate(
      expectedHash: "hash-min", file: minimalFile, isOnline: true, isBusy: false, isPaused: false, readError: nil)
    #expect(!minimalDecision.incomplete)
    #expect(!minimalDecision.unreadable)
    #expect(minimalDecision.canApprove)

    // Duplicate step IDs in the CURRENT workflow must not crash WorkflowVersionDiff.compute.
    let dupCurrent: Workflow = try workflowJSON(steps: [
      stepJSON(id: "old-dup", name: "Old 1"),
      stepJSON(id: "old-dup", name: "Old 2"),
    ]).decode(as: Workflow.self)
    let cleanNext: Workflow = try workflowJSON(steps: [
      stepJSON(id: "fresh", name: "Fresh"),
    ]).decode(as: Workflow.self)
    let diff = WorkflowVersionDiff.compute(current: dupCurrent, next: cleanNext)
    #expect(diff.stepsRemoved.map(\.id) == ["old-dup"])
    #expect(diff.stepsAdded.map(\.id) == ["fresh"])
  }

  private static func mutateJSONValue(
    _ node: JSONValue,
    path: [JSONValue],
    index: Int,
    op: String,
    value: JSONValue?
  ) -> JSONValue {
    let segment = path[index]
    if index == path.count - 1 {
      guard case .object(var obj) = node, case .string(let key) = segment else {
        Issue.record("Expected object and string key at path index \(index)")
        return node
      }
      if op == "delete" {
        obj.removeValue(forKey: key)
      } else {
        obj[key] = value ?? .null
      }
      return .object(obj)
    }
    switch (node, segment) {
    case (.object(var obj), .string(let key)):
      if let child = obj[key] {
        obj[key] = mutateJSONValue(child, path: path, index: index + 1, op: op, value: value)
      }
      return .object(obj)
    case (.array(var arr), .int(let idx)):
      arr[idx] = mutateJSONValue(arr[idx], path: path, index: index + 1, op: op, value: value)
      return .array(arr)
    default:
      Issue.record("Unsupported path segment at index \(index)")
      return node
    }
  }

  @Test func sharedPendingWorkflowSamplesMatchCompletenessRulesAcrossApproveAndKeepMine() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let repoRoot = iosRoot.deletingLastPathComponent().deletingLastPathComponent()
    let data = try Data(contentsOf: repoRoot.appendingPathComponent("src/shared/yuyu/workflow-pending-samples.json"))
    let fixture = try JSONDecoder().decode(JSONValue.self, from: data)
    guard case .array(let validItems) = fixture["valid"],
      case .array(let invalidItems) = fixture["invalid"]
    else {
      Issue.record("Missing valid/invalid arrays in workflow-pending-samples.json")
      return
    }
    #expect(validItems.count >= 2)
    #expect(!invalidItems.isEmpty)

    var bases: [String: JSONValue] = [:]
    for item in validItems {
      let id = try #require(item["id"]?.stringValue)
      let wf = try #require(item["workflow"])
      bases[id] = wf
      let file: WorkflowFile = try JSONValue.object([
        "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-\(id)", edited: true, keepable: true)),
        "text": "name: Ship\n",
        "pending": [
          "hash": .string("hash-\(id)"),
          "version": "2.0.0",
          "at": 2000,
          "edited": true,
          "keepable": true,
          "text": "name: Ship v2\n",
          "workflow": wf,
          "problems": [],
        ],
      ]).decode(as: WorkflowFile.self)

      #expect(file.pending?.unreadablePayload == false, "valid sample \(id) should decode cleanly")
      #expect(file.pending?.isApprovable == true, "valid sample \(id) should be approvable")
      let decision = WorkflowVersionReviewPolicy.evaluate(
        expectedHash: "hash-\(id)", file: file, isOnline: true, isBusy: false, isPaused: false, readError: nil)
      #expect(!decision.incomplete, "valid sample \(id) must not be incomplete")
      #expect(!decision.unreadable, "valid sample \(id) must not be unreadable")
      #expect(decision.canApprove, "valid sample \(id) must allow approve")
      #expect(decision.canKeepMine, "valid sample \(id) must allow keep-mine")
      #expect(WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
        shownHash: "hash-\(id)", latestEntry: file.entry, file: file, isOnline: true))
    }

    for item in invalidItems {
      let id = try #require(item["id"]?.stringValue)
      let baseId = try #require(item["base"]?.stringValue)
      let baseWf = try #require(bases[baseId])
      guard case .array(let path) = item["path"] else {
        Issue.record("Missing path for invalid sample \(id)")
        continue
      }
      let op = try #require(item["op"]?.stringValue)
      let mutated = Self.mutateJSONValue(baseWf, path: path, index: 0, op: op, value: item["value"])
      let file: WorkflowFile = try JSONValue.object([
        "entry": entryJSON(pending: pendingMetaJSON(hash: "hash-\(id)", edited: true, keepable: true)),
        "text": "name: Ship\n",
        "pending": [
          "hash": .string("hash-\(id)"),
          "version": "2.0.0",
          "at": 2000,
          "edited": true,
          "keepable": true,
          "text": "name: Ship v2\n",
          "workflow": mutated,
          "problems": [],
        ],
      ]).decode(as: WorkflowFile.self)

      #expect(file.pending?.unreadablePayload == true, "invalid sample \(id) must flag unreadablePayload")
      #expect(file.pending?.isApprovable == false, "invalid sample \(id) must not be approvable")
      let decision = WorkflowVersionReviewPolicy.evaluate(
        expectedHash: "hash-\(id)", file: file, isOnline: true, isBusy: false, isPaused: false, readError: nil)
      #expect(decision.incomplete, "invalid sample \(id) must be incomplete")
      #expect(decision.unreadable, "invalid sample \(id) must be unreadable")
      #expect(!decision.canApprove, "invalid sample \(id) must block approve")
      #expect(!decision.canKeepMine, "invalid sample \(id) must block keep-mine")
      #expect(decision.approveHash == nil)
      #expect(decision.keepMineHash == nil)
      #expect(!WorkflowVersionReviewPolicy.verifyBeforeApprovePending(
        shownHash: "hash-\(id)", latestEntry: file.entry, file: file, isOnline: true))
    }

    // Direct model construction also enforces format, sendBackLimit, handIn, and reviewOf.
    let validBase: Workflow = try #require(bases["format-2"]).decode(as: Workflow.self)
    #expect(PendingWorkflowRead.isCompleteWorkflow(validBase))

    var badFormatZero = validBase
    badFormatZero.format = 0
    #expect(!PendingWorkflowRead.isCompleteWorkflow(badFormatZero))

    var badFormatThree = validBase
    badFormatThree.format = 3
    #expect(!PendingWorkflowRead.isCompleteWorkflow(badFormatThree))

    var badSendBackZero = validBase
    badSendBackZero.sendBackLimit = 0
    #expect(!PendingWorkflowRead.isCompleteWorkflow(badSendBackZero))

    var badSendBackNeg = validBase
    badSendBackNeg.sendBackLimit = -1
    #expect(!PendingWorkflowRead.isCompleteWorkflow(badSendBackNeg))

    var badHandIn = validBase
    badHandIn.steps[0].handIn = .unknown
    #expect(!PendingWorkflowRead.isCompleteWorkflow(badHandIn))

    var badReviewOf = validBase
    badReviewOf.steps[0].reviewOf = ["   "]
    #expect(!PendingWorkflowRead.isCompleteWorkflow(badReviewOf))
  }
}

@Suite struct WorkflowRemovalTests {
  private let hash = String(repeating: "a", count: 64)

  private func broken() throws -> WorkflowEntry {
    try entryJSON(hash: hash, workflow: nil, problems: [["at": "", "message": "Bad YAML"]]).decode()
  }

  @Test func changedFileOrComputerCancelsConfirmation() async throws {
    let entry = try broken()
    let removal = WorkflowRemoval(hostID: "desk", entry: entry)
    var moved = entry
    moved.file = "/other/ship.yaml"
    var replaced = entry
    replaced.hash = String(repeating: "b", count: 64)
    var fixed = entry
    fixed.workflow = try entryJSON().decode(as: WorkflowEntry.self).workflow
    let channel = CallRecorder()
    let client = HostClient(channel: channel)
    for current in [moved, replaced, fixed] {
      let outcome = try await removal.confirm(on: client, hostID: "desk", current: current)
      #expect(outcome == .changed)
    }
    let switched = try await removal.confirm(on: client, hostID: "other", current: entry)
    #expect(switched == .changed)
    #expect(channel.requests.isEmpty)
  }

  @Test func exactFileAndRemainingControlNavigation() async throws {
    let entry = try broken()
    let removal = WorkflowRemoval(hostID: "desk", entry: entry)
    #expect(WorkflowRemoval.canRemove(entry))
    #expect(WorkflowRemoval.availability(entry) == .available)
    #expect(!WorkflowRemoval.canRemove(entry, supportsBrokenRemoval: false))
    for remaining in [true, false] {
      let channel = CallRecorder(["workflows.removeBroken": ["remaining": .bool(remaining)]])
      let outcome = try await removal.confirm(on: HostClient(channel: channel), hostID: "desk", current: entry)
      #expect(outcome == (remaining ? .refresh : .dismiss))
      #expect(channel.requests.map(\.method) == ["workflows.removeBroken"])
      #expect(channel.last?.params == ["workflowId": "ship", "file": "/workflows/ship.yaml", "hash": .string(hash)])
    }
  }

  @Test func lostReplyRetryAndOldHostNeverDeleteByID() async throws {
    let entry = try broken()
    let removal = WorkflowRemoval(hostID: "desk", entry: entry)
    let channel = CallRecorder()
    do {
      _ = try await removal.confirm(on: HostClient(channel: channel), hostID: "desk", current: entry)
      Issue.record("A missing receipt cannot confirm removal")
    } catch {}
    #expect(channel.requests.map(\.method) == ["workflows.removeBroken"])
    for code in ["conflict", "unknown_method", "method_not_found"] {
      let retry = CallRecorder(errors: ["workflows.removeBroken": HostRequestError(code: code, message: "")])
      let outcome = try await removal.confirm(on: HostClient(channel: retry), hostID: "desk", current: entry)
      #expect(outcome == (code == "conflict" ? .changed : .onComputer))
      let availability = WorkflowRemoval.availability(entry, supportsBrokenRemoval: outcome != .onComputer)
      #expect(availability == (code == "conflict" ? .available : .onComputer))
      #expect(retry.requests.map(\.method) == ["workflows.removeBroken"])
      #expect(retry.last?.params == channel.last?.params)
    }
  }

  @Test func missingIdentityAndPluginAreProtected() async throws {
    let channel = CallRecorder()
    var gone = try broken()
    gone.problems[0].code = "workflowFile.fileGone"
    var noHash = try broken()
    noHash.hash = ""
    var noFile = try broken()
    noFile.file = nil
    var raw = try #require(entryJSON(hash: hash).objectValue)
    raw["source"] = "plugin"
    raw["origin"] = ["kind": "plugin", "pluginId": "build", "name": "Ship", "plugin": "Build"]
    let plugin = try JSONValue.object(raw).decode(as: WorkflowEntry.self)
    #expect(plugin.usable)
    raw["workflow"] = .null
    raw["problems"] = [["at": "", "message": "Bad YAML"]]
    let brokenPlugin = try JSONValue.object(raw).decode(as: WorkflowEntry.self)
    var official = try broken()
    official.source = .official
    var noDiagnosis = try broken()
    noDiagnosis.problems = []
    let hidden = [plugin, brokenPlugin, gone, official, noDiagnosis]
    for entry in hidden {
      #expect(WorkflowRemoval.availability(entry) == .hidden)
      #expect(WorkflowRemoval.availability(entry, supportsBrokenRemoval: false) == .hidden)
    }
    for entry in [noHash, noFile] {
      #expect(WorkflowRemoval.availability(entry) == .onComputer)
    }
    for entry in hidden + [noHash, noFile] {
      #expect(!WorkflowRemoval.canRemove(entry))
      let removal = WorkflowRemoval(hostID: "desk", entry: entry)
      let outcome = try await removal.confirm(on: HostClient(channel: channel), hostID: "desk", current: entry)
      #expect(outcome == .onComputer)
    }
    #expect(channel.requests.isEmpty)
  }

  @Test(arguments: ["pending", "approved"])
  func readableWorkflowStillUsesWholeRemoval(approval: String) async throws {
    let entry = try entryJSON(approval: approval).decode(as: WorkflowEntry.self)
    #expect(WorkflowRemoval.canRemove(entry, supportsBrokenRemoval: false))
    let removal = WorkflowRemoval(hostID: "desk", entry: entry)
    let channel = CallRecorder()
    let outcome = try await removal.confirm(on: HostClient(channel: channel), hostID: "desk", current: entry)
    #expect(outcome == .dismiss)
    #expect(channel.requests.map(\.method) == ["workflows.remove"])
    #expect(channel.last?.params == ["workflowId": "ship"])
  }
}
