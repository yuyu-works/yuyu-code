import Foundation

/// Source that established a session's exhausted plan-limit card.
public enum SessionLimitNoticeSource: Equatable, Sendable {
  case live
  case lastTurn
}

/// Resolved exhausted plan-limit card for a session, mirroring Desktop
/// `resolveLimitReachedNotice` (`src/shared/limit-reached-notice.ts`) and HarmonyOS
/// `resolveSessionLimitNotice` (`SessionLimitRecovery.ts`).
public struct ResolvedSessionLimitNotice: Equatable, Sendable {
  public var source: SessionLimitNoticeSource
  public var window: String
  public var label: String
  public var account: String
  public var resetsAt: Double?

  public init(
    source: SessionLimitNoticeSource,
    window: String,
    label: String,
    account: String,
    resetsAt: Double?
  ) {
    self.source = source
    self.window = window
    self.label = label
    self.account = account
    self.resetsAt = resetsAt
  }
}

/// Resolves the exhausted plan window holding back a session's active model.
///
/// Prefers live `PlanLimit` readings (ignoring `extraUsage == true` and supporting untimed
/// `state == .reached` quota pools without `resetsAt`), then falls back to `lastTurn.limit`
/// unless cleared by an active extra-usage window or a strictly newer live reading for the model.
public func resolveSessionLimitNotice(
  status: SessionStatus,
  waitingBackground: Bool = false,
  origin: SessionOrigin,
  config: [ConfigOption],
  summaryModel: String?,
  limits: [PlanLimit],
  lastTurn: LastTurn?,
  accountLabel: String?,
  agentName: String,
  hasPendingSwitch: Bool = false,
  hasEffectiveProvider: Bool = false,
  archived: Bool = false,
  heldOutside: Bool = false,
  worktree: SessionWorktree? = nil,
  now: Double
) -> ResolvedSessionLimitNotice? {
  guard !hasPendingSwitch, !hasEffectiveProvider, !archived, !heldOutside else { return nil }
  guard origin != .subagent, origin != .botWork else { return nil }
  guard worktree?.state != "gone", worktree?.isUnreadable != true else { return nil }
  let idle = status == .ready || status == .closed || (status == .running && waitingBackground)
  guard idle else { return nil }

  let modelOption =
    config.first { $0.category == .model && !$0.isBoolean }
    ?? ConfigOption.modelOption(nil, value: summaryModel)
  let modelLiveLimits = limits.holding(modelOption)

  let liveReached = modelLiveLimits
    .filter { $0.isReached(now: now) }
    .max { ($0.resetsAt ?? .infinity) < ($1.resetsAt ?? .infinity) }

  let resolvedAccount = firstNonEmpty(accountLabel, agentName)
  if let liveReached {
    return ResolvedSessionLimitNotice(
      source: .live,
      window: liveReached.window,
      label: liveReached.label,
      account: resolvedAccount,
      resetsAt: liveReached.resetsAt.flatMap { $0.isFinite && $0 > now ? $0 : nil }
    )
  }

  guard let lastTurn, lastTurn.reason == .limit, lastTurn.rateLimited != true,
    let turnLimit = lastTurn.limit
  else { return nil }

  if let resetsAt = turnLimit.resetsAt, !resetsAt.isFinite || resetsAt <= now {
    return nil
  }

  let synthetic = PlanLimit(
    window: turnLimit.window,
    label: turnLimit.label,
    usedPercent: 100,
    resetsAt: turnLimit.resetsAt,
    state: .reached,
    observedAt: lastTurn.endedAt
  )
  guard [synthetic].holding(modelOption).isEmpty == false else { return nil }

  let coveredByExtraUsage = limits.contains { limit in
    limit.window == turnLimit.window && limit.extraUsage == true
      && (limit.resetsAt == nil || (limit.resetsAt?.isFinite == true && (limit.resetsAt ?? 0) > now))
  }
  if coveredByExtraUsage { return nil }

  if let latestObservedAt = modelLiveLimits.map(\.observedAt).max(), latestObservedAt > lastTurn.endedAt {
    return nil
  }

  return ResolvedSessionLimitNotice(
    source: .lastTurn,
    window: turnLimit.window,
    label: turnLimit.label,
    account: firstNonEmpty(accountLabel, turnLimit.account, agentName),
    resetsAt: turnLimit.resetsAt.flatMap { $0.isFinite && $0 > now ? $0 : nil }
  )
}

