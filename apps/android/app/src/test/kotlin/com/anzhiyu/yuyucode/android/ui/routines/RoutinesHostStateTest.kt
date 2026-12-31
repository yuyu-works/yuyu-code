package com.anzhiyu.yuyucode.android.ui.routines

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.snapshots.SnapshotStateMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.ExperimentalForInheritanceCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineAgentSelection
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.RoutineOption
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule

@OptIn(ExperimentalCoroutinesApi::class)
class RoutinesHostStateTest {

    @Test
    fun routineExplainsUnavailableAgentsOnlyForAnOnlinePopulatedList() = runTest {
        val online = hostState("a", "A", HostLinkVisual.Online)
        val missing = AgentStatus("codex", "Codex", "not-installed")
        val unavailable = online.copy(agents = listOf(missing))
        var host by mutableStateOf(online)
        var following by mutableStateOf(false)
        var selection by mutableStateOf(RoutineAgentSelection(missing.id, emptyList()))
        var picker: RoutineAgentState? = null

        withComposition(content = {
            picker = reconcileRoutineAgent(host, selection, following) { selection = it }
        }) { driver ->
            assertEquals(RoutineAgentState(ready = false, showUnavailable = false), picker)
            host = unavailable
            driver.settleFrames()
            assertEquals(RoutineAgentState(ready = false, showUnavailable = true), picker)
            following = true
            driver.settleFrames()
            assertEquals(RoutineAgentState(ready = true, showUnavailable = false), picker)
            following = false
            host = unavailable.copy(linkVisual = HostLinkVisual.Offline)
            driver.settleFrames()
            assertEquals(RoutineAgentState(ready = false, showUnavailable = false), picker)
            host = online.copy(agents = listOf(missing, AgentStatus("claude-code", "Claude Code", "ready")))
            driver.settleFrames()
            assertEquals(RoutineAgentState(ready = true, showUnavailable = false), picker)
        }
    }

    @Test
    fun routineCopyTracksAgentIdsWhenMenuSizeStaysTheSame() = runTest {
        val codex = AgentStatus("codex", "Codex", "ready")
        val claude = AgentStatus("claude-code", "Claude Code", "ready")
        val options = listOf(RoutineOption("model", ConfigValue.Text("gpt-5")))
        var selection by mutableStateOf(RoutineAgentSelection(codex.id, options))
        var host by mutableStateOf(hostState("a", "A", HostLinkVisual.Online).copy(agents = listOf(codex)))
        var following by mutableStateOf(false)
        var ready = false

        withComposition(content = {
            ready = reconcileRoutineAgent(host, selection, following) { selection = it }.ready
        }) { driver ->
            assertTrue(ready)
            assertEquals(options, selection.options)
            host = hostState("b", "B", HostLinkVisual.Online)
            driver.settleFrames()
            assertFalse(ready)
            assertEquals(codex.id, selection.agentId)
            assertTrue(selection.options.isEmpty())

            host = host.copy(agents = listOf(claude, codex))
            driver.settleFrames()
            assertTrue(ready)
            assertEquals(codex.id, selection.agentId)
            selection = selection.copy(options = options)
            host = host.copy(agents = listOf(claude, codex.copy(id = "codex~2")))
            driver.settleFrames()
            assertTrue(ready)
            assertEquals(claude.id, selection.agentId)
            assertTrue(selection.options.isEmpty())

            host = host.copy(agents = listOf(claude.copy(hidden = true), codex.copy(hidden = true)))
            driver.settleFrames()
            assertFalse(ready)

            following = true
            host = host.copy(agents = emptyList())
            driver.settleFrames()
            assertTrue(ready)
            host = host.copy(agents = listOf(codex))
            driver.settleFrames()
            assertEquals(claude.id, selection.agentId)
            following = false
            driver.settleFrames()
            assertTrue(ready)
            assertEquals(codex.id, selection.agentId)
        }
    }

