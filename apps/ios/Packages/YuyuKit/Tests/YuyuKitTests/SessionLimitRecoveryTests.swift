import Foundation
import Testing
@testable import YuyuKit

struct SessionLimitRecoveryTests {
  private let now: Double = 1_700_000_000_000

  private func makeAgent(
    id: String,
    name: String,
    harnessId: String? = nil,
    state: String = "ready",
    signIn: String? = "signed-in",
    disabled: Bool? = nil,
    hidden: Bool? = nil,
    uninstalled: Bool? = nil,
    credentialExpired: Bool? = nil,
    limits: [PlanLimit] = []
  ) throws -> AgentStatus {
    var obj: JSONObject = [
      "id": .string(id),
      "name": .string(name),
      "state": .string(state),
      "limits": .array([]),
    ]
    if let harnessId { obj["harnessId"] = .string(harnessId) }
    if let signIn { obj["signIn"] = .string(signIn) }
    if let disabled { obj["disabled"] = .bool(disabled) }
    if let hidden { obj["hidden"] = .bool(hidden) }
    if let uninstalled { obj["uninstalled"] = .bool(uninstalled) }
    if let credentialExpired { obj["credentialExpired"] = .bool(credentialExpired) }
    var agent: AgentStatus = try JSONValue.object(obj).decode()
    agent.limits = limits
    return agent
  }

  private func makeModelOption(
    id: String = "model",
    value: String,
    choices: [(value: String, name: String, modelId: String?)]
  ) -> ConfigOption {
    ConfigOption(
      id: id,
      name: "Model",
      category: .model,
      type: "select",
      value: .string(value),
      choices: choices.map { ConfigOption.Choice(value: $0.value, name: $0.name, modelId: $0.modelId) }
    )
  }

  private func makeEffortOption(value: String, choices: [String]) -> ConfigOption {
    ConfigOption(
      id: "thought_level",
      name: "Effort",
      category: .thoughtLevel,
      type: "select",
      value: .string(value),
      choices: choices.map { ConfigOption.Choice(value: $0, name: $0) }
    )
  }

  private func makeAgentOptions(
    agentId: String,
    config: [ConfigOption]
  ) throws -> AgentOptions {
    let encoded = try JSONEncoder().encode(config)
    let configJSON = try JSONDecoder().decode(JSONValue.self, from: encoded)
    return try JSONValue.object([
      "agentId": .string(agentId),
      "config": configJSON,
      "remembered": .object([:]),
      "observedAt": .double(now),
    ]).decode()
  }

  @Test func extraUsageAndUntimedQuotaPoolsDriveIsReachedAndNoticeResolution() throws {
    // Extra-usage window at 100% must never be treated as exhausted.
    let extraLimit: PlanLimit = try JSONValue.object([
      "window": "seven_day",
      "label": "Weekly",
      "usedPercent": 100,
      "resetsAt": .double(now + 3_600_000),
      "state": "reached",
      "observedAt": .double(now),
      "extraUsage": true,
    ]).decode()
    #expect(extraLimit.extraUsage == true)
    #expect(extraLimit.isReached(now: now) == false)

    // Untimed quota pool (`resetsAt == nil`, `state == .reached`) IS exhausted.
    let untimedQuota: PlanLimit = try JSONValue.object([
      "window": "quota",
      "label": "Quota pool",
      "usedPercent": 100,
      "resetsAt": .null,
      "state": "reached",
      "observedAt": .double(now),
    ]).decode()
    #expect(untimedQuota.isReached(now: now) == true)

    let resolvedExtra = resolveSessionLimitNotice(
      status: .ready,
      origin: .user,
      config: [],
      summaryModel: "claude-opus-4-6",
      limits: [extraLimit],
      lastTurn: nil,
      accountLabel: "Claude Max",
      agentName: "Claude Code",
      now: now
    )
    #expect(resolvedExtra == nil)

    let resolvedUntimed = resolveSessionLimitNotice(
      status: .ready,
      origin: .user,
      config: [],
      summaryModel: "gemini-3-pro",
      limits: [untimedQuota],
      lastTurn: nil,
      accountLabel: "Work",
      agentName: "Antigravity",
      now: now
    )
    #expect(resolvedUntimed?.source == .live)
    #expect(resolvedUntimed?.window == "quota")
    #expect(resolvedUntimed?.resetsAt == nil)
  }

