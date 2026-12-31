package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.builtinSkills
import com.anzhiyu.yuyucode.kit.client.checkSkillUpdates
import com.anzhiyu.yuyucode.kit.client.communityInstalled
import com.anzhiyu.yuyucode.kit.client.discoverMcp
import com.anzhiyu.yuyucode.kit.client.marketCatalog
import com.anzhiyu.yuyucode.kit.client.marketCommunity
import com.anzhiyu.yuyucode.kit.client.marketConnections
import com.anzhiyu.yuyucode.kit.client.marketSearch
import com.anzhiyu.yuyucode.kit.client.marketSkills
import com.anzhiyu.yuyucode.kit.client.marketplace
import com.anzhiyu.yuyucode.kit.client.mcpChecks
import com.anzhiyu.yuyucode.kit.client.mcpInsight
import com.anzhiyu.yuyucode.kit.client.mcpStatus
import com.anzhiyu.yuyucode.kit.client.mcpTerminal
import com.anzhiyu.yuyucode.kit.client.mcpToolChanges
import com.anzhiyu.yuyucode.kit.client.ownPlugins
import com.anzhiyu.yuyucode.kit.client.plugins
import com.anzhiyu.yuyucode.kit.client.setPluginEnabled
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.model.BuiltInSkill
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.sync.withLock

private fun MarketplaceStateHolder.updateScoped(
    routes: MarketRouteCache?,
    transform: (MarketplaceUiSnapshot) -> MarketplaceUiSnapshot,
) {
    if (routes != null) updateFor(routes, transform) else update(transform)
}

/** A batch refresh can outlive its selection even if a request ignores cancellation. */
private suspend inline fun <T> readWhileCurrent(isCurrent: () -> Boolean, block: () -> T): Result<T> {
    if (!isCurrent()) throw CancellationException()
    val result = runCatchingActive(block)
    if (!isCurrent()) throw CancellationException()
    return result
}

/** Reloads the MCP servers, checks and terminals the computer manages. */
internal suspend fun MarketplaceStateHolder.loadMcpManaged(
    host: HostModel,
    routes: MarketRouteCache? = null,
    isCurrent: () -> Boolean = { true },
) {
    val prev = state.value
    val nextStatus = readWhileCurrent(isCurrent) { host.client.mcpStatus() }.getOrNull()
    val nextChecks = readWhileCurrent(isCurrent) { host.client.mcpChecks() }.getOrDefault(prev.mcpChecks)
    val nextInsights = readWhileCurrent(isCurrent) { host.client.mcpInsight().associateBy { it.serverId } }
        .getOrDefault(prev.mcpInsights)
    val nextToolChanges = readWhileCurrent(isCurrent) { host.client.mcpToolChanges().associateBy { it.serverId } }
        .getOrDefault(prev.mcpToolChanges)
    val nextDiscovery = readWhileCurrent(isCurrent) { host.client.discoverMcp() }.getOrNull()
    val nextTerminalRows = readWhileCurrent(isCurrent) { host.client.mcpTerminal() }.getOrDefault(emptyList())
    updateScoped(routes) { cur ->
        cur.copy(
            mcpStatus = nextStatus,
            mcpChecks = nextChecks,
            mcpInsights = nextInsights,
            mcpToolChanges = nextToolChanges,
            mcpDiscovery = nextDiscovery,
            mcpTerminalRows = nextTerminalRows,
        )
    }
}

// Serialize reads through publication so another refresh cannot look like a local settings edit.
private suspend fun MarketplaceStateHolder.withSettingsRefreshLock(
    routes: MarketRouteCache?,
    refresh: suspend () -> Unit,
) {
    if (routes == null) return refresh()
    routes.settingsRefreshMutex.withLock {
        if (state.value.routes !== routes) return@withLock
        refresh()
    }
}

/** A later successful list supersedes this one. Local edits win only over reads already started. */
private fun MarketplaceUiSnapshot.withPluginList(
    read: Long,
    plugins: List<InstalledYuyuPlugin>?,
): MarketplaceUiSnapshot {
    if (plugins == null || read <= appliedPluginRead) return this
    val edits = pluginEdits.filterValues { it >= read }
    val next = if (edits.isEmpty()) plugins else {
        val current = installedPlugins.associateBy { it.id }
        val ids = plugins.mapTo(mutableSetOf()) { it.id }
        plugins.mapNotNull { if (it.id in edits) current[it.id] else it } +
            installedPlugins.filter { it.id in edits && it.id !in ids }
    }
    return copy(installedPlugins = next, appliedPluginRead = read, pluginEdits = edits)
}

internal suspend fun MarketplaceStateHolder.togglePlugin(
    host: HostModel,
    routes: MarketRouteCache,
    id: String,
    on: Boolean,
) {
    val reply = host.client.setPluginEnabled(id, on)
    updatePlugins(routes) { plugins ->
        plugins.map { if (it.id == reply.id && it.updatedAt <= reply.updatedAt) reply else it }
    }
}

