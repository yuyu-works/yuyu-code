import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class ModeConfigRecordingChannel: HostChannel {
  private let asked = Mutex<[(String, JSONValue)]>([])

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0 } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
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
}