    @Test
    fun routineCopyRestoresTheOriginalProjectUnlessTheUserPickedOneOrNone() = runTest {
        val original = Project("/work/original", "Original")
        val shared = Project("/work/shared", "Shared")
        val source = hostState("a", "A", HostLinkVisual.Online).copy(projects = listOf(original, shared))
        val other = hostState("b", "B", HostLinkVisual.Online).copy(projects = listOf(shared))
        var host by mutableStateOf(source)
        var path: String? = null
        lateinit var select: (String?) -> Unit
        withComposition(content = {
            val (current, pick) = rememberRoutineProject(host, source.id, original.path)
            path = current
            select = pick
        }) { driver ->
            assertEquals(original.path, path)
            host = other
            driver.settleFrames()
            assertNull(path)
            host = source
            driver.settleFrames()
            assertEquals(original.path, path)

            host = source.copy(projects = emptyList())
            driver.settleFrames()
            assertNull(path)
            host = source
            driver.settleFrames()
            assertEquals(original.path, path)

            for (choice in listOf(null, shared.path)) {
                host = other
                driver.settleFrames()
                select(choice)
                driver.settleFrames()
                assertEquals(choice, path)
                host = source.copy(projects = emptyList())
                driver.settleFrames()
                assertNull(path)
                host = source
                driver.settleFrames()
                assertEquals(choice, path)
            }
        }
    }

    @Test
    fun routineCopyRestoresOriginalAgentModelAndEffortOnReturn() = runTest {
        val codex = AgentStatus("codex", "Codex", "ready")
        val claude = AgentStatus("claude-code", "Claude Code", "ready")
        val source = hostState("a", "A", HostLinkVisual.Online).copy(agents = listOf(claude, codex))
        val other = hostState("b", "B", HostLinkVisual.Online).copy(agents = listOf(claude))
        val original = RoutineAgentSelection(codex.id, listOf(
            RoutineOption("model", ConfigValue.Text("gpt-5")),
            RoutineOption("reasoning_effort", ConfigValue.Text("high")),
        ))
        var host by mutableStateOf(source)
        var selection by mutableStateOf(original)
        var ready = false
        withComposition(content = {
            ready = reconcileRoutineAgent(host, selection, false, source.id, original) { selection = it }.ready
        }) { driver ->
            host = other
            driver.settleFrames()
            assertEquals(RoutineAgentSelection(claude.id, emptyList()), selection)
            host = source
            driver.settleFrames()
            assertTrue(ready)
            assertEquals(original, selection)

            host = other.copy(agents = listOf(codex))
            driver.settleFrames()
            assertEquals(RoutineAgentSelection(codex.id, emptyList()), selection)
            host = source.copy(agents = listOf(claude))
            driver.settleFrames()
            assertTrue(ready)
            assertEquals(RoutineAgentSelection(claude.id, emptyList()), selection)
        }
    }

    @Test
    fun routineCopyKeepsAnExplicitAgentOnReturn() = runTest {
        val codex = AgentStatus("codex", "Codex", "ready")
        val claude = AgentStatus("claude-code", "Claude Code", "ready")
        val source = hostState("a", "A", HostLinkVisual.Online).copy(agents = listOf(codex, claude))
        val original = RoutineAgentSelection(codex.id, listOf(RoutineOption("model", ConfigValue.Text("gpt-5"))))
        var host by mutableStateOf(source)
        var selection by mutableStateOf(original)
        withComposition(content = {
            reconcileRoutineAgent(host, selection, false, source.id, original) { selection = it }
        }) { driver ->
            host = source.copy(id = "b")
            driver.settleFrames()
            selection = selection.onPickerResult(claude.id, followingBot = false)
            driver.settleFrames()
            host = source
            driver.settleFrames()
            assertEquals(RoutineAgentSelection(claude.id, emptyList(), agentChanged = true), selection)
        }
    }

    @Test
    fun onlySyncedSourceCanConfirmBotDeletion() {
        val host = hostState("h1", "Office", HostLinkVisual.Online)
        assertFalse(host.routineBotGone("h1", "bot-1"))
        val synced = host.copy(hasSyncedBots = true)
        assertTrue(synced.routineBotGone("h1", "bot-1"))
        assertFalse(synced.routineBotGone("h2", "bot-1"))
        assertFalse(synced.routineBotGone("h1", null))
        val paused = BotView("bot-1", "Daily", paused = true)
        assertFalse(synced.copy(bots = listOf(paused)).routineBotGone("h1", paused.id))
    }

    private class NoOpApplier : AbstractApplier<Unit>(Unit) {
        override fun insertTopDown(index: Int, instance: Unit) = Unit
        override fun insertBottomUp(index: Int, instance: Unit) = Unit
        override fun remove(index: Int, count: Int) = Unit
        override fun move(from: Int, to: Int, count: Int) = Unit
        override fun onClear() = Unit
    }

