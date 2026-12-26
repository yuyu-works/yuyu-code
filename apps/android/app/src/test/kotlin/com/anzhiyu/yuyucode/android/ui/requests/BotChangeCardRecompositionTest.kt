package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.BotAuthorizedHost
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProject
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.BotProposerInfo
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotToolItem
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.Project
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BotChangeCardRecompositionTest {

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
    fun `completing bot targets refresh does not cancel in-flight SSH refresh, and failed refresh retries on reconnect`() =
        runCompositionTest { setContent, recompose ->
            val grants = listOf(
                BotGrant.Computer(hostId = "host-unknown", level = BotGrantLevel.READ),
                BotGrant.Ssh(serverId = "srv-unknown", level = BotSshGrantLevel.READ),
            )
            var lookup by mutableStateOf(BotGrantLookup(selfHostId = "host-self", selfHostName = "MacBook"))
            var isOnline by mutableStateOf(true)

            val targetsGate = CompletableDeferred<Unit>()
            val sshGate = CompletableDeferred<Unit>()
            var targetsCalls = 0
            var sshCalls = 0
            var sshCancelled = false
            var sshFinished = false
            var failFirstSsh = false

            setContent {
                val missing = remember(grants, lookup) { botGrantsMissingLookup(grants, lookup) }
                BotGrantLookupRefresher(
                    cardKey = "req-1",
                    hostId = "host-self",
                    isOnline = isOnline,
                    missingLookup = missing,
                    onRefreshBotTargets = {
                        targetsCalls += 1
                        targetsGate.await()
                        lookup = lookup.copy(hostNamesById = mapOf("host-unknown" to "Build Box"))
                        Result.success(Unit)
                    },
                    onRefreshSshServers = {
                        sshCalls += 1
                        if (failFirstSsh) {
                            failFirstSsh = false
                            return@BotGrantLookupRefresher Result.failure<Unit>(RuntimeException("network drop"))
                        }
                        try {
                            sshGate.await()
                            lookup = lookup.copy(sshNamesById = mapOf("srv-unknown" to "prod-db"))
                            sshFinished = true
                            Result.success(Unit)
                        } catch (e: CancellationException) {
                            sshCancelled = true
                            throw e
                        }
                    },
                )
            }

            // Targets finishes first while SSH is still in flight; lookup update triggers real recomposition.
            targetsGate.complete(Unit)
            recompose()
            assertEquals(1, targetsCalls)
            assertFalse(sshCancelled, "completing botTargets refresh must not cancel in-flight SSH refresh")
            assertEquals(1, sshCalls, "SSH refresh must start concurrently without waiting for botTargets")

            // Now SSH completes cleanly.
            sshGate.complete(Unit)
            recompose()
            assertTrue(sshFinished, "SSH refresh must complete after botTargets triggers recomposition")
            assertEquals("prod-db", lookup.resolveSshName("srv-unknown"))
            assertEquals(1, sshCalls)

            // Part 2: a failed refresh must NOT be marked done; reconnecting retries and succeeds.
            var retryLookup by mutableStateOf(BotGrantLookup(selfHostId = "host-self", selfHostName = "MacBook"))
            var retryOnline by mutableStateOf(true)
            var sshRetryAttempts = 0
            var shouldFail = true

            setContent {
                val missing = remember(grants, retryLookup) {
                    botGrantsMissingLookup(listOf(BotGrant.Ssh(serverId = "srv-2", level = BotSshGrantLevel.READ)), retryLookup)
                }
                BotGrantLookupRefresher(
                    cardKey = "req-2",
                    hostId = "host-self",
                    isOnline = retryOnline,
                    missingLookup = missing,
                    onRefreshBotTargets = { Result.success(Unit) },
                    onRefreshSshServers = {
                        sshRetryAttempts += 1
                        if (shouldFail) {
                            shouldFail = false
                            Result.failure<Unit>(RuntimeException("offline"))
                        } else {
                            retryLookup = retryLookup.copy(sshNamesById = mapOf("srv-2" to "staging-db"))
                            Result.success(Unit)
                        }
                    },
                )
            }

            assertEquals(1, sshRetryAttempts)
            assertEquals(null, retryLookup.resolveSshName("srv-2"))

            // Host reconnects: failed refresh must retry and succeed.
            retryOnline = false
            recompose()
            retryOnline = true
            recompose()
            assertEquals(2, sshRetryAttempts, "failed refresh must retry after reconnect")
            assertEquals("staging-db", retryLookup.resolveSshName("srv-2"))
        }

    @Test
    fun `expanding a grant list with more than 4 items stays expanded when computer names arrive late`() =
        runCompositionTest { setContent, recompose ->
            YuyuStrings.currentLocale = "zh-CN"
            val fiveGrants = (1..5).map { idx ->
                BotGrant.Computer(hostId = "host-$idx", level = BotGrantLevel.READ)
            }
            val createEntry = BotChangeEntry(
                id = "chg-expand-create",
                action = BotChangeEntry.Action.CREATE,
                bot = BotChangeEntry.CardFields(name = "Dev", agentId = "claude-code", grants = fiveGrants),
            )
            val updateEntry = BotChangeEntry(
                id = "chg-expand-update",
                action = BotChangeEntry.Action.UPDATE,
                botId = "bot-1",
                before = BotChangeEntry.CardFields(name = "Dev", agentId = "claude-code", grants = emptyList()),
                bot = BotChangeEntry.CardFields(name = "Dev", agentId = "claude-code", grants = fiveGrants),
            )

            var requestId by mutableStateOf("req-expand-1")
            var lookup by mutableStateOf(BotGrantLookup(selfHostId = "host-self", selfHostName = "MacBook"))
            var createExpandedState: MutableState<Boolean>? = null
            var diffExpandedState: MutableState<Boolean>? = null

            setContent {
                val createPres = remember(createEntry, lookup) { buildBotChangePresentation(createEntry, lookup) }
                val updatePres = remember(updateEntry, lookup) { buildBotChangePresentation(updateEntry, lookup) }
                assertEquals(5, createPres.createGrantRows.size)
                createExpandedState = rememberBotChangeListExpanded(requestId, createEntry)
                assertEquals(5, updatePres.grantDiffRows.size)
                diffExpandedState = rememberBotChangeListExpanded(requestId, updateEntry)
            }

            assertFalse(createExpandedState!!.value)
            assertFalse(diffExpandedState!!.value)

            // User taps "Show all 5" before host names arrive.
            createExpandedState!!.value = true
            diffExpandedState!!.value = true
            recompose()
            assertTrue(createExpandedState!!.value)
            assertTrue(diffExpandedState!!.value)

            // Computer names arrive late -> grant rows get new titles/details and recompose!
            lookup = lookup.copy(
                hostNamesById = (1..5).associate { idx -> "host-$idx" to "电脑 $idx" },
            )
            recompose()

            assertTrue(createExpandedState!!.value, "expanded create grant list must stay expanded when names load late")
            assertTrue(diffExpandedState!!.value, "expanded update grant diff list must stay expanded when names load late")

            // Switching to a different request resets expanded state.
            requestId = "req-expand-2"
            recompose()
            assertFalse(createExpandedState!!.value)
            assertFalse(diffExpandedState!!.value)
        }

    @Test
    fun `model and effort rows stay single-line with return mark on both create and update`() {
        YuyuStrings.currentLocale = "zh-CN"

        val createEntry = BotChangeEntry(
            id = "chg-nl-create",
            action = BotChangeEntry.Action.CREATE,
            bot = BotChangeEntry.CardFields(
                name = "Dev",
                agentId = "claude-code",
                model = "claude-sonnet\n只读",
                effort = "high\n允许",
            ),
        )
        val createPres = buildBotChangePresentation(createEntry)
        val createModel = createPres.diffRows.first { it.label == YuyuStrings.t("Model") }
        val createEffort = createPres.diffRows.first { it.label == YuyuStrings.t("Effort") }
        assertFalse('\n' in createModel.afterText, createModel.afterText)
        assertTrue('\u21B5' in createModel.afterText, createModel.afterText)
        assertFalse('\n' in createEffort.afterText, createEffort.afterText)
        assertTrue('\u21B5' in createEffort.afterText, createEffort.afterText)

        val updateEntry = BotChangeEntry(
            id = "chg-nl-update",
            action = BotChangeEntry.Action.UPDATE,
            botId = "bot-1",
            before = BotChangeEntry.CardFields(
                name = "Dev",
                agentId = "claude-code",
                model = "old-model\nline2",
                effort = "low\nline2",
            ),
            bot = BotChangeEntry.CardFields(
                name = "Dev",
                agentId = "claude-code",
                model = "new-model\n只读",
                effort = "max\n允许",
            ),
        )
        val updatePres = buildBotChangePresentation(updateEntry)
        val updateModel = updatePres.diffRows.first { it.label == YuyuStrings.t("Model") }
        val updateEffort = updatePres.diffRows.first { it.label == YuyuStrings.t("Effort") }
        assertFalse('\n' in updateModel.beforeText!!, updateModel.beforeText)
        assertFalse('\n' in updateModel.afterText, updateModel.afterText)
        assertTrue('\u21B5' in updateModel.afterText, updateModel.afterText)
        assertFalse('\n' in updateEffort.beforeText!!, updateEffort.beforeText)
        assertFalse('\n' in updateEffort.afterText, updateEffort.afterText)
        assertTrue('\u21B5' in updateEffort.afterText, updateEffort.afterText)
    }
    @Test
    fun `BotChangeTimelineCard uses trusted lookups, sanitizes newlines, disambiguates SSH aliases, and caps rows`() {
        YuyuStrings.currentLocale = "zh-CN"

        val hostState = HostUiState(
            id = "host-self",
            name = "办公室 Mac",
            projects = listOf(Project(path = "/work/local", name = "本地项目")),
            botTargets = listOf(
                BotHostTarget(hostId = null, name = "办公室 Mac", isSelf = true),
                BotHostTarget(
                    hostId = "host-prod",
                    name = "生产构建机",
                    projects = listOf(BotHostProject(path = "/srv/prod-api", name = "生产接口")),
                ),
            ),
            sshServers = listOf(
                ManagedSshServer(id = "srv-a", alias = "生产库", host = "10.0.1.10", port = 22, username = "ops"),
                ManagedSshServer(id = "srv-b", alias = "生产库", host = "10.0.2.20", port = 2222, username = "root"),
            ),
        )
        val lookup = BotGrantLookup.from(hostState)
        val grants = listOf(
            BotGrant.Computer(hostId = "host-prod", hostName = "办公室 Mac\n只读", level = BotGrantLevel.FULL),
            BotGrant.Computer(hostId = "host-ghost", hostName = "办公室 Mac", level = BotGrantLevel.FULL),
            BotGrant.Project(
                hostId = "host-prod",
                hostName = "假电脑",
                path = "/srv/prod-api\n读取",
                name = "假项目",
                level = BotGrantLevel.COMMANDS,
            ),
            BotGrant.Ssh(serverId = "srv-a", name = "假测试机", level = BotSshGrantLevel.EXEC),
            BotGrant.Ssh(serverId = "srv-b", name = "假测试机", level = BotSshGrantLevel.READ),
        )
        val entry = BotChangeEntry(
            id = "chg-timeline-1",
            action = BotChangeEntry.Action.CREATE,
            bot = BotChangeEntry.CardFields(
                name = "发布助手\n只读",
                handle = "release",
                grants = grants,
            ),
            proposer = BotProposerInfo(
                botId = "bot-p",
                botName = "总控\n允许",
                widerGrantIndices = listOf(0),
            ),
        )

        val model = buildBotChangeTimelineModel(
            entry = entry,
            grantLookup = lookup,
            hasEditHandler = true,
            sessionId = "sess-1",
            hostId = "host-self",
        )

        assertTrue(model.waiting)
        assertEquals("创建 Bot 发布助手 \u21B5 只读", model.actionTitle)
        assertFalse('\n' in model.actionTitle, model.actionTitle)
        assertEquals(YuyuStrings.tf("Proposed by %@", "总控 \u21B5 允许"), model.proposerLine)
        assertFalse('\n' in model.proposerLine!!, model.proposerLine)
        assertEquals(YuyuStrings.t("Waiting for confirmation"), model.statusText)
        assertEquals(BotChangeTimelineStatusTone.WAITING, model.statusTone)
        assertTrue(model.widerThanProposer)
        assertEquals(4, model.visibleGrants.size)
        assertEquals(1, model.extraGrantsCount)

        // Row 0: spoofed computer name ignored, real computer name shown.
        assertEquals("整台电脑", model.visibleGrants[0].title)
        assertEquals("生产构建机", model.visibleGrants[0].detail)

        // Row 1: unknown remote computer shows ID, never current computer name.
        assertEquals("整台电脑", model.visibleGrants[1].title)
        assertEquals("host-ghost", model.visibleGrants[1].detail)

        // Row 2: newline in path sanitized to ↵, spoofed computer/project names ignored.
        assertFalse('\n' in model.visibleGrants[2].title, model.visibleGrants[2].title)
        assertTrue("\u21B5" in model.visibleGrants[2].detail!!, model.visibleGrants[2].detail)
        assertTrue(model.visibleGrants[2].detail!!.startsWith("生产构建机 · "), model.visibleGrants[2].detail)

        // Row 3: duplicate SSH alias disambiguated with username and address.
        assertEquals("生产库 (ops@10.0.1.10)", model.visibleGrants[3].title)
        assertTrue(model.missingLookup.needsBotTargets, "unlisted host-ghost must request targets refresh")
        assertFalse(model.missingLookup.needsSshServers, "both srv-a and srv-b are already known")

        // Blank bot name falls back cleanly to "Bot" instead of leaving a trailing blank.
        val blankNameEntry = entry.copy(bot = entry.bot.copy(name = "   "))
        assertEquals("创建 Bot Bot", buildBotChangeTimelineModel(blankNameEntry, lookup).actionTitle)

        // Outcomes map to expected status text, tone, and non-waiting state.
        val doneModel = buildBotChangeTimelineModel(entry.copy(outcome = BotChangeEntry.Outcome.Done("bot-1")), lookup)
        assertFalse(doneModel.waiting)
        assertEquals(YuyuStrings.t("Confirmed"), doneModel.statusText)
        assertEquals(BotChangeTimelineStatusTone.SUCCESS, doneModel.statusTone)

        val declinedModel = buildBotChangeTimelineModel(entry.copy(outcome = BotChangeEntry.Outcome.Declined), lookup)
        assertEquals(YuyuStrings.t("Declined"), declinedModel.statusText)
        assertEquals(BotChangeTimelineStatusTone.MUTED, declinedModel.statusTone)

        val expiredModel = buildBotChangeTimelineModel(entry.copy(outcome = BotChangeEntry.Outcome.Expired), lookup)
        assertEquals(YuyuStrings.t("Expired"), expiredModel.statusText)
        assertEquals(BotChangeTimelineStatusTone.MUTED, expiredModel.statusTone)

        val endedModel = buildBotChangeTimelineModel(entry.copy(outcome = BotChangeEntry.Outcome.Ended), lookup)
        assertEquals(YuyuStrings.t("Ended"), endedModel.statusText)
        assertEquals(BotChangeTimelineStatusTone.MUTED, endedModel.statusTone)

        val failedMsgModel = buildBotChangeTimelineModel(entry.copy(outcome = BotChangeEntry.Outcome.Failed("拒绝执行")), lookup)
        assertEquals("拒绝执行", failedMsgModel.statusText)
        assertEquals(BotChangeTimelineStatusTone.DANGER, failedMsgModel.statusTone)

        val failedEmptyModel = buildBotChangeTimelineModel(entry.copy(outcome = BotChangeEntry.Outcome.Failed("")), lookup)
        assertEquals(YuyuStrings.t("Failed"), failedEmptyModel.statusText)
        assertEquals(BotChangeTimelineStatusTone.DANGER, failedEmptyModel.statusTone)
    }

    @Test
    fun `BotChangeTimelineCard gates Edit first on incomplete or legacy-only entries and pins changeHostId`() {
        val baseCreate = BotChangeEntry(
            id = "chg-edit-1",
            action = BotChangeEntry.Action.CREATE,
            bot = BotChangeEntry.CardFields(
                name = "Ops",
                handle = "ops",
                agentId = "claude-code",
                grants = listOf(BotGrant.Computer(hostId = null, level = BotGrantLevel.READ)),
            ),
        )

        val editable = buildBotChangeTimelineModel(
            entry = baseCreate,
            hasEditHandler = true,
            sessionId = "sess-42",
            hostId = "host-origin",
        )
        assertTrue(editable.canEditFirst)
        assertNotNull(editable.editPrefill)
        assertEquals("host-origin", editable.editPrefill!!.changeHostId)
        assertEquals("chg-edit-1", editable.editPrefill!!.changeRequestId)
        assertEquals("sess-42", editable.editPrefill!!.changeSessionId)
        assertEquals(1, editable.editPrefill!!.grants.size)

        // Completed, non-CREATE, unknown diff, ownTools, installedTools=false, or legacy-only grants must hide Edit first.
        val blockedCases = listOf(
            "already completed" to baseCreate.copy(outcome = BotChangeEntry.Outcome.Done("bot-1")),
            "update action" to baseCreate.copy(action = BotChangeEntry.Action.UPDATE),
            "unknown field diff" to baseCreate.copy(hasUnknownFieldDiff = true),
            "ownTools present" to baseCreate.copy(
                bot = baseCreate.bot.copy(
                    ownTools = listOf(BotToolItem(kind = BotToolItem.Kind.SKILL, name = "deploy")),
                ),
            ),
            "installedTools disabled" to baseCreate.copy(bot = baseCreate.bot.copy(installedTools = false)),
            "legacy scope without grants" to baseCreate.copy(
                bot = baseCreate.bot.copy(grants = null, scope = PermissionScope(level = PermissionScope.Level.COMMANDS, web = true)),
            ),
            "legacy authorizedHosts without grants" to baseCreate.copy(
                bot = baseCreate.bot.copy(
                    grants = null,
                    authorizedHosts = listOf(BotAuthorizedHost(hostId = "host-b", hostName = "Server B")),
                ),
            ),
        )
        for ((label, candidate) in blockedCases) {
            val m = buildBotChangeTimelineModel(
                entry = candidate,
                hasEditHandler = true,
                sessionId = "sess-42",
                hostId = "host-origin",
            )
            assertFalse(m.canEditFirst, "Edit first must be hidden for: $label")
            assertNull(m.editPrefill, "editPrefill must be null for: $label")
        }
    }

    @Test
    fun `BotChangeTimelineCard recomposes late computer and duplicate SSH lookups concurrently and retries after reconnect`() =
        runCompositionTest { setContent, recompose ->
            YuyuStrings.currentLocale = "zh-CN"

            val entry = BotChangeEntry(
                id = "chg-timeline-recompose",
                action = BotChangeEntry.Action.UPDATE,
                botId = "bot-1",
                bot = BotChangeEntry.CardFields(
                    name = "发布",
                    grants = listOf(
                        BotGrant.Computer(hostId = "host-remote", hostName = "假电脑", level = BotGrantLevel.FULL),
                        BotGrant.Ssh(serverId = "srv-1", name = "假库", level = BotSshGrantLevel.EXEC),
                        BotGrant.Ssh(serverId = "srv-2", name = "假库", level = BotSshGrantLevel.READ),
                    ),
                ),
            )

            var lookup by mutableStateOf(BotGrantLookup(selfHostId = "host-self", selfHostName = "办公室 Mac"))
            var isOnline by mutableStateOf(true)
            val targetsGate = CompletableDeferred<Unit>()
            val sshGate = CompletableDeferred<Unit>()
            var sshCancelled = false
            var sshCalls = 0
            var failFirstSsh = true
            var latestModel: BotChangeTimelineModel? = null

            setContent {
                latestModel = rememberBotChangeTimelineModel(
                    entry = entry,
                    grantLookup = lookup,
                    hasEditHandler = false,
                    sessionId = "sess-1",
                    hostId = "host-self",
                    isOnline = isOnline,
                    onRefreshBotTargets = {
                        targetsGate.await()
                        lookup = lookup.copy(hostNamesById = mapOf("host-remote" to "远端构建机"))
                        Result.success(Unit)
                    },
                    onRefreshSshServers = {
                        sshCalls += 1
                        if (failFirstSsh) {
                            failFirstSsh = false
                            return@rememberBotChangeTimelineModel Result.failure<Unit>(RuntimeException("network drop"))
                        }
                        try {
                            sshGate.await()
                            lookup = BotGrantLookup.from(
                                HostUiState(
                                    id = "host-self",
                                    name = "办公室 Mac",
                                    botTargets = listOf(BotHostTarget(hostId = "host-remote", name = "远端构建机")),
                                    sshServers = listOf(
                                        ManagedSshServer(id = "srv-1", alias = "生产库", host = "10.0.1.10", port = 22, username = "ops"),
                                        ManagedSshServer(id = "srv-2", alias = "生产库", host = "10.0.2.20", port = 2222, username = "root"),
                                    ),
                                ),
                            )
                            Result.success(Unit)
                        } catch (e: CancellationException) {
                            sshCancelled = true
                            throw e
                        }
                    },
                )
            }

            // Before lookups arrive, timeline card shows raw IDs (never spoofed names).
            assertEquals("host-remote", latestModel!!.visibleGrants[0].detail)
            assertEquals("srv-1", latestModel!!.visibleGrants[1].title)
            assertEquals("srv-2", latestModel!!.visibleGrants[2].title)
            assertEquals(1, sshCalls)

            // Reconnect triggers retry of failed SSH lookup while targets lookup is still in flight.
            isOnline = false
            recompose()
            isOnline = true
            recompose()
            assertEquals(2, sshCalls, "failed SSH refresh on timeline card must retry after reconnect")

            // Targets finishes first and recomposes the timeline row without cancelling in-flight SSH.
            targetsGate.complete(Unit)
            recompose()
            assertEquals("远端构建机", latestModel!!.visibleGrants[0].detail)
            assertFalse(sshCancelled, "targets recomposition must not cancel in-flight SSH refresh on timeline card")

            // SSH finishes and recomposes both duplicate SSH rows with user@host suffixes.
            sshGate.complete(Unit)
            recompose()
            assertEquals("生产库 (ops@10.0.1.10)", latestModel!!.visibleGrants[1].title)
            assertEquals("生产库 (root@10.0.2.20:2222)", latestModel!!.visibleGrants[2].title)
            assertFalse(latestModel!!.missingLookup.any)
        }
}
