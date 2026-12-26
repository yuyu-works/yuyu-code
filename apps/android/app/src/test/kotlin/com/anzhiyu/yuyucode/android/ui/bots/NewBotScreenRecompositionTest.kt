package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import com.anzhiyu.yuyucode.android.system.authorizeApprovalGate
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.BotGrantLookup
import com.anzhiyu.yuyucode.android.ui.requests.formatBotGrantDialogTarget
import com.anzhiyu.yuyucode.android.ui.requests.resolveBotGrantDisplay
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonPrimitive
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotDraft
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NewBotScreenRecompositionTest {

    private class UnitApplier : AbstractApplier<Unit>(Unit) {
        override fun insertTopDown(index: Int, instance: Unit) = Unit
        override fun insertBottomUp(index: Int, instance: Unit) = Unit
        override fun remove(index: Int, count: Int) = Unit
        override fun move(from: Int, to: Int, count: Int) = Unit
        override fun onClear() = Unit
    }

    private class ImmediateFrameClock : MonotonicFrameClock {
        private var frameNanos = 0L
        override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
            frameNanos += 16_000_000L
            return onFrame(frameNanos)
        }
    }

    private fun runCompositionTest(
        block: suspend TestScope.(
            setContent: (@Composable () -> Unit) -> Unit,
            recompose: () -> Unit,
        ) -> Unit,
    ) = runTest(StandardTestDispatcher()) {
        val clock = ImmediateFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val runner = launch(clock) { recomposer.runRecomposeAndApplyChanges() }
        val composition = Composition(UnitApplier(), recomposer)
        val applyHandle = Snapshot.registerGlobalWriteObserver { Snapshot.sendApplyNotifications() }
        try {
            val recompose: () -> Unit = {
                Snapshot.sendApplyNotifications()
                advanceUntilIdle()
            }
            block(
                { content ->
                    composition.setContent(content)
                    recompose()
                },
                recompose,
            )
        } finally {
            applyHandle.dispose()
            composition.dispose()
            recomposer.cancel()
            runner.cancel()
            advanceUntilIdle()
        }
    }

    @Test
    fun `selected home computer stays put when C joins or leaves, and switches with explicit notice only when chosen computer disappears`() =
        runCompositionTest { setContent, recompose ->
            YuyuStrings.currentLocale = "zh-CN"

            var hosts by mutableStateOf(
                listOf(
                    NewBotHostChoice("host-a", "办公室 Mac", online = true),
                    NewBotHostChoice("host-b", "家里 Linux", online = true),
                ),
            )
            var agentsByHost by mutableStateOf(
                mapOf(
                    "host-a" to listOf("claude-code", "codex"),
                    "host-b" to listOf("claude-code", "codex"),
                ),
            )
            var homeSel: NewBotHomeSelection? = null
            var agentSel: NewBotAgentSelection? = null
            val switches = mutableListOf<Triple<String?, String, Boolean>>()
            var agentClearedCount = 0

            setContent {
                val home = rememberNewBotHomeSelection(
                    initialHostId = "host-a",
                    hosts = hosts,
                    onHomeComputerSwitched = { from, to, _, auto ->
                        switches += Triple(from, to, auto)
                    },
                )
                val avail = agentsByHost[home.selectedHostId].orEmpty()
                val agent = rememberNewBotAgentSelection(
                    prefillKey = null,
                    prefillAgentId = null,
                    selectedHostId = home.selectedHostId,
                    availableAgentIds = avail,
                    onAgentChanged = { agentClearedCount += 1 },
                )
                homeSel = home
                agentSel = agent
            }

            assertEquals("host-a", homeSel!!.selectedHostId)

            // User picks B and Codex.
            homeSel!!.selectHost("host-b", "家里 Linux")
            recompose()
            agentSel!!.selectAgent("codex")
            recompose()
            assertEquals("host-b", homeSel!!.selectedHostId)
            assertEquals("codex", agentSel!!.agentId)
            assertNull(homeSel!!.homeSwitchedNotice)

            // Computer C comes online (onlineHosts.size 2 -> 3) and another agent is added (size 2 -> 3).
            hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
                NewBotHostChoice("host-b", "家里 Linux", online = true),
                NewBotHostChoice("host-c", "机房 Mac mini", online = true),
            )
            agentsByHost = mapOf(
                "host-a" to listOf("claude-code", "codex"),
                "host-b" to listOf("claude-code", "codex", "gemini"),
                "host-c" to listOf("claude-code"),
            )
            recompose()

            assertEquals("host-b", homeSel!!.selectedHostId, "C coming online must not jump selectedHostId back to A")
            assertEquals("codex", agentSel!!.agentId, "adding another agent must not reset chosen agentId")
            assertNull(homeSel!!.homeSwitchedNotice)

            // C goes offline (onlineHosts.size 3 -> 2): B is still online so it must stay on B.
            hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
                NewBotHostChoice("host-b", "家里 Linux", online = true),
                NewBotHostChoice("host-c", "机房 Mac mini", online = false),
            )
            recompose()
            assertEquals("host-b", homeSel!!.selectedHostId)
            assertNull(homeSel!!.homeSwitchedNotice)

            // B goes offline while A is online: MUST stay on B with no switch notice!
            hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
                NewBotHostChoice("host-b", "家里 Linux", online = false),
            )
            recompose()
            assertEquals("host-b", homeSel!!.selectedHostId, "offline computer still in list must stay selected")
            assertNull(homeSel!!.homeSwitchedNotice, "disconnecting must not show a home-switched notice")

            // Empty/loading agent list never clobbers chosen codex.
            agentsByHost = mapOf("host-a" to listOf("claude-code", "codex"), "host-b" to emptyList())
            recompose()
            assertEquals("codex", agentSel!!.agentId, "empty/loading agent list must not reset chosen agent")

            // Now B is actually removed from hosts while A is online -> must reselect A and announce it naming both.
            hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
            )
            recompose()
            assertEquals("host-a", homeSel!!.selectedHostId)
            val notice = homeSel!!.homeSwitchedNotice
            assertNotNull(notice, "switching away from disappeared computer must surface an explicit notice")
            assertEquals("家里 Linux", notice!!.fromName)
            assertEquals("办公室 Mac", notice.toName)
            val zhText = YuyuNewBotText.homeComputerSwitched(notice.fromName, notice.toName)
            assertTrue("家里 Linux" in zhText && "办公室 Mac" in zhText)
            YuyuStrings.currentLocale = "en"
            val enText = YuyuNewBotText.homeComputerSwitched(notice.fromName, notice.toName)
            assertTrue("家里 Linux" in enText && "办公室 Mac" in enText)
            assertEquals(Triple("host-b", "host-a", true), switches.last())

            // When chosen agent disappears from current host's available agents, switch to an available agent.
            val beforeClear = agentClearedCount
            agentsByHost = mapOf("host-a" to listOf("claude-code"))
            recompose()
            assertEquals("claude-code", agentSel!!.agentId)
            assertEquals(beforeClear + 1, agentClearedCount)
        }

    @Test
    fun `initial open from an offline computer still in list keeps it instead of switching to another online host`() =
        runCompositionTest { setContent, _ ->
            var homeSel: NewBotHomeSelection? = null
            setContent {
                homeSel = rememberNewBotHomeSelection(
                    initialHostId = "host-b",
                    hosts = listOf(
                        NewBotHostChoice("host-a", "办公室 Mac", online = true),
                        NewBotHostChoice("host-b", "家里 Linux", online = false),
                    ),
                )
            }
            assertEquals("host-b", homeSel!!.selectedHostId)
            assertNull(homeSel!!.homeSwitchedNotice)
        }

    @Test
    fun cancelledFullPromptPreservesChatLevel() = runCompositionTest { setContent, recompose ->
        val levels = listOf(BotGrantLevel.READ, BotGrantLevel.WRITE)
        val restored = levels.map { level ->
            var registry = SaveableStateRegistry(null) { true }
            lateinit var access: NewBotFullAccessState
            val form: @Composable () -> Unit = {
                CompositionLocalProvider(LocalSaveableStateRegistry provides registry) {
                    access = rememberNewBotFullAccessState("form", "a", emptyList(), BotGrantLevel.COMMANDS)
                }
            }
            setContent(form)
            access.setChatLevel(level)
            access.confirmFullChatLevelPrompt()
            recompose()
            val saved = registry.performSave()
            setContent {}
            registry = SaveableStateRegistry(saved) { true }
            setContent(form)
            assertTrue(access.confirmFullChatLevel)
            access.dismissFullChatLevel()
            recompose()
            val draft = BotDraft(name = "Bot", chatLevel = access.defaultChatLevel)
            setContent {}
            draft.chatLevel
        }
        assertEquals(levels, restored)
    }

    @Test
    fun manualSshExecutionRechecksTheSelectedEndpoint() = runCompositionTest { setContent, recompose ->
        val grant = BotGrant.Ssh("one", level = BotSshGrantLevel.EXEC)
        val first = ManagedSshServer("one", alias = "Gateway", username = "ops", host = "first.example")
        var server by mutableStateOf(first)
        lateinit var access: NewBotFullAccessState
        setContent {
            access = rememberNewBotFullAccessState(
                "form", "home", emptyList(), BotGrantLevel.READ, sshServers = { listOf(server) },
            )
        }
        access.requestSshExecution(grant, "home", first) {
            server = first.copy(port = 2222)
            true
        }
        recompose()
        assertFalse(grant in access.grants)
        assertEquals(grant, access.pendingFullGrant)
        access.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertTrue(grant in access.grants)
        assertFalse(access.hasUnverifiedFullAccess)
        server = first.copy(username = "admin")
        recompose()
        assertTrue(access.hasUnverifiedFullAccess)
    }

    @Test
    fun pendingSshGrantSurvivesFailureRetryAndDirectoryUpdates() = runCompositionTest { setContent, recompose ->
        val grant = BotGrant.Ssh("one", level = BotSshGrantLevel.EXEC)
        val server = ManagedSshServer("one", alias = "Gateway", host = "first.example", username = "ops")
        var servers by mutableStateOf(emptyList<ManagedSshServer>())
        var revision by mutableStateOf(0L)
        var attempts = 0
        var result = CompletableDeferred<Boolean>()
        lateinit var directory: BotSshDirectory
        lateinit var access: NewBotFullAccessState
        setContent {
            directory = rememberBotSshDirectory("home", true, revision) {
                attempts++
                result.await()
            }
            access = rememberNewBotFullAccessState(
                "form", "home", emptyList(), BotGrantLevel.READ,
                sshServers = { servers }, sshStatus = directory.status,
            )
        }
        access.requestAddGrant(grant)
        recompose()
        assertEquals(SshStatus.LOADING, access.pendingSshStatus)
        result.complete(false)
        recompose()
        assertEquals(SshStatus.FAILED, access.pendingSshStatus)
        access.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertEquals(grant, access.pendingFullGrant)
        result = CompletableDeferred()
        directory.retry()
        recompose()
        assertEquals(2, attempts)
        assertEquals(SshStatus.LOADING, access.pendingSshStatus)
        result.complete(false)
        recompose()
        assertEquals(SshStatus.FAILED, access.pendingSshStatus)
        revision++
        recompose()
        assertEquals(SshStatus.MISSING, access.pendingSshStatus)
        assertEquals(grant, access.pendingFullGrant)
        servers = listOf(server)
        revision++
        recompose()
        assertEquals(SshStatus.READY, access.pendingSshStatus)
        access.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertEquals(listOf(grant), access.grants)
    }

    @Test
    fun deletedSshServerCanBeIdentifiedForRemovalButNeverConfirmed() = runCompositionTest { setContent, recompose ->
        val grant = BotGrant.Ssh("one", level = BotSshGrantLevel.EXEC)
        lateinit var access: NewBotFullAccessState
        val deleted = ManagedSshServer("one", alias = "Gateway", host = "first.example", deletedAt = 1.0)
        setContent {
            access = rememberNewBotFullAccessState(
                "form", "home", emptyList(), BotGrantLevel.READ, sshServers = { listOf(deleted) },
            )
        }
        access.requestAddGrant(grant)
        recompose()
        assertEquals(SshStatus.MISSING, access.pendingSshStatus)
        assertEquals(grant.serverId, access.pendingSshLabel)
        access.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertTrue(access.grants.isEmpty())
        assertEquals(grant, access.pendingFullGrant)
        access.dismissCurrentPendingGrant()
        recompose()
        assertNull(access.pendingFullGrant)
    }

    @Test
    fun pendingSshExecutionWaitsForServerDetails() = runCompositionTest { setContent, recompose ->
        val grant = BotGrant.Ssh("one", level = BotSshGrantLevel.EXEC)
        lateinit var access: NewBotFullAccessState
        var registry = SaveableStateRegistry(null) { true }
        var servers by mutableStateOf(emptyList<ManagedSshServer>())
        val form: @Composable () -> Unit = {
            CompositionLocalProvider(LocalSaveableStateRegistry provides registry) {
                access = rememberNewBotFullAccessState(
                    "form", "home", listOf(grant), BotGrantLevel.READ, sshServers = { servers },
                    sshStatus = if (servers.isEmpty()) SshStatus.LOADING else SshStatus.READY,
                )
            }
        }
        setContent(form)
        val saved = registry.performSave()
        setContent {}
        registry = SaveableStateRegistry(saved) { true }
        setContent(form)
        assertEquals(PendingFullGrant(grant, "home"), access.pendingFullGrantPrompt)
        access.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertTrue(access.grants.isEmpty())
        assertEquals(PendingFullGrant(grant, "home"), access.pendingFullGrantPrompt)
        assertNull(access.pendingSshLabel)
        val initial = ManagedSshServer("one", alias = "Gateway", username = "ops", host = "first.example", port = 2200)
        servers = listOf(initial)
        recompose()
        val oldPrompt = access
        assertTrue(requireNotNull(oldPrompt.pendingSshLabel).contains("ops@first.example:2200"))
        servers = listOf(initial.copy(host = "second.example"))
        oldPrompt.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertTrue(access.grants.isEmpty())
        assertTrue(requireNotNull(access.pendingSshLabel).contains("Gateway"))
        assertTrue(requireNotNull(access.pendingSshLabel).contains("ops@second.example:2200"))
        access.confirmCurrentPendingGrant("home", grant.id)
        recompose()
        assertEquals(listOf(grant), access.grants)
        setContent {}
    }

    @Test
    fun sshExecRequiresFreshConfirmationPerServerAndHome() = runCompositionTest { setContent, recompose ->
        val first = BotGrant.Ssh("one", level = BotSshGrantLevel.EXEC)
        val second = BotGrant.Ssh("two", level = BotSshGrantLevel.EXEC)
        val read = BotGrant.Ssh("three")
        val remote = BotGrant.Computer(hostId = "remote", level = BotGrantLevel.WRITE)
        for (verify in listOf(false, true)) {
            var registry = SaveableStateRegistry(null) { true }
            var host by mutableStateOf("a")
            lateinit var access: NewBotFullAccessState
            val form: @Composable () -> Unit = {
                CompositionLocalProvider(LocalSaveableStateRegistry provides registry) {
                    access = rememberNewBotFullAccessState(
                        "form", host, listOf(first, second, read, remote), BotGrantLevel.READ,
                        verificationEnabled = verify,
                        sshServers = {
                            listOf(
                                ManagedSshServer("one", alias = "Gateway", host = "gateway.example"),
                                ManagedSshServer("two", alias = "Other", host = "other.example"),
                            )
                        },
                    )
                }
            }
            fun restore() {
                val saved = registry.performSave()
                setContent {}
                registry = SaveableStateRegistry(saved) { true }
                setContent(form)
            }
            setContent(form)
            restore()
            assertEquals(listOf(read, remote), access.grants)
            assertEquals(PendingFullGrant(first, "a"), access.pendingFullGrantPrompt)
            var checks = 0
            suspend fun confirm(accepted: Boolean) {
                val prompt = requireNotNull(access.pendingFullGrantPrompt)
                if (authorizeApprovalGate(false, true, false, verify, verify = { checks++; accepted })) {
                    access.confirmCurrentPendingGrant(prompt.hostId, prompt.grant.id)
                }
                recompose()
            }
            if (verify) {
                confirm(false)
                assertFalse(first in access.grants)
            }
            confirm(true)
            assertTrue(first in access.grants)
            assertEquals(PendingFullGrant(second, "a"), access.pendingFullGrantPrompt)
            access.dismissCurrentPendingGrant()
            recompose()
            access.onHomeComputerSwitched("b")
            host = "b"
            recompose()
            assertEquals(listOf(read, remote), access.grants)
            assertEquals(PendingFullGrant(first, "b"), access.pendingFullGrantPrompt)
            restore()
            access.confirmCurrentPendingGrant("a", first.id)
            recompose()
            assertEquals(PendingFullGrant(first, "b"), access.pendingFullGrantPrompt)
            assertEquals(listOf(read, remote), access.grants)
            confirm(true)
            assertEquals(if (verify) 3 else 0, checks)
            val selected = ManagedSshServer("two", alias = "Other", host = "other.example")
            access.requestSshExecution(second, "b", selected) { false }
            access.requestSshExecution(second, "a", selected) { true }
            recompose()
            assertFalse(second in access.grants)
            assertFalse(access.hasUnverifiedFullAccess)
            assertTrue(first in access.grants)
            restore()
            access.dismissCurrentPendingGrant()
            recompose()
            restore()
            assertNull(access.pendingFullGrantPrompt)
            assertEquals(listOf(read, remote), access.grants)
            setContent {}
        }
    }

    @Test
    fun creationLocksAccessUntilFailure() = runCompositionTest { setContent, recompose ->
        val full = BotGrant.Computer(level = BotGrantLevel.FULL)
        lateinit var access: NewBotFullAccessState
        var creating by mutableStateOf(false)
        setContent {
            access = rememberNewBotFullAccessState(
                "form", "home", listOf(full), BotGrantLevel.WRITE, creating = { creating },
            )
        }
        val before = access
        val reply = CompletableDeferred<Unit>()
        val attempt = launch {
            creating = true
            val result = createAndOpenBot(
                prefill = NewBotPrefill(changeSessionId = "session", changeRequestId = "card"),
                initialHostId = "home",
                homeId = "home",
                checkOrigin = { _, _, _ -> reply.await(); BotOriginStatus.OPEN },
                create = { Result.failure(IllegalStateException("failed")) },
                launchAction = { block -> launch { block() } },
                answer = {},
                onCreated = { _, _ -> error("unexpected creation") },
            )
            if (result.isFailure) creating = false
        }
        recompose()
        assertTrue(creating)
        before.removeGrant(full.id)
        access.setChatLevel(BotGrantLevel.READ)
        access.requestAddGrant(BotGrant.Ssh("one"))
        access.confirmFullChatLevelPrompt()
        recompose()
        assertEquals(listOf(full), access.grants)
        assertEquals(BotGrantLevel.WRITE, access.defaultChatLevel)
        assertFalse(access.confirmFullChatLevel)
        reply.complete(Unit)
        attempt.join()
        recompose()
        assertFalse(creating)
        access.removeGrant(full.id)
        access.setChatLevel(BotGrantLevel.READ)
        recompose()
        assertTrue(access.grants.isEmpty())
        assertEquals(BotGrantLevel.READ, access.defaultChatLevel)
    }

    @Test
    fun expiredCardCreatesWithoutReplyAndMissingCardRetries() = runTest {
        val channel = FixtureChannel()
        val client = HostClient(channel)
        val events = mutableListOf<String>()
        suspend fun checkCard(outcome: String?): Result<String> = createAndOpenBot(
            prefill = NewBotPrefill(changeSessionId = "session", changeRequestId = "card"),
            initialHostId = "home",
            homeId = "home",
            checkOrigin = { _, session, id ->
                channel.handle("sessions.entry") { params ->
                    assertEquals("session", params["sessionId"]!!.jsonPrimitive.content)
                    assertEquals("card", params["entryId"]!!.jsonPrimitive.content)
                    kotlinx.coroutines.delay(6_000)
                    if (outcome == null) error("missing")
                    Json.parseToJsonElement("""{"kind":"bot_change","id":"card","action":"create","bot":{},"outcome":$outcome}""")
                }
                client.botOriginStatus(session, id)
            },
            create = { events += "create"; Result.success("bot") },
            launchAction = { block -> launch { block() } },
            answer = { events += "answer" },
            onCreated = { _, _ -> events += "open" },
        )
        assertTrue(checkCard("""{"kind":"expired"}""").isSuccess)
        advanceUntilIdle()
        assertEquals(listOf("create", "open"), events)
        events.clear()
        assertEquals(YuyuNewBotText.cannotCheckCard(), checkCard(null).exceptionOrNull()?.message)
        assertTrue(events.isEmpty())
        assertTrue(checkCard("null").isSuccess)
        advanceUntilIdle()
        assertEquals(listOf("create", "open", "answer"), events)
    }

    @Test
    fun restoredHomeRequiresFreshFullAccess() = runCompositionTest { setContent, recompose ->
        val hosts = listOf(NewBotHostChoice("a", "A", true), NewBotHostChoice("b", "B", true))
        val full = BotGrant.Computer(level = BotGrantLevel.FULL)
        var registry = SaveableStateRegistry(null) { true }
        lateinit var home: NewBotHomeSelection
        lateinit var access: NewBotFullAccessState
        val form: @Composable () -> Unit = {
            CompositionLocalProvider(LocalSaveableStateRegistry provides registry) {
                home = rememberNewBotHomeSelection("a", hosts) { _, id, _, _ ->
                    access.onHomeComputerSwitched(id)
                }
                access = rememberNewBotFullAccessState("form", home.selectedHostId, listOf(full), BotGrantLevel.FULL)
            }
        }
        fun restore() {
            val saved = registry.performSave()
            setContent {}
            registry = SaveableStateRegistry(saved) { true }
            setContent(form)
        }
        setContent(form)
        home.selectHost("b", "B")
        recompose()
        access.confirmFullChatLevelAccess("b")
        recompose()
        access.confirmCurrentPendingGrant("b", full.id)
        recompose()
        assertFalse(access.hasUnverifiedFullAccess)
        assertEquals(listOf(full), access.grants)

        restore()
        assertEquals("b", home.selectedHostId)
        assertEquals(BotGrantLevel.COMMANDS, access.defaultChatLevel)
        assertEquals("b", access.confirmFullChatLevelHostId)
        assertTrue(access.grants.isEmpty())
        access.confirmFullChatLevelAccess("a")
        recompose()
        assertTrue(access.confirmFullChatLevel)
        access.dismissFullChatLevel()
        recompose()
        assertEquals(PendingFullGrant(full, "b"), access.pendingFullGrantPrompt)
        access.confirmCurrentPendingGrant("a", full.id)
        recompose()
        assertTrue(access.grants.isEmpty())
        access.dismissCurrentPendingGrant()
        recompose()

        // A second restore cannot reinstate the card's original Full grant after dismissal.
        restore()
        assertEquals("b", home.selectedHostId)
        assertTrue(access.grants.isEmpty())
        assertNull(access.pendingFullGrantPrompt)
        assertFalse(access.confirmFullChatLevel)

        val folder = BotGrant.Folder(path = "docs", level = BotGrantLevel.FULL)
        access.requestAddGrant(folder, "b")
        recompose()
        restore()
        assertEquals(PendingFullGrant(folder, "b"), access.pendingFullGrantPrompt)
        assertTrue(access.grants.isEmpty())
    }

    @Test
    fun `switching home computer re-confirms local Full access for new computer, clears verification, and keeps other levels`() =
        runCompositionTest { setContent, recompose ->
            YuyuStrings.currentLocale = "zh-CN"

            val hostAState = HostUiState(
                id = "host-a",
                name = "办公室 Mac",
                projects = listOf(Project(path = "/work/app", name = "A 项目")),
                botTargets = listOf(
                    BotHostTarget(hostId = null, name = "办公室 Mac", isSelf = true),
                    BotHostTarget(hostId = "host-b", name = "家里 Linux"),
                    BotHostTarget(hostId = "host-c", name = "机房构建机"),
                ),
            )
            val hostBState = HostUiState(
                id = "host-b",
                name = "家里 Linux",
                projects = listOf(Project(path = "/work/app", name = "B 项目")),
                botTargets = listOf(
                    BotHostTarget(hostId = null, name = "家里 Linux", isSelf = true),
                    BotHostTarget(hostId = "host-a", name = "办公室 Mac"),
                    BotHostTarget(hostId = "host-c", name = "机房构建机"),
                ),
            )

            var hosts by mutableStateOf(
                listOf(
                    NewBotHostChoice("host-a", "办公室 Mac", online = true),
                    NewBotHostChoice("host-b", "家里 Linux", online = true),
                ),
            )
            val localFullComputer = BotGrant.Computer(hostId = null, hostName = "假名字", level = BotGrantLevel.FULL)
            val localCommandsProject = BotGrant.Project(
                hostId = null,
                hostName = "假名字",
                path = "/work/app",
                name = "假项目",
                level = BotGrantLevel.COMMANDS,
            )
            val remoteFullComputer = BotGrant.Computer(hostId = "host-c", hostName = "假构建机", level = BotGrantLevel.FULL)

            var homeSel: NewBotHomeSelection? = null
            var accessSel: NewBotFullAccessState? = null
            var latestLookup: BotGrantLookup = BotGrantLookup.EMPTY

            setContent {
                val onSwitchedRef = androidx.compose.runtime.remember { arrayOf<(String) -> Unit>({}) }
                val home = rememberNewBotHomeSelection(
                    initialHostId = "host-a",
                    hosts = hosts,
                    onHomeComputerSwitched = { _, toHostId, _, _ ->
                        onSwitchedRef[0](toHostId)
                    },
                )
                val access = rememberNewBotFullAccessState(
                    prefillKey = null,
                    currentHostId = home.selectedHostId,
                    initialGrants = listOf(localCommandsProject, remoteFullComputer),
                    initialDefaultChatLevel = BotGrantLevel.COMMANDS,
                )
                onSwitchedRef[0] = { toHostId -> access.onHomeComputerSwitched(toHostId) }
                val activeHostState = if (home.selectedHostId == "host-b") hostBState else hostAState
                latestLookup = BotGrantLookup.from(activeHostState)
                homeSel = home
                accessSel = access
            }

            // Confirm local Full access and Full chat level on A.
            accessSel!!.requestAddGrant(localFullComputer)
            recompose()
            assertEquals("整台电脑 · 办公室 Mac", formatBotGrantDialogTarget(accessSel!!.pendingFullGrant!!, latestLookup))
            accessSel!!.confirmCurrentPendingGrant("host-a", localFullComputer.id)
            recompose()
            accessSel!!.confirmFullChatLevelPrompt()
            recompose()
            accessSel!!.confirmFullChatLevelAccess("host-a")
            recompose()
            assertTrue(accessSel!!.grants.any { it.isLocalHostGrant() && it.isFullAccess })
            assertEquals(BotGrantLevel.FULL, accessSel!!.defaultChatLevel)

            // Switch home computer from A to B.
            homeSel!!.selectHost("host-b", "家里 Linux")
            recompose()

            assertEquals("host-b", homeSel!!.selectedHostId)
            // Verification marks MUST be cleared, so remaining remote full grant requires re-verification on create.
            assertTrue(accessSel!!.hasUnverifiedFullAccess, "switching home computer must clear prior Full access verification")
            // Local FULL grant must NOT stay active until re-confirmed for B.
            assertFalse(
                accessSel!!.grants.any { it.isLocalHostGrant() && it.isFullAccess },
                "local Full access grant must be pulled out for re-confirmation on new computer",
            )
            // Non-full local grant and explicit remote grant stay; local row displays B's real name.
            val keptLocal = accessSel!!.grants.first { it is BotGrant.Project && it.isLocalHostGrant() }
            assertEquals("家里 Linux · /work/app", resolveBotGrantDisplay(keptLocal, latestLookup).detail)
            assertTrue(accessSel!!.grants.any { it is BotGrant.Computer && it.hostId == "host-c" })
            // Default chat level FULL must also downgrade & prompt re-confirmation for B.
            assertEquals(BotGrantLevel.COMMANDS, accessSel!!.defaultChatLevel)
            assertTrue(accessSel!!.confirmFullChatLevel)
            accessSel!!.dismissFullChatLevel()
            recompose()
            assertEquals(BotGrantLevel.COMMANDS, accessSel!!.defaultChatLevel)

            // Now the local Full grant confirmation dialog is active and names the NEW computer B.
            val pending = accessSel!!.pendingFullGrant
            assertNotNull(pending, "local Full access grant must prompt re-confirmation for new computer")
            val dialogTarget = formatBotGrantDialogTarget(pending!!, latestLookup)
            assertEquals("整台电脑 · 家里 Linux", dialogTarget)
            assertFalse("办公室 Mac" in dialogTarget)

            // Dismissing keeps it out; re-adding and confirming on B restores it.
            accessSel!!.dismissCurrentPendingGrant()
            recompose()
            assertNull(accessSel!!.pendingFullGrant)
            assertFalse(accessSel!!.grants.any { it.isLocalHostGrant() && it.isFullAccess })

            // Disconnecting B while still in hosts must keep B, keep grants untouched, and NOT re-prompt.
            accessSel!!.requestAddGrant(localFullComputer)
            recompose()
            accessSel!!.confirmCurrentPendingGrant("host-b", localFullComputer.id)
            recompose()
            assertTrue(accessSel!!.grants.any { it.isLocalHostGrant() && it.isFullAccess })

            hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
                NewBotHostChoice("host-b", "家里 Linux", online = false),
            )
            recompose()
            assertEquals("host-b", homeSel!!.selectedHostId, "disconnecting B must not switch to A")
            assertNull(homeSel!!.homeSwitchedNotice)
            assertTrue(accessSel!!.grants.any { it.isLocalHostGrant() && it.isFullAccess }, "disconnecting B must leave grants untouched")
            assertNull(accessSel!!.pendingFullGrant)

            // Removing B from hosts triggers automatic fallback to A and re-confirmation for A.
            hosts = listOf(NewBotHostChoice("host-a", "办公室 Mac", online = true))
            recompose()
            assertEquals("host-a", homeSel!!.selectedHostId)
            assertFalse(accessSel!!.grants.any { it.isLocalHostGrant() && it.isFullAccess })
            assertNotNull(accessSel!!.pendingFullGrant)
            assertEquals("整台电脑 · 办公室 Mac", formatBotGrantDialogTarget(accessSel!!.pendingFullGrant!!, latestLookup))
        }

    @Test
    fun handledOriginCardCannotCreateAnotherBot() = runTest {
        val card = BotChangeEntry(
            id = "card",
            action = BotChangeEntry.Action.CREATE,
            bot = BotChangeEntry.CardFields(),
        )
        suspend fun attempt(entries: List<ThreadEntry>): Int {
            var creations = 0
            val result = createAndOpenBot(
                prefill = NewBotPrefill(changeSessionId = "session", changeRequestId = card.id, changeHostId = "origin"),
                initialHostId = "initial",
                homeId = "home",
                checkOrigin = { host, session, id ->
                    assertEquals("origin", host)
                    assertEquals("session", session)
                    assertEquals(card.id, id)
                    botOriginStatus(id, entries.singleOrNull())
                },
                create = {
                    creations++
                    Result.success("bot")
                },
                launchAction = { block -> launch { block() } },
                answer = {},
                onCreated = { _, _ -> },
            )
            if (creations == 0) {
                val error = if (entries.singleOrNull()?.id == card.id) YuyuNewBotText.cardAlreadyHandled()
                    else YuyuNewBotText.cannotCheckCard()
                assertEquals(error, result.exceptionOrNull()?.message)
            }
            return creations
        }

        assertEquals(0, attempt(listOf(ThreadEntry.BotChange(card.copy(outcome = BotChangeEntry.Outcome.Done("other"))))))
        assertEquals(0, attempt(listOf(ThreadEntry.BotChange(card.copy(outcome = BotChangeEntry.Outcome.Declined)))))
        assertEquals(0, attempt(listOf(ThreadEntry.BotChange(card.copy(id = "different")))))
        assertEquals(0, attempt(emptyList()))
        assertEquals(1, attempt(listOf(ThreadEntry.BotChange(card))))
    }

    @Test
    fun openCreatedBotWhileCardReplyIsPending() = runTest {
        val reply = CompletableDeferred<Unit>()
        val events = mutableListOf<String>()
        val screen = launch {
            createAndOpenBot(
                prefill = NewBotPrefill(changeSessionId = "session", changeRequestId = "card"),
                initialHostId = "origin",
                homeId = "home",
                checkOrigin = { _, _, _ -> BotOriginStatus.OPEN },
                create = {
                    events += "create"
                    Result.success("bot")
                },
                launchAction = { block -> this@runTest.launch { block() } },
                answer = {
                    events += "answer"
                    reply.await()
                    events += "sent"
                },
                onCreated = { host, id -> events += "$host/$id" },
            )
        }
        advanceUntilIdle()
        assertEquals(listOf("create", "home/bot", "answer"), events)
        screen.cancel()
        reply.complete(Unit)
        advanceUntilIdle()
        assertEquals("sent", events.last())
    }

    @Test
    fun `creating a Bot from a card prefill after switching home computer sends confirmation back to the origin computer`() =
        runCompositionTest { setContent, recompose ->
            val hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
                NewBotHostChoice("host-b", "家里 Linux", online = true),
            )
            val prefill = NewBotPrefill(
                name = "发布助手",
                handle = "release",
                changeRequestId = "entry-card-1",
                changeSessionId = "sess-card-a",
            )
            var homeSel: NewBotHomeSelection? = null
            setContent {
                homeSel = rememberNewBotHomeSelection(
                    initialHostId = "host-a",
                    hosts = hosts,
                )
            }
            assertEquals("host-a", homeSel!!.selectedHostId)

            // User switches home computer from A (card origin) to B before tapping Create.
            homeSel!!.selectHost("host-b", "家里 Linux")
            recompose()
            assertEquals("host-b", homeSel!!.selectedHostId)

            // Created on a different computer (B) -> origin card on A gets DECLINE with no createdBotId.
            val crossHostAnswer = resolveBotChangeOriginAnswer(
                prefill = prefill,
                initialHostId = "host-a",
                createdOnHostId = homeSel!!.selectedHostId!!,
                createdBotId = "bot-on-b",
            )
            assertNotNull(crossHostAnswer)
            assertEquals("host-a", crossHostAnswer!!.hostId)
            assertEquals(BotChangeEntry.Decision.DECLINE, crossHostAnswer.decision, "cross-host creation must decline origin card")
            assertNull(crossHostAnswer.createdBotId, "cross-host decline must not pass another computer's bot id")

            // Created on the same origin computer (A) -> origin card on A gets CONFIRM with createdBotId.
            val sameHostAnswer = resolveBotChangeOriginAnswer(
                prefill = prefill.copy(changeHostId = "host-a"),
                initialHostId = "host-a",
                createdOnHostId = "host-a",
                createdBotId = "bot-on-a",
            )
            assertNotNull(sameHostAnswer)
            assertEquals("host-a", sameHostAnswer!!.hostId)
            assertEquals(BotChangeEntry.Decision.CONFIRM, sameHostAnswer.decision)
            assertEquals("bot-on-a", sameHostAnswer.createdBotId)

            // Non-card NewBot prefill returns null.
            assertNull(resolveBotChangeOriginAnswer(NewBotPrefill(name = "Blank"), initialHostId = "host-a", createdOnHostId = "host-a", createdBotId = "bot-1"))

            val newBotSrc = java.io.File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/NewBotScreen.kt").readText()
            assertTrue("resolveBotChangeOriginAnswer(" in newBotSrc, "NewBotScreen must use resolveBotChangeOriginAnswer")
            assertFalse("h.client.answerBotChange(" in newBotSrc, "NewBotScreen must not send answerBotChange to newly selected h.client")
        }

    @Test
    fun `stale full-access confirmation after switching home computer during biometric wait is ignored`() =
        runCompositionTest { setContent, recompose ->
            var hosts by mutableStateOf(
                listOf(
                    NewBotHostChoice("host-a", "办公室 Mac", online = true),
                    NewBotHostChoice("host-b", "家里 Linux", online = true),
                ),
            )
            val localFullComputer = BotGrant.Computer(hostId = null, hostName = "家里 Linux", level = BotGrantLevel.FULL)
            var homeSel: NewBotHomeSelection? = null
            var accessSel: NewBotFullAccessState? = null

            setContent {
                val onSwitchedRef = androidx.compose.runtime.remember { arrayOf<(String) -> Unit>({}) }
                val home = rememberNewBotHomeSelection(
                    initialHostId = "host-b",
                    hosts = hosts,
                    onHomeComputerSwitched = { _, toHostId, _, _ ->
                        onSwitchedRef[0](toHostId)
                    },
                )
                val access = rememberNewBotFullAccessState(
                    prefillKey = null,
                    currentHostId = home.selectedHostId,
                    initialGrants = emptyList(),
                    initialDefaultChatLevel = BotGrantLevel.COMMANDS,
                )
                onSwitchedRef[0] = { toHostId -> access.onHomeComputerSwitched(toHostId) }
                homeSel = home
                accessSel = access
            }

            assertEquals("host-b", homeSel!!.selectedHostId)

            // 1. Open pending full grant confirmation on host-b and capture dialog target/host before biometric wait.
            accessSel!!.requestAddGrant(localFullComputer)
            recompose()
            val prompt = accessSel!!.pendingFullGrantPrompt
            assertNotNull(prompt)
            assertEquals("host-b", prompt!!.hostId)
            assertEquals(localFullComputer.id, prompt.grant.id)

            // Before biometrics finishes, host-b disappears and home switches to host-a.
            hosts = listOf(NewBotHostChoice("host-a", "办公室 Mac", online = true))
            recompose()
            assertEquals("host-a", homeSel!!.selectedHostId)

            // Biometrics returns true for the stale host-b prompt -> MUST NOT grant Full access on host-a!
            accessSel!!.confirmCurrentPendingGrant(expectedHostId = prompt.hostId, expectedGrantId = prompt.grant.id)
            recompose()
            assertFalse(
                accessSel!!.grants.any { it.isFullAccess },
                "stale grant confirmation for host-b must not apply after switching to host-a",
            )

            // Also test wrong grantId on matching host-a is ignored.
            val promptOnA = accessSel!!.pendingFullGrantPrompt
            assertNotNull(promptOnA)
            assertEquals("host-a", promptOnA!!.hostId)
            accessSel!!.confirmCurrentPendingGrant(expectedHostId = "host-a", expectedGrantId = "computer:other")
            recompose()
            assertFalse(accessSel!!.grants.any { it.isFullAccess }, "mismatched grantId must not apply")

            // Matching host-a + grantId applies cleanly.
            accessSel!!.confirmCurrentPendingGrant(expectedHostId = promptOnA.hostId, expectedGrantId = promptOnA.grant.id)
            recompose()
            assertTrue(accessSel!!.grants.any { it.id == localFullComputer.id && it.isFullAccess })

            // 2. Open Full chat level prompt on host-a, then switch to host-c before biometric wait finishes.
            hosts = listOf(
                NewBotHostChoice("host-a", "办公室 Mac", online = true),
                NewBotHostChoice("host-c", "机房 Mac mini", online = true),
            )
            recompose()
            accessSel!!.confirmFullChatLevelPrompt()
            recompose()
            val chatPromptHostId = accessSel!!.confirmFullChatLevelHostId
            assertEquals("host-a", chatPromptHostId)

            homeSel!!.selectHost("host-c", "机房 Mac mini")
            recompose()
            assertEquals("host-c", homeSel!!.selectedHostId)

            // Stale chat-level confirmation for host-a MUST be ignored on host-c.
            accessSel!!.confirmFullChatLevelAccess(expectedHostId = chatPromptHostId)
            recompose()
            assertEquals(
                BotGrantLevel.COMMANDS,
                accessSel!!.defaultChatLevel,
                "stale Full chat-level confirmation for host-a must not apply to host-c",
            )

            // Verify NewBotScreen passes captured prompt host/grant into both confirm calls.
            val newBotSrc = java.io.File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/NewBotScreen.kt").readText()
            assertTrue("confirmFullChatLevelAccess(expectedHostId)" in newBotSrc)
            assertTrue("confirmCurrentPendingGrant(expectedHostId, expectedGrantId)" in newBotSrc)
        }

    @Test
    fun `home computer row and notices sanitize embedded newlines and BiDi controls`() {
        val dirtyFrom = "Office\nFake\u202EMac"
        val dirtyTo = "Linux\r\n\u202EBox"

        val label = formatNewBotHomeLabel(dirtyFrom, "host-a")
        assertFalse('\n' in label || '\r' in label || '\u202E' in label, "home label must strip newlines and BiDi: $label")

        YuyuStrings.currentLocale = "zh-CN"
        val zhNotice = YuyuNewBotText.homeComputerSwitched(dirtyFrom, dirtyTo)
        assertFalse('\n' in zhNotice || '\r' in zhNotice || '\u202E' in zhNotice)
        val zhChat = YuyuNewBotText.fullChatLevelConfirmation(dirtyTo)
        assertFalse('\n' in zhChat || '\r' in zhChat || '\u202E' in zhChat)

        val newBotSrc = java.io.File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/NewBotScreen.kt").readText()
        assertTrue("formatNewBotHomeLabel(" in newBotSrc, "NewBotScreen home computer row must sanitize host names")
        assertFalse("text = hostState?.name ?: host.id" in newBotSrc, "raw host name must not render in Home computer row")
        assertFalse("Text(st.name," in newBotSrc, "raw host name must not render in Home computer dropdown")
    }
}
