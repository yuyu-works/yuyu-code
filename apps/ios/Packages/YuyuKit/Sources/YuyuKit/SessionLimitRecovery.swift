import Foundation

/// The used-up plan window that holds back a session, as the card over its composer shows it.
public struct SessionLimitNotice: Equatable, Sendable {
  public var window: String
  public var label: String
  public var account: String
  /// When the window starts again, in ms; nil when that is not known.
  public var resetsAt: Double?

  /// The window to show, by the desktop's rules (`src/shared/limit-reached-notice.ts`): of the live
  /// readings used up, the one that resets last. Without one, the window the last turn stopped on,
  /// unless it has reset, extra usage covers it or a newer reading for the model has room.
  public static func resolve(
    status: SessionStatus, waitingBackground: Bool = false, origin: SessionOrigin, model: ConfigOption?,
    limits: [PlanLimit], lastTurn: LastTurn?, accountLabel: String?, agentName: String, now: Double
  ) -> SessionLimitNotice? {
    guard origin != .subagent, origin != .botWork,
      status == .ready || status == .closed || (status == .running && waitingBackground)
    else { return nil }

    let knowsModel = model?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    func holding(_ limits: [PlanLimit]) -> [PlanLimit] {
      if knowsModel { return limits.holding(model) }
      // A window that counts only some models says nothing about a session whose model is unknown.
      return limits.filter { $0.matchingScope == nil && ($0.models ?? []).isEmpty }
    }

    let current = holding(limits)
    let reached = current.filter { $0.isReached(now: now) }
    if let live = reached.max(by: { ($0.resetsAt ?? .infinity) < ($1.resetsAt ?? .infinity) }) {
      return SessionLimitNotice(
        window: live.window, label: live.label, account: firstNamed([accountLabel, agentName]), resetsAt: live.resetsAt)
    }

    guard let lastTurn, lastTurn.reason == .limit, let stopped = lastTurn.limit else { return nil }
    let window = PlanLimit(
      window: stopped.window, label: stopped.label, usedPercent: 100, resetsAt: stopped.resetsAt, state: .reached,
      observedAt: lastTurn.endedAt)
    guard window.isReached(now: now), !holding([window]).isEmpty,
      !limits.contains(where: { $0.window == window.window && $0.extraUsage == true && !$0.isStale(now: now) }),
      !current.contains(where: { $0.observedAt > lastTurn.endedAt })
    else { return nil }
    return SessionLimitNotice(
      window: window.window, label: window.label, account: firstNamed([accountLabel, stopped.account, agentName]),
      resetsAt: window.resetsAt)
  }

  private static func firstNamed(_ names: [String?]) -> String {
    names.lazy.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty } ?? ""
  }
}

/// An account of the session's harness that can run the same model now, so a turn the plan limit
/// stopped can go on there with one tap.
public struct LimitBackupAccount: Equatable, Sendable {
  public struct Candidate: Sendable {
    public var agent: AgentStatus
    public var options: AgentOptions?
    public var limits: [PlanLimit]
    public var officialDisabled: Bool

    public init(agent: AgentStatus, options: AgentOptions?, limits: [PlanLimit], officialDisabled: Bool = false) {
      self.agent = agent
      self.options = options
      self.limits = limits
      self.officialDisabled = officialDisabled
    }
  }

  public var agentId: String
  public var name: String
  /// What its fullest window for the model has left, in percent; nil when that is not known.
  public var remainingPercent: Int?
  /// The model to start with, and the session's effort and mode where the account has them.
  public var options: [String: ConfigValue]

  /// The ready account with the most left, by the desktop's rules
  /// (`src/shared/limit-account-fallback.ts`). It has to list the very same model, so a session on
  /// one known only as "default" or "auto" gets no suggestion.
  public static func best(
    for agentId: String, config: [ConfigOption], summaryModel: String?, among candidates: [Candidate], now: Double
  ) -> LimitBackupAccount? {
    let harness = AgentProviderRouting.harnessId(of: agentId)
    guard let source = SourceModel(config: config, summaryModel: summaryModel) else { return nil }
    var best: LimitBackupAccount?
    for candidate in candidates {
      let agent = candidate.agent
      guard agent.id != agentId, AgentProviderRouting.harnessId(of: agent.id) == harness,
        agent.botWorkRetryProvider(custom: nil, officialDisabled: candidate.officialDisabled) != nil,
        let option = candidate.options?.config.first(where: { $0.category == .model && !$0.isBoolean }),
        let model = source.value(in: option)
      else { continue }
      let limits = candidate.limits.holding(ConfigOption.modelOption(option, value: model))
        .filter { !$0.isStale(now: now) }
      guard !limits.contains(where: { $0.isReached(now: now) }) else { continue }
      let used = limits.filter { $0.extraUsage != true }.compactMap(\.usedPercent).max()
      let remaining = used.map { max(0, min(100, Int((100 - $0).rounded()))) }
      guard best == nil || (remaining ?? -1) > (best?.remainingPercent ?? -1) else { continue }
      best = LimitBackupAccount(
        agentId: agent.id, name: agent.name, remainingPercent: remaining,
        options: startOptions(model: model, option: option, from: config, on: candidate.options))
    }
    return best
  }

