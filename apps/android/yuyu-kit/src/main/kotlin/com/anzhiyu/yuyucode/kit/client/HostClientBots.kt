package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.binaryUploadRef
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.bytes
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.model.BotChannelBinding
import com.anzhiyu.yuyucode.kit.model.BotChannelBindingPatch
import com.anzhiyu.yuyucode.kit.model.BotChannelConfigPatch
import com.anzhiyu.yuyucode.kit.model.BotChannelTestResult
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotChatStart
import com.anzhiyu.yuyucode.kit.model.BotChatsResult
import com.anzhiyu.yuyucode.kit.model.BotCheckFolderResult
import com.anzhiyu.yuyucode.kit.model.BotCopiedSessionResult
import com.anzhiyu.yuyucode.kit.model.BotDeliveryAction
import com.anzhiyu.yuyucode.kit.model.BotDispatchParams
import com.anzhiyu.yuyucode.kit.model.BotDraft
import com.anzhiyu.yuyucode.kit.model.BotExportResult
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotGroupsState
import com.anzhiyu.yuyucode.kit.model.BotHandoffResult
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotMemoryProposal
import com.anzhiyu.yuyucode.kit.model.BotNewChatResult
import com.anzhiyu.yuyucode.kit.model.BotPairingCode
import com.anzhiyu.yuyucode.kit.model.BotPersonalState
import com.anzhiyu.yuyucode.kit.model.BotReassignParams
import com.anzhiyu.yuyucode.kit.model.BotReassignResult
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRoutingMode
import com.anzhiyu.yuyucode.kit.model.BotSendMainResult
import com.anzhiyu.yuyucode.kit.model.BotSpaceList
import com.anzhiyu.yuyucode.kit.model.BotSpend
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWebhookInput
import com.anzhiyu.yuyucode.kit.model.BotWebhookSecretResult
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceEntry
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceFileContent
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceList
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.WorktreeInspection
import com.anzhiyu.yuyucode.kit.remote.BOT_WORK_SPEND_FEATURE

// ============================================================================
// HostClient RPC extensions for Kettu Bots v2, multi-chat, space, webhooks,
// and 1:1 / shared plugin-provided external channels.
// ============================================================================

/** True when the connected host predates the requested RPC method. */
val HostRpcException.isMethodUnavailable: Boolean
    get() = code == "unknown_method" || code == "method_not_found"

// ----------------------------------------------------------------------------
// Bot list, lifecycle, and visibility
// ----------------------------------------------------------------------------

/**
 * Lists all Bots, requests, and installed plugin Bot channels on this host (`bots.list`).
 * Returns an empty list without throwing on older hosts that do not support Bots yet.
 */
suspend fun HostClient.bots(): BotList = try {
    call("bots.list")
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) BotList.EMPTY else throw e
}

/** Fetches the latest full snapshot for a single Bot (`bots.get`). */
suspend fun HostClient.bot(botId: String): BotView = call(
    "bots.get",
    buildJsonObject { put("botId", botId) },
)

/**
 * Fetches daily spend for a Bot across conversations and dispatched work (`bots.spend`).
 * Never sent to a host without `bot-work-spend`; returns null when unsupported.
 */
suspend fun HostClient.botSpend(botId: String, from: Long, to: Long): BotSpend? {
    if (!channel.hasFeature(BOT_WORK_SPEND_FEATURE)) return null
    return try {
        call<BotSpend>(
            "bots.spend",
            buildJsonObject {
                put("botId", botId)
                put("from", from)
                put("to", to)
            },
        )
    } catch (e: HostRpcException) {
        if (e.isMethodUnavailable) null else throw e
    }
}

/** Fetches one page of older open or archived chats for a Bot (`bots.chats`). */
suspend fun HostClient.botChats(
    botId: String,
    archived: Boolean,
    before: BotChatPage.Cursor,
    limit: Int = BotChatsResult.LIMIT,
): BotChatsResult = call(
    "bots.chats",
    buildJsonObject {
        put("botId", botId)
        put("archived", archived)
        put("limit", limit)
        put(
            "before",
            buildJsonObject {
                put("at", before.at)
                put("id", before.id)
            },
        )
    },
)

