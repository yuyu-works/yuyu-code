package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.editExistingMarketServer
import com.anzhiyu.yuyucode.kit.client.MarketServerInstall
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.kit.client.addCommunityWorkflow
import com.anzhiyu.yuyucode.kit.client.applyPluginUpdate
import java.io.File
import com.anzhiyu.yuyucode.kit.client.checkPluginUpdates
import com.anzhiyu.yuyucode.kit.client.plugins
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.CommunityInstalled
import com.anzhiyu.yuyucode.kit.model.CommunityStanding
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.MarketUpdateBatchSummary
import com.anzhiyu.yuyucode.kit.model.MarketUpdateOutcome
import com.anzhiyu.yuyucode.kit.model.PluginAvailableUpdate
import com.anzhiyu.yuyucode.kit.model.PluginContents
import com.anzhiyu.yuyucode.kit.model.PluginHeldUpdate
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.SkillFilesResult
import com.anzhiyu.yuyucode.kit.model.SkillSource
import com.anzhiyu.yuyucode.kit.model.SkillUpdateInfo
import com.anzhiyu.yuyucode.kit.model.ThemeInstallResponse
import com.anzhiyu.yuyucode.kit.model.ThemeMarketplaceSource
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import com.anzhiyu.yuyucode.kit.model.WorkflowSource
import com.anzhiyu.yuyucode.kit.model.YuyuThemeDefinition
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MarketUpdateAllTest {

    private class RecordingChannel(
        private val handler: suspend (method: String, params: JsonObject) -> JsonElement?,
    ) : HostChannel {
        val calls = mutableListOf<Pair<String, JsonObject>>()
        override val events: Flow<HostEvent> = emptyFlow()

        override suspend fun request(method: String, params: JsonObject): JsonElement? {
            calls += method to params
            return handler(method, params)
        }
    }

    @Test
    fun `local bundle switches use the latest row and never retry a conflict or revive a removal`() = runTest {
        val id = "local-mcpb:echo-1234abcd"
        val first = MarketServer(id, "echo", "Echo", "manual", "1.0.0", McpSpec(
            Json.parseToJsonElement("""{"type":"stdio","command":"node","args":["/v1/index.js"],"env":[]}"""),
        ))
        val rev = "a".repeat(64)
        fun current(on: Boolean) = """{
          "id":"$id","name":"private","title":"New Echo","source":"manual","version":"2.0.0",
          "spec":{"type":"stdio","command":"node","args":["/v2/index.js"],"env":[]},
          "agents":["codex"],"projects":{"mode":"only","paths":["/repo"]},"toolsOff":["erase"],
          "terminal":false,"run":{"mode":"folder","idleMinutes":8},"on":$on
        }"""
        fun reply(row: String) = Json.parseToJsonElement(
            """{"marketplace":{"mcp":[$row]},"mcpServerRevisions":{"$id":"$rev"}}""",
        )
        var response = reply(current(true))
        var conflict = false
        var refreshed: MarketSettings? = null
        val channel = RecordingChannel { method, _ ->
            when (method) {
                "settings.get" -> response
                "settings.update" -> if (conflict) throw HostRpcException("conflict", "changed") else response
                else -> error(method)
            }
        }
        val client = HostClient(channel)
        suspend fun toggle(on: Boolean) = client.editExistingMarketServer(
            first.copy(on = !on), first.copy(on = on), onRefresh = { refreshed = it },
        )
        for (on in listOf(false, true)) {
            response = reply(current(!on))
            toggle(on)
            assertEquals("settings.update", channel.calls.last().first)
            val patch = channel.calls.last().second["patch"]!!.jsonObject["marketplace"]!!
            assertEquals(Json.parseToJsonElement(
                """{"mcpExpectedRevision":"$rev","mcpEdit":{"put":[${current(on)}]}}""",
            ), patch)
        }
        response = reply(current(true))
        assertTrue(runCatching {
            client.editExistingMarketServer(first, first.copy(title = "Edited"), onRefresh = { refreshed = it })
        }.isFailure)
        conflict = true
        assertTrue(runCatching { toggle(false) }.isFailure)
        assertEquals("2.0.0", refreshed?.mcp?.single()?.version)
        assertEquals(3, channel.calls.count { it.first == "settings.update" })
        response = Json.parseToJsonElement("""{"marketplace":{"mcp":[${current(true)}]}}""")
        assertTrue(runCatching { toggle(false) }.isFailure)
        response = reply("")
        assertTrue(runCatching { toggle(true) }.isFailure)
        assertEquals(emptyList<MarketServer>(), refreshed?.mcp)
        assertEquals(3, channel.calls.count { it.first == "settings.update" })
    }

    @Test
    fun `local bundle update action cannot launch a connection check or claim a version`() = runTest {
        val channel = RecordingChannel { _, _ -> error("No request for a local file") }
        var reported = false
        val id = "local-mcpb:echo-1234abcd"
        assertFalse(canCheckMcpUpdate(id))
        runMcpUpdateCheck(id) {
            channel.request("market.checkMcp", JsonObject(emptyMap()))
            reported = true
        }
        assertTrue(channel.calls.isEmpty())
        assertFalse(reported)
        for (other in listOf("io.example/echo", "kettu:abcdefghij")) {
            assertTrue(canCheckMcpUpdate(other))
            runMcpUpdateCheck(other) { reported = true }
            assertTrue(reported)
        }
    }

    @Test
    fun `live settings and key events update an open workflow and inspector despite late reads`() = runTest {
        val id = "local-mcpb:echo"
        val routes = MarketRouteCache()
        fun server(key: String, on: Boolean = true) = """{
            "id":"$id","source":"manual","name":"echo","title":"Echo","on":$on,
            "spec":{"type":"stdio","command":"node","env":[{"name":"$key","input":true,"required":true}]}
        }"""
        fun settings(row: String) = """{"marketplace":{"mcp":[$row]}}"""
        val late = CompletableDeferred<JsonElement>()
        val started = CompletableDeferred<Unit>()
        var names = "{}"
        val client = HostClient(RecordingChannel { method, _ ->
            when (method) {
                "settings.get" -> { started.complete(Unit); late.await() }
                "market.keys" -> Json.parseToJsonElement(names)
                else -> error(method)
            }
        })
        fun change(row: String) = routes.marketEvent(HostEvent(
            "settings.changed", Json.parseToJsonElement("""{"settings":${settings(row)}}"""),
        ))
        suspend fun keys() {
            if (routes.marketEvent(HostEvent("market.keysChanged", null))) routes.reloadKeys(client)
        }
        fun status() = workflowMcpUseState("echo", routes.settings.value, emptyMap(), routes.keyNames.value)
        val read = launch { routes.reloadSettings(client) }
        started.await()
        routes.savedKeys(emptyMap())
        assertTrue(change(server("OLD")))
        assertTrue(status().unchecked)
        keys()
        assertFalse(status().ready)
        assertFalse(status().unchecked)
        val oldReceipt = routes.settingsReceipt()
        val oldSettings = routes.settings.value!!
        names = """{"$id":["NEW"]}"""
        keys()
        assertTrue(change(server("NEW")))
        routes.reloadKeys(client)
        late.complete(Json.parseToJsonElement(settings(server("OLD"))))
        read.join()
        oldReceipt(oldSettings)
        assertTrue(status().ready)
        assertEquals(false, routes.settings.value!!.mcp.single().missingRequiredInputs(routes.keyNames.value))
        change(server("NEW", false))
        assertFalse(status().ready)
        change("")
        assertTrue(routes.settings.value!!.mcp.isEmpty())
        assertFalse(status().ready)
        assertNull(MarketRouteCache().settings.value)
    }

    @Test
    fun `quick install and key events keep the workflow and market on the same computer`() = runTest {
        var names: String? = "{}"
        val channel = RecordingChannel { method, _ ->
            Json.parseToJsonElement(when (method) {
                "settings.update" -> """{"marketplace":{}}"""
                "marketplace.setKeys" -> """{"demo/echo":["KEY"]}"""
                "market.keys" -> names ?: error("offline")
                else -> error(method)
            })
        }
        val client = HostClient(channel)
        val routes = MarketRouteCache()
        val srv = MarketServer("demo/echo", "echo", "Echo", "registry", spec = McpSpec(
            Json.parseToJsonElement("""{"type":"stdio","command":"echo","env":[{"name":"KEY","input":true,"required":true}]}"""),
        ))
        routes.reloadKeys(client)
        assertEquals(true, srv.missingRequiredInputs(routes.keyNames.value))
        val install = MarketServerInstall(client, srv.id)
        assertTrue(install.install(mapOf("KEY" to "test"), {}, onKeysSaved = routes::savedKeys) { srv })
        assertEquals(false, srv.missingRequiredInputs(routes.keyNames.value))
        val done = McpInstallFlowStage.Ready(srv.id, srv.title, null, "all", "try")
        fun completion() = done.missingInputs(listOf(srv), routes.keyNames.value)
        assertEquals(false, completion())
        assertTrue(workflowMcpUseState(srv.name, null, emptyMap(), null).unchecked)
        val local = srv.copy(id = "local-mcpb:echo", source = "manual")
        fun row(server: MarketServer = local) = workflowMcpUseState(
            server.name, MarketSettings(mcp = listOf(server)), emptyMap(), routes.keyNames.value,
        )
        suspend fun change(reply: String?) {
            names = reply
            routes.keysChanged(client)
        }
        run {
            val deferred = CompletableDeferred<JsonElement>()
            val started = CompletableDeferred<Unit>()
            val slow = HostClient(RecordingChannel { _, _ -> started.complete(Unit); deferred.await() })
            val load = launch { routes.reloadKeys(slow) }
            started.await()
            change("{}")
            deferred.complete(Json.parseToJsonElement("""{"local-mcpb:echo":["KEY"]}"""))
            load.join()
        }
        assertFalse(row().ready)
        assertFalse(row().unchecked)
        assertEquals(true, completion())
        change("""{"local-mcpb:echo":["KEY"]}""")
        assertTrue(row().ready)
        assertFalse(row(local.copy(on = false)).ready)
        assertNull(MarketRouteCache().keyNames.value)
        change(null)
        assertNull(completion())
        assertFalse(row().ready)
        assertTrue(row().unchecked)
    }

    private fun samplePlugin(
        id: String = "p1",
        listingId: String = "aaaaaaaaaa",
        version: String = "1.0.0",
        revision: String = version,
        held: PluginHeldUpdate? = null,
        availableUpdate: PluginAvailableUpdate? = null,
        updateError: String? = null,
    ): InstalledYuyuPlugin = InstalledYuyuPlugin(
        id = id,
        source = PluginSource.Yuyu(listingId),
        revision = revision,
        contents = PluginContents(name = id, title = "Plugin $id", version = version),
        held = held,
        updateError = updateError,
        availableUpdate = availableUpdate,
    )

    private fun sampleSkill(
        listingId: String = "bbbbbbbbbb",
        version: String = "1.0.0",
    ): MarketSkill = MarketSkill(
        id = "kettu:$listingId",
        name = "release-notes",
        source = "kettu",
        origin = "kettu:$listingId",
        version = version,
    )

    private fun sampleWorkflow(
        id: String = "wf-1",
        listingId: String = "cccccccccc",
        version: String = "1.0.0",
        approval: WorkflowApproval = WorkflowApproval.APPROVED,
        pending: WorkflowEntry.PendingVersion? = null,
    ): WorkflowEntry = WorkflowEntry(
        id = id,
        source = WorkflowSource.COMMUNITY,
        workflow = Workflow(name = "Ship"),
        name = "Ship",
        approval = approval,
        hash = "hash-$version",
        origin = WorkflowOrigin.Community(
            listingId = listingId,
            version = version,
            handle = "pub",
            slug = "ship",
        ),
        pending = pending,
    )

    private fun sampleTheme(
        id: String = "theme-1",
        listingId: String = "dddddddddd",
        version: String = "1.0.0",
    ): InstalledTheme = InstalledTheme(
        id = id,
        theme = YuyuThemeDefinition(name = "Slate"),
        marketplace = ThemeMarketplaceSource(listingId = listingId, version = version),
    )

    private val available = PluginAvailableUpdate(version = "1.1.0", revision = "1.1.0")
    private val held = PluginHeldUpdate(version = "1.1.0", revision = "1.1.0")
    private val listed = CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0"))

    @Test
    fun accountSwitchDuringCheckDoesNotPublishOrApplySafeUpdate() = runTest {
        val routes = MarketRouteCache()
        var live = routes
        val plugin = samplePlugin()
        val calls = mutableListOf<String>()
        runMarketUpdateAll(
            candidates = listOf(InstalledUpdateCandidate.PluginUpdate(plugin, "1.1.0")),
            expectedSession = routes,
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = listOf(plugin), skills = emptyList(), skillUpdates = emptyList(),
                    communityInstalled = CommunityInstalled(standings = mapOf("aaaaaaaaaa" to listed)),
                    workflows = emptyList(), installedThemes = emptyList(), session = live,
                )
            },
            checkPluginUpdates = {
                calls += "check"
                live = MarketRouteCache()
                listOf(plugin.copy(availableUpdate = available))
            },
            applyPluginUpdate = { calls += "apply"; plugin },
            reloadPlugins = { calls += "reload"; emptyList() },
            onPluginsUpdated = { calls += "publish list" },
            onPluginUpdated = { calls += "publish item" },
            addSkill = { error("unexpected") },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("unexpected") },
        )
        assertEquals(listOf("check"), calls)
    }

    private inner class Computer(val name: String, val scope: CoroutineScope) {
        val store = MarketplaceStateHolder()
        val routes = MarketRouteCache()
        var live = routes
        var selected = true
        val page = MarketUpdatePage(store, routes) { selected && live === routes }
        val events = mutableListOf<String>()
        var plugins = listOf(samplePlugin())
        var themes = emptyList<InstalledTheme>()
        var verify: suspend () -> Boolean = { true }
        var check: suspend (String) -> List<InstalledYuyuPlugin> = { listOf(samplePlugin(availableUpdate = available)) }
        var applyUpdate: suspend (String) -> InstalledYuyuPlugin = { samplePlugin(version = "1.1.0") }
        var afterPublish: () -> Unit = {}
        var reload: suspend () -> List<InstalledYuyuPlugin> = { plugins }
        val standings = CommunityInstalled(
            standings = mapOf("aaaaaaaaaa" to listed, "eeeeeeeeee" to listed, "dddddddddd" to listed),
        )

        init {
            store.keepFor(routes)
        }

        fun start() = page.launch(
            scope = scope,
            verify = verify,
            update = { current ->
                runMarketUpdateAll(
                    candidates = buildInstalledUpdates(plugins, emptyList(), emptyList(), standings, emptyList(), themes),
                    expectedSession = routes,
                    latestState = {
                        MarketUpdateAllSnapshot(
                            plugins = plugins, skills = emptyList(), skillUpdates = emptyList(),
                            communityInstalled = standings, workflows = emptyList(), installedThemes = themes,
                            session = live.takeIf { current() },
                        )
                    },
                    checkPluginUpdates = { events += "check:$it"; check(it) },
                    applyPluginUpdate = { events += "apply:$it"; applyUpdate(it) },
                    reloadPlugins = { events += "reload"; reload() },
                    onPluginsUpdated = {
                        events += "publish list"
                        plugins = mergeUpdatedPlugins(plugins, it)
                        afterPublish()
                    },
                    onPluginUpdated = { events += "publish item"; plugins = mergeUpdatedPlugins(plugins, listOf(it)) },
                    addSkill = { error("unexpected") },
                    reloadSkill = { error("unexpected") },
                    addCommunityWorkflow = { error("unexpected") },
                    installTheme = { id, _ -> events += "theme:$id"; ThemeInstallResponse(status = "installed") },
                )
            },
            onResult = { result, current ->
                presentMarketUpdates(result, name, current, { events += it }) { events += "refresh" }
            },
        )

        fun leave() {
            selected = false
            page.cancel()
        }
    }

    @Test
    fun switchingBackWhileCheckingKeepsTheNewBatchBusyAndDropsTheOldReply() = runTest {
        val a = Computer("First", this)
        val b = Computer("Second", this)
        val shared = sampleTheme()
        a.themes = listOf(shared)
        b.themes = listOf(shared)
        b.plugins = listOf(samplePlugin(id = "p2", listingId = "eeeeeeeeee").copy(contents = a.plugins.single().contents))
        val oldAnswer = CompletableDeferred<Unit>()
        a.check = {
            withContext(NonCancellable) { oldAnswer.await() }
            listOf(samplePlugin(availableUpdate = available))
        }
        val old = a.start()
        try {
            assertEquals(listOf("check:p1"), a.events)
            a.leave()
            assertFalse(a.store.state.value.updatingAll)
            b.check = { listOf(b.plugins.single().copy(availableUpdate = available)) }
            b.applyUpdate = { b.plugins.single().copy(revision = "1.1.0") }
            b.start().join()
            assertEquals(
                listOf("check:p2", "publish list", "apply:p2", "publish item", "theme:dddddddddd",
                    "Second · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(2, 0, 0)), "refresh"),
                b.events,
            )
            b.leave()
            a.selected = true
            a.themes = listOf(shared.copy(marketplace = shared.marketplace!!.copy(version = "1.1.0")))
            val newAnswer = CompletableDeferred<Unit>()
            a.check = { newAnswer.await(); listOf(samplePlugin()) }
            val next = a.start()
            oldAnswer.complete(Unit)
            old.join()
            assertTrue(a.store.state.value.updatingAll)
            assertEquals(listOf("check:p1", "check:p1"), a.events)
            newAnswer.complete(Unit)
            next.join()
            assertEquals(listOf("check:p1", "check:p1", "publish list", "refresh"), a.events)
            assertFalse(a.store.state.value.updatingAll)
        } finally {
            oldAnswer.complete(Unit)
        }
    }

    @Test
    fun switchDuringPermissionPromptSendsNothing() = runTest {
        val a = Computer("First", this)
        val answer = CompletableDeferred<Boolean>()
        a.verify = { withContext(NonCancellable) { answer.await() } }
        val pending = a.start()
        try {
            assertTrue(a.store.state.value.updatingAll)
            a.leave()
            answer.complete(true)
            pending.join()
            assertTrue(a.events.isEmpty())
            assertFalse(a.store.state.value.updatingAll)
        } finally {
            answer.complete(true)
        }
    }

    @Test
    fun accountSwitchDuringApplyDropsTheReplyAndSkipsConflictRecovery() = runTest {
        for (conflict in listOf(false, true)) {
            val a = Computer("First", this)
            a.themes = listOf(sampleTheme())
            a.applyUpdate = {
                a.live = MarketRouteCache()
                a.store.keepFor(a.live)
                if (conflict) throw HostRpcException("conflict", "changed")
                samplePlugin(version = "1.1.0")
            }
            a.start().join()
            assertEquals(listOf("check:p1", "publish list", "apply:p1"), a.events)
            assertFalse(a.store.state.value.updatingAll)
        }
    }

    @Test
    fun accountChangeAfterPublishingStopsApplyAndLateConflictListsAreIgnored() = runTest {
        val a = Computer("First", this)
        a.afterPublish = { a.live = MarketRouteCache() }
        a.start().join()
        assertEquals(listOf("check:p1", "publish list"), a.events)
        assertFalse(a.store.state.value.updatingAll)

        val b = Computer("Second", this)
        b.applyUpdate = { throw HostRpcException("restricted", "changed") }
        b.reload = {
            b.live = MarketRouteCache()
            listOf(samplePlugin(held = held))
        }
        b.start().join()
        assertEquals(listOf("check:p1", "publish list", "apply:p1", "reload"), b.events)
        assertNull(b.plugins.single().held)
        assertFalse(b.store.state.value.updatingAll)
    }

    @Test
    fun holdArrivingDuringApplyWinsOverALateSuccess() = runTest {
        val a = Computer("First", this)
        a.applyUpdate = {
            a.plugins = listOf(samplePlugin(held = held))
            samplePlugin(version = "1.1.0")
        }
        a.start().join()
        assertEquals(
            listOf("check:p1", "publish list", "apply:p1",
                "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 1, 0)), "refresh"),
            a.events,
        )
        assertEquals(held, a.plugins.single().held)
    }

    @Test
    fun pluginTimeoutAfterHoldOrInstallNotificationResolvesFromLiveState() = runTest {
        // 1. Hold notification arrives during checkPluginUpdates, then RPC times out -> needs confirmation.
        run {
            val a = Computer("First", this)
            a.check = {
                a.plugins = listOf(samplePlugin(held = held))
                throw HostRpcException("timeout", "Timed out")
            }
            a.applyUpdate = { error("unexpected apply") }
            a.reload = { error("unexpected reload") }
            a.start().join()
            assertEquals(
                listOf("check:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 1, 0)), "refresh"),
                a.events,
            )
            assertEquals(held, a.plugins.single().held)
        }

        // 2. Hold notification arrives during applyPluginUpdate, then coroutine times out -> needs confirmation.
        run {
            val a = Computer("First", this)
            a.applyUpdate = {
                a.plugins = listOf(samplePlugin(held = held))
                withTimeout(10) { awaitCancellation() }
            }
            a.reload = { error("unexpected reload") }
            a.start().join()
            assertEquals(
                listOf("check:p1", "publish list", "apply:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 1, 0)), "refresh"),
                a.events,
            )
            assertEquals(held, a.plugins.single().held)
        }

        // 3. Notification shows plugin already installed before applyPluginUpdate times out -> updated.
        run {
            val a = Computer("First", this)
            a.applyUpdate = {
                a.plugins = listOf(samplePlugin(version = "1.1.0"))
                throw HostRpcException("timeout", "Timed out")
            }
            a.reload = { error("unexpected reload") }
            a.start().join()
            assertEquals(
                listOf("check:p1", "publish list", "apply:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(1, 0, 0)), "refresh"),
                a.events,
            )
        }

        // 4. Notification shows plugin already installed before checkPluginUpdates times out -> updated.
        run {
            val a = Computer("First", this)
            a.check = {
                a.plugins = listOf(samplePlugin(version = "1.1.0"))
                withTimeout(10) { awaitCancellation() }
            }
            a.applyUpdate = { error("unexpected apply") }
            a.reload = { error("unexpected reload") }
            a.start().join()
            assertEquals(
                listOf("check:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(1, 0, 0)), "refresh"),
                a.events,
            )
        }
    }

    @Test
    fun pluginTimeoutWithoutNotificationStillCountsAsFailed() = runTest {
        // 1. checkPluginUpdates times out without any notification updating plugin state -> failed.
        run {
            val a = Computer("First", this)
            a.check = { throw HostRpcException("timeout", "Timed out") }
            a.applyUpdate = { error("unexpected apply") }
            a.reload = { error("unexpected reload") }
            a.start().join()
            assertEquals(
                listOf("check:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 0, 1)), "refresh"),
                a.events,
            )
        }

        // 2. applyPluginUpdate times out without any notification updating plugin state -> failed.
        run {
            val a = Computer("First", this)
            a.applyUpdate = { withTimeout(10) { awaitCancellation() } }
            a.reload = { error("unexpected reload") }
            a.start().join()
            assertEquals(
                listOf("check:p1", "publish list", "apply:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 0, 1)), "refresh"),
                a.events,
            )
        }

        // 3. Session switched before timeout must still count as failed even if state shows held.
        run {
            val routes = MarketRouteCache()
            var live = routes
            val plugin = samplePlugin()
            var plugins = listOf(plugin)
            val result = runMarketUpdateAll(
                candidates = listOf(InstalledUpdateCandidate.PluginUpdate(plugin, "1.1.0")),
                expectedSession = routes,
                latestState = {
                    MarketUpdateAllSnapshot(
                        plugins = plugins,
                        skills = emptyList(),
                        skillUpdates = emptyList(),
                        communityInstalled = CommunityInstalled(standings = mapOf("aaaaaaaaaa" to listed)),
                        workflows = emptyList(),
                        installedThemes = emptyList(),
                        session = live,
                    )
                },
                checkPluginUpdates = {
                    plugins = listOf(samplePlugin(held = held))
                    live = MarketRouteCache()
                    throw HostRpcException("timeout", "Timed out")
                },
                applyPluginUpdate = { error("unexpected apply") },
                reloadPlugins = { error("unexpected reload") },
                addSkill = { error("unexpected") },
                reloadSkill = { error("unexpected") },
                addCommunityWorkflow = { error("unexpected") },
                installTheme = { _, _ -> error("unexpected") },
            )
            assertEquals(listOf(MarketUpdateOutcome.FAILED), result.outcomes)
        }

        // 4. Non-timeout failure with held notification still counts as failed.
        run {
            val a = Computer("First", this)
            a.check = {
                a.plugins = listOf(samplePlugin(held = held))
                throw HostRpcException("internal", "boom")
            }
            a.start().join()
            assertEquals(
                listOf("check:p1",
                    "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 0, 1)), "refresh"),
                a.events,
            )
        }
    }

    @Test
    fun staleListFromFirstCheckCannotClearTheNextPluginsHold() = runTest {
        val a = Computer("First", this)
        val second = samplePlugin(id = "p2", listingId = "eeeeeeeeee")
        a.plugins = listOf(samplePlugin(), second)
        a.check = {
            a.plugins = listOf(samplePlugin(), second.copy(held = held))
            listOf(samplePlugin(), second)
        }
        a.start().join()
        assertEquals(
            listOf("check:p1", "publish list", "First · " +
                formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 1, 0)), "refresh"),
            a.events,
        )
        assertEquals(held, a.plugins.last().held)
    }

    @Test
    fun approvalNeededAfterListingIsCountedWithoutInstalling() = runTest {
        val plugin = samplePlugin()
        val workflow = sampleWorkflow()
        val result = runMarketUpdateAll(
            candidates = listOf(
                InstalledUpdateCandidate.PluginUpdate(plugin, "1.1.0"),
                InstalledUpdateCandidate.CommunityWorkflowUpdate(workflow, "cccccccccc", "1.1.0"),
            ),
            latestState = {
                MarketUpdateAllSnapshot(
                    listOf(plugin.copy(held = PluginHeldUpdate(version = "1.1.0", revision = "v2"))),
                    emptyList(), emptyList(), null,
                    listOf(workflow.copy(pending = WorkflowEntry.PendingVersion(hash = "v2", version = "1.1.0", at = 1.0))),
                    emptyList(),
                )
            },
            checkPluginUpdates = { error("unexpected check") },
            applyPluginUpdate = { error("unexpected install") },
            reloadPlugins = { error("unexpected reload") },
            addSkill = { error("unexpected skill") },
            reloadSkill = { error("unexpected skill") },
            addCommunityWorkflow = { error("unexpected workflow") },
            installTheme = { _, _ -> error("unexpected theme") },
        )
        assertEquals(List(2) { MarketUpdateOutcome.NEEDS_CONFIRMATION }, result.outcomes)
    }

    @Test
    fun checkingOnePluginCanReportANewHoldOnTheNext() = runTest {
        val computer = Computer("First", this)
        val second = samplePlugin(id = "p2", listingId = "eeeeeeeeee")
        computer.plugins = listOf(samplePlugin(), second)
        computer.check = { listOf(samplePlugin(), second.copy(held = held)) }
        computer.start().join()
        assertEquals(listOf("check:p1"), computer.events.filter { it.startsWith("check:") })
        assertEquals(held, computer.plugins.last().held)
        assertTrue(computer.events.none { it.startsWith("apply:") })
    }

    @Test
    fun leavingDuringConfirmationDoesNotEndANewerBatch() = runTest {
        val computer = Computer("First", this)
        val oldAnswer = CompletableDeferred<Boolean>()
        computer.verify = { withContext(NonCancellable) { oldAnswer.await() } }
        val old = computer.start()
        try {
            computer.leave()
            computer.selected = true
            val nextAnswer = CompletableDeferred<Boolean>()
            computer.verify = { nextAnswer.await() }
            val next = computer.start()
            oldAnswer.complete(true)
            old.join()
            assertTrue(computer.store.state.value.updatingAll)
            assertTrue(computer.events.isEmpty())
            nextAnswer.complete(false)
            next.join()
            assertFalse(computer.store.state.value.updatingAll)
        } finally {
            oldAnswer.complete(true)
        }
    }

    @Test
    fun heldBeforeStartIsExcludedAndHeldDuringBatchIsReportedByComputer() = runTest {
        val a = Computer("First", this)
        val second = samplePlugin(id = "p2", listingId = "eeeeeeeeee")
        val alreadyHeld = samplePlugin(id = "p3", held = held)
        a.plugins = listOf(samplePlugin(), second, alreadyHeld)
        a.check = {
            a.plugins = a.plugins.map { it.copy(held = held) }
            listOf(samplePlugin(availableUpdate = available))
        }
        a.start().join()
        assertEquals(
            listOf("check:p1", "First · " + formatMarketUpdateAllSummary(MarketUpdateBatchSummary(0, 2, 0)), "refresh"),
            a.events,
        )
        assertTrue(a.plugins.all { it.held != null })
    }

    @Test
    fun continuesAfterFirstItemFailureAndCountsHeldStagedAndThemeConflictAsNeedsConfirmation() = runTest {
        val plugin = samplePlugin(id = "p1", listingId = "aaaaaaaaaa", version = "1.0.0")
        val skill = sampleSkill(listingId = "bbbbbbbbbb", version = "1.0.0")
        val workflow = sampleWorkflow(id = "wf-1", listingId = "cccccccccc", version = "1.0.0")
        val theme = sampleTheme(id = "theme-1", listingId = "dddddddddd", version = "1.0.0")
        val standings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "bbbbbbbbbb" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "cccccccccc" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "dddddddddd" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        val candidates = buildInstalledUpdates(
            plugins = listOf(plugin),
            skills = listOf(skill),
            skillUpdates = emptyList(),
            communityInstalled = standings,
            workflows = listOf(workflow),
            installedThemes = listOf(theme),
        )
        val snapshot = MarketUpdateAllSnapshot(
            plugins = listOf(plugin),
            skills = listOf(skill),
            skillUpdates = emptyList(),
            communityInstalled = standings,
            workflows = listOf(workflow),
            installedThemes = listOf(theme),
        )

        val result = runMarketUpdateAll(
            candidates = candidates,
            latestState = { snapshot },
            checkPluginUpdates = { throw HostRpcException("internal", "boom") },
            applyPluginUpdate = { error("applyPluginUpdate should not run when check fails") },
            reloadPlugins = { emptyList() },
            addSkill = { skill.copy(version = "1.1.0") },
            reloadSkill = { error("unexpected reloadSkill") },
            addCommunityWorkflow = {
                workflow.copy(
                    pending = WorkflowEntry.PendingVersion(hash = "hash-1.1.0", version = "1.1.0", at = 100.0),
                )
            },
            installTheme = { _, _ -> ThemeInstallResponse(status = "conflict", token = "tok") },
        )

        assertEquals(
            listOf(
                MarketUpdateOutcome.FAILED,
                MarketUpdateOutcome.UPDATED,
                MarketUpdateOutcome.NEEDS_CONFIRMATION,
                MarketUpdateOutcome.NEEDS_CONFIRMATION,
            ),
            result.outcomes,
        )
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 2, failed = 1), result.summary)
        assertFalse(result.summary!!.ok)
    }

    @Test
    fun checksThenAppliesSafePluginUpdateWithoutUpdateTokenOrShownFlag() = runTest {
        val plugin = samplePlugin(id = "p1", listingId = "aaaaaaaaaa", version = "1.0.0")
        val standings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        val channel = RecordingChannel { method, _ ->
            when (method) {
                "plugins.checkUpdates" -> Json.parseToJsonElement(
                    """
                    {
                      "plugins": [
                        {
                          "id": "p1",
                          "source": { "kind": "kettu", "id": "aaaaaaaaaa" },
                          "revision": "1.0.0",
                          "contents": { "name": "p1", "title": "Plugin p1", "version": "1.0.0" },
                          "availableUpdate": { "version": "1.1.0", "revision": "1.1.0", "foundAt": 100 }
                        }
                      ]
                    }
                    """.trimIndent(),
                )
                "plugins.applyUpdate" -> Json.parseToJsonElement(
                    """
                    {
                      "id": "p1",
                      "source": { "kind": "kettu", "id": "aaaaaaaaaa" },
                      "revision": "1.1.0",
                      "contents": { "name": "p1", "title": "Plugin p1", "version": "1.1.0" }
                    }
                    """.trimIndent(),
                )
                else -> error("Unexpected RPC $method")
            }
        }
        val client = HostClient(channel)
        var currentPlugins = listOf(plugin)

        val result = runMarketUpdateAll(
            candidates = listOf(InstalledUpdateCandidate.PluginUpdate(plugin, "1.1.0")),
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = currentPlugins,
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = standings,
                    workflows = emptyList(),
                    installedThemes = emptyList(),
                )
            },
            checkPluginUpdates = { client.checkPluginUpdates(it) },
            applyPluginUpdate = { client.applyPluginUpdate(it) },
            reloadPlugins = { client.plugins() },
            onPluginsUpdated = { currentPlugins = mergeUpdatedPlugins(currentPlugins, it) },
            onPluginUpdated = { currentPlugins = mergeUpdatedPlugins(currentPlugins, listOf(it)) },
            addSkill = { error("unexpected") },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("unexpected") },
        )

        assertEquals(listOf("plugins.checkUpdates", "plugins.applyUpdate"), channel.calls.map { it.first })
        val applyParams = channel.calls[1].second
        assertNull(applyParams["updateToken"], "Batch update must never send updateToken")
        assertNull(applyParams["shown"], "Batch update must never send shown")
        assertEquals(listOf(MarketUpdateOutcome.UPDATED), result.outcomes)
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 0, failed = 0), result.summary)
        assertEquals("1.1.0", currentPlugins.single().contents.version)
    }

    @Test
    fun heldPluginDuringCheckOrEscalatedOnApplyCountsAsNeedsConfirmation() = runTest {
        val heldDuringCheck = samplePlugin(id = "p-held", listingId = "aaaaaaaaaa", version = "1.0.0")
        val escalatedOnConflict = samplePlugin(id = "p-conflict", listingId = "eeeeeeeeee", version = "1.0.0")
        val escalatedOnRestricted = samplePlugin(id = "p-restricted", listingId = "ffffffffff", version = "1.0.0")
        val standings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "eeeeeeeeee" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "ffffffffff" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        var currentPlugins = listOf(heldDuringCheck, escalatedOnConflict, escalatedOnRestricted)
        val appliedIds = mutableListOf<String>()

        val result = runMarketUpdateAll(
            candidates = listOf(
                InstalledUpdateCandidate.PluginUpdate(heldDuringCheck, "1.1.0"),
                InstalledUpdateCandidate.PluginUpdate(escalatedOnConflict, "1.1.0"),
                InstalledUpdateCandidate.PluginUpdate(escalatedOnRestricted, "1.1.0"),
            ),
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = currentPlugins,
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = standings,
                    workflows = emptyList(),
                    installedThemes = emptyList(),
                )
            },
            checkPluginUpdates = { id ->
                when (id) {
                    "p-held" -> listOf(
                        heldDuringCheck.copy(
                            held = PluginHeldUpdate(version = "1.1.0", revision = "1.1.0", permissions = listOf("process.run")),
                        ),
                    )
                    "p-conflict" -> listOf(
                        escalatedOnConflict.copy(
                            availableUpdate = PluginAvailableUpdate(version = "1.1.0", revision = "1.1.0"),
                        ),
                    )
                    "p-restricted" -> listOf(
                        escalatedOnRestricted.copy(
                            availableUpdate = PluginAvailableUpdate(version = "1.1.0", revision = "1.1.0"),
                        ),
                    )
                    else -> emptyList()
                }
            },
            applyPluginUpdate = { id ->
                appliedIds += id
                when (id) {
                    "p-conflict" -> throw HostRpcException("conflict", "new permissions require approval")
                    "p-restricted" -> throw HostRpcException("restricted", "approval required")
                    else -> error("unexpected apply for $id")
                }
            },
            reloadPlugins = {
                listOf(
                    heldDuringCheck.copy(held = PluginHeldUpdate(version = "1.1.0", revision = "1.1.0")),
                    if ("p-conflict" in appliedIds) {
                        escalatedOnConflict.copy(held = PluginHeldUpdate(version = "1.1.0", revision = "1.1.0"))
                    } else {
                        escalatedOnConflict.copy(
                            availableUpdate = PluginAvailableUpdate(version = "1.1.0", revision = "1.1.0"),
                        )
                    },
                    if ("p-restricted" in appliedIds) {
                        escalatedOnRestricted.copy(held = PluginHeldUpdate(version = "1.1.0", revision = "1.1.0"))
                    } else {
                        escalatedOnRestricted.copy(
                            availableUpdate = PluginAvailableUpdate(version = "1.1.0", revision = "1.1.0"),
                        )
                    },
                )
            },
            onPluginsUpdated = { currentPlugins = mergeUpdatedPlugins(currentPlugins, it) },
            addSkill = { error("unexpected") },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("unexpected") },
        )

        assertEquals(listOf("p-conflict", "p-restricted"), appliedIds)
        assertEquals(
            listOf(
                MarketUpdateOutcome.NEEDS_CONFIRMATION,
                MarketUpdateOutcome.NEEDS_CONFIRMATION,
                MarketUpdateOutcome.NEEDS_CONFIRMATION,
            ),
            result.outcomes,
        )
        assertEquals(MarketUpdateBatchSummary(updated = 0, needsConfirmation = 3, failed = 0), result.summary)
        assertTrue(result.summary!!.ok)
    }

    @Test
    fun refetchesLatestStateAndSkipsAlreadyUpdatedOrIndividuallyBusyItems() = runTest {
        val p1 = samplePlugin(id = "p1", listingId = "aaaaaaaaaa", version = "1.0.0")
        val p2 = samplePlugin(id = "p2", listingId = "eeeeeeeeee", version = "1.0.0")
        val skillBusy = sampleSkill(listingId = "bbbbbbbbbb", version = "1.0.0")
        val themeBusy = sampleTheme(id = "theme-1", listingId = "dddddddddd", version = "1.0.0")
        val standings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "eeeeeeeeee" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "bbbbbbbbbb" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "dddddddddd" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        var currentPlugins = listOf(p1, p2)
        val checkedIds = mutableListOf<String>()

        val result = runMarketUpdateAll(
            candidates = listOf(
                InstalledUpdateCandidate.PluginUpdate(p1, "1.1.0"),
                InstalledUpdateCandidate.PluginUpdate(p2, "1.1.0"),
                InstalledUpdateCandidate.SkillUpdate(skillBusy, null, "1.1.0"),
                InstalledUpdateCandidate.ThemeUpdate(themeBusy, "dddddddddd", "1.1.0"),
            ),
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = currentPlugins,
                    skills = listOf(skillBusy),
                    skillUpdates = emptyList(),
                    communityInstalled = standings,
                    workflows = emptyList(),
                    installedThemes = listOf(themeBusy),
                    installingKeys = setOf("community:bbbbbbbbbb"),
                    installingThemeListingId = "dddddddddd",
                )
            },
            checkPluginUpdates = { id ->
                checkedIds += id
                // While p1 updates, another device already updated p2 to 1.1.0.
                val updatedP1 = p1.copy(revision = "1.1.0", contents = p1.contents.copy(version = "1.1.0"))
                val updatedP2 = p2.copy(revision = "1.1.0", contents = p2.contents.copy(version = "1.1.0"))
                currentPlugins = listOf(updatedP1, updatedP2)
                listOf(updatedP1, updatedP2)
            },
            applyPluginUpdate = { error("auto-update already applied p1") },
            reloadPlugins = { currentPlugins },
            addSkill = { error("busy skill should be skipped") },
            reloadSkill = { error("busy skill should be skipped") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("busy theme should be skipped") },
        )

        assertEquals(listOf("p1"), checkedIds)
        assertEquals(listOf(MarketUpdateOutcome.UPDATED), result.outcomes)
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 0, failed = 0), result.summary)
    }

    @Test
    fun excludesStagedWorkflowsFromPendingUpdatesAndShowsThemInAttention() {
        val ready = sampleWorkflow(id = "wf-ready", listingId = "cccccccccc", version = "1.0.0")
        val staged = sampleWorkflow(
            id = "wf-staged",
            listingId = "gggggggggg",
            version = "1.0.0",
            pending = WorkflowEntry.PendingVersion(hash = "hash-1.1.0", version = "1.1.0", at = 100.0),
        )
        val standings = CommunityInstalled(
            standings = mapOf(
                "cccccccccc" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "gggggggggg" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )

        val updates = buildInstalledUpdates(
            plugins = emptyList(),
            skills = emptyList(),
            skillUpdates = emptyList(),
            communityInstalled = standings,
            workflows = listOf(ready, staged),
        )
        assertEquals(listOf("workflow:wf-ready"), updates.map { it.id })

        val attention = buildInstalledAttentionRows(
            locale = "en",
            plugins = emptyList(),
            servers = emptyList(),
            connections = emptyMap(),
            checks = emptyMap(),
            toolChanges = emptyMap(),
            terminalRows = emptyList(),
            workflows = listOf(ready, staged),
            agentNames = emptyMap(),
            hostName = "Mac",
        )
        assertEquals(listOf("wf-approval:wf-staged"), attention.map { it.key })
    }

    @Test
    fun formatsUpdateAllSummaryInEnglishAndChinese() {
        val previous = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            assertEquals(
                "2 updated, 1 needs your approval, 1 failed",
                formatMarketUpdateAllSummary(MarketUpdateBatchSummary(updated = 2, needsConfirmation = 1, failed = 1)),
            )
            assertEquals(
                "2 need your approval",
                formatMarketUpdateAllSummary(MarketUpdateBatchSummary(updated = 0, needsConfirmation = 2, failed = 0)),
            )

            YuyuStrings.currentLocale = "zh-CN"
            assertEquals(
                "已更新 2 个，1 个要你确认，1 个没更新成",
                formatMarketUpdateAllSummary(MarketUpdateBatchSummary(updated = 2, needsConfirmation = 1, failed = 1)),
            )
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }

    @Test
    fun unapprovedWorkflowUpdateOmitsApproveAndCountsAsNeedsConfirmation() = runTest {
        val unapproved = sampleWorkflow(
            id = "wf-unapproved",
            listingId = "cccccccccc",
            version = "1.0.0",
            approval = WorkflowApproval.PENDING,
        )
        val standings = CommunityInstalled(
            standings = mapOf(
                "cccccccccc" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        val channel = RecordingChannel { method, _ ->
            assertEquals("market.addCommunityWorkflow", method)
            Json.parseToJsonElement(
                """
                {
                  "id": "wf-unapproved",
                  "source": "community",
                  "workflow": { "format": 1, "name": "Ship", "sendBackLimit": 3, "steps": [] },
                  "name": "Ship",
                  "problems": [],
                  "approval": "pending",
                  "hash": "hash-1.1.0",
                  "origin": {
                    "kind": "community",
                    "listingId": "cccccccccc",
                    "version": "1.1.0",
                    "handle": "pub",
                    "slug": "ship"
                  },
                  "enabled": true
                }
                """.trimIndent(),
            )
        }
        val client = HostClient(channel)

        val candidates = buildInstalledUpdates(
            plugins = emptyList(),
            skills = emptyList(),
            skillUpdates = emptyList(),
            communityInstalled = standings,
            workflows = listOf(unapproved),
        )
        val result = runMarketUpdateAll(
            candidates = candidates,
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = emptyList(),
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = standings,
                    workflows = listOf(unapproved),
                    installedThemes = emptyList(),
                )
            },
            checkPluginUpdates = { error("unexpected") },
            applyPluginUpdate = { error("unexpected") },
            reloadPlugins = { emptyList() },
            addSkill = { error("unexpected") },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { client.addCommunityWorkflow(it) },
            installTheme = { _, _ -> error("unexpected") },
        )

        assertEquals(listOf("market.addCommunityWorkflow"), channel.calls.map { it.first })
        assertNull(channel.calls.single().second["approve"], "Workflow update must not send approve")
        assertEquals(listOf(MarketUpdateOutcome.NEEDS_CONFIRMATION), result.outcomes)
        assertEquals(MarketUpdateBatchSummary(updated = 0, needsConfirmation = 1, failed = 0), result.summary)

        val marketScreen = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/MarketplaceScreen.kt")
            .readText()
        val updateAllBlock = marketScreen.substringAfter("onUpdateAll = {").substringBefore("onOpenImportAgents =")
        assertFalse("approve = true" in updateAllBlock, "Batch workflow update must not pass approve = true")

        val detailScreen = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/WorkflowDetailScreen.kt")
            .readText()
        val detailUpdateBlock = detailScreen.substringAfter("workflow_community_update")
            .substringBefore("if (loading && entry == null)")
        assertFalse("approve = true" in detailUpdateBlock, "Single workflow update must not pass approve = true")
    }

    @Test
    fun countsRemainingUpdatesAsFailedWhenStandingsDisappearMidBatchOrBeforeStart() = runTest {
        val p1 = samplePlugin(id = "p1", listingId = "aaaaaaaaaa", version = "1.0.0")
        val p2 = samplePlugin(id = "p2", listingId = "eeeeeeeeee", version = "1.0.0")
        val theme = sampleTheme(id = "theme-1", listingId = "dddddddddd", version = "1.0.0")
        val initialStandings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "eeeeeeeeee" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "dddddddddd" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        val candidates = listOf(
            InstalledUpdateCandidate.PluginUpdate(p1, "1.1.0"),
            InstalledUpdateCandidate.PluginUpdate(p2, "1.1.0"),
            InstalledUpdateCandidate.ThemeUpdate(theme, "dddddddddd", "1.1.0"),
        )
        var liveStandings: CommunityInstalled? = initialStandings
        var currentPlugins = listOf(p1, p2)

        val midBatch = runMarketUpdateAll(
            candidates = candidates,
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = currentPlugins,
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = liveStandings,
                    workflows = emptyList(),
                    installedThemes = listOf(theme),
                )
            },
            checkPluginUpdates = { id ->
                assertEquals("p1", id)
                val upgraded = p1.copy(revision = "1.1.0", contents = p1.contents.copy(version = "1.1.0"))
                currentPlugins = listOf(upgraded, p2)
                // Simulate disconnect / account change clearing standings after item 1 succeeds.
                liveStandings = null
                listOf(upgraded, p2)
            },
            applyPluginUpdate = { error("unexpected apply") },
            reloadPlugins = { currentPlugins },
            addSkill = { error("unexpected skill") },
            reloadSkill = { error("unexpected reloadSkill") },
            addCommunityWorkflow = { error("unexpected workflow") },
            installTheme = { _, _ -> error("theme should fail immediately once standings clear") },
        )

        assertEquals(
            listOf(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.FAILED, MarketUpdateOutcome.FAILED),
            midBatch.outcomes,
        )
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 0, failed = 2), midBatch.summary)
        assertFalse(midBatch.summary!!.ok)

        val preStart = runMarketUpdateAll(
            candidates = candidates,
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = listOf(p1, p2),
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = null,
                    workflows = emptyList(),
                    installedThemes = listOf(theme),
                )
            },
            checkPluginUpdates = { error("should not call host when standings already cleared") },
            applyPluginUpdate = { error("unexpected") },
            reloadPlugins = { emptyList() },
            addSkill = { error("unexpected") },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("unexpected") },
        )
        assertEquals(
            listOf(MarketUpdateOutcome.FAILED, MarketUpdateOutcome.FAILED, MarketUpdateOutcome.FAILED),
            preStart.outcomes,
        )
        assertEquals(MarketUpdateBatchSummary(updated = 0, needsConfirmation = 0, failed = 3), preStart.summary)

        val marketScreen = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/MarketplaceScreen.kt")
            .readText()
        val presentation = marketScreen.substringAfter("fun presentMarketUpdates(", "")
            .substringBefore("\n}", "")
        assertTrue(
            presentation.substringAfter("result.summary?.let", "").substringAfterLast("}", "")
                .contains("if (current()) refresh()"),
            "Refresh should run even when result.summary is null",
        )
        val onResult = marketScreen.substringAfter("onResult = { result, current ->", "")
            .substringBefore("onOpenImportAgents =", "")
        assertTrue(
            onResult.substringAfter("presentMarketUpdates(result, computer, current", "")
                .contains("reloadCore(refreshRemote = true)"),
            "The batch result should refresh remote marketplace data",
        )
    }

    @Test
    fun stopsAndFailsRemainingItemsWhenSessionChangesEvenIfNewStandingsLoadImmediately() = runTest {
        val p1 = samplePlugin(id = "p1", listingId = "aaaaaaaaaa", version = "1.0.0")
        val p2 = samplePlugin(id = "p2", listingId = "eeeeeeeeee", version = "1.0.0")
        val theme = sampleTheme(id = "theme-1", listingId = "dddddddddd", version = "1.0.0")
        val freshStandings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "eeeeeeeeee" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "dddddddddd" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )
        val sessionA = Any()
        val sessionB = Any()
        var currentSession: Any = sessionA
        val checkedIds = mutableListOf<String>()

        val result = runMarketUpdateAll(
            candidates = listOf(
                InstalledUpdateCandidate.PluginUpdate(p1, "1.1.0"),
                InstalledUpdateCandidate.PluginUpdate(p2, "1.1.0"),
                InstalledUpdateCandidate.ThemeUpdate(theme, "dddddddddd", "1.1.0"),
            ),
            expectedSession = sessionA,
            latestState = {
                // Even though fresh valid standings exist for sessionB, session identity changed.
                MarketUpdateAllSnapshot(
                    plugins = listOf(p1, p2),
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = freshStandings,
                    workflows = emptyList(),
                    installedThemes = listOf(theme),
                    session = currentSession,
                )
            },
            checkPluginUpdates = { id ->
                checkedIds += id
                currentSession = sessionB
                listOf(p1.copy(revision = "1.1.0", contents = p1.contents.copy(version = "1.1.0")), p2)
            },
            applyPluginUpdate = { error("unexpected apply") },
            reloadPlugins = { emptyList() },
            addSkill = { error("unexpected skill") },
            reloadSkill = { error("unexpected reloadSkill") },
            addCommunityWorkflow = { error("unexpected workflow") },
            installTheme = { _, _ -> error("theme must not run after account/session switch") },
        )

        assertEquals(listOf("p1"), checkedIds)
        assertEquals(
            listOf(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.FAILED, MarketUpdateOutcome.FAILED),
            result.outcomes,
        )
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 0, failed = 2), result.summary)

        val marketScreen = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/marketplace/MarketplaceScreen.kt")
            .readText()
        assertTrue("expectedSession = routes" in marketScreen)
    }

    @Test
    fun failsItemsMissingFromStandingsOrWithUnknownStanding() = runTest {
        val p1 = samplePlugin(id = "p1", listingId = "aaaaaaaaaa", version = "1.0.0")
        val wf = sampleWorkflow(id = "wf-1", listingId = "cccccccccc", version = "1.0.0")
        val theme = sampleTheme(id = "theme-1", listingId = "dddddddddd", version = "1.0.0")
        var standings = CommunityInstalled(
            standings = mapOf(
                "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "cccccccccc" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                "dddddddddd" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            ),
        )

        val result = runMarketUpdateAll(
            candidates = listOf(
                InstalledUpdateCandidate.PluginUpdate(p1, "1.1.0"),
                InstalledUpdateCandidate.CommunityWorkflowUpdate(wf, "cccccccccc", "1.1.0"),
                InstalledUpdateCandidate.ThemeUpdate(theme, "dddddddddd", "1.1.0"),
            ),
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = listOf(p1),
                    skills = emptyList(),
                    skillUpdates = emptyList(),
                    communityInstalled = standings,
                    workflows = listOf(wf),
                    installedThemes = listOf(theme),
                )
            },
            checkPluginUpdates = {
                // Partial standings after p1: workflow missing, theme unknown.
                standings = CommunityInstalled(
                    standings = mapOf(
                        "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
                        "dddddddddd" to CommunityStanding.Unknown("offline"),
                    ),
                )
                listOf(p1.copy(revision = "1.1.0", contents = p1.contents.copy(version = "1.1.0")))
            },
            applyPluginUpdate = { error("unexpected apply") },
            reloadPlugins = { emptyList() },
            addSkill = { error("unexpected") },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { error("missing standing must fail without calling host") },
            installTheme = { _, _ -> error("unknown standing must fail without calling host") },
        )

        assertEquals(
            listOf(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.FAILED, MarketUpdateOutcome.FAILED),
            result.outcomes,
        )
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 0, failed = 2), result.summary)
    }

    @Test
    fun unchangedOrdinarySkillDoesNotCountAsAnUpdate() = runTest {
        val skills = listOf("same", "changed").map { sampleSkill().copy(id = "catalog:$it", source = "catalog") }
        val infos = skills.map { SkillUpdateInfo(id = it.id, current = it.version, latest = "2", hasUpdate = true) }
        val applied = mutableSetOf<String>()
        val result = runMarketUpdateAll(
            candidates = skills.mapIndexed { i, skill -> InstalledUpdateCandidate.SkillUpdate(skill, infos[i], "2") },
            latestState = {
                MarketUpdateAllSnapshot(emptyList(), skills, infos, null, emptyList(), emptyList())
            },
            checkPluginUpdates = { error("unexpected") },
            applyPluginUpdate = { error("unexpected") },
            reloadPlugins = { emptyList() },
            addSkill = { source ->
                val skill = skills.single { SkillSource.Catalog(it.id) == source }
                applied += skill.id
                skill
            },
            skillFiles = { id ->
                SkillFilesResult(skillMd = if (id in applied && id == "catalog:changed") "new" else "old")
            },
            reloadSkill = { error("unexpected") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("unexpected") },
        )
        assertEquals(listOf(MarketUpdateOutcome.NO_UPDATE, MarketUpdateOutcome.UPDATED), result.outcomes)
        assertEquals(1, result.summary?.updated)
    }

    @Test
    fun communitySkillWithInfoNeverCallsAddSkillWhenStandingsClearWhileGithubSkillStillUpdates() = runTest {
        val communitySkill = sampleSkill(listingId = "bbbbbbbbbb", version = "1.0.0")
        val communityInfo = SkillUpdateInfo(
            id = communitySkill.id,
            current = "1.0.0",
            latest = "1.1.0",
            hasUpdate = true,
        )
        val githubSkill = MarketSkill(
            id = "gh-skill",
            name = "gh-helper",
            source = "github",
            origin = "https://github.com/org/repo",
            version = null,
        )
        val githubInfo = SkillUpdateInfo(
            id = githubSkill.id,
            current = "aaa",
            latest = "bbb",
            hasUpdate = true,
        )

        val calledSources = mutableListOf<SkillSource>()
        val result = runMarketUpdateAll(
            candidates = listOf(
                InstalledUpdateCandidate.SkillUpdate(communitySkill, communityInfo, "1.1.0"),
                InstalledUpdateCandidate.SkillUpdate(githubSkill, githubInfo, "bbb"),
            ),
            latestState = {
                MarketUpdateAllSnapshot(
                    plugins = emptyList(),
                    skills = listOf(communitySkill, githubSkill),
                    skillUpdates = listOf(communityInfo, githubInfo),
                    communityInstalled = null,
                    workflows = emptyList(),
                    installedThemes = emptyList(),
                )
            },
            checkPluginUpdates = { error("unexpected") },
            applyPluginUpdate = { error("unexpected") },
            reloadPlugins = { emptyList() },
            addSkill = { src ->
                calledSources += src
                githubSkill.copy(version = "bbb")
            },
            reloadSkill = { error("unexpected reloadSkill") },
            addCommunityWorkflow = { error("unexpected") },
            installTheme = { _, _ -> error("unexpected") },
        )

        assertEquals(listOf(SkillSource.GitHub("https://github.com/org/repo")), calledSources)
        assertEquals(listOf(MarketUpdateOutcome.FAILED, MarketUpdateOutcome.UPDATED), result.outcomes)
        assertEquals(MarketUpdateBatchSummary(updated = 1, needsConfirmation = 0, failed = 1), result.summary)

        // Also verify missing entry and Unknown standing fail without calling addSkill even with non-null info.
        for (badStandings in listOf(
            CommunityInstalled(standings = emptyMap()),
            CommunityInstalled(standings = mapOf("bbbbbbbbbb" to CommunityStanding.Unknown("err"))),
        )) {
            val res = runMarketUpdateAll(
                candidates = listOf(InstalledUpdateCandidate.SkillUpdate(communitySkill, communityInfo, "1.1.0")),
                latestState = {
                    MarketUpdateAllSnapshot(
                        plugins = emptyList(),
                        skills = listOf(communitySkill),
                        skillUpdates = listOf(communityInfo),
                        communityInstalled = badStandings,
                        workflows = emptyList(),
                        installedThemes = emptyList(),
                    )
                },
                checkPluginUpdates = { error("unexpected") },
                applyPluginUpdate = { error("unexpected") },
                reloadPlugins = { emptyList() },
                addSkill = { error("community skill with invalid standing must not call addSkill") },
                reloadSkill = { error("unexpected") },
                addCommunityWorkflow = { error("unexpected") },
                installTheme = { _, _ -> error("unexpected") },
            )
            assertEquals(listOf(MarketUpdateOutcome.FAILED), res.outcomes)
        }
    }
}