    private class TrackingHost(
        val id: String,
        initialState: HostUiState,
    ) {
        private val mutable = MutableStateFlow(initialState)
        var collectStarts: Int = 0
            private set
        var activeCollectors: Int = 0
            private set

        @OptIn(ExperimentalForInheritanceCoroutinesApi::class)
        val state: StateFlow<HostUiState> = object : StateFlow<HostUiState> {
            override val replayCache: List<HostUiState> get() = mutable.replayCache
            override val value: HostUiState get() = mutable.value
            override suspend fun collect(collector: FlowCollector<HostUiState>): Nothing {
                collectStarts++
                activeCollectors++
                try {
                    mutable.collect(collector)
                } finally {
                    activeCollectors--
                }
            }
        }

        fun emit(newState: HostUiState) {
            mutable.value = newState
        }
    }

    private fun hostState(
        id: String,
        name: String,
        linkVisual: HostLinkVisual,
    ): HostUiState = HostUiState(
        id = id,
        name = name,
        linkVisual = linkVisual,
    )

    private fun sampleRoutine(
        id: String,
        name: String = "Routine $id",
    ): Routine = Routine(
        id = id,
        name = name,
        prompt = "Run scheduled check",
        agentId = "claude-code",
        trigger = RoutineTrigger(schedule = Schedule.STANDARD),
        enabled = true,
    )

    private class CompositionDriver(
        val pumpFrame: () -> Unit,
        val settleFrames: () -> Unit,
    )

