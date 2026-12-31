package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentOwnPlugins
import com.anzhiyu.yuyucode.kit.model.BuiltinSkillsResult
import com.anzhiyu.yuyucode.kit.model.BundlePlan
import com.anzhiyu.yuyucode.kit.model.isHostVersionKnownOlderThan
import com.anzhiyu.yuyucode.kit.model.CatalogServer
import com.anzhiyu.yuyucode.kit.model.CommandsAndRolesResult
import com.anzhiyu.yuyucode.kit.model.CommunityDirectory
import com.anzhiyu.yuyucode.kit.model.CommunityInstalled
import com.anzhiyu.yuyucode.kit.model.CommunityListing
import com.anzhiyu.yuyucode.kit.model.CommunityWorkflow
import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.ExternalSkillConflictStrategy
import com.anzhiyu.yuyucode.kit.model.ExternalSkillImportResult
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.YuyuCommand
import com.anzhiyu.yuyucode.kit.model.YuyuRole
import com.anzhiyu.yuyucode.kit.model.ListingChange
import com.anzhiyu.yuyucode.kit.model.ListingVisibility
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.PublishVisibility
import com.anzhiyu.yuyucode.kit.model.LocalSkillPreview
import com.anzhiyu.yuyucode.kit.model.MarketAccount
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketCatalog
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketDirectorySort
import com.anzhiyu.yuyucode.kit.model.MarketOpenConnectResult
import com.anzhiyu.yuyucode.kit.model.MarketPublished
import com.anzhiyu.yuyucode.kit.model.MarketPublisher
import com.anzhiyu.yuyucode.kit.model.MarketSearch
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.MarketSkillRepository
import com.anzhiyu.yuyucode.kit.model.MarketSkills
import com.anzhiyu.yuyucode.kit.model.MarketVersionFiles
import com.anzhiyu.yuyucode.kit.model.McpStatus
import com.anzhiyu.yuyucode.kit.model.MineListing
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.PluginLinkResult
import com.anzhiyu.yuyucode.kit.model.PluginMentionResult
import com.anzhiyu.yuyucode.kit.model.PluginPlan
import com.anzhiyu.yuyucode.kit.model.PluginRefSource
import com.anzhiyu.yuyucode.kit.model.PluginSettingValue
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.PluginViewActionResult
import com.anzhiyu.yuyucode.kit.model.PluginViewResult
import com.anzhiyu.yuyucode.kit.model.PublishPlan
import com.anzhiyu.yuyucode.kit.model.PublishResult
import com.anzhiyu.yuyucode.kit.model.SkillFilesResult
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.SkillTerminalRow
import com.anzhiyu.yuyucode.kit.model.SkillUpdatesResult
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry

// ============================================================================
// Marketplace、MCP、Skills、社区市场、发布与 Plugins 全量 RPC
// （1:1 对照 HostClient+Marketplace.swift / HostClient+Plugins.swift）
// ============================================================================

/** Error metadata returned when an older host does not support plugin RPCs. */
object PluginsUnavailable {
    const val REASON = HostRpcException.REASON_PLUGINS_UNAVAILABLE
    const val MESSAGE = "Yuyu Code on this computer does not support plugins yet. Update Yuyu Code on the host and try again."
}

// ----------------------------------------------------------------------------
// MCP 状态、目录、Skills 与配置读写
// ----------------------------------------------------------------------------

suspend fun HostClient.mcpStatus(): McpStatus = call("mcp.status")

suspend fun HostClient.marketCatalog(refresh: Boolean = false): MarketCatalog =
    call("market.catalog", if (refresh) buildJsonObject { put("refresh", true) } else JsonObject(emptyMap()))

suspend fun HostClient.marketSearch(query: String): MarketSearch =
    call("market.search", buildJsonObject { put("query", query) })

suspend fun HostClient.marketKeys(): Map<String, List<String>> = call("market.keys")

@Serializable
private data class HeldKeys(val names: List<String> = emptyList())

/**
 * The names of the saved keys that wait to be confirmed on the host, by server id. An older host
 * answers `unknown_method`.
 */
