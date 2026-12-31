import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class ModeConfigRecordingChannel: HostChannel {
  private let asked = Mutex<[(String, JSONValue)]>([])
  private let nextError = Mutex<(any Error)?>(nil)

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0 } }

  func failNext(_ error: any Error) {
    nextError.withLock { $0 = error }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    if let error = nextError.withLock({ err -> (any Error)? in
      let current = err
      err = nil
      return current
    }) {
      throw error
    }
    return .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private let baseSessionJSON: JSONObject = [
  "id": "s-agy", "agentId": "antigravity", "projectPath": "/work/demo", "acpSessionId": "acp-1",
  "status": "running", "title": "AGY Session", "config": [], "commands": [], "usage": nil,
  "error": nil, "turnStartedAt": 1, "turnStartUsed": nil, "createdAt": 1, "updatedAt": 1,
  "parentId": nil, "origin": "user", "subagent": nil, "routine": nil, "queue": [],
  "queuePaused": false,
]

private func modeOptionJSON(value: String = "default", pending: JSONValue? = nil) -> JSONObject {
  var obj: JSONObject = [
    "id": "mode",
    "name": "Permission mode",
    "category": "mode",
    "type": "select",
    "value": .string(value),
    "choices": .array([
      .object([
        "value": "default",
        "name": "Ask",
        "nameTemplate": .object(["key": "mode.ask", "params": .object([:])]),
      ]),
      .object([
        "value": "dangerously-skip-permissions",
        "name": "Full access",
      ]),
    ]),
  ]
  if let pending { obj["pending"] = pending }
  return obj
}

@Suite struct ConfigOptionPendingTests {
  @Test func decodesAllThreePendingWaitStates() throws {
    for (rawWait, expectedWait): (String, ConfigOption.PendingWait) in [
      ("turn", .turn),
      ("background", .background),
      ("restarting", .restarting),
    ] {
      let json = JSONValue.object(
        modeOptionJSON(
          value: "default",
          pending: .object(["value": "dangerously-skip-permissions", "wait": .string(rawWait)])
        ))
      let option: ConfigOption = try json.decode()
      #expect(option.value == .string("default"))
      #expect(option.pending == ConfigOption.Pending(value: "dangerously-skip-permissions", wait: expectedWait))
      #expect(option.choiceName(for: "dangerously-skip-permissions") == "Full access")
      #expect(option.shownChoiceName(for: "dangerously-skip-permissions") == "Full access")
      #expect(option.matchesPending(.string("dangerously-skip-permissions")))
      #expect(!option.matchesPending(.string("default")))
    }
  }

  @Test func omitsPendingForOlderHostsAndFallsBackUnknownWaitToTurn() throws {
    let legacyOption: ConfigOption = try JSONValue.object(modeOptionJSON(value: "default")).decode()
    #expect(legacyOption.pending == nil)
    #expect(legacyOption.cancelPendingValue == nil)

    let nullPendingOption: ConfigOption = try JSONValue.object(
      modeOptionJSON(value: "default", pending: .null)
    ).decode()
    #expect(nullPendingOption.pending == nil)

    let unknownWaitOption: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "default",
        pending: .object(["value": "dangerously-skip-permissions", "wait": "future-wait-kind"])
      )
    ).decode()
    #expect(
      unknownWaitOption.pending
        == ConfigOption.Pending(value: "dangerously-skip-permissions", wait: .turn))

    let missingWaitOption: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "default",
        pending: .object(["value": "dangerously-skip-permissions"])
      )
    ).decode()
    #expect(
      missingWaitOption.pending
        == ConfigOption.Pending(value: "dangerously-skip-permissions", wait: .turn))

    let malformedPendingOption: ConfigOption = try JSONValue.object(
      modeOptionJSON(value: "default", pending: .object(["value": ""]))
    ).decode()
    #expect(malformedPendingOption.pending == nil)
  }

  @Test func threadStatePatchUpdatesAndClearsPendingMode() throws {
    var session = baseSessionJSON
    session["config"] = .array([
      .object(
        modeOptionJSON(
          value: "default",
          pending: .object(["value": "dangerously-skip-permissions", "wait": "background"])
        ))
    ])
    var thread = try ThreadState(
      snapshot: SessionSnapshot(session: session, entries: [], seq: 1, older: nil, plan: nil))
    #expect(
      thread.session.config.first?.pending
        == ConfigOption.Pending(value: "dangerously-skip-permissions", wait: .background))

    try thread.apply([
      .sessionUpdate([
        "config": .array([
          .object(
            modeOptionJSON(
              value: "default",
              pending: .object(["value": "dangerously-skip-permissions", "wait": "restarting"])
            ))
        ])
      ])
    ])
    #expect(
      thread.session.config.first?.pending
        == ConfigOption.Pending(value: "dangerously-skip-permissions", wait: .restarting))

    try thread.apply([
      .sessionUpdate([
        "config": .array([.object(modeOptionJSON(value: "dangerously-skip-permissions"))])
      ])
    ])
    #expect(thread.session.config.first?.value == .string("dangerously-skip-permissions"))
    #expect(thread.session.config.first?.pending == nil)
  }

  @Test func cancellingPendingModeSendsCurrentActiveValueAndDisablesDuringRestart() async throws {
    let channel = ModeConfigRecordingChannel()
    let client = HostClient(channel: channel)

    let waitingBackground: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "default",
        pending: .object(["value": "dangerously-skip-permissions", "wait": "background"])
      )
    ).decode()
    let cancelValue = try #require(waitingBackground.cancelPendingValue)
    #expect(cancelValue == .string("default"))

    try await client.setConfigOption("s-agy", optionId: waitingBackground.id, value: cancelValue)
    #expect(channel.requests.count == 1)
    #expect(channel.requests[0].method == "sessions.setConfigOption")
    #expect(
      channel.requests[0].params
        == .object([
          "sessionId": "s-agy",
          "optionId": "mode",
          "value": "default",
        ]))

    let waitingTurn: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "dangerously-skip-permissions",
        pending: .object(["value": "default", "wait": "turn"])
      )
    ).decode()
    let cancelFromFull = try #require(waitingTurn.cancelPendingValue)
    #expect(cancelFromFull == .string("dangerously-skip-permissions"))
    try await client.setConfigOption("s-agy", optionId: waitingTurn.id, value: cancelFromFull)
    #expect(channel.requests.count == 2)
    #expect(
      channel.requests[1].params
        == .object([
          "sessionId": "s-agy",
          "optionId": "mode",
          "value": "dangerously-skip-permissions",
        ]))

    let restarting: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "default",
        pending: .object(["value": "dangerously-skip-permissions", "wait": "restarting"])
      )
    ).decode()
    #expect(restarting.cancelPendingValue == nil)
  }

  @Test func roundTripsPendingThroughJSONEncoder() throws {
    let original = ConfigOption(
      id: "mode",
      name: "Permission mode",
      description: nil,
      category: .mode,
      type: "select",
      value: .string("default"),
      choices: [
        ConfigOption.Choice(value: "default", name: "Ask"),
        ConfigOption.Choice(value: "full-access", name: "Full access"),
      ],
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "full-access", wait: .background)
    )
    let data = try JSONEncoder().encode(original)
    let decoded = try JSONDecoder().decode(ConfigOption.self, from: data)
    #expect(decoded == original)
  }

  @Test func modePickActionDistinguishesSelectedPendingFullAccessAndPlainChoices() throws {
    let waitingFull: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "default",
        pending: .object(["value": "dangerously-skip-permissions", "wait": "background"])
      )
    ).decode()
    // Tapping the pending Full access row only dismisses without sending or prompting biometrics.
    #expect(waitingFull.modePickAction(for: "dangerously-skip-permissions", isFullAccess: true) == .dismiss)
    // Re-tapping the currently active mode cancels the pending switch without biometric confirmation.
    #expect(waitingFull.modePickAction(for: "default", isFullAccess: false) == .pickSelected)
    // Tapping another plain mode picks it directly.
    #expect(waitingFull.modePickAction(for: "auto", isFullAccess: false) == .pick)

    let idle: ConfigOption = try JSONValue.object(modeOptionJSON(value: "default")).decode()
    #expect(idle.modePickAction(for: "dangerously-skip-permissions", isFullAccess: true) == .confirmFullAccess)
    #expect(idle.modePickAction(for: "default", isFullAccess: false) == .pickSelected)
    #expect(idle.modePickAction(for: "auto", isFullAccess: false) == .pick)

    // With no switch to cancel, re-tapping the active Full access sends nothing.
    let settledFull: ConfigOption = try JSONValue.object(
      modeOptionJSON(value: "dangerously-skip-permissions")
    ).decode()
    #expect(settledFull.modePickAction(for: "dangerously-skip-permissions", isFullAccess: true) == .dismiss)
    #expect(settledFull.modePickAction(for: "default", isFullAccess: false) == .pick)

    let leavingFull: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "dangerously-skip-permissions",
        pending: .object(["value": "default", "wait": "turn"])
      )
    ).decode()
    #expect(leavingFull.modePickAction(for: "dangerously-skip-permissions", isFullAccess: true) == .pickSelected)
    #expect(leavingFull.modePickAction(for: "default", isFullAccess: false) == .dismiss)
    #expect(leavingFull.modePickAction(for: "auto", isFullAccess: false) == .pick)

    let restartingFull: ConfigOption = try JSONValue.object(
      modeOptionJSON(
        value: "default",
        pending: .object(["value": "dangerously-skip-permissions", "wait": "restarting"])
      )
    ).decode()
    #expect(restartingFull.modePickAction(for: "dangerously-skip-permissions", isFullAccess: true) == .dismiss)
  }

  @Test func applyingOptimisticPickKeepsMatchingPendingAndClearsStalePending() throws {
    let waitingFull = ConfigOption(
      id: "mode",
      name: "Permission mode",
      description: nil,
      category: .mode,
      type: "select",
      value: .string("default"),
      choices: [
        ConfigOption.Choice(value: "default", name: "Ask"),
        ConfigOption.Choice(value: "auto", name: "Auto"),
        ConfigOption.Choice(value: "dangerously-skip-permissions", name: "Full access"),
      ],
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "dangerously-skip-permissions", wait: .background)
    )

    let sameAsPending = waitingFull.applyingOptimisticPick(.string("dangerously-skip-permissions"))
    #expect(sameAsPending.value == .string("default"))
    #expect(sameAsPending.pending == waitingFull.pending)

    let switchedOther = waitingFull.applyingOptimisticPick(.string("auto"))
    #expect(switchedOther.value == .string("auto"))
    #expect(switchedOther.pending == nil)

    let cancelledToActive = waitingFull.applyingOptimisticPick(.string("default"))
    #expect(cancelledToActive.value == .string("default"))
    #expect(cancelledToActive.pending == nil)

    let shownSame = [waitingFull].showing(
      picks: ["mode": .string("dangerously-skip-permissions")], levels: [:])
    #expect(shownSame[0].value == .string("default"))
    #expect(shownSame[0].pending == waitingFull.pending)

    let shownOther = [waitingFull].showing(picks: ["mode": .string("auto")], levels: [:])
    #expect(shownOther[0].value == .string("auto"))
    #expect(shownOther[0].pending == nil)
  }

  @Test func showingPendingModelSwapsOnlyNonBooleanModelAndPreservesOthers() throws {
    let choices = [
      ConfigOption.Choice(value: "claude-sonnet-4-6", name: "Sonnet 4.6"),
      ConfigOption.Choice(value: "claude-opus-4-6", name: "Opus 4.6"),
    ]
    let effort = ConfigOption(
      id: "thought_level",
      name: "Reasoning",
      description: nil,
      category: .thoughtLevel,
      type: "select",
      value: .string("high"),
      choices: [
        ConfigOption.Choice(value: "low", name: "Low"),
        ConfigOption.Choice(value: "high", name: "High"),
      ],
      idleOnly: nil
    )
    let pendingMode = ConfigOption(
      id: "mode",
      name: "Permission mode",
      description: nil,
      category: .mode,
      type: "select",
      value: .string("default"),
      choices: [
        ConfigOption.Choice(value: "default", name: "Ask"),
        ConfigOption.Choice(value: "auto", name: "Auto"),
      ],
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "auto", wait: .turn)
    )
    let idleModel = ConfigOption(
      id: "model",
      name: "Model",
      description: nil,
      category: .model,
      type: "select",
      value: .string("claude-sonnet-4-6"),
      choices: choices,
      idleOnly: nil
    )

    // Without pending model, returns equal options untouched.
    let noPending = [idleModel, effort, pendingMode]
    #expect(noPending.showingPendingModel() == noPending)

    // Model select with pending swaps value to pending.value, keeps pending, leaves other options untouched.
    let pendingModel = ConfigOption(
      id: "model",
      name: "Model",
      description: nil,
      category: .model,
      type: "select",
      value: .string("claude-sonnet-4-6"),
      choices: choices,
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "claude-opus-4-6", wait: .turn)
    )
    let shown = [pendingModel, effort, pendingMode].showingPendingModel()
    #expect(shown[0].value == .string("claude-opus-4-6"))
    #expect(shown[0].valueName == "Opus 4.6")
    #expect(shown[0].pending == ConfigOption.Pending(value: "claude-opus-4-6", wait: .turn))
    #expect(shown[1] == effort)
    #expect(shown[2] == pendingMode)
    #expect(shown[2].value == .string("default"))

    // Pending value outside choices is still surfaced so the UI never flashes back to the running model.
    let unlisted = ConfigOption(
      id: "model",
      name: "Model",
      description: nil,
      category: .model,
      type: "select",
      value: .string("claude-sonnet-4-6"),
      choices: choices,
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "claude-opus-next", wait: .turn)
    )
    let shownUnlisted = [unlisted].showingPendingModel()
    #expect(shownUnlisted[0].value == .string("claude-opus-next"))
    #expect(shownUnlisted[0].pending == unlisted.pending)

    // Boolean option in the model category is ignored.
    let boolModel = ConfigOption(
      id: "model-flag",
      name: "Model flag",
      description: nil,
      category: .model,
      type: "boolean",
      value: .bool(true),
      choices: nil,
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "false", wait: .turn)
    )
    #expect([boolModel].showingPendingModel() == [boolModel])

    // Permission mode with pending is ignored.
    #expect([pendingMode].showingPendingModel() == [pendingMode])
  }

  @Test func pendingModelSwitchLifecycleKeepsComposerOnPendingAndLimitsOnRunning() async throws {
    let channel = ModeConfigRecordingChannel()
    let client = HostClient(channel: channel)

    func modelOptionJSON(value: String, pending: JSONValue? = nil) -> JSONObject {
      var obj: JSONObject = [
        "id": "model",
        "name": "Model",
        "category": "model",
        "type": "select",
        "value": .string(value),
        "choices": .array([
          .object(["value": "claude-sonnet-4-6", "name": "Sonnet 4.6"]),
          .object(["value": "claude-opus-4-6", "name": "Opus 4.6"]),
        ]),
      ]
      if let pending { obj["pending"] = pending }
      return obj
    }

    func effortOptionJSON(value: String) -> JSONObject {
      [
        "id": "thought_level",
        "name": "Reasoning",
        "category": "thought_level",
        "type": "select",
        "value": .string(value),
        "choices": .array([
          .object(["value": "medium", "name": "Medium"]),
          .object(["value": "high", "name": "High"]),
        ]),
      ]
    }

    var session = baseSessionJSON
    session["agentId"] = "claude-code"
    session["config"] = .array([
      .object(modelOptionJSON(value: "claude-sonnet-4-6")),
      .object(effortOptionJSON(value: "medium")),
    ])
    var thread = try ThreadState(
      snapshot: SessionSnapshot(session: session, entries: [], seq: 1, older: nil, plan: nil))

    // 1. User picks Opus while running -> host confirms pending Opus + new effort High.
    try await client.setConfigOption("s-agy", optionId: "model", value: .string("claude-opus-4-6"))
    #expect(channel.requests.count == 1)

    try thread.apply([
      .sessionUpdate([
        "config": .array([
          .object(
            modelOptionJSON(
              value: "claude-sonnet-4-6",
              pending: .object(["value": "claude-opus-4-6", "wait": "turn"])
            )),
          .object(effortOptionJSON(value: "high")),
        ])
      ])
    ])

    let composerOptions = thread.session.config.showingPendingModel()
    #expect(composerOptions[0].stringValue == "claude-opus-4-6")
    #expect(composerOptions[0].valueName == "Opus 4.6")
    #expect(composerOptions[0].pending == ConfigOption.Pending(value: "claude-opus-4-6", wait: .turn))
    #expect(composerOptions[1].stringValue == "high")

    // Raw session config stays on running Sonnet, so plan limits and limit-reached cards keep reading Sonnet.
    let runningModel = try #require(thread.session.config.first { $0.category == .model })
    #expect(runningModel.stringValue == "claude-sonnet-4-6")
    let limits = [
      PlanLimit(
        window: "sonnet", label: "Sonnet", usedPercent: 100, resetsAt: 9_000_000, state: .reached,
        observedAt: 1_000, models: ["claude-sonnet-4-6"]),
      PlanLimit(
        window: "opus", label: "Opus", usedPercent: 10, resetsAt: 9_000_000, state: .ok,
        observedAt: 1_000, models: ["claude-opus-4-6"]),
    ]
    #expect(limits.holding(runningModel).map(\.window) == ["sonnet"])
    let notice = SessionLimitNotice.resolve(
      status: .ready, origin: .user, model: runningModel, limits: limits, lastTurn: nil,
      accountLabel: nil, agentName: "Claude Code", now: 2_000)
    #expect(notice?.window == "sonnet")

    // Picking the pending model matchesPending (deduplicated); picking back to running cancels it.
    #expect(runningModel.matchesPending(.string("claude-opus-4-6")))
    #expect(!runningModel.matchesPending(.string("claude-sonnet-4-6")))
    let optimisticCancel = runningModel.applyingOptimisticPick(.string("claude-sonnet-4-6"))
    #expect(optimisticCancel.stringValue == "claude-sonnet-4-6")
    #expect(optimisticCancel.pending == nil)
    #expect([optimisticCancel].showingPendingModel()[0].stringValue == "claude-sonnet-4-6")

    let cancelVal = try #require(runningModel.cancelPendingValue)
    try await client.setConfigOption("s-agy", optionId: "model", value: cancelVal)
    #expect(channel.requests.count == 2)
    #expect(channel.requests[1].params["value"] == .string("claude-sonnet-4-6"))

    // 2. Turn ends and host settles pending -> value becomes Opus, pending clears -> never flashes back.
    try thread.apply([
      .sessionUpdate([
        "config": .array([
          .object(modelOptionJSON(value: "claude-opus-4-6")),
          .object(effortOptionJSON(value: "high")),
        ])
      ])
    ])
    let settledComposer = thread.session.config.showingPendingModel()
    #expect(settledComposer[0].stringValue == "claude-opus-4-6")
    #expect(settledComposer[0].pending == nil)

    // 3. Host rejects a switch -> error surfaces reason and options remain on the host's model.
    channel.failNext(HostRequestError(code: "busy", message: "Model switch denied"))
    var rejectedMessage: String?
    do {
      try await client.setConfigOption("s-agy", optionId: "model", value: .string("claude-sonnet-4-6"))
    } catch let error as HostRequestError {
      rejectedMessage = error.message
    }
    #expect(rejectedMessage == "Model switch denied")
    #expect(thread.session.config.showingPendingModel()[0].stringValue == "claude-opus-4-6")
    #expect(thread.session.config.showingPendingModel()[0].pending == nil)
  }

  @Test func agentPanelOnlyDismissesCheckedModelRepickWhenPendingSwitchExists() throws {
    let choices = [
      ConfigOption.Choice(value: "claude-sonnet-4-6", name: "Sonnet 4.6"),
      ConfigOption.Choice(value: "claude-opus-4-6", name: "Opus 4.6"),
    ]
    let idleModel = ConfigOption(
      id: "model",
      name: "Model",
      description: nil,
      category: .model,
      type: "select",
      value: .string("claude-sonnet-4-6"),
      choices: choices,
      idleOnly: nil
    )
    let pendingModel = ConfigOption(
      id: "model",
      name: "Model",
      description: nil,
      category: .model,
      type: "select",
      value: .string("claude-sonnet-4-6"),
      choices: choices,
      idleOnly: nil,
      defaultValue: nil,
      pending: ConfigOption.Pending(value: "claude-opus-4-6", wait: .turn)
    )
    let shownPendingModel = try #require([pendingModel].showingPendingModel().first)

    // Without a pending switch (New Session / idle / provider session), tapping the checked row still fires pick.
    #expect(
      !AgentPanelSelection.shouldDismissPendingModelRepick(
        viewedAgentId: "claude-code",
        activeAgentId: "claude-code",
        entryId: "claude-sonnet-4-6",
        chosenId: "claude-sonnet-4-6",
        modelOption: idleModel
      ))
    #expect(
      !AgentPanelSelection.shouldDismissPendingModelRepick(
        viewedAgentId: "claude-code",
        activeAgentId: "claude-code",
        entryId: "claude-sonnet-4-6",
        chosenId: "claude-sonnet-4-6",
        modelOption: nil
      ))

    // With a pending switch, tapping the checked pending model only dismisses; tapping another model or agent still fires pick.
    #expect(
      AgentPanelSelection.shouldDismissPendingModelRepick(
        viewedAgentId: "claude-code",
        activeAgentId: "claude-code",
        entryId: "claude-opus-4-6",
        chosenId: "claude-opus-4-6",
        modelOption: shownPendingModel
      ))
    #expect(
      !AgentPanelSelection.shouldDismissPendingModelRepick(
        viewedAgentId: "claude-code",
        activeAgentId: "claude-code",
        entryId: "claude-sonnet-4-6",
        chosenId: "claude-opus-4-6",
        modelOption: shownPendingModel
      ))
    #expect(
      !AgentPanelSelection.shouldDismissPendingModelRepick(
        viewedAgentId: "codex",
        activeAgentId: "claude-code",
        entryId: "claude-opus-4-6",
        chosenId: "claude-opus-4-6",
        modelOption: shownPendingModel
      ))
  }
}
