package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.McpCallRecord
import com.anzhiyu.yuyucode.kit.model.McpCheck
import com.anzhiyu.yuyucode.kit.model.McpDiscovery
import com.anzhiyu.yuyucode.kit.model.McpDiscoveryRow
import com.anzhiyu.yuyucode.kit.model.McpImportChoice
import com.anzhiyu.yuyucode.kit.model.McpInstanceInfo
import com.anzhiyu.yuyucode.kit.model.McpServerInsight
import com.anzhiyu.yuyucode.kit.model.McpServerLog
import com.anzhiyu.yuyucode.kit.model.McpStatus
import com.anzhiyu.yuyucode.kit.model.McpTerminalBackup
import com.anzhiyu.yuyucode.kit.model.McpTerminalDrift
import com.anzhiyu.yuyucode.kit.model.McpTerminalOffPlan
import com.anzhiyu.yuyucode.kit.model.McpTerminalPlan
import com.anzhiyu.yuyucode.kit.model.McpTerminalRow
import com.anzhiyu.yuyucode.kit.model.McpToolChanges
import com.anzhiyu.yuyucode.kit.model.McpToolDiff
import com.anzhiyu.yuyucode.kit.model.ModelJson

// ============================================================================
// MCP 托管库全量 RPC（发现与导入、检查与洞察、调用与日志、终端接管与工具变更审阅）
// （1:1 对照 HostClient+Mcp.swift / McpToolChanges.swift）
// ============================================================================

/** 重新拉起主机内置 Kettu MCP 服务。 */
suspend fun HostClient.mcpRetry(): McpStatus = call("mcp.retry")

// ----------------------------------------------------------------------------
// 发现、导入与粘贴预览添加
// ----------------------------------------------------------------------------

/** 扫描主机上各 Agent 与第三方应用配置中的 MCP 服务器（只读，不启动任何进程）。 */
suspend fun HostClient.discoverMcp(): McpDiscovery = call("market.discoverMcp")

/** 关闭主机记录的某条外部 MCP 发现提醒。 */
suspend fun HostClient.dismissMcpNotice(id: String) {
    send("market.dismissMcpNotice", buildJsonObject { put("id", id) })
}

/** 将选中的外部 MCP 服务器导入 Kettu 托管库，返回新入库的服务器 ID 列表。 */
suspend fun HostClient.importMcp(choices: List<McpImportChoice>): List<String> =
    call("market.importMcp", buildJsonObject { put("choices", ModelJson.encodeToJsonElement(choices)) })

/** 预览粘贴的 URL、命令、`mcpServers` JSON 或 `claude mcp add` 指令将添加哪些服务器。 */
suspend fun HostClient.previewMcp(text: String): List<McpDiscoveryRow> =
    call("market.previewMcp", buildJsonObject { put("text", text) })

/** 提交经 [previewMcp] 确认的自定义 MCP 服务器，返回入库后的服务器 ID 列表。 */
suspend fun HostClient.addMcp(choices: List<McpImportChoice>): List<String> =
    call("market.addMcp", buildJsonObject { put("choices", ModelJson.encodeToJsonElement(choices)) })

// ----------------------------------------------------------------------------
// 检查、洞察、实例、调用记录与运行日志
// ----------------------------------------------------------------------------

/** 触发单台 MCP 服务器连接检查（结果经 `market.mcpCheckChanged` 事件推送）。 */
suspend fun HostClient.checkMcp(serverId: String) {
    send("market.checkMcp", buildJsonObject { put("serverId", serverId) })
}

/** 读取主机自启动以来各托管服务器的最近一次检查状态映射。 */
suspend fun HostClient.mcpChecks(): Map<String, McpCheck> = call("market.mcpChecks")

/** 读取全部或指定托管服务器的工具清单与按 Agent 上下文 Token 成本。 */
suspend fun HostClient.mcpInsight(serverId: String? = null): List<McpServerInsight> =
    call(
        "market.mcpInsight",
        if (serverId != null) buildJsonObject { put("serverId", serverId) } else JsonObject(emptyMap()),
    )

/** 读取某台服务器当前在 Router 下运行的进程或连接实例列表。 */
suspend fun HostClient.mcpInstances(serverId: String): List<McpInstanceInfo> =
    call("market.mcpInstances", buildJsonObject { put("serverId", serverId) })

/** 读取某台服务器自 `since`（Unix 毫秒整数）起的近期工具调用元数据，按时间倒序。 */
suspend fun HostClient.mcpCalls(
    serverId: String,
    failed: Boolean = false,
    since: Long,
    query: String? = null,
): List<McpCallRecord> {
    val params = buildJsonObject {
        put("serverId", serverId)
        put("failed", failed)
        put("since", since)
        if (!query.isNullOrEmpty()) put("query", query)
    }
    val answer = channel.request("market.mcpCalls", params) as? JsonObject
    val arr = answer?.get("calls") ?: JsonArray(emptyList())
    return ModelJson.decodeFromJsonElement(arr)
}

/** 读取本地命令型 MCP 服务器各实例的最近 stderr 日志（密钥已遮罩）。 */
suspend fun HostClient.mcpLogs(serverId: String): List<McpServerLog> =
    call("market.mcpLogs", buildJsonObject { put("serverId", serverId) })

/** 停止某台服务器的指定运行实例（下次工具调用时自动按需重启）。 */
suspend fun HostClient.stopMcp(serverId: String, instance: String) {
    send("market.mcpStop", buildJsonObject {
        put("serverId", serverId)
        put("instance", instance)
    })
}

/**
 * 按服务器 ID 增量写入/移除托管服务器，避免多端并发修改互相覆盖；
 * 若旧版主机尚未实现 `marketplace.mcpEdit`，自动回退到整表 [setMarketServers]。
 */
