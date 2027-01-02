package com.anzhiyu.yuyucode.android.ui.usage

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import java.util.concurrent.ConcurrentLinkedQueue
import com.anzhiyu.yuyucode.kit.client.refreshLimits
import com.anzhiyu.yuyucode.kit.client.syncUsage
import com.anzhiyu.yuyucode.kit.model.listedAgents
import com.anzhiyu.yuyucode.kit.model.needsPlanLogin
import com.anzhiyu.yuyucode.kit.model.subscriptionPlansEnabled
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.usageStatus
import com.anzhiyu.yuyucode.kit.client.usageSummary
import com.anzhiyu.yuyucode.kit.client.usageTotal
import com.anzhiyu.yuyucode.kit.model.ClockRequest
import com.anzhiyu.yuyucode.kit.model.DayRange
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.HourlyUsageSnapshot
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import com.anzhiyu.yuyucode.kit.model.UsageMetric
import com.anzhiyu.yuyucode.kit.model.UsagePageSnapshot
import com.anzhiyu.yuyucode.kit.model.UsageRange
import com.anzhiyu.yuyucode.kit.model.UsageScope
import com.anzhiyu.yuyucode.kit.model.UsageStatus
import com.anzhiyu.yuyucode.kit.model.UsageSummary
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import com.anzhiyu.yuyucode.kit.model.mergeUsagePageSnapshots
import com.anzhiyu.yuyucode.kit.model.offlineCachedUsagePage
import kotlin.math.max
import kotlin.math.min

/**
 * Cancellation-safe replacement for stdlib `runCatching` in suspending code: always rethrows
 * [CancellationException] so range-switch cancellations stop immediately instead of issuing
 * follow-up RPCs on a cancelled coroutine.
 */
