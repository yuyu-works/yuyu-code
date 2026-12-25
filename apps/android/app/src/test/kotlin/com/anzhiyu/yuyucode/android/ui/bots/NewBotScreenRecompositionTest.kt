package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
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

            // Now B actually disappears while A is online -> must reselect A and announce it naming both.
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
}