/**
 * Fetches host-side Bot groups and pins (`bots.groups`).
 * Returns [BotGroupsState.EMPTY] on older hosts that do not implement `bots.groups`.
 */
suspend fun HostClient.botGroups(): BotGroupsState = try {
    val raw = channel.request("bots.groups") as? JsonObject
    if (raw == null || ("pins" in raw && raw["pins"] !is JsonObject)) {
        throw HostRpcException(
            "internal",
            "Invalid bots.groups response",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    }
    BotGroupsState.fromJson(raw)
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) BotGroupsState.EMPTY else throw e
}

/**
 * Pins or unpins a Bot on its computer or globally (`bots.pin`).
 * Never sent to a host without `sidebarPins`.
 */
suspend fun HostClient.pinBot(
    botId: String,
    pinned: Boolean,
    scope: PinScope? = null,
    sidebarPins: Boolean = false,
) {
    if (!sidebarPins) {
        throw HostRpcException("unsupported", "Host does not support bots.pin")
    }
    if (pinned && scope == PinScope.PROJECT) {
        throw HostRpcException("invalid_params", "Bots cannot be pinned in project scope")
    }
    val wireScope = if (pinned) scope else null
    send("bots.pin", buildJsonObject {
        put("botId", botId)
        put("pinned", pinned)
        if (wireScope != null) put("scope", wireScope.rawValue)
    })
}

/**
 * Reports the currently visible Bot (and optional chat session) to clear unread completion state
 * (`bots.show`). Silently degrades on older hosts.
 */
suspend fun HostClient.showBot(botId: String?, chatSessionId: String? = null) {
    try {
        send(
            "bots.show",
            buildJsonObject {
                if (botId == null) put("botId", JsonNull) else put("botId", botId)
                if (chatSessionId != null) put("chatSessionId", chatSessionId)
            },
        )
    } catch (e: HostRpcException) {
        if (!e.isMethodUnavailable) throw e
    }
}

/** Creates a new Bot on this host (`bots.create`). */
suspend fun HostClient.createBot(draft: BotDraft): BotView {
    if (draft.work != null && !channel.hasFeature(BOT_WORK_SPEND_FEATURE)) {
        throw HostRpcException("unsupported", "Host does not support Bot work model")
    }
    return call(
        "bots.create",
        draft.toJsonObject(),
    )
}

/** Updates an existing Bot's identity, grants, runtime, limits, collab/notify, or ROLE.md (`bots.update`). */
suspend fun HostClient.updateBot(botId: String, changes: BotChanges): BotView {
    if ((changes.work != null || changes.clearWork) && !channel.hasFeature(BOT_WORK_SPEND_FEATURE)) {
        throw HostRpcException("unsupported", "Host does not support Bot work model")
    }
    return call(
        "bots.update",
        buildJsonObject {
            put("botId", botId)
            put("changes", changes.toJsonObject())
            changes.baseGrants?.let { grants ->
                put("baseGrants", JsonArray(grants.map { it.toJsonObject() }))
            }
        },
    )
}

/** Deletes a Bot on this host, optionally keeping historical work sessions (`bots.delete`). */
suspend fun HostClient.deleteBot(botId: String, keepSessions: Boolean = true) {
    send(
        "bots.delete",
        buildJsonObject {
            put("botId", botId)
            put("keepSessions", keepSessions)
        },
    )
}