  @Test func lastTurnLimitFallbackHonorsLiveRecoveryExtraUsageAndWorktreeGone() throws {
    let lastTurn: LastTurn = try JSONValue.object([
      "reason": "limit",
      "endedAt": .double(now - 60_000),
      "error": "Quota pool exhausted",
      "limit": [
        "window": "quota",
        "label": "Usage",
        "account": "me@example.com",
        "resetsAt": .null,
      ],
    ]).decode()

    // Fallback works without live readings or reset time.
    let fallback = resolveSessionLimitNotice(
      status: .ready,
      origin: .user,
      config: [],
      summaryModel: "gemini-3-pro",
      limits: [],
      lastTurn: lastTurn,
      accountLabel: nil,
      agentName: "Antigravity",
      now: now
    )
    #expect(fallback?.source == .lastTurn)
    #expect(fallback?.account == "me@example.com")

    // Active extraUsage for the same window clears the fallback notice.
    let extraCovering = PlanLimit(
      window: "quota", label: "Usage", usedPercent: 100, resetsAt: nil,
      state: .reached, observedAt: now - 120_000, extraUsage: true
    )
    #expect(
      resolveSessionLimitNotice(
        status: .ready,
        origin: .user,
        config: [],
        summaryModel: "gemini-3-pro",
        limits: [extraCovering],
        lastTurn: lastTurn,
        accountLabel: nil,
        agentName: "Antigravity",
        now: now
      ) == nil
    )

