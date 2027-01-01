import Foundation
import Testing

@testable import YuyuKit

@Suite struct StepPlaceTests {
  private func makeStep(
    id: String = "build",
    rounds: Int = 1,
    sessionId: String? = nil,
    hostId: String? = nil,
    roundSessions: [JSONValue]? = nil
  ) -> JSONValue {
    var step: JSONObject = [
      "id": .string(id),
      "name": "Build",
      "state": "running",
      "rounds": .int(rounds),
    ]
    if let sessionId { step["sessionId"] = .string(sessionId) }
    if let hostId { step["hostId"] = .string(hostId) }
    if let roundSessions { step["roundSessions"] = .array(roundSessions) }
    return .object(step)
  }

  private func makeSummary(
    id: String = "t-1",
    status: String = "running",
    steps: [JSONValue],
    archivedAt: Double? = nil,
    updatedAt: Double = 1_000
  ) throws -> TaskSummary {
    var fields: JSONObject = [
      "id": .string(id),
      "projectPath": "/repo",
      "title": "Ship feature",
      "workflowId": "wf-1",
      "workflowName": "Build",
      "status": .string(status),
      "steps": .array(steps),
      "needsYou": false,
      "error": false,
      "running": status == "running",
      "agents": ["codex"],
      "unread": false,
      "createdAt": 500,
      "updatedAt": .double(updatedAt),
    ]
    if let archivedAt { fields["archivedAt"] = .double(archivedAt) }
    return try JSONValue.object(fields).decode(as: TaskSummary.self)
  }

  private func makeRound(
    id: String,
    stepId: String = "build",
    n: Int,
    state: String = "working",
    sessionId: String? = nil,
    hostId: String? = nil
  ) -> JSONValue {
    var round: JSONObject = [
      "id": .string(id),
      "stepId": .string(stepId),
      "n": .int(n),
      "state": .string(state),
      "pickedBy": ["kind": "first"],
      "queuedAt": 900,
    ]
    if let sessionId { round["sessionId"] = .string(sessionId) }
    if let hostId { round["hostId"] = .string(hostId) }
    return .object(round)
  }

  private func makeView(
    id: String = "t-1",
    status: String = "running",
    steps: [JSONValue],
    rounds: [JSONValue],
    archivedAt: Double? = nil,
    updatedAt: Double = 1_000
  ) throws -> TaskView {
    var fields: JSONObject = [
      "id": .string(id),
      "projectPath": "/repo",
      "title": "Ship feature",
      "workflowId": "wf-1",
      "workflowName": "Build",
      "status": .string(status),
      "steps": .array(steps),
      "needsYou": false,
      "error": false,
      "running": status == "running",
      "agents": ["codex"],
      "unread": false,
      "createdAt": 500,
      "updatedAt": .double(updatedAt),
      "text": "Do it.",
      "workflow": [
        "format": 1,
        "name": "Build",
        "description": "",
        "sendBackLimit": 3,
        "steps": [
          [
            "id": "build",
            "name": "Build",
            "prompt": "Build it.",
            "by": "agent",
            "handIn": "note",
            "outcomes": [],
            "youReview": false,
            "reviewOf": [],
            "tools": ["mcp": [], "skills": []],
          ]
        ],
      ],
      "workflowHash": "hash-1",
      "rounds": .array(rounds),
    ]
    if let archivedAt { fields["archivedAt"] = .double(archivedAt) }
    return try JSONValue.object(fields).decode(as: TaskView.self)
  }