/** Exports a Bot `.zip` archive containing its definition, ROLE.md, chats, memory, and space (`bots.export`). */
suspend fun HostClient.exportBot(botId: String): BotExportResult {
    val result = channel.request(
        "bots.export",
        buildJsonObject { put("botId", botId) },
    ) as? JsonObject
    val fileName = result?.str("fileName")
    val data = result.bytes("bytes")
    if (fileName == null || data == null) {
        throw HostRpcException(
            "internal",
            "The host sent a malformed answer.",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    }
    return BotExportResult(fileName = fileName, bytes = data)
}

/** Moves an idle Bot to another paired Home computer (`bots.moveHome`). */
suspend fun HostClient.moveBotHome(botId: String, hostId: String) {
    send(
        "bots.moveHome",
        buildJsonObject {
            put("botId", botId)
            put("hostId", hostId)
        },
    )
}

/** Dismisses the 30-day idle cleanup reminder for [botIds] and returns the dismissed count (`bots.dismissIdle`). */
suspend fun HostClient.dismissIdleBots(botIds: List<String>): Int {
    val result = channel.request(
        "bots.dismissIdle",
        buildJsonObject {
            put("botIds", buildJsonArray { botIds.forEach { add(JsonPrimitive(it)) } })
        },
    ) as? JsonObject
    return result?.int("dismissed") ?: 0
}

/** Pauses or resumes a Bot's dispatch activity and external triggers (`bots.setPaused`). */
suspend fun HostClient.setBotPaused(botId: String, paused: Boolean): BotView = call(
    "bots.setPaused",
    buildJsonObject {
        put("botId", botId)
        put("paused", paused)
    },
)

/** Sets or clears the default Personal Agent Bot and optional routing mode (`bots.setPersonal`). */
suspend fun HostClient.setPersonalBot(
    botId: String?,
    routingMode: BotRoutingMode? = null,
): BotPersonalState = call(
    "bots.setPersonal",
    buildJsonObject {
        if (botId == null) put("botId", JsonNull) else put("botId", botId)
        if (routingMode != null) put("routingMode", routingMode.rawValue)
    },
)

/**
 * Puts the host's Bots in the user's order and returns the one it keeps now (`bots.setOrder`), null
 * on a host from before it kept one. [ifUnset] hands over the order this device kept itself, which
 * never replaces one the host has.
 */
suspend fun HostClient.setBotOrder(botIds: List<String>, ifUnset: Boolean = false): List<String>? = try {
    val answer = call<JsonObject>(
        "bots.setOrder",
        buildJsonObject {
            put("order", ModelJson.encodeToJsonElement(botIds))
            if (ifUnset) put("ifUnset", true)
        },
    )
    ModelJson.decodeFromJsonElement<List<String>>(answer["order"] ?: JsonNull)
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) null else throw e
}

/** Reassigns a Bot work request or handoff to another Bot or to self work (`bots.reassign`). */
suspend fun HostClient.reassignBotWork(params: BotReassignParams): BotReassignResult = call(
    "bots.reassign",
    params.toJsonObject(),
)

/** Resets a Bot's main conversation thread to a fresh context (`bots.resetMain`). */
suspend fun HostClient.resetBotMain(botId: String): BotView = call(
    "bots.resetMain",
    buildJsonObject { put("botId", botId) },
)

// ----------------------------------------------------------------------------
// Multi-chat management
// ----------------------------------------------------------------------------

/** Opens a new parallel user conversation (or reuses an existing blank one) (`bots.newChat`). */
suspend fun HostClient.newBotChat(botId: String): BotNewChatResult = call(
    "bots.newChat",
    buildJsonObject { put("botId", botId) },
)

/** Sends a message to a specific Bot conversation, with optional first-turn [start] overrides (`bots.sendChat`). */
suspend fun HostClient.sendBotChat(
    botId: String,
    chatId: String,
    text: String,
    content: List<UserContent>? = null,
    start: BotChatStart? = null,
    requestId: String? = null,
): BotSendMainResult = call<BotSendMainResult>(
    "bots.sendChat",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
        put("text", text)
        if (content != null) put("content", ModelJson.encodeToJsonElement(content))
        if (start != null) put("start", start.toJsonObject())
        if (requestId != null) put("requestId", requestId)
    },
).also { sent(content, it.sessionId) }

/** Sends a message to a Bot's isolated main conversation, creating the main session lazily if needed (`bots.sendMain`). */
suspend fun HostClient.sendBotMain(
    botId: String,
    text: String,
    content: List<UserContent>? = null,
    sourceSessionId: String? = null,
    sourceHostId: String? = null,
    start: BotChatStart? = null,
): BotSendMainResult = call<BotSendMainResult>(
    "bots.sendMain",
    buildJsonObject {
        put("botId", botId)
        put("text", text)
        if (content != null) put("content", ModelJson.encodeToJsonElement(content))
        if (sourceSessionId != null) put("sourceSessionId", sourceSessionId)
        if (sourceHostId != null) put("sourceHostId", sourceHostId)
        if (start != null) put("start", start.toJsonObject())
    },
).also { sent(content, it.sessionId) }

