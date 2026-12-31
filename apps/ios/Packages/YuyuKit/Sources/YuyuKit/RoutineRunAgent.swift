import Foundation

/// The agent, effective options, and Bot-following state a Bot-bound routine runs with.
public struct RoutineRunAgent: Hashable, Sendable {
  public var agentId: String
  public var options: [RoutineOption]
  public var followsBot: Bool

  public init(agentId: String, options: [RoutineOption], followsBot: Bool) {
    self.agentId = agentId
    self.options = options
    self.followsBot = followsBot
  }
}

private let routineEffortOptionIds: Set<String> = [
  "thought_level",
  "effort",
  "reasoning_effort",
  "thinking",
]

private func cleanRoutineText(_ text: String?) -> String? {
  guard let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
    return nil
  }
  return trimmed
}

/// Resolves the effective agent, options, and whether a Bot-bound routine follows its Bot,
/// matching the host's `resolveRoutineExecution` rules.
public func routineRunAgent(
  botAgentId: String,
  botModel: String?,
  botEffort: String?,
  routineAgentId: String,
  routineOptions: [RoutineOption],
  inheritBotAgent: Bool?,
  agentOptions: AgentOptions?
) -> RoutineRunAgent {
  let inheritsAgent = inheritBotAgent == true
  let agentId = inheritsAgent ? botAgentId : routineAgentId

  var knownOptions: [ConfigOption] = agentOptions?.config ?? []
  if let levels = agentOptions?.levels {
    for key in levels.keys.sorted() {
      if let opt = levels[key] {
        knownOptions.append(opt)
      }
    }
  }

  var options: [RoutineOption] = []
  func setOption(_ id: String, _ value: ConfigValue) {
    if let idx = options.firstIndex(where: { $0.id == id }) {
      options[idx].value = value
    } else {
      options.append(RoutineOption(id: id, value: value))
    }
  }

  if !inheritsAgent {
    for opt in routineOptions {
      setOption(opt.id, opt.value)
    }
  }

  let isModelOpt: (RoutineOption) -> Bool = { opt in
    if opt.id == "model" { return true }
    if case .string(let value) = opt.value, AgentProviderRouting.decodeProviderModelChoice(value) != nil {
      return true
    }
    return knownOptions.contains { $0.id == opt.id && $0.category == .model }
  }

  let isEffortOpt: (RoutineOption) -> Bool = { opt in
    if routineEffortOptionIds.contains(opt.id) { return true }
    return knownOptions.contains { $0.id == opt.id && $0.category == .thoughtLevel }
  }

  let hasExplicitModel = !inheritsAgent && routineOptions.contains(where: isModelOpt)
  let hasExplicitEffort = !inheritsAgent && routineOptions.contains(where: isEffortOpt)

  let modelKey: String = {
    if let id = agentOptions?.config.first(where: { $0.category == .model })?.id, !id.isEmpty {
      return id
    }
    return "model"
  }()

  let cleanedBotModel = cleanRoutineText(botModel)
  var model: String? = nil
  if hasExplicitModel {
    let explicitModel =
      routineOptions.first(where: { $0.id == modelKey })?.value
      ?? routineOptions.first(where: { $0.id == "model" })?.value
      ?? routineOptions.first(where: isModelOpt)?.value
    if case .string(let value)? = explicitModel {
      model = value
    }
  } else if agentId == botAgentId, let cleanedBotModel {
    setOption(modelKey, .string(cleanedBotModel))
    model = cleanedBotModel
  }

  if !hasExplicitEffort, agentId == botAgentId, !hasExplicitModel || model == cleanedBotModel,
    let cleanedBotEffort = cleanRoutineText(botEffort)
  {
    let providerChoice = model.flatMap(AgentProviderRouting.decodeProviderModelChoice)
    let providerKey = providerChoice != nil ? AgentProviderRouting.effortOptionId(for: agentId) : nil
    let levelKey: String? =
      if let model, !model.isEmpty, let id = agentOptions?.levels?[model]?.id, !id.isEmpty {
        id
      } else {
        nil
      }
    let configKey = agentOptions?.config.first(where: { $0.category == .thoughtLevel && !$0.id.isEmpty })?.id
    let knownKey = knownOptions.first(where: { $0.category == .thoughtLevel && !$0.id.isEmpty })?.id
    let effortKey = providerKey ?? levelKey ?? configKey ?? knownKey ?? "thought_level"
    setOption(effortKey, .string(cleanedBotEffort))
  }

  let followsBot = inheritsAgent || (agentId == botAgentId && !hasExplicitModel && !hasExplicitEffort)
  return RoutineRunAgent(agentId: agentId, options: options, followsBot: followsBot)
}

extension Routine {
  /// The agent its next run uses: its Bot's while it follows the Bot, else its own.
  public func runAgentId(bot: BotView?) -> String {
    inheritBotAgent == true ? bot?.agentId ?? agentId : agentId
  }
}
