import Foundation
import Testing

@testable import YuyuKit

@Suite struct PlanQuotaTests {
  private let hour = 3_600_000.0
  private let day = 86_400_000.0
  private let now = 1_767_100_000_000.0

  private func limit(
    _ window: String,
    _ label: String,
    usedPercent: Double?,
    resetsIn: Double? = nil,
    state: PlanLimit.State = .ok,
    amount: PlanLimit.Amount? = nil,
    extraUsage: Bool? = nil
  ) -> PlanLimit {
    PlanLimit(
      window: window,
      label: label,
      usedPercent: usedPercent,
      resetsAt: resetsIn.map { now + $0 },
      state: state,
      observedAt: now - 60_000,
      amount: amount,
      extraUsage: extraUsage
    )
  }

  @Test func ringsUsePrimaryGroupAndRankBelowUsedUpWholePlanAccount() {
    let antigravity: [PlanLimit] = [
      limit("seven_day_gemini_models", "Weekly · Gemini Models", usedPercent: 47, resetsIn: 5 * day),
      limit("five_hour_gemini_models", "5-hour · Gemini Models", usedPercent: 61, resetsIn: 2 * hour),
      limit(
        "seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models",
        usedPercent: 100, resetsIn: 4 * day, state: .reached),
      limit(
        "five_hour_claude_and_gpt_models", "5-hour · Claude and GPT models",
        usedPercent: 100, resetsIn: 1 * hour, state: .reached),
    ]
    let claudeCode: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 100, resetsIn: 3 * day, state: .reached)
    ]

    let rings = antigravity.quotaRings(now: now)
    #expect(rings.map(\.limit.window) == ["seven_day_gemini_models", "five_hour_gemini_models"])
    #expect(rings.map(\.percent) == [47, 61])

    let agGroups = antigravity.quotaGroups(now: now)
    let ccGroups = claudeCode.quotaGroups(now: now)
    #expect(agGroups.primaryQuotaGroup?.kind == .models("Gemini"))

    let cards = [
      QuotaSort.Card(
        key: "antigravity", name: "Antigravity", tier: "", windows: agGroups.sortWindows, emptyRank: 2),
      QuotaSort.Card(
        key: "claude", name: "Claude Code", tier: "", windows: ccGroups.sortWindows, emptyRank: 2),
    ]
    #expect(QuotaSort.risk.order(cards, saved: [], now: now) == ["claude", "antigravity"])
    // Reset sort also uses the primary group (Gemini resets in 2h, not Claude and GPT's 1h).
    let soonestOther = QuotaSort.Card(
      key: "other",
      name: "Other",
      tier: "",
      windows: [QuotaWindow(limit("five_hour", "5-hour", usedPercent: 20, resetsIn: 1.5 * hour), now: now)],
      emptyRank: 2
    )
    #expect(QuotaSort.reset.order([cards[0], soonestOther], saved: [], now: now) == ["other", "antigravity"])
  }

  @Test func wholePlanWithReachedOpusShowsWholePlanRings() {
    let limits: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 60, resetsIn: 5 * day),
      limit("five_hour", "5-hour", usedPercent: 20, resetsIn: 3 * hour),
      limit("seven_day_opus", "Weekly · Opus", usedPercent: 100, resetsIn: 5 * day, state: .reached),
    ]
    let rings = limits.quotaRings(now: now)
    #expect(rings.map(\.limit.window) == ["seven_day", "five_hour"])
    #expect(rings.map(\.percent) == [60, 20])
    #expect(limits.quotaGroups(now: now).primaryQuotaGroup?.kind == .plan)
  }

  @Test func ringsFollowFirstReportedGroupRatherThanHardcodingGemini() {
    let limits: [PlanLimit] = [
      limit("seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", usedPercent: 80, resetsIn: 5 * day),
      limit("five_hour_claude_and_gpt_models", "5-hour · Claude and GPT models", usedPercent: 90, resetsIn: 3 * hour),
      limit("seven_day_gemini_models", "Weekly · Gemini Models", usedPercent: 15, resetsIn: 5 * day),
      limit("five_hour_gemini_models", "5-hour · Gemini Models", usedPercent: 10, resetsIn: 2 * hour),
    ]
    let groups = limits.quotaGroups(now: now)
    #expect(groups.first?.kind == .models("Claude and GPT"))
    let rings = limits.quotaRings(now: now)
    #expect(rings.map(\.limit.window) == ["seven_day_claude_and_gpt_models", "five_hour_claude_and_gpt_models"])
    #expect(rings.map(\.percent) == [80, 90])
  }

  @Test func extraUsageOnlyAmountOnlyAndSingleGroupKeepExistingBehavior() {
    let extraOnly: [PlanLimit] = [
      limit(
        "overage", "Extra usage", usedPercent: 50, resetsIn: 10 * day,
        amount: PlanLimit.Amount(used: 25, total: 50, unit: "USD"))
    ]
    #expect(extraOnly.quotaRings(now: now).isEmpty)
    let extraGroups = extraOnly.quotaGroups(now: now)
    #expect(extraGroups.primaryQuotaGroup == nil)
    #expect(extraGroups.sortWindows.count == 1)

    let amountOnly: [PlanLimit] = [
      limit(
        "monthly", "Monthly", usedPercent: 40, resetsIn: 10 * day,
        amount: PlanLimit.Amount(used: 20, total: 50, unit: "USD"))
    ]
    #expect(amountOnly.quotaRings(now: now).isEmpty)
    let amountGroups = amountOnly.quotaGroups(now: now)
    #expect(amountGroups.primaryQuotaGroup == nil)
    #expect(amountGroups.sortWindows.count == 1)

    let singleGroup: [PlanLimit] = [
      limit("five_hour", "5-hour", usedPercent: 30, resetsIn: 3 * hour),
      limit("seven_day", "Weekly", usedPercent: 55, resetsIn: 5 * day),
    ]
    let singleRings = singleGroup.quotaRings(now: now)
    #expect(singleRings.map(\.limit.window) == ["seven_day", "five_hour"])
    #expect(singleRings.map(\.percent) == [55, 30])
  }

  @Test func nextSummaryResetPicksEarliestFutureResetAmongRelevantWindows() {
    // Three used-up windows (17h, 4d, 2h) plus an unreached window (1h), an expired one, and one without a reset.
    let usedWindows = [
      limit("seven_day_a", "Weekly · A", usedPercent: 100, resetsIn: 17 * hour, state: .reached),
      limit("seven_day_b", "Weekly · B", usedPercent: 100, resetsIn: 4 * day, state: .reached),
      limit("five_hour_c", "5-hour · C", usedPercent: 100, resetsIn: 2 * hour, state: .reached),
      limit("five_hour_d", "5-hour · D", usedPercent: 61, resetsIn: 1 * hour, state: .ok),
      limit("five_hour_expired", "5-hour · Expired", usedPercent: 100, resetsIn: -1 * hour, state: .reached),
      limit("seven_day_untimed", "Weekly · Untimed", usedPercent: 100, resetsIn: nil, state: .reached),
    ].map { QuotaWindow($0, now: now) }
    #expect(usedWindows.nextSummaryReset(now: now) == now + 2 * hour)

    // When reached windows are untimed or already expired, do not fall back to an unreached window's reset.
    var expiredReached = QuotaWindow(
      limit("five_hour_expired", "5-hour · Expired", usedPercent: 100, resetsIn: -1 * hour, state: .reached),
      now: now)
    expiredReached.reached = true
    let untimedReached = [
      QuotaWindow(limit("seven_day_untimed", "Weekly · Untimed", usedPercent: 100, resetsIn: nil, state: .reached), now: now),
      expiredReached,
      QuotaWindow(limit("five_hour_ok", "5-hour · Ok", usedPercent: 40, resetsIn: 1 * hour, state: .ok), now: now),
    ]
    #expect(untimedReached.nextSummaryReset(now: now) == nil)

    // With no reached windows, pick the earliest future reset among windows projected to run out early.
    let earlyWindows = [
      // 7-day window: 4d elapsed (57%), 80% used -> projected 140%, runs out early; resets in 3d.
      limit("seven_day", "Weekly", usedPercent: 80, resetsIn: 3 * day, state: .ok),
      // 5-hour window: 2h elapsed (40%), 80% used -> projected 200%, runs out early; resets in 3h.
      limit("five_hour", "5-hour", usedPercent: 80, resetsIn: 3 * hour, state: .ok),
      // 5-hour window: 4h elapsed (80%), 10% used -> not running out early; resets in 1h.
      limit("five_hour_calm", "5-hour · Calm", usedPercent: 10, resetsIn: 1 * hour, state: .ok),
    ].map { QuotaWindow($0, now: now) }
    #expect(earlyWindows[0].runsOutAt != nil)
    #expect(earlyWindows[1].runsOutAt != nil)
    #expect(earlyWindows[2].runsOutAt == nil)
    #expect(earlyWindows.nextSummaryReset(now: now) == now + 3 * hour)
  }

  @Test func leadTightestUsesPrimaryGroupAndMatchesSharedCases() {
    // 1. Gemini 47%/61% + Claude and GPT 100%/100% (one without reset) -> Gemini 61%, not reached.
    let antigravity: [PlanLimit] = [
      limit("seven_day_gemini_models", "Weekly · Gemini Models", usedPercent: 47, resetsIn: 5 * day),
      limit("five_hour_gemini_models", "5-hour · Gemini Models", usedPercent: 61, resetsIn: 2 * hour),
      limit("seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", usedPercent: 100, resetsIn: nil, state: .reached),
      limit("five_hour_claude_and_gpt_models", "5-hour · Claude and GPT models", usedPercent: 100, resetsIn: 1 * hour, state: .reached),
    ]
    let agLead = antigravity.leadTightest(now: now)
    #expect(agLead?.limit.window == "five_hour_gemini_models")
    #expect(agLead?.percent == 61)
    #expect(agLead?.reached == false)

    // 2. Whole plan 60%/20% + Opus 100% -> whole plan 60%, not reached.
    let wholePlusOpus: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 60, resetsIn: 5 * day),
      limit("five_hour", "5-hour", usedPercent: 20, resetsIn: 3 * hour),
      limit("seven_day_opus", "Weekly · Opus", usedPercent: 100, resetsIn: 4 * day, state: .reached),
    ]
    let opusLead = wholePlusOpus.leadTightest(now: now)
    #expect(opusLead?.limit.window == "seven_day")
    #expect(opusLead?.percent == 60)
    #expect(opusLead?.reached == false)

    // 3. Single group used up -> 100%, reached.
    let singleUsed: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 100, resetsIn: 3 * day, state: .reached),
      limit("five_hour", "5-hour", usedPercent: 45, resetsIn: 2 * hour),
    ]
    let singleUsedLead = singleUsed.leadTightest(now: now)
    #expect(singleUsedLead?.limit.window == "seven_day")
    #expect(singleUsedLead?.percent == 100)
    #expect(singleUsedLead?.reached == true)
    #expect(singleUsedLead == singleUsed.tightest(now: now))

    // 4. Extra usage only -> falls back to tightest.
    let extraOnly: [PlanLimit] = [
      limit("overage", "Extra usage", usedPercent: 100, resetsIn: 10 * day, state: .reached)
    ]
    let extraLead = extraOnly.leadTightest(now: now)
    #expect(extraLead?.limit.window == "overage")
    #expect(extraLead?.percent == 100)
    #expect(extraLead?.reached == true)

    // 5. First group used up without reset time -> 100%, reached.
    let firstUsed: [PlanLimit] = [
      limit("seven_day_gemini_models", "Weekly · Gemini Models", usedPercent: 100, resetsIn: nil, state: .reached),
      limit("five_hour_gemini_models", "5-hour · Gemini Models", usedPercent: 40, resetsIn: 2 * hour),
      limit("seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", usedPercent: 20, resetsIn: 4 * day),
    ]
    let firstLead = firstUsed.leadTightest(now: now)
    #expect(firstLead?.limit.window == "seven_day_gemini_models")
    #expect(firstLead?.percent == 100)
    #expect(firstLead?.reached == true)

    // 6. Whole plan ignores used-up extra usage; extraUsage flag clears reached; stale resets to 0%.
    let withOverage: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 50, resetsIn: 5 * day),
      limit("overage", "Extra usage", usedPercent: 100, resetsIn: 10 * day, state: .reached),
    ]
    #expect(withOverage.leadTightest(now: now)?.limit.window == "seven_day")
    #expect(withOverage.leadTightest(now: now)?.reached == false)

    let covered: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 100, resetsIn: 5 * day, state: .reached, extraUsage: true),
      limit("five_hour", "5-hour", usedPercent: 40, resetsIn: 2 * hour),
    ]
    #expect(covered.leadTightest(now: now)?.limit.window == "seven_day")
    #expect(covered.leadTightest(now: now)?.reached == false)

    let stale: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 100, resetsIn: -1, state: .reached),
      limit("five_hour", "5-hour", usedPercent: 35, resetsIn: 2 * hour),
    ]
    #expect(stale.leadTightest(now: now)?.limit.window == "five_hour")
    #expect(stale.leadTightest(now: now)?.percent == 35)
    #expect(stale.leadTightest(now: now)?.reached == false)

    // 7. Single-group account matches tightest exactly; amount-only falls back.
    let singleCalm: [PlanLimit] = [
      limit("seven_day", "Weekly", usedPercent: 55, resetsIn: 5 * day),
      limit("five_hour", "5-hour", usedPercent: 30, resetsIn: 2 * hour),
    ]
    #expect(singleCalm.leadTightest(now: now) == singleCalm.tightest(now: now))

    let amountOnly: [PlanLimit] = [
      limit("monthly", "Monthly", usedPercent: 40, resetsIn: 10 * day, amount: PlanLimit.Amount(used: 20, total: 50, unit: "USD"))
    ]
    #expect(amountOnly.leadTightest(now: now) == amountOnly.tightest(now: now))
  }

  @Test func leadTightestSeparatesSuffixScopedSparkPools() {
    let wholePlusSpark: [PlanLimit] = [
      limit("five_hour", "5-hour", usedPercent: 10, resetsIn: 3 * hour),
      limit("seven_day", "Weekly", usedPercent: 50, resetsIn: 5 * day),
      limit("gpt_5_3_codex_spark_five_hour", "5-hour · GPT-5.3-Codex-Spark", usedPercent: 100, resetsIn: 2 * hour, state: .reached),
    ]
    let wholeLead = wholePlusSpark.leadTightest(now: now)
    #expect(wholeLead?.limit.window == "seven_day")
    #expect(wholeLead?.percent == 50)
    #expect(wholeLead?.reached == false)

    let sparkOnly: [PlanLimit] = [
      limit("gpt_5_3_codex_spark_five_hour", "5-hour · GPT-5.3-Codex-Spark", usedPercent: 100, resetsIn: 2 * hour, state: .reached),
      limit("gpt_5_3_codex_spark_seven_day", "Weekly · GPT-5.3-Codex-Spark", usedPercent: 40, resetsIn: 5 * day),
    ]
    let sparkLead = sparkOnly.leadTightest(now: now)
    #expect(sparkLead?.limit.window == "gpt_5_3_codex_spark_five_hour")
    #expect(sparkLead?.percent == 100)
    #expect(sparkLead?.reached == true)

    let wholePlusUntimedSpark: [PlanLimit] = [
      limit("five_hour", "5-hour", usedPercent: 10, resetsIn: 3 * hour),
      limit("seven_day", "Weekly", usedPercent: 50, resetsIn: 5 * day),
      limit("gpt_5_3_codex_spark_usage", "Usage · GPT-5.3-Codex-Spark", usedPercent: 100, resetsIn: 2 * hour, state: .reached),
    ]
    let untimedLead = wholePlusUntimedSpark.leadTightest(now: now)
    #expect(untimedLead?.limit.window == "seven_day")
    #expect(untimedLead?.percent == 50)
    #expect(untimedLead?.reached == false)
  }

  private func agentStatus(id: String, name: String, email: String, limits: [PlanLimit]) throws -> AgentStatus {
    let encodedLimits = try JSONEncoder().encode(limits)
    let limitObjects = try JSONSerialization.jsonObject(with: encodedLimits)
    let payload: [String: Any] = [
      "id": id,
      "name": name,
      "state": "ready",
      "account": [
        "kind": "account",
        "label": name,
        "email": email,
      ],
      "limits": limitObjects,
    ]
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder().decode(AgentStatus.self, from: data)
  }

  @Test func usageSnapshotOrdersAccountsByPrimaryGroup() throws {
    let antigravity = try agentStatus(
      id: "antigravity",
      name: "Antigravity",
      email: "ag@example.com",
      limits: [
        limit("seven_day_gemini_models", "Weekly · Gemini Models", usedPercent: 47, resetsIn: 5 * day),
        limit("five_hour_gemini_models", "5-hour · Gemini Models", usedPercent: 61, resetsIn: 2 * hour),
        limit("seven_day_claude_and_gpt_models", "Weekly · Claude and GPT models", usedPercent: 100, resetsIn: nil, state: .reached),
        limit("five_hour_claude_and_gpt_models", "5-hour · Claude and GPT models", usedPercent: 100, resetsIn: 1 * hour, state: .reached),
      ]
    )
    let codex = try agentStatus(
      id: "codex",
      name: "Codex",
      email: "codex@example.com",
      limits: [
        limit("seven_day", "Weekly", usedPercent: 80, resetsIn: 5 * day)
      ]
    )
    let snapshot = UsageSnapshot(hosts: [(id: "h1", agents: [antigravity, codex])], previous: nil, now: now)
    #expect(snapshot.accounts.map(\.agentId) == ["codex", "antigravity"])
  }
}