/** Hands off a prompt from a regular session to a Bot (`bots.handoff`). */
suspend fun HostClient.handoffToBot(
    botId: String,
    sessionId: String,
    text: String,
    contextSummary: String? = null,
    requestId: String? = null,
): BotHandoffResult = call(
    "bots.handoff",
    buildJsonObject {
        put("botId", botId)
        put("sessionId", sessionId)
        put("text", text)
        if (!contextSummary.isNullOrBlank()) put("contextSummary", contextSummary)
        if (requestId != null) put("requestId", requestId)
    },
)

/** Archives a Bot conversation (`bots.archiveChat`). */
suspend fun HostClient.archiveBotChat(botId: String, chatId: String): BotView = call(
    "bots.archiveChat",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
    },
)

/** Restores an archived Bot conversation (`bots.restoreChat`). */
suspend fun HostClient.restoreBotChat(botId: String, chatId: String): BotView = call(
    "bots.restoreChat",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
    },
)

/** Permanently deletes a Bot conversation and its backing session (`bots.deleteChat`). */
suspend fun HostClient.deleteBotChat(botId: String, chatId: String): BotView = call(
    "bots.deleteChat",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
    },
)

/** Renames a Bot conversation and syncs its backing session title (`bots.renameChat`). */
suspend fun HostClient.renameBotChat(botId: String, chatId: String, title: String): BotView = call(
    "bots.renameChat",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
        put("title", title)
    },
)

/** Sets a personal Bot conversation as the Bot's dynamic default chat (`bots.setDefaultChat`). */
suspend fun HostClient.setBotDefaultChat(botId: String, chatId: String): BotView = call(
    "bots.setDefaultChat",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
    },
)

/** Overrides the permission level for a single Bot conversation (`bots.setChatLevel`). */
suspend fun HostClient.setBotChatLevel(botId: String, chatId: String, level: BotGrantLevel): BotView = call(
    "bots.setChatLevel",
    buildJsonObject {
        put("botId", botId)
        put("chatId", chatId)
        put("level", level.rawValue)
    },
)

// ----------------------------------------------------------------------------
// Cross-computer targets, folder validation, and custom avatars
// ----------------------------------------------------------------------------

/**
 * Fetches available local and paired computer targets with their projects (`bots.listTargets`).
 * Degrades to an empty list on older hosts without Bots target RPC support.
 */
suspend fun HostClient.botTargets(botId: String? = null): List<BotHostTarget> = try {
    val result = channel.request(
        "bots.listTargets",
        buildJsonObject {
            if (!botId.isNullOrBlank()) put("botId", botId)
        },
    ) as? JsonObject
    val rawTargets = result?.get("targets") as? JsonArray ?: return emptyList()
    ModelJson.decodeFromJsonElement<List<BotHostTarget>>(rawTargets)
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) emptyList() else throw e
}

/** Validates a local or remote non-project folder path without adding it to sidebar projects (`bots.checkFolder`). */
suspend fun HostClient.checkBotFolder(hostId: String?, path: String): BotCheckFolderResult = call(
    "bots.checkFolder",
    buildJsonObject {
        if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
        put("path", path)
    },
)

/** Uploads a custom avatar image (with optional crop rectangle) for a Bot (`bots.uploadAvatar`). */
suspend fun HostClient.uploadBotAvatar(
    botId: String,
    mimeType: String,
    dataBase64: String,
    crop: BotAvatar.Crop? = null,
): BotView = call(
    "bots.uploadAvatar",
    buildJsonObject {
        put("botId", botId)
        put("mimeType", mimeType)
        put("dataBase64", dataBase64)
        if (crop != null) put("crop", ModelJson.encodeToJsonElement(crop))
    },
)

/**
 * Reads a custom uploaded Bot avatar as a data URL (`data:image/...;base64,...`).
 * Returns null on older hosts or when the Bot has no custom uploaded image.
 */
suspend fun HostClient.readBotAvatar(botId: String): String? = try {
    val raw = channel.request("bots.readAvatar", buildJsonObject { put("botId", botId) })
    if (raw == null || raw is JsonNull) null else (raw as? JsonObject)?.str("dataUrl")
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) null else throw e
}

// ----------------------------------------------------------------------------
// Task dispatch, queue control, code delivery, and read-only session copy
// ----------------------------------------------------------------------------

