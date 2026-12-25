package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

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
}

class ThreadReadAhead(
    private val hostId: String,
    private val cache: DeviceCache,
    private val source: ThreadReadAheadSource,
    private val scope: CoroutineScope,
    private val read: suspend (String) -> SessionSnapshot,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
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
    private var lastNetwork: Network? = null
    private val asked = mutableSetOf<String>()
    private val caughtUp = mutableSetOf<String>()
    private val refused = mutableMapOf<String, Listed>()
    private val late = mutableSetOf<String>()

    fun connected() {
        stopped = false
        isSynced = false
        reading?.cancel()
        reading = null
        cache.cancelReadAhead(hostId)
        clearings = cache.clearings
        caughtUp.clear()
        refused.clear()
        asked.clear()
        update()
    }

    fun synced() {
        isSynced = true
        cancelIfMissingOrArchived()
        tidy()
        update()
    }

    fun disconnected() {
        isSynced = false
        update()
    }

    fun stop() {
        stopped = true
        isSynced = false
        resting?.cancel()
        resting = null
        reading?.cancel()
        reading = null
        tidying?.cancel()
        tidying = null
        cache.cancelReadAhead(hostId)
    }

    fun changed(old: SessionSummary, new: SessionSummary) {
        if (new.waits && !old.waits && !source.follows(new.id)) asked += new.id
        if (isSessionArchived(source.summaries, new.id)) cache.remove(listOf(new.id), hostId)
        cancelIfArchived()
    }

    /** Stops an in-flight snapshot after an optimistic or confirmed deletion without deleting its cache. */
    fun cancelSessions(sessionIds: Iterable<String>) {
        activeRead?.takeIf { it.sessionId in sessionIds }?.job?.cancel()
    }

    fun tidy() {
        tidying?.cancel()
        tidying = scope.launch { tidyNow() }
    }

    internal suspend fun tidyForTest() {
        tidyNow()
    }

    private suspend fun tidyNow() {
        val sessions = source.summaries
        val archived = sessions.values.filter { isSessionArchived(sessions, it.id) }.mapTo(linkedSetOf()) { it.id }
        cancelSessions(archived)
        val notes = cache.readAheadNotes(hostId) ?: return
        archived += notes.values.mapNotNull { note ->
            note.sessionId.takeIf {
                note.isReadAhead &&
                    note.sessionId !in sessions &&
                    note.origin != null &&
                    note.origin !in setOf(SessionOrigin.ROUTINE, SessionOrigin.TASK, SessionOrigin.UNKNOWN)
            }
        }
        cache.remove(archived, hostId)
    }

    fun networkChanged() {
        resting?.cancel()
        resting = null
        late.clear()
        update()
    }

    fun update() {
        val network = source.network
        if (network != lastNetwork && lastNetwork != null) {
            resting?.cancel()
            resting = null
            late.clear()
        }
        lastNetwork = network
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
        val job = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) { readDue() }
        reading = job
        job.invokeOnCompletion {
            if (reading === job) {
                reading = null
                if (isDue && allowance(source.network) > 0) update()
            }
        }
        job.start()
    }

    internal fun isReadingForTest(): Boolean = reading?.isActive == true
    internal suspend fun awaitIdleForTest() { reading?.join() }

    private fun allowance(network: Network?): Int {
        if (!isSynced || resting != null || cache.clearings != clearings ||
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
        val likely = likely(sessions, limits.sessions)
        cache.expect(likely.map { it.id }, hostId)
        val notes = cache.readAheadNotes(hostId) ?: return null
        if (allowance(source.network) != allowed) return null
        val behind = likely.take(allowed).filter {
            !source.follows(it.id) && isBehind(it, notes[it.id])
        }
        return behind.firstOrNull { it.id !in late } ?: behind.firstOrNull()
    }

    private fun isBehind(summary: SessionSummary, note: CachedThreadNote?): Boolean {
        if (refused[summary.id] == Listed(summary)) return false
        if (note == null) return true
        if (note.isCurrent(summary) && summary.id !in asked) {
            if (summary.status.isRunning) caughtUp += summary.id
            return false
        }
        return summary.waits || !summary.status.isRunning || summary.id !in caughtUp
    }

    private suspend fun readAhead(summary: SessionSummary): Boolean {
        val active = ActiveRead(summary.id, currentCoroutineContext()[Job] ?: return false)
        activeRead = active
        try {
            return readAheadSnapshot(summary)
        } finally {
            if (activeRead === active) activeRead = null
        }
    }

    private suspend fun readAheadSnapshot(summary: SessionSummary): Boolean {
        val reading = cache.reading(summary.id, hostId)
        val hadAsked = asked.remove(summary.id)
        val snapshot = try {
            withTimeout(limits.patienceMs) { read(summary.id) }
        } catch (error: TimeoutCancellationException) {
            if (hadAsked) asked += summary.id
            late += summary.id
            rest()
            return false
        } catch (error: CancellationException) {
            if (hadAsked) asked += summary.id
            throw error
        } catch (error: Throwable) {
            if (hadAsked) asked += summary.id
            if (error is HostRpcException && error.code in setOf("offline", "host_restarted")) return false
            refused[summary.id] = Listed(summary)
            return true
        }
        if (stopped) return false
        if (source.summaries[summary.id] == null) return true
        if (isSessionArchived(source.summaries, summary.id)) {
            cache.remove(listOf(summary.id), hostId)
            return true
        }
        val thread = try {
            ThreadState.fromSnapshot(snapshot)
        } catch (_: Throwable) {
            refused[summary.id] = Listed(summary)
            return true
        }
        val kept = cache.saveReadAheadAsync(thread, summary, hostId, reading)
        if (isSessionArchived(source.summaries, summary.id)) {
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

    private fun cancelIfArchived() {
        val sessionId = activeRead?.sessionId ?: return
        val sessions = source.summaries
        if (isSessionArchived(sessions, sessionId)) activeRead?.job?.cancel()
    }

    private fun cancelIfMissingOrArchived() {
        val sessionId = activeRead?.sessionId ?: return
        val sessions = source.summaries
        if (sessionId !in sessions || isSessionArchived(sessions, sessionId)) activeRead?.job?.cancel()
    }

    private fun rest() {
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
                .mapValues { (_, values) -> values.maxBy { it.updatedAt }.id }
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
