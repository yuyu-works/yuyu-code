package com.anzhiyu.yuyucode.android.ui.marketplace

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNotSame
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.MarketSkillInstall
import com.anzhiyu.yuyucode.kit.client.SkillSaveFailed
import com.anzhiyu.yuyucode.kit.client.checkPluginUpdates
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** Leaving Marketplace while it loads stores nothing, so the next visit loads it. */
class MarketplaceCancelledLoadTest {

    private var pausedMethod: String? = null
    private var reached = CompletableDeferred<Unit>()
    private val channel = FixtureChannel(
        fallback = { method, _ ->
            if (method == pausedMethod) {
                reached.complete(Unit)
                awaitCancellation()
            }
            null
        },
    )
    private val host = HostModel(
        knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )

    @AfterEach
    fun tearDown() = host.stop()

    @Test
    fun `batch refresh stops at the first answer after switching computer`() = runTest {
        val holder = MarketplaceStateHolder()
        val routes = host.state.value.marketRoutes
        holder.keepFor(routes)
        var current = true
        channel.respondJson("settings.get", oneInstalled)
        val load = launch {
            holder.loadAll(host, refreshRemote = true, routes = routes, isCurrent = { current }) {
                current = false
            }
        }
        load.join()
        assertTrue(load.isCancelled)
        assertTrue(holder.state.value.settings.skills.isEmpty())
        assertFalse(holder.state.value.hasLoadedOnce)
        assertFalse(holder.state.value.refreshing)
    }

    @Test
    fun `leaving during the final batch refresh keeps the installed list dirty for the next visit`() = runTest {
        val holder = MarketplaceStateHolder()
        val routes = host.state.value.marketRoutes
        holder.keepFor(routes)
        holder.update { it.copy(hasLoadedOnce = true, loading = false, lastLoadedConnectionEpoch = 1L) }
        holder.markInstalledDirty()
        var selected = true
        channel.handle("settings.get") {
            selected = false
            Json.parseToJsonElement(oneInstalled)
        }
        val load = launch {
            holder.loadAll(host, refreshRemote = true, routes = routes, isCurrent = { selected }) {
                error("stale refresh")
            }
        }
        load.join()
        assertTrue(load.isCancelled)
        assertFalse(holder.state.value.refreshing)
        assertNull(holder.state.value.error)
        assertEquals(MarketplaceEntryLoadAction.REFRESH_INSTALLED_ONLY, holder.resolveEntryLoadAction(1L))
    }

    @Test
    fun `a load cancelled at any request does not count as loaded`() = runTest {
        for (method in listOf("market.connections", "market.catalog", "market.community")) {
            val holder = MarketplaceStateHolder()
            reached = CompletableDeferred()
            pausedMethod = method
            val load = launch { holder.loadAll(host, refreshRemote = false) {} }
            reached.await()
            load.cancelAndJoin()

            assertFalse(holder.state.value.hasLoadedOnce, method)
            assertNull(holder.state.value.error, method)
            assertEquals(MarketplaceEntryLoadAction.FULL_LOAD, holder.resolveEntryLoadAction(connectionEpoch = 0L))

            pausedMethod = null
            holder.loadAll(host, refreshRemote = false) {}
            assertTrue(holder.state.value.hasLoadedOnce, method)
        }
    }

    private val firstSkill = """{"id":"one","name":"Demo","source":"catalog"}"""
    private val secondSkill = """{"id":"two","name":"Demo copy","source":"catalog"}"""
    private val oneInstalled = """{"marketplace":{"skills":[$firstSkill]}}"""
    private val bothInstalled = """{"marketplace":{"skills":[$firstSkill,$secondSkill]}}"""

    private suspend fun MarketplaceStateHolder.refresh(
        routes: MarketRouteCache,
        full: Boolean,
        afterRead: suspend () -> Unit,
    ) {
        if (full) loadAll(host, refreshRemote = true, routes = routes, refreshThemes = afterRead)
        else loadInstalled(host, routes, afterRead)
    }

    private val plugin = """{"id":"p","source":{"kind":"kettu","id":"plglinear1"},"contents":{"name":"demo"}}"""
    private val held = plugin.dropLast(1) + ""","held":{"revision":"new"}}"""
    private val approved = plugin.dropLast(1) + ""","revision":"new"}"""
    private val other = plugin.replace("\"p\"", "\"other\"")

