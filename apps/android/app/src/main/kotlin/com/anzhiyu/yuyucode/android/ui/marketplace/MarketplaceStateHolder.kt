package com.anzhiyu.yuyucode.android.ui.marketplace

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.kit.model.AgentOwnPlugins
import com.anzhiyu.yuyucode.kit.model.BuiltInSkill
import com.anzhiyu.yuyucode.kit.model.CatalogServer
import com.anzhiyu.yuyucode.kit.model.CommunityDirectory
import com.anzhiyu.yuyucode.kit.model.CommunityInstalled
import com.anzhiyu.yuyucode.kit.model.CommunityItem
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.MarketCatalog
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketPublished
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkills
import com.anzhiyu.yuyucode.kit.model.McpCheck
import com.anzhiyu.yuyucode.kit.model.McpDiscovery
import com.anzhiyu.yuyucode.kit.model.McpServerInsight
import com.anzhiyu.yuyucode.kit.model.McpStatus
import com.anzhiyu.yuyucode.kit.model.McpTerminalRow
import com.anzhiyu.yuyucode.kit.model.McpToolChanges
import com.anzhiyu.yuyucode.kit.model.SkillUpdateInfo
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry

/** Maps a route-level filter string into a Discover category filter chip. */
internal fun parseDiscoverFilter(raw: String?): DiscoverKindFilter = when (raw?.lowercase()) {
    "plugins" -> DiscoverKindFilter.Plugins
    "skills" -> DiscoverKindFilter.Skills
    "mcp" -> DiscoverKindFilter.Mcp
    "workflows" -> DiscoverKindFilter.Workflows
    "themes", "theme" -> DiscoverKindFilter.Themes
    else -> DiscoverKindFilter.All
}

/** Maps a route-level filter string into an Installed category filter chip. */
internal fun parseInstalledFilter(raw: String?): InstalledKindFilter = when (raw?.lowercase()) {
    "plugins" -> InstalledKindFilter.Plugins
    "mcp" -> InstalledKindFilter.Mcp
    "skills" -> InstalledKindFilter.Skills
    "workflows" -> InstalledKindFilter.Workflows
    "themes", "theme" -> InstalledKindFilter.Themes
    else -> InstalledKindFilter.All
}

/** Maps a Discover category filter into the host's `marketCommunity` `kind` parameter. */
internal fun discoverKindQueryParam(filter: DiscoverKindFilter): String? = when (filter) {
    DiscoverKindFilter.Plugins -> "agent-plugin"
    DiscoverKindFilter.Skills -> "skill"
    DiscoverKindFilter.Mcp -> "mcp-server"
    DiscoverKindFilter.Workflows -> "workflow"
    DiscoverKindFilter.Themes -> "theme"
    DiscoverKindFilter.All -> null
}

/** Normalized `(query, kind)` key tracking which Discover community dataset is currently cached. */
internal data class MarketplaceCommunityQuery(
    val query: String,
    val kind: String?,
)

/** Saved LazyColumn scroll offset for a Marketplace space. */
internal data class MarketplaceScrollPosition(
    val index: Int = 0,
    val offset: Int = 0,
)

/** Determines what network work (if any) is needed when Marketplace mounts or switches hosts. */
internal enum class MarketplaceEntryLoadAction {
    NONE,
    FULL_LOAD,
    REFRESH_INSTALLED_ONLY,
}

