import Foundation
import Testing

@testable import YuyuKit

// The desktop's rules for the plan-limit card, in src/shared/limit-reached-notice.ts and
// src/shared/limit-account-fallback.ts.

private let now: Double = 1_700_000_000_000
private let hour: Double = 3_600_000

private func limit(
  _ window: String, _ label: String = "Usage", used: Double? = 100, resetsAt: Double? = now + hour,
  state: PlanLimit.State = .reached, observedAt: Double = now, extraUsage: Bool? = nil
) -> PlanLimit {
  PlanLimit(
    window: window, label: label, usedPercent: used, resetsAt: resetsAt, state: state, observedAt: observedAt,
    extraUsage: extraUsage)
}

private func model(_ value: String, _ choices: [(value: String, modelId: String?)] = []) -> ConfigOption {
  ConfigOption(
    id: "model", name: "Model", category: .model, type: "select", value: .string(value),
    choices: choices.map { ConfigOption.Choice(value: $0.value, name: $0.value, modelId: $0.modelId) })
}

private func effort(_ value: String, _ levels: [String]) -> ConfigOption {
  ConfigOption(
    id: "effort", name: "Effort", category: .thoughtLevel, type: "select", value: .string(value),
    choices: levels.map { ConfigOption.Choice(value: $0, name: $0) })
}

@Suite struct SessionLimitNoticeTests {
  private func notice(
    status: SessionStatus = .ready, waitingBackground: Bool = false, origin: SessionOrigin = .user,
    model: ConfigOption? = model("claude-opus-4-6"), limits: [PlanLimit] = [], lastTurn: LastTurn? = nil
  ) -> SessionLimitNotice? {
    SessionLimitNotice.resolve(
      status: status, waitingBackground: waitingBackground, origin: origin, model: model, limits: limits,
      lastTurn: lastTurn, accountLabel: nil, agentName: "Claude Code", now: now)
  }

  private func stopped(resetsAt: Double?) throws -> LastTurn {
    try JSONValue.object([
      "reason": "limit", "endedAt": .double(now - 60_000),
      "limit": [
        "window": "quota", "label": "Usage", "account": "me@example.com",
        "resetsAt": resetsAt.map(JSONValue.double) ?? .null,
      ],
    ]).decode()
  }

  @Test func aPoolWithoutAResetTimeHoldsTheSessionBack() {
    let pool = limit("quota", resetsAt: nil)
    #expect(pool.isReached(now: now))
    #expect(notice(limits: [pool])?.window == "quota")
    #expect(notice(limits: [limit("five_hour"), limit("seven_day", resetsAt: now + 9 * hour)])?.window == "seven_day")
  }

  @Test func extraUsageHoldsNothingBack() throws {
    let covered = limit("quota", observedAt: now - 120_000, extraUsage: true)
    #expect(!covered.isReached(now: now))
    #expect(notice(limits: [covered]) == nil)
    let turn = try stopped(resetsAt: nil)
    #expect(notice(limits: [covered], lastTurn: turn) == nil)
  }

  @Test func theLastTurnsWindowStandsInUntilItResetsOrANewerReadingHasRoom() throws {
    let turn = try stopped(resetsAt: nil)
    #expect(notice(lastTurn: turn)?.account == "me@example.com")
    let reset = try stopped(resetsAt: now - 1)
    #expect(notice(lastTurn: reset) == nil)
    let room = limit("quota", used: 20, state: .ok, observedAt: now - 120_000)
    #expect(notice(limits: [room], lastTurn: turn) != nil)
    #expect(notice(limits: [limit("quota", used: 20, state: .ok)], lastTurn: turn) == nil)
  }

  @Test func onlyAnIdleSessionOfTheUsersOwnShowsOne() {
    let reached = [limit("five_hour")]
    #expect(notice(limits: reached) != nil)
    #expect(notice(status: .running, limits: reached) == nil)
    #expect(notice(status: .running, waitingBackground: true, limits: reached) != nil)
    #expect(notice(origin: .subagent, limits: reached) == nil)
    #expect(notice(origin: .botWork, limits: reached) == nil)
  }

  @Test func anotherModelsPoolSaysNothingAboutAnUnknownModel() {
    let pools = [limit("seven_day_opus", "Weekly · Opus")]
    #expect(notice(limits: pools)?.window == "seven_day_opus")
    #expect(notice(model: nil, limits: pools) == nil)
    #expect(notice(model: nil, limits: [limit("five_hour", "5-hour")])?.window == "five_hour")
  }
}

@Suite struct LimitBackupAccountTests {
  private let opus = model("opus", [("opus", "claude-opus-4-6")])

