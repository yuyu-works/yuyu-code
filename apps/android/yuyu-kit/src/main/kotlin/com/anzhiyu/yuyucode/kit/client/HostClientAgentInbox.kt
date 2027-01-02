package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxListStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxListResponse
import com.anzhiyu.yuyucode.kit.model.AgentInboxRemoveSenderResult
import com.anzhiyu.yuyucode.kit.model.AgentInboxSender
import com.anzhiyu.yuyucode.kit.model.ModelJson

// ============================================================================
// HostClient RPC extensions for non-blocking Agent Inbox (`agentInbox.*`).
// Compatible with older hosts via graceful degradation on `unknown_method`.
// ============================================================================

/**
 * Lists non-blocking Agent inbox items (`agentInbox.list`).
 * Gracefully degrades to an empty list on older hosts that predate `agentInbox.*`.
 */
suspend fun HostClient.agentInboxList(
    status: AgentInboxListStatus = AgentInboxListStatus.ALL,
    limit: Int? = null,
): List<AgentInboxItem> = agentInboxListResponse(status, limit, finished = false).items

/** New hosts include automatic completion reports and an explicit (possibly empty) mute list. */
suspend fun HostClient.agentInboxListResponse(
    status: AgentInboxListStatus = AgentInboxListStatus.ALL,
    limit: Int? = null,
    finished: Boolean = true,
): AgentInboxListResponse = try {
    val params = buildJsonObject {
        put("status", status.rawValue)
        if (limit != null) put("limit", limit)
        if (finished) put("finished", true)
    }
    val result = channel.request("agentInbox.list", params) as? JsonObject
    decodeOffMain {
        val items = (result?.get("items") as? JsonArray).orEmpty()
        AgentInboxListResponse(
            items = items.mapNotNull { runCatching { ModelJson.decodeFromJsonElement<AgentInboxItem>(it) }.getOrNull() },
            muted = (result?.get("muted") as? JsonArray)?.let { ModelJson.decodeFromJsonElement<List<AgentInboxSender>>(it) },
        )
    }
} catch (e: HostRpcException) {
    when {
        finished && e.code == "invalid_params" -> agentInboxListResponse(status, limit, finished = false)
        e.isMethodUnavailable -> AgentInboxListResponse(emptyList())
        else -> throw e
    }
}

suspend fun HostClient.agentInboxMute(sender: AgentInboxSender, muted: Boolean): List<AgentInboxSender> {
    val response = call<JsonObject>("agentInbox.mute", buildJsonObject {
        put("sender", ModelJson.encodeToJsonElement(sender))
        put("muted", muted)
    })
    return ModelJson.decodeFromJsonElement(response.getValue("muted"))
}

suspend fun HostClient.agentInboxRemoveSender(sender: AgentInboxSender): AgentInboxRemoveSenderResult =
    call("agentInbox.removeSender", buildJsonObject { put("sender", ModelJson.encodeToJsonElement(sender)) })

suspend fun HostClient.agentInboxRestoreSender(sender: AgentInboxSender): List<AgentInboxItem> {
    val response = call<JsonObject>("agentInbox.restoreSender", buildJsonObject {
        put("sender", ModelJson.encodeToJsonElement(sender))
    })
    return ModelJson.decodeFromJsonElement(response.getValue("items"))
}

