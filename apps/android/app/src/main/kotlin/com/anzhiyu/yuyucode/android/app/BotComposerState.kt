package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.ui.composer.ComposerAttachmentUploadRequest
import com.anzhiyu.yuyucode.android.ui.composer.PendingComposerUpload
import com.anzhiyu.yuyucode.android.ui.composer.formatAttachmentBatchError
import com.anzhiyu.yuyucode.android.ui.composer.planAttachmentBatch
import com.anzhiyu.yuyucode.android.ui.composer.splitModelChoice
import com.anzhiyu.yuyucode.android.ui.session.createImageThumbnailDataUrl
import com.anzhiyu.yuyucode.kit.client.addAttachment
import com.anzhiyu.yuyucode.kit.client.removeAttachment
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatStart
import com.anzhiyu.yuyucode.kit.model.BotPermissionMode
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.UnsentMessage
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.applyConfigOptionPick

/**
 * Resolves the config options displayed in a Bot conversation's model picker.
 *
 * When the Bot already has an active main session with live [sessionOptions], those session
 * options are returned directly so per-conversation model switches reflect the session state.
 * Before the main session is created (or before its snapshot arrives), options are derived from
 * [agentOptions] using the Bot's configured default model/effort overlaid with any local
 * [preSessionPicks] chosen for this conversation without mutating global Bot settings.
 */
internal fun resolveBotComposerOptions(
    bot: BotView,
    sessionOptions: List<ConfigOption>,
    agentOptions: List<AgentOptions>,
    preSessionPicks: Map<String, ConfigValue> = emptyMap(),
    preSessionAgentId: String? = null,
): List<ConfigOption> {
    if (sessionOptions.isNotEmpty()) {
        return sessionOptions.filterNot { it.category == ConfigOption.Category.MODE }
    }
    val effectiveAgentId = preSessionAgentId?.takeIf { it.isNotBlank() } ?: bot.agentId
    val usesBotDefaults = effectiveAgentId == bot.agentId
    val entry = agentOptions.firstOrNull { it.agentId == effectiveAgentId } ?: return emptyList()
    val picks = LinkedHashMap<String, ConfigValue>()

    val modelOption = entry.config.firstOrNull {
        it.category == ConfigOption.Category.MODEL && !it.isBoolean
    }
    val botModel = if (usesBotDefaults) bot.model?.takeIf { it.isNotBlank() } else null
    if (botModel != null && modelOption != null) {
        picks[modelOption.id] = ConfigValue.Text(botModel)
    }

    val pickedModel = modelOption?.id?.let { (preSessionPicks[it] as? ConfigValue.Text)?.value }
        ?.takeIf { it.isNotBlank() }
    val rememberedModel = if (!usesBotDefaults && modelOption != null) {
        (entry.remembered[modelOption.id] as? ConfigValue.Text)?.value?.takeIf { it.isNotBlank() }
    } else {
        null
    }
    val effectiveModel = pickedModel
        ?: botModel
        ?: rememberedModel
        ?: (modelOption?.value as? ConfigValue.Text)?.value

    val baseEffortOption = entry.config.firstOrNull {
        it.category == ConfigOption.Category.THOUGHT_LEVEL && !it.isBoolean
    }
    val modelEffortOption = entry.effortOption(effectiveModel)
    val thoughtLevelIds = entry.thoughtLevelIds

    val botEffort = if (usesBotDefaults) bot.effort?.takeIf { it.isNotBlank() } else null
    if (botEffort != null && modelEffortOption != null) {
        val candidate = ConfigValue.Text(botEffort)
        if (modelEffortOption.takes(candidate)) {
            picks[modelEffortOption.id] = candidate
            if (baseEffortOption != null && baseEffortOption.id != modelEffortOption.id) {
                picks[baseEffortOption.id] = candidate
            }
        }
    }

    for ((id, value) in preSessionPicks) {
        val isEffortPick = id in thoughtLevelIds
        if (isEffortPick && (modelEffortOption == null || !modelEffortOption.takes(value))) {
            continue
        }
        picks[id] = value
    }

    return entry.startConfig(picks).filter { option ->
        option.category == ConfigOption.Category.MODEL ||
            option.category == ConfigOption.Category.MODEL_CONFIG ||
            option.category == ConfigOption.Category.THOUGHT_LEVEL ||
            option.isSpeedSelect ||
            option.isBoolean
    }
}

/**
 * Formats the active model label shown inside the Bot composer's model trigger pill.
 * Falls back gracefully to the Bot's configured model (when using the Bot's default agent)
 * or the effective agent's display name when options have not loaded or the computer is offline.
 */