internal suspend fun MarketplaceStateHolder.loadChangedPlugins(host: HostModel, routes: MarketRouteCache) {
    val read = beginPluginRead()
    val plugins = runCatchingActive { host.client.plugins() }.getOrNull() ?: return
    updateFor(routes) { it.withPluginList(read, plugins) }
}

/** Reloads what is installed on [host] and keeps the catalog. */
internal suspend fun MarketplaceStateHolder.loadInstalled(
    host: HostModel,
    routes: MarketRouteCache? = null,
    refreshThemes: suspend () -> Unit,
) = withSettingsRefreshLock(routes) {
    val prev = state.value
    val nextSettings = runCatchingActive { host.client.marketplace() }.getOrDefault(prev.settings)
    val nextConnections = runCatchingActive { host.client.marketConnections() }.getOrDefault(prev.connections)
    (routes ?: host.state.value.marketRoutes).reloadKeys(host.client)
    val pluginRead = beginPluginRead()
    val nextPlugins = runCatchingActive { host.client.plugins() }.getOrNull()
    val nextOwnPlugins = runCatchingActive { host.client.ownPlugins(refresh = false) }.getOrDefault(prev.ownPlugins)
    val nextWorkflows = runCatchingActive { host.client.workflows() }.getOrDefault(prev.workflowList)
    runCatchingActive { refreshThemes() }
    loadMcpManaged(host, routes)
    val nextBuiltInSkills = runCatchingActive {
        host.client.builtinSkills().skills.map { info ->
            BuiltInSkill(
                name = info.name,
                description = info.description,
                enabled = info.enabled,
                group = info.group,
                disabledByGroup = info.disabledByGroup,
            )
        }
    }.getOrDefault(prev.builtInSkills)
    val nextSkillUpdates = runCatchingActive { host.client.checkSkillUpdates().updates.values.toList() }
        .getOrDefault(prev.skillUpdates)
    val nextCommunityInstalled = runCatchingActive { host.client.communityInstalled(refresh = false) }
        .getOrDefault(prev.communityInstalledState)
    updateScoped(routes) { cur ->
        val settingsChanged = cur.settings !== prev.settings
        cur.withPluginList(pluginRead, nextPlugins).copy(
            settings = if (settingsChanged) cur.settings else nextSettings,
            connections = nextConnections,
            ownPlugins = nextOwnPlugins,
            workflowList = nextWorkflows,
            builtInSkills = nextBuiltInSkills,
            skillUpdates = nextSkillUpdates,
            communityInstalledState = nextCommunityInstalled,
            installedDirty = cur.installedDirty && (settingsChanged || nextPlugins == null),
            lastLoadedConnectionEpoch = host.state.value.connectionEpoch,
        )
    }
}

/**
 * Loads the catalog and what is installed on [host]. When the page closes first, this throws, stores
 * nothing and leaves [MarketplaceUiSnapshot.hasLoadedOnce] as it was, so the next visit loads again.
 */