/// Candidate account evaluated by `selectLimitBackupAccount`.
public struct LimitBackupCandidate: Sendable {
  public var agent: AgentStatus
  public var options: AgentOptions?
  public var limits: [PlanLimit]
  public var officialDisabled: Bool

  public init(
    agent: AgentStatus,
    options: AgentOptions? = nil,
    limits: [PlanLimit] = [],
    officialDisabled: Bool = false
  ) {
    self.agent = agent
    self.options = options
    self.limits = limits
    self.officialDisabled = officialDisabled
  }
}

/// Same-harness, same-model ready backup account suggested for one-tap retry when a quota is exhausted.
public struct SelectedLimitBackupAccount: Equatable, Sendable {
  public var agentId: String
  public var name: String
  public var canonicalModelId: String
  public var modelValue: String
  public var modelName: String
  public var remainingPercent: Int?
  public var options: [String: ConfigValue]

  public init(
    agentId: String,
    name: String,
    canonicalModelId: String,
    modelValue: String,
    modelName: String,
    remainingPercent: Int?,
    options: [String: ConfigValue]
  ) {
    self.agentId = agentId
    self.name = name
    self.canonicalModelId = canonicalModelId
    self.modelValue = modelValue
    self.modelName = modelName
    self.remainingPercent = remainingPercent
    self.options = options
  }
}

private let opaqueModelAliases: Set<String> = ["default", "auto"]
private let effortLevelOrder = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]

