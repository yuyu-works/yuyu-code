package com.anzhiyu.yuyucode.android.ui.newsession

import kotlinx.coroutines.CompletableJob
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.modelOrigin
import com.anzhiyu.yuyucode.android.ui.composer.formatModelAccessibilityLabel
import com.anzhiyu.yuyucode.android.ui.home.normalizeProjectPathKey
import com.anzhiyu.yuyucode.kit.client.setSessionProvider
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ActiveSpeed
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.RoleSuggests
import com.anzhiyu.yuyucode.kit.model.YuyuCommand
import com.anzhiyu.yuyucode.kit.model.ModelOrigin
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SlashCommand
import com.anzhiyu.yuyucode.kit.model.activeSpeed
import com.anzhiyu.yuyucode.kit.model.applyConfigOptionPick
import com.anzhiyu.yuyucode.kit.model.harnessOf
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.mergedWithFileCommands
import com.anzhiyu.yuyucode.kit.model.modelName
import com.anzhiyu.yuyucode.kit.model.onOwnAccount
import com.anzhiyu.yuyucode.kit.model.orderStartOptionIds
import com.anzhiyu.yuyucode.kit.model.resolveCrossSpeedPick
import com.anzhiyu.yuyucode.kit.model.served
import com.anzhiyu.yuyucode.kit.model.showing
import com.anzhiyu.yuyucode.kit.model.shownEffortLabel
import com.anzhiyu.yuyucode.kit.model.startValues
import com.anzhiyu.yuyucode.kit.model.switches

/** Builds the canonical prepared-session key for a New Session target. */
internal fun newSessionStartKey(
    hostId: String?,
    agentId: String?,
    projectPath: String?,
    loginId: String? = null,
): String? {
    if (hostId.isNullOrBlank() || agentId.isNullOrBlank()) return null
    val target = "$hostId\n$agentId\n${projectPath.orEmpty()}"
    return if (loginId == null) target else "$target\n$loginId"
}

/**
 * Resolves the active New Session config options for [agentId]:
 * - Uses the live prepared session's config once it matches [expectedKey] and [agentId], so
 *   per-model options (such as Codex `service-tier` / `fast-mode` and model-specific effort stops)
 *   update immediately after model switches and host model-list refreshes.
 * - Falls back to cached [agentOptions] (`startConfig`) before the prepared session responds or
 *   when offline / talking to an older host without `sessions.prepare`.
 * - While [provider] serves the model, the levels are the ones the prepared session reported on it, or
 *   until it has, the ones the provider's model offers, at the value picked;
 *   back on the agent's own account, the models have the agent's own names.
 */
internal fun resolveNewSessionOptions(
    prepared: SessionSummary?,
    preparedForKey: String?,
    expectedKey: String?,
    agentId: String?,
    agentOptions: List<AgentOptions>,
    picks: Map<String, ConfigValue>,
    provider: SessionProviderView? = null,
    providers: List<HostModelProvider> = emptyList(),
): List<ConfigOption> {
    if (agentId.isNullOrBlank()) return emptyList()
    val known = agentOptions.firstOrNull { it.agentId == agentId }
    val liveConfig = if (
        expectedKey != null &&
        preparedForKey == expectedKey &&
        prepared != null &&
        prepared.agentId == agentId
    ) {
        prepared.prepared?.config?.takeIf { it.isNotEmpty() }
            ?.let { if (provider == null) it.onOwnAccount(known) else it }
    } else {
        null
    }
    val own = liveConfig?.showing(
        picks = picks,
        levels = known?.levels.orEmpty(),
        noLevels = known?.noLevels.orEmpty(),
    ) ?: known?.startConfig(picks = picks).orEmpty()
    return own.served(
        by = provider,
        agentId = agentId,
        record = providers.firstOrNull { it.id == provider?.providerId },
        levels = known?.levels,
        picks = picks,
        reportedOn = prepared?.provider.takeIf { liveConfig != null },
    )
}

internal data class NewSessionDraftOptions(
    val config: List<ConfigOption>,
    val picks: Map<String, ConfigValue>,
    val cachedEffortId: String? = null,
)

internal data class NewSessionStartOptions(
    val options: Map<String, ConfigValue>,
    val preparedId: String?,
    val pickedOptions: Map<String, ConfigValue> = emptyMap(),
    val config: List<ConfigOption> = emptyList(),
)

/** Only the draft sees role hints. Resolve the model before looking up its effort choices. */
internal fun resolveDraftOptions(
    state: HostUiState?,
    prepared: NewSessionPreparedState,
    key: String?,
    agentId: String?,
    provider: SessionProviderView?,
    hints: RoleSuggests?,
): NewSessionDraftOptions {
    val effective = LinkedHashMap(prepared.optionPicks.takeIf { key == prepared.targetKey }.orEmpty())
    // A draft effort is meaningful only after resolving the target model. Do not round it on
    // the prepared model, including when the role was removed or its model is no longer offered.
    val localId = prepared.draftEffortId
    val localValue = localId?.let { effective.remove(it) }
    fun resolve() = resolveNewSessionOptions(
        prepared = state?.prepared,
        preparedForKey = prepared.preparedForKey,
        expectedKey = key,
        agentId = agentId,
        agentOptions = state?.agentOptions.orEmpty(),
        picks = effective,
        provider = provider,
        providers = state?.providers.orEmpty(),
    )
    var config = resolve()
    fun suggest(category: ConfigOption.Category, wanted: String?) {
        if (wanted.isNullOrBlank()) return
        val option = config.firstOrNull { it.category == category && !it.isBoolean } ?: return
        val choice = option.choices?.firstOrNull {
            it.value.equals(wanted, ignoreCase = true) || it.name.equals(wanted, ignoreCase = true)
        } ?: return
        effective[option.id] = ConfigValue.Text(choice.value)
        config = resolve()
    }
    val manual = prepared.manualPicks.takeIf { key == prepared.targetKey && hints != null }.orEmpty()
    val original = config.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL }
    val own = agentId != null && provider == null && state?.isOfficialDisabled(agentId) != true
    val model = config.firstOrNull { it.category == ConfigOption.Category.MODEL }
    if (own && model != null) {
        val picked = manual[model.id] ?: effective[model.id]
        if (picked != null && model.takes(picked)) {
            effective[model.id] = picked
            config = resolve()
        } else {
            suggest(ConfigOption.Category.MODEL, hints?.model)
        }
    }
    val level = config.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL }
    var cachedEffortId: String? = null
    if (level != null) {
        val picked = if (own && level.id == localId) localValue else manual[level.id] ?: effective[level.id]
        if (picked != null && level.takes(picked)) {
            effective[level.id] = picked
            config = resolve()
        } else if (hints != null) {
            effective.remove(level.id)
            suggest(ConfigOption.Category.THOUGHT_LEVEL, hints.effort)
            if (own && model != null && model.id in effective && level.id !in effective) {
                if (original != null && level.takes(original.value)) {
                    effective[level.id] = original.value
                    config = resolve()
                } else {
                    cachedEffortId = level.id
                }
            }
        }
    }
    return NewSessionDraftOptions(config, effective, cachedEffortId)
}