internal fun resolveBotActiveModelLabel(
    bot: BotView,
    options: List<ConfigOption>,
    agentDisplayName: String?,
    effectiveAgentId: String = bot.agentId,
): String {
    val modelOption = options.firstOrNull {
        it.category == ConfigOption.Category.MODEL && !it.isBoolean
    }
    if (modelOption != null) {
        val curVal = (modelOption.value as? ConfigValue.Text)?.value
        val choice = modelOption.choices?.firstOrNull { it.value == curVal }
        val resolved = if (choice != null) splitModelChoice(choice).first else modelOption.valueName
        if (resolved.isNotBlank()) return resolved
    }
    val fallbackBotModel = if (effectiveAgentId == bot.agentId) {
        bot.model?.takeIf { it.isNotBlank() }
    } else {
        null
    }
    return fallbackBotModel
        ?: agentDisplayName?.takeIf { it.isNotBlank() }
        ?: effectiveAgentId
}

/**
 * Resolves the native Permission Mode [ConfigOption] for a Bot conversation, using live session
 * options when available or deriving defaults from [agentOptions] + [BotPermissionMode.defaultMode]
 * prior to the first message.
 */
internal fun resolveBotModeOption(
    bot: BotView,
    chat: BotChat?,
    sessionOptions: List<ConfigOption>,
    agentOptions: List<AgentOptions>,
    preSessionPicks: Map<String, ConfigValue> = emptyMap(),
    preSessionAgentId: String? = null,
): ConfigOption? {
    val liveMode = sessionOptions.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    if (liveMode != null) return liveMode
    val effectiveAgentId = preSessionAgentId?.takeIf { it.isNotBlank() } ?: bot.agentId
    val entry = agentOptions.firstOrNull { it.agentId == effectiveAgentId } ?: return null
    val baseMode = entry.config.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
        ?: return null
    val choices = baseMode.choices.orEmpty()
    val picked = (preSessionPicks[baseMode.id] as? ConfigValue.Text)?.value
    val ceiling = bot.chatCeiling(chat)
    val effectiveValue = when {
        picked != null && BotPermissionMode.isAllowed(effectiveAgentId, picked, ceiling) -> picked
        else -> BotPermissionMode.defaultMode(choices, bot.effectiveChatLevel(chat))
            ?: (baseMode.value as? ConfigValue.Text)?.value
    }
    if (effectiveValue == null) return baseMode
    return baseMode.copy(value = ConfigValue.Text(effectiveValue))
}

/** Resolved `start` payload and post-creation option picks for a Bot's opening turn. */
internal data class BotChatStartPlan(
    val start: BotChatStart?,
    val extraPostPicks: Map<String, ConfigValue>,
)

/**
 * Builds the [BotChatStart] payload and any remaining non-start config picks (such as speed or
 * feature switches) for a Bot's first message (`bots.sendMain` or `bots.sendChat`).
 */
internal fun buildBotChatStart(
    bot: BotView?,
    effectiveAgentId: String?,
    preSessionPicks: Map<String, ConfigValue>,
    agentOptions: List<AgentOptions>,
    preSessionProvider: SessionProviderArg? = null,
): BotChatStartPlan {
    val resolvedAgentId = effectiveAgentId?.takeIf { it.isNotBlank() } ?: bot?.agentId
    val entry = resolvedAgentId?.let { id -> agentOptions.firstOrNull { it.agentId == id } }
    val modelOpt = entry?.config?.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    val modeOpt = entry?.config?.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
    val pickedModel = when (preSessionProvider) {
        is SessionProviderArg.Provider -> AgentProviderRouting.encodeProviderModelChoice(
            preSessionProvider.view.providerId,
            preSessionProvider.view.model,
        )
        else -> modelOpt?.id?.let { (preSessionPicks[it] as? ConfigValue.Text)?.value }
            ?.takeIf { it.isNotBlank() }
    }
    val pickedEffort = entry?.thoughtLevelIds
        ?.firstNotNullOfOrNull { (preSessionPicks[it] as? ConfigValue.Text)?.value }
        ?.takeIf { it.isNotBlank() }
    val pickedMode = modeOpt?.id?.let { (preSessionPicks[it] as? ConfigValue.Text)?.value }
        ?.takeIf { it.isNotBlank() }
    val agentOverridden = resolvedAgentId != null && (bot == null || resolvedAgentId != bot.agentId)
    val start = if (agentOverridden || pickedModel != null || pickedEffort != null || pickedMode != null) {
        BotChatStart(
            agentId = resolvedAgentId,
            model = pickedModel,
            effort = pickedEffort,
            mode = pickedMode,
        )
    } else {
        null
    }
    val extraPostPicks = preSessionPicks.filterKeys { key ->
        key != modelOpt?.id && key != modeOpt?.id && key !in (entry?.thoughtLevelIds ?: emptySet())
    }
    return BotChatStartPlan(start = start, extraPostPicks = extraPostPicks)
}