/** Dispatches a new Bot work session to the local or an authorized paired computer (`bots.dispatch`). */
suspend fun HostClient.dispatchBot(params: BotDispatchParams): BotRequest = call(
    "bots.dispatch",
    params.toJsonObject(),
)

/** Retries an offline pending or failed Bot dispatch request immediately (`bots.retryPending`). */
suspend fun HostClient.retryPendingBotRequest(requestId: String): BotRequest = call(
    "bots.retryPending",
    buildJsonObject { put("requestId", requestId) },
)

/** Cancels an active or pending Bot dispatch request (`bots.cancelRequest`). */
suspend fun HostClient.cancelBotRequest(requestId: String): BotRequest = call(
    "bots.cancelRequest",
    buildJsonObject { put("requestId", requestId) },
)

/**
 * Executes a user delivery action (`push_pr`, `merge`, `discard`, `hold`, `continue`) (`bots.deliveryAction`).
 * [inspected] is what the user was shown before a discard that loses work: refused with `conflict`
 * when it changed since. Without it, a host that knows of such work keeps the worktree.
 */
suspend fun HostClient.botDeliveryAction(
    requestId: String,
    action: BotDeliveryAction,
    inspected: WorktreeInspection? = null,
): BotRequest = call(
    "bots.deliveryAction",
    buildJsonObject {
        put("requestId", requestId)
        put("action", action.rawValue)
        if (inspected != null) put("expected", inspected.expectedJson())
    },
)

/** Reassigns an offline-waiting request to another computer (`hostId == null` targets the Home Host) (`bots.moveRequest`). */
suspend fun HostClient.moveBotRequest(requestId: String, hostId: String?): BotRequest = call(
    "bots.moveRequest",
    buildJsonObject {
        put("requestId", requestId)
        if (hostId == null) put("hostId", JsonNull) else put("hostId", hostId)
    },
)

/** Moves a queued request to the front of its Bot queue (`bots.moveToFront`). */
suspend fun HostClient.moveBotRequestToFront(requestId: String): BotRequest = call(
    "bots.moveToFront",
    buildJsonObject { put("requestId", requestId) },
)

/** Archives all completed Bot dispatch requests for a Bot and returns the archived count (`bots.archiveDone`). */
suspend fun HostClient.archiveDoneBotRequests(botId: String): Int {
    val result = channel.request(
        "bots.archiveDone",
        buildJsonObject { put("botId", botId) },
    ) as? JsonObject
    return result?.int("archived") ?: 0
}

/** Dismisses specific finished or approval-timed-out requests from the Tasks list (`bots.archiveRequests`). */
suspend fun HostClient.archiveBotRequests(requestIds: List<String>): List<BotRequest> {
    if (requestIds.isEmpty()) return emptyList()
    val result = channel.request(
        "bots.archiveRequests",
        buildJsonObject {
            put("requestIds", buildJsonArray { requestIds.forEach { add(JsonPrimitive(it)) } })
        },
    ) as? JsonObject
    val raw = result?.get("requests") as? JsonArray ?: return emptyList()
    return ModelJson.decodeFromJsonElement<List<BotRequest>>(raw)
}

/** Restores previously dismissed requests back to the Tasks list (`bots.unarchiveRequests`). */
suspend fun HostClient.unarchiveBotRequests(requestIds: List<String>): List<BotRequest> {
    if (requestIds.isEmpty()) return emptyList()
    val result = channel.request(
        "bots.unarchiveRequests",
        buildJsonObject {
            put("requestIds", buildJsonArray { requestIds.forEach { add(JsonPrimitive(it)) } })
        },
    ) as? JsonObject
    val raw = result?.get("requests") as? JsonArray ?: return emptyList()
    return ModelJson.decodeFromJsonElement<List<BotRequest>>(raw)
}

/** Copies a Bot work session into a regular user-owned project session (`bots.copyAsMySession`). */
suspend fun HostClient.copyBotWorkAsMySession(sessionId: String): BotCopiedSessionResult {
    pictures.beginSessionUse(sessionId)
    try {
        return call<BotCopiedSessionResult>(
            "bots.copyAsMySession",
            buildJsonObject { put("sessionId", sessionId) },
        ).also {
            // With a host id the copy is on another computer, whose pictures are kept apart from this one's.
            if (it.hostId == null) pictures.copied(sessionId, to = it.session.id)
        }
    } finally {
        pictures.finishSessionUse(sessionId)
    }
}

