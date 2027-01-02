package com.anzhiyu.yuyucode.android.ui.usage

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.ClockRequest
import com.anzhiyu.yuyucode.kit.model.DayUsage
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.UsagePageSnapshot
import com.anzhiyu.yuyucode.kit.model.ModelUsage
import com.anzhiyu.yuyucode.kit.model.ProjectUsage
import com.anzhiyu.yuyucode.kit.model.TokenParts
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import com.anzhiyu.yuyucode.kit.model.UsageLogStatus
import com.anzhiyu.yuyucode.kit.model.UsageMetric
import com.anzhiyu.yuyucode.kit.model.UsageRange
import com.anzhiyu.yuyucode.kit.model.UsageScope
import com.anzhiyu.yuyucode.kit.model.UsageStatus
import com.anzhiyu.yuyucode.kit.model.UsageSummary
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import java.time.LocalDate
import java.time.ZoneId
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class UsagePageCoordinatorTest {

    private val utcZone = ZoneId.of("UTC")
    private val calendar = UsageCalendar(zoneId = utcZone)
    private val todayMs = LocalDate.of(2026, 12, 17)
        .atStartOfDay(utcZone)
        .toInstant()
        .toEpochMilli()
        .toDouble()

    private fun summaryForRange(
        dayStarts: List<Double>,
        from: Double,
        to: Double,
        tokens: Long,
        modelName: String = "claude-opus-4-6",
        first: Double? = null,
    ): UsageSummary {
        val targetIndex = dayStarts.indexOfLast { it >= from && it < to }.coerceAtLeast(0)
        return UsageSummary(
            days = listOf(
                DayUsage(
                    day = targetIndex,
                    agentId = "claude-code",
                    parts = TokenParts(input = tokens, requests = 10L, turns = 2L, cost = 1.5),
                ),
            ),
            models = listOf(
                ModelUsage(
                    agentId = "claude-code",
                    model = modelName,
                    parts = TokenParts(input = tokens, requests = 10L, turns = 2L, cost = 1.5),
                ),
            ),
            projects = listOf(
                ProjectUsage(
                    agentId = "claude-code",
                    project = "/work/kettu",
                    parts = TokenParts(input = tokens, requests = 10L, turns = 2L, cost = 1.5),
                ),
            ),
            first = first ?: calendar.addDays(-120, todayMs),
            agents = listOf("claude-code"),
            pricesAsOf = "2026-12-01",
        )
    }

    private fun statusAt(syncedAtMs: Double): UsageStatus = UsageStatus(
        fromComputer = true,
        logs = listOf(UsageLogStatus(agentId = "claude-code", rows = 100L, syncedAt = syncedAtMs)),
    )

    private suspend fun awaitState(
        coordinator: UsagePageCoordinator,
        timeoutMs: Long = 2_000L,
        predicate: (UsagePageUiState) -> Boolean,
    ): UsagePageUiState = withTimeout(timeoutMs) {
        while (!predicate(coordinator.state.value)) {
            delay(5L)
        }
        coordinator.state.value
    }

    private class FakeUsageApi(
        private val onSummary: suspend (List<Double>, Double, Double, UsageScope, ClockRequest?) -> UsageSummary,
        private val onTotal: suspend (Double, Double) -> UsageTotal = { _, _ -> UsageTotal(total = 1_000L) },
        private val onStatus: suspend () -> UsageStatus = { UsageStatus(fromComputer = true) },
    ) : UsageHostApi {
        val summaryCalls = AtomicInteger(0)
        val totalCalls = AtomicInteger(0)
        val statusCalls = AtomicInteger(0)

        override suspend fun usageSummary(
            dayStarts: List<Double>,
            from: Double,
            to: Double,
            scope: UsageScope,
            clock: ClockRequest?,
        ): UsageSummary {
            summaryCalls.incrementAndGet()
            return onSummary(dayStarts, from, to, scope, clock)
        }

        override suspend fun usageTotal(from: Double, to: Double): UsageTotal {
            totalCalls.incrementAndGet()
            return onTotal(from, to)
        }

        override suspend fun usageStatus(): UsageStatus {
            statusCalls.incrementAndGet()
            return onStatus()
        }
    }

    @Test
    fun `switching time ranges updates snapshot and refreshes stale cached 30d snapshot`(): Unit = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        try {
            val cache = UsageSessionCacheStore()
            var generation30d = 1
            var syncedAt = 1_766_001_000_000.0
            val api = FakeUsageApi(
                onSummary = { starts, from, to, _, clock ->
                    val spanDays = calendar.days(from, to)
                    if (clock == null) {
                        // Hourly summary for Today.
                        UsageSummary(
                            days = listOf(DayUsage(day = 9, agentId = "claude-code", parts = TokenParts(input = 196_200_000L))),
                            agents = listOf("claude-code"),
                        )
                    } else {
                        val tokens = when (spanDays) {
                            1 -> 196_200_000L
                            7 -> 837_600_000L
                            30 -> if (generation30d == 1) 2_540_000_000L else 2_570_000_000L
                            90 -> 5_990_000_000L
                            else -> 9_000_000_000L
                        }
                        summaryForRange(starts, from, to, tokens)
                    }
                },
                onStatus = { statusAt(syncedAt) },
            )
            val host = UsageHostTarget(id = "host-win", isOnline = true, api = api)

            // Initial visit at 23:10 caches 30d (2.54B, Synced 23:10).
            val firstVisit = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)
            firstVisit.load(listOf(host), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
            val initial = awaitState(firstVisit) { !it.loading && it.pageSnapshot != null && it.statuses.isNotEmpty() }
            assertEquals(2_540_000_000L, calendar.figures(initial.pageSnapshot!!.dayTotals(null), initial.pageSnapshot!!.range).tokens)
            assertEquals(1_766_001_000_000.0, initial.statuses.single().syncedAt)
            firstVisit.cancel()

            // Re-entry 38 minutes later with fresh host data (2.57B, Synced 23:37) and range switches.
            generation30d = 2
            syncedAt = 1_766_002_620_000.0
            val revisit = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)
            revisit.load(listOf(host), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
            val refreshed30 = awaitState(revisit) {
                !it.loading &&
                    it.pageSnapshot != null &&
                    calendar.figures(it.pageSnapshot!!.dayTotals(null), it.pageSnapshot!!.range).tokens == 2_570_000_000L &&
                    it.statuses.firstOrNull()?.syncedAt == 1_766_002_620_000.0
            }
            assertNull(refreshed30.loadError)
            assertEquals(30, calendar.days(refreshed30.pageSnapshot!!.range.from, refreshed30.pageSnapshot!!.range.to))

            // Switch to 90d -> Today -> 7d.
            revisit.load(listOf(host), UsageRange.Days(90), UsageScope.COMPUTER, todayMs)
            val state90 = awaitState(revisit) { !it.loading && it.snapshotKey?.range == UsageRange.Days(90) }
            assertEquals(90, calendar.days(state90.pageSnapshot!!.range.from, state90.pageSnapshot!!.range.to))
            assertEquals(5_990_000_000L, calendar.figures(state90.pageSnapshot!!.dayTotals(null), state90.pageSnapshot!!.range).tokens)

            revisit.load(listOf(host), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
            val stateToday = awaitState(revisit) { !it.loading && it.snapshotKey?.range == UsageRange.Days(1) }
            assertEquals(1, calendar.days(stateToday.pageSnapshot!!.range.from, stateToday.pageSnapshot!!.range.to))
            assertEquals(196_200_000L, calendar.figures(stateToday.pageSnapshot!!.dayTotals(null), stateToday.pageSnapshot!!.range).tokens)
            assertNotNull(stateToday.pageSnapshot!!.hourly)

            revisit.load(listOf(host), UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
            val state7 = awaitState(revisit) { !it.loading && it.snapshotKey?.range == UsageRange.Days(7) }
            assertEquals(7, calendar.days(state7.pageSnapshot!!.range.from, state7.pageSnapshot!!.range.to))
            assertEquals(837_600_000L, calendar.figures(state7.pageSnapshot!!.dayTotals(null), state7.pageSnapshot!!.range).tokens)
            revisit.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `loading stays true while refreshing non-empty cached snapshot and while switching ranges`(): Unit = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        try {
            val cache = UsageSessionCacheStore()
            val gate = CompletableDeferred<Unit>()
            var blockSummary = false
            val api = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    if (blockSummary) gate.await()
                    summaryForRange(starts, from, to, tokens = 2_540_000_000L)
                },
            )
            val host = UsageHostTarget(id = "host-1", isOnline = true, api = api)
            val coordinator = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)

            // Seed 30d with non-zero tokens.
            coordinator.load(listOf(host), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
            awaitState(coordinator) { !it.loading && it.pageSnapshot != null }

            // Start a slow switch to 90d while prior 30d snapshot has > 0 tokens.
            blockSummary = true
            coordinator.load(listOf(host), UsageRange.Days(90), UsageScope.COMPUTER, todayMs)
            assertTrue(coordinator.state.value.loading)
            assertEquals(UsageRange.Days(30), coordinator.state.value.snapshotKey?.range)
            assertEquals(2_540_000_000L, coordinator.tokens())
            assertNull(coordinator.state.value.loadError)

            gate.complete(Unit)
            val settled = awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.Days(90) }
            assertFalse(settled.loading)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `slow or hung usage status and total never block pageSnapshot commitment`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cache = UsageSessionCacheStore()
            val statusGate = CompletableDeferred<UsageStatus>()
            val totalGate = CompletableDeferred<UsageTotal>()
            val api = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    val span = calendar.days(from, to)
                    summaryForRange(starts, from, to, tokens = span * 1_000_000L)
                },
                onTotal = { _, _ -> totalGate.await() },
                onStatus = { statusGate.await() },
            )
            val host = UsageHostTarget(id = "host-1", isOnline = true, api = api)
            val coordinator = UsagePageCoordinator(
                scope = scope,
                calendar = calendar,
                cache = cache,
                summaryTimeoutMs = 2_000L,
                auxiliaryTimeoutMs = 2_000L,
            )

            // Even while usage.status and usage.total are suspended, usage.summary commits immediately.
            coordinator.load(listOf(host), UsageRange.Days(90), UsageScope.COMPUTER, todayMs)
            val committed = awaitState(coordinator, timeoutMs = 500L) {
                !it.loading && it.snapshotKey?.range == UsageRange.Days(90)
            }
            assertNull(committed.loadError)
            assertEquals(90_000_000L, calendar.figures(committed.pageSnapshot!!.dayTotals(null), committed.pageSnapshot!!.range).tokens)
            assertTrue(committed.statuses.isEmpty())

            // Late usage.status & usage.total update state progressively without touching pageSnapshot.
            statusGate.complete(statusAt(1_766_002_620_000.0))
            totalGate.complete(UsageTotal(total = 42_000L))
            val updated = awaitState(coordinator, timeoutMs = 500L) {
                it.statuses.firstOrNull()?.syncedAt == 1_766_002_620_000.0 &&
                    it.todayByHost["host-1"]?.total?.total == 42_000L
            }
            assertEquals(90_000_000L, calendar.figures(updated.pageSnapshot!!.dayTotals(null), updated.pageSnapshot!!.range).tokens)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `hung usage summary times out clears stale previous-range snapshot and surfaces error`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cache = UsageSessionCacheStore()
            var hangNext = false
            val api = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    if (hangNext) {
                        CompletableDeferred<UsageSummary>().await()
                    } else {
                        summaryForRange(starts, from, to, tokens = 2_540_000_000L)
                    }
                },
            )
            val host = UsageHostTarget(id = "host-1", isOnline = true, api = api)
            val coordinator = UsagePageCoordinator(
                scope = scope,
                calendar = calendar,
                cache = cache,
                summaryTimeoutMs = 80L,
                auxiliaryTimeoutMs = 80L,
                timeoutErrorMessage = { "Usage request timed out" },
                fallbackErrorMessage = { "Could not load usage data" },
            )

            // Seed 30d snapshot first.
            coordinator.load(listOf(host), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
            val loaded30 = awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.Days(30) }
            assertNotNull(loaded30.pageSnapshot)

            // Switch to 90d while host hangs -> timeout must surface error and clear stale 30d snapshot.
            hangNext = true
            coordinator.load(listOf(host), UsageRange.Days(90), UsageScope.COMPUTER, todayMs)
            val timedOut = awaitState(coordinator, timeoutMs = 1_500L) { !it.loading }
            assertEquals("Usage request timed out", timedOut.loadError)
            assertNull(timedOut.pageSnapshot)
            assertNull(timedOut.snapshotKey)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `failed range switch clears mismatched snapshot while failed same-range refresh preserves matching cache`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cache = UsageSessionCacheStore()
            var failAll = false
            val api = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    if (failAll) throw HostRpcException("internal", "usage db busy")
                    summaryForRange(starts, from, to, tokens = 2_540_000_000L)
                },
            )
            val host = UsageHostTarget(id = "host-1", isOnline = true, api = api)
            val coordinator = UsagePageCoordinator(
                scope = scope,
                calendar = calendar,
                cache = cache,
                fallbackErrorMessage = { "Could not load usage data" },
            )

            // Load 30d successfully.
            coordinator.load(listOf(host), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
            awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.Days(30) }

            // Switch to Today and fail -> mismatched 30d snapshot must be cleared and error shown.
            failAll = true
            coordinator.load(listOf(host), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
            val failedToday = awaitState(coordinator) { !it.loading }
            assertEquals("usage db busy", failedToday.loadError)
            assertNull(failedToday.pageSnapshot)

            // Switch back to 30d (exact cache exists) and fail -> matching 30d snapshot stays alongside error.
            coordinator.load(listOf(host), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
            val failed30 = awaitState(coordinator) { !it.loading }
            assertEquals("usage db busy", failed30.loadError)
            assertNotNull(failed30.pageSnapshot)
            assertEquals(30, calendar.days(failed30.pageSnapshot!!.range.from, failed30.pageSnapshot!!.range.to))
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `rapid range switches cancel prior fetches promptly without swallowing cancellation and commit latest generation`(): Unit = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        try {
            val cache = UsageSessionCacheStore()
            val started90 = CompletableDeferred<Unit>()
            val cancelled90 = CompletableDeferred<Boolean>()
            val gate90 = CompletableDeferred<UsageSummary>()
            val gate7 = CompletableDeferred<UsageSummary>()
            val cancelledEvents = Collections.synchronizedList(mutableListOf<Int>())

            val api = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    val span = calendar.days(from, to)
                    when (span) {
                        90 -> {
                            started90.complete(Unit)
                            try {
                                gate90.await()
                            } catch (e: CancellationException) {
                                cancelledEvents.add(90)
                                cancelled90.complete(true)
                                throw e
                            }
                        }
                        7 -> gate7.await()
                        else -> summaryForRange(starts, from, to, tokens = span * 100L)
                    }
                },
            )
            val host = UsageHostTarget(id = "host-1", isOnline = true, api = api)
            val coordinator = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)

            // Start 90d and wait until its usage.summary RPC is in flight.
            coordinator.load(listOf(host), UsageRange.Days(90), UsageScope.COMPUTER, todayMs)
            withTimeout(1_000L) { started90.await() }
            val gen90 = coordinator.state.value.activeGeneration

            // Switch immediately to 7d -> 90d must be cancelled cleanly while loading stays true for 7d.
            coordinator.load(listOf(host), UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
            assertTrue(withTimeout(1_000L) { cancelled90.await() })
            assertTrue(coordinator.state.value.loading)
            assertTrue(coordinator.state.value.activeGeneration > gen90)

            // Even if 90d's deferred resolves late, 7d remains in control and commits cleanly.
            val span7 = calendar.range(UsageRange.Days(7), todayMs, null)
            val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
            gate90.complete(summaryForRange(starts, calendar.range(UsageRange.Days(90), todayMs, null).from, span7.to, tokens = 999L))
            gate7.complete(summaryForRange(starts, span7.from, span7.to, tokens = 777L))

            val finalState = awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.Days(7) }
            assertEquals(7, calendar.days(finalState.pageSnapshot!!.range.from, finalState.pageSnapshot!!.range.to))
            assertEquals(777L, calendar.figures(finalState.pageSnapshot!!.dayTotals(null), finalState.pageSnapshot!!.range).tokens)
            assertEquals(listOf(90), cancelledEvents)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `mixed online and offline hosts never widen Today to 7d and drop stale offline breakdowns`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cache = UsageSessionCacheStore()
            val yesterdayMs = calendar.addDays(-1, todayMs)
            val fullYesterday = calendar.heatmapRange(yesterdayMs)
            val startsYesterday = calendar.dayStarts(fullYesterday)
            val range30Yesterday = calendar.range(UsageRange.Days(30), yesterdayMs, null)
            val offlineSavedYesterday = com.anzhiyu.yuyucode.kit.model.UsagePageSnapshot(
                calendar = calendar,
                todayMs = yesterdayMs,
                starts = startsYesterday,
                range = range30Yesterday,
                summary = summaryForRange(startsYesterday, range30Yesterday.from, range30Yesterday.to, tokens = 5_000L, modelName = "stale-30d-model"),
            )
            cache.saveLivePage(
                hostId = "host-offline",
                scope = UsageScope.COMPUTER,
                range = UsageRange.Days(30),
                page = offlineSavedYesterday,
                status = statusAt(1_765_900_000_000.0),
                readAtMs = 1_765_900_000_000.0,
            )

            val onlineApi = FakeUsageApi(
                onSummary = { starts, from, to, _, clock ->
                    if (clock == null) {
                        UsageSummary(
                            days = listOf(DayUsage(day = 10, agentId = "codex", parts = TokenParts(input = 300L))),
                            agents = listOf("codex"),
                        )
                    } else {
                        summaryForRange(starts, from, to, tokens = 300L, modelName = "live-today-model")
                    }
                },
                onStatus = { statusAt(1_766_002_620_000.0) },
            )
            val hosts = listOf(
                UsageHostTarget(id = "host-online", isOnline = true, api = onlineApi),
                UsageHostTarget(id = "host-offline", isOnline = false, api = FakeUsageApi(onSummary = { _, _, _, _, _ -> error("offline") })),
            )

            val coordinator = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)

            // On Today, yesterday's offline cache is omitted so range stays 1d with online hourly bars preserved.
            coordinator.load(hosts, UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
            val todayState = awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.Days(1) }
            val todaySnap = todayState.pageSnapshot!!
            assertEquals(1, calendar.days(todaySnap.range.from, todaySnap.range.to))
            assertNotNull(todaySnap.hourly)
            assertEquals(listOf("live-today-model"), todaySnap.summary.models.map { it.model })

            // On 7d, offline cache from yesterday slices to exact 7d relative to todayMs (not 8d) and drops stale 30d models.
            coordinator.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
            val state7d = awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.Days(7) }
            val snap7d = state7d.pageSnapshot!!
            assertEquals(7, calendar.days(snap7d.range.from, snap7d.range.to))
            assertEquals(listOf("live-today-model"), snap7d.summary.models.map { it.model })
            val figs7d = calendar.figures(snap7d.dayTotals(null), snap7d.range, UsageMetric.TOKENS, UsageScope.COMPUTER)
            assertEquals(5_300L, figs7d.tokens)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `all offline hosts fall back Today to 7d and clear stale breakdowns`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cache = UsageSessionCacheStore()
            val full = calendar.heatmapRange(todayMs)
            val starts = calendar.dayStarts(full)
            val range30 = calendar.range(UsageRange.Days(30), todayMs, null)
            cache.saveLivePage(
                hostId = "host-1",
                scope = UsageScope.COMPUTER,
                range = UsageRange.Days(30),
                page = com.anzhiyu.yuyucode.kit.model.UsagePageSnapshot(
                    calendar = calendar,
                    todayMs = todayMs,
                    starts = starts,
                    range = range30,
                    summary = summaryForRange(starts, range30.from, range30.to, tokens = 12_000L),
                ),
                status = statusAt(1_766_001_000_000.0),
                readAtMs = 1_766_001_000_000.0,
            )

            val offlineHost = UsageHostTarget(
                id = "host-1",
                isOnline = false,
                api = FakeUsageApi(onSummary = { _, _, _, _, _ -> error("must not call offline") }),
            )
            val coordinator = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)
            coordinator.load(listOf(offlineHost), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)

            val st = coordinator.state.value
            assertFalse(st.loading)
            assertNull(st.loadError)
            assertEquals(UsageRange.Days(7), st.effectiveRangeOverride)
            assertNotNull(st.pageSnapshot)
            assertEquals(7, calendar.days(st.pageSnapshot!!.range.from, st.pageSnapshot!!.range.to))
            assertTrue(st.pageSnapshot!!.summary.models.isEmpty())
            assertTrue(st.pageSnapshot!!.summary.projects.isEmpty())
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `each computer contributes once as soon as its summary arrives`() = runTest {
        val slow = CompletableDeferred<Unit>()
        val fastApi = FakeUsageApi({ starts, from, to, _, _ -> summaryForRange(starts, from, to, 111) })
        val slowApi = FakeUsageApi({ starts, from, to, _, _ ->
            slow.await()
            summaryForRange(starts, from, to, 222)
        })
        val hosts = listOf(UsageHostTarget("slow", true, slowApi), UsageHostTarget("fast", true, fastApi))
        val page = UsagePageCoordinator(backgroundScope, calendar, UsageSessionCacheStore())
        fun tokens() = page.state.value.pageSnapshot?.run { calendar.figures(dayTotals(null), this.range).tokens }
        page.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(111L, tokens())
        assertTrue(page.state.value.loading)
        assertEquals(setOf("slow"), page.state.value.readingHosts)
        page.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(1, fastApi.summaryCalls.get())
        assertEquals(1, slowApi.summaryCalls.get())
        slow.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(333L, tokens())
        assertFalse(page.state.value.loading)
        page.cancel()
    }

    @Test
    fun `first live answer keeps pending previews until failure and preserves offline memory`() = runTest {
        val cache = UsageSessionCacheStore()
        val range = UsageRange.Days(7)
        val dayRange = calendar.range(range, todayMs, null)
        val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
        fun seed(id: String, tokens: Long) {
            val saved = UsagePageSnapshot(calendar, todayMs, starts, dayRange,
                summaryForRange(starts, dayRange.from, dayRange.to, tokens))
            cache.saveLivePage(id, UsageScope.COMPUTER, range, saved, null, todayMs)
            cache.saveTodayTotal(id, todayMs, UsageTotal(total = tokens))
        }
        seed("fast", 11)
        seed("slow", 22)
        seed("offline", 33)
        val first = CompletableDeferred<Unit>()
        val last = CompletableDeferred<Unit>()
        val fast = FakeUsageApi({ days, from, to, _, _ ->
            first.await()
            summaryForRange(days, from, to, 100)
        }, onTotal = { _, _ -> UsageTotal(total = 100) })
        val slow = FakeUsageApi({ _, _, _, _, _ ->
            last.await()
            throw HostRpcException("internal", "busy")
        }, onTotal = { _, _ -> UsageTotal(total = 200) })
        val hosts = listOf(UsageHostTarget("fast", true, fast), UsageHostTarget("slow", true, slow),
            UsageHostTarget("offline", false, slow))
        val page = UsagePageCoordinator(backgroundScope, calendar, cache)
        fun tokens() = page.state.value.pageSnapshot?.run { calendar.figures(dayTotals(null), this.range).tokens }
        page.load(hosts, range, UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(66L, tokens())
        assertEquals(22L, page.state.value.todayByHost["slow"]?.total?.total)
        first.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(155L, tokens())
        assertEquals(setOf("slow"), page.state.value.readingHosts)
        assertEquals(22L, page.state.value.todayByHost["slow"]?.total?.total)
        assertEquals(100L, page.state.value.todayByHost["fast"]?.total?.total)
        assertEquals(todayMs, page.state.value.cachedAt["slow"])
        last.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(133L, tokens())
        assertEquals(setOf("fast"), page.state.value.todayByHost.keys)
        assertEquals(mapOf("slow" to "busy"), page.state.value.hostErrors)
        assertEquals(22L, cache.todayKeptSnapshot()["slow"]?.total?.total)
        page.cancel()
    }

    private fun UsagePageCoordinator.tokens() =
        state.value.pageSnapshot?.run { calendar.figures(dayTotals(null), range).tokens }

    @Test
    fun `offline custom dates keep their own breakdowns after midnight only on the original calendar`() = runTest {
        val cache = UsageSessionCacheStore()
        val dates = UsageRange.Custom(calendar.addDays(-8, todayMs), calendar.addDays(-6, todayMs))
        val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
        fun save(range: UsageRange, tokens: Long, at: Double) {
            val span = calendar.range(range, todayMs, null)
            val summary = summaryForRange(starts, span.from, span.to, tokens)
            cache.saveLivePage("a", UsageScope.COMPUTER, range,
                UsagePageSnapshot(calendar, todayMs, starts, span, summary), null, at)
        }
        save(dates, 17L, todayMs + 1000)
        save(UsageRange.Days(30), 90L, todayMs + 2000)
        val offline = listOf(UsageHostTarget("a", false, FakeUsageApi({ _, _, _, _, _ -> error("offline") })))
        val tomorrow = calendar.addDays(1, todayMs)
        val page = UsagePageCoordinator(backgroundScope, calendar, cache)
        page.load(offline, dates, UsageScope.COMPUTER, tomorrow)
        assertEquals(17L, page.tokens())
        val state = page.state.value
        assertEquals(todayMs + 1000, state.cachedAt["a"])
        assertEquals(listOf("claude-opus-4-6"), state.pageSnapshot?.summary?.models?.map { it.model })
        assertEquals(listOf("/work/kettu"), state.pageSnapshot?.summary?.projects?.map { it.project })
        assertFalse(state.includesDisk)
        page.load(offline, dates, UsageScope.KETTU, tomorrow)
        assertNull(page.state.value.pageSnapshot)
        page.cancel()

        val moved = UsageCalendar(zoneId = ZoneId.of("Asia/Singapore"))
        val elsewhere = UsagePageCoordinator(backgroundScope, moved, cache)
        elsewhere.load(offline, dates, UsageScope.COMPUTER, moved.day(tomorrow))
        assertNull(elsewhere.state.value.pageSnapshot)
        elsewhere.cancel()
        val cleared = UsagePageCoordinator(backgroundScope, calendar, cache.withoutHost("a", null))
        cleared.load(offline, dates, UsageScope.COMPUTER, tomorrow)
        assertNull(cleared.state.value.pageSnapshot)
        cleared.cancel()
    }

    @Test
    fun `switching from seven to thirty days shows the previous week only until A answers`() = runTest {
        val week = UsageRange.Days(7)
        val month = UsageRange.Days(30)
        val cache = UsageSessionCacheStore()
        val page = UsagePageCoordinator(backgroundScope, calendar, cache)
        val a = CompletableDeferred<Long>()
        val b = CompletableDeferred<Long>()
        val hosts = listOf("a" to a, "b" to b).map { (id, next) ->
            UsageHostTarget(id, true, FakeUsageApi({ starts, from, to, _, _ ->
                val tokens = if (calendar.days(from, to) == 7) (if (id == "a") 32L else 8L) else next.await()
                summaryForRange(starts, from, to, tokens)
            }))
        }
        val key = UsageLoadKey(listOf("a", "b"), month, UsageScope.COMPUTER, todayMs)
        page.load(hosts, week, key.scope, todayMs)
        testScheduler.runCurrent()
        val previous = requireNotNull(page.state.value.pageSnapshot)
        assertEquals(40L, page.tokens())
        page.cancel() // The screen disposes the previous range's resume effect.
        page.load(hosts, month, key.scope, todayMs)
        testScheduler.runCurrent()
        val pending = page.state.value
        assertTrue(pending.loading)
        assertTrue(pending.pageSnapshot === previous)
        assertEquals(key.copy(range = week), pending.snapshotKey)
        assertFalse(pending.snapshotMatches(key))
        assertTrue(pending.canKeepPrevious(key, null))
        assertNull(cache.matchingPage("a", key))
        a.complete(120L)
        testScheduler.runCurrent()
        assertTrue(page.state.value.snapshotMatches(key))
        assertFalse(page.state.value.canKeepPrevious(key, null))
        assertEquals(120L, page.tokens())
        assertEquals(setOf("b"), page.state.value.readingHosts)
        b.complete(80L)
        testScheduler.runCurrent()
        assertEquals(200L, page.tokens())
        page.load(hosts, week, key.scope, todayMs)
        assertTrue(page.state.value.snapshotMatches(key.copy(range = week)))
        assertEquals(40L, page.tokens())
    }

    @Test
    fun `the old range disappears when both computers fail even if the first fails early`() = runTest {
        val page = UsagePageCoordinator(backgroundScope, calendar)
        val gates = listOf(CompletableDeferred<Unit>(), CompletableDeferred<Unit>())
        val hosts = gates.mapIndexed { index, gate ->
            UsageHostTarget("host-$index", true, FakeUsageApi({ starts, from, to, _, _ ->
                if (calendar.days(from, to) == 30) {
                    gate.await()
                    throw HostRpcException("internal", "busy")
                }
                summaryForRange(starts, from, to, 20)
            }))
        }
        page.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        page.load(hosts, UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
        gates[0].complete(Unit)
        testScheduler.runCurrent()
        assertEquals(40L, page.tokens())
        gates[1].complete(Unit)
        testScheduler.runCurrent()
        assertFalse(page.state.value.loading)
        assertNull(page.state.value.pageSnapshot)
        assertNull(page.state.value.snapshotKey)
        assertEquals("busy", page.state.value.loadError)
    }

    @Test
    fun `a source switch retains the previous scope but a new computer or day does not`() = runTest {
        val page = UsagePageCoordinator(backgroundScope, calendar)
        val week = UsageRange.Days(7)
        val a = UsageHostTarget("a", true, FakeUsageApi({ starts, from, to, _, _ ->
            summaryForRange(starts, from, to, 32)
        }))
        page.load(listOf(a), week, UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        page.load(listOf(a), week, UsageScope.KETTU, todayMs)
        assertEquals(32L, page.tokens())
        assertEquals(UsageScope.COMPUTER, page.state.value.snapshotKey?.scope)
        page.load(listOf(a.copy(id = "b")), week, UsageScope.COMPUTER, todayMs)
        assertNull(page.state.value.pageSnapshot)
        testScheduler.runCurrent()
        assertEquals(32L, page.tokens())
        page.load(listOf(a.copy(id = "b")), UsageRange.Days(30), UsageScope.COMPUTER, calendar.addDays(1, todayMs))
        assertNull(page.state.value.pageSnapshot)
    }

    @Test
    fun `manual refresh keeps both slots while pending and drops a failed peer also after reopening`() = runTest {
        val cache = UsageSessionCacheStore()
        val releaseA = CompletableDeferred<Unit>()
        val releaseB = CompletableDeferred<Unit>()
        var again = false
        val a = FakeUsageApi({ starts, from, to, _, _ ->
            if (again) releaseA.await()
            summaryForRange(starts, from, to, if (again) 120 else 100)
        }, onTotal = { _, _ -> UsageTotal(total = if (again) 120 else 100) })
        val b = FakeUsageApi({ starts, from, to, _, _ ->
            if (again) {
                releaseB.await()
                throw HostRpcException("internal", "busy")
            }
            summaryForRange(starts, from, to, 200)
        }, onTotal = { _, _ -> UsageTotal(total = 200) })
        val hosts = listOf(UsageHostTarget("a", true, a), UsageHostTarget("b", true, b))
        fun open() = UsagePageCoordinator(backgroundScope, calendar, cache, elapsedMs = { testScheduler.currentTime })
            .also { it.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs) }
        val page = open()
        testScheduler.runCurrent()
        assertEquals(300L, page.tokens())
        again = true
        page.syncNow("a") {}
        page.syncNow("b") {}
        testScheduler.runCurrent()
        assertEquals(300L, page.tokens())
        releaseA.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(320L, page.tokens())
        releaseB.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(120L, page.tokens())
        assertEquals(setOf("a"), page.state.value.todayByHost.keys)
        assertEquals("busy", page.state.value.hostErrors["b"])
        page.cancel()
        val reopened = open()
        testScheduler.runCurrent()
        assertEquals(120L, reopened.tokens())
        reopened.cancel()
    }

    @Test
    fun `tapping today mid read and automatic changes preserve all contributions until replacement`() = runTest {
        val hourly = CompletableDeferred<Unit>()
        val slow = CompletableDeferred<Unit>()
        val changed = CompletableDeferred<Unit>()
        var again = false
        val a = FakeUsageApi({ starts, from, to, _, clock ->
            if (clock == null) hourly.await()
            if (again) changed.await()
            summaryForRange(starts, from, to, if (again) 33 else 32)
        })
        val b = FakeUsageApi({ starts, from, to, _, _ ->
            slow.await()
            summaryForRange(starts, from, to, 8)
        })
        val hosts = listOf(UsageHostTarget("a", true, a), UsageHostTarget("b", true, b))
        val page = UsagePageCoordinator(backgroundScope, calendar, UsageSessionCacheStore(),
            elapsedMs = { testScheduler.currentTime })
        fun today() = page.load(hosts, UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        today()
        testScheduler.runCurrent()
        assertEquals(32L, page.tokens())
        today()
        testScheduler.runCurrent()
        hourly.complete(Unit)
        slow.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(40L, page.tokens())
        assertTrue(page.state.value.readingHosts.isEmpty())
        assertEquals(2, a.summaryCalls.get())
        again = true
        page.notifyHostEvent("usage.changed", "a")
        testScheduler.advanceTimeBy(15_000)
        testScheduler.runCurrent()
        assertEquals(40L, page.tokens())
        assertEquals(2, b.summaryCalls.get())
        changed.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(41L, page.tokens())
        page.cancel()
    }

    private inner class UsageDisk {
        val root = kotlin.io.path.createTempDirectory().toFile()
        val device = DeviceCache(root)
        val files = device.usageFiles("owner")
        val cache = UsageSessionCacheStore(files = files)
        val week = UsageRange.Days(7)
        val dispatcher = StandardTestDispatcher()
        val scope = CoroutineScope(SupervisorJob() + dispatcher)
        val page = UsagePageCoordinator(scope, calendar, cache, clockMs = { todayMs + 5000 })
        val idleApi = FakeUsageApi({ _, _, _, _, _ -> error("offline") })

        fun save(id: String, tokens: Long, range: UsageRange.Days = week) {
            val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
            val days = calendar.range(range, todayMs, null)
            files.save(id, UsagePageSnapshot(calendar, todayMs, starts, days,
                summaryForRange(starts, days.from, days.to, tokens)), todayMs + 1000)
        }

        suspend fun settle() {
            dispatcher.scheduler.runCurrent()
            // A read queued behind writes and restores is a barrier on the serial disk executor.
            files.load("barrier", calendar, todayMs, week)
            dispatcher.scheduler.runCurrent()
        }
    }

    private fun withUsageDisk(body: suspend UsageDisk.() -> Unit) = runBlocking {
        val disk = UsageDisk()
        try {
            disk.body()
        } finally {
            disk.scope.cancel()
            disk.dispatcher.scheduler.runCurrent()
            disk.device.close()
            disk.root.deleteRecursively()
        }
    }

    @Test
    fun `clearing records before a range switch cannot leave the previous page visible`() = withUsageDisk {
        val a = UsageHostTarget("a", true, FakeUsageApi({ starts, from, to, _, _ ->
            summaryForRange(starts, from, to, 32)
        }))
        page.load(listOf(a), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(32L, page.tokens())
        page.cancel()
        device.clearUsage("a")
        val cleared = cache.withoutHost("a", device.usageFiles("owner"))
        val next = UsagePageCoordinator(scope, calendar, cleared)
        next.load(listOf(a), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
        assertTrue(next.state.value.loading)
        assertNull(next.state.value.pageSnapshot)
        assertNull(next.state.value.snapshotKey)
        next.cancel()
    }

    @Test
    fun `a retained anonymous page disappears when an agent is selected`() = withUsageDisk {
        save("a", 32)
        val gate = CompletableDeferred<Unit>()
        val a = UsageHostTarget("a", true, FakeUsageApi({ starts, from, to, _, _ ->
            gate.await()
            summaryForRange(starts, from, to, 40)
        }))
        page.load(listOf(a), week, UsageScope.COMPUTER, todayMs)
        settle()
        page.load(listOf(a), UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(32L, page.tokens())
        assertTrue(page.state.value.includesDisk)
        page.selectAgent("claude-code")
        assertNull(page.state.value.pageSnapshot)
        assertTrue(page.state.value.loading)
    }

    @Test
    fun `going fully offline restores B from disk alongside A from memory`() = withUsageDisk {
        save("a", 30)
        save("b", 8)
        val gate = CompletableDeferred<Unit>()
        val api = FakeUsageApi({ starts, from, to, _, _ ->
            gate.await()
            summaryForRange(starts, from, to, 32)
        })
        val a = UsageHostTarget("a", true, api)
        val b = UsageHostTarget("b", false, idleApi)
        page.load(listOf(a, b), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(38L, page.tokens())
        gate.complete(Unit)
        settle()
        page.load(listOf(a.copy(isOnline = false), b), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(40L, page.tokens())
        assertEquals(todayMs + 1000, page.state.value.cachedAt["b"])
        cache.keptAgent = "claude-code"
        page.load(listOf(a.copy(isOnline = false), b), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(32L, page.tokens())
    }

    @Test
    fun `an offline disk preview leaves totals and details when the first live computer answers`() = withUsageDisk {
        save("b", 100)
        val gate = CompletableDeferred<Unit>()
        val a = UsageHostTarget("a", true, FakeUsageApi({ starts, from, to, _, _ ->
            gate.await()
            summaryForRange(starts, from, to, 10)
        }))
        val b = UsageHostTarget("b", false, idleApi)
        page.load(listOf(a, b), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(100L, page.tokens())
        gate.complete(Unit)
        settle()
        assertEquals(10L, page.tokens())
        val summary = requireNotNull(page.state.value.pageSnapshot).summary
        assertEquals(10L, summary.models.single().parts.total)
        assertEquals(10L, summary.projects.single().parts.total)
        assertNull(page.state.value.cachedAt["b"])
    }

    @Test
    fun `selecting a specific agent during a cold read cannot show an anonymous zero`() = withUsageDisk {
        save("a", 32)
        val gate = CompletableDeferred<Unit>()
        val a = UsageHostTarget("a", true, FakeUsageApi({ starts, from, to, _, _ ->
            gate.await()
            summaryForRange(starts, from, to, 33)
        }))
        page.load(listOf(a), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(32L, page.tokens())
        cache.keptAgent = "claude-code"
        page.load(listOf(a), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertNull(page.state.value.pageSnapshot)
        assertTrue(page.state.value.loading)
        gate.complete(Unit)
        settle()
        assertEquals(33L, page.tokens())
        page.load(listOf(a.copy(isOnline = false)), week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(33L, page.tokens())
    }

    @Test
    fun `cold previews require the same dates and never reinterpret a week as today`() = withUsageDisk {
        save("a", 32)
        assertNull(files.load("a", calendar, todayMs, UsageRange.Days(1)))
        assertNull(files.load("a", calendar, todayMs, UsageRange.Days(30)))
        assertNotNull(files.load("a", calendar, todayMs, week))
        val a = UsageHostTarget("a", false, idleApi)
        page.load(listOf(a), UsageRange.All, UsageScope.COMPUTER, todayMs)
        settle()
        assertNull(page.state.value.pageSnapshot)
        save("a", 9, UsageRange.Days(1))
        page.load(listOf(a), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(9L, page.tokens())
        assertEquals(UsageRange.Days(1), page.state.value.snapshotKey?.range)
        assertNull(page.state.value.pageSnapshot?.hourly)
        assertFalse(page.state.value.loadingHours)
        page.load(listOf(a), UsageRange.Days(1), UsageScope.COMPUTER, calendar.addDays(1, todayMs))
        settle()
        assertNull(page.state.value.pageSnapshot)
    }

    @Test
    fun `a cold offline agent filter hides an aggregate without per agent details`() = withUsageDisk {
        save("a", 32)
        val offline = listOf(UsageHostTarget("a", false, idleApi))
        page.load(offline, week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(32L, page.tokens())
        cache.keptAgent = "claude-code"
        page.load(offline, week, UsageScope.COMPUTER, todayMs)
        settle()
        assertNull(page.state.value.pageSnapshot)
        cache.keptAgent = null
        page.load(offline, week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(32L, page.tokens())
    }

    @Test
    fun `a saved All time range restores its oldest day beyond the heatmap`() = withUsageDisk {
        val first = calendar.addDays(-730, todayMs)
        val a = UsageHostTarget("a", true, FakeUsageApi({ starts, from, to, _, _ ->
            summaryForRange(starts, from, to, 10, first = first).let { summary ->
                summary.copy(days = summary.days + DayUsage(0, "claude-code", TokenParts(input = 20)))
            }
        }))
        page.load(listOf(a), UsageRange.All, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(30L, page.tokens())
        page.cancel()
        val cold = UsagePageCoordinator(scope, calendar, UsageSessionCacheStore(files = files))
        cold.load(listOf(a.copy(isOnline = false)), UsageRange.All, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(30L, cold.tokens())
        assertEquals(first, cold.state.value.pageSnapshot?.range?.from)
    }

    @Test
    fun `clearing A removes its memory and disk slots without losing B or reviving a late write`() = withUsageDisk {
        val hosts = listOf("a" to 32L, "b" to 8L).map { (id, tokens) ->
            UsageHostTarget(id, true, FakeUsageApi({ starts, from, to, _, _ ->
                summaryForRange(starts, from, to, tokens)
            }))
        }
        page.load(hosts, week, UsageScope.COMPUTER, todayMs)
        settle()
        assertEquals(40L, page.tokens())
        page.cancel()
        device.clearUsage("a")
        val fresh = device.usageFiles("owner")
        val remaining = cache.withoutHost("a", fresh)
        save("a", 32)
        val offline = hosts.map { it.copy(isOnline = false) }
        for (store in listOf(remaining, UsageSessionCacheStore(files = fresh))) {
            val reopened = UsagePageCoordinator(scope, calendar, store)
            reopened.load(offline, week, UsageScope.COMPUTER, todayMs)
            settle()
            assertEquals(8L, reopened.tokens())
            assertNull(reopened.state.value.cachedAt["a"])
            reopened.cancel()
        }
    }

    @Test
    fun `a cleared usage file left behind by storage cannot return on a later read`() = withUsageDisk {
        save("a", 32)
        settle()
        val saved = root.walkTopDown().single { it.isFile && it.name.startsWith("usage-") && it.name.endsWith(".json") }
        val staleBytes = saved.readBytes()
        device.clearUsage()
        settle()
        saved.parentFile?.mkdirs()
        saved.writeBytes(staleBytes)
        assertNull(device.usageFiles("owner").load("a", calendar, todayMs, week))
        val reopened = DeviceCache(root)
        try {
            assertNull(reopened.usageFiles("owner").load("a", calendar, todayMs, week))
        } finally {
            reopened.close()
        }
    }

    @Test
    fun `an empty summary needs an available database before replacing saved figures`() = runTest {
        val cache = UsageSessionCacheStore()
        val range = UsageRange.Days(7)
        val dayRange = calendar.range(range, todayMs, null)
        val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
        val saved = UsagePageSnapshot(calendar, todayMs, starts, dayRange,
            summaryForRange(starts, dayRange.from, dayRange.to, 88))
        cache.saveLivePage("a", UsageScope.COMPUTER, range, saved, null, todayMs)
        cache.saveTodayTotal("a", todayMs, UsageTotal(total = 88))
        var status = CompletableDeferred<UsageStatus>()
        val api = FakeUsageApi({ _, _, _, _, _ -> UsageSummary() },
            onTotal = { _, _ -> UsageTotal() }, onStatus = { status.await() })
        val page = UsagePageCoordinator(backgroundScope, calendar, cache, fallbackErrorMessage = { "unavailable" })
        val hosts = listOf(UsageHostTarget("a", true, api))
        page.load(hosts, range, UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(saved, page.state.value.pageSnapshot)
        status.complete(UsageStatus(unavailable = true))
        testScheduler.runCurrent()
        assertEquals(saved, page.state.value.pageSnapshot)
        assertEquals("unavailable", page.state.value.hostErrors["a"])
        assertEquals(88L, page.state.value.todayByHost["a"]?.total?.total)
        status = CompletableDeferred()
        page.load(hosts, range, UsageScope.COMPUTER, todayMs)
        status.completeExceptionally(HostRpcException("internal", "busy"))
        testScheduler.runCurrent()
        assertEquals(saved, page.state.value.pageSnapshot)
        assertEquals(88L, cache.todayKeptSnapshot()["a"]?.total?.total)
        status = CompletableDeferred(UsageStatus(unavailable = false))
        page.load(hosts, range, UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertTrue(requireNotNull(page.state.value.pageSnapshot).summary.days.isEmpty())
        assertEquals(0L, page.state.value.todayByHost["a"]?.total?.total)
        assertNull(page.state.value.loadError)
        page.cancel()
    }

    @Test
    fun `a slow failure keeps other computers and reports its own error`() = runTest {
        val slow = CompletableDeferred<Unit>()
        val good = FakeUsageApi({ starts, from, to, _, _ -> summaryForRange(starts, from, to, 30) })
        val bad = FakeUsageApi({ _, _, _, _, _ -> slow.await(); throw HostRpcException("internal", "busy") })
        val page = UsagePageCoordinator(backgroundScope, calendar, UsageSessionCacheStore())
        page.load(listOf(UsageHostTarget("a", true, good), UsageHostTarget("b", true, bad)),
            UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        val first = requireNotNull(page.state.value.pageSnapshot)
        slow.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(first, page.state.value.pageSnapshot)
        assertFalse(page.state.value.loading)
        assertEquals(mapOf("b" to "busy"), page.state.value.hostErrors)
        page.cancel()
    }

    @Test
    fun `changes follow the last event per host without starving a slow read or reloading its peers`() = runTest {
        val slow = CompletableDeferred<Unit>()
        val startsAt = mutableListOf<Long>()
        val a = FakeUsageApi({ starts, from, to, _, _ ->
            startsAt += testScheduler.currentTime
            if (startsAt.size == 2) slow.await()
            summaryForRange(starts, from, to, startsAt.size * 100L)
        })
        val b = FakeUsageApi({ starts, from, to, _, _ -> summaryForRange(starts, from, to, 10) })
        val hosts = listOf(UsageHostTarget("a", true, a), UsageHostTarget("b", true, b))
        val page = UsagePageCoordinator(
            backgroundScope, calendar, UsageSessionCacheStore(),
            elapsedMs = { testScheduler.currentTime }, summaryTimeoutMs = 60_000,
        )
        fun advance(ms: Long) {
            testScheduler.advanceTimeBy(ms)
            testScheduler.runCurrent()
        }
        page.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        advance(0)
        repeat(15) {
            page.notifyHostEvent("usage.changed", "a")
            advance(999)
        }
        assertEquals(listOf(0L), startsAt)
        advance(15)
        assertEquals(listOf(0L, 15_000L), startsAt)
        page.notifyHostEvent("usage.changed", "a")
        advance(17_000)
        assertEquals(2, startsAt.size)
        slow.complete(Unit)
        advance(0)
        assertEquals(listOf(0L, 15_000L, 32_000L), startsAt)
        assertEquals(1, b.summaryCalls.get())
        val merged = requireNotNull(page.state.value.pageSnapshot)
        assertEquals(310L, calendar.figures(merged.dayTotals(null), merged.range).tokens)
        page.notifyHostEvent("usage.changed", "a")
        page.cancel()
        page.notifyHostEvent("usage.changed", "a")
        advance(30_000)
        assertEquals(3, startsAt.size)
        page.load(hosts, UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        advance(0)
        assertEquals(4, startsAt.size)
        page.notifyHostEvent("usage.changed", "a")
        page.load(hosts, UsageRange.Days(30), UsageScope.COMPUTER, todayMs)
        advance(16_000)
        assertEquals(5, startsAt.size)
        assertEquals(3, b.summaryCalls.get())
        page.cancel()
    }

    @Test
    fun `today publishes its daily summary before a slow hourly chart and never labels yesterday as today`() = runTest {
        val hourly = CompletableDeferred<Unit>()
        val api = FakeUsageApi({ starts, from, to, _, clock ->
            if (clock == null) hourly.await()
            summaryForRange(starts, from, to, 7)
        })
        val page = UsagePageCoordinator(backgroundScope, calendar, UsageSessionCacheStore())
        val hosts = listOf(UsageHostTarget("a", true, api))
        page.load(hosts, UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        val first = requireNotNull(page.state.value.pageSnapshot)
        assertEquals(7L, calendar.figures(first.dayTotals(null), first.range).tokens)
        assertNull(first.hourly)
        assertTrue(page.state.value.loadingHours)
        hourly.complete(Unit)
        testScheduler.runCurrent()
        assertNotNull(page.state.value.pageSnapshot?.hourly)
        assertFalse(page.state.value.loadingHours)
        assertEquals(2, api.summaryCalls.get())
        page.load(hosts, UsageRange.Days(1), UsageScope.COMPUTER, calendar.addDays(1, todayMs))
        assertNull(page.state.value.pageSnapshot)
        page.cancel()
    }

    private fun computerAtHour(id: String, hour: Int, tokens: Long, waitForHours: suspend () -> Unit = {}) =
        UsageHostTarget(id, true, FakeUsageApi({ starts, from, to, _, clock ->
            if (clock != null) {
                summaryForRange(starts, from, to, tokens)
            } else {
                waitForHours()
                UsageSummary(days = listOf(DayUsage(hour, "claude-code", TokenParts(input = tokens))))
            }
        }))

    @Test
    fun `today keeps both daily totals while waiting for the second hourly reply`() = runTest {
        val second = CompletableDeferred<Unit>()
        val a = computerAtHour("a", 9, 500)
        val b = computerAtHour("b", 10, 200) { second.await() }
        val page = UsagePageCoordinator(backgroundScope, calendar)
        page.load(listOf(a, b), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(700L, page.tokens())
        assertNull(page.state.value.pageSnapshot?.hourly)
        assertTrue(page.state.value.loadingHours)

        second.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(700L, page.tokens())
        assertFalse(page.state.value.loadingHours)
        val hours = requireNotNull(page.state.value.pageSnapshot?.hourTotals(null))
        assertEquals(500L, hours[9].total)
        assertEquals(200L, hours[10].total)
        page.cancel()
    }

    @Test
    fun `one hourly timeout leaves the combined custom day on daily figures`() = runTest {
        val a = computerAtHour("a", 9, 500)
        val b = computerAtHour("b", 10, 200) { delay(1_000L) }
        val page = UsagePageCoordinator(backgroundScope, calendar, auxiliaryTimeoutMs = 100L)
        page.load(listOf(b, a), UsageRange.Custom(todayMs, todayMs), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(700L, page.tokens())
        assertTrue(page.state.value.loadingHours)
        testScheduler.advanceTimeBy(101L)
        assertEquals(700L, page.tokens())
        assertFalse(page.state.value.loadingHours)
        assertNull(page.state.value.pageSnapshot?.hourly)
        page.cancel()
    }

    @Test
    fun `an offline daily contribution prevents a partial hourly chart`() = runTest {
        val cache = UsageSessionCacheStore()
        val week = UsageRange.Days(7)
        val span = calendar.range(week, todayMs, null)
        val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
        val saved = UsagePageSnapshot(calendar, todayMs, starts, span, summaryForRange(starts, span.from, span.to, 200))
        cache.saveLivePage("b", UsageScope.COMPUTER, week, saved, null, todayMs)
        val a = computerAtHour("a", 9, 500)
        val b = UsageHostTarget("b", false, FakeUsageApi({ _, _, _, _, _ -> error("offline") }))
        val page = UsagePageCoordinator(backgroundScope, calendar, cache)
        page.load(listOf(a, b), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(700L, page.tokens())
        assertFalse(page.state.value.loadingHours)
        assertNull(page.state.value.pageSnapshot?.hourly)
        page.cancel()
    }

    @Test
    fun `today falls back to the daily chart when the hourly read times out`() = runTest {
        val api = FakeUsageApi({ starts, from, to, _, clock ->
            if (clock == null) delay(1_000L)
            summaryForRange(starts, from, to, 7)
        })
        val page = UsagePageCoordinator(backgroundScope, calendar, auxiliaryTimeoutMs = 100L)
        page.load(listOf(UsageHostTarget("a", true, api)), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertTrue(page.state.value.loadingHours)
        testScheduler.advanceTimeBy(101L)
        assertFalse(page.state.value.loadingHours)
        assertNull(page.state.value.pageSnapshot?.hourly)
        assertEquals(7L, page.tokens())
        page.cancel()
    }

    @Test
    fun `manual sync wakes a throttled host once and status events never request a summary`() = runTest {
        val api = FakeUsageApi({ starts, from, to, _, _ -> summaryForRange(starts, from, to, 1) })
        val page = UsagePageCoordinator(backgroundScope, calendar, UsageSessionCacheStore(),
            elapsedMs = { testScheduler.currentTime })
        page.load(listOf(UsageHostTarget("a", true, api)), UsageRange.Days(7), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        page.notifyHostEvent("usage.changed", "a")
        testScheduler.advanceTimeBy(1500L)
        page.syncNow("a") { page.notifyHostEvent("usage.changed", "a") }
        testScheduler.runCurrent()
        assertEquals(2, api.summaryCalls.get())
        page.notifyHostEvent("usage.status", "a", statusAt(todayMs))
        testScheduler.advanceTimeBy(30_000L)
        assertEquals(2, api.summaryCalls.get())
        assertEquals(todayMs, page.state.value.statuses.single().syncedAt)
        page.syncNow("a") {
            page.notifyHostEvent("usage.changed", "a")
            testScheduler.runCurrent()
            assertEquals(2, api.summaryCalls.get())
        }
        testScheduler.runCurrent()
        testScheduler.advanceTimeBy(30_000L)
        assertEquals(3, api.summaryCalls.get())
        page.cancel()
    }

    @Test
    fun `disk holds only current day anonymous figures and rejects stale writers after removal or sign out`() = runTest {
        val root = kotlin.io.path.createTempDirectory().toFile()
        val device = DeviceCache(root)
        try {
            val files = device.usageFiles("private-account")
            val id = "private-host"
            val starts = calendar.dayStarts(calendar.heatmapRange(todayMs))
            val range = UsageRange.Days(1)
            val day = calendar.range(range, todayMs, null)
            val page = UsagePageSnapshot(calendar, todayMs, starts, day,
                summaryForRange(starts, day.from, day.to, 900))
            files.save(id, page, todayMs + 1000)
            val (cached, at) = requireNotNull(files.load(id, calendar, todayMs, range))
            assertEquals(900L, calendar.figures(cached.dayTotals(null), day).tokens)
            assertEquals(todayMs + 1000, at)
            val dispatcher = StandardTestDispatcher()
            val scope = CoroutineScope(SupervisorJob() + dispatcher)
            try {
                val gate = CompletableDeferred<Unit>()
                val api = FakeUsageApi({ starts, from, to, _, _ ->
                    gate.await()
                    summaryForRange(starts, from, to, 1400)
                }, onTotal = { _, _ -> gate.await(); UsageTotal(total = 1400) })
                val live = UsagePageCoordinator(scope, calendar, UsageSessionCacheStore(files = files),
                    clockMs = { todayMs + 2000 })
                live.load(listOf(UsageHostTarget(id, true, api)), range, UsageScope.COMPUTER, todayMs)
                dispatcher.scheduler.runCurrent()
                // A read queued behind the restore acts as a barrier for the device cache executor.
                files.load(id, calendar, todayMs, range)
                dispatcher.scheduler.runCurrent()
                assertEquals(cached, live.state.value.pageSnapshot)
                assertEquals(at, live.state.value.cachedAt[id])
                assertEquals(900L, live.state.value.todayByHost[id]?.total?.total)
                gate.complete(Unit)
                dispatcher.scheduler.runCurrent()
                val current = requireNotNull(live.state.value.pageSnapshot)
                assertEquals(1400L, calendar.figures(current.dayTotals(null), day).tokens)
                assertTrue(live.state.value.cachedAt.isEmpty())
            } finally {
                scope.cancel()
            }
            assertNull(files.load(id, calendar, calendar.addDays(1, todayMs), range))
            assertNull(device.usageFiles("other").load(id, calendar, todayMs, range))
            val persisted = root.walkTopDown().single { it.isFile }
            val json = persisted.readText()
            for (secret in listOf(id, "private-account", "claude", "/work/", "pricesAsOf", "agentId", "status")) {
                assertFalse(secret in persisted.path || secret in json)
            }
            val version = Regex(""""version":[0-9]+""")
            persisted.writeText(json.replace(version, """"missing":0"""))
            assertNull(files.load(id, calendar, todayMs, range))
            persisted.writeText(json.replace(version, """"version":9999"""))
            assertNull(files.load(id, calendar, todayMs, range))
            persisted.writeText("{")
            assertNull(files.load(id, calendar, todayMs, range))
            device.remove(id)
            files.save(id, page, todayMs)
            val fresh = device.usageFiles("private-account")
            assertNull(fresh.load(id, calendar, todayMs, range))
            fresh.save(id, page, todayMs)
            device.clearUsage()
            fresh.save(id, page, todayMs)
            val signedOut = device.usageFiles("private-account")
            assertNull(signedOut.load(id, calendar, todayMs, range))
            signedOut.save(id, page, todayMs)
            device.removeAll()
            signedOut.save(id, page, todayMs)
            assertNull(device.usageFiles("private-account").load(id, calendar, todayMs, range))
        } finally {
            device.close()
            root.deleteRecursively()
        }
    }

    @Test
    fun `All time keeps B responsive when A retries before B finishes its first read`() = runTest {
        val firstB = CompletableDeferred<Unit>()
        val retryA = CompletableDeferred<Unit>()
        var failA = true
        var tokensB = 20L
        val a = FakeUsageApi({ starts, from, to, _, _ ->
            if (failA) error("offline")
            retryA.await()
            summaryForRange(starts, from, to, 10)
        })
        val b = FakeUsageApi({ starts, from, to, _, _ ->
            firstB.await()
            summaryForRange(starts, from, to, tokensB)
        })
        val page = UsagePageCoordinator(backgroundScope, calendar, eventCoalesceMs = 0L)
        val hosts = listOf(UsageHostTarget("a", true, a), UsageHostTarget("b", true, b))
        page.load(hosts, UsageRange.All, UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(setOf("b"), page.state.value.readingHosts)

        page.syncNow("a") { failA = false }
        testScheduler.runCurrent()
        firstB.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(setOf("a"), page.state.value.readingHosts)
        retryA.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(30L, page.tokens())

        page.syncNow("b") { tokensB = 21L }
        testScheduler.runCurrent()
        assertEquals(31L, page.tokens())
        tokensB = 22L
        page.notifyHostEvent("usage.changed", "b")
        testScheduler.runCurrent()
        assertEquals(32L, page.tokens())
        page.cancel()
    }

    @Test
    fun `All range two-pass expansion and catch-up preserve valid host snapshot when catch-up fails`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val cache = UsageSessionCacheStore()
            val earliestA = calendar.addDays(-180, todayMs)
            val earliestB = calendar.addDays(-20, todayMs)
            val hostBCalls = AtomicInteger(0)

            val apiA = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    summaryForRange(starts, from, to, tokens = 10_000L, first = earliestA)
                },
            )
            val apiB = FakeUsageApi(
                onSummary = { starts, from, to, _, _ ->
                    val n = hostBCalls.incrementAndGet()
                    // Pass 0 (initial) & Pass 1 (own 20d) succeed; catch-up pass (to 180d) fails.
                    if (n >= 3) throw HostRpcException("internal", "temporary catch-up failure")
                    summaryForRange(starts, from, to, tokens = 4_000L, first = earliestB)
                },
            )
            val hosts = listOf(
                UsageHostTarget(id = "host-a", isOnline = true, api = apiA),
                UsageHostTarget(id = "host-b", isOnline = true, api = apiB),
            )
            val coordinator = UsagePageCoordinator(scope = scope, calendar = calendar, cache = cache)
            coordinator.load(hosts, UsageRange.All, UsageScope.COMPUTER, todayMs)

            val settled = awaitState(coordinator) { !it.loading && it.snapshotKey?.range == UsageRange.All }
            assertNull(settled.loadError)
            val snap = settled.pageSnapshot!!
            assertEquals(earliestA, snap.range.from)
            assertEquals(14_000L, calendar.figures(snap.dayTotals(null), snap.range).tokens)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `HostClientUsageApi decodes real wire payloads and surfaces cancellation cleanly`(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val fakeChannel = object : HostChannel {
                override val events: Flow<HostEvent> = emptyFlow()

                override suspend fun request(method: String, params: JsonObject): JsonElement = when (method) {
                    "usage.summary" -> YuyuJson.parseToJsonElement(
                        """
                        {
                          "days": [{ "day": 0, "agentId": "claude-code", "input": 4200, "requests": 3 }],
                          "clock": [{ "hour": 8, "agentId": "claude-code", "input": 4200 }],
                          "models": [{ "agentId": "claude-code", "model": null, "input": 4200 }],
                          "projects": [{ "agentId": "claude-code", "project": "/work/repo", "input": 4200 }],
                          "agents": ["claude-code"],
                          "pricesAsOf": "2026-12-01"
                        }
                        """.trimIndent(),
                    )
                    "usage.total" -> YuyuJson.parseToJsonElement(
                        """{ "total": 4200, "byAgent": { "claude-code": 4200 }, "requests": 3, "turns": 1 }""",
                    )
                    "usage.status" -> YuyuJson.parseToJsonElement(
                        """{ "fromComputer": true, "logs": [{ "agentId": "claude-code", "rows": 3, "syncedAt": 1766002620000 }] }""",
                    )
                    else -> error("unexpected method $method")
                }
            }
            val host = UsageHostTarget(
                id = "wire-host",
                isOnline = true,
                api = HostClientUsageApi(HostClient(fakeChannel)),
            )
            val coordinator = UsagePageCoordinator(
                scope = scope,
                calendar = calendar,
                cache = UsageSessionCacheStore(),
            )
            coordinator.load(listOf(host), UsageRange.Days(7), UsageScope.COMPUTER, todayMs)

            val st = awaitState(coordinator) {
                !it.loading && it.pageSnapshot != null && it.statuses.isNotEmpty() && it.todayByHost.containsKey("wire-host")
            }
            assertNull(st.loadError)
            assertEquals(1, st.pageSnapshot!!.summary.models.size)
            assertEquals("", st.pageSnapshot!!.summary.models.single().model)
            assertEquals(4_200L, st.todayByHost["wire-host"]?.total?.total)
            assertEquals(1_766_002_620_000.0, st.statuses.single().syncedAt)
            coordinator.cancel()
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `kettu scope ignores usageTotal, avoids flashing all-source total, and drops yesterday after midnight`() = runTest {
        val cache = UsageSessionCacheStore()
        val kettuGate = CompletableDeferred<Unit>()
        val totalCalls = AtomicInteger(0)
        val api = FakeUsageApi(
            onSummary = { starts, from, to, scope, _ ->
                if (scope == UsageScope.KETTU) {
                    kettuGate.await()
                    summaryForRange(starts, from, to, 120L)
                } else {
                    summaryForRange(starts, from, to, 900L)
                }
            },
            onTotal = { _, _ ->
                totalCalls.incrementAndGet()
                UsageTotal(total = 900L, byAgent = mapOf("claude-code" to 900L))
            },
        )
        val host = UsageHostTarget("host-1", true, api)
        val coordinator = UsagePageCoordinator(backgroundScope, calendar, cache)

        // 1. Load all-sources (COMPUTER) first: usage.total populates todayByHost with 900.
        coordinator.load(listOf(host), UsageRange.Days(1), UsageScope.COMPUTER, todayMs)
        testScheduler.runCurrent()
        assertEquals(1, totalCalls.get())
        assertEquals(UsageScope.COMPUTER, coordinator.state.value.todayScope)
        assertEquals(900L, coordinator.state.value.todayByHost["host-1"]?.total?.total)
        val compState = coordinator.state.value
        val compTop = resolveUsageTopSummary(
            targetHostIds = listOf("host-1"),
            selectedScope = UsageScope.COMPUTER,
            todayMs = todayMs,
            pinnedAgent = null,
            selectedAgentFilter = null,
            pageState = compState,
            activeSnapshot = compState.pageSnapshot,
            days = compState.pageSnapshot!!.dayTotals(null),
            cal = calendar,
        )
        assertEquals(900L, compTop.today)

        // Before load(KETTU) runs, switching selectedScope to KETTU must not show COMPUTER's 900.
        val beforeLoadTop = resolveUsageTopSummary(
            targetHostIds = listOf("host-1"),
            selectedScope = UsageScope.KETTU,
            todayMs = todayMs,
            pinnedAgent = null,
            selectedAgentFilter = null,
            pageState = compState,
            activeSnapshot = compState.pageSnapshot,
            days = compState.pageSnapshot!!.dayTotals(null),
            cal = calendar,
        )
        assertNull(beforeLoadTop.today)
        assertTrue(beforeLoadTop.recentDays.isEmpty())

        // 2. Start loading KETTU: must NOT call usage.total and must NOT show COMPUTER's 900 while loading.
        coordinator.load(listOf(host), UsageRange.Days(1), UsageScope.KETTU, todayMs)
        testScheduler.runCurrent()
        assertEquals(1, totalCalls.get())
        assertEquals(UsageScope.KETTU, coordinator.state.value.todayScope)
        assertTrue(coordinator.state.value.todayByHost.isEmpty())
        val loadingKettu = coordinator.state.value
        val loadingTop = resolveUsageTopSummary(
            targetHostIds = listOf("host-1"),
            selectedScope = UsageScope.KETTU,
            todayMs = todayMs,
            pinnedAgent = null,
            selectedAgentFilter = null,
            pageState = loadingKettu,
            activeSnapshot = loadingKettu.pageSnapshot,
            days = loadingKettu.pageSnapshot?.dayTotals(null).orEmpty(),
            cal = calendar,
        )
        assertNull(loadingTop.today)

        // 3. Complete KETTU load: top today and bottom Today stats both report 120.
        kettuGate.complete(Unit)
        testScheduler.runCurrent()
        val kettuState = coordinator.state.value
        assertEquals(1, totalCalls.get())
        assertEquals(120L, kettuState.todayByHost["host-1"]?.total?.total)
        val kettuSnap = requireNotNull(kettuState.pageSnapshot)
        assertEquals(120L, calendar.figures(kettuSnap.dayTotals(null), kettuSnap.range).tokens)
        val kettuTop = resolveUsageTopSummary(
            targetHostIds = listOf("host-1"),
            selectedScope = UsageScope.KETTU,
            todayMs = todayMs,
            pinnedAgent = null,
            selectedAgentFilter = null,
            pageState = kettuState,
            activeSnapshot = kettuSnap,
            days = kettuSnap.dayTotals(null),
            cal = calendar,
        )
        assertEquals(120L, kettuTop.today)

        // 4. Switching range within KETTU reuses already-read KETTU today total (120) without flashing 900.
        val rangeGate = CompletableDeferred<Unit>()
        val slowRangeApi = FakeUsageApi(
            onSummary = { starts, from, to, _, _ ->
                rangeGate.await()
                summaryForRange(starts, from, to, 120L)
            },
            onTotal = { _, _ -> error("usageTotal must not be called for KETTU") },
        )
        coordinator.load(listOf(UsageHostTarget("host-1", true, slowRangeApi)), UsageRange.Days(30), UsageScope.KETTU, todayMs)
        testScheduler.runCurrent()
        assertEquals(120L, coordinator.state.value.todayByHost["host-1"]?.total?.total)

        // 5. After midnight, yesterday's cached total is not reported as today's for either scope.
        val tomorrowMs = calendar.addDays(1, todayMs)
        val afterMidnightTop = resolveUsageTopSummary(
            targetHostIds = listOf("host-1"),
            selectedScope = UsageScope.KETTU,
            todayMs = tomorrowMs,
            pinnedAgent = null,
            selectedAgentFilter = null,
            pageState = kettuState,
            activeSnapshot = kettuSnap,
            days = kettuSnap.dayTotals(null),
            cal = calendar,
        )
        assertNull(afterMidnightTop.today)

        coordinator.load(listOf(UsageHostTarget("host-1", true, slowRangeApi)), UsageRange.Days(1), UsageScope.KETTU, tomorrowMs)
        testScheduler.runCurrent()
        assertTrue(coordinator.state.value.todayByHost.isEmpty())

        coordinator.cancel()
    }
}

class UsageRefreshTest {
    @Test
    fun refreshOrdersVisibleAccountsFirstAndSharesEightSlots() = runTest {
        val jobs = (1..1000).toList()
        val reads = mutableListOf<Int>()
        var active = 0
        var peak = 0
        refreshVisibleFirst(jobs, { it > 990 }) { id ->
            reads += id
            active++
            peak = maxOf(peak, active)
            delay(10)
            active--
        }
        assertEquals(jobs.takeLast(10), reads.take(10))
        assertEquals(jobs, reads.sorted())
        assertEquals(8, peak)
    }
}
