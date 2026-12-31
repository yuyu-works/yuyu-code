import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class RecordingAtLimitChannel: HostChannel {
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

private let baseSettingsObject: [String: JSONValue] = [
  "general": ["sessionTitles": true],
  "agents": [:],
  "addedAgents": [],
  "disabledAgents": [],
  "proxy": ["mode": "environment"],
  "terminal": [:],
  "git": ["backgroundFetch": false],
  "mcp": ["kettu": ["off": []]],
  "startModes": [:],
  "updates": ["automatic": "notify"],
  "usage": ["fromComputer": false],
  "remote": [
    "enabled": true,
    "name": nil,
    "direct": ["enabled": true, "port": 51760, "addresses": []],
    "terminal": false,
    "relay": true,
  ],
]

@Suite struct AtLimitProtocolTests {
  @Test func decodesMissingEmptyAndPopulatedAtLimitInHostSettings() throws {
    let older = try JSONValue.object(baseSettingsObject).decode(as: HostSettings.self)
    #expect(older.atLimit == nil)
    #expect(!older.supportsAtLimit)

    var emptyObj = baseSettingsObject
    emptyObj["atLimit"] = [:]
    let empty = try JSONValue.object(emptyObj).decode(as: HostSettings.self)
    #expect(empty.atLimit == [:])
    #expect(empty.supportsAtLimit)

    var fullObj = baseSettingsObject
    fullObj["atLimit"] = ["codex": ["mode": "wait"], "opencode": ["mode": "stop"]]
    let full = try JSONValue.object(fullObj).decode(as: HostSettings.self)
    #expect(full.supportsAtLimit)
    #expect(full.atLimit?["codex"] == AtLimitRule(mode: .wait))
    #expect(full.atLimit?["opencode"] == AtLimitRule(mode: .stop))
    #expect(full.continuesAfterReset("codex"))
    #expect(!full.continuesAfterReset("opencode"))
  }

  @Test func malformedAgentRulesDoNotDiscardHostSettings() throws {
    var object = baseSettingsObject
    object["atLimit"] = [
      "codex": ["mode": "wait"], "bad": nil, "empty": [:], "wrong": ["mode": 3],
      "future": ["mode": "later", "delay": 1],
    ]
    let settings = try JSONValue.object(object).decode(as: HostSettings.self)
    #expect(settings.supportsAtLimit)
    #expect(settings.atLimit?.count == 2)
    #expect(settings.atLimit?["codex"]?.mode == .wait)
    #expect(settings.atLimit?["future"] == AtLimitRule(mode: .other("later"), extras: ["delay": 1]))
  }

  @Test func preservesUnknownModeAndUnknownFieldsOnRoundTrip() throws {
    let futureRuleJSON: JSONValue = [
      "mode": "queue_for_later",
      "to": [
        ["agent": "codex", "model": "gpt-5", "maxWaitMs": 60_000]
      ],
      "notifyAfterMs": 120_000,
    ]
    let decoded = try futureRuleJSON.decode(as: AtLimitRule.self)
    #expect(decoded.mode == .other("queue_for_later"))
    #expect(!decoded.mode.isKnown)
    #expect(decoded.extras["notifyAfterMs"] == .int(120_000))
    #expect(decoded.extras["to"] == futureRuleJSON["to"])
    guard case .array(let items)? = decoded.extras["to"] else {
      Issue.record("Missing nested fields")
      return
    }
    #expect(items.first?["maxWaitMs"] == .int(60_000))

    let encoded = try JSONValue(encoding: decoded)
    #expect(encoded == futureRuleJSON)
  }

  @Test func globalDefaultRemainsEditableAlongsideAgentOverrides() async throws {
    let variants: [JSONValue?] = [nil, [:], ["codex": ["mode": "stop"]]]
    for rules in variants {
      var object = baseSettingsObject
      object["general"] = ["sessionTitles": true, "continueAfterLimit": false]
      object["atLimit"] = rules
      let before = try JSONValue.object(object).decode(as: HostSettings.self)
      #expect(before.general.continueAfterLimit == false)
      #expect(!before.continuesAfterReset("future-agent"))

      object["general"] = ["sessionTitles": true, "continueAfterLimit": true]
      let channel = RecordingAtLimitChannel(["settings.update": .object(object)])
      let after = try await HostClient(channel: channel).updateHostSettings(HostSettingsPatch().continueAfterLimit(true))
      #expect(channel.requests.first?.params == ["patch": ["general": ["continueAfterLimit": true]]])
      #expect(after.continuesAfterReset("future-agent"))
      #expect(after.continuesAfterReset("codex") == (rules?["codex"] == nil))
    }

    // The app target must offer the global patch even when the host also advertises atLimit.
    var root = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
    for _ in 0..<5 { root.deleteLastPathComponent() }
    let page = try String(contentsOf: root.appendingPathComponent("YuyuCode/Hosts/AgentsPages.swift"), encoding: .utf8)
    #expect(page.contains("planRunsOut(settings.general)"))
    #expect(!page.contains("if !settings.supportsAtLimit"))
  }

  @Test func patchesSingleAgentOrClearsWithNull() async throws {
    var settingsWithAtLimit = baseSettingsObject
    settingsWithAtLimit["atLimit"] = [:]
    let channel = RecordingAtLimitChannel(["settings.update": .object(settingsWithAtLimit)])
    let client = HostClient(channel: channel)

    let settings = try JSONValue.object(settingsWithAtLimit).decode(as: HostSettings.self)
    _ = try await client.updateHostSettings(settings.quotaPolicyPatch(for: "codex", continueAfterReset: true))
    _ = try await client.updateHostSettings(settings.quotaPolicyPatch(for: "codex", continueAfterReset: false))
    _ = try await client.updateHostSettings(HostSettingsPatch().atLimit("codex", nil))

    #expect(channel.requests.map(\.method) == ["settings.update", "settings.update", "settings.update"])
    #expect(channel.requests[0].params == ["patch": ["atLimit": ["codex": ["mode": "wait"]]]])
    #expect(channel.requests[1].params == ["patch": ["atLimit": ["codex": ["mode": "stop"]]]])
    #expect(channel.requests[2].params == ["patch": ["atLimit": ["codex": nil]]])
  }

  @Test func updatesOnlyTheChosenModeAndPreservesOpaqueFields() throws {
    var object = baseSettingsObject
    let opaque: JSONValue = [["future": true], nil, 42]
    object["atLimit"] = [
      "codex": ["mode": "wait", "to": opaque, "notifyAfterMs": 120_000],
      "other": ["mode": "stop"],
    ]
    let settings = try JSONValue.object(object).decode(as: HostSettings.self)
    let patch = settings.quotaPolicyPatch(for: "codex", continueAfterReset: false)
    #expect(patch.json == ["atLimit": ["codex": ["mode": "stop", "to": opaque, "notifyAfterMs": 120_000]]])
  }

  @Test func decodesFormerModesAsUnknownWithoutInterpretingTheirFields() throws {
    let unknown: JSONValue = ["mode": "swap", "to": [["agent": "other"], ["future": true]]]
    let rule = try unknown.decode(as: AtLimitRule.self)
    #expect(rule.mode == .other("swap"))
    #expect(!rule.mode.isKnown)
    #expect(try JSONValue(encoding: rule) == unknown)
  }

  @Test func decodesLastTurnContinueScheduleContinuesByAndSessionHome() throws {
    let baseSummary: [String: JSONValue] = [
      "id": "s1",
      "agentId": "claude-code~work",
      "projectPath": "/workspace/app",
      "scratch": false,
      "status": "ready",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": 1_700_000_000_000,
      "updatedAt": 1_700_000_100_000,
      "origin": "user",
      "missing": false,
    ]

    var damaged = baseSummary
    damaged["autoArchived"] = [:]
    damaged["lastTurn"] = [
      "reason": "limit", "endedAt": 1_700_000_100_000,
      "continuesAt": "later", "continuesBy": false, "retryAt": "unknown", "failureReason": 7,
    ]
    let restored = try JSONValue.object(damaged).decode(as: SessionSummary.self)
    #expect(restored.id == "s1" && restored.autoArchived == nil)
    #expect(restored.lastTurn?.isQuotaLimit == true)
    #expect(restored.lastTurn?.continueSchedule == nil && restored.lastTurn?.continuesBy == nil)

    // Waiting with continuesBy and session home.
    var waitingObj = baseSummary
    waitingObj["home"] = [
      "agentId": "codex",
      "model": "gpt-6.3",
      "effort": "high",
      "mode": "acceptEdits",
    ]
    waitingObj["lastTurn"] = [
      "reason": "limit",
      "endedAt": 1_700_000_100_000,
      "continuesAt": 1_700_010_000_000,
      "continuesBy": "codex",
      "limit": [
        "window": "five_hour",
        "label": "5-hour",
        "account": "Team",
        "resetsAt": 1_700_010_000_000,
      ],
    ]
    let waiting = try JSONValue.object(waitingObj).decode(as: SessionSummary.self)
    #expect(waiting.home == SessionHome(agentId: "codex", model: "gpt-6.3", effort: "high", mode: "acceptEdits"))
    #expect(waiting.lastTurn?.continueSchedule == .at(1_700_010_000_000))
    #expect(waiting.lastTurn?.continuesAt == 1_700_010_000_000)
    #expect(waiting.lastTurn?.continuesBy == "codex")
    #expect(waiting.lastTurn?.isQuotaLimit == true)

    // Stopped explicitly (continuesAt: null).
    var stoppedObj = baseSummary
    stoppedObj["lastTurn"] = [
      "reason": "failed",
      "failureReason": "usage_limit",
      "endedAt": 1_700_000_100_000,
      "continuesAt": nil,
      "retryAt": 1_700_005_000_000,
    ]
    let stopped = try JSONValue.object(stoppedObj).decode(as: SessionSummary.self)
    #expect(stopped.home == nil)
    #expect(stopped.lastTurn?.continueSchedule == .stopped)
    #expect(stopped.lastTurn?.continuesAt == nil)
    #expect(stopped.lastTurn?.retryAt == 1_700_005_000_000)
    #expect(stopped.lastTurn?.isQuotaLimit == true)

    // Older host omits continuesAt completely.
    var olderObj = baseSummary
    olderObj["lastTurn"] = [
      "reason": "limit",
      "endedAt": 1_700_000_100_000,
    ]
    let older = try JSONValue.object(olderObj).decode(as: SessionSummary.self)
    #expect(older.lastTurn?.continueSchedule == nil)
    #expect(older.lastTurn?.continuesAt == nil)
  }

  @Test func sendsSessionsPlanContinueRPC() async throws {
    let channel = RecordingAtLimitChannel()
    let client = HostClient(channel: channel)
    try await client.planContinue("sess-123")
    #expect(channel.requests.map(\.method) == ["sessions.planContinue"])
    #expect(channel.requests.first?.params == ["sessionId": "sess-123"])
  }

  @Test func decodesTakeoverEntryWithAndWithoutAtLimitDetails() throws {
    let withDetails: JSONObject = [
      "id": "e1",
      "kind": "takeover",
      "agentId": "claude-code~work",
      "turns": 12,
      "omitted": 4,
      "carried": "[Turn 1, the user]\nUpgrade tools",
      "atLimit": [
        "reason": "limit",
        "preSend": false,
        "at": 1_700_000_500_000,
        "fromAgentId": "codex",
        "fromAgentName": "Codex",
        "fromModel": "gpt-6.3",
        "fromModelName": "GPT-6.3 Astra",
        "fromEffort": "high",
        "toModel": "opus-5.6",
        "toModelName": "Opus 5.6",
        "toEffort": "high",
        "fromMode": "acceptEdits",
        "toMode": "acceptEdits",
        "droppedSubagents": 2,
        "crossHarness": true,
      ],
    ]
    guard case .takeover(let entry) = ThreadEntry(json: withDetails) else {
      Issue.record("Expected takeover entry")
      return
    }
    #expect(entry.agentId == "claude-code~work")
    #expect(entry.turns == 12)
    #expect(entry.omitted == 4)
    #expect(entry.atLimit?.reason == "limit")
    #expect(entry.atLimit?.fromAgentId == "codex")
    #expect(entry.atLimit?.fromModelName == "GPT-6.3 Astra")
    #expect(entry.atLimit?.toModelName == "Opus 5.6")
    #expect(entry.atLimit?.droppedSubagents == 2)
    #expect(entry.atLimit?.crossHarness == true)

    let manual: JSONObject = [
      "id": "e2",
      "kind": "takeover",
      "agentId": "codex",
      "turns": 3,
    ]
    guard case .takeover(let plain) = ThreadEntry(json: manual) else {
      Issue.record("Expected plain takeover entry")
      return
    }
    #expect(plain.atLimit == nil)
  }

  @Test func resolvesOwnRuleAndLegacyFallbacks() throws {
    let older = try JSONValue.object(baseSettingsObject).decode(as: HostSettings.self)
    #expect(older.continuesAfterReset("codex"))

    var object = baseSettingsObject
    object["general"] = ["sessionTitles": true, "continueAfterLimit": false]
    object["atLimit"] = ["codex": ["mode": "wait"], "other": ["mode": "future"]]
    let settings = try JSONValue.object(object).decode(as: HostSettings.self)
    #expect(settings.continuesAfterReset("codex"))
    #expect(!settings.continuesAfterReset("other"))
    #expect(!settings.continuesAfterReset("unconfigured"))
  }

  @Test func listsSetUpAgentsWithOwnQuotaPolicy() throws {
    let setUp = ["claude-code", "codex", "claude-code~work"]

    // Host older than per-agent atLimit omits the map completely.
    let older = try JSONValue.object(baseSettingsObject).decode(as: HostSettings.self)
    #expect(older.agentsWithOwnQuotaPolicy(in: setUp).isEmpty)

    // Host supports atLimit, but no agent has its own rule.
    var emptyObj = baseSettingsObject
    emptyObj["atLimit"] = [:]
    let empty = try JSONValue.object(emptyObj).decode(as: HostSettings.self)
    #expect(empty.agentsWithOwnQuotaPolicy(in: setUp).isEmpty)

    // One set-up agent has its own rule.
    var oneObj = baseSettingsObject
    oneObj["atLimit"] = ["codex": ["mode": "stop"]]
    let one = try JSONValue.object(oneObj).decode(as: HostSettings.self)
    #expect(one.agentsWithOwnQuotaPolicy(in: setUp) == ["codex"])

    // Rules for uninstalled agents are excluded while set-up agents keep their order.
    var mixedObj = baseSettingsObject
    mixedObj["atLimit"] = [
      "opencode": ["mode": "stop"],
      "claude-code~work": ["mode": "wait"],
      "codex": ["mode": "stop"],
    ]
    let mixed = try JSONValue.object(mixedObj).decode(as: HostSettings.self)
    #expect(mixed.agentsWithOwnQuotaPolicy(in: setUp) == ["codex", "claude-code~work"])
    let paired = setUp.map { (id: $0, label: $0.uppercased()) }
    #expect(mixed.agentsWithOwnQuotaPolicy(in: paired, id: { $0.id }).map(\.id) == ["codex", "claude-code~work"])
  }
}
