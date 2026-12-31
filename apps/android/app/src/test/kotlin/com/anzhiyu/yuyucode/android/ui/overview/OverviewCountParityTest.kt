package com.anzhiyu.yuyucode.android.ui.overview

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.SessionOutputsCache
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.PlanProgress
import com.anzhiyu.yuyucode.kit.model.PullRequestRef
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StillRunning
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.util.concurrent.atomic.AtomicInteger

class OverviewCountParityTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    private fun testHost(
        name: String,
        keyByte: Byte,
        channel: FixtureChannel = FixtureChannel(),
        nowMs: () -> Long = { BASE_NOW_MS },
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = name,
            publicKey = ByteArray(32) { keyByte },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
        nowMs = nowMs,
    )

    private fun hostState(
        host: HostModel,
        sessions: List<SessionSummary> = emptyList(),
        tasks: List<TaskSummary> = emptyList(),
        linkVisual: HostLinkVisual = HostLinkVisual.Online,
    ): HostUiState = HostUiState(
        id = host.id,
        name = host.knownHost.name,
        linkVisual = linkVisual,
        sessions = sessions,
        tasks = tasks,
        loaded = true,
    )

    private fun sessionSummary(
        id: String,
        updatedAt: Double,
        status: SessionStatus = SessionStatus.READY,
        endedReason: LastTurn.Reason? = LastTurn.Reason.END_TURN,
        pr: PullRequestRef? = null,
        plan: PlanProgress? = null,
        waiting: Boolean = false,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/work/app",
        title = "Session $id",
        status = if (waiting) SessionStatus.AWAITING_PERMISSION else status,
        permissionCount = if (waiting) 1 else 0,
        attention = if (waiting) SessionAttention.PERMISSION else SessionAttention.NONE,
        createdAt = updatedAt - 1_000.0,
        updatedAt = updatedAt,
        origin = SessionOrigin.USER,
        pr = pr,
        plan = plan,
        lastTurn = endedReason?.let { LastTurn(reason = it, endedAt = updatedAt) },
    )

    private fun taskSummary(
        id: String,
        status: TaskStatus,
        updatedAt: Double,
    ): TaskSummary = TaskSummary(
        id = id,
        projectPath = "/work/app",
        workflowId = "wf-1",
        workflowName = "Release",
        title = "Task $id",
        status = status,
        createdAt = updatedAt - 1_000.0,
        updatedAt = updatedAt,
    )

    private fun waitingEntry(
        entryId: String,
        host: HostModel,
        state: HostUiState,
        session: SessionSummary,
    ): WaitingRequestEntry = WaitingRequestEntry(
        id = entryId,
        needItem = NeedItem(
            host = host,
            hostState = state,
            node = null,
            kind = NeedItem.Kind.Session(session),
            parentTitle = null,
            askedAt = session.updatedAt,
        ),
        askedAt = session.updatedAt,
    )

    // ------------------------------------------------------------------------
    // Home readiness and Inbox counts
    // ------------------------------------------------------------------------

    @Test
    fun `a reply with background tasks left is neither running nor ready`() {
        val host = testHost(name = "Work", keyByte = 1)
        val replied = sessionSummary(id = "s", updatedAt = BASE_NOW_MS - 1_000.0)
            .copy(stillRunning = StillRunning(commands = 1, subagents = 1))
        val state = hostState(host, sessions = listOf(replied))
        val subagent = sessionSummary(id = "sub", updatedAt = BASE_NOW_MS.toDouble(), status = SessionStatus.RUNNING)
        val node = HomeNode(host = host, hostState = state, session = replied, subagents = listOf(subagent))
        assertFalse(node.running)
        assertTrue(node.waitsOnBackground)
        assertEquals(0, state.runningCount)
        assertEquals(OverviewBucket.Background, classifyOverviewBucket(node, null, BASE_NOW_MS))
        val jobs = buildOverviewLiveJobs(listOf(host to state), emptyMap())
        assertEquals(listOf(OverviewLiveJobState.Background), jobs.map { it.state })
        assertEquals(0, runningLiveJobs(jobs).size)

        val done = HomeNode(host = host, hostState = state, session = replied.copy(stillRunning = StillRunning()))
        assertFalse(done.waitsOnBackground)
        assertEquals(OverviewBucket.Ready, classifyOverviewBucket(done, null, BASE_NOW_MS))

        // Nothing changes for a computer that does not tell.
        val old = HomeNode(host = host, hostState = state, session = replied.copy(stillRunning = null))
        assertEquals(OverviewBucket.Ready, classifyOverviewBucket(old, null, BASE_NOW_MS))
    }

    @Test
    fun `Home counts an old session with cached artifacts as ready`() {
        val host = testHost("Workstation", 1)
        val recentSessions = (1..9).map { idx ->
            sessionSummary(
                id = "recent-$idx",
                updatedAt = (BASE_NOW_MS - idx * 60_000L).toDouble(),
                endedReason = LastTurn.Reason.END_TURN,
            )
        }
        val oldArtifactSession = sessionSummary(
            id = "old-artifact",
            updatedAt = (BASE_NOW_MS - OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS - 3_600_000L).toDouble(),
            endedReason = LastTurn.Reason.END_TURN,
            pr = null,
            plan = null,
        )
        val st = hostState(host, sessions = recentSessions + oldArtifactSession)
        val pairs = listOf(host to st)

        // Before SessionOutputs is loaded, only the 9 recent sessions are Ready.
        assertEquals(9, computeOverviewReadyCountForNodes(buildOverviewNodes(pairs), outputsByHost = emptyMap(), nowMs = BASE_NOW_MS))

        val outputs = SessionOutputs(
            artifacts = listOf(SessionOutputs.Artifact(id = "art-1", title = "Architecture report")),
        )
        val outputsByHost = mapOf(host.id to mapOf(oldArtifactSession.id to outputs))

        val homeReady = computeOverviewReadyCountForNodes(buildOverviewNodes(pairs), outputsByHost = outputsByHost, nowMs = BASE_NOW_MS)
        val overviewReady = buildOverviewNodes(pairs).count { node ->
            classifyOverviewBucket(node, sessionOutputsForNode(node, outputsByHost), BASE_NOW_MS) == OverviewBucket.Ready
        }
        assertEquals(10, homeReady)
        assertEquals(overviewReady, homeReady)

        host.stop()
    }

    @Test
    fun `the dock caps both waiting and unread labels at 99 plus`() {
        assertEquals("99", computeOverviewBadgeState(99, 104).label)
        assertEquals("99+", computeOverviewBadgeState(100, 0).label)
        assertEquals("99+", computeOverviewBadgeState(0, 100).label)
    }

    @Test
    fun `the host filter scopes both waiting entries and Home readiness`() {
        val hostA = testHost("MacBook", 5)
        val hostB = testHost("Desktop", 6)

        val readyA1 = sessionSummary("a-ready-1", (BASE_NOW_MS - 10_000L).toDouble())
        val readyA2 = sessionSummary("a-ready-2", (BASE_NOW_MS - 20_000L).toDouble())
        val waitingB = sessionSummary("b-wait-1", (BASE_NOW_MS - 5_000L).toDouble(), waiting = true)
        val readyB = sessionSummary("b-ready-1", (BASE_NOW_MS - 30_000L).toDouble())

        val stateA = hostState(hostA, sessions = listOf(readyA1, readyA2))
        val stateB = hostState(hostB, sessions = listOf(waitingB, readyB))
        val allHosts = listOf(hostA, hostB)
        val allWaiting = listOf(
            waitingEntry("req-b-1", hostB, stateB, waitingB),
            waitingEntry("req-b-1", hostB, stateB, waitingB), // duplicate id
        )

        // All computers: 1 unique waiting entry (from hostB) wins -> Waiting(1)
        val (allScoped, allFilter) = resolveScopedHosts(allHosts, hostFilter = null) { it.id }
        assertNull(allFilter)
        assertEquals(2, allScoped.size)
        val allScopedWaiting = scopeWaitingEntries(allWaiting, allFilter)
        assertEquals(1, allScopedWaiting.size)
        assertEquals(
            OverviewBadgeState(count = 1, tone = OverviewBadgeTone.Waiting),
            computeOverviewBadgeState(
                waitingRequestCount = allScopedWaiting.size,
                unreadThreadCount = 2,
            ),
        )

        // Home readiness and Inbox unread counts are independent.
        val (aScoped, aFilter) = resolveScopedHosts(allHosts, hostFilter = hostA.id) { it.id }
        assertEquals(hostA.id, aFilter)
        assertEquals(listOf(hostA), aScoped)
        val aScopedWaiting = scopeWaitingEntries(allWaiting, aFilter)
        assertEquals(0, aScopedWaiting.size)
        val aReady = computeOverviewReadyCountForNodes(buildOverviewNodes(listOf(hostA to stateA)), nowMs = BASE_NOW_MS)
        assertEquals(2, aReady)
        assertFalse(computeOverviewBadgeState(aScopedWaiting.size, unreadThreadCount = 0).visible)
        assertEquals(
            OverviewBadgeState(count = 3, tone = OverviewBadgeTone.Unread),
            computeOverviewBadgeState(aScopedWaiting.size, unreadThreadCount = 3),
        )
        // Stale hostFilter (removed host): both scopedHosts and scopedWaitingEntries fall back to all hosts.
        val (fallbackScoped, fallbackFilter) = resolveScopedHosts(allHosts, hostFilter = "removed-host") { it.id }
        assertNull(fallbackFilter)
        assertEquals(allHosts, fallbackScoped)
        assertEquals(1, scopeWaitingEntries(allWaiting, fallbackFilter).size)
        hostA.stop()
        hostB.stop()
    }

    // ------------------------------------------------------------------------
    // 3. 24-hour boundary timestamp & nextOverviewReadyExpiryMs
    // ------------------------------------------------------------------------

    @Test
    fun `24-hour recency boundary flips Ready to Stopped unless artifacts exist and reports exact expiry`() {
        val host = testHost("Linux", 7)
        val updatedAt = 1_000_000L
        val atExact24h = updatedAt + OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS
        val after24h = atExact24h + 1L

        val plainSession = sessionSummary("plain", updatedAt.toDouble(), endedReason = LastTurn.Reason.END_TURN)
        val artifactSession = sessionSummary("with-art", updatedAt.toDouble(), endedReason = LastTurn.Reason.END_TURN)
        val st = hostState(host, sessions = listOf(plainSession, artifactSession))
        val nodes = buildOverviewNodes(listOf(host to st))
        val outputsByHost = mapOf(
            host.id to mapOf(
                artifactSession.id to SessionOutputs(
                    artifacts = listOf(SessionOutputs.Artifact(id = "a1", title = "Slide deck")),
                ),
            ),
        )

        // At exact 24h boundary: both are Ready; only plainSession has an upcoming expiry at after24h.
        assertEquals(2, computeOverviewReadyCountForNodes(nodes, outputsByHost, nowMs = atExact24h))
        assertEquals(after24h, nextOverviewReadyExpiryMs(nodes, outputsByHost, nowMs = atExact24h))

        // 1ms past 24h: plainSession drops to Stopped, artifactSession stays Ready, no further expiry.
        assertEquals(1, computeOverviewReadyCountForNodes(nodes, outputsByHost, nowMs = after24h))
        assertNull(nextOverviewReadyExpiryMs(nodes, outputsByHost, nowMs = after24h))
        host.stop()
    }

    // ------------------------------------------------------------------------
    // 4. Deduplication by stableListKey (duplicate nodes vs same-raw-id session/task)
    // ------------------------------------------------------------------------

    @Test
    fun `computeOverviewReadyCountForNodes deduplicates duplicate stableListKey while preserving same-id session and task`() {
        val host = testHost("Host", 8)
        val sharedRawId = "shared-id-1"
        val readySession = sessionSummary(sharedRawId, (BASE_NOW_MS - 10_000L).toDouble())
        val doneTask = taskSummary(sharedRawId, TaskStatus.DONE, (BASE_NOW_MS - 5_000L).toDouble())
        val st = hostState(host, sessions = listOf(readySession), tasks = listOf(doneTask))

        val sessionNode = HomeNode(host = host, hostState = st, session = readySession)
        val taskNode = HomeNode(host = host, hostState = st, task = doneTask)

        // Duplicate sessionNode collapses to 1; taskNode with identical raw id remains distinct -> total 2.
        val duplicatedNodes = listOf(sessionNode, sessionNode, taskNode, taskNode)
        assertEquals(2, computeOverviewReadyCountForNodes(duplicatedNodes, nowMs = BASE_NOW_MS))
        host.stop()
    }

    // ------------------------------------------------------------------------
    // 5. SessionOutputsCache coalescing, stamp invalidation, and deletion pruning
    // ------------------------------------------------------------------------

    @Test
    fun `SessionOutputsCache coalesces concurrent fetches and discards stale writes after removal`() = runBlocking {
        var now = 10_000L
        val cache = SessionOutputsCache(nowMs = { now })
        val calls = AtomicInteger(0)
        val gate = CompletableDeferred<SessionOutputs>()

        // Launch two concurrent fetches for the same session -> only 1 loader invocation.
        val started1 = CompletableDeferred<Unit>()
        val d1 = async(start = CoroutineStart.UNDISPATCHED) {
            cache.fetchIfNeeded("s1", sessionUpdatedAt = 500.0) {
                calls.incrementAndGet()
                started1.complete(Unit)
                gate.await()
            }
        }
        started1.await()
        val d2 = async(start = CoroutineStart.UNDISPATCHED) {
            cache.fetchIfNeeded("s1", sessionUpdatedAt = 500.0) {
                calls.incrementAndGet()
                gate.await()
            }
        }
        val out1 = SessionOutputs(artifacts = listOf(SessionOutputs.Artifact("a1", "Report")))
        gate.complete(out1)
        val results = awaitAll(d1, d2)
        assertEquals(1, calls.get())
        assertEquals(listOf(out1, out1), results)
        assertEquals(out1, cache.outputs.value["s1"])

        // Same stamp within maxAgeMs skips reload; past maxAgeMs reloads.
        assertTrue(cache.isFresh("s1", sessionUpdatedAt = 500.0, maxAgeMs = 15_000L))
        now += 20_000L
        assertFalse(cache.isFresh("s1", sessionUpdatedAt = 500.0, maxAgeMs = 15_000L))

        // invalidateStamps keeps last known output visible while forcing next fetch to hit loader.
        cache.invalidateStamps()
        assertNotNull(cache.outputs.value["s1"])
        assertFalse(cache.isFresh("s1", sessionUpdatedAt = 500.0))

        // Removal while a fetch is in flight prevents stale resurrection.
        val started2 = CompletableDeferred<Unit>()
        val gate2 = CompletableDeferred<SessionOutputs>()
        val inFlight = async(start = CoroutineStart.UNDISPATCHED) {
            cache.fetchIfNeeded("s1", sessionUpdatedAt = 600.0) {
                started2.complete(Unit)
                gate2.await()
            }
        }
        started2.await()
        cache.remove("s1")
        assertNull(cache.outputs.value["s1"])
        gate2.complete(out1)
        inFlight.await()
        assertNull(cache.outputs.value["s1"])
    }

    private companion object {
        const val BASE_NOW_MS = 1_800_000_000_000L
    }
}