suspend fun HostClient.marketHeldKeys(): Map<String, List<String>> =
    call<Map<String, HeldKeys>>("market.heldKeys").mapValues { it.value.names }

suspend fun HostClient.marketConnections(): Map<String, MarketConnection> = call("market.connections")

suspend fun HostClient.marketSkills(refresh: Boolean = false): MarketSkills =
    call("market.skills", if (refresh) buildJsonObject { put("refresh", true) } else JsonObject(emptyMap()))

suspend fun HostClient.skillRepository(id: String, refresh: Boolean = false): MarketSkillRepository =
    call("market.skillRepository", buildJsonObject {
        put("id", id)
        if (refresh) put("refresh", true)
    })

private fun marketSettings(settings: JsonObject?, method: String): MarketSettings {
    val el = settings?.get("marketplace")
        ?: throw HostRpcException(
            "internal",
            "Host $method response is missing marketplace",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    fun versions(key: String) = settings[key]?.takeUnless { it is JsonNull }?.let {
        ModelJson.decodeFromJsonElement<Map<String, String>>(it)
    }.orEmpty()
    return ModelJson.decodeFromJsonElement<MarketSettings>(el).copy(
        mcpKeyTargetVersions = versions("mcpKeyTargetVersions"),
        mcpServerRevisions = versions("mcpServerRevisions"),
    )
}

fun HostEvent.changedMarketSettings(): MarketSettings? = runCatching {
    val part = (payload as? JsonObject)?.get("settings") as? JsonObject
    marketSettings(part, "settings.changed")
}.getOrNull()

suspend fun HostClient.marketplace(): MarketSettings =
    marketSettings(channel.request("settings.get") as? JsonObject, "settings.get")

private suspend fun HostClient.updateMarketplace(section: JsonObject): MarketSettings {
    val answer = channel.request(
        "settings.update",
        buildJsonObject {
            put("patch", buildJsonObject { put("marketplace", section) })
        },
    ) as? JsonObject
    return marketSettings(answer, "settings.update")
}

suspend fun HostClient.editMarketServers(
    put: List<MarketServer> = emptyList(),
    remove: List<String> = emptyList(),
    isCurrent: () -> Boolean = { true },
): MarketSettings = editMarketplace("mcp", ModelJson.encodeToJsonElement(put).jsonArray, remove, isCurrent)

/** A switch changes one field on the current installation. Never retry a conditional write as a list. */
suspend fun HostClient.editExistingMarketServer(
    shown: MarketServer,
    updated: MarketServer,
    isCurrent: () -> Boolean = { true },
    onRefresh: (MarketSettings) -> Unit,
): MarketSettings {
    require(shown.id == updated.id)
    if (!shown.id.startsWith("local-mcpb:")) {
        return editMarketServers(put = listOf(updated), isCurrent = isCurrent)
    }
    fun checkPage() {
        if (!isCurrent()) throw CancellationException()
    }
    checkPage()
    val latest = marketplace()
    checkPage()
    val current = latest.mcp.firstOrNull { it.id == shown.id }
    val expected = latest.mcpServerRevisions[shown.id]
    fun changed(): Nothing {
        onRefresh(latest)
        val message = if (HostMessage.showsChinese()) "请先核对电脑上这个服务器的最新设置，再试一次。"
            else "Review the current server settings on the computer and try again."
        throw HostRpcException("conflict", message)
    }
    if (current == null || expected.isNullOrEmpty()) changed()
    val next = when {
        updated == shown.copy(on = updated.on) -> current.copy(on = updated.on)
        updated == shown.copy(terminal = updated.terminal) -> current.copy(terminal = updated.terminal)
        current == shown -> updated
        else -> changed()
    }
    if (next == current) return latest
    currentCoroutineContext().ensureActive()
    return try {
        updateMarketplace(buildJsonObject {
            put("mcpExpectedRevision", expected)
            put("mcpEdit", buildJsonObject { put("put", ModelJson.encodeToJsonElement(listOf(next))) })
        }).also { checkPage() }
    } catch (error: HostRpcException) {
        checkPage()
        val fresh = runCatching { marketplace() }.getOrNull()
        checkPage()
        if (fresh != null) onRefresh(fresh)
        throw error
    }
}

suspend fun HostClient.editMarketSkills(
    put: List<MarketSkill> = emptyList(),
    remove: List<String> = emptyList(),
    isCurrent: () -> Boolean = { true },
): MarketSettings = editMarketplace("skills", ModelJson.encodeToJsonElement(put).jsonArray, remove, isCurrent)

private suspend fun HostClient.editMarketplace(
    section: String,
    additions: JsonArray,
    remove: List<String>,
    isCurrent: () -> Boolean,
): MarketSettings {
    suspend fun write(patch: JsonObject): MarketSettings {
        currentCoroutineContext().ensureActive()
        if (!isCurrent()) throw CancellationException()
        return updateMarketplace(patch)
    }
    val field = "${section}Edit"
    val edit = buildJsonObject {
        if (additions.isNotEmpty()) put("put", additions)
        if (remove.isNotEmpty()) put("remove", ModelJson.encodeToJsonElement(remove))
    }
    try {
        return write(buildJsonObject { put(field, edit) })
    } catch (error: HostRpcException) {
        val unsupported = error.hostMessage == """Unknown setting "marketplace.$field"""" ||
            error.hostMessage == "Unknown key marketplace.$field"
        if (error.code != "invalid_params" || !unsupported) throw error

        currentCoroutineContext().ensureActive()
        if (!isCurrent()) throw CancellationException()
        // Read the legacy list at write time and retain unknown fields on every untouched entry.
        val settings = channel.request("settings.get") as? JsonObject
        val market = settings?.get("marketplace") as? JsonObject ?: throw error
        val current = market[section] as? JsonArray ?: throw error
        ModelJson.decodeFromJsonElement<MarketSettings>(market)
        val next = current.filterNot { it.jsonObject.str("id") in remove }.toMutableList()
        for (item in additions) {
            val id = item.jsonObject.str("id")
            val index = next.indexOfFirst { it.jsonObject.str("id") == id }
            if (index < 0) next.add(item) else next[index] = item
        }
        return write(buildJsonObject { put(section, JsonArray(next)) })
    }
}

/** 更新被关闭的 Kettu 内置 `kettu-*` Skills 名称列表。 */
suspend fun HostClient.setBuiltInSkillsOff(names: List<String>): MarketSettings =
    updateMarketplace(buildJsonObject { put("disabledBuiltinSkills", JsonArray(names.map { JsonPrimitive(it) })) })

suspend fun HostClient.setMarketKeys(
    serverId: String,
    values: Map<String, String?>,
    expectedTargetVersion: String? = null,
): Map<String, List<String>> =
    call("marketplace.setKeys", buildJsonObject {
        if (expectedTargetVersion != null) put("expectedTargetVersion", expectedTargetVersion)
        put("patch", buildJsonObject {
            put("serverId", serverId)
            put("values", JsonObject(values.mapValues { it.value?.let { v -> JsonPrimitive(v) } ?: JsonNull }))
        })
    })

/** 发起托管 MCP 服务器的 OAuth 登录；移动端默认带 `openOnHost = true` 请求主机尝试本地拉起浏览器。 */
suspend fun HostClient.marketConnect(
    serverId: String,
    openOnHost: Boolean = true,
): ConnectStart = call("market.connect", buildJsonObject {
    put("serverId", serverId)
    if (openOnHost) put("openOnHost", true)
})

/** [marketConnect] 的兼容别名，默认 `openOnHost = true`。 */
suspend fun HostClient.connectServer(
    serverId: String,
    openOnHost: Boolean = true,
): ConnectStart = marketConnect(serverId = serverId, openOnHost = openOnHost)

/** 请求主机在本地浏览器重新打开进行中的 OAuth 登录链接（仅接受 loginId，由主机查表打开）。 */
suspend fun HostClient.marketOpenConnect(loginId: String): MarketOpenConnectResult =
    call("market.openConnect", buildJsonObject { put("loginId", loginId) })

suspend fun HostClient.cancelConnect(loginId: String) {
    send("market.cancelConnect", buildJsonObject { put("loginId", loginId) })
}

suspend fun HostClient.disconnectServer(serverId: String) {
    send("market.disconnect", buildJsonObject { put("serverId", serverId) })
}

suspend fun HostClient.addSkill(source: SkillSource): MarketSkill =
    call("market.addSkill", buildJsonObject { put("source", source.toJson()) })

/** One install form. A local folder gets a new id on every download, even on retry. */
class MarketSkillInstall(private val client: HostClient) {
    private var local: Pair<SkillSource.Local, MarketSkill>? = null

    suspend fun install(
        source: SkillSource,
        isCurrent: () -> Boolean,
    ): Pair<MarketSettings, MarketSkill> {
        suspend fun checkCurrent() {
            currentCoroutineContext().ensureActive()
            if (!isCurrent()) throw CancellationException()
        }
        checkCurrent()
        val added = local?.takeIf { it.first == source }?.second ?: client.addSkill(source).also {
            if (source is SkillSource.Local) local = source to it
        }
        checkCurrent()
        val updated = try {
            // On reinstall the host has already saved the skill with its current restrictions.
            val latest = client.marketplace()
            checkCurrent()
            if (latest.skills.any { it.id == added.id }) {
                latest
            } else {
                val skill = added.copy(agents = MarketAgents.All, on = true)
                client.editMarketSkills(put = listOf(skill), isCurrent = isCurrent)
            }
        } catch (error: Exception) {
            checkCurrent()
            throw SkillSaveFailed(error)
        }
        checkCurrent()
        val saved = updated.skills.firstOrNull { it.id == added.id } ?: throw SkillSaveFailed()
        if (source is SkillSource.Local) local = null
        return updated to saved
    }
}

class SkillSaveFailed(cause: Exception? = null) : Exception("Could not save settings", cause)

/** Reads SKILL.md and file list for an installed, built-in, or local skill. */
suspend fun HostClient.skillFiles(
    id: String,
    kind: String? = null,
    path: String? = null,
): SkillFilesResult = call("market.skillFiles", buildJsonObject {
    put("id", id)
    if (kind != null) put("kind", kind)
    if (path != null) put("path", path)
})

/** Re-reads SKILL.md metadata for an installed skill and persists updates. */
suspend fun HostClient.reloadSkill(id: String): MarketSkill =
    call("market.reloadSkill", buildJsonObject { put("id", id) })

/** Pre-flight preview for a local skill folder without writing anything. */
suspend fun HostClient.previewLocalSkill(path: String): LocalSkillPreview =
    call("market.previewLocalSkill", buildJsonObject { put("path", path) })

/** Imports an external agent skill directory into Kettu's managed library. */
suspend fun HostClient.importExternalSkill(
    path: String,
    agents: MarketAgents? = null,
    conflict: ExternalSkillConflictStrategy? = null,
    newName: String? = null,
): ExternalSkillImportResult = call("market.importExternalSkill", buildJsonObject {
    put("path", path)
    if (agents != null) put("agents", ModelJson.encodeToJsonElement(agents))
    if (conflict != null) put("conflict", conflict.rawValue)
    if (newName != null) put("newName", newName)
})

/** Checks upstream updates for installed managed skills. */
suspend fun HostClient.checkSkillUpdates(ids: List<String>? = null): SkillUpdatesResult =
    call(
        "market.checkSkillUpdates",
        if (ids != null) buildJsonObject { put("ids", JsonArray(ids.map { JsonPrimitive(it) })) }
        else JsonObject(emptyMap()),
    )

/** Lists Kettu built-in skills with full metadata and SKILL.md contents. */
suspend fun HostClient.builtinSkills(): BuiltinSkillsResult = call("market.builtinSkills")

/** Lists terminal skills directory sync status per agent. */
suspend fun HostClient.skillTerminal(): List<SkillTerminalRow> = call("market.skillTerminal")

/** Toggles managed symlink sync for an agent's terminal skills directory. */
suspend fun HostClient.setSkillTerminal(agentId: String, on: Boolean): List<SkillTerminalRow> =
    call("market.setSkillTerminal", buildJsonObject {
        put("agentId", agentId)
        put("on", on)
    })

/** Lists installed custom commands and roles with origin metadata. */
suspend fun HostClient.commandsAndRoles(): CommandsAndRolesResult = call("market.commandsAndRoles")

/** 检测手动添加的远程 MCP URL 所需的 OAuth 流程（`browser`、`device` 或 null）。 */
suspend fun HostClient.detectSignIn(url: String, headers: List<Pair<String, String>>): String? {
    val answer = channel.request("market.detectSignIn", buildJsonObject {
        put("url", url)
        put(
            "headers",
            JsonArray(
                headers.map { (name, value) ->
                    buildJsonObject {
                        put("name", name)
                        put("value", value)
                    }
                },
            ),
        )
    }) as? JsonObject
    return (answer?.get("oauth") as? JsonObject)?.str("flow")
}

// ----------------------------------------------------------------------------
// Kettu 社区市场与 .mcpb 包安装流程
// ----------------------------------------------------------------------------

suspend fun HostClient.marketCommunity(
    query: String? = null,
    kind: String? = null,
    category: String? = null,
    publisher: String? = null,
    sort: MarketDirectorySort? = null,
    runtimeTier: String? = null,
    cursor: String? = null,
    refresh: Boolean = false,
): CommunityDirectory = call("market.community", buildJsonObject {
    if (!query.isNullOrEmpty()) put("q", query)
    if (!kind.isNullOrEmpty()) put("kind", kind)
    if (!category.isNullOrEmpty()) put("category", category)
    if (!publisher.isNullOrEmpty()) put("publisher", publisher)
    if (sort != null) put("sort", sort.rawValue)
    if (!runtimeTier.isNullOrEmpty()) put("runtimeTier", runtimeTier)
    if (!cursor.isNullOrEmpty()) put("cursor", cursor)
    if (refresh) put("refresh", true)
})

sealed interface MarketplaceLinkResult {
    data class Found(val id: String) : MarketplaceLinkResult
    data object Gone : MarketplaceLinkResult
    data object TakenDown : MarketplaceLinkResult
    data object Newer : MarketplaceLinkResult
}

/** Resolve through the computer so its Marketplace setting still applies. */
suspend fun HostClient.resolveMarketplaceLink(link: YuyuLink.Marketplace): MarketplaceLinkResult {
    fun found(id: String?): MarketplaceLinkResult.Found {
        check(id != null && id.matches(Regex("[a-z2-7]{10}")))
        return MarketplaceLinkResult.Found(id)
    }
    try {
        val reply = request("market.sharedListing", buildJsonObject { put("address", link.address) })
        when (reply.str("state")) {
            "found" -> return found(reply.str("id"))
            "taken-down" -> return MarketplaceLinkResult.TakenDown
            "newer" -> return MarketplaceLinkResult.Newer
            "gone" -> Unit
            else -> error("Invalid Marketplace lookup response")
        }
    } catch (error: HostRpcException) {
        if (error.code != "unknown_method" && error.code != "method_not_found") throw error
    }

    // Older computers lack the method or use a share endpoint that always answers "gone".
    var cursor: String? = null
    val seen = mutableSetOf<String>()
    do {
        currentCoroutineContext().ensureActive()
        val page = marketCommunity(publisher = link.handle, cursor = cursor, refresh = cursor == null)
        page.items.firstOrNull {
            it.visibility == ListingVisibility.EVERYONE && it.handle == link.handle && it.slug == link.slug
        }?.let { return found(it.id) }
        check(page.error == null)
        cursor = page.next
        if (cursor != null) check(cursor.isNotEmpty() && seen.add(cursor))
    } while (cursor != null)
    return MarketplaceLinkResult.Gone
}

suspend fun HostClient.communityListing(id: String): CommunityListing =
    call("market.communityListing", buildJsonObject { put("id", id) })

suspend fun HostClient.communityWorkflow(id: String): CommunityWorkflow =
    call("market.communityWorkflow", buildJsonObject { put("id", id) })

suspend fun HostClient.communityInstalled(refresh: Boolean = false): CommunityInstalled =
    call("market.communityInstalled", if (refresh) buildJsonObject { put("refresh", true) } else JsonObject(emptyMap()))

/** 将社区 Workflow 写入本机库；传 `approve = true` 时在浏览流程图后一步完成安装并批准。 */
suspend fun HostClient.addCommunityWorkflow(id: String, approve: Boolean? = null): WorkflowEntry =
    call("market.addCommunityWorkflow", buildJsonObject {
        put("id", id)
        if (approve != null) put("approve", approve)
    })

suspend fun HostClient.reportCommunity(id: String, message: String) {
    send("market.reportCommunity", buildJsonObject {
        put("id", id)
        put("message", message)
    })
}

suspend fun HostClient.bundlePrepare(id: String): BundlePlan =
    call("market.bundlePrepare", buildJsonObject { put("id", id) })

/** Known old releases can stage files but cannot register the resulting server. */
suspend fun HostClient.bundlePrepareLocal(path: String, hostVersion: String?): BundlePlan? {
    if (isHostVersionKnownOlderThan(hostVersion, "0.2.20")) return null
    return bundlePrepareLocal(path)
}

/** Stages and validates a local `.mcpb` bundle file on the host without running it. */
suspend fun HostClient.bundlePrepareLocal(path: String): BundlePlan =
    call("market.bundlePrepareLocal", buildJsonObject { put("path", path) })

suspend fun HostClient.bundleCommit(token: String, values: Map<String, String>): CatalogServer =
    call("market.bundleCommit", buildJsonObject {
        put("token", token)
        put("values", JsonObject(values.mapValues { JsonPrimitive(it.value) }))
    })

suspend fun HostClient.bundleCancel(token: String) {
    send("market.bundleCancel", buildJsonObject { put("token", token) })
}

// ----------------------------------------------------------------------------
// Published 发布管理
// ----------------------------------------------------------------------------

suspend fun HostClient.marketAccount(): MarketAccount? {
    val result = channel.request("market.account") as? JsonObject
    val accountEl = result?.get("account")
    if (accountEl == null || accountEl is JsonNull) return null
    return ModelJson.decodeFromJsonElement(accountEl)
}

/** The publishing identity belongs to the connected computer, not the phone's profile. */
suspend fun HostClient.observePublishingAccount(update: (MarketAccount?) -> Unit) {
    channel.events.filter { it.name == "market.publishedChanged" }
        .map { (it.payload as? JsonObject)?.get("accountChanged") == JsonPrimitive(true) }
        .onStart { emit(false) }
        .collectLatest { changed ->
            if (changed) update(null)
            val account = runCatching { marketAccount() }.getOrNull()?.takeIf { it.publishing }
            currentCoroutineContext().ensureActive()
            if (!changed || account != null) update(account)
        }
}

suspend fun HostClient.marketPublished(): MarketPublished = call("market.published")

suspend fun HostClient.setPublisher(handle: String): MarketPublisher =
    call("market.setPublisher", buildJsonObject { put("handle", handle) })

suspend fun HostClient.updateListing(id: String, change: ListingChange): MineListing =
    call("market.updateListing", buildJsonObject {
        put("id", id)
        put("change", change.toJson())
    })

suspend fun HostClient.withdrawVersion(id: String, version: String): MineListing =
    call("market.withdrawVersion", buildJsonObject {
        put("id", id)
        put("version", version)
    })

suspend fun HostClient.deleteListing(id: String) {
    send("market.deleteListing", buildJsonObject { put("id", id) })
}

suspend fun HostClient.versionFiles(id: String, version: String): MarketVersionFiles =
    call("market.versionFiles", buildJsonObject {
        put("id", id)
        put("version", version)
    })

suspend fun HostClient.discardPublishDraft(id: String) {
    send("market.discardPublishDraft", buildJsonObject { put("id", id) })
}

suspend fun HostClient.checkFolder(path: String, draftId: String? = null): PublishPlan =
    call("market.checkFolder", buildJsonObject {
        put("path", path)
        if (draftId != null) put("draftId", draftId)
    })

suspend fun HostClient.publishFolder(
    path: String,
    draftId: String? = null,
    visibility: PublishVisibility? = null,
    notes: String? = null,
    handle: String? = null,
): PublishResult = call("market.publishFolder", buildJsonObject {
    put("path", path)
    if (draftId != null) put("draftId", draftId)
    if (visibility != null) put("visibility", visibility.rawValue)
    if (notes != null) put("notes", notes)
    if (handle != null) put("handle", handle)
})

// ----------------------------------------------------------------------------
// Plugins、命令与角色
// ----------------------------------------------------------------------------

@Serializable
private data class PluginListWire(val plugins: List<InstalledYuyuPlugin> = emptyList())

@Serializable
private data class PluginRefListWire(val plugins: List<PluginRefSource> = emptyList())

@Serializable
private data class CommandListWire(val commands: List<YuyuCommand> = emptyList())

@Serializable
private data class RoleListWire(val roles: List<YuyuRole> = emptyList())

private suspend inline fun <reified T> HostClient.pluginCall(
    method: String,
    params: JsonObject = JsonObject(emptyMap()),
): T = try {
    call(method, params)
} catch (e: HostRpcException) {
    if (e.code == "unknown_method") {
        throw HostRpcException(e.code, PluginsUnavailable.MESSAGE, reason = PluginsUnavailable.REASON)
    }
    throw e
}

private suspend fun HostClient.pluginSend(
    method: String,
    params: JsonObject = JsonObject(emptyMap()),
) {
    try {
        send(method, params)
    } catch (e: HostRpcException) {
        if (e.code == "unknown_method") {
            throw HostRpcException(e.code, PluginsUnavailable.MESSAGE, reason = PluginsUnavailable.REASON)
        }
        throw e
    }
}

suspend fun HostClient.plugins(): List<InstalledYuyuPlugin> =
    pluginCall<PluginListWire>("plugins.list").plugins

suspend fun HostClient.inspectPlugin(source: PluginSource): PluginPlan =
    pluginCall("plugins.inspect", buildJsonObject { put("source", ModelJson.encodeToJsonElement(source)) })

suspend fun HostClient.installPlugin(token: String): InstalledYuyuPlugin =
    pluginCall("plugins.install", buildJsonObject { put("token", token) })

suspend fun HostClient.discardPlugin(token: String) {
    pluginSend("plugins.discard", buildJsonObject { put("token", token) })
}

suspend fun HostClient.uninstallPlugin(id: String) {
    pluginSend("plugins.uninstall", buildJsonObject { put("pluginId", id) })
}

suspend fun HostClient.setPluginEnabled(id: String, enabled: Boolean): InstalledYuyuPlugin =
    pluginCall("plugins.setEnabled", buildJsonObject {
        put("pluginId", id)
        put("enabled", enabled)
    })

suspend fun HostClient.setPluginSetting(
    id: String,
    key: String,
    value: PluginSettingValue,
): InstalledYuyuPlugin = pluginCall("plugins.setSetting", buildJsonObject {
    put("pluginId", id)
    put("key", key)
    put("value", value.toJson())
})

suspend fun HostClient.setPluginSecret(
    id: String,
    key: String,
    value: String?,
): InstalledYuyuPlugin = pluginCall("plugins.setSecret", buildJsonObject {
    put("pluginId", id)
    put("key", key)
    put("value", value?.let { JsonPrimitive(it) } ?: JsonNull)
})

/** 更新插件单个通知渠道订阅的通知类型列表；传空列表即关闭该渠道。 */
suspend fun HostClient.setPluginChannelKinds(
    id: String,
    channel: String,
    kinds: List<String>,
): InstalledYuyuPlugin = pluginCall("plugins.setChannelKinds", buildJsonObject {
    put("pluginId", id)
    put("channel", channel)
    put("kinds", JsonArray(kinds.map { JsonPrimitive(it) }))
})

/** 更新插件工具分配给哪些 Agent。 */
suspend fun HostClient.setPluginToolAgents(
    id: String,
    agents: MarketAgents,
): InstalledYuyuPlugin = pluginCall("plugins.setToolAgents", buildJsonObject {
    put("pluginId", id)
    put("agents", ModelJson.encodeToJsonElement(agents))
})

/** 重新加载本地开发中的插件目录。 */
suspend fun HostClient.reloadPlugin(id: String): InstalledYuyuPlugin =
    pluginCall("plugins.reload", buildJsonObject { put("pluginId", id) })

/** 拉取插件声明式视图的实时渲染数据（失败时返回 `PluginViewResult.Failed`，不抛异常）。 */
suspend fun HostClient.pluginViewData(
    pluginId: String,
    viewId: String,
    params: Map<String, String> = emptyMap(),
): PluginViewResult = pluginCall("plugins.viewData", buildJsonObject {
    put("pluginId", pluginId)
    put("viewId", viewId)
    if (params.isNotEmpty()) put("params", JsonObject(params.mapValues { JsonPrimitive(it.value) }))
})

/** 触发插件视图内的按钮或表单提交动作。 */
suspend fun HostClient.pluginViewAction(
    pluginId: String,
    viewId: String,
    action: String,
    row: String? = null,
    values: Map<String, PluginSettingValue>? = null,
    params: Map<String, String> = emptyMap(),
): PluginViewActionResult = pluginCall("plugins.viewAction", buildJsonObject {
    put("pluginId", pluginId)
    put("viewId", viewId)
    put("action", action)
    if (row != null) put("row", row)
    if (!values.isNullOrEmpty()) put("values", JsonObject(values.mapValues { it.value.toJson() }))
    if (params.isNotEmpty()) put("params", JsonObject(params.mapValues { JsonPrimitive(it.value) }))
})

/** 运行插件向命令/搜索面板注册的独立动作。 */
suspend fun HostClient.pluginActionRun(
    pluginId: String,
    actionId: String,
): PluginViewActionResult = pluginCall("plugins.actionRun", buildJsonObject {
    put("pluginId", pluginId)
    put("actionId", actionId)
})

suspend fun HostClient.checkPluginUpdates(id: String? = null): List<InstalledYuyuPlugin> =
    pluginCall<PluginListWire>(
        "plugins.checkUpdates",
        if (id != null) buildJsonObject { put("pluginId", id) } else JsonObject(emptyMap()),
    ).plugins

suspend fun HostClient.applyPluginUpdate(id: String, updateToken: String? = null): InstalledYuyuPlugin =
    pluginCall("plugins.applyUpdate", buildJsonObject {
        put("pluginId", id)
        if (updateToken != null) put("updateToken", updateToken)
    })

suspend fun HostClient.declinePluginUpdate(id: String): InstalledYuyuPlugin =
    pluginCall("plugins.declineUpdate", buildJsonObject { put("pluginId", id) })

suspend fun HostClient.rollBackPlugin(id: String): InstalledYuyuPlugin =
    pluginCall("plugins.rollBack", buildJsonObject { put("pluginId", id) })

suspend fun HostClient.ownPlugins(refresh: Boolean = false): AgentOwnPlugins =
    call("market.ownPlugins", if (refresh) buildJsonObject { put("refresh", true) } else JsonObject(emptyMap()))

suspend fun HostClient.pluginRefs(): List<PluginRefSource> =
    pluginCall<PluginRefListWire>("plugins.refs").plugins

suspend fun HostClient.searchMentions(
    pluginId: String,
    source: String,
    query: String,
): PluginMentionResult = pluginCall("plugins.mentionSearch", buildJsonObject {
    put("pluginId", pluginId)
    put("source", source)
    put("query", query)
})

suspend fun HostClient.pluginLinkCard(
    pluginId: String,
    link: String,
    url: String,
): PluginLinkResult = pluginCall("plugins.linkCard", buildJsonObject {
    put("pluginId", pluginId)
    put("link", link)
    put("url", url)
})

suspend fun HostClient.kettuCommands(): List<YuyuCommand> =
    pluginCall<CommandListWire>("commands.list").commands

suspend fun HostClient.kettuRoles(): List<YuyuRole> =
    pluginCall<RoleListWire>("roles.list").roles