/** The model provider a new session starts on: the one picked here, else the agent's default. */
internal fun newSessionProvider(
    draft: SessionProviderArg?,
    host: HostUiState,
    agentId: String,
): SessionProviderView? {
    val picked = draft?.takeUnless { it is SessionProviderArg.Official && host.isOfficialDisabled(agentId) }
        ?: return host.defaultProviderView(agentId)
    return picked.viewOrNull
}

/**
 * 解析新建会话当前可用的斜杠命令与 Skill 列表：
 * - Workflow 任务模式或未选定智能体时返回空列表；
 * - 仅当预热会话 [prepared] 与当前选中的电脑、项目及智能体（[expectedKey] / [preparedForKey] / [agentId]）
 *   精确匹配时，采用其 `prepared.commands`；
 * - 过滤掉依赖已有会话上下文的 `/btw`，并与主机的 [kettuCommands] 合并去重。
 */
internal fun resolveNewSessionSlashCommands(
    prepared: SessionSummary?,
    preparedForKey: String?,
    expectedKey: String?,
    agentId: String?,
    kettuCommands: List<YuyuCommand>,
    isWorkflowMode: Boolean,
): List<SlashCommand> {
    if (isWorkflowMode || agentId.isNullOrBlank()) return emptyList()
    val agentCommands = if (
        expectedKey != null &&
        preparedForKey == expectedKey &&
        prepared != null &&
        prepared.agentId == agentId
    ) {
        prepared.prepared?.commands.orEmpty()
            .filterNot { it.name.removePrefix("/").equals("btw", ignoreCase = true) }
    } else {
        emptyList()
    }
    val filteredKettu = kettuCommands.filterNot {
        it.name.removePrefix("/").equals("btw", ignoreCase = true)
    }
    return agentCommands.mergedWithFileCommands(filteredKettu)
}

/**
 * Returns true when a Codex model sheet should explain why no speed / service-tier selector is
 * currently shown (online, finished loading/refreshing, has a selectable model, and the host
 * exposed neither a multi-tier speed select nor a boolean fast toggle).
 */