internal suspend inline fun <T> runSuspendCatching(crossinline block: suspend () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (t: Throwable) {
        Result.failure(t)
    }

/** Distinct failure surfaced when a bounded usage RPC exceeds its deadline while still active. */
internal class UsageRpcTimeoutException(
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

/**
 * Executes a suspending usage RPC with a bounded timeout while distinguishing local RPC timeouts
 * from parent coroutine cancellation ([TimeoutCancellationException] extends [CancellationException]).
 */
internal suspend inline fun <T> runUsageRpc(
    timeoutMs: Long,
    timeoutErrorMessage: String,
    crossinline block: suspend () -> T,
): Result<T> =
    try {
        Result.success(withTimeout(timeoutMs) { block() })
    } catch (e: TimeoutCancellationException) {
        currentCoroutineContext().ensureActive()
        Result.failure(UsageRpcTimeoutException(timeoutErrorMessage, e))
    } catch (e: CancellationException) {
        throw e
    } catch (t: Throwable) {
        Result.failure(t)
    }

/** Minimal RPC surface required by [UsagePageCoordinator], enabling deterministic unit testing. */
internal interface UsageHostApi {
    suspend fun usageSummary(
        dayStarts: List<Double>,
        from: Double,
        to: Double,
        scope: UsageScope,
        clock: ClockRequest? = null,
    ): UsageSummary

    suspend fun usageTotal(from: Double, to: Double): UsageTotal

    suspend fun usageStatus(): UsageStatus
}

internal class HostClientUsageApi(
    private val client: HostClient,
    private val model: String? = null,
    private val project: String? = null,
    private val window: DayRange? = null,
) : UsageHostApi {
    override suspend fun usageSummary(
        dayStarts: List<Double>,
        from: Double,
        to: Double,
        scope: UsageScope,
        clock: ClockRequest?,
    ): UsageSummary {
        if (window == null) return client.usageSummary(dayStarts, from, to, scope, clock, model, project)
        // Keep the original day/hour indices when the quota begins partway through a period.
        val start = max(from, window.from)
        val end = min(to, window.to)
        if (start >= end) return UsageSummary()
        val first = (dayStarts.indexOfLast { it <= start }).coerceAtLeast(0)
        val clipped = listOf(start) + dayStarts.filter { it > start && it < end } + end
        val result = client.usageSummary(clipped, start, end, scope,
            clock?.copy(from = start, to = end), model, project)
        return result.copy(days = result.days.map { it.copy(day = it.day + first) })
    }

    override suspend fun usageTotal(from: Double, to: Double): UsageTotal =
        client.usageTotal(from = from, to = to)

    override suspend fun usageStatus(): UsageStatus = client.usageStatus()
}

internal data class UsageHostTarget(
    val id: String,
    val isOnline: Boolean,
    val api: UsageHostApi,
)

internal fun HostModel.toUsageHostTarget(model: String? = null, project: String? = null, window: DayRange? = null): UsageHostTarget = UsageHostTarget(
    id = id,
    isOnline = isOnline,
    api = HostClientUsageApi(client, model, project, window),
)

/** Logical query identity for a committed [UsagePageSnapshot]. */
internal data class UsageLoadKey(
    val hostIds: List<String>,
    val range: UsageRange,
    val scope: UsageScope,
    val todayMs: Double,
)

/** Per-host cached usage snapshot entry. */
internal data class SavedHostUsage(
    val page: UsagePageSnapshot,
    val status: UsageStatus?,
    val readAtMs: Double,
    val scope: UsageScope = UsageScope.COMPUTER,
    val range: UsageRange? = null,
)

internal data class CachedTodayTotal(
    val dayMs: Double,
    val total: UsageTotal,
)

internal data class UsageCacheKey(
    val hostId: String,
    val scope: UsageScope,
    val range: UsageRange,
)

/**
 * Thread-safe in-memory usage cache preserving per-host/scope/range snapshots, latest status,
 * today's token total, and filter selections across tab visits and offline fallback.
 */
internal class UsageSessionCacheStore(
    private val maxPerRangeEntries: Int = 64,
    val files: DeviceCache.UsageFiles? = null,
) {
    private val lock = Any()
    private val latestByHostScope = HashMap<Pair<String, UsageScope>, SavedHostUsage>()
    private val byHostScopeRange = LinkedHashMap<UsageCacheKey, SavedHostUsage>(16, 0.75f, true)
    private val statusByHost = HashMap<String, UsageStatus>()
    private val lastReadAtByHost = HashMap<String, Double>()
    private val todayKept = HashMap<String, CachedTodayTotal>()

    @Volatile
    var keptRange: UsageRange = UsageRange.Days(1)

    @Volatile
    var keptAgent: String? = null

    @Volatile
    var keptScope: UsageScope = UsageScope.COMPUTER

    @Volatile
    var keptMetric: UsageMetric = UsageMetric.TOKENS

    fun saveLivePage(
        hostId: String,
        scope: UsageScope,
        range: UsageRange,
        page: UsagePageSnapshot,
        status: UsageStatus?,
        readAtMs: Double,
    ) {
        synchronized(lock) {
            val resolvedStatus = status ?: statusByHost[hostId]
            val entry = SavedHostUsage(
                page = page,
                status = resolvedStatus,
                readAtMs = readAtMs,
                scope = scope,
                range = range,
            )
            latestByHostScope[hostId to scope] = entry
            val key = UsageCacheKey(hostId = hostId, scope = scope, range = range)
            byHostScopeRange[key] = entry
            while (byHostScopeRange.size > maxPerRangeEntries) {
                val eldest = byHostScopeRange.entries.iterator().next().key
                byHostScopeRange.remove(eldest)
            }
            if (status != null) {
                statusByHost[hostId] = status
            }
            lastReadAtByHost[hostId] = readAtMs
        }
    }

    fun saveStatus(hostId: String, status: UsageStatus) {
        synchronized(lock) {
            statusByHost[hostId] = status
            for (scope in UsageScope.entries) {
                val existing = latestByHostScope[hostId to scope] ?: continue
                latestByHostScope[hostId to scope] = existing.copy(status = status)
            }
        }
    }

    fun saveTodayTotal(hostId: String, todayMs: Double, total: UsageTotal) {
        synchronized(lock) {
            todayKept[hostId] = CachedTodayTotal(todayMs, total)
        }
    }

    fun todayKeptSnapshot(): Map<String, CachedTodayTotal> = synchronized(lock) {
        todayKept.toMap()
    }

    fun lastReadAtMs(hostId: String): Double? = synchronized(lock) {
        lastReadAtByHost[hostId]
    }

    fun statusesForHosts(hostIds: List<String>): List<UsageStatus> = synchronized(lock) {
        hostIds.mapNotNull { statusByHost[it] }
    }

    fun seedFirstForHosts(hostIds: List<String>, scope: UsageScope): Double? = synchronized(lock) {
        hostIds.mapNotNull { latestByHostScope[it to scope]?.page?.summary?.first }
            .filter { it.isFinite() && it > 0.0 }
            .minOrNull()
    }

    fun latestPageForToday(hostId: String, scope: UsageScope, todayMs: Double): UsagePageSnapshot? = synchronized(lock) {
        latestByHostScope[hostId to scope]?.page?.takeIf { it.todayMs == todayMs }
    }

    fun matchingPage(
        hostId: String,
        query: UsageLoadKey,
        offlineCalendar: UsageCalendar? = null,
    ): SavedHostUsage? = synchronized(lock) {
        byHostScopeRange[UsageCacheKey(hostId, query.scope, query.range)]?.takeIf { saved ->
            // Fixed dates keep their own model and project breakdowns across midnight.
            if (offlineCalendar != null && query.range is UsageRange.Custom) {
                saved.page.calendar.zoneId == offlineCalendar.zoneId &&
                    saved.page.range == offlineCalendar.range(query.range, query.todayMs, null)
            } else saved.page.todayMs == query.todayMs
        }
    }

    /**
     * Returns an offline cached page for [hostId] when merging alongside online hosts.
     * Preserves [requestedRange] without forcing `Today` -> `7d`, and omits yesterday's cache
     * for `Today` so an offline host never widens or corrupts live `Today` data.
     */
    fun offlinePageForMixedHost(
        hostId: String,
        requestedRange: UsageRange,
        scope: UsageScope,
        todayMs: Double,
    ): UsagePageSnapshot? = synchronized(lock) {
        offlinePageForMixedHostLocked(hostId, requestedRange, scope, todayMs)
    }

    private fun offlinePageForMixedHostLocked(
        hostId: String,
        requestedRange: UsageRange,
        scope: UsageScope,
        todayMs: Double,
    ): UsagePageSnapshot? {
        val saved = byHostScopeRange[UsageCacheKey(hostId, scope, requestedRange)]
            ?.takeIf { it.page.todayMs == todayMs }
            ?: latestByHostScope[hostId to scope]
            ?: return null
        if (requestedRange == UsageRange.Days(1) && saved.page.todayMs != todayMs) {
            return null
        }
        return offlineCachedUsagePage(
            saved = saved.page,
            requestedRange = requestedRange,
            fallbackTodayToSevenDays = false,
            todayMs = todayMs,
        )
    }

    fun offlineAnchor(hostIds: List<String>, scope: UsageScope): Double? = synchronized(lock) {
        hostIds.mapNotNull { latestByHostScope[it to scope]?.page?.todayMs }.maxOrNull()
    }

    // Keep other computers' full in-memory snapshots, but detach readers that started before a clear.
    fun withoutHost(hostId: String, nextFiles: DeviceCache.UsageFiles?): UsageSessionCacheStore = synchronized(lock) {
        UsageSessionCacheStore(maxPerRangeEntries, nextFiles).also { next ->
            next.keptAgent = keptAgent
            next.keptRange = keptRange
            next.keptScope = keptScope
            next.keptMetric = keptMetric
            next.latestByHostScope.putAll(latestByHostScope.filterKeys { it.first != hostId })
            next.byHostScopeRange.putAll(byHostScopeRange.filterKeys { it.hostId != hostId })
            next.statusByHost.putAll(statusByHost - hostId)
            next.lastReadAtByHost.putAll(lastReadAtByHost - hostId)
            next.todayKept.putAll(todayKept - hostId)
        }
    }
}

internal data class UsagePageUiState(
    val pageSnapshot: UsagePageSnapshot? = null,
    val snapshotKey: UsageLoadKey? = null,
    val statuses: List<UsageStatus> = emptyList(),
    val todayByHost: Map<String, CachedTodayTotal> = emptyMap(),
    val todayScope: UsageScope = UsageScope.COMPUTER,
    val readingHosts: Set<String> = emptySet(),
    val hostErrors: Map<String, String> = emptyMap(),
    val cachedAt: Map<String, Double> = emptyMap(),
    val includesDisk: Boolean = false,
    val loading: Boolean = false,
    val loadError: String? = null,
    val activeGeneration: Long = 0L,
    val effectiveRangeOverride: UsageRange? = null,
) {
    val loadingHours: Boolean
        get() = loading && pageSnapshot != null && pageSnapshot.hourly == null &&
            pageSnapshot.calendar.isOneDay(pageSnapshot.range)

    /** True when [pageSnapshot] belongs to [targetKey] rather than an earlier range, scope, or host set. */
    fun snapshotMatches(targetKey: UsageLoadKey): Boolean =
        pageSnapshot != null && snapshotKey == targetKey

    /** A different range or source can stay on screen only within this account's coordinator. */
    fun canKeepPrevious(target: UsageLoadKey, agent: String?): Boolean {
        val shown = snapshotKey ?: return false
        return shown != target && shown.hostIds == target.hostIds && shown.todayMs == target.todayMs &&
            pageSnapshot?.todayMs == target.todayMs && (!includesDisk || agent == null)
    }
}

private data class HostSummaryFetchResult(
    val hostId: String,
    val page: UsagePageSnapshot?,
    val error: String?,
)

private class HostRead {
    var status: UsageStatus? = null
    var total: UsageTotal? = null
    var accepted = false
}

private class HostRefresh {
    // A change remains pending across an in-flight read. Manual sync can wake a throttled reader.
    val changed = Channel<Unit>(Channel.CONFLATED)
    var urgent = false
    var syncing = false
}

/**
 * Coordinates Usage screen data loading with monotonic request generation tracking, structured
 * cancellation (never swallowing [CancellationException]), bounded per-RPC timeouts, decoupled
 * auxiliary fetches (`usage.total` / `usage.status`), and non-starving host event coalescing.
 */
internal class UsagePageCoordinator(
    private val scope: CoroutineScope,
    private val calendar: UsageCalendar = UsageCalendar(),
    private val cache: UsageSessionCacheStore = UsageSessionCacheStore(),
    private val summaryTimeoutMs: Long = DEFAULT_SUMMARY_TIMEOUT_MS,
    private val auxiliaryTimeoutMs: Long = DEFAULT_AUXILIARY_TIMEOUT_MS,
    private val eventCoalesceMs: Long = DEFAULT_EVENT_COALESCE_MS,
    private val clockMs: () -> Double = { System.currentTimeMillis().toDouble() },
    private val elapsedMs: () -> Long = { System.nanoTime() / 1_000_000L },
    private val timeoutErrorMessage: () -> String = { defaultTimeoutErrorMessage() },
    private val fallbackErrorMessage: () -> String = { defaultFallbackErrorMessage() },
) {
    companion object {
        const val DEFAULT_SUMMARY_TIMEOUT_MS: Long = 15_000L
        const val DEFAULT_AUXILIARY_TIMEOUT_MS: Long = 10_000L
        const val DEFAULT_EVENT_COALESCE_MS: Long = 15_000L

        private fun defaultTimeoutErrorMessage(): String =
            if (YuyuStrings.isChinese()) {
                "用量请求超时，请重试。"
            } else {
                "Usage request timed out. Try again."
            }

        private fun defaultFallbackErrorMessage(): String =
            YuyuStrings.t("Could not load usage data")
    }

    private val stateLock = Any()
    private val _state = MutableStateFlow(
        UsagePageUiState(
            todayByHost = if (cache.keptScope == UsageScope.COMPUTER) cache.todayKeptSnapshot() else emptyMap(),
            todayScope = cache.keptScope,
        ),
    )
    val state: StateFlow<UsagePageUiState> = _state.asStateFlow()

    private var generation: Long = 0L
    private var activeJob: Job? = null
    private var batch: Batch? = null
    private val previews = mutableMapOf<String, SavedHostUsage>()

    /** A page owns one independent reader per online computer, including its trailing refresh. */
    fun load(
        hosts: List<UsageHostTarget>,
        range: UsageRange,
        usageScope: UsageScope,
        todayMs: Double,
        agent: String? = cache.keptAgent,
    ): Unit = synchronized(stateLock) {
        val online = hosts.filter { it.isOnline }
        val ids = hosts.map { it.id }
        val request = UsageLoadKey(ids, range, usageScope, todayMs)
        // Only the old, detailed memory snapshot may use the offline seven-day fallback.
        val anchor = if (online.isEmpty()) cache.offlineAnchor(ids, usageScope) else null
        val fallback = anchor != null && range == UsageRange.Days(1) && ids.none { cache.matchingPage(it, request) != null }
        val key = if (fallback) request.copy(range = UsageRange.Days(7)) else request
        val current = batch
        if (current != null && current.key == key && current.online == online && _state.value.loading) {
            current.selectAgent(agent)
            return@synchronized
        }
        activeJob?.cancel()
        generation++
        val next = Batch(key, online, key.range.takeIf { fallback }, agent)
        batch = next
        val offlineCalendar = calendar.takeIf { online.isEmpty() && key.range is UsageRange.Custom }
        for (host in hosts) {
            val id = host.id
            val exact = cache.matchingPage(id, key, offlineCalendar)
            val page = exact?.page ?: if (!host.isOnline) {
                cache.offlinePageForMixedHost(id, key.range, usageScope, if (fallback) anchor ?: todayMs else todayMs)
                    ?.takeIf { offlineCalendar == null || it.calendar.zoneId == offlineCalendar.zoneId }
            } else null
            if (page != null) {
                next.pages[id] = page
                (exact?.readAtMs ?: cache.lastReadAtMs(id))?.let { next.cachedAt[id] = it }
            } else if (!fallback && usageScope == UsageScope.COMPUTER) {
                previews[id]?.takeIf { it.range == range && it.page.todayMs == todayMs }?.let {
                    next.restore(id, it.page, it.readAtMs)
                }
            }
        }
        next.publish()
        val first = cache.seedFirstForHosts(key.hostIds, usageScope)
        val missing = key.hostIds.filterNot { it in next.pages }
        activeJob = scope.launch {
            if (!fallback && usageScope == UsageScope.COMPUTER && cache.files != null) {
                for (id in missing) launch restore@{
                    val (page, at) = cache.files.load(id, calendar, todayMs, range) ?: return@restore
                    synchronized(stateLock) {
                        if (batch === next && id !in next.pages) {
                            next.restore(id, page, at)
                            next.publish()
                        }
                    }
                }
            }
            for (host in online) launch { next.read(host, first) }
        }
    }

    fun selectAgent(agent: String?) = synchronized(stateLock) { batch?.selectAgent(agent) }

    fun notifyHostEvent(eventName: String, hostId: String, status: UsageStatus? = null) {
        synchronized(stateLock) {
            val current = batch ?: return
            val refresh = current.refreshes[hostId] ?: return
            when {
                eventName == "usage.changed" && !refresh.syncing -> refresh.changed.trySend(Unit)
                eventName == "usage.status" && status != null -> current.updateStatus(hostId, status)
                else -> Unit
            }
        }
    }

    suspend fun refreshUsage(hosts: List<HostModel>, pinned: String?, visible: Set<Pair<String, String>>) {
        coroutineScope {
            hosts.map { host -> async {
                syncNow(host.id) { runSuspendCatching { host.client.syncUsage() } }
            } }.awaitAll()
        }
        val jobs = hosts.flatMap { host ->
            host.state.value.agents.listedAgents().filter { agent ->
                (pinned == null || pinned == agent.id) && (agent.limits.isNotEmpty() ||
                    agent.account?.kind == "account" || (subscriptionPlansEnabled &&
                    (agent.subscription != null || agent.limitsError != null || agent.needsPlanLogin)))
            }.map { host to it.id }
        }
        refreshVisibleFirst(jobs, { (host, id) -> (host.id to id) in visible }) { (host, id) ->
            runSuspendCatching { host.client.refreshLimits(id) }
        }
        coroutineScope { hosts.map { host -> async { runSuspendCatching { host.refreshAll() } } }.awaitAll() }
    }

    /** A sync can broadcast usage.changed before the reply. Both signals need one read. */
    suspend fun syncNow(hostId: String, sync: suspend () -> Unit) {
        val refresh = synchronized(stateLock) {
            batch?.refreshes?.get(hostId)?.also { it.syncing = true }
        } ?: return
        try {
            sync()
        } finally {
            synchronized(stateLock) {
                refresh.syncing = false
                if (batch?.refreshes?.get(hostId) === refresh) {
                    refresh.urgent = true
                    refresh.changed.trySend(Unit)
                }
            }
        }
    }

    fun cancel() = synchronized(stateLock) {
        batch = null
        activeJob?.cancel()
        activeJob = null
        _state.value = _state.value.copy(loading = false, readingHosts = emptySet(), activeGeneration = ++generation)
    }

    private inner class Batch(
        val key: UsageLoadKey,
        val online: List<UsageHostTarget>,
        val rangeOverride: UsageRange?,
        private var agent: String?,
    ) {
        val refreshes = online.associate { it.id to HostRefresh() }
        val pages = mutableMapOf<String, UsagePageSnapshot>()
        val cachedAt = mutableMapOf<String, Double>()
        private val reads = mutableMapOf<String, HostRead>()
        private val disk = mutableSetOf<String>()
        private val live = mutableSetOf<String>()
        private val liveTotals = mutableMapOf<String, CachedTodayTotal>()
        private val reading = refreshes.keys.toMutableSet()
        private val errors = mutableMapOf<String, String>()
        // A failed or empty host may already be reading again when the last initial reply arrives.
        private var initialReadsRemaining = online.size
        private val allStart = if (key.range == UsageRange.All) CompletableDeferred<Double?>() else null
        private val target = if (key.range == UsageRange.All) null else calendar.range(key.range, key.todayMs, null)

        fun selectAgent(next: String?) {
            if (agent == next) return
            agent = next
            publish()
        }

        fun restore(id: String, page: UsagePageSnapshot, at: Double) {
            previews[id] = SavedHostUsage(page, null, at, range = key.range)
            disk.add(id)
            pages[id] = page
            cachedAt[id] = at
        }

        // A pending read keeps its slot. After a live reply, failures and disk-only offline
        // previews leave the total; detailed offline snapshots retain their original behavior.
        private fun visible(id: String): Boolean = when {
            id in disk && agent != null -> false
            live.isEmpty() || id in live || id in reading -> true
            else -> id !in refreshes && id !in disk
        }

        private fun todayTotals(): Map<String, CachedTodayTotal> {
            if (key.scope != UsageScope.COMPUTER) {
                // Host usage.total is fixed to all sources; other scopes use only already-read scoped data for today.
                val totals = mutableMapOf<String, CachedTodayTotal>()
                for (id in key.hostIds) {
                    if (!visible(id)) continue
                    val page = pages[id]?.takeIf { it.todayMs == key.todayMs }
                        ?: (if (id !in live) cache.latestPageForToday(id, key.scope, key.todayMs) else null)
                        ?: continue
                    val index = page.starts.indexOf(key.todayMs)
                    if (index < 0 || index == page.starts.lastIndex) continue
                    val rows = page.summary.days.filter { it.day == index }
                    val byAgent = rows.groupBy { it.agentId }.mapValues { (_, days) -> days.sumOf { it.parts.total } }
                    totals[id] = CachedTodayTotal(key.todayMs, UsageTotal(total = byAgent.values.sum(), byAgent = byAgent))
                }
                return totals
            }
            val totals = cache.todayKeptSnapshot().filter { (id, cached) ->
                cached.dayMs == key.todayMs && id in refreshes && itVisibleForCachedToday(id)
            }.toMutableMap()
            totals.putAll(liveTotals.filterValues { it.dayMs == key.todayMs })
            for ((id, page) in pages) {
                if (!visible(id) || id !in refreshes || totals[id]?.dayMs == key.todayMs) continue
                val index = page.starts.indexOf(key.todayMs)
                if (index < 0 || index == page.starts.lastIndex) continue
                val rows = page.summary.days.filter { it.day == index }
                if (rows.isEmpty() && id in live) continue
                val byAgent = rows.groupBy { it.agentId }.mapValues { (_, days) -> days.sumOf { it.parts.total } }
                totals[id] = CachedTodayTotal(key.todayMs, UsageTotal(total = byAgent.values.sum(), byAgent = byAgent))
            }
            return totals
        }

        private fun itVisibleForCachedToday(id: String): Boolean = id !in live && visible(id)

        // All mutations and publication are protected by stateLock.
        fun publish() {
            if (batch !== this) return
            val inputs = key.hostIds.filter(::visible).mapNotNull { pages[it] }
            val merged = mergeUsagePageSnapshots(inputs, calendar, targetRange = target)
            // Keep the old key and figures together for display only. Never seed a host slot
            // with them, even when switching again before the first reply.
            val previous = _state.value.takeIf {
                merged == null && reading.isNotEmpty() && it.canKeepPrevious(key, agent)
            }
            _state.value = UsagePageUiState(
                pageSnapshot = merged ?: previous?.pageSnapshot,
                snapshotKey = if (merged != null) key else previous?.snapshotKey,
                statuses = cache.statusesForHosts(key.hostIds),
                todayByHost = todayTotals(),
                todayScope = key.scope,
                readingHosts = reading.filterTo(mutableSetOf()) { reads[it]?.accepted != true },
                hostErrors = errors.toMap(),
                cachedAt = cachedAt.filterKeys(::visible),
                includesDisk = previous?.includesDisk ?: disk.any(::visible),
                loading = reading.isNotEmpty(),
                loadError = errors.values.firstOrNull(),
                effectiveRangeOverride = rangeOverride,
                activeGeneration = generation,
            )
        }

        fun updateStatus(id: String, status: UsageStatus) {
            reads[id]?.status = status
            cache.saveStatus(id, status)
            _state.value = _state.value.copy(statuses = cache.statusesForHosts(key.hostIds))
        }

        private fun acceptTotal(id: String, total: UsageTotal) {
            liveTotals[id] = CachedTodayTotal(key.todayMs, total)
            cache.saveTodayTotal(id, key.todayMs, total)
        }

        private fun CoroutineScope.readAuxiliary(host: UsageHostTarget, read: HostRead): Job {
            val id = host.id
            if (key.scope == UsageScope.COMPUTER) {
                launch {
                    val total = runUsageRpc(auxiliaryTimeoutMs, timeoutErrorMessage()) {
                        host.api.usageTotal(key.todayMs, calendar.addDays(1, key.todayMs))
                    }.getOrNull() ?: return@launch
                    synchronized(stateLock) {
                        if (batch !== this@Batch || reads[id] !== read) return@launch
                        // An unavailable store returns a zero total. Stage it until the summary is usable.
                        read.total = total
                        if (read.accepted) {
                            acceptTotal(id, total)
                            _state.value = _state.value.copy(todayByHost = todayTotals(), todayScope = key.scope)
                        }
                    }
                }
            }
            return launch {
                val status = runUsageRpc(auxiliaryTimeoutMs, timeoutErrorMessage()) {
                    host.api.usageStatus()
                }.getOrNull() ?: return@launch
                synchronized(stateLock) {
                    if (batch === this@Batch && reads[id] === read && read.status == null) updateStatus(id, status)
                }
            }
        }

        private fun accept(id: String, page: UsagePageSnapshot) {
            val read = reads.getValue(id)
            if (!read.accepted) {
                read.accepted = true
                liveTotals.remove(id)
                read.total?.let { acceptTotal(id, it) }
            }
            live.add(id)
            disk.remove(id)
            previews.remove(id)
            pages[id] = page
            cachedAt.remove(id)
            errors.remove(id)
            cache.saveLivePage(id, key.scope, key.range, page, null, clockMs())
        }

        private fun commit(result: HostSummaryFetchResult) {
            val id = result.hostId
            if (result.page != null) {
                accept(id, result.page)
                if (key.scope == UsageScope.COMPUTER && agent == null) {
                    cache.files?.save(id, result.page, clockMs(), key.range)
                }
            } else {
                live.remove(id)
                liveTotals.remove(id)
                cache.matchingPage(id, key)?.let { cachedAt[id] = it.readAtMs }
                errors[id] = result.error ?: fallbackErrorMessage()
            }
            reading.remove(id)
            publish()
        }

        suspend fun read(host: UsageHostTarget, initialFirst: Double?) = coroutineScope {
            val refresh = refreshes.getValue(host.id)
            var initial = true
            while (true) {
                currentCoroutineContext().ensureActive()
                val read = HostRead()
                synchronized(stateLock) {
                    refresh.changed.tryReceive()
                    refresh.urgent = false
                    reads[host.id] = read
                    if (!initial) {
                        reading.add(host.id)
                        errors.remove(host.id)
                        cache.matchingPage(host.id, key)?.let { cachedAt[host.id] = it.readAtMs }
                        publish()
                    }
                }
                val started = elapsedMs()
                val status = readAuxiliary(host, read)
                val first = if (initial) initialFirst else cache.seedFirstForHosts(key.hostIds, key.scope)
                val result = fetchHostSummaryPage(host, key.range, key.scope, key.todayMs, first) { daily ->
                    synchronized(stateLock) {
                        if (batch === this@Batch && daily.summary.days.isNotEmpty()) {
                            accept(host.id, daily)
                            publish()
                        }
                    }
                }
                // Only an empty response needs confirmation. Never erase a preview on a storage outage.
                val empty = result.page?.summary?.days?.isEmpty() == true
                if (empty) status.join()
                synchronized(stateLock) {
                    if (batch !== this@Batch) return@coroutineScope
                    if (empty && read.status?.unavailable != false) {
                        commit(HostSummaryFetchResult(host.id, null, fallbackErrorMessage()))
                    } else {
                        commit(result)
                    }
                    if (initial && allStart != null) {
                        initialReadsRemaining--
                        if (initialReadsRemaining == 0) {
                            allStart.complete(cache.seedFirstForHosts(key.hostIds, key.scope))
                        }
                    }
                }
                // Publish each result before reconciling different starting dates for All time.
                if (initial && allStart != null && result.page != null && !empty) {
                    val earliest = allStart.await()
                    if (earliest != null && result.page.range.from > calendar.range(key.range, key.todayMs, earliest).from) {
                        val expanded = fetchHostSummaryPage(host, key.range, key.scope, key.todayMs, earliest)
                        synchronized(stateLock) {
                            if (batch === this@Batch && expanded.page?.summary?.days?.isNotEmpty() == true) commit(expanded)
                        }
                    }
                }
                initial = false
                refresh.changed.receive()
                val remaining = eventCoalesceMs - (elapsedMs() - started)
                if (remaining > 0L) withTimeoutOrNull(remaining) {
                    while (!synchronized(stateLock) { refresh.urgent }) refresh.changed.receive()
                }
                while (synchronized(stateLock) { refresh.syncing }) refresh.changed.receive()
            }
        }
    }

    private suspend fun fetchHostSummaryPage(
        host: UsageHostTarget,
        usageRange: UsageRange,
        usageScope: UsageScope,
        todayMs: Double,
        seedFirst: Double?,
        onDaily: (UsagePageSnapshot) -> Unit = {},
    ): HostSummaryFetchResult {
        var first = seedFirst
        var finalPage: UsagePageSnapshot? = null
        var lastErr: String? = null
        val heat = calendar.heatmapRange(todayMs)

        for (pass in 0 until 2) {
            val resolvedRange = calendar.range(usageRange, todayMs, first)
            val fullSpan = DayRange(
                from = min(resolvedRange.from, heat.from),
                to = max(resolvedRange.to, heat.to),
            )
            val starts = calendar.dayStarts(fullSpan)
            val clockR = calendar.clockRange(resolvedRange)
            val clockReq = ClockRequest(
                from = clockR.from,
                to = clockR.to,
                zones = calendar.clockZones(clockR.from, clockR.to),
            )

            // For fixed 1-day ranges (Today or 1-day Custom), run hourly breakdown concurrently with summary.
            val fetchHourlyConcurrently = usageRange != UsageRange.All && calendar.isOneDay(resolvedRange)
            val (sumRes, concurrentHourly) = if (fetchHourlyConcurrently) {
                val hStarts = calendar.hourStarts(resolvedRange)
                coroutineScope {
                    val sumJob = async {
                        runUsageRpc(summaryTimeoutMs, timeoutErrorMessage()) {
                            host.api.usageSummary(
                                dayStarts = starts,
                                from = resolvedRange.from,
                                to = resolvedRange.to,
                                scope = usageScope,
                                clock = clockReq,
                            )
                        }
                    }
                    val hourlyJob = async {
                        runUsageRpc(auxiliaryTimeoutMs, timeoutErrorMessage()) {
                            host.api.usageSummary(
                                dayStarts = hStarts,
                                from = resolvedRange.from,
                                to = resolvedRange.to,
                                scope = usageScope,
                                clock = null,
                            )
                        }.getOrNull()?.let { HourlyUsageSnapshot(starts = hStarts, summary = it) }
                    }
                    val sRes = sumJob.await()
                    val hSnap = if (sRes.isSuccess) {
                        if (!hourlyJob.isCompleted) {
                            onDaily(UsagePageSnapshot(calendar, todayMs, starts, resolvedRange, sRes.getOrThrow()))
                        }
                        hourlyJob.await()
                    } else {
                        hourlyJob.cancel()
                        null
                    }
                    sRes to hSnap
                }
            } else {
                val sRes = runUsageRpc(summaryTimeoutMs, timeoutErrorMessage()) {
                    host.api.usageSummary(
                        dayStarts = starts,
                        from = resolvedRange.from,
                        to = resolvedRange.to,
                        scope = usageScope,
                        clock = clockReq,
                    )
                }
                sRes to null
            }

            val sum = sumRes.getOrNull()
            if (sum == null) {
                lastErr = sumRes.exceptionOrNull()?.message?.takeIf { it.isNotBlank() }
                    ?: fallbackErrorMessage()
                break
            }
            val knownFirst = listOfNotNull(first, sum.first)
                .filter { it.isFinite() && it > 0.0 }
                .minOrNull()
            if (pass == 0 && calendar.range(usageRange, todayMs, knownFirst).from != resolvedRange.from) {
                first = knownFirst
                continue
            }
            val hourlySnap = if (fetchHourlyConcurrently) {
                concurrentHourly
            } else if (calendar.isOneDay(resolvedRange)) {
                val hStarts = calendar.hourStarts(resolvedRange)
                runUsageRpc(auxiliaryTimeoutMs, timeoutErrorMessage()) {
                    host.api.usageSummary(
                        dayStarts = hStarts,
                        from = resolvedRange.from,
                        to = resolvedRange.to,
                        scope = usageScope,
                        clock = null,
                    )
                }.getOrNull()?.let { HourlyUsageSnapshot(starts = hStarts, summary = it) }
            } else {
                null
            }
            finalPage = UsagePageSnapshot(
                calendar = calendar,
                todayMs = todayMs,
                starts = starts,
                range = resolvedRange,
                summary = sum,
                hourly = hourlySnap,
                clockRange = clockR,
            )
            lastErr = null
            break
        }

        return HostSummaryFetchResult(
            hostId = host.id,
            page = finalPage,
            error = lastErr,
        )
    }
}

// Bound the whole refresh, including pages spanning several computers.
internal suspend fun <T : Any> refreshVisibleFirst(
    jobs: List<T>, visible: (T) -> Boolean, read: suspend (T) -> Unit,
) = coroutineScope {
    val (first, rest) = jobs.partition(visible)
    val queue = ConcurrentLinkedQueue(first + rest)
    repeat(minOf(8, jobs.size)) {
        launch {
            while (true) {
                currentCoroutineContext().ensureActive()
                read(queue.poll() ?: break)
            }
        }
    }
}
