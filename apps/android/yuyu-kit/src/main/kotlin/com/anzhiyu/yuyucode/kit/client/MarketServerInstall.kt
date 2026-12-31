package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BundlePlan
import com.anzhiyu.yuyucode.kit.model.CatalogServer
import com.anzhiyu.yuyucode.kit.model.CommunityIds
import com.anzhiyu.yuyucode.kit.model.MarketAgents
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job

/** One open form, bound to its original computer and server. Never retain the submitted keys. */
class MarketServerInstall(
    private val client: HostClient,
    private val id: String,
    private val pageScope: CoroutineScope? = null,
    private val sameHost: () -> Boolean = { true },
) {
    private var targetVersion: String? = null
    var registeredAgents: MarketAgents? = null
        private set
    val registered: Boolean get() = registeredAgents != null

    fun nameFor(current: List<MarketServer>, sourceId: String = id): String =
        MarketServer.nameFor(sourceId, current.filterNot { it.id == id })

    private suspend fun checkPage() {
        currentCoroutineContext().ensureActive()
        if (!sameHost()) throw CancellationException()
    }

    /** A lost reply can confirm installation on readback, but must not start a key write. */
    private suspend fun register(
        added: MarketServer,
        current: () -> Boolean,
        onRegistered: (MarketSettings) -> Unit,
    ): Boolean {
        val latest = if (id.startsWith("local-mcpb:")) client.marketplace() else null
        if (!current()) throw CancellationException()
        val previous = latest?.mcp?.firstOrNull { it.id == id }
        val entry = previous?.copy(title = added.title, version = added.version, spec = added.spec)
            ?: if (latest != null) added.copy(name = nameFor(latest.mcp)) else added
        var uncertain: Exception? = null
        val updated = if (latest != null && entry == previous) latest else try {
            val wire = if (latest != null) entry.copy(source = "registry") else entry
            client.editMarketServers(put = listOf(wire), isCurrent = current)
        } catch (error: Exception) {
            checkPage()
            if (error is CancellationException && error !is TimeoutCancellationException) throw error
            if (error is HostRpcException) {
                val uncertainCodes = setOf("internal", "offline", "timeout", "host_restarted")
                if (error.notSent || error.code !in uncertainCodes) throw error
            }
            uncertain = error
            client.marketplace()
        }
        checkPage()
        val saved = updated.mcp.firstOrNull { it.id == id }
        if (uncertain != null && saved?.spec != added.spec) {
            onRegistered(updated)
            throw uncertain
        }
        targetVersion = updated.mcpKeyTargetVersions[id]
        registeredAgents = saved?.agents ?: added.agents
        onRegistered(updated)
        return uncertain == null
    }

    /** Registration errors propagate. False means only the key write needs another attempt. */
    suspend fun install(
        values: Map<String, String>,
        onRegistered: (MarketSettings) -> Unit,
        isCurrent: () -> Boolean = { true },
        onKeysNeeded: () -> Unit = {},
        onKeysSaved: (Map<String, List<String>>) -> Unit = {},
        prepare: suspend () -> MarketServer,
    ): Boolean {
        val sheet = currentCoroutineContext().job
        fun current() = sheet.isActive && sameHost() && isCurrent()
        if (!current()) throw CancellationException()
        val filled = values.mapValues { it.value.trim() }.filterValues { it.isNotEmpty() }
        if (!registered) {
            val added = prepare()
            require(added.id == id)
            if (!current()) throw CancellationException()
            val needsKeys = filled.isNotEmpty()
            // Only the registration receipt belongs to the page. Closing the sheet stops
            // any further writes, including the legacy full-list fallback.
            val page = pageScope ?: CoroutineScope(currentCoroutineContext())
            val confirmed = page.async {
                runCatching {
                    val acknowledged = register(added, ::current, onRegistered)
                    if (needsKeys && !current() && sameHost()) onKeysNeeded()
                    acknowledged
                }
            }.await().getOrThrow()
            if (!current()) throw CancellationException()
            if (!confirmed && needsKeys) return false
        }
        if (filled.isEmpty()) return true
        val saved = try {
            client.setMarketKeys(id, filled, targetVersion)
        } catch (_: Exception) {
            // An error returned by a host may echo the input.
            null
        }
        if (!current()) throw CancellationException()
        if (saved != null) onKeysSaved(saved)
        return saved != null
    }
}

/** Commit consumes the token. Keep the returned server and its registration for retries on this form. */
class MarketBundleInstall(
    private val client: HostClient,
    private val plan: BundlePlan,
    private val pageScope: CoroutineScope? = null,
    private val sameHost: () -> Boolean = { true },
) {
    private var committed: Pair<CatalogServer, MarketServerInstall>? = null
    val registration: MarketServerInstall? get() = committed?.second

    fun needsHostUpdate(error: Throwable): Boolean =
        committed?.first?.id?.startsWith("local-mcpb:") == true && error is HostRpcException &&
            error.hostMessage.contains("must be manual: and a UUID")

    suspend fun install(
        values: Map<String, String>,
        currentServers: List<MarketServer>,
        onRegistered: (MarketSettings) -> Unit,
        isCurrent: () -> Boolean = { true },
        onKeysNeeded: () -> Unit = {},
        onKeysSaved: (Map<String, List<String>>) -> Unit = {},
    ): Boolean {
        currentCoroutineContext().ensureActive()
        if (!sameHost() || !isCurrent()) throw CancellationException()
        val split = plan.split(values)
        val (server, install) = committed ?: run {
            val added = client.bundleCommit(requireNotNull(plan.token), split.args)
            currentCoroutineContext().ensureActive()
            if (!sameHost() || !isCurrent()) throw CancellationException()
            val pair = added to MarketServerInstall(client, added.id, pageScope, sameHost)
            committed = pair
            pair
        }
        return install.install(split.env, onRegistered, isCurrent, onKeysNeeded, onKeysSaved) {
            MarketServer(
                id = server.id,
                name = install.nameFor(currentServers),
                title = server.title,
                source = if (CommunityIds.listingOf(server.id) != null) "kettu" else "manual",
                version = server.version.ifBlank { null },
                spec = server.spec,
            )
        }
    }
}