    // Strictly newer live reading with non-reached quota clears stale lastTurn.limit.
    let fresherLive = PlanLimit(
      window: "quota", label: "Usage", usedPercent: 20, resetsAt: now + 3_600_000,
      state: .ok, observedAt: now - 10_000
    )
    #expect(
      resolveSessionLimitNotice(
        status: .ready,
        origin: .user,
        config: [],
        summaryModel: "gemini-3-pro",
        limits: [fresherLive],
        lastTurn: lastTurn,
        accountLabel: nil,
        agentName: "Antigravity",
        now: now
      ) == nil
    )

    // Gone worktree suppresses the limit notice.
    let goneWorktree = SessionWorktree(path: "/tmp/wt", branch: "feat", base: "main", baseOid: "", state: "gone")
    #expect(
      resolveSessionLimitNotice(
        status: .ready,
        origin: .user,
        config: [],
        summaryModel: "gemini-3-pro",
        limits: [],
        lastTurn: lastTurn,
        accountLabel: nil,
        agentName: "Antigravity",
        worktree: goneWorktree,
        now: now
      ) == nil
    )
  }

  @Test func transientRateLimitedTurnCannotOfferAgentSwitch() throws {
    let summary: SessionSummary = try JSONValue.object([
      "id": "s1",
      "agentId": "claude-code",
      "projectPath": "/demo",
      "scratch": false,
      "status": "ready",
      "attention": "none",
      "permissionCount": 0,
      "createdAt": 1,
      "updatedAt": 2,
      "origin": "user",
      "missing": false,
      "lastTurn": [
        "reason": "failed",
        "endedAt": 10,
        "rateLimited": true,
        "switchAgentNoticeId": "n-1",
      ],
    ]).decode()
    #expect(summary.lastTurn?.rateLimited == true)
    #expect(summary.canSwitchAgent(after: "n-1") == false)
  }

  @Test func selectsBestSameHarnessSameModelBackupAndCarriesEffort() throws {
    #expect(normalizeCanonicalModelId("claude-opus-4-6[1m]/high") == "claude-opus-4-6")
    #expect(normalizeCanonicalModelId("gpt-5.4-20260301-xhigh") == "gpt-5.4")
    #expect(normalizeCanonicalModelId("qwen-max") == "qwen-max")
    #expect(normalizeCanonicalModelId("default") == "")
    #expect(normalizeCanonicalModelId("auto") == "")

    let sourceConfig = [
      makeModelOption(
        value: "opus[1m]",
        choices: [("opus[1m]", "Opus 4.6", "claude-opus-4-6")]
      ),
      makeEffortOption(value: "high", choices: ["low", "medium", "high"]),
    ]

    let backupAConfig = [
      makeModelOption(value: "opus", choices: [("opus", "Opus 4.6", "claude-opus-4-6")]),
      makeEffortOption(value: "medium", choices: ["low", "medium", "high"]),
    ]
    let backupBConfig = [
      makeModelOption(value: "opus", choices: [("opus", "Opus 4.6", "claude-opus-4-6")]),
      makeEffortOption(value: "low", choices: ["low", "medium"]),
    ]
    let otherHarnessConfig = [
      makeModelOption(value: "opus", choices: [("opus", "Opus 4.6", "claude-opus-4-6")]),
    ]

    let agentA = try makeAgent(
      id: "claude-code~a", name: "Claude A",
      limits: [PlanLimit(window: "five_hour", label: "5-hour", usedPercent: 60, resetsAt: now + 3_600_000, state: .ok, observedAt: now)]
    )
    let agentB = try makeAgent(
      id: "claude-code~b", name: "Claude B",
      limits: [PlanLimit(window: "five_hour", label: "5-hour", usedPercent: 20, resetsAt: now + 3_600_000, state: .ok, observedAt: now)]
    )
    let agentExhausted = try makeAgent(
      id: "claude-code~c", name: "Claude C",
      limits: [PlanLimit(window: "quota", label: "Usage", usedPercent: 100, resetsAt: nil, state: .reached, observedAt: now)]
    )
    let agentCodex = try makeAgent(id: "codex", name: "Codex")

    let selected = selectLimitBackupAccount(
      currentAgentId: "claude-code",
      sourceConfig: sourceConfig,
      summaryModel: nil,
      candidates: [
        LimitBackupCandidate(agent: agentA, options: try makeAgentOptions(agentId: agentA.id, config: backupAConfig), limits: agentA.limits),
        LimitBackupCandidate(agent: agentExhausted, options: try makeAgentOptions(agentId: agentExhausted.id, config: backupAConfig), limits: agentExhausted.limits),
        LimitBackupCandidate(agent: agentCodex, options: try makeAgentOptions(agentId: agentCodex.id, config: otherHarnessConfig), limits: []),
        LimitBackupCandidate(agent: agentB, options: try makeAgentOptions(agentId: agentB.id, config: backupBConfig), limits: agentB.limits),
      ],
      now: now
    )

    // Claude B has 80% left vs Claude A's 40% left; Codex is different harness; Claude C is exhausted.
    #expect(selected?.agentId == "claude-code~b")
    #expect(selected?.remainingPercent == 80)
    #expect(selected?.options["model"] == .string("opus"))
    // Effort "high" carries to nearest supported level "medium" on Claude B.
    #expect(selected?.options["thought_level"] == .string("medium"))

    // Official-disabled candidate is excluded.
    let excluded = selectLimitBackupAccount(
      currentAgentId: "claude-code",
      sourceConfig: sourceConfig,
      summaryModel: nil,
      candidates: [
        LimitBackupCandidate(
          agent: agentB,
          options: try makeAgentOptions(agentId: agentB.id, config: backupBConfig),
          limits: agentB.limits,
          officialDisabled: true
        ),
      ],
      now: now
    )
    #expect(excluded == nil)
  }

  @Test func agentSwitchRetriesImmediatelyOnFailedOrQuotaStoppedTurnsAndStagesOnIdle() throws {
    let limitTurn: LastTurn = try JSONValue.object(["reason": "limit", "endedAt": 10]).decode()
    let endTurn: LastTurn = try JSONValue.object(["reason": "end_turn", "endedAt": 10]).decode()

    #expect(shouldRetryImmediatelyOnAgentSwitch(source: .noticeCard, lastTurn: endTurn, hasRetryableTrailingNotice: false) == true)
    #expect(shouldRetryImmediatelyOnAgentSwitch(source: .limitCard, lastTurn: limitTurn, hasRetryableTrailingNotice: false) == true)
    #expect(shouldRetryImmediatelyOnAgentSwitch(source: .limitCard, lastTurn: endTurn, hasRetryableTrailingNotice: true) == true)
    #expect(shouldRetryImmediatelyOnAgentSwitch(source: .limitCard, lastTurn: endTurn, hasRetryableTrailingNotice: false) == false)
  }
}
