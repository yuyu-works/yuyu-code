import Foundation
import Synchronization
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
      "running": .bool(status == "running"),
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
      "running": .bool(status == "running"),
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

  @Test func stepHoldTargetHidesOriginButtonWhenOriginIsUnavailable() throws {
    let step = makeStep(rounds: 1, sessionId: "s-remote", hostId: "host-b")
    let round = makeRound(id: "r1", n: 1, state: "working", sessionId: "s-remote", hostId: "host-b")
    let cancelled = try JSONValue.object([
      "id": "t-1",
      "projectPath": "/repo",
      "title": "Ship feature",
      "workflowId": "wf-1",
      "workflowName": "Build",
      "status": "cancelled",
      "from": ["sessionId": "s-origin", "title": "Origin"],
      "steps": .array([step]),
      "needsYou": false,
      "error": false,
      "running": false,
      "agents": ["codex"],
      "unread": false,
      "createdAt": 500,
      "updatedAt": 1_000,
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
      "rounds": .array([round]),
    ]).decode(as: TaskView.self)
    let ref = SessionTaskRef(taskId: "t-1", stepId: "build", roundId: "r1")
    let available = try #require(
      StepHoldTarget(
        view: cancelled, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build", originAvailable: true))
    #expect(available.state == .workflowStopped(canReturnToOrigin: true))

    let unavailable = try #require(
      StepHoldTarget(
        view: cancelled, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build", originAvailable: false))
    #expect(unavailable.state == .workflowStopped(canReturnToOrigin: false))
    #expect(available != unavailable)
  }

  @Test func stepHoldTargetEqualityIgnoresOriginAvailabilityWhileHolding() throws {
    for heldByUser in ["talking", "stopped"] {
      var payload = try #require(makeHeldPayload(status: "running", heldByUser: heldByUser).objectValue)
      payload["from"] = .object(["sessionId": "s-origin", "title": "Origin"])
      let view = try JSONValue.object(payload).decode(as: TaskView.self)
      let ref = SessionTaskRef(taskId: "t-1", stepId: "build", roundId: "r1")
      let available = try #require(
        StepHoldTarget(
          view: view, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
          connected: true, isActivelyRunning: false, stepName: "Build", originAvailable: true))
      let unavailable = try #require(
        StepHoldTarget(
          view: view, ref: ref, taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
          connected: true, isActivelyRunning: false, stepName: "Build", originAvailable: false))
      #expect(available == unavailable)
      #expect(available.matches(view))
      #expect(unavailable.matches(view))
    }
  }

  private func makeHeldPayload(status: String = "running", heldByUser: String? = "stopped") throws -> JSONValue {
    var step = try #require(makeStep(rounds: 1, sessionId: "s-remote", hostId: "host-b").objectValue)
    if let heldByUser { step["heldByUser"] = .string(heldByUser) }
    var round = try #require(
      makeRound(id: "r1", n: 1, state: "working", sessionId: "s-remote", hostId: "host-b").objectValue)
    if let heldByUser { round["heldByUser"] = .string(heldByUser) }
    return .object([
      "id": "t-1",
      "projectPath": "/repo",
      "title": "Ship feature",
      "workflowId": "wf-1",
      "workflowName": "Build",
      "status": .string(status),
      "steps": .array([.object(step)]),
      "needsYou": false,
      "error": false,
      "running": .bool(status == "running"),
      "agents": ["codex"],
      "unread": false,
      "createdAt": 500,
      "updatedAt": 1_000,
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
      "rounds": .array([.object(round)]),
    ])
  }

  @Test @MainActor func stepHoldSendTimesOutAfterFifteenSecondsAndRestoresButtons() async throws {
    let heldPayload = try makeHeldPayload(heldByUser: "stopped")
    let heldView = try heldPayload.decode(as: TaskView.self)
    let shown = try #require(
      StepHoldTarget(
        view: heldView, ref: SessionTaskRef(taskId: "t-1", stepId: "build", roundId: "r1"),
        taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build"))

    // 1) Hanging tasks.get times out at 15s, restores busy, and does not send tasks.retry.
    do {
      let clock = StepHoldTestClock()
      let channel = HangingHoldChannel(responses: [:], hangOn: "tasks.get")
      let actions = StepHoldActions()
      let task = Task { @MainActor in
        try await actions.send(
          shown, stop: false, client: HostClient(channel: channel),
          wait: { try await clock.sleep($0) },
          canSend: { true }, verify: { true }, stopWorkflow: { _ in nil })
      }
      await clock.waitForSleeper()
      await channel.waitUntilRequested("tasks.get")
      #expect(actions.busy)
      clock.advance(.seconds(14))
      await Task.yield()
      #expect(actions.busy)
      clock.advance(.seconds(1))
      do {
        _ = try await task.value
        Issue.record("Expected timeout on hanging tasks.get")
      } catch let error as HostRequestError {
        #expect(error.code == "timeout")
      }
      #expect(!actions.busy)
      #expect(clock.recordedDurations == [.seconds(15)])
      #expect(channel.methods == ["tasks.get"])
    }

    // 2) Hanging tasks.retry times out at 15s, restores busy, and does not auto-resend.
    do {
      let clock = StepHoldTestClock()
      let channel = HangingHoldChannel(responses: ["tasks.get": heldPayload], hangOn: "tasks.retry")
      let actions = StepHoldActions()
      let task = Task { @MainActor in
        try await actions.send(
          shown, stop: false, client: HostClient(channel: channel),
          wait: { try await clock.sleep($0) },
          canSend: { true }, verify: { true }, stopWorkflow: { _ in nil })
      }
      await clock.waitForSleeper()
      await channel.waitUntilRequested("tasks.retry")
      #expect(actions.busy)
      clock.advance(.seconds(15))
      do {
        _ = try await task.value
        Issue.record("Expected timeout on hanging tasks.retry")
      } catch let error as HostRequestError {
        #expect(error.code == "timeout")
      }
      #expect(!actions.busy)
      #expect(clock.recordedDurations == [.seconds(15)])
      #expect(channel.methods == ["tasks.get", "tasks.retry"])
    }

    // 3) Hanging stopWorkflow times out at 15s and restores busy.
    do {
      let clock = StepHoldTestClock()
      let channel = HangingHoldChannel(responses: ["tasks.get": heldPayload], hangOn: nil)
      let actions = StepHoldActions()
      let stopStarted = AsyncGate()
      let task = Task { @MainActor in
        try await actions.send(
          shown, stop: true, client: HostClient(channel: channel),
          wait: { try await clock.sleep($0) },
          canSend: { true }, verify: { false },
          stopWorkflow: { _ in
            stopStarted.open()
            try await suspendUntilCancelled()
            return nil
          })
      }
      await clock.waitForSleeper()
      await stopStarted.wait()
      #expect(actions.busy)
      clock.advance(.seconds(15))
      do {
        _ = try await task.value
        Issue.record("Expected timeout on hanging stopWorkflow")
      } catch let error as HostRequestError {
        #expect(error.code == "timeout")
      }
      #expect(!actions.busy)
      #expect(clock.recordedDurations == [.seconds(15)])
      #expect(channel.methods == ["tasks.get"])
    }
  }

  @Test @MainActor func stepHoldVerifyTimeDoesNotCountTowardTimeout() async throws {
    let heldPayload = try makeHeldPayload(heldByUser: "stopped")
    let resumedPayload = try makeHeldPayload(heldByUser: nil)
    let heldView = try heldPayload.decode(as: TaskView.self)
    let shown = try #require(
      StepHoldTarget(
        view: heldView, ref: SessionTaskRef(taskId: "t-1", stepId: "build", roundId: "r1"),
        taskHostId: "host-a", sessionHostId: "host-b", sessionId: "s-remote",
        connected: true, isActivelyRunning: false, stepName: "Build"))

    let clock = StepHoldTestClock()
    let channel = HangingHoldChannel(
      responses: ["tasks.get": heldPayload, "tasks.retry": resumedPayload],
      hangOn: nil,
      onRequest: { method in
        if method == "tasks.retry" { clock.advance(.seconds(5)) }
      })
    let actions = StepHoldActions()

    let next = try await actions.send(
      shown, stop: false, client: HostClient(channel: channel),
      wait: { try await clock.sleep($0) },
      canSend: { true },
      verify: {
        // 20 seconds spent in biometric auth must not start or exhaust the 15s RPC deadline.
        #expect(clock.recordedDurations.isEmpty)
        clock.advance(.seconds(20))
        await Task.yield()
        #expect(clock.recordedDurations.isEmpty)
        return true
      },
      stopWorkflow: { _ in nil })

    #expect(next?.id == "t-1")
    #expect(!actions.busy)
    #expect(clock.recordedDurations == [.seconds(15)])
    #expect(channel.methods == ["tasks.get", "tasks.retry"])
  }

  private func appSource(_ file: String, from start: String, to end: String) throws -> Substring {
    let root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let text = try String(contentsOf: root.appendingPathComponent("YuyuCode/\(file).swift"), encoding: .utf8)
    let first = try #require(text.range(of: start), "Missing \(start) in \(file)")
    let last = try #require(text[first.upperBound...].range(of: end), "Missing \(end) in \(file)")
    return text[first.lowerBound..<last.lowerBound]
  }

  @Test func askingStepButtonsRouteThroughStepHost() throws {
    let overview = try appSource(
      "Overview/OverviewDetailPage", from: "case .asking(_, _, let sessionId, _):", to: "default:")
    #expect(overview.contains("app.stepHost(for: sessionId, in: view, summary: view.summary, from: host)"))
    #expect(
      overview.contains("app.open(SessionRef(hostId: target.id, sessionId: sessionId), regular: splitCanDockColumns)"))
    #expect(overview.contains("app.showComputerNotPaired()"))

    let needParts = try appSource(
      "Requests/NeedParts", from: "case .asking(_, _, let sessionId, let question):", to: "default: openTask")
    #expect(needParts.contains("app.stepHost(for: sessionId, in: view, summary: task, from: host)"))
    #expect(
      needParts.contains(
        "app.open(SessionRef(hostId: target.id, sessionId: sessionId), regular: app.usesSplitSelection)"))
    #expect(needParts.contains("failure = AppModel.computerNotPairedMessage"))
    #expect(!needParts.contains("app.showComputerNotPaired()"))
  }

  @Test func remoteStepMatchBelongsOnlyToItsSessionAndHost() {
    let match = RemoteStepMatch(
      sessionHostId: "host-b", sessionId: "s-1", taskHostId: "host-a",
      ref: SessionTaskRef(taskId: "t-1", stepId: "build", roundId: "r-1"))
    #expect(match.isFor(sessionHostId: "host-b", sessionId: "s-1"))
    #expect(!match.isFor(sessionHostId: "host-c", sessionId: "s-1"))
    #expect(!match.isFor(sessionHostId: "host-b", sessionId: "s-2"))
  }

  @Test func sessionTasksModifierGuardsRemoteMatchForCurrentSession() throws {
    let key = try appSource(
      "Session/SessionScreen", from: "private var stepWatchKey:", to: "func body(content: Content)")
    #expect(key.contains("remoteMatch.isFor(sessionHostId: model.host.id, sessionId: model.id)"))
    #expect(key.contains("ObjectIdentifier(taskHost)"))

    let taskAndChange = try appSource(
      "Session/SessionScreen", from: ".task(id: stepWatchKey)",
      to: ".task(id: drawnLive == model.id && model.callsWorkflow)")
    let onChangeSplit = try #require(taskAndChange.range(of: ".onChange(of: remoteMatch)"))
    let watchTask = taskAndChange[..<onChangeSplit.lowerBound]
    let onChange = taskAndChange[onChangeSplit.lowerBound...]
    #expect(watchTask.contains("remoteMatch.isFor(sessionHostId: model.host.id, sessionId: model.id)"))
    #expect(watchTask.contains("app.host(remoteMatch.taskHostId)"))
    #expect(onChange.contains("next.isFor(sessionHostId: model.host.id, sessionId: model.id)"))
    #expect(onChange.contains("step?.session === model"))
  }

  @Test @MainActor func taskViewRetryLoopStartsFreshRoundAfterReconnectAndStopsOnLoadOrCancel() async {
    @MainActor final class Probe {
      var missing = true
      var connected = false
      var reads = 0
    }

    let loop = TaskViewRetryLoop()
    let probe = Probe()
    let clock = StepHoldTestClock()
    func trigger() {
      loop.triggerIfNeeded(
        wait: { try await clock.sleep($0) },
        needsRetry: { probe.missing },
        isConnected: { probe.connected },
        read: {
          probe.reads += 1
          if probe.reads == 2 { probe.missing = false }
        })
    }

    // Round 1 runs while offline and finishes without reading.
    trigger()
    #expect(loop.isRunning)
    for (index, delay) in [Duration.seconds(2), .seconds(5), .seconds(15)].enumerated() {
      await clock.waitForSleeperCount(index + 1)
      clock.advance(delay)
    }
    while loop.isRunning { await Task.yield() }
    #expect(probe.reads == 0 && !loop.isRunning)
    #expect(clock.recordedDurations == [.seconds(2), .seconds(5), .seconds(15)])

    // Round 2 starts after reconnect; duplicate triggers while running are ignored, and load stops early.
    probe.connected = true
    trigger()
    let beforeDuplicate = clock.recordedDurations.count
    trigger()
    await clock.waitForSleeperCount(4)
    #expect(loop.isRunning && clock.recordedDurations.count == max(beforeDuplicate, 4))
    clock.advance(.seconds(2))
    await clock.waitForSleeperCount(5)
    #expect(probe.reads == 1 && loop.isRunning)
    clock.advance(.seconds(5))
    while loop.isRunning { await Task.yield() }
    #expect(probe.reads == 2 && !probe.missing && !loop.isRunning)
    #expect(clock.recordedDurations == [.seconds(2), .seconds(5), .seconds(15), .seconds(2), .seconds(5)])

    // Cancelling when the page closes stops immediately without reading.
    let closing = TaskViewRetryLoop()
    let closedProbe = Probe()
    closedProbe.connected = true
    let closedClock = StepHoldTestClock()
    closing.triggerIfNeeded(
      wait: { try await closedClock.sleep($0) },
      needsRetry: { closedProbe.missing },
      isConnected: { closedProbe.connected },
      read: { closedProbe.reads += 1 })
    await closedClock.waitForSleeperCount(1)
    closing.cancel()
    await Task.yield()
    #expect(!closing.isRunning && closedProbe.reads == 0)
  }

  @Test @MainActor func taskViewRetryLoopRestartsFreshRoundAfterReconnectCancelMidRound() async {
    @MainActor final class Probe {
      var missing = true
      var connected = true
      var reads = 0
      var waitingFirstRead: CheckedContinuation<Void, Never>?
      var firstReadStarted: CheckedContinuation<Void, Never>?
      var didStartFirstRead = false
    }

    let loop = TaskViewRetryLoop()
    let probe = Probe()
    let clock = StepHoldTestClock()
    func trigger() {
      loop.triggerIfNeeded(
        wait: { try await clock.sleep($0) },
        needsRetry: { probe.missing },
        isConnected: { probe.connected },
        read: {
          probe.reads += 1
          if probe.reads == 1 {
            probe.didStartFirstRead = true
            if let started = probe.firstReadStarted {
              probe.firstReadStarted = nil
              started.resume()
            }
            await withCheckedContinuation { continuation in
              probe.waitingFirstRead = continuation
            }
          } else {
            probe.missing = false
          }
        })
    }

    // Round 1 enters its 2s retry read and stalls on the old connection.
    trigger()
    await clock.waitForSleeperCount(1)
    clock.advance(.seconds(2))
    if !probe.didStartFirstRead {
      await withCheckedContinuation { continuation in
        probe.firstReadStarted = continuation
      }
    }
    let runningBeforeCancel = loop.isRunning
    #expect(runningBeforeCancel)

    // Reconnect cancels Round 1 before starting Round 2, so Round 2 is not skipped by guard round == nil.
    loop.cancel()
    trigger()
    await clock.waitForSleeperCount(2)
    let runningAfterRestart = loop.isRunning
    let durationsAfterRestart = clock.recordedDurations
    #expect(runningAfterRestart)
    #expect(durationsAfterRestart == [.seconds(2), .seconds(2)])

    // Round 1 finishing late must not clear Round 2's active state.
    probe.waitingFirstRead?.resume()
    probe.waitingFirstRead = nil
    await Task.yield()
    let runningAfterStaleReadFinishes = loop.isRunning
    #expect(runningAfterStaleReadFinishes)

    // Round 2 completes on its 2s retry and loads the view.
    clock.advance(.seconds(2))
    while loop.isRunning { await Task.yield() }
    let readsAfterRound2 = probe.reads
    let missingAfterRound2 = probe.missing
    #expect(readsAfterRound2 == 2 && !missingAfterRound2)
  }

  @Test func taskPageModelRetriesMissingViewOnReconnectAndCancelsOnExit() throws {
    let section = try appSource("Tasks/TaskModel", from: "func start() async {", to: "func read() async {")
    #expect(section.contains("let retries = TaskViewRetryLoop()"))
    #expect(section.contains("defer { retries.cancel() }"))
    #expect(section.contains("case .connected, .resumed, .foreground:"))
    #expect(section.contains("triggerMissingViewRetry(retries)"))
    #expect(section.contains("if removed || view != nil { retries.cancel() }"))

    let reconnect = try appSource("Tasks/TaskModel", from: "case .connected, .resumed, .foreground:", to: "case .event:")
    let cancelIndex = reconnect.range(of: "retries.cancel()")?.lowerBound
    let readIndex = reconnect.range(of: "await read()")?.lowerBound
    let triggerIndex = reconnect.range(of: "triggerMissingViewRetry(retries)")?.lowerBound
    let hasOrderedRestart =
      cancelIndex != nil && readIndex != nil && triggerIndex != nil
      && cancelIndex! < readIndex! && readIndex! < triggerIndex!
    #expect(hasOrderedRestart)
  }

  private func makeSessionSummary(id: String, activityTitle: String? = nil) throws -> SessionSummary {
    let json: JSONObject = [
      "id": .string(id),
      "agentId": "codex",
      "projectPath": "/repo",
      "scratch": false,
      "title": .string("Session \(id)"),
      "status": "running",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": 1_000,
      "updatedAt": 2_000,
      "parentId": .null,
      "origin": "task",
      "description": .null,
      "missing": false,
      "branch": .null,
      "pr": .null,
      "model": .null,
      "pinnedAt": .null,
      "archivedAt": .null,
    ]
    var summary: SessionSummary = try JSONValue.object(json).decode()
    if let activityTitle {
      summary.activity = SessionActivity(
        entryId: "e-\(id)", toolKind: .execute, title: activityTitle, startedAt: 1_500)
    }
    return summary
  }

  @Test func taskSummaryStepSessionsUsesExecutingHostForLocalRemoteAndUnpairedSteps() throws {
    let task = try makeSummary(
      steps: [
        makeStep(id: "local", rounds: 1, sessionId: "s-local"),
        makeStep(id: "empty-host", rounds: 1, sessionId: "s-empty-host", hostId: ""),
        makeStep(
          id: "remote", rounds: 2, sessionId: "s-remote", hostId: "host-b",
          roundSessions: [
            ["roundId": "r1", "n": 1, "sessionId": "s-earlier", "hostId": "host-c"],
            ["roundId": "r2", "n": 2, "sessionId": "s-remote", "hostId": "host-b"],
          ]),
        makeStep(id: "unpaired", rounds: 1, sessionId: "s-unpaired", hostId: "host-unpaired"),
        makeStep(id: "human", rounds: 0, sessionId: nil),
      ])

    let sessions = task.stepSessions(on: "host-a")
    #expect(
      sessions == [
        StepSession(hostId: "host-a", sessionId: "s-local"),
        StepSession(hostId: "host-a", sessionId: "s-empty-host"),
        StepSession(hostId: "host-b", sessionId: "s-remote"),
        StepSession(hostId: "host-c", sessionId: "s-earlier"),
        StepSession(hostId: "host-unpaired", sessionId: "s-unpaired"),
      ])
  }

  @Test func homeChildWorkflowRowsFillsRemoteSessionsForExistingAndMissingSteps() throws {
    let task = try makeSummary(
      steps: [
        makeStep(id: "local-done", rounds: 1, sessionId: "s-local"),
        makeStep(id: "remote-tree", rounds: 1, sessionId: "s-remote-1", hostId: "host-b"),
        makeStep(id: "remote-missing", rounds: 0, sessionId: "s-remote-2", hostId: "host-b"),
        makeStep(id: "unpaired", rounds: 1, sessionId: "s-same-id", hostId: "host-unpaired"),
        makeStep(id: "human", rounds: 0, sessionId: nil),
      ])
    let localSession = try makeSessionSummary(id: "s-local", activityTitle: "Local work")
    let localSameId = try makeSessionSummary(id: "s-same-id", activityTitle: "Wrong local session")
    let remoteOne = try makeSessionSummary(id: "s-remote-1", activityTitle: "Building on host B")
    let remoteTwo = try makeSessionSummary(id: "s-remote-2", activityTitle: "Testing on host B")
    let subagent = try makeSessionSummary(id: "sub-1")
    let branchSession = try makeSessionSummary(id: "branch-1")

    let hostSummaries: [String: [String: SessionSummary]] = [
      "host-a": ["s-local": localSession, "s-same-id": localSameId],
      "host-b": ["s-remote-1": remoteOne, "s-remote-2": remoteTwo],
    ]
    let existingChildren: [HomeChild] = [
      HomeChild(kind: .step(task.steps[0], session: localSession), level: 1),
      HomeChild(
        kind: .step(task.steps[1], session: nil), level: 1,
        subagents: [subagent], allSubagents: [subagent]),
      HomeChild(kind: .session(branchSession), level: 2),
      HomeChild(kind: .step(task.steps[3], session: nil), level: 1),
    ]

    let rows = HomeChild.workflowRows(for: task, children: existingChildren) { step in
      guard let sid = step.sessionId, !sid.isEmpty else { return nil }
      let hostId = (step.hostId?.isEmpty == false ? step.hostId : nil) ?? task.otherHost(of: sid) ?? "host-a"
      return hostSummaries[hostId]?[sid]
    }

    #expect(
      rows.map(\.id) == [
        "step/local-done",
        "step/remote-tree",
        "branch-1",
        "step/remote-missing",
        "step/unpaired",
        "step/human",
      ])
    #expect(rows[0].session == localSession)
    #expect(rows[1].session == remoteOne)
    #expect(rows[1].session?.activity?.title == "Building on host B")
    #expect(rows[1].subagents == [subagent])
    #expect(rows[1].allSubagents == [subagent])
    #expect(rows[2].level == 2 && rows[2].session == branchSession)
    #expect(rows[3].session == remoteTwo)
    #expect(rows[3].session?.activity?.title == "Testing on host B")
    #expect(rows[4].session == nil)
    #expect(rows[5].session == nil)
  }

  @Test func overviewAndHomeCardWireRemoteStepDeduplicationAndSessionLookup() throws {
    let overview = try appSource(
      "Overview/OverviewStore",
      from: "func allItems(in app: AppModel)",
      to: "// 2. Private Bot work sessions")
    let mainPass = try #require(overview.range(of: "// 1. Workflow tasks and top-level sessions"))
    let prePass = overview[..<mainPass.lowerBound]
    let mainBody = overview[mainPass.lowerBound...]
    #expect(prePass.contains("for host in app.hosts"))
    #expect(prePass.contains("task.stepSessions(on: host.id)"))
    #expect(prePass.contains("SessionRef(hostId: stepSession.hostId, sessionId: stepSession.sessionId)"))
    #expect(!mainBody.contains("SessionRef(hostId: host.id, sessionId: sid)"))

    let workflowRows = try appSource(
      "Home/HomeFamilyCard", from: "private func workflowRows(", to: "private func childRow(")
    #expect(workflowRows.contains("HomeChild.workflowRows(for: task, children: node.children)"))
    #expect(workflowRows.contains("app.stepHost(otherHostId: other, from: host)?.summary(id)"))
    #expect(!workflowRows.contains("host.summary($0)"))

    let openStep = try appSource(
      "Home/HomeFamilyCard", from: "private func open(_ id: String)", to: "private func isSelected(")
    #expect(openStep.contains("app.stepHost(for: id, in: nil, summary: node.task, from: host)"))

    let runningNow = try appSource(
      "Overview/OverviewModel",
      from: "// 1. Active Bot dispatches",
      to: "// 3. Waiting or running Bot sessions")
    let runningNowMain = try #require(runningNow.range(of: "// 2. Active workflow tasks & top-level sessions"))
    let runningNowPrePass = runningNow[..<runningNowMain.lowerBound]
    let runningNowBody = runningNow[runningNowMain.lowerBound...]
    let prePassRegistersStepSessions =
      runningNowPrePass.contains("task.stepSessions(on: host.id)")
      && runningNowPrePass.contains("RunningNowSessionKey(hostId: stepSession.hostId, sessionId: stepSession.sessionId)")
    let mainLoopAvoidsTaskHostKey =
      !runningNowBody.contains("RunningNowSessionKey(hostId: host.id, sessionId: sid)")
    #expect(prePassRegistersStepSessions)
    #expect(mainLoopAvoidsTaskHostKey)

    let childRow = try appSource(
      "Home/HomeFamilyCard", from: "private func childRow(", to: "private var done: some View {")
    let usesExecutingHostLiveState =
      childRow.contains("HomeChild.isRunningLive(")
      && childRow.contains("app.stepHost(otherHostId: other, from: host)?.state.isConnected")
    let avoidsTaskHostLiveState = !childRow.contains("HomeCardEnd.running(live: host.state.isConnected)")
    #expect(usesExecutingHostLiveState)
    #expect(avoidsTaskHostLiveState)
  }

  @Test func homeChildRunningLiveFallsBackToTaskHostWhenStepHostIsUnpaired() throws {
    let taskJSON: JSONValue = [
      "id": "t-live",
      "projectPath": "/repo",
      "title": "Cross-host run",
      "workflowId": "wf-1",
      "workflowName": "CI",
      "status": "running",
      "steps": [
        [
          "id": "s-paired",
          "name": "Paired remote",
          "state": "running",
          "rounds": 1,
          "agentId": "codex",
          "sessionId": "sess-paired",
          "hostId": "worker-paired",
        ],
        [
          "id": "s-unpaired",
          "name": "Unpaired remote",
          "state": "running",
          "rounds": 1,
          "agentId": "codex",
          "sessionId": "sess-unpaired",
          "hostId": "worker-unpaired",
        ],
      ],
      "needsYou": false,
      "error": false,
      "running": true,
      "agents": ["codex"],
      "unread": false,
      "createdAt": 1_000,
      "updatedAt": 2_000,
    ]
    let task: TaskSummary = try taskJSON.decode()

    let pairedStates: [String: Bool] = ["worker-paired": false]
    let pairedOfflineWhileTaskOnline = HomeChild.isRunningLive(
      stepHostId: "worker-paired",
      sessionId: "sess-paired",
      task: task,
      taskHostConnected: true
    ) { other in
      guard let other else { return true }
      return pairedStates[other]
    }
    #expect(pairedOfflineWhileTaskOnline == false)

    let pairedOnlineWhileTaskOffline = HomeChild.isRunningLive(
      stepHostId: "worker-paired",
      sessionId: "sess-paired",
      task: task,
      taskHostConnected: false
    ) { other in
      guard let other else { return false }
      return other == "worker-paired" ? true : nil
    }
    #expect(pairedOnlineWhileTaskOffline == true)

    // Unpaired executing host returns nil from stepHost lookup -> falls back to task host state.
    let unpairedWhileTaskOnline = HomeChild.isRunningLive(
      stepHostId: "worker-unpaired",
      sessionId: "sess-unpaired",
      task: task,
      taskHostConnected: true
    ) { other in
      guard let other else { return true }
      return pairedStates[other]
    }
    let unpairedViaSessionLookupWhileTaskOnline = HomeChild.isRunningLive(
      stepHostId: nil,
      sessionId: "sess-unpaired",
      task: task,
      taskHostConnected: true
    ) { other in
      guard let other else { return true }
      return pairedStates[other]
    }
    let unpairedWhileTaskOffline = HomeChild.isRunningLive(
      stepHostId: "worker-unpaired",
      sessionId: "sess-unpaired",
      task: task,
      taskHostConnected: false
    ) { other in
      guard let other else { return false }
      return pairedStates[other]
    }
    #expect(unpairedWhileTaskOnline == true)
    #expect(unpairedViaSessionLookupWhileTaskOnline == true)
    #expect(unpairedWhileTaskOffline == false)
  }
}