/** Local composer state held for a Bot conversation before its first session exists. */
data class BotPreSessionState(
    val draft: String = "",
    val attachments: List<Attachment> = emptyList(),
    val uploading: Int = 0,
    /** Lightweight metadata for in-flight uploads so images can open before upload finishes. */
    val uploadingAttachments: List<PendingComposerUpload> = emptyList(),
    /** Optional local content URIs for uploaded draft images (never retains raw image bytes). */
    val attachmentPreviewUris: Map<String, String> = emptyMap(),
    val attachmentErrors: List<String> = emptyList(),
    /** Failed first-message attempts preserved when the composer already holds a new draft. */
    val unsent: List<UnsentMessage> = emptyList(),
    /** Optional per-conversation agent override chosen before the first message; null uses `bot.agentId`. */
    val agentId: String? = null,
    val preSessionPicks: Map<String, ConfigValue> = emptyMap(),
    val provider: SessionProviderArg? = null,
    val sending: Boolean = false,
) {
    /** True when the composer holds text or at least one uploaded attachment ready to send. */
    val hasPayload: Boolean
        get() = draft.isNotBlank() || attachments.isNotEmpty()

    /** Effective agent ID that will start this conversation when the first message is sent. */
    fun effectiveAgentId(bot: BotView): String =
        agentId?.takeIf { it.isNotBlank() } ?: bot.agentId
}

/**
 * State controller for a Bot conversation's first-message composer (before `bot.mainSessionId`
 * exists): manages multi-select attachment uploads, per-item removal, validation error notices,
 * failed first-message retry items, temporary per-conversation model overrides, and opening
 * `bots.sendMain` / `bots.sendChat` dispatch.
 *
 * Once `bot.mainSessionId` is created, `BotChatScreen` delegates composer text, attachments, and
 * model selection directly to the backing `SessionModel` so all session semantics match iOS and
 * Desktop. Neither path ever mutates the Bot's global configuration (`bots.update`).
 */
