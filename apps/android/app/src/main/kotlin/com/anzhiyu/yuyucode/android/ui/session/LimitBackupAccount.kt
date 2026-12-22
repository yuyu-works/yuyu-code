package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.FleetUpdateCoordinator
import com.anzhiyu.yuyucode.kit.model.carriedLevel
import com.anzhiyu.yuyucode.kit.model.harnessOf
import com.anzhiyu.yuyucode.kit.model.holding
import com.anzhiyu.yuyucode.kit.model.isReached
import com.anzhiyu.yuyucode.kit.model.isStale
import java.util.Locale
import kotlin.math.roundToInt

/** An account a quota-stopped turn can carry on with: the same harness and model, with quota left. */
internal data class LimitBackupAccount(
    val agentId: String,
    val name: String,
    /** Quota left in the fullest window that counts the model; null when none was read. */
    val remainingPercent: Int?,
    /** Model, effort and mode to start it with. */
    val options: Map<String, ConfigValue>,
)

/**
 * The account to suggest on the limit card, picked as the desktop's `selectLimitBackupAccount`
 * does: the one with the most quota left, and the first of those that tie.
 */
internal fun HostUiState.limitBackupAccount(
    currentAgentId: String,
    sourceConfig: List<ConfigOption>,
    summaryModel: String?,
    now: Double,
): LimitBackupAccount? {
    val source = sourceModel(sourceConfig, summaryModel) ?: return null
    return takeoverAgents(currentAgentId)
        .filter { harnessOf(it.id) == harnessOf(currentAgentId) && runsOnOwnSignIn(it) }
        .mapNotNull { agent ->
            val offered = agentOptions.firstOrNull { it.agentId == agent.id } ?: return@mapNotNull null
            val option = offered.config.firstOrNull { it.isModelSelect } ?: return@mapNotNull null
            val model = matchingModel(option, source) ?: return@mapNotNull null
            val limits = agent.limits.holding(ConfigOption.modelOption(option, model)).filterNot { it.isStale(now) }
            if (limits.any { it.isReached(now) }) return@mapNotNull null
            val used = limits.filter { it.extraUsage != true }.mapNotNull { it.usedPercent }.maxOrNull()
            LimitBackupAccount(
                agentId = agent.id,
                name = agent.name,
                remainingPercent = used?.let { (100.0 - it).roundToInt().coerceIn(0, 100) },
                options = carriedOptions(sourceConfig, offered, option.id, model),
            )
        }
        .maxByOrNull { it.remainingPercent ?: -1 }
}

/**
 * What the limit card says above its buttons: "Retry with" runs the stopped turn now, while an agent
 * picked there waits for the next message.
 */
internal fun limitCardNote(backup: LimitBackupAccount?, canSwitchAgent: Boolean): String = when {
    backup?.remainingPercent != null -> YuyuStrings.tf(
        "Same-model account %@ is ready (%lld%% left) and can retry now. Another agent takes over from your next message.",
        backup.name,
        backup.remainingPercent,
    )
    backup != null -> YuyuStrings.tf(
        "Same-model account %@ is ready and can retry now. Another agent takes over from your next message.",
        backup.name,
    )
    canSwitchAgent -> YuyuStrings.t("Another agent can carry on in this session from your next message.")
    else -> YuyuStrings.t("Wait for the limit to reset, or view usage across your accounts.")
}

/**
 * Whether a retry leaves a paused queue paused. Hosts before 0.2.5 go on to send the messages held
 * in it; a prerelease or an unknown version counts as one of them.
 */
internal fun keepsPausedQueueOnRetry(hostVersion: String?): Boolean =
    hostVersion != null && '-' !in hostVersion && FleetUpdateCoordinator.compareVersions(hostVersion, "0.2.4") > 0

private val OPAQUE_MODEL_ALIASES = setOf("default", "auto")