private func suspendUntilCancelled() async throws {
  let state = Mutex<(continuation: CheckedContinuation<Void, any Error>?, done: Bool)>((nil, false))
  try await withTaskCancellationHandler {
    try await withCheckedThrowingContinuation { continuation in
      let alreadyCancelled = state.withLock { box -> Bool in
        if box.done || Task.isCancelled {
          box.done = true
          return true
        }
        box.continuation = continuation
        return false
      }
      if alreadyCancelled { continuation.resume(throwing: CancellationError()) }
    }
  } onCancel: {
    let pending = state.withLock { box -> CheckedContinuation<Void, any Error>? in
      guard !box.done else { return nil }
      box.done = true
      defer { box.continuation = nil }
      return box.continuation
    }
    pending?.resume(throwing: CancellationError())
  }
}

private final class AsyncGate: Sendable {
  private struct State {
    var opened = false
    var waiters: [CheckedContinuation<Void, Never>] = []
  }
  private let state = Mutex(State())

  func open() {
    let waiters = state.withLock { box -> [CheckedContinuation<Void, Never>] in
      box.opened = true
      defer { box.waiters.removeAll() }
      return box.waiters
    }
    for waiter in waiters { waiter.resume() }
  }

  func wait() async {
    await withCheckedContinuation { continuation in
      let openNow = state.withLock { box -> Bool in
        if box.opened { return true }
        box.waiters.append(continuation)
        return false
      }
      if openNow { continuation.resume() }
    }
  }
}