suspend fun HostClient.editMarketServers(
    put: List<MarketServer> = emptyList(),
    remove: List<String> = emptyList(),
    kept: List<MarketServer>,
): MarketSettings {
    val edit = buildJsonObject {
        if (put.isNotEmpty()) put("put", ModelJson.encodeToJsonElement(put))
        if (remove.isNotEmpty()) put("remove", JsonArray(remove.map { JsonPrimitive(it) }))
    }
    return try {
        val answer = channel.request(
            "settings.update",
            buildJsonObject {
                put("patch", buildJsonObject { put("marketplace", buildJsonObject { put("mcpEdit", edit) }) })
            },
        ) as? JsonObject
        val el = answer?.get("marketplace")
            ?: throw HostRpcException(
                "internal",
                "Host settings.update response is missing marketplace",
                reason = HostRpcException.REASON_MALFORMED_RESPONSE,
            )
        ModelJson.decodeFromJsonElement(el)
    } catch (e: HostRpcException) {
        val msg = e.message
        // 仅当旧宿主完全不认识 marketplace.mcpEdit 键本身时回退整表写回；
        // 若报错针对 mcpEdit 子字段（如旧宿主 < v0.1.57 拒绝 terminal 字段），则直接抛出避免覆盖其他字段。
        val unknownMcpEditKey = msg.contains("marketplace.mcpEdit") && !msg.contains("marketplace.mcpEdit.")
        if (unknownMcpEditKey) {
            setMarketServers(applyMarketServerEdits(kept, put = put, remove = remove))
        } else {
            throw e
        }
    }
}

/** 在本地服务器列表中按 ID 增量合并更新与删除，与主机端 `mcpEdit` 语义一致。 */
internal fun applyMarketServerEdits(
    list: List<MarketServer>,
    put: List<MarketServer>,
    remove: List<String>,
): List<MarketServer> {
    val removeSet = remove.toSet()
    val next = list.filterNot { it.id in removeSet }.toMutableList()
    for (server in put) {
        val idx = next.indexOfFirst { it.id == server.id }
        if (idx >= 0) next[idx] = server else next.add(server)
    }
    return next
}

// ----------------------------------------------------------------------------
// 终端 CLI 与第三方应用接管
// ----------------------------------------------------------------------------

/** 列出主机上支持 MCP 接管的 Agent CLI 与第三方应用状态。 */
suspend fun HostClient.mcpTerminal(): List<McpTerminalRow> = call("market.mcpTerminal")

/** 预览为目标 CLI/应用开启终端接管将执行的导入与文件改动计划。 */
suspend fun HostClient.mcpTerminalPlan(target: String): McpTerminalPlan =
    call("market.mcpTerminalPlan", buildJsonObject { put("target", target) })

/** 按预览令牌正式开启终端接管（若目标文件已变化则主机拒绝）。 */
suspend fun HostClient.mcpTerminalOn(target: String, planId: String) {
    send("market.mcpTerminalOn", buildJsonObject {
        put("target", target)
        put("planId", planId)
    })
}

/** 预览关闭终端接管时将还原的原始条目与移除的桥条目。 */
suspend fun HostClient.mcpTerminalOffPlan(target: String): McpTerminalOffPlan =
    call("market.mcpTerminalOffPlan", buildJsonObject { put("target", target) })

/** 正式关闭指定目标的终端接管并还原原始配置。 */
suspend fun HostClient.mcpTerminalOff(target: String) {
    send("market.mcpTerminalOff", buildJsonObject { put("target", target) })
}

/** 查询在 Kettu 之外被改动或移除的受管条目漂移明细。 */
suspend fun HostClient.mcpTerminalDrift(target: String): List<McpTerminalDrift> =
    call("market.mcpTerminalDrift", buildJsonObject { put("target", target) })

/** 逐条解决配置漂移：`file` 保留文件当前改动，`kettu` 写回 Kettu 受管桥条目。 */
suspend fun HostClient.mcpTerminalResolve(target: String, choices: Map<String, String>) {
    send("market.mcpTerminalResolve", buildJsonObject {
        put("target", target)
        put("choices", JsonObject(choices.mapValues { JsonPrimitive(it.value) }))
    })
}

/** 查询指定目标的加密配置备份历史列表。 */
suspend fun HostClient.mcpTerminalBackups(target: String): List<McpTerminalBackup> =
    call("market.mcpTerminalBackups", buildJsonObject { put("target", target) })

/** 还原指定备份快照；若还原接管前首份备份，将同步关闭接管。 */
suspend fun HostClient.mcpTerminalRestore(target: String, backupId: String) {
    send("market.mcpTerminalRestore", buildJsonObject {
        put("target", target)
        put("backupId", backupId)
    })
}

// ----------------------------------------------------------------------------
// 工具定义变更检测与审阅接受
// ----------------------------------------------------------------------------

/** 列出当前存在未接受工具定义变更的托管服务器摘要列表。 */
suspend fun HostClient.mcpToolChanges(): List<McpToolChanges> = call("market.mcpToolChanges")

/** 读取指定服务器发生新增、变更或移除的工具新旧定义 Diff。 */
suspend fun HostClient.mcpToolDiff(serverId: String): List<McpToolDiff> =
    call("market.mcpToolDiff", buildJsonObject { put("serverId", serverId) })

/** 接受指定名称的工具最新定义，解除对 Agent 的扣留。 */
suspend fun HostClient.acceptMcpTools(serverId: String, names: List<String>) {
    send("market.acceptMcpTools", buildJsonObject {
        put("serverId", serverId)
        put("names", JsonArray(names.map { JsonPrimitive(it) }))
    })
}
