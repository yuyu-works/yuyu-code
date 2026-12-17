package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.model.McpChangeEntry
import com.anzhiyu.yuyucode.kit.model.SessionMcpAction
import com.anzhiyu.yuyucode.kit.model.SessionMcpServer
import com.anzhiyu.yuyucode.kit.model.SessionMcpServerInsight
import com.anzhiyu.yuyucode.kit.model.SessionMcpToolDiff

// ============================================================================
// Session MCP server inspection, live apply, held tool-change review, and
// in-thread mcp_change confirmation RPCs (1:1 with YuyuKit SessionMcp.swift)
// ============================================================================

/** Lists the library and project MCP servers handed to a session's agent along with live states. */
suspend fun HostClient.sessionMcpServers(sessionId: String): List<SessionMcpServer> =
    call("sessions.mcpServers", buildJsonObject { put("sessionId", sessionId) })

/** Reconnects a routed session MCP server or toggles it off/on for this session alone. */
suspend fun HostClient.sessionMcpServer(
    sessionId: String,
    serverId: String,
    action: SessionMcpAction,
) {
    send(
        "sessions.mcpServer",
        buildJsonObject {
            put("sessionId", sessionId)
            put("serverId", serverId)
            put("action", action.rawValue)
        },
    )
}

/** Releases the agent between turns so the next attach picks up updated library MCP servers. */
suspend fun HostClient.applySessionMcp(sessionId: String) {
    send("sessions.applyMcp", buildJsonObject { put("sessionId", sessionId) })
}

/** Answers an in-thread `mcp_change` confirmation card; the first answer wins across devices. */
suspend fun HostClient.answerMcpChange(
    sessionId: String,
    entryId: String,
    decision: McpChangeEntry.Decision,
) {
    send(
        "market.answerMcpChange",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
        },
    )
}

/** Rolls back switches made by an `mcp_change` card unless a target changed since. */
suspend fun HostClient.undoMcpChange(sessionId: String, entryId: String) {
    send(
        "market.undoMcpChange",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
        },
    )
}

/** Reads per-tool before/after diffs for a server with held or changed tools. */
suspend fun HostClient.sessionMcpToolDiff(serverId: String): List<SessionMcpToolDiff> =
    call("market.mcpToolDiff", buildJsonObject { put("serverId", serverId) })

/** Accepts the selected changed tools as currently listed by the server; unselected tools stay held. */
suspend fun HostClient.acceptSessionMcpTools(serverId: String, names: List<String>) {
    send(
        "market.acceptMcpTools",
        buildJsonObject {
            put("serverId", serverId)
            put("names", JsonArray(names.map { JsonPrimitive(it) }))
        },
    )
}

/** Reads a single server's listed tools, semantic tags, and per-agent context token breakdown. */
suspend fun HostClient.sessionMcpInsight(serverId: String): List<SessionMcpServerInsight> =
    call("market.mcpInsight", buildJsonObject { put("serverId", serverId) })