/** Retained per-host UI state and fetched datasets for Marketplace. */
internal data class MarketplaceUiSnapshot(
    val selectedTab: MarketTabKind = MarketTabKind.Discover,
    val searchQuery: String = "",
    val discoverFilter: DiscoverKindFilter = DiscoverKindFilter.All,
    val expandedDiscoverSection: DiscoverSectionId? = null,
    val installedFilter: InstalledKindFilter = InstalledKindFilter.All,
    val discoverScroll: MarketplaceScrollPosition = MarketplaceScrollPosition(),
    val installedScroll: MarketplaceScrollPosition = MarketplaceScrollPosition(),

    // Core Marketplace datasets
    val catalog: MarketCatalog? = null,
    val searchResults: List<CatalogServer>? = null,
    val skillsCatalog: MarketSkills? = null,
    val community: CommunityDirectory? = null,
    val communityItems: List<CommunityItem> = emptyList(),
    val communityYours: List<CommunityItem> = emptyList(),
    val communityNext: String? = null,
    val loadingMoreCommunity: Boolean = false,
    val communityInstalledState: CommunityInstalled? = null,

    val settings: MarketSettings = MarketSettings(),
    val connections: Map<String, MarketConnection> = emptyMap(),
    val keyNames: Map<String, List<String>> = emptyMap(),
    val mcpStatus: McpStatus? = null,
    val mcpChecks: Map<String, McpCheck> = emptyMap(),
    val mcpInsights: Map<String, McpServerInsight> = emptyMap(),
    val mcpToolChanges: Map<String, McpToolChanges> = emptyMap(),
    val mcpDiscovery: McpDiscovery? = null,
    val mcpTerminalRows: List<McpTerminalRow> = emptyList(),

    val installedPlugins: List<InstalledYuyuPlugin> = emptyList(),
    val ownPlugins: AgentOwnPlugins? = null,
    val builtInSkills: List<BuiltInSkill> = emptyList(),
    val skillUpdates: List<SkillUpdateInfo> = emptyList(),
    val updatingAll: Boolean = false,
    val published: MarketPublished? = null,
    val workflowList: List<WorkflowEntry> = emptyList(),

    val hasLoadedOnce: Boolean = false,
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val error: String? = null,
    val installingKeys: Set<String> = emptySet(),
    val lastFetchedCommunityQuery: MarketplaceCommunityQuery? = null,
    val lastFetchedSearchQuery: String? = null,
    val installedDirty: Boolean = false,
    val catalogDirty: Boolean = false,
    val lastLoadedConnectionEpoch: Long = -1L,
    /** The signed-in connection the account's datasets were read over; see [keptFor]. */
    val routes: MarketRouteCache? = null,
) {
    /**
     * This state for the connection and account of [current]: what an earlier one could see, such as
     * private listings, is left out, and everything loads again.
     */
    fun keptFor(current: MarketRouteCache): MarketplaceUiSnapshot = if (routes === current) this else copy(
        community = null,
        communityItems = emptyList(),
        communityYours = emptyList(),
        communityNext = null,
        loadingMoreCommunity = false,
        communityInstalledState = null,
        ownPlugins = null,
        published = null,
        hasLoadedOnce = false,
        loading = true,
        refreshing = false,
        error = null,
        lastFetchedCommunityQuery = null,
        lastFetchedSearchQuery = null,
        lastLoadedConnectionEpoch = -1L,
        routes = current,
    )

    /** Whether [query] and [filter] are still what Discover asks for. */
    fun asksFor(query: String, filter: DiscoverKindFilter): Boolean =
        searchQuery.trim() == query && discoverFilter == filter

    fun scrollPositionFor(tab: MarketTabKind): MarketplaceScrollPosition = when (tab) {
        MarketTabKind.Discover -> discoverScroll
        MarketTabKind.Installed -> installedScroll
    }
}

/**
 * Host-scoped retained state holder for Marketplace so pushing item detail routes and returning
 * via Back preserves tab, filter, search, scroll position, and fetched catalog/installed caches
 * without resetting to loading or refetching unnecessarily.
 */
internal class MarketplaceStateHolder {
    private val _state = MutableStateFlow(MarketplaceUiSnapshot())
    val state: StateFlow<MarketplaceUiSnapshot> = _state.asStateFlow()

    private val navLock = Any()
    private var returningFromChild: Boolean = false
    private var retainedActiveHostId: String? = null

    /** Records that Marketplace navigated forward to a detail/child route for [activeHostId]. */
    fun markNavigatedToChild(activeHostId: String) {
        synchronized(navLock) {
            returningFromChild = true
            retainedActiveHostId = activeHostId
        }
    }

    /**
     * Resolves the active host ID when Marketplace mounts and reports whether this mount is a
     * Back return from a pushed child/detail screen.
     */
    fun consumeEntryHostId(routeHostId: String): Pair<String, Boolean> = synchronized(navLock) {
        if (returningFromChild) {
            returningFromChild = false
            (retainedActiveHostId ?: routeHostId) to true
        } else {
            retainedActiveHostId = null
            routeHostId to false
        }
    }

    /**
     * Reconciles route entry parameters with retained state:
     * - Returning from a child/detail route leaves tab, filters, search, scroll, and caches untouched.
     * - Fresh entry applies [initialTab] / [initialFilter] and resets transient navigation controls
     *   while retaining previously fetched datasets so cached items display immediately.
     */
    fun onEnter(
        initialTab: MarketTabKind,
        initialFilter: String?,
        isReturningFromChild: Boolean,
    ) {
        if (isReturningFromChild) return
        val nextDiscoverFilter = parseDiscoverFilter(initialFilter)
        val nextInstalledFilter = parseInstalledFilter(initialFilter)
        _state.update { cur ->
            cur.copy(
                selectedTab = initialTab,
                searchQuery = "",
                discoverFilter = nextDiscoverFilter,
                expandedDiscoverSection = null,
                installedFilter = nextInstalledFilter,
                discoverScroll = MarketplaceScrollPosition(),
                installedScroll = MarketplaceScrollPosition(),
                loading = !cur.hasLoadedOnce,
                error = null,
            )
        }
    }

    /** Computes the normalized community query key for [searchQuery] and [discoverFilter]. */
    fun desiredCommunityQuery(
        searchQuery: String,
        discoverFilter: DiscoverKindFilter,
    ): MarketplaceCommunityQuery {
        val trimmed = searchQuery.trim()
        return MarketplaceCommunityQuery(
            query = trimmed,
            kind = if (trimmed.isNotEmpty()) null else discoverKindQueryParam(discoverFilter),
        )
    }