/** A context tag, an effort and a snapshot date. `-max` stays, as it names a tier: `qwen-max`. */
private val MODEL_ID_SUFFIXES = listOf(
    Regex("""\[[^\]]*\]$"""),
    Regex("""/(?:minimal|low|medium|high|xhigh|extra-high|max|none)$"""),
    Regex("""-(?:minimal|low|medium|high|xhigh|extra-high)$"""),
    Regex("""-(?:\d{8}|\d{4}-\d{2}-\d{2})$"""),
)

/** A model id as two accounts of one harness can compare it, empty for an alias like `default`. */
internal fun canonicalModelId(raw: String?): String {
    var id = raw.orEmpty().trim().lowercase(Locale.ROOT)
    if (id in OPAQUE_MODEL_ALIASES) return ""
    repeat(MODEL_ID_SUFFIXES.size) {
        id = MODEL_ID_SUFFIXES.fold(id) { rest, suffix -> rest.replace(suffix, "") }.trim()
    }
    return if (id in OPAQUE_MODEL_ALIASES) "" else id
}

/** The model the stopped session runs: its option value, the model id behind it and their canonical form. */
private data class SourceModel(val value: String, val modelId: String, val canonicalId: String)

private val ConfigOption.isModelSelect: Boolean
    get() = category == ConfigOption.Category.MODEL && !isBoolean

private fun sourceModel(config: List<ConfigOption>, summaryModel: String?): SourceModel? {
    val option = config.firstOrNull { it.isModelSelect }
    val value = option?.stringValue.orEmpty().trim().ifEmpty { summaryModel.orEmpty().trim() }
    val choices = option?.choices.orEmpty()
    val choice = choices.firstOrNull { it.value == value }
        ?: choices.firstOrNull { it.modelId == value }
        ?: choices.firstOrNull {
            it.value.equals(value, ignoreCase = true) || it.modelId.equals(value, ignoreCase = true)
        }
    val modelId = (choice?.modelId ?: value).trim()
    val canonicalId = canonicalModelId(modelId).ifEmpty { canonicalModelId(value) }
    return if (canonicalId.isEmpty()) null else SourceModel(value, modelId, canonicalId)
}

/** The value of [option] that is the same model as [source], preferring one that is no alias. */
private fun matchingModel(option: ConfigOption, source: SourceModel): String? {
    val choices = option.choices.orEmpty()
    if (choices.isEmpty()) {
        return option.stringValue?.trim()?.takeIf { canonicalModelId(it) == source.canonicalId }
    }
    fun rank(choice: ConfigOption.Choice): Int {
        val sameValue = choice.value.equals(source.value, ignoreCase = true)
        return when {
            choice.shownAs != null || choice.value.trim().lowercase(Locale.ROOT) in OPAQUE_MODEL_ALIASES ->
                if (sameValue) 3 else 4
            sameValue -> 0
            choice.modelId.equals(source.modelId, ignoreCase = true) -> 1
            else -> 2
        }
    }
    return choices
        .filter { choice ->
            canonicalModelId(choice.modelId).ifEmpty { canonicalModelId(choice.value) } == source.canonicalId
        }
        .minByOrNull(::rank)
        ?.value
}

/** What the account starts with: the model, the effort kept or lowered to one it offers, and the mode. */
private fun carriedOptions(
    sourceConfig: List<ConfigOption>,
    target: AgentOptions,
    modelOptionId: String,
    model: String,
): Map<String, ConfigValue> = buildMap {
    put(modelOptionId, ConfigValue.Text(model))
    val effort = sourceConfig.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL }?.stringValue
    val levels = target.effortOption(model)
    if (effort != null && levels != null) {
        carriedLevel(levels, effort)?.let { put(levels.id, ConfigValue.Text(it)) }
    }
    val mode = sourceConfig.firstOrNull { it.category == ConfigOption.Category.MODE }?.value
    val modes = target.config.firstOrNull { it.category == ConfigOption.Category.MODE }
    if (mode != null && modes?.takes(mode) == true) put(modes.id, mode)
}