/// Normalizes a model identifier for strict same-harness cross-account comparison:
/// lower-cased, without trailing context tags (`[1m]`), slash/hyphen effort suffixes
/// (`/high`, `-xhigh`), or snapshot date suffixes (`-20260301`, `-2026-03-01`).
/// Preserves `-max` (so tiers like `qwen-max` never collapse) and rejects opaque aliases (`default`, `auto`).
public func normalizeCanonicalModelId(_ raw: String?) -> String {
  guard let raw else { return "" }
  var model = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if model.isEmpty || opaqueModelAliases.contains(model) { return "" }

  let patterns = [
    #"\[[^\]]*\]$"#,
    #"/(?:minimal|low|medium|high|xhigh|extra-high|max|none)$"#,
    #"-(?:minimal|low|medium|high|xhigh|extra-high)$"#,
    #"-(?:\d{8}|\d{4}-\d{2}-\d{2})$"#,
  ]
  for _ in 0..<4 {
    let before = model
    for pattern in patterns {
      model = model.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if model == before { break }
  }
  if model.isEmpty || opaqueModelAliases.contains(model) { return "" }
  return model
}

/// Selects the best ready backup account on the **same harness** supporting the **same canonical
/// model ID** whose plan-limit windows for that model are not currently exhausted.
/// Mirrors Desktop `selectLimitBackupAccount` (`src/shared/limit-account-fallback.ts`).
public func selectLimitBackupAccount(
  currentAgentId: String,
  currentHarnessId: String? = nil,
  sourceConfig: [ConfigOption],
  summaryModel: String?,
  candidates: [LimitBackupCandidate],
  now: Double
) -> SelectedLimitBackupAccount? {
  guard let source = resolveSourceModelIdentity(config: sourceConfig, summaryModel: summaryModel) else {
    return nil
  }
  let sourceHarness = harnessId(of: currentAgentId, explicit: currentHarnessId)
  var eligible: [(selected: SelectedLimitBackupAccount, order: Int)] = []

  for (order, candidate) in candidates.enumerated() {
    let agent = candidate.agent
    if agent.id == currentAgentId { continue }
    if harnessId(of: agent.id, explicit: agent.harnessId) != sourceHarness { continue }
    guard isBackupCandidateReady(agent, officialDisabled: candidate.officialDisabled) else { continue }

    let targetModelConfig = candidate.options?.config.first { $0.category == .model && !$0.isBoolean }
    guard let matched = findMatchingModelChoice(in: targetModelConfig, source: source) else { continue }

    let targetModelForLimits = ConfigOption.modelOption(targetModelConfig, value: matched.value)
    let relevantLimits = candidate.limits.holding(targetModelForLimits).filter { limit in
      limit.resetsAt == nil || (limit.resetsAt?.isFinite == true && (limit.resetsAt ?? 0) > now)
    }
    if relevantLimits.contains(where: { $0.isReached(now: now) }) { continue }

    var maxUsed: Double?
    for limit in relevantLimits where limit.extraUsage != true {
      guard let used = limit.usedPercent, used.isFinite else { continue }
      if maxUsed == nil || used > maxUsed! { maxUsed = used }
    }
    let remainingPercent = maxUsed.map { max(0, min(100, Int((100 - $0).rounded()))) }

    let options = buildBackupSwitchOptions(
      sourceConfig: sourceConfig,
      candidateOptions: candidate.options,
      matched: matched
    )
    eligible.append((
      SelectedLimitBackupAccount(
        agentId: agent.id,
        name: agent.name,
        canonicalModelId: source.canonicalId,
        modelValue: matched.value,
        modelName: matched.name,
        remainingPercent: remainingPercent,
        options: options
      ),
      order
    ))
  }

  guard !eligible.isEmpty else { return nil }
  eligible.sort { lhs, rhs in
    let remA = lhs.selected.remainingPercent ?? -1
    let remB = rhs.selected.remainingPercent ?? -1
    if remB != remA { return remA > remB }
    return lhs.order < rhs.order
  }
  return eligible[0].selected
}

/// Source surface from which the user tapped `Switch agent`.
public enum SwitchAgentTriggerSurface: Equatable, Sendable {
  case noticeCard
  case limitCard
}

/// True when choosing an alternative agent should immediately re-run the failed or quota-stopped
/// turn via `sessions.retry` with `switchAgent`, rather than staging a switch for the next message.
public func shouldRetryImmediatelyOnAgentSwitch(
  source: SwitchAgentTriggerSurface,
  lastTurn: LastTurn?,
  hasRetryableTrailingNotice: Bool
) -> Bool {
  if source == .noticeCard { return true }
  if hasRetryableTrailingNotice { return true }
  if let lastTurn, lastTurn.reason == .limit, lastTurn.rateLimited != true { return true }
  return false
}

// MARK: - Helpers

private struct SourceModelIdentity {
  let rawValue: String
  let resolvedModelId: String
  let canonicalId: String
  let displayName: String
}

private struct MatchedModelChoice {
  let optionId: String
  let value: String
  let name: String
}

private func firstNonEmpty(_ values: String?...) -> String {
  for value in values {
    if let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
      return trimmed
    }
  }
  return ""
}

private func harnessId(of agentId: String, explicit: String?) -> String {
  if let explicit, !explicit.isEmpty { return explicit }
  if let tilde = agentId.firstIndex(of: "~") {
    return String(agentId[..<tilde])
  }
  return agentId
}

private func isBackupCandidateReady(_ agent: AgentStatus, officialDisabled: Bool) -> Bool {
  guard !officialDisabled else { return false }
  guard agent.isListed, agent.canStart, agent.hidden != true, agent.uninstalled != true,
    agent.cli?.installed?.problem?.kind != "too-old"
  else { return false }
  guard agent.state == "ready" || agent.state == "available" else { return false }
  guard agent.signIn != "required", agent.credentialExpired != true else { return false }
  return true
}

