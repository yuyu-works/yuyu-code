package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.seedPendingSwitchOptions
import com.anzhiyu.yuyucode.kit.client.HostClient.RetrySwitchAgent
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotWorkBackup
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.holding
import com.anzhiyu.yuyucode.kit.model.isReached
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.tightest
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

/** Keep the failure visible even when start failed before the host could append a notice. */
internal fun botWorkFailureEntries(entries: List<ThreadEntry>, session: SessionView?): List<ThreadEntry> {
    if (session == null || (session.status != SessionStatus.AUTH_REQUIRED && session.status != SessionStatus.FAILED)) {
        return entries
    }
    val tail = (entries.lastOrNull() as? ThreadEntry.Notice)?.entry
    if (tail?.severity == NoticeEntry.Severity.ERROR) return entries
    val title = if (session.status == SessionStatus.AUTH_REQUIRED) YuyuStrings.t("Sign in required") else YuyuStrings.t("Failed")
    return entries + ThreadEntry.Notice(
        NoticeEntry(
            id = "bot-work-start-failed-${session.id}",
            severity = NoticeEntry.Severity.ERROR,
            title = title,
            description = session.error?.message,
        ),
    )
}

internal fun supportsBotWorkRetry(summary: SessionSummary?, session: SessionView?): Boolean =
    summary?.canRetryBotWorkWithAgent == true && summary.isBotWork &&
        session?.origin == SessionOrigin.BOT_WORK && session.heldOutside != true &&
        session.agentId == summary.agentId && summary.endedReason != LastTurn.Reason.CANCELLED &&
        summary.archivedAt == null && summary.worktree?.isUnreadable != true

internal data class BotWorkRetryChoices(
    val targets: Map<String, RetrySwitchAgent>,
    val backup: BotWorkBackup?,
)

/** The work computer owns both the menu and the account suggestion, even when another computer owns the Bot. */
internal fun HostUiState.botWorkRetryChoices(summary: SessionSummary, now: Double): BotWorkRetryChoices {
    val targets = mutableMapOf<String, RetrySwitchAgent>()
    var backup: BotWorkBackup? = null
    for (agent in agents.menuAgents()) {
        if (agent.id == summary.agentId || agent.uninstalled == true || agent.cli?.installed?.problem?.kind == "too-old" ||
            (agent.state != "ready" && agent.state != "available")
        ) continue
        val official = !isOfficialDisabled(agent.id) && agent.signIn != "required" && agent.credentialExpired != true
        val provider = defaultProviderView(agent.id)
        if (!official && provider == null) continue
        targets[agent.id] = RetrySwitchAgent(
            agentId = agent.id,
            options = seedPendingSwitchOptions(agent.id, agentOptions),
            provider = provider?.let { SessionProviderArg.Provider(it) } ?: SessionProviderArg.Official,
        )
        val suggestion = summary.botWorkBackup ?: continue
        if (official && agent.id == suggestion.agentId) {
            val model = agentOptions.firstOrNull { it.agentId == agent.id }?.startConfig(suggestion.options)
                ?.firstOrNull { it.category == ConfigOption.Category.MODEL }
            if (agent.limits.holding(model).filter { it.extraUsage != true }.tightest(now)?.reached != true) backup = suggestion
        }
    }
    return BotWorkRetryChoices(targets, backup)
}

/** Same-harness, same-model ready backup account for one-tap retry on quota exhaustion (#399). */
internal data class SelectedLimitBackupAccount(
    val agentId: String,
    val name: String,
    val canonicalModelId: String,
    val modelValue: String,
    val modelName: String,
    val remainingPercent: Int?,
    val options: Map<String, ConfigValue>,
)

private val OPAQUE_MODEL_ALIASES = setOf("default", "auto")
private val CONTEXT_BRACKET_RE = Regex("""\[[^\]]*]$""")
private val SLASH_EFFORT_RE = Regex("""/(?:minimal|low|medium|high|xhigh|extra-high|max|none)$""", RegexOption.IGNORE_CASE)
private val HYPHEN_EFFORT_RE = Regex("""-(?:minimal|low|medium|high|xhigh|extra-high)$""", RegexOption.IGNORE_CASE)
private val DATE_SUFFIX_RE = Regex("""-(?:\d{8}|\d{4}-\d{2}-\d{2})$""")
private val EFFORT_LEVEL_ORDER = listOf("none", "minimal", "low", "medium", "high", "xhigh", "max")

/**
 * Normalizes a model identifier into canonical form for strict same-harness cross-account matching,
 * mirroring Desktop `normalizeCanonicalModelId` (`src/shared/limit-account-fallback.ts`).
 */
