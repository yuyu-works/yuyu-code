package com.anzhiyu.yuyucode.android.ui.marketplace

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.kit.model.CommunityDirectory
import com.anzhiyu.yuyucode.kit.model.CommunityItem
import com.anzhiyu.yuyucode.kit.model.MarketCatalog
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.McpToolChanges

class MarketplaceStateHolderTest {

    private fun communityItem(id: String, name: String, kind: String = "skill"): CommunityItem =
        CommunityItem(
            id = id,
            handle = "kettu",
            slug = id,
            name = name,
            kind = kind,
        )

    private fun seedLoadedState(
        holder: MarketplaceStateHolder,
        connectionEpoch: Long = 1L,
        searchQuery: String = "",
        discoverFilter: DiscoverKindFilter = DiscoverKindFilter.All,
    ) {
        val items = listOf(
            communityItem("skill-1", "Git Helper"),
            communityItem("skill-2", "PR Reviewer"),
        )
        val expectedQuery = holder.desiredCommunityQuery(searchQuery, discoverFilter)
        holder.update { cur ->
            cur.copy(
                catalog = MarketCatalog(fetchedAt = 1_000.0),
                community = CommunityDirectory(items = items, next = "cursor-page-2"),
                communityItems = items,
                communityNext = "cursor-page-2",
                hasLoadedOnce = true,
                loading = false,
                refreshing = false,
                error = null,
                installedDirty = false,
                catalogDirty = false,
                lastLoadedConnectionEpoch = connectionEpoch,
                lastFetchedCommunityQuery = expectedQuery,
                lastFetchedSearchQuery = searchQuery.trim().ifEmpty { null },
            )
        }
    }

    @Test
    fun `returning from item detail preserves tab, filters, search, scroll, and cached data without refetching`() {
        val holder = MarketplaceStateHolder()

        // Initial fresh open on host-1.
        val (firstHostId, firstReturning) = holder.consumeEntryHostId("host-1")
        assertEquals("host-1", firstHostId)
        assertFalse(firstReturning)
        holder.onEnter(MarketTabKind.Discover, initialFilter = null, isReturningFromChild = false)
        assertEquals(MarketplaceEntryLoadAction.FULL_LOAD, holder.resolveEntryLoadAction(connectionEpoch = 1L))

        // Populate fetched catalog + paginated items and mutate UI state.
        holder.setSelectedTab(MarketTabKind.Installed)
        holder.setInstalledFilter(InstalledKindFilter.Skills)
        holder.setDiscoverFilter(DiscoverKindFilter.Skills)
        holder.setSearchQuery("git")
        holder.setExpandedDiscoverSection(DiscoverSectionId.Development)
        holder.saveScrollPosition(MarketTabKind.Discover, index = 9, offset = 240)
        holder.saveScrollPosition(MarketTabKind.Installed, index = 4, offset = 112)
        seedLoadedState(
            holder = holder,
            connectionEpoch = 1L,
            searchQuery = "git",
            discoverFilter = DiscoverKindFilter.Skills,
        )

        // Navigate to detail screen and press Back.
        holder.markNavigatedToChild("host-1")
        val (returnedHostId, isReturning) = holder.consumeEntryHostId("host-1")
        assertEquals("host-1", returnedHostId)
        assertTrue(isReturning)
        holder.onEnter(MarketTabKind.Discover, initialFilter = null, isReturningFromChild = isReturning)

        val snap = holder.state.value
        assertEquals(MarketTabKind.Installed, snap.selectedTab)
        assertEquals(InstalledKindFilter.Skills, snap.installedFilter)
        assertEquals(DiscoverKindFilter.Skills, snap.discoverFilter)
        assertEquals("git", snap.searchQuery)
        assertEquals(DiscoverSectionId.Development, snap.expandedDiscoverSection)
        assertEquals(MarketplaceScrollPosition(9, 240), snap.scrollPositionFor(MarketTabKind.Discover))
        assertEquals(MarketplaceScrollPosition(4, 112), snap.scrollPositionFor(MarketTabKind.Installed))
        assertEquals(2, snap.communityItems.size)
        assertEquals("cursor-page-2", snap.communityNext)
        assertFalse(snap.loading)

        // Neither core reload nor discover query effect refetches cached data on Back return.
        assertEquals(MarketplaceEntryLoadAction.NONE, holder.resolveEntryLoadAction(connectionEpoch = 1L))
        assertFalse(holder.shouldFetchDiscoverQuery(snap.searchQuery, snap.discoverFilter))
    }