/** Answers a non-blocking Agent inbox item (`agentInbox.answer`) and returns the updated item. */
suspend fun HostClient.agentInboxAnswer(
    id: String,
    answer: AgentInboxAnswer,
    label: String? = null,
): AgentInboxItem {
    val params = buildJsonObject {
        put("id", id)
        put("answer", answer.toJsonElement())
        label?.trim()?.takeIf { it.isNotEmpty() }?.let { put("label", it) }
    }
    val result = channel.request("agentInbox.answer", params) as? JsonObject
        ?: throw HostRpcException(
            "internal",
            "Malformed response for agentInbox.answer",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    val itemEl = result["item"]
        ?: throw HostRpcException(
            "internal",
            "Missing item in agentInbox.answer response",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return ModelJson.decodeFromJsonElement(itemEl)
}

/** Marks a single Agent inbox item read or unread (`agentInbox.markRead`). */
suspend fun HostClient.agentInboxMarkRead(
    id: String,
    unread: Boolean = false,
): AgentInboxItem {
    val params = buildJsonObject {
        put("id", id)
        put("unread", unread)
    }
    val result = channel.request("agentInbox.markRead", params) as? JsonObject
        ?: throw HostRpcException(
            "internal",
            "Malformed response for agentInbox.markRead",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    val itemEl = result["item"]
        ?: throw HostRpcException(
            "internal",
            "Missing item in agentInbox.markRead response",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return ModelJson.decodeFromJsonElement(itemEl)
}

/**
 * Marks all unread Agent inbox items on this host as read (`agentInbox.markAllRead`).
 * Gracefully degrades to `0` on older hosts.
 */
suspend fun HostClient.agentInboxMarkAllRead(): Int = try {
    agentInboxMarkAllReadPlaced().count
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) 0 else throw e
}

data class AgentInboxReadReceipt(val count: Int, val place: Long?)

/** The local event position distinguishes a delayed allRead broadcast from a later mark on another device. */
suspend fun HostClient.agentInboxMarkAllReadPlaced(): AgentInboxReadReceipt {
    val answer = channel.requestPlaced("agentInbox.markAllRead")
    val value = (answer.result as? JsonObject)?.get("count") as? JsonPrimitive
    val count = value?.takeUnless { it.isString }?.intOrNull?.takeIf { it >= 0 }
        ?: throw HostRpcException(
            "internal",
            "Malformed response for agentInbox.markAllRead",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return AgentInboxReadReceipt(count, answer.place)
}

/** Defers an open Agent inbox item until [untilMs] (or host default 1h when null) (`agentInbox.later`). */
suspend fun HostClient.agentInboxLater(
    id: String,
    untilMs: Long? = null,
): AgentInboxItem {
    val params = buildJsonObject {
        put("id", id)
        if (untilMs != null) put("until", untilMs)
    }
    val result = channel.request("agentInbox.later", params) as? JsonObject
        ?: throw HostRpcException(
            "internal",
            "Malformed response for agentInbox.later",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    val itemEl = result["item"]
        ?: throw HostRpcException(
            "internal",
            "Missing item in agentInbox.later response",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return ModelJson.decodeFromJsonElement(itemEl)
}

/** Reopens a completed Agent inbox item back to open status (`agentInbox.reopen`). */
suspend fun HostClient.agentInboxReopen(id: String): AgentInboxItem {
    val result = channel.request(
        "agentInbox.reopen",
        buildJsonObject { put("id", id) },
    ) as? JsonObject ?: throw HostRpcException(
        "internal",
        "Malformed response for agentInbox.reopen",
        reason = HostRpcException.REASON_MALFORMED_RESPONSE,
    )
    val itemEl = result["item"]
        ?: throw HostRpcException(
            "internal",
            "Missing item in agentInbox.reopen response",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return ModelJson.decodeFromJsonElement(itemEl)
}

/** Archives an open Agent inbox item silently (`agentInbox.archive`). */
suspend fun HostClient.agentInboxArchive(id: String): AgentInboxItem {
    val result = channel.request(
        "agentInbox.archive",
        buildJsonObject { put("id", id) },
    ) as? JsonObject ?: throw HostRpcException(
        "internal",
        "Malformed response for agentInbox.archive",
        reason = HostRpcException.REASON_MALFORMED_RESPONSE,
    )
    val itemEl = result["item"]
        ?: throw HostRpcException(
            "internal",
            "Missing item in agentInbox.archive response",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return ModelJson.decodeFromJsonElement(itemEl)
}

/**
 * Bulk-archives open report notices on this host (`agentInbox.archiveReports`).
 * Gracefully degrades to `0` on older hosts.
 */
suspend fun HostClient.agentInboxArchiveReports(
    autoGeneratedOnly: Boolean = false,
): Int = try {
    val params = if (autoGeneratedOnly) {
        buildJsonObject { put("autoGeneratedOnly", true) }
    } else {
        JsonObject(emptyMap())
    }
    val result = channel.request("agentInbox.archiveReports", params) as? JsonObject
    result?.int("count") ?: 0
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) 0 else throw e
}
