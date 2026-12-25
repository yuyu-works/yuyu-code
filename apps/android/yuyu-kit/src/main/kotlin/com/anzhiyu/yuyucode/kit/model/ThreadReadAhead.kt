package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * A small view of live host state used to decide which conversations to read ahead.
 * Reads use a separate HostClient over the raw channel and do not count as user requests.
 */
interface ThreadReadAheadSource {
    val summaries: Map<String, SessionSummary>
    val isInForeground: Boolean
    val isAwaited: Boolean
    val network: ThreadReadAhead.Network?
    fun follows(sessionId: String): Boolean
    fun didReadAhead(sessionId: String)
    fun isPendingDelete(sessionId: String): Boolean = false
}

class ThreadReadAhead(
    private val hostId: String,
    private val cache: DeviceCache,
    private val source: ThreadReadAheadSource,
    private val scope: CoroutineScope,
    private val read: suspend (String) -> SessionSnapshot,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
    private val computeDispatcher: CoroutineDispatcher = Dispatchers.Default,
) {
    data class Network(
        val isExpensive: Boolean = false,
        val isConstrained: Boolean = false,
        val identity: String = "",
    )

    data class Limits(
        val sessions: Int = 30,
        val sessionsWhenExpensive: Int = 10,
        val idleMs: Long = 2_000L,
        val patienceMs: Long = 3_000L,
        val restMs: Long = 600_000L,
    )

    private data class Listed(val updatedAt: Double, val waits: Boolean) {
        constructor(summary: SessionSummary) : this(summary.updatedAt, summary.waits)
    }

    private data class ActiveRead(val sessionId: String, val job: Job)

    private sealed class ReadOutcome {
        data class Read(val snapshot: SessionSnapshot) : ReadOutcome()
        data object Late : ReadOutcome()
        data object CancelledSession : ReadOutcome()
        data class Failed(val error: Throwable) : ReadOutcome()
    }

    private val limits = Limits()
    private var isSynced = false
    private var stopped = false
    private var clearings = 0
    private var allowed = 0
    private var isDue = false
    private var reading: Job? = null
    private var activeRead: ActiveRead? = null
    private var resting: Job? = null
    private var tidying: Job? = null
    private var lastNetworkIdentity: String? = null
    private val asked = mutableSetOf<String>()
    private val caughtUp = mutableSetOf<String>()
    private val refused = mutableMapOf<String, Listed>()
    private val late = mutableSetOf<String>()

    fun connected() {
        if (stopped) return
        isSynced = false
        reading?.cancel()
        reading = null
        cache.cancelReadAhead(hostId)
        clearings = cache.clearings
        caughtUp.clear()
        refused.clear()
        update()
    }

    fun synced() {
        if (stopped) return
        isSynced = true
        cancelIfMissingOrArchived()
        launchTidy(pruneMissing = true)
        update()
    }

    fun disconnected() {
        if (stopped) return
        isSynced = false
        update()
    }

    fun stop() {
        stopped = true
        isSynced = false
        allowed = 0
        isDue = false
        resting?.cancel()
        resting = null
        reading?.cancel()
        reading = null
        activeRead?.job?.cancel()
        activeRead = null
        tidying?.cancel()
        tidying = null
        cache.cancelReadAhead(hostId)
    }

    fun changed(old: SessionSummary, new: SessionSummary) {
        if (stopped) return
        if (new.waits && !old.waits && !source.follows(new.id)) asked += new.id
        if (isSessionArchived(source.summaries, new.id)) cache.remove(listOf(new.id), hostId)
        cancelIfArchived()
    }

    /** Stops an in-flight snapshot after an optimistic or confirmed deletion without deleting its cache. */
    fun cancelSessions(sessionIds: Iterable<String>) {
        val active = activeRead ?: return
        if (active.sessionId in sessionIds) active.job.cancel()
    }

    fun tidy() {
        if (stopped) return
        cancelIfArchived()
        launchTidy(pruneMissing = false)
    }

    internal suspend fun tidyForTest() {
        if (stopped) return
        tidyNow(pruneMissing = isSynced)
    }

    private fun launchTidy(pruneMissing: Boolean) {
        tidying?.cancel()
        tidying = scope.launch { tidyNow(pruneMissing = pruneMissing) }
    }

    private suspend fun tidyNow(pruneMissing: Boolean) {
        val sessions = source.summaries
        val archivedInList = sessions.values.filter { isSessionArchived(sessions, it.id) }.mapTo(hashSetOf()) { it.id }
        cancelSessions(archivedInList)
        val notes = cache.readAheadNotes(hostId) ?: return
        val toRemove = linkedSetOf<String>()
        for (sessionId in notes.keys) {
            if (isSessionArchived(sessions, sessionId)) toRemove += sessionId
        }
        for (sessionId in cache.pendingThreadSessionIds(hostId)) {
            if (isSessionArchived(sessions, sessionId)) toRemove += sessionId
        }
        if (pruneMissing && isSynced) {
            for (note in notes.values) {
                if (note.isReadAhead &&
                    note.sessionId !in sessions &&
                    !source.isPendingDelete(note.sessionId) &&
                    note.origin != null &&
                    note.origin !in setOf(SessionOrigin.ROUTINE, SessionOrigin.TASK, SessionOrigin.UNKNOWN)
                ) {
                    toRemove += note.sessionId
                }
            }
        }
        if (toRemove.isNotEmpty()) cache.remove(toRemove, hostId)
    }

    fun networkChanged() {
        if (stopped) return
        resting?.cancel()
        resting = null
        late.clear()
        lastNetworkIdentity = source.network?.identity?.takeIf(String::isNotEmpty)
        update()
    }

    fun update() {
        if (stopped) return
        val network = source.network
        val nextIdentity = network?.identity?.takeIf(String::isNotEmpty)
        if (lastNetworkIdentity != null && nextIdentity != null && nextIdentity != lastNetworkIdentity) {
            resting?.cancel()
            resting = null
            late.clear()
        }
        if (nextIdentity != null) lastNetworkIdentity = nextIdentity
        val nextAllowed = allowance(network)
        if (nextAllowed != allowed) {
            if (allowed > 0) cache.cancelReadAhead(hostId)
            allowed = nextAllowed
            reading?.cancel()
            reading = null
        }
        if (allowed <= 0) return
        isDue = true
        if (reading?.isActive == true) return
        val job = scope.launch(start = CoroutineStart.LAZY) { readDue() }
        reading = job
        job.invokeOnCompletion {
            if (reading === job) {
                reading = null
                if (!stopped && isDue && allowance(source.network) > 0) update()
            }
        }
        job.start()
    }

    internal fun isReadingForTest(): Boolean = reading?.isActive == true
    internal suspend fun awaitIdleForTest() { reading?.join() }

    private fun allowance(network: Network?): Int {
        if (stopped || !isSynced || resting != null || cache.clearings != clearings ||
            !source.isInForeground || source.isAwaited || network == null || network.isConstrained
        ) return 0
        return if (network.isExpensive) limits.sessionsWhenExpensive else limits.sessions
    }

    private suspend fun readDue() {
        while (isDue) {
            isDue = false
            sleep(limits.idleMs)
            while (true) {
                val next = next() ?: break
                if (!readAhead(next)) return
            }
        }
    }

    private suspend fun next(): SessionSummary? {
        val sessions = source.summaries
        val likely = withContext(computeDispatcher) { likely(sessions, limits.sessions) }
        if (stopped || allowance(source.network) != allowed) return null
        val notes = cache.readAheadNotes(hostId) ?: return null
        if (stopped || allowance(source.network) != allowed) return null
        cache.expect(likely.map { it.id }, hostId)
        val currentSessions = source.summaries
        val behind = likely.take(allowed)
            .mapNotNull { currentSessions[it.id] }
            .filter {
                !isSessionArchived(currentSessions, it.id) &&
                    !source.follows(it.id) &&
                    isBehind(it, notes[it.id])
            }
        return behind.firstOrNull { it.id !in late } ?: behind.firstOrNull()
    }

    private fun isBehind(summary: SessionSummary, note: CachedThreadNote?): Boolean {
        if (refused[summary.id] == Listed(summary)) return false
        if (note == null) return true
        if (note.isCurrent(summary) && summary.id !in asked) {
            caughtUp += summary.id
            return false
        }
        return summary.waits || !summary.status.isRunning || summary.id !in caughtUp
    }

    private suspend fun readAhead(summary: SessionSummary): Boolean {
        val readingToken = cache.reading(summary.id, hostId)
        val hadAsked = asked.remove(summary.id)
        val outcome = try {
            readWithPatience(summary.id)
        } catch (error: CancellationException) {
            if (hadAsked) asked += summary.id
            throw error
        }
        val snapshot = when (outcome) {
            is ReadOutcome.Read -> outcome.snapshot
            ReadOutcome.Late -> {
                if (hadAsked) asked += summary.id
                late += summary.id
                rest()
                return false
            }
            ReadOutcome.CancelledSession -> {
                if (hadAsked && !isSessionArchived(source.summaries, summary.id)) asked += summary.id
                return !stopped
            }
            is ReadOutcome.Failed -> {
                if (hadAsked) asked += summary.id
                val error = outcome.error
                if (error is HostRpcException && error.code in setOf("offline", "host_restarted")) return false
                refused[summary.id] = Listed(summary)
                return true
            }
        }
        if (stopped) return false
        if (source.summaries[summary.id] == null) return true
        if (isSessionArchived(source.summaries, summary.id)) {
            cache.remove(listOf(summary.id), hostId)
            return true
        }
        val thread = try {
            withContext(computeDispatcher) { ThreadState.fromSnapshot(snapshot) }
        } catch (error: CancellationException) {
            if (hadAsked) asked += summary.id
            throw error
        } catch (_: Throwable) {
            refused[summary.id] = Listed(summary)
            return true
        }
        if (stopped) return false
        if (source.summaries[summary.id] == null) return true
        if (isSessionArchived(source.summaries, summary.id)) {
            cache.remove(listOf(summary.id), hostId)
            return true
        }
        val kept = cache.saveReadAheadAsync(thread, summary, hostId, readingToken)
        if (stopped) return false
        if (source.summaries[summary.id] == null || isSessionArchived(source.summaries, summary.id)) {
            cache.remove(listOf(summary.id), hostId)
            return true
        }
        if (kept) {
            caughtUp += summary.id
            source.didReadAhead(summary.id)
        } else {
            refused[summary.id] = Listed(summary)
        }
        return true
    }

    private suspend fun readWithPatience(sessionId: String): ReadOutcome = coroutineScope {
        val result = CompletableDeferred<ReadOutcome>()
        val readJob = launch(context = computeDispatcher, start = CoroutineStart.LAZY) {
            try {
                result.complete(ReadOutcome.Read(read(sessionId)))
            } catch (error: CancellationException) {
                result.complete(ReadOutcome.CancelledSession)
                throw error
            } catch (error: Throwable) {
                result.complete(ReadOutcome.Failed(error))
            }
        }
        val active = ActiveRead(sessionId, readJob)
        activeRead = active
        readJob.start()
        val timerJob = if (result.isCompleted) {
            null
        } else {
            launch {
                sleep(limits.patienceMs)
                if (result.complete(ReadOutcome.Late)) {
                    readJob.cancel()
                }
            }
        }
        try {
            val outcome = result.await()
            timerJob?.cancel()
            readJob.cancel()
            readJob.join()
            if (outcome is ReadOutcome.CancelledSession) {
                currentCoroutineContext().ensureActive()
            }
            outcome
        } finally {
            timerJob?.cancel()
            readJob.cancel()
            if (activeRead === active) activeRead = null
        }
    }

    private fun cancelIfArchived() {
        val active = activeRead ?: return
        if (isSessionArchived(source.summaries, active.sessionId)) active.job.cancel()
    }

    private fun cancelIfMissingOrArchived() {
        val active = activeRead ?: return
        val sessions = source.summaries
        if (active.sessionId !in sessions || isSessionArchived(sessions, active.sessionId)) active.job.cancel()
    }

    private fun rest() {
        if (stopped) return
        resting?.cancel()
        resting = scope.launch {
            sleep(limits.restMs)
            resting = null
            update()
        }
        update()
    }

    companion object {
        fun likely(sessions: Map<String, SessionSummary>, limit: Int): List<SessionSummary> {
            val candidates = sessions.values.filter { summary ->
                summary.prepared == null &&
                    summary.origin !in setOf(SessionOrigin.SUBAGENT, SessionOrigin.UNKNOWN) &&
                    !isSessionArchived(sessions, summary.id)
            }
            val latestBots = candidates.filter { it.isBotMain && !it.bot?.botId.isNullOrBlank() }
                .groupBy { it.bot!!.botId }
                .mapValues { (_, values) ->
                    values.maxWith(compareBy<SessionSummary> { it.updatedAt }.thenByDescending { it.id }).id
                }
            fun rank(summary: SessionSummary): Int = when {
                summary.waits -> 0
                summary.status.isRunning -> 1
                summary.attention == SessionAttention.UNREAD || summary.attention == SessionAttention.ERROR -> 2
                summary.isBotMain && summary.bot?.botId?.let { latestBots[it] } == summary.id -> 3
                else -> 4
            }
            return candidates.sortedWith(
                compareBy<SessionSummary> { rank(it) }
                    .thenByDescending { it.updatedAt }
                    .thenBy { it.id },
            ).take(limit)
        }

        internal fun likelyForTest(sessions: Map<String, SessionSummary>, limit: Int): List<String> =
            likely(sessions, limit).map { it.id }
    }
}