internal fun shouldShowCodexSpeedUnavailableNotice(
    agentId: String?,
    options: List<ConfigOption>,
    isOnline: Boolean,
    loadingOptions: Boolean,
): Boolean {
    if (agentId.isNullOrBlank() || !isOnline || loadingOptions) return false
    if (!harnessOf(agentId).equals("codex", ignoreCase = true)) return false
    val hasModel = options.any { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    return hasModel && options.none { it.isSpeedOption }
}

/**
 * Places speed options directly after `thought_level` (or after `model` when no effort control is
 * present) so reasoning effort and speed tier always appear together as independent controls in
 * the New Session options sheet.
 */
internal fun orderNewSessionOptionsForSheet(options: List<ConfigOption>): List<ConfigOption> {
    val speedOptions = options.filter { it.isSpeedOption }
    if (speedOptions.isEmpty()) return options
    val speedIds = speedOptions.map { it.id }.toSet()
    val others = options.filterNot { it.id in speedIds }
    val anchorIdx = others.indexOfLast { it.category == ConfigOption.Category.THOUGHT_LEVEL }
        .takeIf { it >= 0 }
        ?: others.indexOfLast { it.category == ConfigOption.Category.MODEL }
    if (anchorIdx < 0) return options
    return buildList(options.size) {
        addAll(others.subList(0, anchorIdx + 1))
        addAll(speedOptions)
        addAll(others.subList(anchorIdx + 1, others.size))
    }
}

/** Presentation model for the model, speed tier, and reasoning effort pill in New Session. */
internal data class NewSessionModelPillState(
    val modelName: String,
    val activeSpeed: ActiveSpeed?,
    val effortLabel: String?,
    val ultracodeOn: Boolean,
    val accessibilityLabel: String,
)

/** Split permission mode and model/speed/effort pills resolved for the New Session composer. */
internal data class NewSessionComposerPillsState(
    val mode: ConfigOption?,
    val model: NewSessionModelPillState?,
    val modelSheetOptions: List<ConfigOption>,
)

/**
 * Splits [options] into the standalone permission mode pill and the model/speed/effort pill,
 * matching the in-session composer tray rules and TalkBack accessibility labels.
 */
internal fun resolveNewSessionComposerPills(
    options: List<ConfigOption>,
    agentId: String?,
    agentName: String?,
    includeMode: Boolean = true,
): NewSessionComposerPillsState {
    if (options.isEmpty()) {
        return NewSessionComposerPillsState(
            mode = null,
            model = null,
            modelSheetOptions = emptyList(),
        )
    }

    val modeOption = options.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    val nonModeOptions = options.filterNot { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    val modelOption = nonModeOptions.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    val effortOption = nonModeOptions.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL && !it.isBoolean }
    val activeSpeed = options.activeSpeed()
    val ultracodeOn = options.switches().any {
        it.id.contains("ultra", ignoreCase = true) && it.isBooleanOn
    }
    val effortLabel = if (ultracodeOn) null else effortOption?.let(::shownEffortLabel)

    val modelPill = if (modelOption != null || nonModeOptions.isNotEmpty()) {
        val modelName = modelOption?.let { opt ->
            val curVal = (opt.value as? ConfigValue.Text)?.value
            val choice = opt.choices?.firstOrNull { it.value == curVal }
            choice?.modelName?.short ?: opt.valueName
        }?.takeIf { it.isNotBlank() }
            ?: agentName?.takeIf { it.isNotBlank() }
            ?: agentId?.takeIf { it.isNotBlank() }
            ?: YuyuStrings.t("Options")
        NewSessionModelPillState(
            modelName = modelName,
            activeSpeed = activeSpeed,
            effortLabel = effortLabel,
            ultracodeOn = ultracodeOn,
            accessibilityLabel = formatModelAccessibilityLabel(
                modelName = modelName,
                activeSpeed = activeSpeed,
                effortLabel = if (ultracodeOn) "Ultracode" else effortLabel,
            ),
        )
    } else {
        null
    }

    return NewSessionComposerPillsState(
        mode = modeOption.takeIf { includeMode },
        model = modelPill,
        modelSheetOptions = nonModeOptions,
    )
}

/** Resolved model, provider, speed, and effort presentation shared by New Session and entry bars. */
internal data class NewSessionModelDisplay(
    val agentId: String,
    val modelName: String,
    val origin: ModelOrigin?,
    val activeSpeed: ActiveSpeed?,
    val effortLabel: String?,
    val ultracodeOn: Boolean,
    val hasResolvedModel: Boolean,
    val compactLabel: String,
)

/**
 * Resolves the displayed model, provider origin, speed, and effort for [agentId] on [hostState]
 * from [options] and [provider]. Shared between the New Session composer pill and the Project page
 * New Session entry bar so both surfaces agree before and after opening New Session.
 */
internal fun resolveNewSessionModelDisplay(
    hostState: HostUiState?,
    agentId: String,
    options: List<ConfigOption>,
    provider: SessionProviderView?,
    pillsState: NewSessionComposerPillsState = resolveNewSessionComposerPills(
        options = options,
        agentId = agentId,
        agentName = hostState?.agents?.firstOrNull { it.id == agentId }?.name,
    ),
    noSourcesLabel: String = YuyuStrings.t("No sources"),
): NewSessionModelDisplay {
    val agentName = hostState?.agents?.firstOrNull { it.id == agentId }?.name?.takeIf { it.isNotBlank() }
    val agentFallbackName = agentName ?: agentId
    val agentOfficialDisabled = hostState?.isOfficialDisabled(agentId) == true
    val activeProvRecord = provider?.let { ap ->
        hostState?.providers?.firstOrNull { it.id == ap.providerId }
    }
    val activeProvModel = provider?.let { ap ->
        AgentProviderRouting.displayModelName(
            ap.model,
            activeProvRecord?.models?.firstOrNull { it.id == ap.model }?.name,
        )
    }
    val modelOrigin = if (provider == null && agentOfficialDisabled) {
        null
    } else {
        hostState?.modelOrigin(
            agentId = agentId,
            provider = provider,
            options = pillsState.modelSheetOptions,
        )
    }
    val modelOption = options.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    val resolvedOptionModelName = modelOption?.let { opt ->
        val curVal = (opt.value as? ConfigValue.Text)?.value
        val choice = opt.choices?.firstOrNull { it.value == curVal }
        choice?.modelName?.short ?: opt.valueName
    }?.takeIf { it.isNotBlank() }

    val hasResolvedModel = activeProvModel != null || agentOfficialDisabled || resolvedOptionModelName != null
    val displayModelName = when {
        activeProvModel != null -> activeProvModel
        agentOfficialDisabled -> noSourcesLabel
        resolvedOptionModelName != null -> resolvedOptionModelName
        else -> agentFallbackName
    }
    val effectiveSpeed = if (provider != null || agentOfficialDisabled) null else pillsState.model?.activeSpeed
    val effectiveEffortLabel = if (agentOfficialDisabled && provider == null) null else pillsState.model?.effortLabel
    val effectiveUltracodeOn = if (agentOfficialDisabled && provider == null) false else pillsState.model?.ultracodeOn == true

    val compactLabel = if (!hasResolvedModel) {
        agentFallbackName
    } else {
        val suffix = when {
            effectiveUltracodeOn -> "Ultracode"
            !effectiveEffortLabel.isNullOrBlank() -> effectiveEffortLabel
            else -> null
        }
        if (suffix != null) "$displayModelName $suffix" else displayModelName
    }
    return NewSessionModelDisplay(
        agentId = agentId,
        modelName = displayModelName,
        origin = modelOrigin,
        activeSpeed = effectiveSpeed,
        effortLabel = effectiveEffortLabel,
        ultracodeOn = effectiveUltracodeOn,
        hasResolvedModel = hasResolvedModel,
        compactLabel = compactLabel,
    )
}

/** True when [prepared] is a live prepared session targeting ([agentId], [projectPath]). */
private fun matchesPreparedTarget(
    prepared: SessionSummary?,
    agentId: String,
    projectPath: String?,
): Boolean {
    if (prepared == null || prepared.prepared == null || prepared.agentId != agentId) return false
    return if (projectPath == null) {
        prepared.scratch
    } else {
        !prepared.scratch && normalizeProjectPathKey(prepared.projectPath) == normalizeProjectPathKey(projectPath)
    }
}

/**
 * Resolves the `(agentId, label)` badge for the Project page's floating New Session entry bar
 * using the same agent, provider, option, and model-display rules as [NewSessionScreen].
 * Falls back to the agent's own name whenever the model cannot be resolved yet.
 */
internal fun resolveNewSessionEntryBadge(
    hostState: HostUiState,
    projectPath: String?,
    noSourcesLabel: String = YuyuStrings.t("No sources"),
): Pair<String, String>? {
    val agents = hostState.agents.menuAgents()
    val pickedId = resolveNewSessionAgentId(
        usableAgents = agents,
        configuredDefaultAgentId = hostState.newSessionStartingAgentId(),
        disabledAgentIds = hostState.disabledAgentIds,
    ) ?: return null
    val provider = newSessionProvider(draft = null, host = hostState, agentId = pickedId)
    val expectedKey = newSessionStartKey(
        hostId = hostState.id,
        agentId = pickedId,
        projectPath = projectPath,
    )
    val preparedForKey = expectedKey.takeIf { matchesPreparedTarget(hostState.prepared, pickedId, projectPath) }
    val options = resolveNewSessionOptions(
        prepared = hostState.prepared,
        preparedForKey = preparedForKey,
        expectedKey = expectedKey,
        agentId = pickedId,
        agentOptions = hostState.agentOptions,
        picks = emptyMap(),
        provider = provider,
        providers = hostState.providers,
    )
    val display = resolveNewSessionModelDisplay(
        hostState = hostState,
        agentId = pickedId,
        options = options,
        provider = provider,
        noSourcesLabel = noSourcesLabel,
    )
    return pickedId to display.compactLabel
}

/** Observable state of the New Session prepared-session coordinator. */
internal data class NewSessionPreparedState(
    val targetKey: String? = null,
    val preparedForKey: String? = null,
    val preparedSessionId: String? = null,
    val preparing: Boolean = false,
    val refreshingModelOptions: Boolean = false,
    val optionPicks: Map<String, ConfigValue> = emptyMap(),
    // Unlike pending picks, manual overrides survive acknowledgement on this host and agent.
    val manualPicks: Map<String, ConfigValue> = emptyMap(),
    val draftEffortId: String? = null,
    val error: String? = null,
    /** The computer left the last preparation unanswered, which can be tried again. */
    val outOfTime: Boolean = false,
) {
    /** True while opening the prepared session or awaiting host options after a model switch. */
    val isRefreshingOptions: Boolean
        get() = preparing || refreshingModelOptions

    /** Whether the options shown are all the computer offers, and not only what it offered before. */
    val optionsSettled: Boolean
        get() = !isRefreshingOptions && !outOfTime

    /** Returns the active prepared session id only when it still matches [expectedKey]. */
    fun matchedPreparedId(expectedKey: String?): String? =
        if (expectedKey != null && preparedForKey == expectedKey) preparedSessionId else null
}

/**
 * Coordinates the `sessions.prepare` + `sessions.setConfigOption` + `sessions.discard` lifecycle
 * for New Session, keeping per-model options (such as Codex speed / service-tier selectors and
 * reasoning effort stops) synchronized with the host before `sessions.create` runs.
 */
internal class NewSessionPreparedSessionController(
    private val scope: CoroutineScope,
    private val maxReprepareAttempts: Int = DEFAULT_MAX_REPREPARE_ATTEMPTS,
    private val limitMs: Long = SessionModel.OPEN_TIMEOUT_MS,
) {
    companion object {
        internal const val DEFAULT_MAX_REPREPARE_ATTEMPTS: Int = 2

        private fun Throwable.isPreparedSessionNotFound(): Boolean {
            val rpc = this as? HostRpcException ?: return false
            return rpc.code == "not_found"
        }

        private fun Throwable.isPrepareMethodUnsupported(): Boolean {
            val rpc = this as? HostRpcException ?: return false
            return rpc.code == "unknown_method" || rpc.code == "method_not_found"
        }
    }

    private val _state = MutableStateFlow(NewSessionPreparedState())
    val state: StateFlow<NewSessionPreparedState> = _state.asStateFlow()

    private val optionQueueMutex = Mutex()
    private val inFlightOptionJobs = LinkedHashSet<Job>()
    // An effort picked for a draft-only model stays local through preparation and recovery.
    private val draftEffortId: String? get() = _state.value.draftEffortId

    private var currentHost: HostModel? = null
    private var currentAgentId: String? = null
    private var currentChoice: SessionAccountChoice? = null
    private var currentLoginId: String? = null
    private var currentProjectPath: String? = null
    private var currentKey: String? = null
    private var currentOnline: Boolean = false
    private var currentConnectionEpoch: Long = -1L
    private var claimed: Boolean = false
    private var targetGen: Long = 0L
    private var pendingModelSwitchCount: Int = 0
    private var reprepareAttempts: Int = 0
    private var prepareUnsupported: Boolean = false
    private var selectedProvider: SessionProviderArg? = null
    private var hostObserverJob: Job? = null
    private var prepareJob: Job? = null
    /** Ends with [prepareJob], or ahead of it once its answer no longer counts. */
    private var prepareWait: CompletableJob? = null
    /** Runs once for a preparation, however often the computer takes its session back on the way. */
    private var prepareLimit: Job? = null
    private var replacing: Boolean = false
    private var disposed: Boolean = false

    /** Synchronizes the prepared session whenever the host, agent, project, or connection changes. */
    fun syncTarget(
        host: HostModel?,
        agentId: String?,
        projectPath: String?,
        isOnline: Boolean,
        connectionEpoch: Long,
        loginId: String? = null,
        choice: SessionAccountChoice? = null,
        settingsReadFinished: Boolean = host?.state?.value?.settingsReadFinished == true,
    ) {
        if (disposed) return
        currentChoice = choice
        val nextKey = newSessionStartKey(host?.id, agentId, projectPath, loginId)
        // A full reconnect temporarily hides the agent while the computer reloads its settings.
        val waiting = host != null && host.id == currentHost?.id && agentId == null && !settingsReadFinished
        val scopeChanged = !waiting && (currentHost?.id != host?.id || currentAgentId != agentId || currentLoginId != loginId)
        if (
            !scopeChanged && currentHost === host &&
            currentKey == nextKey &&
            currentOnline == isOnline &&
            currentConnectionEpoch == connectionEpoch
        ) {
            return
        }

        val prevHost = currentHost
        val prevKey = currentKey
        val wasClaimed = claimed
        val connectionChanged = prevHost !== host || currentConnectionEpoch != connectionEpoch

        targetGen += 1L
        pendingModelSwitchCount = 0
        reprepareAttempts = 0
        if (connectionChanged) {
            prepareUnsupported = false
        }
        if (scopeChanged) selectedProvider = null
        dropPreparation()
        claimed = false

        currentHost = host
        if (!waiting) {
            currentAgentId = agentId
            currentLoginId = loginId
        }
        currentProjectPath = projectPath
        currentKey = nextKey
        currentOnline = isOnline
        currentConnectionEpoch = connectionEpoch

        val shouldPrepare = host != null &&
            !agentId.isNullOrBlank() &&
            isOnline &&
            nextKey != null &&
            !prepareUnsupported

        // Clear local prepared references before releasing the previous claim so the host state
        // observer never treats our own target switch as an unexpected host eviction.
        _state.update { cur ->
            cur.copy(
                targetKey = nextKey,
                preparedForKey = null,
                preparedSessionId = null,
                preparing = shouldPrepare,
                refreshingModelOptions = false,
                optionPicks = when {
                    scopeChanged -> emptyMap()
                    shouldPrepare -> cur.manualPicks + cur.optionPicks
                    else -> cur.optionPicks
                },
                manualPicks = if (scopeChanged) emptyMap() else cur.manualPicks,
                draftEffortId = if (scopeChanged) null else cur.draftEffortId,
                error = null,
                outOfTime = false,
            )
        }

        if (wasClaimed && prevHost != null && prevKey != null) {
            prevHost.releasePrepared(prevKey)
        }

        if (prevHost !== host || (host != null && hostObserverJob == null)) {
            hostObserverJob?.cancel()
            hostObserverJob = host?.let { observeHostPrepared(it) }
        }

        if (shouldPrepare) {
            val activeHost = requireNotNull(host)
            val activeAgentId = requireNotNull(agentId)
            val activeKey = requireNotNull(nextKey)
            activeHost.claimPrepared(activeKey)
            claimed = true
            openPrepared(
                host = activeHost,
                agentId = activeAgentId,
                projectPath = projectPath,
                key = activeKey,
                gen = targetGen,
                isRecovery = false,
            )
        }
    }

    /** Records an option pick optimistically and forwards it to the prepared session when ready. */
    fun pickOption(
        host: HostModel?,
        agentId: String?,
        optionId: String,
        value: ConfigValue,
        draftEffort: Boolean = false,
    ) {
        if (disposed) return
        val expectedKey = currentKey
        val hostState = host?.state?.value
        val activeOptions = resolveNewSessionOptions(
            prepared = hostState?.prepared,
            preparedForKey = _state.value.preparedForKey,
            expectedKey = expectedKey,
            agentId = agentId,
            agentOptions = hostState?.agentOptions.orEmpty(),
            picks = _state.value.optionPicks,
        )
        val agentEntry = hostState?.agentOptions?.firstOrNull { it.agentId == agentId }
        val levels = agentEntry?.levels.orEmpty()
        val noLevels = agentEntry?.noLevels.orEmpty()
        val before = _state.value.optionPicks
        val previousEffort = draftEffortId
        val nextEffort = if (draftEffort) optionId else previousEffort?.takeUnless { it == optionId }
        val nextPicks = applyConfigOptionPick(
            picks = if (previousEffort != null) before - previousEffort else before,
            options = activeOptions,
            levels = levels,
            noLevels = noLevels,
            optionId = optionId,
            value = value,
        ).toMutableMap()
        if (nextEffort != null && !draftEffort) {
            before[nextEffort]?.let { nextPicks[nextEffort] = it }
        }
        val isModelPick = activeOptions.firstOrNull { it.id == optionId }
            ?.let { it.category == ConfigOption.Category.MODEL && !it.isBoolean } == true

        _state.update {
            it.copy(
                optionPicks = nextPicks,
                manualPicks = (it.manualPicks - (before.keys - nextPicks.keys)) + nextPicks,
                draftEffortId = nextEffort,
                error = null,
            )
        }

        val sessionId = _state.value.matchedPreparedId(expectedKey)
        if (host != null && host === currentHost && sessionId != null) {
            if (draftEffort) return
            reprepareAttempts = 0
            val gen = targetGen
            enqueueSetOption(
                host = host,
                sessionId = sessionId,
                gen = gen,
                optionId = optionId,
                value = value,
                isModelPick = isModelPick,
            )
            if (isModelPick) {
                // Forward any carried effort pick that changed when reconciling for the new model.
                for ((carriedId, carriedVal) in nextPicks) {
                    if (carriedId == optionId) continue
                    val prevVal = before[carriedId]
                    if (prevVal != null && prevVal != carriedVal) {
                        enqueueSetOption(
                            host = host,
                            sessionId = sessionId,
                            gen = gen,
                            optionId = carriedId,
                            value = carriedVal,
                            isModelPick = false,
                        )
                    }
                }
            }
        } else if (host != null && host === currentHost && sessionId == null) {
            maybeStartRecoveryPrepareForUserAction(host)
        }
    }

    /** Updates the draft provider on the prepared session, recovering cleanly if it was dropped. */
    fun setProvider(
        host: HostModel?,
        provider: SessionProviderArg,
    ) {
        if (disposed) return
        selectedProvider = provider
        if (provider is SessionProviderArg.Provider) {
            draftEffortId?.let { id ->
                _state.update {
                    it.copy(optionPicks = it.optionPicks - id, manualPicks = it.manualPicks - id, draftEffortId = null)
                }
            }
        }
        _state.update { it.copy(error = null) }
        if (host == null || host !== currentHost) return
        val sessionId = _state.value.matchedPreparedId(currentKey)
        if (sessionId != null) {
            reprepareAttempts = 0
            enqueueSetProvider(
                host = host,
                sessionId = sessionId,
                gen = targetGen,
                provider = provider,
            )
        } else {
            maybeStartRecoveryPrepareForUserAction(host)
        }
    }

    /** Prepares again after the computer left the last try unanswered. */
    fun retry() {
        currentHost?.let(::maybeStartRecoveryPrepareForUserAction)
    }

    /**
     * The form holds its selections while sending. Replies can still remove refused picks. Null when the
     * computer did not answer in time: its saved list may lack what was picked, so nothing is sent.
     */
    suspend fun optionsForStart(
        host: HostModel,
        key: String?,
        agentId: String,
        provider: SessionProviderArg?,
        role: String?,
        hints: RoleSuggests?,
    ): NewSessionStartOptions? {
        val picked = _state.value.optionPicks.keys.any { it != draftEffortId }
        if (_state.value.outOfTime) {
            _state.update { it.copy(outOfTime = false) }
            if (picked && (replacing || role != null)) maybeStartRecoveryPrepareForUserAction(host)
        }
        if (role != null && picked) prepareWait?.join()
        if (!awaitSettled()) return null
        val prepared = _state.value
        val sessionId = prepared.matchedPreparedId(key)
        val id = prepared.draftEffortId
        val value = id?.let { prepared.optionPicks[it] }
        if (role == null && id != null && value != null && sessionId != null && currentHost === host) {
            // Explicit adoption ignores create options. Apply only an exact match on the live model.
            val live = host.state.value
            val session = live.prepared?.takeIf { it.id == sessionId && it.provider == null }
            val level = session?.prepared?.config?.firstOrNull {
                it.id == id && it.category == ConfigOption.Category.THOUGHT_LEVEL
            }
            if (level != null && level.takes(value) && newSessionProvider(provider, live, agentId) == null) {
                pickOption(host, agentId, id, value)
                if (!awaitSettled()) return null
            }
        }
        val latest = _state.value
        if (latest.outOfTime) return null
        val state = host.state.value
        val draft = resolveDraftOptions(state, latest, key, agentId, newSessionProvider(provider, state, agentId), hints)
        val usedConfig = draft.config.filterNot { it.id == draft.cachedEffortId }
        val options = usedConfig.startValues(draft.picks)
        val pickedOptions = if (key == latest.targetKey) {
            LinkedHashMap(latest.manualPicks).apply { putAll(latest.optionPicks) }
        } else {
            emptyMap()
        }
        return NewSessionStartOptions(options, latest.matchedPreparedId(key), pickedOptions, usedConfig)
    }

    /**
     * Waits until all queued `sessions.setConfigOption` and recovery calls settle. False when those queued
     * at one time take too long, which is counted apart from the limit of a preparation.
     */
    suspend fun awaitSettled(): Boolean {
        while (true) {
            val snapshot = synchronized(inFlightOptionJobs) { inFlightOptionJobs.toList() }
            if (snapshot.isEmpty()) return true
            withTimeoutOrNull(limitMs) { snapshot.joinAll() } ?: return false
        }
    }

    /** Marks the prepared session as adopted by `sessions.create` so disposal does not discard it. */
    fun markAdopted(host: HostModel, sessionId: String) {
        _state.update { cur ->
            if (cur.preparedSessionId == sessionId) {
                cur.copy(preparedForKey = null, preparedSessionId = null)
            } else {
                cur
            }
        }
        host.adoptPrepared(sessionId)
    }

    /** Releases the current prepared-session claim when New Session leaves the screen. */
    fun dispose() {
        if (disposed) return
        disposed = true
        targetGen += 1L
        hostObserverJob?.cancel()
        hostObserverJob = null
        dropPreparation()
        _state.update {
            it.copy(
                preparedForKey = null,
                preparedSessionId = null,
                preparing = false,
                refreshingModelOptions = false,
            )
        }
        releaseCurrentClaim()
    }

    private fun releaseCurrentClaim() {
        if (!claimed) return
        val host = currentHost
        val key = currentKey
        claimed = false
        if (host != null && key != null) {
            host.releasePrepared(key)
        }
    }

    private fun canAttemptPrepare(host: HostModel): Boolean =
        !disposed &&
            !prepareUnsupported &&
            currentOnline &&
            (host.remote == null || host.isOnline) &&
            currentKey != null &&
            !currentAgentId.isNullOrBlank()

    /** Stops waiting for the current request. A session it still opens is discarded. */
    private fun dropPreparation() {
        prepareLimit?.cancel()
        prepareLimit = null
        prepareJob?.cancel()
        prepareJob = null
        prepareWait?.complete()
        prepareWait = null
    }

    private fun onLimit() {
        // Writes may still run, and a session lost with them is then not prepared once more.
        if (!_state.value.preparing) return
        targetGen += 1L
        _state.update {
            it.copy(preparing = false, error = YuyuStrings.t("Could not prepare session"), outOfTime = true)
        }
        dropPreparation()
    }

    /** A preparation ends once its session is open and what was picked meanwhile is written to it. */
    private fun endPreparation() {
        if (_state.value.preparing || synchronized(inFlightOptionJobs) { inFlightOptionJobs.isNotEmpty() }) return
        prepareLimit?.cancel()
        prepareLimit = null
    }

    private fun track(job: Job) {
        synchronized(inFlightOptionJobs) { inFlightOptionJobs.add(job) }
        job.invokeOnCompletion {
            synchronized(inFlightOptionJobs) { inFlightOptionJobs.remove(job) }
            endPreparation()
        }
    }

    private fun maybeStartRecoveryPrepareForUserAction(host: HostModel) {
        if (_state.value.preparing || !canAttemptPrepare(host)) return
        val key = currentKey ?: return
        val agentId = currentAgentId ?: return
        dropPreparation()
        reprepareAttempts = 0
        if (!claimed) {
            host.claimPrepared(key)
            claimed = true
        }
        _state.update { it.copy(preparing = true, error = null, outOfTime = false) }
        openPrepared(
            host = host,
            agentId = agentId,
            projectPath = currentProjectPath,
            key = key,
            gen = targetGen,
            isRecovery = true,
        )
    }

    private fun observeHostPrepared(host: HostModel): Job = scope.launch {
        host.state.collect { hostState ->
            if (disposed || currentHost !== host) return@collect
            val cur = _state.value
            val activeId = cur.preparedSessionId ?: return@collect
            val activeKey = cur.preparedForKey ?: return@collect
            if (activeKey != currentKey) return@collect
            if (hostState.prepared?.id != activeId) {
                handleDroppedPrepared(
                    host = host,
                    droppedSessionId = activeId,
                    gen = targetGen,
                    cause = null,
                )
            }
        }
    }

    private fun handleDroppedPrepared(
        host: HostModel,
        droppedSessionId: String,
        gen: Long,
        cause: Throwable?,
    ) {
        if (disposed || gen != targetGen || currentHost !== host) return
        if (_state.value.preparedSessionId != droppedSessionId) return

        val restoredPicks = LinkedHashMap(_state.value.manualPicks).apply {
            putAll(_state.value.optionPicks)
        }
        replacing = true
        val late = prepareLimit?.isCompleted == true
        val canRetry = canAttemptPrepare(host) && reprepareAttempts < maxReprepareAttempts && !late
        val surfacedError = if (!canRetry && !prepareUnsupported && currentOnline && (host.remote == null || host.isOnline)) {
            cause?.message?.takeIf { !late && it.isNotBlank() }
                ?: YuyuStrings.t("Could not prepare session")
        } else {
            null
        }

        _state.update { cur ->
            if (cur.preparedSessionId != droppedSessionId) return@update cur
            cur.copy(
                preparedForKey = null,
                preparedSessionId = null,
                preparing = canRetry,
                optionPicks = restoredPicks,
                error = surfacedError,
                outOfTime = late,
            )
        }
        host.invalidatePrepared(droppedSessionId)

        if (canRetry) {
            reprepareAttempts += 1
            val key = currentKey ?: return
            val agentId = currentAgentId ?: return
            if (!claimed) {
                host.claimPrepared(key)
                claimed = true
            }
            openPrepared(
                host = host,
                agentId = agentId,
                projectPath = currentProjectPath,
                key = key,
                gen = gen,
                isRecovery = true,
            )
        }
    }

    private fun openPrepared(
        host: HostModel,
        agentId: String,
        projectPath: String?,
        key: String,
        gen: Long,
        isRecovery: Boolean,
    ) {
        val sent = _state.value.optionPicks.filterKeys { it != draftEffortId }
        val sentProvider = selectedProvider
        val wait = Job()
        prepareWait = wait
        replacing = isRecovery
        if (prepareLimit == null) {
            prepareLimit = scope.launch {
                delay(limitMs)
                onLimit()
            }
        }
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val effectiveProvider = sentProvider
                ?: host.defaultProviderView(agentId)?.let { SessionProviderArg.Provider(it) }
            fun current(): Boolean = !disposed && gen == targetGen && currentKey == key &&
                (currentChoice == null || sessionStartAgent(host.state.value, agentId, currentChoice) == agentId)
            // Run non-cancellably so a session opened while the user switches away is always discarded.
            val prepareResult = withContext(NonCancellable) {
                runCatching {
                    if (!current()) return@runCatching null
                    host.client.prepareSession(
                        agentId = agentId,
                        projectPath = projectPath,
                        options = sent,
                        provider = effectiveProvider,
                    )
                }
            }
            val summary = prepareResult.getOrNull()
            if (summary == null) {
                val err = prepareResult.exceptionOrNull()
                if (err?.isPrepareMethodUnsupported() == true) {
                    prepareUnsupported = true
                }
                if (!disposed && gen == targetGen && currentKey == key) {
                    val surfacedError = if (isRecovery && err?.isPrepareMethodUnsupported() != true) {
                        err?.message?.takeIf { it.isNotBlank() }
                            ?: YuyuStrings.t("Could not prepare session")
                    } else {
                        null
                    }
                    _state.update { it.copy(preparing = false, error = surfacedError) }
                }
                return@launch
            }
            if (!current()) {
                if (gen == targetGen && currentKey == key) _state.update { it.copy(preparing = false) }
                // The computer holds one session for a target, so a newer request for it gets this one too.
                val shared = currentKey == key &&
                    _state.value.let { it.preparing || it.preparedSessionId == summary.id }
                if (!shared && !host.preparedClaimedByOthers(key)) {
                    withContext(NonCancellable) {
                        runCatching { host.client.discardSession(summary.id) }
                    }
                }
                return@launch
            }

            host.holdPrepared(summary, key)
            val liveConfig = summary.prepared?.config.orEmpty()
            val pendingToFlush = LinkedHashMap<String, ConfigValue>()
            _state.update { cur ->
                val remaining = LinkedHashMap<String, ConfigValue>()
                for ((optId, pickedVal) in cur.optionPicks) {
                    if (optId == draftEffortId) {
                        remaining[optId] = pickedVal
                        continue
                    }
                    val sentVal = sent[optId]
                    val liveOpt = liveConfig.firstOrNull { it.id == optId }
                    if (liveConfig.isNotEmpty()) {
                        if (liveOpt != null && liveOpt.value == pickedVal) {
                            // Already included in `sessions.prepare` and reflected by the prepared session.
                            continue
                        }
                        if (liveOpt == null && sentVal == pickedVal) {
                            // Not exposed by this prepared session after sending it in `sessions.prepare`.
                            continue
                        }
                    }
                    remaining[optId] = pickedVal
                    if (sentVal != pickedVal || (liveOpt != null && liveOpt.value != pickedVal)) {
                        pendingToFlush[optId] = pickedVal
                    }
                }
                cur.copy(
                    preparedForKey = key,
                    preparedSessionId = summary.id,
                    preparing = false,
                    optionPicks = remaining,
                    error = null,
                )
            }

            // Catch any concurrent removal that landed while publishing the prepared summary.
            if (host.state.value.prepared?.id != summary.id) {
                handleDroppedPrepared(
                    host = host,
                    droppedSessionId = summary.id,
                    gen = gen,
                    cause = null,
                )
                return@launch
            }

            val latestProvider = selectedProvider
            if (latestProvider != null && latestProvider != sentProvider) {
                enqueueSetProvider(
                    host = host,
                    sessionId = summary.id,
                    gen = gen,
                    provider = latestProvider,
                )
            }

            if (pendingToFlush.isNotEmpty()) {
                val orderedIds = orderStartOptionIds(liveConfig, pendingToFlush.keys)
                for (optId in orderedIds) {
                    val value = pendingToFlush[optId] ?: continue
                    val isModel = liveConfig.firstOrNull { it.id == optId }
                        ?.let { it.category == ConfigOption.Category.MODEL && !it.isBoolean } == true
                    enqueueSetOption(
                        host = host,
                        sessionId = summary.id,
                        gen = gen,
                        optionId = optId,
                        value = value,
                        isModelPick = isModel,
                    )
                }
            }
        }
        prepareJob = job
        if (isRecovery) track(wait)
        job.invokeOnCompletion {
            wait.complete()
            endPreparation()
        }
        job.start()
    }

    private fun enqueueSetOption(
        host: HostModel,
        sessionId: String,
        gen: Long,
        optionId: String,
        value: ConfigValue,
        isModelPick: Boolean,
    ) {
        if (isModelPick) {
            pendingModelSwitchCount += 1
            _state.update { it.copy(refreshingModelOptions = true) }
        }
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                optionQueueMutex.withLock {
                    fun stale() = disposed || gen != targetGen ||
                        _state.value.preparedSessionId != sessionId || optionId == draftEffortId
                    if (stale()) return@withLock
                    val result = runCatching {
                        host.client.setConfigOption(sessionId, optionId, value)
                    }
                    if (stale()) return@withLock
                    if (result.isSuccess) {
                        reprepareAttempts = 0
                        val liveConfig = host.state.value.prepared
                            ?.takeIf { it.id == sessionId }
                            ?.prepared
                            ?.config
                            .orEmpty()
                        if (liveConfig.isNotEmpty()) {
                            _state.update { cur ->
                                val nextPicks = cur.optionPicks.filter { (key, pendingVal) ->
                                    if (key == draftEffortId) return@filter true
                                    val opt = liveConfig.firstOrNull { it.id == key }
                                    if (key == optionId && pendingVal == value) {
                                        // Settle once the prepared config reflects the value or drops the option.
                                        return@filter opt != null && opt.value != value
                                    }
                                    if (opt != null && opt.value == pendingVal) return@filter false
                                    if (isModelPick && opt == null && ConfigOption.isSpeedOptionId(key)) {
                                        // Keep cross-form speed picks only if a peer speed option exists and maps cleanly.
                                        val peer = liveConfig.firstOrNull { it.isSpeedOption }
                                        val mapped = peer?.let { resolveCrossSpeedPick(it, mapOf(key to pendingVal)) }
                                        return@filter peer != null &&
                                            peer.id !in cur.optionPicks &&
                                            mapped != null &&
                                            mapped != peer.value
                                    }
                                    true
                                }
                                cur.copy(optionPicks = nextPicks, error = null)
                            }
                        } else {
                            _state.update { it.copy(error = null) }
                        }
                    } else {
                        val err = result.exceptionOrNull()
                        if (err?.isPreparedSessionNotFound() == true) {
                            handleDroppedPrepared(
                                host = host,
                                droppedSessionId = sessionId,
                                gen = gen,
                                cause = err,
                            )
                        } else {
                            // Roll back the optimistic pick if the host refused it on a live session.
                            _state.update { cur ->
                                val pending = if (cur.optionPicks[optionId] == value) {
                                    cur.optionPicks - optionId
                                } else {
                                    cur.optionPicks
                                }
                                val manual = if (cur.manualPicks[optionId] == value) {
                                    cur.manualPicks - optionId
                                } else {
                                    cur.manualPicks
                                }
                                cur.copy(optionPicks = pending, manualPicks = manual)
                            }
                        }
                    }
                }
            } finally {
                if (isModelPick) {
                    pendingModelSwitchCount = (pendingModelSwitchCount - 1).coerceAtLeast(0)
                    if (!disposed && pendingModelSwitchCount == 0) {
                        _state.update { it.copy(refreshingModelOptions = false) }
                    }
                }
            }
        }
        track(job)
        job.start()
    }

    private fun enqueueSetProvider(
        host: HostModel,
        sessionId: String,
        gen: Long,
        provider: SessionProviderArg,
    ) {
        val job = scope.launch(start = CoroutineStart.LAZY) {
            optionQueueMutex.withLock {
                if (disposed || gen != targetGen || _state.value.preparedSessionId != sessionId) {
                    return@withLock
                }
                val result = runCatching {
                    host.client.setSessionProvider(
                        sessionId = sessionId,
                        provider = provider.viewOrNull,
                        sameProtocol = false,
                    )
                }
                if (disposed || gen != targetGen || _state.value.preparedSessionId != sessionId) {
                    return@withLock
                }
                if (result.isSuccess) {
                    reprepareAttempts = 0
                    _state.update { it.copy(error = null) }
                } else {
                    val err = result.exceptionOrNull()
                    if (err?.isPreparedSessionNotFound() == true) {
                        handleDroppedPrepared(
                            host = host,
                            droppedSessionId = sessionId,
                            gen = gen,
                            cause = err,
                        )
                    }
                }
            }
        }
        track(job)
        job.start()
    }
}