    @Test
    fun `detail-screen install mutation or reconnect triggers installed-only refresh while keeping cache`() {
        val holder = MarketplaceStateHolder()
        seedLoadedState(holder, connectionEpoch = 1L)

        // Installing/uninstalling an item in detail marks installed state dirty.
        holder.markInstalledDirty()
        assertEquals(
            MarketplaceEntryLoadAction.REFRESH_INSTALLED_ONLY,
            holder.resolveEntryLoadAction(connectionEpoch = 1L),
        )
        // Cached catalog & list items remain immediately visible without reverting to loading.
        assertFalse(holder.state.value.loading)
        assertEquals(2, holder.state.value.communityItems.size)

        // Clearing installedDirty returns to NONE until connection epoch changes (host reconnect).
        holder.update { it.copy(installedDirty = false) }
        assertEquals(MarketplaceEntryLoadAction.NONE, holder.resolveEntryLoadAction(connectionEpoch = 1L))
        assertEquals(
            MarketplaceEntryLoadAction.REFRESH_INSTALLED_ONLY,
            holder.resolveEntryLoadAction(connectionEpoch = 2L),
        )

        // Publishing or deleting a listing marks catalog dirty -> full reload.
        holder.markCatalogDirty()
        assertEquals(MarketplaceEntryLoadAction.FULL_LOAD, holder.resolveEntryLoadAction(connectionEpoch = 1L))
    }

    @Test
    fun `host switching retains selected host across detail return and isolates per-host caches`() {
        val routeHostState = MarketplaceStateHolder()
        val secondHostState = MarketplaceStateHolder()

        seedLoadedState(routeHostState, connectionEpoch = 1L)
        secondHostState.setSelectedTab(MarketTabKind.Installed)
        secondHostState.saveScrollPosition(MarketTabKind.Installed, index = 7, offset = 88)
        seedLoadedState(secondHostState, connectionEpoch = 3L)

        // User switched capsule from host-a to host-b and opened a detail screen on host-b.
        routeHostState.markNavigatedToChild("host-b")
        val (restoredHostId, returning) = routeHostState.consumeEntryHostId("host-a")
        assertEquals("host-b", restoredHostId)
        assertTrue(returning)

        secondHostState.onEnter(MarketTabKind.Discover, initialFilter = null, isReturningFromChild = returning)
        assertEquals(MarketTabKind.Installed, secondHostState.state.value.selectedTab)
        assertEquals(MarketplaceScrollPosition(7, 88), secondHostState.state.value.installedScroll)
        assertEquals(MarketplaceEntryLoadAction.NONE, secondHostState.resolveEntryLoadAction(connectionEpoch = 3L))

        // Leaving Marketplace completely resets the retained host override for the next fresh entry.
        val (freshHostId, freshReturning) = routeHostState.consumeEntryHostId("host-a")
        assertEquals("host-a", freshHostId)
        assertFalse(freshReturning)
    }

    @Test
    fun `fresh re-entry applies route initialTab and initialFilter while keeping cached catalog`() {
        val holder = MarketplaceStateHolder()
        holder.setSelectedTab(MarketTabKind.Discover)
        holder.setSearchQuery("postgres")
        holder.saveScrollPosition(MarketTabKind.Discover, index = 5, offset = 60)
        seedLoadedState(holder, connectionEpoch = 1L, searchQuery = "postgres")

        // Fresh entry (not returning from a child detail route) targeting Installed + mcp filter.
        holder.onEnter(
            initialTab = MarketTabKind.Installed,
            initialFilter = "mcp",
            isReturningFromChild = false,
        )

        val snap = holder.state.value
        assertEquals(MarketTabKind.Installed, snap.selectedTab)
        assertEquals(InstalledKindFilter.Mcp, snap.installedFilter)
        assertEquals(DiscoverKindFilter.Mcp, snap.discoverFilter)
        assertEquals("", snap.searchQuery)
        assertEquals(MarketplaceScrollPosition(0, 0), snap.discoverScroll)
        assertFalse(snap.loading)
        assertTrue(snap.hasLoadedOnce)
        assertEquals(2, snap.communityItems.size)
        // Changing discoverFilter/searchQuery relative to cached query triggers only a query update.
        assertTrue(holder.shouldFetchDiscoverQuery(snap.searchQuery, snap.discoverFilter))
    }

    @Test
    fun `live connection and tool-change updates mutate retained cache directly`() {
        val holder = MarketplaceStateHolder()
        seedLoadedState(holder)

        holder.applyConnectionChange("srv-1", MarketConnection.Connected())
        assertEquals(MarketConnection.Connected(), holder.state.value.connections["srv-1"])

        val diff = McpToolChanges(serverId = "srv-1", added = listOf("read_file"))
        holder.applyMcpToolChanges("srv-1", diff)
        assertEquals(diff, holder.state.value.mcpToolChanges["srv-1"])

        holder.applyMcpToolChanges("srv-1", null)
        assertNull(holder.state.value.mcpToolChanges["srv-1"])
    }
}