  private func candidate(
    _ id: String, _ config: [ConfigOption], used: Double? = nil, signIn: String = "signed-in",
    subscription: JSONValue? = nil, officialDisabled: Bool = false
  ) throws -> LimitBackupAccount.Candidate {
    LimitBackupAccount.Candidate(
      agent: try JSONValue.object([
        "id": .string(id), "name": .string(id), "state": "ready", "signIn": .string(signIn), "limits": [],
        "subscription": subscription ?? .null,
      ]).decode(),
      options: AgentOptions(agentId: id, config: config, remembered: [:], observedAt: now),
      limits: used.map { [limit("five_hour", used: $0, state: $0 < 100 ? .ok : .reached)] } ?? [],
      officialDisabled: officialDisabled)
  }

  private func best(
    _ config: [ConfigOption], among candidates: [LimitBackupAccount.Candidate]
  ) -> LimitBackupAccount? {
    LimitBackupAccount.best(for: "claude-code", config: config, summaryModel: nil, among: candidates, now: now)
  }

  @Test func theReadyAccountWithTheMostLeftTakesOver() throws {
    let backup = try best(
      [opus],
      among: [
        candidate("claude-code", [opus], used: 0),
        candidate("claude-code~unread", [opus]),
        candidate("claude-code~a", [opus], used: 60),
        candidate("claude-code~b", [opus], used: 20),
        candidate("claude-code~sonnet", [model("sonnet", [("sonnet", "claude-sonnet-5-6")])], used: 0),
        candidate("codex", [opus], used: 0),
      ])
    #expect(backup?.agentId == "claude-code~b")
    #expect(backup?.remainingPercent == 80)
    #expect(backup?.options == ["model": .string("opus")])
  }

  @Test func anAccountThatCannotRunNowIsLeftOut() throws {
    #expect(try best([opus], among: [candidate("claude-code~a", [opus])]) != nil)
    #expect(try best([opus], among: [candidate("claude-code~a", [opus], used: 100)]) == nil)
    #expect(try best([opus], among: [candidate("claude-code~a", [opus], signIn: "required")]) == nil)
    #expect(try best([opus], among: [candidate("claude-code~a", [opus], officialDisabled: true)]) == nil)
    // #1484: a subscription past its day still runs until the vendor refuses it.
    let past: JSONObject = ["date": ["day": "2020-01-31", "source": "user"], "renews": false]
    let stopped = past.merging(["stopped": ["at": 1_798_000_000_000]]) { $1 }
    #expect(try best([opus], among: [candidate("claude-code~a", [opus], subscription: .object(past))]) != nil)
    #expect(try best([opus], among: [candidate("claude-code~a", [opus], subscription: .object(stopped))]) == nil)
  }

  @Test func aModelKnownOnlyAsTheDefaultHasNoBackup() throws {
    let unnamed = model("default", [("default", nil)])
    #expect(try best([unnamed], among: [candidate("claude-code~a", [unnamed], used: 0)]) == nil)
  }

  @Test func theLongerContextStaysTheOnePicked() throws {
    let both = model("opus", [("opus", "claude-opus-4-6"), ("opus-long", "claude-opus-4-6[1m]")])
    let backup = try best(
      [model("opus[1m]", [("opus[1m]", "claude-opus-4-6[1m]")])], among: [candidate("claude-code~a", [both], used: 0)])
    #expect(backup?.options["model"] == .string("opus-long"))
  }

  @Test func effortNeverGoesUpWhileALowerLevelIsOffered() throws {
    let backup = try best(
      [opus, effort("high", ["low", "high", "xhigh"])],
      among: [candidate("claude-code~a", [opus, effort("xhigh", ["low", "xhigh"])], used: 0)])
    #expect(backup?.options["effort"] == .string("low"))
  }

  @Test func modelIdsMatchAcrossContextEffortAndDate() {
    #expect(canonicalModelId("claude-opus-4-6[1m]/high") == "claude-opus-4-6")
    #expect(canonicalModelId("gpt-5.4-20260301-xhigh") == "gpt-5.4")
    #expect(canonicalModelId("qwen-max") == "qwen-max")
    #expect(canonicalModelId("auto").isEmpty)
  }

  /// Retrying on a host up to 0.2.4 sends the messages a paused queue holds.
  @Test func onlyLaterHostsKeepAPausedQueue() {
    func keeps(_ version: String?) -> Bool {
      HostInfo(id: "h", name: "Mac", kind: .laptop, version: version).keepsPausedQueueOnRetry
    }
    #expect(keeps("0.2.5") && keeps("0.3.0"))
    #expect(!keeps("0.2.4") && !keeps("0.2.5-beta.1") && !keeps("0.0.0") && !keeps(nil))
  }
}