/** Detaches a single Bot work session and promotes it into a regular user project session (`bots.detachSession`). */
suspend fun HostClient.detachBotSession(sessionId: String): Boolean {
    val result = channel.request(
        "bots.detachSession",
        buildJsonObject { put("sessionId", sessionId) },
    ) as? JsonObject
    return result?.bool("ok") ?: true
}

/** Confirms or declines a Bot creation/update/delete/role-edit confirmation card (`bots.answerChange`). */
suspend fun HostClient.answerBotChange(
    sessionId: String,
    entryId: String,
    decision: BotChangeEntry.Decision,
    keepSessions: Boolean? = null,
    createdBotId: String? = null,
) {
    send(
        "bots.answerChange",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
            if (keepSessions != null) put("keepSessions", keepSessions)
            if (createdBotId != null) put("createdBotId", createdBotId)
            if (decision == BotChangeEntry.Decision.CONFIRM) {
                put("shown", JsonArray(listOf(JsonPrimitive("tools"))))
            }
        },
    )
}

// ----------------------------------------------------------------------------
// Bot space, workspace, and external memory proposals
// ----------------------------------------------------------------------------

/**
 * Lists files across a Bot's three space partitions (`notes`, `inbox`, `temp`) (`bots.spaceList`).
 * Falls back to `bots.workspaceList` on older hosts.
 */
suspend fun HostClient.botSpaceList(botId: String): BotSpaceList = try {
    call("bots.spaceList", buildJsonObject { put("botId", botId) })
} catch (e: HostRpcException) {
    if (!e.isMethodUnavailable) throw e
    val legacy = botWorkspaceList(botId)
    BotSpaceList(
        botId = legacy.botId,
        displayPath = legacy.displayPath,
        totalBytes = legacy.totalBytes,
        notes = legacy.entries,
        inbox = emptyList(),
        temp = emptyList(),
    )
}

/** Uploads a file into the Bot space's `inbox` partition using binary streaming (`bots.spaceAdd`). */
suspend fun HostClient.botSpaceAdd(botId: String, name: String, bytes: ByteArray): BotWorkspaceEntry = call(
    method = "bots.spaceAdd",
    params = buildJsonObject {
        put("botId", botId)
        put("name", name)
        put("bytes", binaryUploadRef("bytes"))
    },
    binaryUploads = mapOf("bytes" to bytes),
)

/** Lists entries in a Bot's isolated workspace directory (`bots.workspaceList`). */
suspend fun HostClient.botWorkspaceList(botId: String, path: String? = null): BotWorkspaceList = try {
    call(
        "bots.workspaceList",
        buildJsonObject {
            put("botId", botId)
            if (!path.isNullOrEmpty()) put("path", path)
        },
    )
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) BotWorkspaceList.empty(botId = botId, currentPath = path.orEmpty()) else throw e
}

/** Reads a text file preview from a Bot's workspace (`bots.workspaceRead`). */
suspend fun HostClient.botWorkspaceRead(botId: String, path: String): BotWorkspaceFileContent = call(
    "bots.workspaceRead",
    buildJsonObject {
        put("botId", botId)
        put("path", path)
    },
)

/** Cleans temporary files or a specific subpath inside a Bot's workspace (`bots.workspaceClean`). */
suspend fun HostClient.botWorkspaceClean(botId: String, path: String? = null): Int = try {
    val result = channel.request(
        "bots.workspaceClean",
        buildJsonObject {
            put("botId", botId)
            if (!path.isNullOrEmpty()) put("path", path)
        },
    ) as? JsonObject
    result?.int("removed") ?: 0
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) 0 else throw e
}

/** Reveals a Bot's space or a file inside it in the host desktop file manager (`bots.workspaceReveal`). */
suspend fun HostClient.botWorkspaceReveal(botId: String, path: String? = null): Boolean = try {
    val result = channel.request(
        "bots.workspaceReveal",
        buildJsonObject {
            put("botId", botId)
            if (!path.isNullOrEmpty()) put("path", path)
        },
    ) as? JsonObject
    result?.bool("ok") ?: false
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) false else throw e
}