    private fun pluginList(vararg rows: String) = """{"plugins":[${rows.joinToString(",")}]}"""

    @Test
    fun lateSwitchReplyKeepsTheNewerPluginEvent() = runTest {
        val holder = host.marketplaceState
        val routes = host.state.value.marketRoutes
        holder.keepFor(routes)
        val release = CompletableDeferred<Unit>()
        val old = plugin.dropLast(1) + ""","enabled":false,"updatedAt":10}"""
        val latest = plugin.dropLast(1) + ""","enabled":true,"updatedAt":11}"""
        channel.handle("plugins.setEnabled") {
            release.await()
            Json.parseToJsonElement(old)
        }
        val request = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.togglePlugin(host, routes, "p", false)
        }
        channel.respondJson("plugins.list", pluginList(latest))
        holder.loadChangedPlugins(host, routes)
        release.complete(Unit)
        request.join()
        assertTrue(holder.state.value.installedPlugins.single().enabled)
        channel.respondJson("plugins.setEnabled", old.replace(":10}", ":12}"))
        holder.togglePlugin(host, routes, "p", false)
        assertFalse(holder.state.value.installedPlugins.single().enabled)
    }

    @Test
    fun `a plugin change off screen refreshes installed items on return to the same connection`() = runTest {
        val holder = host.marketplaceState
        val routes = host.state.value.marketRoutes
        val epoch = host.state.value.connectionEpoch
        holder.keepFor(routes)
        channel.respondJson("plugins.list", pluginList(plugin))
        holder.loadAll(host, refreshRemote = false, routes = routes) {}
        assertEquals(MarketplaceEntryLoadAction.NONE, holder.resolveEntryLoadAction(epoch))

        // Only the host is listening while the page is closed.
        channel.emitEvent("plugins.changed", Json.parseToJsonElement("""{"type":"plugins.changed"}"""))
        holder.onEnter(MarketTabKind.Installed, initialFilter = null, isReturningFromChild = false)
        holder.keepFor(routes)
        assertEquals(MarketplaceEntryLoadAction.REFRESH_INSTALLED_ONLY, holder.resolveEntryLoadAction(epoch))
        channel.fail("plugins.list", "offline")
        for (full in listOf(false, true)) {
            holder.refresh(routes, full) {}
            assertNull(holder.state.value.installedPlugins.single().held)
            holder.onEnter(MarketTabKind.Installed, initialFilter = null, isReturningFromChild = false)
            assertEquals(MarketplaceEntryLoadAction.REFRESH_INSTALLED_ONLY, holder.resolveEntryLoadAction(epoch))
        }
        channel.respondJson("plugins.list", pluginList(held))
        holder.loadInstalled(host, routes) {}
        assertEquals("new", holder.state.value.installedPlugins.single().held?.revision)
        assertEquals(MarketplaceEntryLoadAction.NONE, holder.resolveEntryLoadAction(epoch))
    }

    @Test
    fun `a late full or installed refresh keeps a newer plugins changed list`() = runTest {
        val routes = host.state.value.marketRoutes
        for (full in listOf(true, false)) {
            val holder = MarketplaceStateHolder()
            holder.keepFor(routes)
            channel.respondJson("plugins.list", pluginList(plugin, other))
            val readingThemes = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            val refresh = launch {
                holder.refresh(routes, full) {
                    readingThemes.complete(Unit)
                    release.await()
                }
            }
            readingThemes.await()
            channel.respondJson("plugins.list", pluginList(held))
            holder.loadChangedPlugins(host, routes)
            assertEquals("new", holder.state.value.installedPlugins.single().held?.revision)
            release.complete(Unit)
            refresh.join()
            val installed = holder.state.value.installedPlugins
            assertEquals("new", installed.single().held?.revision)
            val attention = buildInstalledAttentionRows(
                locale = "en", plugins = installed, servers = emptyList(), connections = emptyMap(),
                checks = emptyMap(), toolChanges = emptyMap(), terminalRows = emptyList(),
                workflows = emptyList(), agentNames = emptyMap(), hostName = "Studio",
            ).single()
            assertEquals("plugin-held:p", attention.key)
            assertTrue(attention.waits)

            channel.respondJson("plugins.list", pluginList(plugin))
            holder.refresh(routes, full) {}
            assertNull(holder.state.value.installedPlugins.single().held)
            channel.respondJson("plugins.list", pluginList(held))
            holder.refresh(routes, full) {}
            assertEquals("new", holder.state.value.installedPlugins.single().held?.revision)
            channel.respondJson("plugins.list", pluginList(approved))
            holder.refresh(routes, full) {}
            val updated = holder.state.value.installedPlugins.single()
            assertEquals("new", updated.revision)
            assertNull(updated.held)
            channel.respondJson("plugins.list", pluginList())
            holder.refresh(routes, full) {}
            assertTrue(holder.state.value.installedPlugins.isEmpty())
        }
    }

    @Test
    fun `plugin read failures retain the current list during either refresh`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        holder.keepFor(routes)
        channel.respondJson("plugins.list", pluginList(held))
        holder.loadInstalled(host, routes) {}
        val before = holder.state.value.installedPlugins
        assertEquals("new", before.single().held?.revision)
        channel.fail("plugins.list", "offline")
        for (full in listOf(true, false)) {
            holder.refresh(routes, full) {}
            assertEquals(before, holder.state.value.installedPlugins)
        }
    }

    @Test
    fun `a late event list keeps a batch edit and still refreshes untouched plugins`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        holder.keepFor(routes)
        channel.respondJson("plugins.checkUpdates", pluginList(held))
        val reading = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        channel.handle("plugins.list") {
            reading.complete(Unit)
            release.await()
            Json.parseToJsonElement(pluginList(plugin, other))
        }
        val event = launch { holder.loadChangedPlugins(host, routes) }
        reading.await()
        val changed = host.client.checkPluginUpdates("p")
        holder.updatePlugins(routes) { mergeUpdatedPlugins(it, changed) }
        release.complete(Unit)
        event.join()
        val after = holder.state.value.installedPlugins.associateBy { it.id }
        assertEquals("new", after["p"]?.held?.revision)
        assertNotNull(after["other"])
        channel.respondJson("plugins.list", pluginList(other))
        holder.loadChangedPlugins(host, routes)
        assertEquals("other", holder.state.value.installedPlugins.single().id)
    }

    @Test
    fun `overlapping refreshes publish both imports in order`() = runTest {
        channel.respondJson("plugins.list", pluginList())
        for ((firstFull, secondFull) in listOf(false to false, true to false, true to true)) {
            val routes = MarketRouteCache()
            val holder = MarketplaceStateHolder()
            holder.keepFor(routes)
            holder.markInstalledDirty()
            val firstRead = CompletableDeferred<Unit>()
            val finishFirst = CompletableDeferred<Unit>()
            val secondRead = CompletableDeferred<Unit>()
            val finishSecond = CompletableDeferred<Unit>()
            channel.respondJson("settings.get", oneInstalled)
            val first = launch {
                holder.refresh(routes, firstFull) {
                    firstRead.complete(Unit)
                    finishFirst.await()
                }
            }
            firstRead.await()
            channel.respondJson("settings.get", bothInstalled)
            val second = launch(start = CoroutineStart.UNDISPATCHED) {
                holder.refresh(routes, secondFull) {
                    secondRead.complete(Unit)
                    finishSecond.await()
                }
            }
            assertFalse(secondRead.isCompleted)
            finishFirst.complete(Unit)
            first.join()
            secondRead.await()
            assertEquals("one", holder.state.value.settings.skills.single().id)
            finishSecond.complete(Unit)
            second.join()
            val after = holder.state.value
            assertEquals(setOf("one", "two"), after.settings.skills.map { it.id }.toSet())
            assertFalse(after.installedDirty)
        }
    }

    @Test
    fun `a skill installed while the next refresh waits stays visible throughout`() = runTest {
        val routes = MarketRouteCache()
        val holder = MarketplaceStateHolder()
        holder.keepFor(routes)
        channel.respondJson("settings.get", oneInstalled)
        val finishFirst = CompletableDeferred<Unit>()
        val first = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.loadInstalled(host, routes) { finishFirst.await() }
        }
        val finishSecond = CompletableDeferred<Unit>()
        val second = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.loadAll(host, refreshRemote = true, routes = routes) { finishSecond.await() }
        }
        assertTrue(holder.state.value.refreshing)
        channel.respondJson("market.addSkill", secondSkill).respondJson("settings.update", bothInstalled)
        val (settings, saved) = MarketSkillInstall(host.client).install(SkillSource.Catalog("two")) { true }
        holder.updateFor(routes) { it.copy(settings = settings, error = "New notice") }
        channel.respondJson("settings.get", bothInstalled)
        finishFirst.complete(Unit)
        first.join()
        assertEquals(saved, holder.state.value.settings.skills.single { it.id == saved.id })
        finishSecond.complete(Unit)
        second.join()
        assertEquals(saved, holder.state.value.settings.skills.single { it.id == saved.id })
        assertEquals("New notice", holder.state.value.error)
    }

    @Test
    fun `cancelling a refresh releases the waiting refresh`() = runTest {
        val routes = MarketRouteCache()
        val holder = MarketplaceStateHolder()
        holder.keepFor(routes)
        channel.respondJson("settings.get", oneInstalled)
        val first = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.loadInstalled(host, routes) { awaitCancellation() }
        }
        channel.respondJson("settings.get", bothInstalled)
        val second = launch(start = CoroutineStart.UNDISPATCHED) { holder.loadInstalled(host, routes) {} }
        assertFalse(second.isCompleted)
        first.cancelAndJoin()
        withTimeout(1_000) { second.join() }
        assertEquals(2, holder.state.value.settings.skills.size)
    }

    @Test
    fun `a new route can finish while the previous route is still refreshing`() = runTest {
        val old = MarketRouteCache()
        val current = MarketRouteCache()
        val holder = MarketplaceStateHolder()
        holder.keepFor(old)
        channel.respondJson("settings.get", oneInstalled)
        val finishOld = CompletableDeferred<Unit>()
        val first = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.loadInstalled(host, old) { finishOld.await() }
        }
        var waitingRefreshRan = false
        val waiting = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.loadInstalled(host, old) { waitingRefreshRan = true }
        }
        holder.keepFor(current)
        channel.respondJson("settings.get", bothInstalled)
        withTimeout(1_000) { holder.loadInstalled(host, current) {} }
        assertTrue(first.isActive)
        assertEquals(2, holder.state.value.settings.skills.size)
        finishOld.complete(Unit)
        first.join()
        waiting.join()
        assertFalse(waitingRefreshRan)
        assertEquals(2, holder.state.value.settings.skills.size)
    }

    @Test
    fun `leaving during a skill download finishes registration without touching the closed page`() = runTest {
        val routes = host.state.value.marketRoutes
        for (fromDetail in listOf(false, true)) {
            val holder = MarketplaceStateHolder()
            holder.keepFor(routes)
            val download = CompletableDeferred<Unit>()
            channel.handle("market.addSkill") {
                download.await()
                Json.parseToJsonElement(secondSkill)
            }.respondJson("settings.get", oneInstalled).respondJson("settings.update", bothInstalled)
            var showedNotice = false
            val page = launch(start = CoroutineStart.UNDISPATCHED) {
                holder.installPageSkill(host, routes, SkillSource.Catalog("two"), "skill:two", fromDetail) { true }
                    ?.onSuccess { showedNotice = true }
            }
            assertTrue("skill:two" in holder.state.value.installingKeys)
            page.cancel()
            download.complete(Unit)
            page.join()

            assertFalse(showedNotice)
            assertNull(holder.state.value.error)
            holder.onEnter(MarketTabKind.Discover, initialFilter = null, isReturningFromChild = true)
            assertEquals(listOf("one", "two"), holder.state.value.settings.skills.map { it.id })
            assertTrue(holder.state.value.installingKeys.isEmpty())
        }
    }

    @Test
    fun `a failed registration after leaving is visible on return and the card can retry`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        holder.keepFor(routes)
        val reply = CompletableDeferred<Unit>()
        channel.respondJson("market.addSkill", secondSkill).respondJson("settings.get", oneInstalled)
            .handle("settings.update") {
                reply.await()
                error("Registration rejected")
            }
        suspend fun install() = holder.installPageSkill(host, routes, SkillSource.Catalog("two"), "skill:two") { true }
        val page = launch(start = CoroutineStart.UNDISPATCHED) { install() }
        page.cancel()
        reply.complete(Unit)
        page.join()

        holder.onEnter(MarketTabKind.Discover, initialFilter = null, isReturningFromChild = false)
        assertEquals(skillInstallError(SkillSaveFailed()), holder.state.value.error)
        assertTrue(holder.state.value.installingKeys.isEmpty())
        channel.respondJson("settings.update", bothInstalled)
        assertTrue(install()?.isSuccess == true)
        assertNull(holder.state.value.error)
        assertTrue(holder.state.value.installingKeys.isEmpty())
    }

    @Test
    fun `only a successful reinstall publishes a new result even with equal settings`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        val key = "skill:two"
        suspend fun install() = holder.installPageSkill(host, routes, SkillSource.Catalog("two"), key, fromDetail = true) { true }
        channel.respondJson("market.addSkill", secondSkill).respondJson("settings.get", bothInstalled)
        assertTrue(install()?.isSuccess == true)
        val cached = holder.state.value
        assertTrue(cached.installedDirty)
        assertTrue(cached.settings.skills.any { it.id == "two" })
        val previous = checkNotNull(cached.lastSkillInstall)

        channel.fail("market.addSkill", "download_failed")
        assertTrue(install()?.isFailure == true)
        assertSame(previous, holder.state.value.lastSkillInstall)

        channel.respondJson("market.addSkill", secondSkill)
        assertTrue(install()?.isSuccess == true)
        val installed = checkNotNull(holder.state.value.lastSkillInstall)
        assertNotSame(previous, installed)
        assertEquals(key, installed.cardKey)
        assertEquals(cached.settings, installed.settings)

        holder.keepFor(MarketRouteCache())
        assertNull(holder.state.value.lastSkillInstall)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `a stalled skill install times out ten minutes after it starts and can retry`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        val key = "skill:two"
        suspend fun install() = holder.installPageSkill(host, routes, SkillSource.Catalog("two"), key) { true }
        val stalled = CompletableDeferred<Nothing>()
        channel.handle("market.addSkill") { stalled.await() }
        val page = launch(start = CoroutineStart.UNDISPATCHED) { install() }
        page.cancel()
        try {
            testScheduler.advanceTimeBy(599_999L)
            assertTrue(key in holder.state.value.installingKeys)
            testScheduler.advanceTimeBy(1L)
            testScheduler.runCurrent()
            assertTrue(page.isCompleted)
        } finally {
            stalled.cancel()
        }
        assertFalse(key in holder.state.value.installingKeys)
        assertEquals(
            YuyuStrings.t("Could not install skill") + " · " + YuyuStrings.t("Try again"),
            holder.state.value.error,
        )

        channel.respondJson("market.addSkill", secondSkill).respondJson("settings.get", bothInstalled)
        assertTrue(install()?.isSuccess == true)
        assertNull(holder.state.value.error)
    }

    @Test
    fun `a detail install keeps the card busy and owns its marker after leaving`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        val source = SkillSource.Yuyu("two")
        val key = discoverEntryKey("community", "two")
        val download = CompletableDeferred<Unit>()
        channel.handle("market.addSkill") {
            download.await()
            Json.parseToJsonElement(secondSkill)
        }.respondJson("settings.get", oneInstalled).respondJson("settings.update", bothInstalled)
        val detail = launch(start = CoroutineStart.UNDISPATCHED) {
            holder.installPageSkill(host, routes, source, key, fromDetail = true) { true }
        }
        detail.cancel()
        var repeated = false
        channel.handle("market.addSkill") {
            repeated = true
            Json.parseToJsonElement(secondSkill)
        }
        try {
            assertTrue("community:two" in holder.state.value.installingKeys)
            assertNull(holder.installPageSkill(host, routes, source, "community:two") { true })
            assertFalse(repeated)
            assertTrue(key in holder.state.value.installingKeys)
            assertNull(holder.state.value.error)
        } finally {
            download.complete(Unit)
        }
        detail.join()
        assertFalse(key in holder.state.value.installingKeys)
        assertTrue(holder.state.value.installedDirty)
    }

    @Test
    fun `switching computers during a skill download stops registration without a failure`() = runTest {
        val routes = host.state.value.marketRoutes
        val holder = MarketplaceStateHolder()
        holder.keepFor(routes)
        var selected = true
        var registered = false
        channel.handle("market.addSkill") {
            selected = false
            Json.parseToJsonElement(secondSkill)
        }.respondJson("settings.get", oneInstalled).handle("settings.update") {
            registered = true
            Json.parseToJsonElement(bothInstalled)
        }
        launch {
            holder.installPageSkill(host, routes, SkillSource.Catalog("two"), "skill:two") { selected }
        }.join()
        assertFalse(selected)
        assertFalse(registered)
        assertNull(holder.state.value.error)
        assertTrue(holder.state.value.installingKeys.isEmpty())
    }

    @Test
    fun `a late refresh keeps the installed skill by id and the newer notice`() = runTest {
        for (full in listOf(false, true)) {
            val holder = MarketplaceStateHolder()
            holder.markInstalledDirty()
            val read = CompletableDeferred<Unit>()
            val resume = CompletableDeferred<Unit>()
            channel.respondJson("settings.get", """{"marketplace":{"skills":[]}}""")
            val load = launch {
                val pause: suspend () -> Unit = {
                    read.complete(Unit)
                    resume.await()
                }
                if (full) holder.loadAll(host, refreshRemote = true, refreshThemes = pause)
                else holder.loadInstalled(host, refreshThemes = pause)
            }
            read.await()
            val row = """{"id":"saved","name":"Demo","source":"catalog"}"""
            channel.respondJson("market.addSkill", row)
                .respondJson("settings.update", """{"marketplace":{"skills":[$row]}}""")
            val (settings, added) = MarketSkillInstall(host.client).install(SkillSource.Catalog("demo")) { true }
            holder.update { it.copy(settings = settings, error = "New notice") }
            resume.complete(Unit)
            load.join()

            val after = holder.state.value
            assertEquals(added, after.settings.skills.single { it.id == added.id })
            assertEquals("New notice", after.error)
            assertTrue(after.installedDirty)
        }
    }

    @Test
    fun `an uninterrupted refresh publishes the host settings and clears the dirty flag`() = runTest {
        channel.respondJson("plugins.list", pluginList())
        channel.respondJson("settings.get", """{"marketplace":{"skills":[{"id":"saved","name":"Demo"}]}}""")
        for (full in listOf(false, true)) {
            val holder = MarketplaceStateHolder()
            holder.markInstalledDirty()
            if (full) holder.loadAll(host, refreshRemote = true) {} else holder.loadInstalled(host) {}
            assertEquals("saved", holder.state.value.settings.skills.single().id)
            assertFalse(holder.state.value.installedDirty)
        }
    }

    @Test
    fun `a cancelled refresh keeps the catalog and stops refreshing`() = runTest {
        val holder = MarketplaceStateHolder()
        holder.update { it.copy(hasLoadedOnce = true, loading = false, installedDirty = true) }
        val before = holder.state.value
        pausedMethod = "market.catalog"
        val load = launch { holder.loadAll(host, refreshRemote = true) {} }
        reached.await()
        assertTrue(holder.state.value.refreshing)
        load.cancelAndJoin()

        val after = holder.state.value
        assertFalse(after.refreshing)
        assertEquals(before.catalog, after.catalog)
        assertTrue(after.installedDirty)
    }

    @Test
    fun `a load without the community page does not pass the old list off as the new category`() = runTest {
        val holder = MarketplaceStateHolder()
        val all = holder.state.value.desiredCommunityQuery
        holder.update {
            it.copy(
                hasLoadedOnce = true,
                loading = false,
                lastFetchedCommunityQuery = all,
                communityNext = "all-2",
                discoverFilter = DiscoverKindFilter.Themes,
            )
        }
        holder.loadAll(host, refreshRemote = true) {}

        assertTrue(holder.state.value.communityFirstPageMissing)
        assertTrue(holder.state.value.communityFooter is CommunityFooter.Failed)
        assertNull(holder.beginLoadMoreCommunity(host.id))
    }

    @Test
    fun `leaving during an action is not shown as its failure`() {
        val holder = MarketplaceStateHolder()
        holder.showFailure(CancellationException("left"), "Could not install skill")
        assertNull(holder.state.value.error)
        holder.showFailure(IllegalStateException("refused"))
        assertEquals("refused", holder.state.value.error)
    }

    @Test
    fun `runCatchingActive stops a cancelled caller and keeps a timeout as a failure`() = runTest {
        var wentOn = false
        val started = CompletableDeferred<Unit>()
        val load = launch {
            runCatchingActive {
                started.complete(Unit)
                awaitCancellation()
            }
            wentOn = true
        }
        started.await()
        load.cancelAndJoin()
        assertFalse(wentOn)

        val timedOut = runCatchingActive { withTimeout(10) { awaitCancellation() } }
        assertNotNull(timedOut.exceptionOrNull())
    }
}