  private static func startOptions(
    model: String, option: ConfigOption, from config: [ConfigOption], on target: AgentOptions?
  ) -> [String: ConfigValue] {
    var options: [String: ConfigValue] = [option.id: .string(model)]
    if let effort = config.first(where: { $0.category == .thoughtLevel && !$0.isBoolean })?.stringValue,
      let own = target?.effortOption(for: model),
      let level = AgentProviderRouting.carriedEffort(levels: own.choices?.map(\.value) ?? [], current: effort)
    {
      options[own.id] = .string(level)
    }
    if let mode = config.first(where: { $0.category == .mode && !$0.isBoolean })?.stringValue,
      let own = target?.config.first(where: { $0.category == .mode && !$0.isBoolean }),
      own.choices?.contains(where: { $0.value == mode }) == true
    {
      options[own.id] = .string(mode)
    }
    return options
  }
}

extension HostInfo {
  /// Whether retrying a turn leaves a paused queue paused. Hosts before 0.2.5 go on to send the
  /// messages the user held back; a prerelease or an unknown version counts as one of them.
  public var keepsPausedQueueOnRetry: Bool {
    guard let version, !version.contains("-") else { return false }
    return FleetUpdateCoordinator.compareVersions(version, "0.2.4") > 0
  }
}

/// Names that say no model, since they may stand for another one tomorrow.
private let modelAliases: Set<String> = ["default", "auto"]

/// The model a session runs, to find again among another account's choices.
private struct SourceModel {
  let value: String
  let modelId: String
  let canonicalId: String

  init?(config: [ConfigOption], summaryModel: String?) {
    let option = config.first { $0.category == .model && !$0.isBoolean }
    let values = [option?.stringValue, summaryModel].map {
      $0?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
    guard let raw = values.first(where: { !$0.isEmpty }) else { return nil }
    let choices = option?.choices ?? []
    let choice =
      choices.first { $0.value == raw } ?? choices.first { $0.modelId == raw }
      ?? choices.first { $0.value.lowercased() == raw.lowercased() || $0.modelId?.lowercased() == raw.lowercased() }
    let named = choice?.modelId ?? raw
    let canonical = canonicalModelId(named)
    value = raw.lowercased()
    modelId = named.lowercased()
    canonicalId = canonical.isEmpty ? canonicalModelId(raw) : canonical
    if canonicalId.isEmpty { return nil }
  }

  /// The value of `option`'s choice for the same model: the one named alike, then the one with the
  /// same exact id, since an account may list a model both with and without its longer context.
  func value(in option: ConfigOption) -> String? {
    guard let choices = option.choices, !choices.isEmpty else {
      return option.stringValue.flatMap { canonicalModelId($0) == canonicalId ? $0 : nil }
    }
    let same = choices.filter { choice in
      let id = canonicalModelId(choice.modelId)
      return (id.isEmpty ? canonicalModelId(choice.value) : id) == canonicalId
    }
    let named = same.filter { !modelAliases.contains($0.value.lowercased()) }
    let match =
      named.first { $0.value.lowercased() == value } ?? named.first { $0.modelId?.lowercased() == modelId }
      ?? named.first ?? same.first
    return match?.value
  }
}

/// A model id without what may differ between two accounts' names for the same model: a context tag
/// (`[1m]`), an effort and a snapshot date. A trailing `-max` stays, since it names a tier of its
/// own, as in `qwen-max`. Empty for an alias that names no model.
func canonicalModelId(_ raw: String?) -> String {
  var id = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  guard !id.isEmpty else { return "" }
  let endings = [
    #"\[[^\]]*\]$"#,
    #"/(?:minimal|low|medium|high|xhigh|extra-high|max|none)$"#,
    #"-(?:minimal|low|medium|high|xhigh|extra-high)$"#,
    #"-(?:\d{8}|\d{4}-\d{2}-\d{2})$"#,
  ]
  for _ in 0..<4 {
    let before = id
    for ending in endings {
      id = id.replacingOccurrences(of: ending, with: "", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if id == before { break }
  }
  return modelAliases.contains(id) ? "" : id
}