/** Lists pending Bot memory proposals raised from external channel sessions (`bots.memoryProposals`). */
suspend fun HostClient.botMemoryProposals(botId: String): List<BotMemoryProposal> = try {
    call("bots.memoryProposals", buildJsonObject { put("botId", botId) })
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) emptyList() else throw e
}

/** Accepts (`remember = true`) or skips (`remember = false`) an external Bot memory proposal (`bots.answerMemoryProposal`). */
suspend fun HostClient.answerBotMemoryProposal(
    botId: String,
    sessionId: String,
    entryId: String,
    remember: Boolean,
    digest: String? = null,
) {
    send(
        "bots.answerMemoryProposal",
        buildJsonObject {
            put("botId", botId)
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", if (remember) "remember" else "skip")
            if (remember && digest != null) put("digest", digest)
        },
    )
}

// ----------------------------------------------------------------------------
// 1:1 and shared external channels
// ----------------------------------------------------------------------------

/**
 * Lists all installed plugin Bot channels with host-level config and live connection state (`bots.channelsList`).
 * Returns an empty list without throwing on older hosts.
 */
suspend fun HostClient.botChannelsList(): List<BotChannelView> = try {
    call("bots.channelsList")
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) emptyList() else throw e
}

/** Updates host-level shared config for an installed plugin Bot channel (`bots.channelConfigure`). */
suspend fun HostClient.configureBotChannel(
    channelKey: String,
    config: BotChannelConfigPatch,
): BotChannelView = call(
    "bots.channelConfigure",
    buildJsonObject {
        put("channelKey", channelKey)
        put("config", config.toJsonObject())
    },
)

/** Convenience overload for updating host-level shared channel config (`bots.channelConfigure`). */
suspend fun HostClient.configureBotChannel(
    channelKey: String,
    enabled: Boolean? = null,
    defaultBotId: String? = null,
    clearDefaultBotId: Boolean = false,
    ownerIds: List<String>? = null,
    allowGroupMention: Boolean? = null,
    allowedChatIds: List<String>? = null,
): BotChannelView = configureBotChannel(
    channelKey = channelKey,
    config = BotChannelConfigPatch(
        enabled = enabled,
        defaultBotId = defaultBotId,
        clearDefaultBotId = clearDefaultBotId,
        ownerIds = ownerIds,
        allowGroupMention = allowGroupMention,
        allowedChatIds = allowedChatIds,
    ),
)

/** Applies a partial binding patch for a single Bot on an external channel (`bots.channelBind`). */
suspend fun HostClient.bindBotChannel(
    botId: String,
    channelKey: String,
    binding: BotChannelBindingPatch,
): BotView = call(
    "bots.channelBind",
    buildJsonObject {
        put("botId", botId)
        put("channelKey", channelKey)
        put("binding", binding.toJsonObject())
    },
)

/** Updates a single Bot's full binding for a plugin channel (`bots.channelBind`). */
suspend fun HostClient.bindBotChannel(
    botId: String,
    channelKey: String,
    binding: BotChannelBinding,
): BotView = bindBotChannel(
    botId = botId,
    channelKey = channelKey,
    binding = BotChannelBindingPatch(
        enabled = binding.enabled,
        replyMode = binding.replyMode,
        replyLength = binding.replyLength,
        scope = binding.scope,
        maxLevel = binding.maxLevel,
        start = binding.start,
        project = binding.project,
    ),
)

/** Connects a Bot's dedicated 1:1 channel credentials (`bots.channelConnect`). */
suspend fun HostClient.connectBotChannel(
    botId: String,
    channelKey: String,
    credentials: Map<String, String>,
): BotView = call(
    "bots.channelConnect",
    buildJsonObject {
        put("botId", botId)
        put("channelKey", channelKey)
        put(
            "credentials",
            buildJsonObject {
                for ((k, v) in credentials) put(k, v)
            },
        )
    },
)

/** Disconnects and clears a Bot's dedicated 1:1 channel credentials (`bots.channelDisconnect`). */
suspend fun HostClient.disconnectBotChannel(botId: String, channelKey: String): BotView = call(
    "bots.channelDisconnect",
    buildJsonObject {
        put("botId", botId)
        put("channelKey", channelKey)
    },
)