  @Test func otherHostResolvesLocalRemoteEarlierAndLegacySessions() throws {
    // Local step and old hosts without hostId both resolve to nil.
    let localStep = makeStep(
      rounds: 1, sessionId: "s-local",
      roundSessions: [["sessionId": "s-legacy-cache"]])
    let localView = try makeView(
      steps: [localStep],
      rounds: [makeRound(id: "r1", n: 1, sessionId: "s-local")])
    #expect(localView.otherHost(of: "s-local") == nil)
    #expect(localView.otherHost(of: "s-legacy-cache") == nil)
    #expect(localView.otherHost(of: "s-missing") == nil)
    #expect(localView.summary.otherHost(of: "s-local") == nil)
    #expect(localView.summary.otherHost(of: "s-legacy-cache") == nil)

    // Remote current round, earlier remote round, and reused session taking its latest round.
    let remoteStep = makeStep(
      rounds: 3, sessionId: "s-cur", hostId: "host-b",
      roundSessions: [
        ["roundId": "r1", "n": 1, "sessionId": "s-prev", "hostId": "host-c"],
        ["roundId": "r2", "n": 2, "sessionId": "s-reused", "hostId": "host-c"],
        ["roundId": "r3", "n": 3, "sessionId": "s-cur", "hostId": "host-b"],
      ])
    let view = try makeView(
      steps: [remoteStep],
      rounds: [
        makeRound(id: "r1", n: 1, state: "done", sessionId: "s-prev", hostId: "host-c"),
        makeRound(id: "r2", n: 2, state: "done", sessionId: "s-reused", hostId: "host-c"),
        makeRound(id: "r3", n: 3, state: "done", sessionId: "s-reused", hostId: nil),
        makeRound(id: "r4", n: 4, state: "working", sessionId: "s-cur", hostId: "host-b"),
      ])
    #expect(view.otherHost(of: "s-cur") == "host-b")
    #expect(view.otherHost(of: "s-prev") == "host-c")
    #expect(view.otherHost(of: "s-reused") == nil)
    #expect(view.summary.otherHost(of: "s-cur") == "host-b")
    #expect(view.summary.otherHost(of: "s-prev") == "host-c")
  }

  @Test func remoteStepPrefersRunningThenNewestAndSkipsArchivedOrSupersededRounds() throws {
    let archived = try makeSummary(
      id: "t-archived", status: "running",
      steps: [
        makeStep(
          rounds: 1, sessionId: "s-1", hostId: "host-b",
          roundSessions: [
            ["roundId": "r-arch", "n": 1, "sessionId": "s-1", "hostId": "host-b"]
          ])
      ],
      archivedAt: 9_000, updatedAt: 9_000)
    let cancelledNewer = try makeSummary(
      id: "t-cancelled", status: "cancelled",
      steps: [
        makeStep(
          rounds: 1, sessionId: "s-1", hostId: "host-b",
          roundSessions: [
            ["roundId": "r-cancel", "n": 1, "sessionId": "s-1", "hostId": "host-b"]
          ])
      ],
      updatedAt: 8_000)
    let runningOlder = try makeSummary(
      id: "t-running-old", status: "running",
      steps: [
        makeStep(
          rounds: 1, sessionId: "s-1", hostId: "host-b",
          roundSessions: [
            ["roundId": "r-old", "n": 1, "sessionId": "s-1", "hostId": "host-b"]
          ])
      ],
      updatedAt: 2_000)
    let runningNewer = try makeSummary(
      id: "t-running-new", status: "running",
      steps: [
        makeStep(
          rounds: 2, sessionId: "s-1", hostId: "host-b",
          roundSessions: [
            ["roundId": "r-first", "n": 1, "sessionId": "s-0", "hostId": "host-b"],
            ["roundId": "r-new", "n": 2, "sessionId": "s-1", "hostId": "host-b"],
          ])
      ],
      updatedAt: 5_000)
    let superseded = try makeSummary(
      id: "t-next-round", status: "running",
      steps: [
        makeStep(
          rounds: 2, sessionId: "s-1", hostId: "host-b",
          roundSessions: [
            ["roundId": "r-stale", "n": 1, "sessionId": "s-1", "hostId": "host-b"]
          ])
      ],
      updatedAt: 9_500)

    let picked = try #require(
      remoteStep(
        in: [archived, cancelledNewer, runningOlder, runningNewer, superseded],
        sessionHostId: "host-b", sessionId: "s-1"))
    #expect(picked.task.id == "t-running-new")
    #expect(picked.ref == SessionTaskRef(taskId: "t-running-new", stepId: "build", roundId: "r-new"))