internal suspend fun MarketplaceStateHolder.loadAll(
    host: HostModel,
    refreshRemote: Boolean,
    routes: MarketRouteCache? = null,
    isCurrent: () -> Boolean = { true },
    refreshThemes: suspend () -> Unit,
) {
    if (!isCurrent()) throw CancellationException()
    val owner = currentCoroutineContext().job
    cancelCommunityPagination()
    updateScoped(routes) { cur ->
        cur.copy(
            loading = if (refreshRemote) false else !cur.hasLoadedOnce,
            refreshing = refreshRemote,
            refreshOwner = owner,
            error = null,
            communityError = null,
        )
    }
    try {
        val refresh: suspend () -> Unit = {
            val prev = state.value
            val nextSettings = readWhileCurrent(isCurrent) { host.client.marketplace() }.getOrDefault(prev.settings)
            val nextConnections = readWhileCurrent(isCurrent) { host.client.marketConnections() }.getOrDefault(prev.connections)
            readWhileCurrent(isCurrent) { (routes ?: host.state.value.marketRoutes).reloadKeys(host.client) }
            val pluginRead = beginPluginRead()
            val nextPlugins = readWhileCurrent(isCurrent) { host.client.plugins() }.getOrNull()
            val nextOwnPlugins = readWhileCurrent(isCurrent) { host.client.ownPlugins(refresh = refreshRemote) }.getOrNull()
            val nextWorkflows = readWhileCurrent(isCurrent) { host.client.workflows() }.getOrDefault(emptyList())
            readWhileCurrent(isCurrent) { refreshThemes() }
            loadMcpManaged(host, routes, isCurrent)
            val nextCatalog = readWhileCurrent(isCurrent) { host.client.marketCatalog(refresh = refreshRemote) }.getOrNull()
            val nextSkillsCatalog = readWhileCurrent(isCurrent) { host.client.marketSkills(refresh = refreshRemote) }.getOrNull()
            val nextBuiltInSkills = readWhileCurrent(isCurrent) {
                host.client.builtinSkills().skills.map { info ->
                    BuiltInSkill(
                        name = info.name,
                        description = info.description,
                        enabled = info.enabled,
                        group = info.group,
                        disabledByGroup = info.disabledByGroup,
                    )
                }
            }.getOrDefault(nextSkillsCatalog?.builtIn.orEmpty())
            val nextSkillUpdates = readWhileCurrent(isCurrent) { host.client.checkSkillUpdates().updates.values.toList() }
                .getOrDefault(prev.skillUpdates)
            val nextCommunityInstalled = readWhileCurrent(isCurrent) { host.client.communityInstalled(refresh = refreshRemote) }
                .getOrNull()
            val currentSnapshot = state.value
            val trimmedQuery = currentSnapshot.searchQuery.trim()
            val activeDiscoverFilter = currentSnapshot.discoverFilter
            val desiredQuery = desiredCommunityQuery(trimmedQuery, activeDiscoverFilter)
            val nextSearchResults = if (trimmedQuery.isNotEmpty()) {
                readWhileCurrent(isCurrent) { host.client.marketSearch(trimmedQuery).items }.getOrNull()
            } else {
                null
            }
            val commResult = readWhileCurrent(isCurrent) {
                host.client.marketCommunity(
                    query = trimmedQuery.ifBlank { null },
                    kind = desiredQuery.kind,
                    refresh = refreshRemote,
                )
            }
            val comm = commResult.getOrNull()
            val nextCommunityItems = comm?.items ?: prev.communityItems
            val nextCommunityYours = comm?.yours ?: prev.communityYours
            updateScoped(routes) { cur ->
                // Another search or kind was picked meanwhile: its own fetch brings its listings.
                val asked = cur.asksFor(trimmedQuery, activeDiscoverFilter)
                val settingsChanged = cur.settings !== prev.settings
                cur.withPluginList(pluginRead, nextPlugins).copy(
                    settings = if (settingsChanged) cur.settings else nextSettings,
                    connections = nextConnections,
                    ownPlugins = nextOwnPlugins,
                    workflowList = nextWorkflows,
                    catalog = nextCatalog,
                    searchResults = nextSearchResults,
                    skillsCatalog = nextSkillsCatalog,
                    builtInSkills = nextBuiltInSkills,
                    skillUpdates = nextSkillUpdates,
                    communityInstalledState = nextCommunityInstalled,
                    community = comm?.takeIf { asked } ?: cur.community,
                    communityItems = comm?.items?.takeIf { asked } ?: cur.communityItems,
                    communityYours = comm?.yours?.takeIf { asked } ?: cur.communityYours,
                    communityNext = if (comm != null && asked) comm.next else cur.communityNext,
                    loadingMoreCommunity = false,
                    communityQueryEpoch = cur.communityQueryEpoch + 1L,
                    hasLoadedOnce = true,
                    loading = false,
                    installedDirty = cur.installedDirty && (settingsChanged || nextPlugins == null),
                    catalogDirty = false,
                    lastLoadedConnectionEpoch = host.state.value.connectionEpoch,
                    // Without the page, the list is still the one an earlier category returned.
                    lastFetchedCommunityQuery = if (comm != null && asked) desiredQuery else cur.lastFetchedCommunityQuery,
                    communityError = when {
                        !asked -> cur.communityError
                        comm != null -> null
                        else -> commResult.exceptionOrNull()?.message?.takeIf { it.isNotBlank() }
                            ?: YuyuStrings.t("Could not load Marketplace")
                    },
                    lastFetchedSearchQuery = trimmedQuery.ifEmpty { null },
                )
            }
            cancelInFlightCommunityLoadMore()
            (routes ?: host.state.value.marketRoutes).seedFromCatalog(
                hostId = host.id,
                catalog = nextCatalog,
                searchResults = nextSearchResults,
                skillsCatalog = nextSkillsCatalog,
                communityList = nextCommunityItems,
                communityYours = nextCommunityYours,
            )
        }
        runCatchingActive { withSettingsRefreshLock(routes, refresh) }.onFailure { err ->
            if (!isCurrent()) throw err
            updateScoped(routes) { cur ->
                cur.copy(loading = false, error = err.message ?: YuyuStrings.t("Could not load Marketplace"))
            }
        }
    } finally {
        updateScoped(routes) { cur ->
            if (cur.refreshOwner === owner) cur.copy(refreshing = false, refreshOwner = null) else cur
        }
    }
}
