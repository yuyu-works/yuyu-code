package com.anzhiyu.yuyucode.kit.model

/** The agent, effective options, and Bot-following state a Bot-bound routine runs with. */
data class RoutineRunAgent(
    val agentId: String,
    val options: List<RoutineOption>,
    val followsBot: Boolean,
)

private val ROUTINE_EFFORT_OPTION_IDS: Set<String> = setOf(
    "thought_level",
    "effort",
    "reasoning_effort",
    "thinking",
)

private fun cleanRoutineText(text: String?): String? =
    text?.trim()?.takeIf { it.isNotEmpty() }

/**
 * Resolves the effective agent, options, and whether a Bot-bound routine follows its Bot,
 * matching the host's `resolveRoutineExecution` rules.
 */
fun routineRunAgent(
    botAgentId: String,
    botModel: String?,
    botEffort: String?,
    routineAgentId: String,
    routineOptions: List<RoutineOption>,
    inheritBotAgent: Boolean?,
    agentOptions: AgentOptions?,
): RoutineRunAgent {
    val inheritsAgent = inheritBotAgent == true
    val agentId = if (inheritsAgent) botAgentId else routineAgentId

    val knownOptions = buildList<ConfigOption> {
        agentOptions?.config?.let(::addAll)
        agentOptions?.levels?.values?.let(::addAll)
    }

    val options = LinkedHashMap<String, ConfigValue>()
    if (!inheritsAgent) {
        for (opt in routineOptions) {
            options[opt.id] = opt.value
        }
    }

    fun isModelOpt(opt: RoutineOption): Boolean =
        opt.id == "model" ||
            (opt.value is ConfigValue.Text && AgentProviderRouting.decodeProviderModelChoice(opt.value.value) != null) ||
            knownOptions.any { it.id == opt.id && it.category == ConfigOption.Category.MODEL }

    fun isEffortOpt(opt: RoutineOption): Boolean =
        opt.id in ROUTINE_EFFORT_OPTION_IDS ||
            knownOptions.any { it.id == opt.id && it.category == ConfigOption.Category.THOUGHT_LEVEL }

    val hasExplicitModel = !inheritsAgent && routineOptions.any(::isModelOpt)
    val hasExplicitEffort = !inheritsAgent && routineOptions.any(::isEffortOpt)
    val modelKey = agentOptions?.config
        ?.firstOrNull { it.category == ConfigOption.Category.MODEL }
        ?.id
        ?.takeIf { it.isNotEmpty() }
        ?: "model"

    val cleanedBotModel = cleanRoutineText(botModel)
    var model: String? = null
    if (hasExplicitModel) {
        val explicitModel =
            routineOptions.firstOrNull { it.id == modelKey }?.value
                ?: routineOptions.firstOrNull { it.id == "model" }?.value
                ?: routineOptions.firstOrNull(::isModelOpt)?.value
        model = (explicitModel as? ConfigValue.Text)?.value
    } else if (agentId == botAgentId && cleanedBotModel != null) {
        options[modelKey] = ConfigValue.Text(cleanedBotModel)
        model = cleanedBotModel
    }

    if (!hasExplicitEffort && agentId == botAgentId && (!hasExplicitModel || model == cleanedBotModel)) {
        val cleanedBotEffort = cleanRoutineText(botEffort)
        if (cleanedBotEffort != null) {
            val providerChoice = model?.let(AgentProviderRouting::decodeProviderModelChoice)
            val providerKey = if (providerChoice != null) AgentProviderRouting.effortOptionId(agentId) else null
            val levelKey = model
                ?.takeIf { it.isNotEmpty() }
                ?.let { agentOptions?.levels?.get(it)?.id }
                ?.takeIf { it.isNotEmpty() }
            val configKey = agentOptions?.config
                ?.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL }
                ?.id
                ?.takeIf { it.isNotEmpty() }
            val knownKey = knownOptions
                .firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL }
                ?.id
                ?.takeIf { it.isNotEmpty() }
            val effortKey = providerKey ?: levelKey ?: configKey ?: knownKey ?: "thought_level"
            options[effortKey] = ConfigValue.Text(cleanedBotEffort)
        }
    }

    val followsBot = inheritsAgent || (agentId == botAgentId && !hasExplicitModel && !hasExplicitEffort)
    return RoutineRunAgent(
        agentId = agentId,
        options = options.entries.map { (id, value) -> RoutineOption(id = id, value = value) },
        followsBot = followsBot,
    )
}

/** The agent its next run uses: its Bot's while it follows the Bot, else its own. */
fun Routine.runAgentId(bot: BotView?): String = if (inheritBotAgent == true) bot?.agentId ?: agentId else agentId