/** Unbinds a paired owner identity from a Bot's channel connection (`bots.channelOwnerUnbind`). */
suspend fun HostClient.unbindBotChannelOwner(botId: String, channelKey: String, ownerId: String) {
    send(
        "bots.channelOwnerUnbind",
        buildJsonObject {
            put("botId", botId)
            put("channelKey", channelKey)
            put("ownerId", ownerId)
        },
    )
}

/** Approves (`join = true`) or declines (`join = false`) an external group join request (`bots.channelGroupAnswer`). */
suspend fun HostClient.answerBotChannelGroup(
    botId: String,
    channelKey: String,
    chatId: String,
    join: Boolean,
) {
    send(
        "bots.channelGroupAnswer",
        buildJsonObject {
            put("botId", botId)
            put("channelKey", channelKey)
            put("chatId", chatId)
            put("join", join)
        },
    )
}

/** Removes an external group chat from a Bot's joined groups (`bots.channelGroupRemove`). */
suspend fun HostClient.removeBotChannelGroup(botId: String, channelKey: String, chatId: String) {
    send(
        "bots.channelGroupRemove",
        buildJsonObject {
            put("botId", botId)
            put("channelKey", channelKey)
            put("chatId", chatId)
        },
    )
}

/** Approves sending (`sendToChannel = true`) or keeps internal (`sendToChannel = false`) a queued group reply (`bots.channelReplyAnswer`). */
suspend fun HostClient.answerBotChannelReply(
    botId: String,
    replyId: String,
    sendToChannel: Boolean,
    text: String? = null,
): BotView = call(
    "bots.channelReplyAnswer",
    buildJsonObject {
        put("botId", botId)
        put("replyId", replyId)
        put("action", if (sendToChannel) "send" else "keep")
        if (text != null) put("text", text)
        if (sendToChannel) {
            put("shown", JsonArray(listOf(JsonPrimitive("files"))))
        }
    },
)

/** Tests channel credentials; pass [botId] for 1:1 channels or omit for shared channels (`bots.channelTest`). */
suspend fun HostClient.testBotChannel(
    channelKey: String,
    botId: String? = null,
): BotChannelTestResult = call(
    "bots.channelTest",
    buildJsonObject {
        put("channelKey", channelKey)
        if (botId != null) put("botId", botId)
    },
)

/** Generates a 6-digit `/pair <code>` owner token; pass [botId] for 1:1 channels (`bots.channelPairStart`). */
suspend fun HostClient.startBotChannelPairing(
    channelKey: String,
    botId: String? = null,
): BotPairingCode = call(
    "bots.channelPairStart",
    buildJsonObject {
        put("channelKey", channelKey)
        if (botId != null) put("botId", botId)
    },
)

// ----------------------------------------------------------------------------
// Webhooks
// ----------------------------------------------------------------------------

/** Creates a new webhook entry for a Bot and returns its one-time signing secret (`bots.webhookCreate`). */
suspend fun HostClient.createBotWebhook(
    botId: String,
    webhook: BotWebhookInput,
): BotWebhookSecretResult = call(
    "bots.webhookCreate",
    buildJsonObject {
        put("botId", botId)
        put("webhook", webhook.toJsonObject())
    },
)

/** Updates an existing Bot webhook configuration (`bots.webhookUpdate`). */
suspend fun HostClient.updateBotWebhook(
    botId: String,
    webhookId: String,
    changes: BotWebhookInput,
): BotView = call(
    "bots.webhookUpdate",
    buildJsonObject {
        put("botId", botId)
        put("webhookId", webhookId)
        put("changes", changes.toJsonObject())
    },
)

/** Rotates a Bot webhook signing secret and returns the new one-time secret (`bots.webhookRotate`). */
suspend fun HostClient.rotateBotWebhook(
    botId: String,
    webhookId: String,
): BotWebhookSecretResult = call(
    "bots.webhookRotate",
    buildJsonObject {
        put("botId", botId)
        put("webhookId", webhookId)
    },
)

/** Removes a Bot webhook entry (`bots.webhookRemove`). */
suspend fun HostClient.removeBotWebhook(
    botId: String,
    webhookId: String,
): BotView = call(
    "bots.webhookRemove",
    buildJsonObject {
        put("botId", botId)
        put("webhookId", webhookId)
    },
)