internal fun normalizeCanonicalModelId(raw: String?): String {
    if (raw == null) return ""
    var model = raw.trim().lowercase(Locale.ROOT)
    if (model.isEmpty() || model in OPAQUE_MODEL_ALIASES) return ""
    repeat(4) {
        val before = model
        model = model
            .replace(CONTEXT_BRACKET_RE, "")
            .replace(SLASH_EFFORT_RE, "")
            .replace(HYPHEN_EFFORT_RE, "")
            .replace(DATE_SUFFIX_RE, "")
            .trim()
        if (model == before) return@repeat
    }
    return if (model.isEmpty() || model in OPAQUE_MODEL_ALIASES) "" else model
}

private data class SourceModelIdentity(
    val rawValue: String,
    val resolvedModelId: String,
    val canonicalId: String,
    val displayName: String,
)

private data class MatchedModelChoice(
    val optionId: String,
    val value: String,
    val name: String,
)

private fun harnessOf(agentId: String, explicitHarnessId: String?): String =
    explicitHarnessId?.takeIf { it.isNotBlank() } ?: agentId.substringBefore('~')

private fun resolveSourceModelIdentity(
    sourceConfig: List<ConfigOption>,
    summaryModel: String?,
): SourceModelIdentity? {
    val modelOption = sourceConfig.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    val configValue = (modelOption?.value as? ConfigValue.Text)?.value?.trim().orEmpty()
    val fallbackValue = summaryModel?.trim().orEmpty()
    val rawValue = configValue.ifEmpty { fallbackValue }
    if (rawValue.isEmpty()) return null

    val choices = modelOption?.choices.orEmpty()
    val rawLower = rawValue.lowercase(Locale.ROOT)
    val matched = choices.firstOrNull { it.value == rawValue }
        ?: choices.firstOrNull { it.modelId == rawValue }
        ?: choices.firstOrNull {
            it.value.lowercase(Locale.ROOT) == rawLower || it.modelId?.lowercase(Locale.ROOT) == rawLower
        }
    val resolvedModelId = (matched?.modelId ?: rawValue).trim()
    val canonicalId = normalizeCanonicalModelId(resolvedModelId).ifEmpty { normalizeCanonicalModelId(rawValue) }
    if (canonicalId.isEmpty()) return null
    return SourceModelIdentity(
        rawValue = rawValue,
        resolvedModelId = resolvedModelId,
        canonicalId = canonicalId,
        displayName = matched?.name?.trim()?.takeIf { it.isNotEmpty() } ?: resolvedModelId,
    )
}

private fun findMatchingModelChoice(
    targetModelOption: ConfigOption?,
    source: SourceModelIdentity,
): MatchedModelChoice? {
    if (targetModelOption == null || targetModelOption.category != ConfigOption.Category.MODEL || targetModelOption.isBoolean) {
        return null
    }
    val choices = targetModelOption.choices.orEmpty()
    if (choices.isEmpty()) {
        val raw = (targetModelOption.value as? ConfigValue.Text)?.value?.trim().orEmpty()
        if (raw.isEmpty() || normalizeCanonicalModelId(raw) != source.canonicalId) return null
        return MatchedModelChoice(targetModelOption.id, raw, raw)
    }
    val matches = choices.filter { choice ->
        val fromModelId = normalizeCanonicalModelId(choice.modelId)
        if (fromModelId.isNotEmpty()) fromModelId == source.canonicalId
        else normalizeCanonicalModelId(choice.value) == source.canonicalId
    }
    if (matches.isEmpty()) return null
    val sourceRawLower = source.rawValue.lowercase(Locale.ROOT)
    val sourceModelLower = source.resolvedModelId.lowercase(Locale.ROOT)
    val isAlias: (ConfigOption.Choice) -> Boolean = { it.value.trim().lowercase(Locale.ROOT) in OPAQUE_MODEL_ALIASES }
    val picked = matches.firstOrNull { !isAlias(it) && it.value.lowercase(Locale.ROOT) == sourceRawLower }
        ?: matches.firstOrNull { !isAlias(it) && it.value.lowercase(Locale.ROOT) == sourceModelLower }
        ?: matches.firstOrNull { !isAlias(it) }
        ?: matches.first()
    return MatchedModelChoice(targetModelOption.id, picked.value, picked.name)
}

private fun carryEffortLevel(sourceValue: String, targetChoices: List<String>): String? {
    val srcIdx = EFFORT_LEVEL_ORDER.indexOf(sourceValue.lowercase(Locale.ROOT))
    if (srcIdx < 0) return null
    return targetChoices
        .mapNotNull { choice ->
            val idx = EFFORT_LEVEL_ORDER.indexOf(choice.lowercase(Locale.ROOT))
            if (idx < 0) null else choice to abs(idx - srcIdx)
        }
        .minByOrNull { it.second }
        ?.first
}

