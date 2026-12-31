package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Use the joined endpoint's group before falling back to the current relay catalog. */
internal fun HostReach.pacesUploads(
    version: Int,
    group: RelayGroup?,
    tier: (String) -> CloudRelayTier,
): Boolean {
    if (version < KEEPALIVE_VERSION || this !is HostReach.Relay) return false
    if (own == true) return true
    val cloud = tier(origin)
    if (cloud == CloudRelayTier.MAIN) return false
    return when (group) {
        RelayGroup.OFFICIAL -> false
        RelayGroup.COMMUNITY -> true
        null -> cloud == CloudRelayTier.COMMUNITY
    }
}

/** Plain pongs carry no id. Keep their places even when the socket changes hands. */
internal class ConnectionPings {
    private data class Probe(val path: PathPings?, val pace: RelayPace?, val verifiesRoute: Boolean)
    private val pending = ArrayDeque<Probe>()
    private var previous = 0

    fun sent(path: PathPings?, pace: RelayPace?, now: Long, verifiesRoute: Boolean) {
        pace?.pinged(now)
        pending.addLast(Probe(path, pace, verifiesRoute))
    }

    /** Only the reply to the ping sent after a failed handoff verifies the old route. */
    fun answer(path: PathPings?, pace: RelayPace?, now: Long, behind: Long?): Boolean {
        if (takePrevious()) return false
        val probe = pending.removeFirstOrNull() ?: return false
        if (probe.pace === pace) pace?.answered(now)
        if (probe.path === path) path?.pong(behind)
        return probe.verifiesRoute
    }

    /** A previous reader's pongs must pass before timing the new reader's first ping. */
    fun handoff(unanswered: Int = 0) {
        previous += pending.size + unanswered
        pending.clear()
    }

    fun takePrevious(): Boolean {
        if (previous == 0) return false
        previous--
        return true
    }
}

/** One per welcome. Admission, ping accounting and pace changes run under the channel lock. */
internal class UploadQueue(
    private val lock: Any,
    private val scope: CoroutineScope,
    private val nowMs: () -> Long,
    private val paced: Boolean,
    private val probes: ConnectionPings,
    private val sendPing: (verifiesRoute: Boolean) -> Boolean,
) {
    private class Waiting(val count: Int, val start: () -> Job?)
    private class Turn(val count: Int, var writer: Job? = null, var hold: Job? = null)

    private val active = mutableMapOf<Int, Turn>()
    private val waiting = linkedMapOf<Int, Waiting>()
    private val turns = Mutex()
    private var used = 0
    private var pace: RelayPace? = null
    private var lastPieceAt = 0L
    private var closed = false

    fun run(id: Int, count: Int, start: () -> Job?) {
        waiting[id] = Waiting(count, start)
        admit()
    }

    private fun admit() {
        while (waiting.isNotEmpty()) {
            val (id, next) = waiting.entries.first()
            // Reserve all streams of one request together, leaving two host slots for other sockets.
            if (used > 0 && used + next.count > 6) return
            waiting.remove(id)
            expireIdle()
            used += next.count
            val turn = Turn(next.count)
            active[id] = turn
            turn.writer = next.start()
        }
    }

    fun posted(id: Int) {
        val turn = active[id] ?: return
        // Release only the capacity. The caller can wait much longer for its reply.
        turn.hold = scope.launch {
            delay(30_000)
            synchronized(lock) { release(id) }
        }
    }

    fun release(id: Int) {
        val turn = active.remove(id)
        if (turn != null) {
            used -= turn.count
            turn.writer?.cancel()
            turn.hold?.cancel()
        } else if (waiting.remove(id) == null) return
        admit()
    }

    fun close() {
        closed = true
        waiting.clear()
        for (turn in active.values) {
            turn.writer?.cancel()
            turn.hold?.cancel()
        }
        active.clear()
        pace = null
        probes.handoff()
    }

    private val pacing: Boolean get() = paced && active.values.any { it.hold == null }

    // Expire lazily before any new upload or ping can use the old rate.
    private fun expireIdle() {
        if (pace != null && !pacing && nowMs() - lastPieceAt >= DataLaneConstants.IDLE_TIMEOUT_MS) pace = null
    }

    fun ping(path: PathPings?, verifiesRoute: Boolean = false): Boolean {
        expireIdle()
        if (closed || !sendPing(verifiesRoute)) return false
        if (pacing) path?.hold()
        probes.sent(path, pace, nowMs(), verifiesRoute)
        return true
    }

    fun pong(path: PathPings?, behind: Long?): Boolean {
        expireIdle()
        return probes.answer(path, pace, nowMs(), behind)
    }

    /** Only attachment writers queue here. Neither the wait for a turn nor its delay holds lock. */
    suspend fun acquire(id: Int, left: Int): Int {
        if (!paced) return minOf(left, RemoteChannel.BYTES_PER_FRAME)
        return turns.withLock { awaitPiece(id, left) }
    }

    private suspend fun awaitPiece(id: Int, left: Int): Int {
        var due: Long? = null
        while (true) {
            val wait = synchronized(lock) {
                if (closed || id !in active) return 0
                val rate = pace ?: RelayPace().also { pace = it }
                val now = nowMs()
                val ms = rate.waitMs(now, due)
                if (ms == 0L) {
                    lastPieceAt = now
                    return rate.take(left, now) { ping(null) }
                }
                due = now + ms
                ms
            }
            delay(wait)
        }
    }

    suspend fun drain(transport: Transport) {
        val buffered = if (paced) (transport as? HandoffTransport)?.queuedBytes ?: 0L else 0L
        val since = if (buffered >= RemoteChannel.HIGH_WATER) nowMs() else 0L
        transport.drained(RemoteChannel.HIGH_WATER)
        if (buffered >= RemoteChannel.HIGH_WATER) {
            synchronized(lock) { pace?.drained(buffered, since, nowMs()) }
        }
    }
}