class BotComposerController(
    val botId: String,
    private val host: HostModel,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) {
    private data class PendingFirstSend(
        val chatId: String?,
        val startPlan: BotChatStartPlan,
    )

    private val scope = CoroutineScope(SupervisorJob() + host.dispatcher)
    private val _state = MutableStateFlow(BotPreSessionState())
    val state: StateFlow<BotPreSessionState> = _state.asStateFlow()
    private val uploadHandoffLock = Any()
    private var uploadHandoffSessionId: String? = null
    private val pendingUnsent = LinkedHashMap<String, PendingFirstSend>()
    private val completedUploads = LinkedHashMap<String, Attachment>()

    /** Returns the uploaded [Attachment] for an in-flight upload that finished while the viewer was open. */
    fun completedAttachmentForUpload(localId: String): Attachment? =
        synchronized(uploadHandoffLock) { completedUploads[localId] }

    fun updateDraft(text: String) {
        _state.update { it.copy(draft = text) }
    }

    /** Appends [text] after any existing unsent pre-session draft without erasing what the user typed. */
    fun appendToDraft(text: String) {
        if (text.isBlank()) return
        _state.update { cur ->
            val next = if (cur.draft.isBlank()) text else cur.draft.trimEnd() + "\n" + text
            cur.copy(draft = next)
        }
    }

    /**
     * Moves any pre-session draft text, uploaded attachments, and failed unsent items into
     * [sessionModel], clearing them from pre-session state so [dispose] will not delete
     * transferred attachments on the host. When [armUploadHandoff] is true and pre-session uploads
     * are still in flight, those completions are forwarded directly to [sessionModel] once they
     * finish.
     */
    fun migrateDraftTo(sessionModel: SessionModel, armUploadHandoff: Boolean = false) {
        val pending = synchronized(uploadHandoffLock) {
            val snapshot = _state.getAndUpdate { cur ->
                if (cur.draft.isEmpty() && cur.attachments.isEmpty() && cur.unsent.isEmpty()) {
                    cur
                } else {
                    cur.copy(
                        draft = "",
                        attachments = emptyList(),
                        attachmentPreviewUris = emptyMap(),
                        attachmentErrors = emptyList(),
                        unsent = emptyList(),
                    )
                }
            }
            if (snapshot.unsent.isNotEmpty()) {
                snapshot.unsent.forEach { pendingUnsent.remove(it.id) }
            }
            if (armUploadHandoff && snapshot.uploading > 0) {
                uploadHandoffSessionId = sessionModel.ref.sessionId
            }
            snapshot
        }
        if (pending.draft.isNotEmpty() || pending.attachments.isNotEmpty() || pending.unsent.isNotEmpty()) {
            sessionModel.adoptPreSessionDraft(
                text = pending.draft,
                attachments = pending.attachments,
                unsent = pending.unsent,
                previewUris = pending.attachmentPreviewUris,
            )
        }
    }

    fun dismissAttachmentErrors() {
        _state.update { it.copy(attachmentErrors = emptyList()) }
    }

    /**
     * Switches the pre-session agent override for this Bot conversation without mutating global
     * Bot settings, clearing incompatible model/effort/mode picks from the previous agent.
     */
    fun selectPreSessionAgent(
        targetAgentId: String,
        bot: BotView,
        agentOptions: List<AgentOptions> = host.state.value.agentOptions,
    ) {
        val cleaned = targetAgentId.trim()
        if (cleaned.isEmpty()) return
        _state.update { cur ->
            val currentEffective = cur.effectiveAgentId(bot)
            if (cleaned == currentEffective) return@update cur
            val nextOverride = cleaned.takeIf { it != bot.agentId }
            cur.copy(
                agentId = nextOverride,
                preSessionPicks = emptyMap(),
                provider = null,
            )
        }
        if (host.isOnline && agentOptions.none { it.agentId == cleaned }) {
            scope.launch { host.refreshAgentOptions() }
        }
    }

    /**
     * Stages a temporary model or model-option override for the upcoming Bot conversation without
     * overwriting the Bot's global default configuration.
     */
    fun pickPreSessionOption(
        optionId: String,
        value: ConfigValue,
        agentId: String,
        agentOptions: List<AgentOptions>,
    ) {
        _state.update { cur ->
            val entry = agentOptions.firstOrNull { it.agentId == agentId }
            val next = if (entry != null) {
                applyConfigOptionPick(
                    picks = cur.preSessionPicks,
                    options = entry.startConfig(cur.preSessionPicks),
                    levels = entry.levels.orEmpty(),
                    optionId = optionId,
                    value = value,
                    noLevels = entry.noLevels.orEmpty(),
                )
            } else {
                LinkedHashMap(cur.preSessionPicks).apply { put(optionId, value) }
            }
            cur.copy(preSessionPicks = next)
        }
    }

    /**
     * Stages a custom model provider or official model override before the Bot's first message,
     * respecting per-agent `officialDisabled` settings.
     */
    fun pickPreSessionProvider(
        selection: ModelPickerProviderSelection,
        agentId: String,
        agentOptions: List<AgentOptions>,
    ) {
        if (selection.provider == null && host.isOfficialDisabled(agentId)) return
        val entry = agentOptions.firstOrNull { it.agentId == agentId }
        val modelOpt = entry?.config?.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
        if (selection.provider != null) {
            val view = SessionProviderView(
                providerId = selection.provider.id,
                model = selection.modelId,
                protocol = selection.protocol,
            )
            _state.update { cur ->
                val cleanedPicks = if (modelOpt != null) cur.preSessionPicks - modelOpt.id else cur.preSessionPicks
                cur.copy(
                    provider = SessionProviderArg.Provider(view),
                    preSessionPicks = cleanedPicks,
                )
            }
        } else {
            _state.update { cur ->
                val nextPicks = if (modelOpt != null) {
                    applyConfigOptionPick(
                        picks = cur.preSessionPicks,
                        options = entry.startConfig(cur.preSessionPicks),
                        levels = entry.levels.orEmpty(),
                        optionId = modelOpt.id,
                        value = ConfigValue.Text(selection.modelId),
                        noLevels = entry.noLevels.orEmpty(),
                    )
                } else {
                    cur.preSessionPicks
                }
                cur.copy(
                    provider = SessionProviderArg.Official,
                    preSessionPicks = nextPicks,
                )
            }
        }
    }

    /**
     * Uploads a multi-selected batch of images or files sequentially for the Bot's first message.
     * Enforces the per-message attachment cap and keeps valid items if part of the batch fails.
     */
    fun attachBatch(
        loads: List<suspend () -> Triple<ByteArray, String, String>>,
        onAdded: () -> Unit = {},
    ) {
        attachPicked(
            requests = loads.map { load -> ComposerAttachmentUploadRequest(load = load) },
            onAdded = onAdded,
        )
    }

    /**
     * Uploads picked attachment requests sequentially while exposing lightweight preview metadata
     * so images can be opened in the full-screen viewer before upload completes.
     */
    fun attachPicked(
        requests: List<ComposerAttachmentUploadRequest>,
        onAdded: () -> Unit = {},
    ) {
        if (requests.isEmpty()) return
        if (!host.isOnline) {
            requests.forEach { runCatching { it.onFinished() } }
            val offlineMsg = YuyuStrings.t("Computer is offline")
            _state.update { it.copy(attachmentErrors = listOf(offlineMsg)) }
            host.reportActionError(offlineMsg)
            return
        }
        val cur = _state.value
        val plan = planAttachmentBatch(
            picked = requests,
            existingCount = cur.attachments.size,
            uploadingCount = cur.uploading,
        )
        requests.drop(plan.accepted.size).forEach { runCatching { it.onFinished() } }
        val initialErrors = listOfNotNull(plan.limitMessage)
        if (plan.accepted.isEmpty()) {
            if (initialErrors.isNotEmpty()) {
                _state.update { it.copy(attachmentErrors = initialErrors) }
                host.reportActionError(formatAttachmentBatchError(initialErrors))
            }
            return
        }
        val trackedPending = plan.accepted.mapNotNull { req ->
            if (req.isImage && !req.previewUri.isNullOrBlank()) req.toPendingUpload() else null
        }
        val batchLocalIds = plan.accepted.mapTo(HashSet()) { it.localId }
        synchronized(uploadHandoffLock) {
            if (_state.value.uploading == 0) {
                uploadHandoffSessionId = null
            }
            _state.update {
                it.copy(
                    uploading = it.uploading + plan.accepted.size,
                    uploadingAttachments = it.uploadingAttachments + trackedPending,
                    attachmentErrors = initialErrors,
                )
            }
        }
        scope.launch {
            var left = plan.accepted.size
            var addedCount = 0
            val errors = initialErrors.toMutableList()
            try {
                for (request in plan.accepted) {
                    val failure = uploadSingle(request)
                    if (failure == null) {
                        addedCount += 1
                    } else {
                        errors += failure
                    }
                    left -= 1
                    _state.update { state ->
                        state.copy(
                            uploading = (state.uploading - 1).coerceAtLeast(0),
                            uploadingAttachments = state.uploadingAttachments.filterNot { it.localId == request.localId },
                        )
                    }
                }
            } finally {
                synchronized(uploadHandoffLock) {
                    val updated = if (left > 0) {
                        _state.updateAndGet { state ->
                            state.copy(
                                uploading = (state.uploading - left).coerceAtLeast(0),
                                uploadingAttachments = state.uploadingAttachments.filterNot { it.localId in batchLocalIds },
                            )
                        }
                    } else {
                        _state.value
                    }
                    if (updated.uploading == 0) {
                        uploadHandoffSessionId = null
                    }
                }
            }
            if (addedCount > 0) {
                onAdded()
            }
            if (errors.isNotEmpty()) {
                val distinctErrors = errors.distinct()
                _state.update { it.copy(attachmentErrors = distinctErrors) }
                host.reportActionError(formatAttachmentBatchError(distinctErrors))
            }
        }
    }

    /** Adds one file and waits for it: null once the computer has it, otherwise the reason. */
    suspend fun attachNow(load: suspend () -> Triple<ByteArray, String, String>): String? {
        val cur = _state.value
        planAttachmentBatch(listOf(load), cur.attachments.size, cur.uploading).limitMessage?.let { return it }
        synchronized(uploadHandoffLock) {
            if (_state.value.uploading == 0) uploadHandoffSessionId = null
            _state.update { it.copy(uploading = it.uploading + 1) }
        }
        try {
            return uploadSingle(ComposerAttachmentUploadRequest(load = load))
        } finally {
            synchronized(uploadHandoffLock) {
                val left = _state.updateAndGet { it.copy(uploading = (it.uploading - 1).coerceAtLeast(0)) }.uploading
                if (left == 0) uploadHandoffSessionId = null
            }
        }
    }

    private suspend fun uploadSingle(request: ComposerAttachmentUploadRequest): String? =
        try {
            val (bytes, mimeType, name) = request.load()
            val thumb = if (host.dispatcher == Dispatchers.Unconfined) {
                createImageThumbnailDataUrl(bytes, mimeType)
            } else {
                withContext(Dispatchers.Default) { createImageThumbnailDataUrl(bytes, mimeType) }
            }
            if (mimeType.startsWith("image/", ignoreCase = true) && (thumb != null || !request.previewUri.isNullOrBlank())) {
                _state.update { state ->
                    val existing = state.uploadingAttachments.indexOfFirst { it.localId == request.localId }
                    val updatedEntry = PendingComposerUpload(
                        localId = request.localId,
                        name = name,
                        mimeType = mimeType,
                        isImage = true,
                        previewUri = request.previewUri,
                        thumb = thumb,
                    )
                    val nextList = if (existing >= 0) {
                        state.uploadingAttachments.toMutableList().apply { set(existing, updatedEntry) }
                    } else {
                        state.uploadingAttachments + updatedEntry
                    }
                    state.copy(uploadingAttachments = nextList)
                }
            }
            val record = host.client.addAttachment(bytes = bytes, mimeType = mimeType, name = name, thumb = thumb)
            val savedUri = request.previewUri?.takeIf { request.persistPreviewUri && it.isNotBlank() }
            val handoffSessionId = synchronized(uploadHandoffLock) {
                completedUploads[request.localId] = record
                while (completedUploads.size > 32) {
                    val eldest = completedUploads.entries.iterator().next().key
                    completedUploads.remove(eldest)
                }
                val target = uploadHandoffSessionId
                if (target == null) {
                    _state.update { state ->
                        val nextUris = if (savedUri != null) {
                            state.attachmentPreviewUris + (record.id to savedUri)
                        } else {
                            state.attachmentPreviewUris
                        }
                        state.copy(
                            attachments = state.attachments + record,
                            attachmentPreviewUris = nextUris,
                        )
                    }
                }
                target
            }
            if (handoffSessionId != null) {
                host.sessionModel(handoffSessionId).adoptPreSessionDraft(
                    text = "",
                    attachments = listOf(record),
                    prepend = false,
                    previewUris = if (savedUri != null) mapOf(record.id to savedUri) else emptyMap(),
                )
            }
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            e.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Failed to upload attachment")
        } finally {
            _state.update { state ->
                state.copy(
                    uploadingAttachments = state.uploadingAttachments.filterNot { it.localId == request.localId },
                )
            }
            runCatching { request.onFinished() }
        }

    /** Removes a single uploaded pre-session attachment locally and on the host. */
    fun removeAttachment(id: String) {
        val shouldDeleteOnHost = synchronized(uploadHandoffLock) {
            var referencedInUnsent = false
            _state.update { cur ->
                referencedInUnsent = cur.unsent.any { msg -> id in msg.attachmentIds() }
                cur.copy(
                    attachments = cur.attachments.filterNot { it.id == id },
                    attachmentPreviewUris = cur.attachmentPreviewUris - id,
                )
            }
            !referencedInUnsent
        }
        if (shouldDeleteOnHost) {
            scope.launch { runCatching { host.client.removeAttachment(id) } }
        }
    }

    /**
     * Sends the Bot's opening message (text, attachments, or both) via `bots.sendMain`, forwarding
     * any pre-session agent/model/effort/native-mode picks in [BotChatStart] and applying any extra
     * switches via `sessions.setConfigOption` without touching the Bot's global configuration.
     */
    fun sendFirstMessage(
        bot: BotView? = host.state.value.bots.firstOrNull { it.id == botId },
        agentOptions: List<AgentOptions> = host.state.value.agentOptions,
        onSuccess: (sessionId: String) -> Unit = {},
        onFailure: (String) -> Unit = {},
    ) {
        dispatchFirstSend(
            chatId = null,
            bot = bot,
            agentOptions = agentOptions,
            onSuccess = onSuccess,
            onFailure = onFailure,
        )
    }

    /**
     * Sends the opening message for a specific Bot chat (`chatId`) via `bots.sendChat`, forwarding
     * any pre-session agent/model/effort/native-mode picks in [BotChatStart].
     */
    fun sendFirstChatMessage(
        bot: BotView,
        chatId: String,
        agentOptions: List<AgentOptions>,
        onSuccess: (sessionId: String) -> Unit = {},
        onFailure: (String) -> Unit = {},
    ) {
        dispatchFirstSend(
            chatId = chatId,
            bot = bot,
            agentOptions = agentOptions,
            onSuccess = onSuccess,
            onFailure = onFailure,
        )
    }

    /** Retries a failed pre-session opening message via its original `bots.sendMain` / `bots.sendChat` route and start plan. */
    fun retryUnsent(
        id: String,
        onSuccess: (sessionId: String) -> Unit = {},
        onFailure: (String) -> Unit = {},
    ) {
        var target: UnsentMessage? = null
        var pending: PendingFirstSend? = null
        var offline = false
        synchronized(uploadHandoffLock) {
            val cur = _state.value
            val found = cur.unsent.firstOrNull { it.id == id } ?: return
            val request = pendingUnsent[id] ?: return
            if (cur.sending) return
            if (!host.isOnline) {
                offline = true
            } else {
                target = found
                pending = request
                pendingUnsent.remove(id)
                _state.update { latest ->
                    latest.copy(
                        unsent = latest.unsent.filterNot { it.id == id },
                        sending = true,
                    )
                }
            }
        }
        if (offline) {
            onFailure(YuyuStrings.t("Computer is offline"))
            return
        }
        val message = target ?: return
        val request = pending ?: return
        executeFirstSend(
            chatId = request.chatId,
            text = message.text,
            content = message.content,
            startPlan = request.startPlan,
            unsentMessage = message,
            pendingRequest = request,
            restoreDraftIfEmpty = null,
            restoreAttachmentsIfEmpty = emptyList(),
            onSuccess = onSuccess,
            onFailure = onFailure,
        )
    }

    /** Retries the oldest pre-session unsent message (used by the strip's Send now action). */
    fun retryNextUnsent(
        onSuccess: (sessionId: String) -> Unit = {},
        onFailure: (String) -> Unit = {},
    ) {
        val next = _state.value.unsent.firstOrNull { it.failure == null }
            ?: _state.value.unsent.firstOrNull()
            ?: return
        retryUnsent(
            id = next.id,
            onSuccess = onSuccess,
            onFailure = onFailure,
        )
    }

    /** Moves a failed pre-session message back into the composer for editing without dropping any current draft. */
    fun editUnsent(id: String) {
        synchronized(uploadHandoffLock) {
            var found = false
            _state.update { cur ->
                val message = cur.unsent.firstOrNull { it.id == id }
                if (message == null) {
                    found = false
                    cur
                } else {
                    found = true
                    val records = message.attachmentRefs()
                    cur.copy(
                        unsent = cur.unsent.filterNot { it.id == id },
                        draft = when {
                            message.text.isEmpty() -> cur.draft
                            cur.draft.isEmpty() -> message.text
                            else -> message.text + "\n" + cur.draft
                        },
                        attachments = (records + cur.attachments).distinctBy { it.id },
                    )
                }
            }
            if (found) {
                pendingUnsent.remove(id)
            }
        }
    }

    /** Discards a failed pre-session message and deletes any host attachments it uniquely owns. */
    fun removeUnsent(id: String) {
        val removedAttachmentIds = synchronized(uploadHandoffLock) {
            var target: UnsentMessage? = null
            var stillReferenced: Set<String> = emptySet()
            _state.update { cur ->
                val found = cur.unsent.firstOrNull { it.id == id }
                target = found
                if (found == null) {
                    cur
                } else {
                    val remainingUnsent = cur.unsent.filterNot { it.id == id }
                    stillReferenced = buildSet {
                        cur.attachments.forEach { add(it.id) }
                        remainingUnsent.forEach { msg -> msg.attachmentIds().forEach { add(it) } }
                    }
                    cur.copy(unsent = remainingUnsent)
                }
            }
            val found = target ?: return
            pendingUnsent.remove(id)
            found.attachmentIds().filterNot { it in stillReferenced }
        }
        if (removedAttachmentIds.isNotEmpty()) {
            scope.launch {
                removedAttachmentIds.forEach { attId -> runCatching { host.client.removeAttachment(attId) } }
            }
        }
    }

    private fun dispatchFirstSend(
        chatId: String?,
        bot: BotView?,
        agentOptions: List<AgentOptions>,
        onSuccess: (sessionId: String) -> Unit,
        onFailure: (String) -> Unit,
    ) {
        var captured: BotPreSessionState? = null
        var offline = false
        synchronized(uploadHandoffLock) {
            _state.update { cur ->
                if (!cur.hasPayload || cur.sending || cur.uploading > 0) {
                    captured = null
                    offline = false
                    cur
                } else if (!host.isOnline) {
                    captured = null
                    offline = true
                    cur
                } else {
                    captured = cur
                    offline = false
                    cur.copy(
                        draft = "",
                        attachments = emptyList(),
                        attachmentPreviewUris = emptyMap(),
                        attachmentErrors = emptyList(),
                        sending = true,
                    )
                }
            }
        }
        if (offline) {
            onFailure(YuyuStrings.t("Computer is offline"))
            return
        }
        val sent = captured ?: return
        val trimmed = sent.draft.trim()
        val savedDraft = sent.draft
        val savedAttachments = sent.attachments
        val startPlan = resolveStartPlan(sent, bot, agentOptions)
        val content = buildList {
            if (trimmed.isNotEmpty()) add(UserContent.Text(trimmed))
            savedAttachments.forEach { add(UserContent.Ref(ContentRef.AttachmentRef(it))) }
        }
        val unsentMessage = UnsentMessage(
            text = trimmed,
            content = content,
            createdAt = nowMs(),
        )
        executeFirstSend(
            chatId = chatId,
            text = trimmed,
            content = content,
            startPlan = startPlan,
            unsentMessage = unsentMessage,
            pendingRequest = PendingFirstSend(
                chatId = chatId,
                startPlan = startPlan,
            ),
            restoreDraftIfEmpty = savedDraft,
            restoreAttachmentsIfEmpty = savedAttachments,
            onSuccess = onSuccess,
            onFailure = onFailure,
        )
    }

    private fun resolveStartPlan(
        cur: BotPreSessionState,
        bot: BotView?,
        agentOptions: List<AgentOptions>,
    ): BotChatStartPlan {
        val effectiveAgentId = cur.agentId?.takeIf { it.isNotBlank() } ?: bot?.agentId
        val savedProvider = cur.provider
        val effectivePreProvider = if (effectiveAgentId != null) {
            savedProvider?.takeUnless {
                it is SessionProviderArg.Official && host.isOfficialDisabled(effectiveAgentId)
            } ?: if (savedProvider == null && host.isOfficialDisabled(effectiveAgentId)) {
                host.defaultProviderView(effectiveAgentId)?.let { SessionProviderArg.Provider(it) }
            } else {
                null
            }
        } else {
            savedProvider
        }
        return buildBotChatStart(
            bot = bot,
            effectiveAgentId = effectiveAgentId,
            preSessionPicks = cur.preSessionPicks,
            agentOptions = agentOptions,
            preSessionProvider = effectivePreProvider,
        )
    }

    private fun executeFirstSend(
        chatId: String?,
        text: String,
        content: List<UserContent>,
        startPlan: BotChatStartPlan,
        unsentMessage: UnsentMessage,
        pendingRequest: PendingFirstSend,
        restoreDraftIfEmpty: String?,
        restoreAttachmentsIfEmpty: List<Attachment>,
        onSuccess: (sessionId: String) -> Unit,
        onFailure: (String) -> Unit,
    ) {
        scope.launch {
            val result = if (chatId != null) {
                host.sendBotChat(
                    botId = botId,
                    chatId = chatId,
                    text = text,
                    content = content,
                    start = startPlan.start,
                )
            } else {
                host.sendBotMain(
                    botId = botId,
                    text = text,
                    content = content,
                    start = startPlan.start,
                )
            }
            result
                .onSuccess { sentResult ->
                    val sessionModel = host.sessionModel(sentResult.sessionId)
                    migrateDraftTo(sessionModel, armUploadHandoff = true)
                    _state.update {
                        it.copy(
                            sending = false,
                            agentId = null,
                            preSessionPicks = emptyMap(),
                            provider = null,
                        )
                    }
                    if (startPlan.extraPostPicks.isNotEmpty()) {
                        startPlan.extraPostPicks.forEach { (optId, value) ->
                            sessionModel.setConfigOption(optId, value)
                        }
                    }
                    onSuccess(sentResult.sessionId)
                }
                .onFailure { err ->
                    if (err is CancellationException) throw err
                    val failureText = formatFirstSendFailure(err)
                    synchronized(uploadHandoffLock) {
                        var keptInUnsent = false
                        _state.update { latest ->
                            if (restoreDraftIfEmpty != null && !latest.hasPayload && latest.uploading == 0) {
                                keptInUnsent = false
                                latest.copy(
                                    draft = restoreDraftIfEmpty,
                                    attachments = restoreAttachmentsIfEmpty,
                                    sending = false,
                                )
                            } else {
                                keptInUnsent = true
                                val kept = unsentMessage.copy(failure = failureText)
                                latest.copy(
                                    unsent = (latest.unsent.filterNot { it.id == kept.id } + kept)
                                        .sortedBy { it.createdAt },
                                    sending = false,
                                )
                            }
                        }
                        if (keptInUnsent) {
                            pendingUnsent[unsentMessage.id] = pendingRequest
                        }
                    }
                    onFailure(failureText)
                }
        }
    }

    private fun formatFirstSendFailure(error: Throwable): String {
        val code = (error as? HostRpcException)?.code
        return when (code) {
            "host_restarted" -> YuyuStrings.t("Connection dropped before this computer responded")
            "offline" -> error.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Computer is offline")
            else -> error.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Failed to send message")
        }
    }

    /** Cleans up any unsent uploaded attachments on the host and cancels in-flight coroutines. */
    fun dispose() {
        val unsentIds = synchronized(uploadHandoffLock) {
            uploadHandoffSessionId = null
            pendingUnsent.clear()
            val snapshot = _state.getAndUpdate {
                it.copy(
                    attachments = emptyList(),
                    uploadingAttachments = emptyList(),
                    attachmentPreviewUris = emptyMap(),
                    unsent = emptyList(),
                )
            }
            buildSet {
                snapshot.attachments.forEach { add(it.id) }
                snapshot.unsent.forEach { msg -> msg.attachmentIds().forEach { add(it) } }
            }.toList()
        }
        if (unsentIds.isNotEmpty()) {
            val cleanupScope = CoroutineScope(SupervisorJob() + host.dispatcher)
            cleanupScope.launch {
                unsentIds.forEach { id -> runCatching { host.client.removeAttachment(id) } }
                cleanupScope.cancel()
            }
        }
        scope.cancel()
    }
}

private fun UnsentMessage.attachmentRefs(): List<Attachment> =
    content.mapNotNull { ((it as? UserContent.Ref)?.ref as? ContentRef.AttachmentRef)?.attachment }

private fun UnsentMessage.attachmentIds(): List<String> =
    attachmentRefs().map { it.id }
