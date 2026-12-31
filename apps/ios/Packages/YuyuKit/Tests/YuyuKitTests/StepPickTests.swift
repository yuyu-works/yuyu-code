import Foundation
import Synchronization
import Testing

@testable import YuyuKit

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

private let sampleWorkflow: JSONValue = [
  "format": 1, "name": "Ship", "description": "Plan and review.", "locales": [:], "sendBackLimit": 3,
  "steps": [
    [
      "id": "plan", "name": "Plan", "prompt": "Plan.", "by": "agent", "handIn": "document",
      "outcomes": [["name": "Planned", "to": ["build"], "end": nil, "limit": nil]],
      "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
    ],
    [
      "id": "build", "name": "Build", "prompt": "Build.", "by": "agent", "handIn": "outcome",
      "outcomes": [["name": "Built", "to": [], "end": "done", "limit": nil]],
      "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
    ],
  ],
]

private func sampleTaskView(pins: JSONObject = [:], stepModel: JSONValue? = nil) -> JSONValue {
  var obj: JSONObject = [
    "id": "t-0123456789ab", "projectPath": "/srv/api", "title": "Ship",
    "workflowId": "ship", "workflowName": "Ship", "status": "running", "end": nil,
    "steps": [
      [
        "id": "plan", "name": "Plan", "state": "done", "rounds": 1,
        "agentId": "claude-code", "sessionId": "s-1", "startedAt": 100, "endedAt": 200,
      ],
      [
        "id": "build", "name": "Build", "state": "not_reached", "rounds": 0,
        "agentId": nil, "sessionId": nil, "startedAt": nil, "endedAt": nil,
      ],
    ],
    "at": 1, "needsYou": false, "agents": ["claude-code"], "pinned": false, "archived": false, "unread": false,
    "createdAt": 100, "updatedAt": 200, "endedAt": nil,
    "text": "Ship it", "pace": "balanced", "paceReason": nil, "error": false, "running": true,
    "workflow": sampleWorkflow, "workflowHash": "hash-1",
    "pins": .object(pins), "notes": [], "rounds": [], "waiting": [], "arrows": [], "needs": [],
  ]
  if let stepModel { obj["stepModel"] = stepModel }
  return .object(obj)
}

private func sampleWorkflowEntry(pins: JSONValue) -> JSONValue {
  [
    "id": "ship", "source": "user", "workflow": sampleWorkflow, "name": "Ship", "problems": [],
    "approval": "approved", "hash": "hash-1", "origin": nil, "file": nil,
    "addedAt": 100, "approvedAt": 200, "changedAt": nil, "pins": pins,
  ]
}

@Suite struct StepPickTests {
  private static func iosRoot() -> URL {
    URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
  }

  private static func repoRoot() -> URL {
    iosRoot().deletingLastPathComponent().deletingLastPathComponent()
  }

  @Test func sharedStepPickSamplesMatchHostRules() throws {
    let data = try Data(contentsOf: Self.repoRoot().appendingPathComponent("src/shared/yuyu/step-pick-samples.json"))
    let fixture = try JSONValue(parsing: data)
    guard case .array(let cases) = fixture["cases"] else {
      Issue.record("Missing cases array in step-pick-samples.json")
      return
    }
    #expect(cases.count == 15)

    for item in cases {
      let name = try #require(item["name"]?.stringValue)
      func decodePick(_ key: String) throws -> StepPick? {
        guard let value = item[key], value != .null else { return nil }
        let viaValue: StepPick = try value.decode(as: StepPick.self)
        let bytes = try JSONEncoder().encode(value)
        let viaDecoder = try JSONDecoder().decode(StepPick.self, from: bytes)
        #expect(viaValue == viaDecoder, "JSONDecoder vs JSONValueDecoder mismatch for \(name).\(key)")
        return viaValue
      }

      let pick = try decodePick("pick")
      let own = try decodePick("own")
      let workflow = try decodePick("workflow")
      let expected = try #require(item["sent"])

      let actual = phoneStepPick(pick, own: own, workflow: workflow)
      let encoded: JSONValue = try actual.map { try JSONValue(encoding: $0) } ?? .null
      #expect(encoded == expected, "Case failed: \(name)")
      if case .object(let gotObj) = encoded, case .object(let expObj) = expected {
        #expect(Set(gotObj.keys) == Set(expObj.keys), "Key set mismatch for \(name)")
        for key in expObj.keys {
          #expect(gotObj[key] == expObj[key], "Value mismatch for \(name).\(key)")
        }
      }
    }
  }

