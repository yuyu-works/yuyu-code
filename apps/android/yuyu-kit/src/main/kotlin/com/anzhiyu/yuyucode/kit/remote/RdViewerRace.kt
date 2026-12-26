package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.remote.RdWay.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal enum class RdWay { DIRECT, PUNCH, RELAY, NODE }

/** All times are milliseconds from the start of this desktop dial. */
internal class RdViewerRace(
    private val ways: Set<RdWay>,
    private val last: RdWay? = null,
    relayed: Boolean = false,
    private val punchFailed: Boolean = false,
) {
    data class Step(val start: List<RdWay>, val use: RdWay?, val over: Boolean, val next: Long?)
    private enum class State { TRYING, THROUGH, FAILED, BROKEN }
    private data class Attempt(val since: Long, val tries: Int, var state: State = State.TRYING)
    private val attempts = mutableMapOf<RdWay, Attempt>()
    private val first = (last ?: DIRECT).takeIf { it in ways && !(it == DIRECT && relayed) }
    var asking = false
    var relayTurn = false
        private set

    fun tries(way: RdWay) = attempts[way]?.tries ?: 0
    fun through(way: RdWay) { attempts.getValue(way).state = State.THROUGH }
    fun failed(way: RdWay, now: Long, broken: Boolean = false) {
        attempts[way] = Attempt(now, tries(way), if (broken) State.BROKEN else State.FAILED)
    }

    private fun ready(way: RdWay) = attempts[way]?.state == State.THROUGH
    private fun trying(way: RdWay, now: Long, duration: Long): Boolean {
        val attempt = attempts[way] ?: return false
        return attempt.state == State.TRYING && now < attempt.since + duration
    }
    fun punchLate(now: Long) = attempts[PUNCH]?.state == State.TRYING && !trying(PUNCH, now, 3000)
    private fun done(way: RdWay) = way !in ways || attempts[way]?.state.let { it == State.FAILED || it == State.BROKEN }

    private fun retry(way: RdWay): Long? {
        val a = attempts[way] ?: return null
        if (!done(way)) return null
        return when {
            way == PUNCH && asking -> a.since + 10_000
            way == NODE && a.state == State.BROKEN && a.since < 20_000 -> a.since + (1000L shl (a.tries - 1))
            else -> null
        }
    }

    fun step(now: Long): Step {
        val alone = first != null && (first !in attempts || ready(first) || trying(first, now, 300))
        val start = RdWay.entries.filter { way ->
            way in ways && if (way !in attempts) !alone || way == first else retry(way)?.let { it <= now } == true
        }
        for (way in start) attempts[way] = Attempt(now, tries(way) + 1)
        val use = when {
            ready(DIRECT) -> DIRECT
            first == DIRECT && trying(DIRECT, now, 1500) -> null
            ready(PUNCH) -> PUNCH
            else -> {
                val wait = if (PUNCH !in attempts) PUNCH in ways else !punchFailed && trying(PUNCH, now, 3000)
                if (!wait && done(RELAY) && attempts.keys.containsAll(ways)) relayTurn = true
                listOf(RELAY, NODE).firstOrNull { ready(it) && (!wait || it == last) }
            }
        }
        val deadlines = buildList {
            for ((way, a) in attempts) {
                retry(way)?.let { add(it) }
                if (a.state != State.TRYING) continue
                if (way == first) add(a.since + 300)
                if (way == DIRECT && way == first) add(a.since + 1500)
                if (way == PUNCH) add(a.since + 3000)
            }
        }
        return Step(start, use, ways.all { done(it) && retry(it) == null }, deadlines.filter { it > now }.minOrNull())
    }
}

/** Only the receiver advances the race. A lane always belongs to the queue, the parked set or the caller. */
internal class RdViewerDial<T : Any>(
    private val race: RdViewerRace,
    private val nowMs: () -> Long,
    private val close: (T) -> Unit,
) {
    class Broken : Exception()
    private class Event<T>(
        val way: RdWay? = null, val value: T? = null, val error: Throwable? = null, val asking: Boolean? = null,
    )
    private val turn = CompletableDeferred<Unit>()
    private val events = Channel<Event<T>>(Channel.UNLIMITED) { it.value?.let(close) }

    suspend fun <A> ask(block: suspend () -> A): A {
        turn.await()
        currentCoroutineContext().ensureActive()
        events.trySend(Event(asking = true))
        try {
            return block()
        } finally {
            events.trySend(Event(asking = false))
        }
    }

    suspend fun run(
        accept: suspend (RdWay, T) -> Boolean = { _, _ -> true },
        connect: suspend (RdWay, Boolean) -> T?,
    ): T? {
        val start = nowMs()
        val parked = mutableMapOf<RdWay, T>()
        var taken: T? = null
        try {
            coroutineScope {
                val jobs = mutableMapOf<RdWay, kotlinx.coroutines.Job>()
                try {
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val now = nowMs() - start
                        val step = race.step(now)
                        if (race.relayTurn) turn.complete(Unit)
                        for (way in step.start) {
                            val again = race.tries(way) > 1
                            jobs[way] = launch {
                                val event = try {
                                    Event(way, connect(way, again))
                                } catch (e: Exception) {
                                    Event<T>(way, error = e)
                                }
                                if (events.trySend(event).isFailure) event.value?.let(close)
                            }
                        }
                        val way = step.use
                        if (way != null) {
                            val candidate = parked.getValue(way)
                            if (accept(way, candidate)) {
                                taken = candidate
                                break
                            }
                            parked.remove(way)
                            close(candidate)
                            race.failed(way, nowMs() - start, broken = true)
                            continue
                        }
                        if (step.over) break
                        val timer = step.next?.let { deadline ->
                            launch { delay(deadline - (nowMs() - start)); events.trySend(Event()) }
                        }
                        val event = try { events.receive() } finally { timer?.cancel() }
                        event.asking?.let { race.asking = it }
                        val ended = event.way ?: continue
                        val error = event.error
                        if (error != null && error !is Broken && error !is CancellationException) throw error
                        if (event.value == null) {
                            race.failed(ended, nowMs() - start, error is Broken)
                        } else {
                            parked[ended] = event.value
                            race.through(ended)
                        }
                    }
                } finally {
                    jobs.values.forEach { it.cancel() }
                    events.cancel()
                }
            }
            currentCoroutineContext().ensureActive()
            return taken?.also { parked.values.remove(it) }
        } finally {
            parked.values.forEach(close)
        }
    }
}
