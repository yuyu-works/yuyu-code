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
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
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
}