  @Test func preservesOmittedNullValidAndUnrecognizedExtraFieldsRoundTrip() throws {
    let rawPins: JSONObject = [
      "omitted": ["agentId": "claude-code", "model": "sonnet", "effort": nil],
      "cleared": [
        "agentId": "claude-code", "model": "opus", "effort": "high",
        "fast": nil, "serviceTier": nil, "host": nil, "project": nil, "permissionMode": nil,
      ],
      "valid": [
        "agentId": "claude-code", "model": "opus", "effort": "high",
        "fast": false, "serviceTier": "ultrafast", "host": "studio", "project": "/srv/api", "permissionMode": "ask",
      ],
      "unrecognized": [
        "agentId": "codex", "model": "gpt", "effort": nil,
        "fast": "turbo", "serviceTier": 42, "host": ["a", "b"],
        "project": ["nested": true], "permissionMode": 99,
      ],
    ]

    // Strict WorkflowEntry.pins (line 463) and TaskView.pins / lockedPick must all decode cleanly.
    let entryViaValue: WorkflowEntry = try sampleWorkflowEntry(pins: .object(rawPins)).decode()
    let entryBytes = try JSONEncoder().encode(sampleWorkflowEntry(pins: .object(rawPins)))
    let entryViaDecoder = try JSONDecoder().decode(WorkflowEntry.self, from: entryBytes)
    #expect(entryViaValue.pins == entryViaDecoder.pins)

    let task: TaskView = try sampleTaskView(
      pins: rawPins,
      stepModel: ["mode": "locked", "pick": rawPins["unrecognized"]!]
    ).decode()
    #expect(task.unreadableRecordCount == 0)
    #expect(task.lockedPick == entryViaValue.pins["unrecognized"])

    for (key, expected) in rawPins {
      let fromEntry = try #require(entryViaValue.pins[key])
      let fromTask = try #require(task.pins[key])
      #expect(fromEntry == fromTask)
      let wire = try JSONValue(encoding: fromEntry)
      #expect(wire == expected, "Round-trip mismatch for \(key)")
      if case .object(let wireObj) = wire, case .object(let expObj) = expected {
        #expect(Set(wireObj.keys) == Set(expObj.keys), "Key presence mismatch for \(key)")
      }
    }

    // A malformed pin entry must not make the whole WorkflowEntry unreadable.
    var withBad = rawPins
    withBad["broken"] = false
    let resilient: WorkflowEntry = try sampleWorkflowEntry(pins: .object(withBad)).decode()
    #expect(resilient.pins.count == rawPins.count)
    #expect(resilient.pins["broken"] == nil)
    #expect(resilient.pins["valid"] == entryViaValue.pins["valid"])
  }

  @Test func threeCallSitesSendExpectedWirePayloads() async throws {
    let wfPin: StepPick = try JSONValue.object([
      "agentId": "claude-code", "model": "opus", "effort": "high",
      "fast": true, "serviceTier": "ultrafast", "host": "studio", "project": "/srv/wf", "permissionMode": "ask",
    ]).decode()
    let taskPin: StepPick = try JSONValue.object([
      "agentId": "claude-code", "model": "opus", "effort": "high",
      "fast": false, "host": "mini", "project": nil, "permissionMode": "read-only",
    ]).decode()
    let chosen = StepPick(agentId: "claude-code", model: "sonnet", effort: nil)

    let channel = RecordingChannel([
      "tasks.pin": sampleTaskView(),
      "workflows.pin": sampleWorkflowEntry(pins: [:]),
      "tasks.start": sampleTaskView(),
    ])
    let client = HostClient(channel: channel)

    // 1a. Task step with own task pin + workflow pin: keeps task's 5 fields.
    _ = try await client.pinStep(
      taskId: "t-1", stepId: "build", pick: phoneStepPick(chosen, own: taskPin, workflow: wfPin))
    // 1b. Task step without own task pin, with workflow pin: takes only workflow's speed.
    _ = try await client.pinStep(
      taskId: "t-1", stepId: "build", pick: phoneStepPick(chosen, own: nil, workflow: wfPin))
    // 2. Workflow page step: own is workflow pin, no workflow fallback.
    _ = try await client.pinWorkflowStep(
      workflowId: "ship", stepId: "build", pick: phoneStepPick(chosen, own: wfPin))
    // 3. New task step: own is nil, workflow is workflow pin.
    let newTaskPin = try #require(phoneStepPick(chosen, own: nil, workflow: wfPin))
    _ = try await client.startTask(
      TaskStart(
        projectPath: "/srv/wf", workflowId: "ship", text: "Go", pace: .balanced, agentId: "claude-code",
        pins: ["build": newTaskPin]))

    #expect(channel.requests[0].params["pick"] == [
      "host": "mini", "project": nil, "permissionMode": "read-only", "fast": false,
      "agentId": "claude-code", "model": "sonnet", "effort": nil,
    ])
    #expect(channel.requests[1].params["pick"] == [
      "fast": true, "serviceTier": "ultrafast",
      "agentId": "claude-code", "model": "sonnet", "effort": nil,
    ])
    #expect(channel.requests[2].params["pick"] == [
      "host": "studio", "project": "/srv/wf", "permissionMode": "ask", "fast": true, "serviceTier": "ultrafast",
      "agentId": "claude-code", "model": "sonnet", "effort": nil,
    ])
    #expect(channel.requests[3].params["pins"] == [
      "build": [
        "fast": true, "serviceTier": "ultrafast",
        "agentId": "claude-code", "model": "sonnet", "effort": nil,
      ],
    ])
  }

  @Test func appCallSitesUsePhoneStepPick() throws {
    let root = Self.iosRoot().appendingPathComponent("YuyuCode")
    let taskScreen = try String(contentsOf: root.appendingPathComponent("Tasks/TaskScreen.swift"), encoding: .utf8)
    let workflowPage = try String(
      contentsOf: root.appendingPathComponent("Marketplace/WorkflowPage.swift"), encoding: .utf8)
    let newSession = try String(
      contentsOf: root.appendingPathComponent("NewSession/NewSessionView.swift"), encoding: .utf8)
    let workflowCards = try String(
      contentsOf: root.appendingPathComponent("Session/WorkflowCards.swift"), encoding: .utf8)
    let stepCheckCards = try String(
      contentsOf: root.appendingPathComponent("Session/StepCheckCards.swift"), encoding: .utf8)

    #expect(taskScreen.contains("phoneStepPick("))
    #expect(workflowPage.contains("phoneStepPick("))
    #expect(newSession.contains("phoneStepPick(pick, own: nil, workflow:"))
    #expect(workflowCards.contains("phoneStepPick(pick, own: nil, workflow:"))
    #expect(!stepCheckCards.contains("phoneStepPick("))
  }
}