    // Superseded round alone returns nil.
    #expect(remoteStep(in: [superseded, archived], sessionHostId: "host-b", sessionId: "s-1") == nil)

    // Cancelled task still matches when no running task does.
    let cancelledPick = try #require(remoteStep(in: [cancelledNewer], sessionHostId: "host-b", sessionId: "s-1"))
    #expect(cancelledPick.task.id == "t-cancelled" && cancelledPick.ref.roundId == "r-cancel")

    // Missing `n` in roundSessions (old cache) falls back to the last entry with empty roundId.
    let missingN = try makeSummary(
      id: "t-old-cache", status: "running",
      steps: [
        makeStep(
          rounds: 2, sessionId: "s-last", hostId: "host-b",
          roundSessions: [
            ["sessionId": "s-prev"],
            ["sessionId": "s-last"],
          ])
      ],
      updatedAt: 3_000)
    let legacyMatch = try #require(remoteStep(in: [missingN], sessionHostId: "host-b", sessionId: "s-last"))
    #expect(legacyMatch.task.id == "t-old-cache" && legacyMatch.ref.roundId.isEmpty)
    #expect(remoteStep(in: [missingN], sessionHostId: "host-b", sessionId: "s-prev") == nil)
  }

  @Test func stepHoldTargetRequiresMatchingTaskAndSessionHostIds() throws {
    func heldView(
      status: String = "running",
      stepHostId: String? = "host-b",
      roundHostId: String? = "host-b",
      heldByUser: String? = "stopped"
    ) throws -> TaskView {
      var step = try #require(makeStep(rounds: 1, sessionId: "s-remote", hostId: stepHostId).objectValue)
      if let heldByUser { step["heldByUser"] = .string(heldByUser) }
      var round = try #require(
        makeRound(id: "r1", n: 1, state: "working", sessionId: "s-remote", hostId: roundHostId).objectValue)
      if let heldByUser { round["heldByUser"] = .string(heldByUser) }
      return try makeView(status: status, steps: [.object(step)], rounds: [.object(round)])
    }

    let ref = SessionTaskRef(taskId: "t-1", stepId: "build", roundId: "r1")
    let remote = try heldView()
    let target = try #require(
      StepHoldTarget(
        view: remote, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build"))
    #expect(target.state == .stopped && target.roundId == "r1")

    // Wrong session host or step/round host mismatches must not resolve.
    #expect(
      StepHoldTarget(
        view: remote, ref: ref, taskHostId: "host-a", sessionHostId: "host-c", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build") == nil)
    let localStep = try heldView(stepHostId: nil, roundHostId: nil)
    #expect(
      StepHoldTarget(
        view: localStep, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build") == nil)
    let wrongStepHost = try heldView(stepHostId: "host-c", roundHostId: "host-b")
    #expect(
      StepHoldTarget(
        view: wrongStepHost, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build") == nil)

    // matches() compares both taskHostId and sessionHostId against the fresh task view.
    #expect(target.matches(remote))
    #expect(!target.matches(localStep))
    #expect(!target.matches(try heldView(stepHostId: "host-c", roundHostId: "host-c")))

    // Cancelled remote workflow still resolves when its round ran on sessionHostId.
    let cancelled = try heldView(status: "cancelled", heldByUser: nil)
    let stopped = try #require(
      StepHoldTarget(
        view: cancelled, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: true, stepName: "Build"))
    #expect(stopped.state == .workflowStopped(canReturnToOrigin: false))
    #expect(stopped.matches(cancelled))
    #expect(
      !stopped.matches(try heldView(status: "cancelled", stepHostId: "host-c", roundHostId: "host-c", heldByUser: nil)))
  }
}