private fun buildBackupSwitchOptions(
    sourceConfig: List<ConfigOption>,
    candidateOptions: AgentOptions?,
    matched: MatchedModelChoice,
): Map<String, ConfigValue> {
    val out = linkedMapOf<String, ConfigValue>(matched.optionId to ConfigValue.Text(matched.value))
    if (candidateOptions == null) return out

    val sourceEffort = sourceConfig.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL && !it.isBoolean }
    val sourceEffortValue = (sourceEffort?.value as? ConfigValue.Text)?.value
    val targetEffort = candidateOptions.effortOption(matched.value)
    if (sourceEffortValue != null && targetEffort != null) {
        val choices = targetEffort.choices.orEmpty().map { it.value }
        val picked = if (sourceEffortValue in choices) sourceEffortValue else carryEffortLevel(sourceEffortValue, choices)
        if (picked != null) out[targetEffort.id] = ConfigValue.Text(picked)
    }

    val sourceMode = sourceConfig.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    val sourceModeValue = (sourceMode?.value as? ConfigValue.Text)?.value
    val targetMode = candidateOptions.config.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    if (sourceModeValue != null && targetMode != null && targetMode.choices.orEmpty().any { it.value == sourceModeValue }) {
        out[targetMode.id] = ConfigValue.Text(sourceModeValue)
    }
    return out
}

/**
 * Selects the best ready backup account on the same harness supporting the same canonical model ID
 * whose limits on that model are not exhausted, ranked by highest remaining quota percentage.
 */
internal fun HostUiState.selectLimitBackupAccount(
    currentAgentId: String,
    sourceConfig: List<ConfigOption>,
    summaryModel: String?,
    nowMs: Double,
): SelectedLimitBackupAccount? {
    val source = resolveSourceModelIdentity(sourceConfig, summaryModel) ?: return null
    val currentAgent = agents.firstOrNull { it.id == currentAgentId }
    val sourceHarness = harnessOf(currentAgentId, currentAgent?.harnessId)

    data class Ranked(val selected: SelectedLimitBackupAccount, val order: Int)
    val eligible = mutableListOf<Ranked>()

    agents.menuAgents().forEachIndexed { index, agent ->
        if (agent.id == currentAgentId) return@forEachIndexed
        if (harnessOf(agent.id, agent.harnessId) != sourceHarness) return@forEachIndexed
        if (agent.uninstalled == true || agent.cli?.installed?.problem?.kind == "too-old") return@forEachIndexed
        if (agent.state != "ready" && agent.state != "available") return@forEachIndexed
        if (isOfficialDisabled(agent.id) || agent.signIn == "required" || agent.credentialExpired == true) {
            return@forEachIndexed
        }
        val candidateOptions = agentOptions.firstOrNull { it.agentId == agent.id }
        val targetModelConfig = candidateOptions?.config?.firstOrNull {
            it.category == ConfigOption.Category.MODEL && !it.isBoolean
        }
        val matched = findMatchingModelChoice(targetModelConfig, source) ?: return@forEachIndexed
        val targetModelForLimits = ConfigOption.modelOption(targetModelConfig, matched.value)
        val relevant = agent.limits.holding(targetModelForLimits).filter { limit ->
            limit.resetsAt == null || (limit.resetsAt.isFinite() && limit.resetsAt > nowMs)
        }
        if (relevant.any { it.isReached(nowMs) }) return@forEachIndexed

        var maxUsed: Double? = null
        for (limit in relevant) {
            if (limit.extraUsage == true) continue
            val used = limit.usedPercent?.takeIf { it.isFinite() } ?: continue
            if (maxUsed == null || used > maxUsed) maxUsed = used
        }
        val remainingPercent = maxUsed?.let { (100.0 - it).roundToInt().coerceIn(0, 100) }
        eligible += Ranked(
            selected = SelectedLimitBackupAccount(
                agentId = agent.id,
                name = agent.name,
                canonicalModelId = source.canonicalId,
                modelValue = matched.value,
                modelName = matched.name,
                remainingPercent = remainingPercent,
                options = buildBackupSwitchOptions(sourceConfig, candidateOptions, matched),
            ),
            order = index,
        )
    }

    return eligible
        .sortedWith(compareByDescending<Ranked> { it.selected.remainingPercent ?: -1 }.thenBy { it.order })
        .firstOrNull()
        ?.selected
}

internal enum class SwitchAgentSource {
    NOTICE_CARD,
    LIMIT_CARD,
}

/**
 * True when picking another agent should retry the failed or quota-stopped turn immediately via
 * `sessions.retry` with `switchAgent`, rather than staging a switch for the next message.
 */
internal fun shouldRetryImmediatelyOnAgentSwitch(
    source: SwitchAgentSource,
    isBotWorkRetry: Boolean,
    lastTurn: LastTurn?,
    hasRetryableNotice: Boolean,
): Boolean {
    if (isBotWorkRetry || source == SwitchAgentSource.NOTICE_CARD || hasRetryableNotice) return true
    return lastTurn?.reason == LastTurn.Reason.LIMIT && lastTurn.rateLimited != true
}