    /**
     * Determines whether mounting or switching to this host requires a full load, an installed-only
     * silent refresh (after a detail-screen mutation or reconnect), or no network fetch at all.
     */
    fun resolveEntryLoadAction(connectionEpoch: Long): MarketplaceEntryLoadAction {
        val cur = _state.value
        if (!cur.hasLoadedOnce || cur.catalogDirty) {
            return MarketplaceEntryLoadAction.FULL_LOAD
        }
        val epochChanged = cur.lastLoadedConnectionEpoch >= 0L && cur.lastLoadedConnectionEpoch != connectionEpoch
        if (cur.installedDirty || epochChanged) {
            return MarketplaceEntryLoadAction.REFRESH_INSTALLED_ONLY
        }
        return MarketplaceEntryLoadAction.NONE
    }

    /**
     * Returns true only when [searchQuery] or [discoverFilter] differs from the dataset already
     * cached on this host, avoiding redundant refetches and pagination resets on Back return.
     */
    fun shouldFetchDiscoverQuery(
        searchQuery: String,
        discoverFilter: DiscoverKindFilter,
    ): Boolean {
        val cur = _state.value
        if (!cur.hasLoadedOnce || cur.loading) return false
        val trimmed = searchQuery.trim()
        val expected = desiredCommunityQuery(trimmed, discoverFilter)
        val communityMatches = cur.lastFetchedCommunityQuery == expected
        val searchMatches = if (trimmed.isEmpty()) {
            cur.searchResults == null
        } else {
            cur.lastFetchedSearchQuery == trimmed
        }
        return !(communityMatches && searchMatches)
    }

    fun update(transform: (MarketplaceUiSnapshot) -> MarketplaceUiSnapshot) {
        _state.update(transform)
    }

    /** Drops what was read over another connection or account than [routes]. */
    fun keepFor(routes: MarketRouteCache) = _state.update { it.keptFor(routes) }

    /** Keeps what a read over [routes] brought, unless the connection or account changed meanwhile. */
    fun updateFor(routes: MarketRouteCache, transform: (MarketplaceUiSnapshot) -> MarketplaceUiSnapshot) {
        _state.update { if (it.routes === routes) transform(it) else it }
    }

    fun setSelectedTab(tab: MarketTabKind) {
        _state.update { cur -> if (cur.selectedTab == tab) cur else cur.copy(selectedTab = tab) }
    }

    fun setSearchQuery(query: String) {
        _state.update { cur -> if (cur.searchQuery == query) cur else cur.copy(searchQuery = query) }
    }

    fun setDiscoverFilter(filter: DiscoverKindFilter) {
        _state.update { cur -> if (cur.discoverFilter == filter) cur else cur.copy(discoverFilter = filter) }
    }

    fun setExpandedDiscoverSection(section: DiscoverSectionId?) {
        _state.update { cur ->
            if (cur.expandedDiscoverSection == section) cur else cur.copy(expandedDiscoverSection = section)
        }
    }

    fun setInstalledFilter(filter: InstalledKindFilter) {
        _state.update { cur -> if (cur.installedFilter == filter) cur else cur.copy(installedFilter = filter) }
    }

    fun saveScrollPosition(tab: MarketTabKind, index: Int, offset: Int) {
        val next = MarketplaceScrollPosition(index = index.coerceAtLeast(0), offset = offset.coerceAtLeast(0))
        _state.update { cur ->
            when (tab) {
                MarketTabKind.Discover -> if (cur.discoverScroll == next) cur else cur.copy(discoverScroll = next)
                MarketTabKind.Installed -> if (cur.installedScroll == next) cur else cur.copy(installedScroll = next)
            }
        }
    }

    /** Flags that installed/connection state changed on a detail screen and should refresh silently on return. */
    fun markInstalledDirty() {
        _state.update { cur -> if (cur.installedDirty) cur else cur.copy(installedDirty = true) }
    }

    /** Flags that catalog/published listings changed (e.g. publish/delete) and need a full reload on return. */
    fun markCatalogDirty() {
        _state.update { cur ->
            if (cur.catalogDirty && cur.installedDirty) cur else cur.copy(catalogDirty = true, installedDirty = true)
        }
    }

    /** Applies a live connection update directly into the retained cache. */
    fun applyConnectionChange(serverId: String, connection: MarketConnection) {
        _state.update { cur ->
            cur.copy(connections = cur.connections + (serverId to connection))
        }
    }

    /** Applies a live MCP health check update directly into the retained cache. */
    fun applyMcpCheckChange(serverId: String, check: McpCheck) {
        _state.update { cur ->
            cur.copy(mcpChecks = cur.mcpChecks + (serverId to check))
        }
    }

    /** Applies a live MCP tool-change diff directly into the retained cache. */
    fun applyMcpToolChanges(serverId: String, changes: McpToolChanges?) {
        _state.update { cur ->
            val next = if (changes == null) cur.mcpToolChanges - serverId else cur.mcpToolChanges + (serverId to changes)
            cur.copy(mcpToolChanges = next)
        }
    }
}