    private suspend fun TestScope.withComposition(
        content: @Composable () -> Unit,
        block: suspend (CompositionDriver) -> Unit,
    ) {
        val frameClock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + frameClock)
        val recomposeJob = launch(frameClock, start = CoroutineStart.UNDISPATCHED) {
            recomposer.runRecomposeAndApplyChanges()
        }
        val composition = Composition(NoOpApplier(), recomposer)
        var frameNanos = 0L
        val pumpFrame: () -> Unit = {
            testScheduler.runCurrent()
            Snapshot.sendApplyNotifications()
            testScheduler.runCurrent()
            frameNanos += 16_000_000L
            frameClock.sendFrame(frameNanos)
            testScheduler.runCurrent()
        }
        val settleFrames: () -> Unit = {
            repeat(10) {
                testScheduler.runCurrent()
                Snapshot.sendApplyNotifications()
                testScheduler.runCurrent()
                if (!recomposer.hasPendingWork) return@repeat
                frameNanos += 16_000_000L
                frameClock.sendFrame(frameNanos)
                testScheduler.runCurrent()
            }
        }
        try {
            composition.setContent(content)
            settleFrames()
            block(CompositionDriver(pumpFrame = pumpFrame, settleFrames = settleFrames))
        } finally {
            composition.dispose()
            recomposer.cancel()
            recomposeJob.cancelAndJoin()
        }
    }

    @Test
    fun `host coming online under all-computers filter automatically loads routines and enables create`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Offline))
        val gate = CompletableDeferred<RoutineList>()
        val fetchedHosts = mutableListOf<String>()
        var latestState: RoutinesHostLoadState<TrackingHost>? = null
        var latestSnapshots: SnapshotStateMap<String, HostRoutinesSnapshot>? = null

        withComposition(
            content = {
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                latestSnapshots = snapshots
                latestState = rememberRoutinesHostLoadState(
                    targetHosts = listOf(hostA),
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { host ->
                        fetchedHosts += host.id
                        gate.await()
                    },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
            },
        ) { driver ->
            val initial = checkNotNull(latestState)
            assertEquals("a:false", initial.summary.onlineKey)
            assertFalse(initial.summary.anyOnline)
            assertFalse(initial.summary.anyLoadingInitial)
            assertEquals(0, initial.summary.totalRoutines)
            assertFalse(initial.refreshing)
            assertEquals(emptyList<String>(), fetchedHosts)

            // Connecting is not yet online: no RPC dispatched, create remains disabled.
            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Connecting))
            driver.settleFrames()
            val connecting = checkNotNull(latestState)
            assertEquals("a:false", connecting.summary.onlineKey)
            assertFalse(connecting.summary.anyOnline)
            assertFalse(connecting.summary.anyLoadingInitial)
            assertEquals(emptyList<String>(), fetchedHosts)

            // Transitioning to Online immediately enables create and marks initial loading on the very first frame.
            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Online))
            driver.pumpFrame()
            val firstOnlineFrame = checkNotNull(latestState)
            assertEquals("a:true", firstOnlineFrame.summary.onlineKey)
            assertTrue(firstOnlineFrame.summary.anyOnline)
            assertTrue(firstOnlineFrame.summary.anyLoadingInitial)
            assertEquals(listOf("a"), fetchedHosts)

            // Next frame reflects refreshing=true while the RPC is still in flight.
            driver.settleFrames()
            val onlineLoading = checkNotNull(latestState)
            assertTrue(onlineLoading.refreshing)
            assertTrue(onlineLoading.summary.anyLoadingInitial)

            // Complete RPC with one routine: skeleton clears and routine count updates.
            gate.complete(RoutineList(routines = listOf(sampleRoutine("rt-1"))))
            driver.settleFrames()
            val loaded = checkNotNull(latestState)
            assertEquals("a:true", loaded.summary.onlineKey)
            assertTrue(loaded.summary.anyOnline)
            assertFalse(loaded.summary.anyLoadingInitial)
            assertFalse(loaded.refreshing)
            assertEquals(1, loaded.summary.totalRoutines)
            val snap = checkNotNull(latestSnapshots?.get("a"))
            assertTrue(snap.loaded)
            assertFalse(snap.loading)
            assertNull(snap.error)
            assertEquals(listOf("rt-1"), snap.list.routines.map { it.id })
        }
    }

    @Test
    fun `host coming online with empty routines enables create without staying in initial loading`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Offline))
        val fetchedHosts = mutableListOf<String>()
        var latestState: RoutinesHostLoadState<TrackingHost>? = null
        var latestSnapshots: SnapshotStateMap<String, HostRoutinesSnapshot>? = null

        withComposition(
            content = {
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                latestSnapshots = snapshots
                latestState = rememberRoutinesHostLoadState(
                    targetHosts = listOf(hostA),
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { host ->
                        fetchedHosts += host.id
                        RoutineList(routines = emptyList())
                    },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
            },
        ) { driver ->
            assertFalse(checkNotNull(latestState).summary.anyOnline)
            assertEquals(emptyList<String>(), fetchedHosts)

            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Online))
            driver.settleFrames()

            val loaded = checkNotNull(latestState)
            assertEquals(listOf("a"), fetchedHosts)
            assertTrue(loaded.summary.anyOnline)
            assertFalse(loaded.summary.anyLoadingInitial)
            assertFalse(loaded.refreshing)
            assertEquals(0, loaded.summary.totalRoutines)
            assertTrue(checkNotNull(latestSnapshots?.get("a")).loaded)
        }
    }

    @Test
    fun `all-computers multi-host mode reloads as each host comes online and ignores unrelated state updates`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Offline))
        val hostB = TrackingHost("b", hostState("b", "Mac B", HostLinkVisual.Offline))
        val fetchedHosts = mutableListOf<String>()
        var latestState: RoutinesHostLoadState<TrackingHost>? = null

        withComposition(
            content = {
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                latestState = rememberRoutinesHostLoadState(
                    targetHosts = listOf(hostA, hostB),
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { host ->
                        fetchedHosts += host.id
                        RoutineList(routines = listOf(sampleRoutine("rt-${host.id}")))
                    },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
            },
        ) { driver ->
            assertEquals("a:false,b:false", checkNotNull(latestState).summary.onlineKey)
            assertFalse(checkNotNull(latestState).summary.anyOnline)
            assertEquals(emptyList<String>(), fetchedHosts)

            // Host B comes online first: only B is fetched and totalRoutines becomes 1.
            hostB.emit(hostState("b", "Mac B", HostLinkVisual.Online))
            driver.settleFrames()
            val afterB = checkNotNull(latestState)
            assertEquals("a:false,b:true", afterB.summary.onlineKey)
            assertTrue(afterB.summary.anyOnline)
            assertFalse(afterB.summary.anyLoadingInitial)
            assertEquals(1, afterB.summary.totalRoutines)
            assertEquals(listOf("b"), fetchedHosts)

            // Host A comes online later: onlineKey changes and both online hosts load.
            fetchedHosts.clear()
            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Online))
            driver.settleFrames()
            val afterA = checkNotNull(latestState)
            assertEquals("a:true,b:true", afterA.summary.onlineKey)
            assertTrue(afterA.summary.anyOnline)
            assertFalse(afterA.summary.anyLoadingInitial)
            assertEquals(2, afterA.summary.totalRoutines)
            assertEquals(setOf("a", "b"), fetchedHosts.toSet())

            // Unrelated HostUiState field change (name) updates UI snapshot without redundant RPC reload.
            fetchedHosts.clear()
            hostA.emit(hostState("a", "Mac A Renamed", HostLinkVisual.Online))
            driver.settleFrames()
            val afterRename = checkNotNull(latestState)
            assertEquals("Mac A Renamed", afterRename.targetHostStates.first { it.first.id == "a" }.second.name)
            assertEquals("a:true,b:true", afterRename.summary.onlineKey)
            assertEquals(emptyList<String>(), fetchedHosts)
        }
    }

    @Test
    fun `removing reordering and replacing hosts keeps keyed per-host subscriptions isolated`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Online))
        val hostB1 = TrackingHost("b", hostState("b", "Mac B", HostLinkVisual.Offline))
        val hostB2 = TrackingHost("b", hostState("b", "Mac B New", HostLinkVisual.Online))
        val hostC = TrackingHost("c", hostState("c", "Mac C", HostLinkVisual.Reconnecting))
        var hosts by mutableStateOf(listOf(hostA, hostB1))
        val observedFrames = mutableListOf<List<Pair<String, HostLinkVisual>>>()
        val fetchedInstances = mutableListOf<TrackingHost>()
        var latestState: RoutinesHostLoadState<TrackingHost>? = null

        withComposition(
            content = {
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                val loadState = rememberRoutinesHostLoadState(
                    targetHosts = hosts,
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { host ->
                        fetchedInstances += host
                        RoutineList(routines = listOf(sampleRoutine("rt-${host.id}")))
                    },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
                latestState = loadState
                observedFrames += loadState.targetHostStates.map { (host, st) -> host.id to st.linkVisual }
            },
        ) { driver ->
            assertEquals(listOf("a" to HostLinkVisual.Online, "b" to HostLinkVisual.Offline), observedFrames.last())
            assertEquals(1, hostA.collectStarts)
            assertEquals(1, hostB1.collectStarts)

            // Removing leading online hostA must never leak hostA's Online state onto hostB1.
            observedFrames.clear()
            hosts = listOf(hostB1)
            driver.settleFrames()

            assertTrue(observedFrames.isNotEmpty())
            for (frame in observedFrames) {
                assertEquals(listOf("b" to HostLinkVisual.Offline), frame)
            }
            assertEquals(0, hostA.activeCollectors)
            assertEquals(1, hostB1.collectStarts)
            assertEquals(1, hostB1.activeCollectors)
            assertFalse(checkNotNull(latestState).summary.anyOnline)

            // Prepending and reordering must not restart hostB1's collector.
            observedFrames.clear()
            hosts = listOf(hostC, hostB1)
            driver.settleFrames()
            for (frame in observedFrames) {
                assertEquals(listOf("c" to HostLinkVisual.Reconnecting, "b" to HostLinkVisual.Offline), frame)
            }
            assertEquals(1, hostB1.collectStarts)
            assertEquals(1, hostC.collectStarts)

            // Replacing hostB1 with a new instance sharing id "b" resets its slot and fetches from hostB2.
            observedFrames.clear()
            fetchedInstances.clear()
            hosts = listOf(hostC, hostB2)
            driver.settleFrames()
            assertTrue(observedFrames.isNotEmpty())
            for (frame in observedFrames) {
                assertEquals(listOf("c" to HostLinkVisual.Reconnecting, "b" to HostLinkVisual.Online), frame)
            }
            assertEquals(0, hostB1.activeCollectors)
            assertEquals(1, hostB2.collectStarts)
            assertEquals(1, hostB2.activeCollectors)
            assertEquals(listOf(hostB2), fetchedInstances)
            assertTrue(checkNotNull(latestState).summary.anyOnline)
        }
    }

    @Test
    fun `disconnect and reconnect toggles create enabled and reloads fresh routines`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Online))
        var serverRoutines = emptyList<Routine>()
        var latestState: RoutinesHostLoadState<TrackingHost>? = null

        withComposition(
            content = {
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                latestState = rememberRoutinesHostLoadState(
                    targetHosts = listOf(hostA),
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { RoutineList(routines = serverRoutines) },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
            },
        ) { driver ->
            assertTrue(checkNotNull(latestState).summary.anyOnline)
            assertEquals(0, checkNotNull(latestState).summary.totalRoutines)

            // Disconnect while routine is added remotely.
            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Reconnecting))
            driver.settleFrames()
            assertFalse(checkNotNull(latestState).summary.anyOnline)
            assertEquals("a:false", checkNotNull(latestState).summary.onlineKey)

            serverRoutines = listOf(sampleRoutine("rt-fresh"))

            // Reconnect automatically re-fetches and displays the new routine.
            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Online))
            driver.settleFrames()
            val reconnected = checkNotNull(latestState)
            assertTrue(reconnected.summary.anyOnline)
            assertEquals("a:true", reconnected.summary.onlineKey)
            assertEquals(1, reconnected.summary.totalRoutines)
        }
    }

    @Test
    fun `cancelling in-flight reload when another host comes online never records a cancellation error`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Online))
        val hostB = TrackingHost("b", hostState("b", "Mac B", HostLinkVisual.Offline))
        val firstGateA = CompletableDeferred<RoutineList>()
        var callsA = 0
        var latestState: RoutinesHostLoadState<TrackingHost>? = null
        var latestSnapshots: SnapshotStateMap<String, HostRoutinesSnapshot>? = null

        withComposition(
            content = {
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                latestSnapshots = snapshots
                latestState = rememberRoutinesHostLoadState(
                    targetHosts = listOf(hostA, hostB),
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { host ->
                        if (host.id == "a") {
                            callsA++
                            if (callsA == 1) {
                                firstGateA.await()
                            } else {
                                RoutineList(routines = listOf(sampleRoutine("rt-a")))
                            }
                        } else {
                            RoutineList(routines = listOf(sampleRoutine("rt-b")))
                        }
                    },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
            },
        ) { driver ->
            assertEquals(1, callsA)
            assertTrue(checkNotNull(latestState).refreshing)
            assertTrue(checkNotNull(latestState).summary.anyLoadingInitial)

            // Host B comes online while Host A's initial fetch is still suspended.
            hostB.emit(hostState("b", "Mac B", HostLinkVisual.Online))
            driver.settleFrames()

            val after = checkNotNull(latestState)
            assertEquals(2, callsA)
            assertFalse(after.refreshing)
            assertFalse(after.summary.anyLoadingInitial)
            assertEquals(2, after.summary.totalRoutines)
            assertNull(latestSnapshots?.get("a")?.error)
            assertNull(latestSnapshots?.get("b")?.error)
            assertTrue(checkNotNull(latestSnapshots?.get("a")).loaded)
            assertTrue(checkNotNull(latestSnapshots?.get("b")).loaded)
        }
    }

    @Test
    fun `single-host filter only subscribes to target host and ignores non-target host coming online`() = runTest {
        val hostA = TrackingHost("a", hostState("a", "Mac A", HostLinkVisual.Offline))
        val hostB = TrackingHost("b", hostState("b", "Mac B", HostLinkVisual.Offline))
        val allHosts = listOf(hostA, hostB)
        var effectiveHostId by mutableStateOf<String?>("b")
        val fetchedHosts = mutableListOf<String>()
        var latestState: RoutinesHostLoadState<TrackingHost>? = null

        withComposition(
            content = {
                val targetHosts = remember(allHosts, effectiveHostId) {
                    if (effectiveHostId == null) allHosts else allHosts.filter { it.id == effectiveHostId }
                }
                val snapshots = remember { mutableStateMapOf<String, HostRoutinesSnapshot>() }
                latestState = rememberRoutinesHostLoadState(
                    targetHosts = targetHosts,
                    hostIdOf = TrackingHost::id,
                    stateFlowOf = TrackingHost::state,
                    fetchRoutines = { host ->
                        fetchedHosts += host.id
                        RoutineList(routines = listOf(sampleRoutine("rt-${host.id}")))
                    },
                    snapshots = snapshots,
                    fallbackErrorMessage = { "Failed to load routines" },
                )
            },
        ) { driver ->
            assertEquals(0, hostA.activeCollectors)
            assertEquals(1, hostB.activeCollectors)
            assertFalse(checkNotNull(latestState).summary.anyOnline)

            // Non-target host A coming online must not enable create or trigger fetch.
            hostA.emit(hostState("a", "Mac A", HostLinkVisual.Online))
            driver.settleFrames()
            assertFalse(checkNotNull(latestState).summary.anyOnline)
            assertEquals(emptyList<String>(), fetchedHosts)

            // Target host B coming online immediately enables create and loads B's routines.
            hostB.emit(hostState("b", "Mac B", HostLinkVisual.Online))
            driver.settleFrames()
            val afterB = checkNotNull(latestState)
            assertTrue(afterB.summary.anyOnline)
            assertEquals(1, afterB.summary.totalRoutines)
            assertEquals(listOf("b"), fetchedHosts)
        }
    }
}