private final class StepHoldTestClock: Sendable {
  private struct Waiter {
    let id: UUID
    let deadline: Duration
    let continuation: CheckedContinuation<Void, any Error>
  }
  private struct State {
    var now: Duration = .zero
    var recorded: [Duration] = []
    var waiters: [Waiter] = []
    var sleeperWaiters: [CheckedContinuation<Void, Never>] = []
  }
  private let state = Mutex(State())

  var recordedDurations: [Duration] { state.withLock { $0.recorded } }

  func sleep(_ duration: Duration) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let (immediate, notify) = state.withLock { box -> (Bool, [CheckedContinuation<Void, Never>]) in
          box.recorded.append(duration)
          let notify = box.sleeperWaiters
          box.sleeperWaiters.removeAll()
          if Task.isCancelled { return (true, notify) }
          let deadline = box.now + duration
          if deadline <= box.now { return (false, notify) }
          box.waiters.append(Waiter(id: id, deadline: deadline, continuation: continuation))
          return (false, notify)
        }
        for n in notify { n.resume() }
        if immediate {
          continuation.resume(throwing: CancellationError())
        } else if duration <= .zero {
          continuation.resume()
        }
      }
    } onCancel: {
      let cancelled = state.withLock { box -> CheckedContinuation<Void, any Error>? in
        guard let index = box.waiters.firstIndex(where: { $0.id == id }) else { return nil }
        return box.waiters.remove(at: index).continuation
      }
      cancelled?.resume(throwing: CancellationError())
    }
  }

  func waitForSleeper() async {
    await waitForSleeperCount(1)
  }

  func waitForSleeperCount(_ count: Int) async {
    while state.withLock({ $0.recorded.count }) < count {
      await withCheckedContinuation { continuation in
        let ready = state.withLock { box -> Bool in
          if box.recorded.count >= count { return true }
          box.sleeperWaiters.append(continuation)
          return false
        }
        if ready { continuation.resume() }
      }
    }
  }

  func advance(_ delta: Duration) {
    let ready = state.withLock { box -> [CheckedContinuation<Void, any Error>] in
      box.now += delta
      var fired: [CheckedContinuation<Void, any Error>] = []
      var remaining: [Waiter] = []
      for waiter in box.waiters {
        if waiter.deadline <= box.now {
          fired.append(waiter.continuation)
        } else {
          remaining.append(waiter)
        }
      }
      box.waiters = remaining
      return fired
    }
    for waiter in ready { waiter.resume() }
  }
}

private final class HangingHoldChannel: HostChannel {
  private let responses: [String: JSONValue]
  private let hangOn: String?
  private let onRequest: (@Sendable (String) -> Void)?
  private let asked = Mutex<[String]>([])
  private let gates = Mutex<[String: AsyncGate]>([:])

  init(
    responses: [String: JSONValue],
    hangOn: String?,
    onRequest: (@Sendable (String) -> Void)? = nil
  ) {
    self.responses = responses
    self.hangOn = hangOn
    self.onRequest = onRequest
  }

  var methods: [String] { asked.withLock { $0 } }

  private func gate(for method: String) -> AsyncGate {
    gates.withLock { map in
      if let existing = map[method] { return existing }
      let created = AsyncGate()
      map[method] = created
      return created
    }
  }

  func waitUntilRequested(_ method: String) async {
    await gate(for: method).wait()
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append(method) }
    gate(for: method).open()
    onRequest?(method)
    if method == hangOn {
      try await suspendUntilCancelled()
    }
    return responses[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}