private func resolveSourceModelIdentity(
  config: [ConfigOption],
  summaryModel: String?
) -> SourceModelIdentity? {
  let modelOption = config.first { $0.category == .model && !$0.isBoolean }
  let configValue = modelOption?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let fallbackValue = summaryModel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let rawValue = configValue.isEmpty ? fallbackValue : configValue
  guard !rawValue.isEmpty else { return nil }

  let choices = modelOption?.choices ?? []
  let rawLower = rawValue.lowercased()
  let matched =
    choices.first { $0.value == rawValue }
    ?? choices.first { $0.modelId == rawValue }
    ?? choices.first {
      $0.value.lowercased() == rawLower || $0.modelId?.lowercased() == rawLower
    }

  let resolvedModelId = (matched?.modelId ?? rawValue).trimmingCharacters(in: .whitespacesAndNewlines)
  let canonicalFromResolved = normalizeCanonicalModelId(resolvedModelId)
  let canonicalId = canonicalFromResolved.isEmpty ? normalizeCanonicalModelId(rawValue) : canonicalFromResolved
  guard !canonicalId.isEmpty else { return nil }

  let displayName = matched?.name.trimmingCharacters(in: .whitespacesAndNewlines)
  return SourceModelIdentity(
    rawValue: rawValue,
    resolvedModelId: resolvedModelId,
    canonicalId: canonicalId,
    displayName: (displayName?.isEmpty == false ? displayName! : resolvedModelId)
  )
}

private func findMatchingModelChoice(
  in targetModelOption: ConfigOption?,
  source: SourceModelIdentity
) -> MatchedModelChoice? {
  guard let targetModelOption, targetModelOption.category == .model, !targetModelOption.isBoolean else {
    return nil
  }
  let choices = targetModelOption.choices ?? []
  if choices.isEmpty {
    let raw = targetModelOption.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !raw.isEmpty, normalizeCanonicalModelId(raw) == source.canonicalId else { return nil }
    return MatchedModelChoice(optionId: targetModelOption.id, value: raw, name: raw)
  }

  let matches = choices.filter { choice in
    let fromModelId = normalizeCanonicalModelId(choice.modelId)
    if !fromModelId.isEmpty { return fromModelId == source.canonicalId }
    return normalizeCanonicalModelId(choice.value) == source.canonicalId
  }
  guard !matches.isEmpty else { return nil }

  let sourceRawLower = source.rawValue.lowercased()
  let sourceModelLower = source.resolvedModelId.lowercased()
  let isAlias: (ConfigOption.Choice) -> Bool = { choice in
    opaqueModelAliases.contains(choice.value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }

  let picked =
    matches.first { !isAlias($0) && $0.value.lowercased() == sourceRawLower }
    ?? matches.first { !isAlias($0) && $0.value.lowercased() == sourceModelLower }
    ?? matches.first { !isAlias($0) }
    ?? matches[0]
  return MatchedModelChoice(optionId: targetModelOption.id, value: picked.value, name: picked.name)
}

private func buildBackupSwitchOptions(
  sourceConfig: [ConfigOption],
  candidateOptions: AgentOptions?,
  matched: MatchedModelChoice
) -> [String: ConfigValue] {
  var out: [String: ConfigValue] = [matched.optionId: .string(matched.value)]
  guard let candidateOptions else { return out }

  if let sourceEffort = sourceConfig.first(where: { $0.category == .thoughtLevel && !$0.isBoolean }),
    let sourceValue = sourceEffort.stringValue,
    let targetEffort = candidateOptions.effortOption(for: matched.value)
  {
    let targetChoices = targetEffort.choices?.map(\.value) ?? []
    if targetChoices.contains(sourceValue) {
      out[targetEffort.id] = .string(sourceValue)
    } else if let carried = carryEffortLevel(from: sourceValue, choices: targetChoices) {
      out[targetEffort.id] = .string(carried)
    }
  }

  if let sourceMode = sourceConfig.first(where: { $0.category == .mode && !$0.isBoolean }),
    let sourceValue = sourceMode.stringValue,
    let targetMode = candidateOptions.config.first(where: { $0.category == .mode && !$0.isBoolean }),
    targetMode.choices?.contains(where: { $0.value == sourceValue }) == true
  {
    out[targetMode.id] = .string(sourceValue)
  }

  return out
}

private func carryEffortLevel(from source: String, choices: [String]) -> String? {
  guard let srcIndex = effortLevelOrder.firstIndex(of: source.lowercased()) else { return nil }
  var best: (value: String, distance: Int)?
  for choice in choices {
    guard let idx = effortLevelOrder.firstIndex(of: choice.lowercased()) else { continue }
    let dist = abs(idx - srcIndex)
    if best == nil || dist < best!.distance {
      best = (choice, dist)
    }
  }
  return best?.value
}
