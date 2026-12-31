package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.coroutineContext

internal const val PATH_TRIAL_FEATURE = "path-trial"
private const val MAX_PAD = 16 * 1024
private val TRIAL_PADS = listOf(1, MAX_PAD, MAX_PAD, MAX_PAD, MAX_PAD)
private const val TRIAL_TIMEOUT_MS = 5_000L
private const val TRIAL_ROUND_TRIPS = 3
private const val TIMED_PINGS = 2 * PathTimes.WAITS_LEAST
private const val TIMED_GAP_MS = 100L
private const val TIMED_MS = 6_000L
private const val MAX_TRIALS = 2
private const val MAX_REGION_CANDIDATES = 2

/** Keep the host's relay order among equal or unknown rates. The standby is already a candidate. */
internal fun PathTimes.carriers(origins: List<String>, current: String, standby: String?): List<String> {
    val least = (pace(current) ?: 0.0) * PathTimes.CARRY_RATIO
    return origins.distinct().filter { origin ->
        val key = "relay $origin"
        key != current && key != standby && (mayTry(key) || (pace(key) ?: 0.0) >= least)
    }.sortedByDescending { pace("relay $it") ?: 0.0 }.take(MAX_REGION_CANDIDATES)
}

internal fun behindOf(pong: JsonElement): Long? {
    val value = (pong as? JsonObject)?.get("behind") as? JsonPrimitive ?: return null
    if (value.isString) return null
    return value.doubleOrNull?.takeIf { it.isFinite() && it >= 0 }?.toLong()
}

internal fun isPadded(pong: JsonElement): Boolean =
    ((pong as? JsonObject)?.get("pad") as? JsonPrimitive)?.isString == true

internal fun RelayRegionService.bars(reach: HostReach?): Boolean =
    reach is HostReach.Relay && reach.own != true && isBarred(reach.origin)

/** A standby keeps this queue across trials. Late answers still belong to the abandoned one. */
internal class PaddedPings(private val send: (JsonObject) -> Boolean) {
    private val asked = ArrayDeque<() -> Unit>()
    val closed = CompletableDeferred<Unit>()

    fun ask(pad: Int, answered: () -> Unit = {}): Boolean {
        if (closed.isCompleted) return false
        synchronized(asked) { asked.addLast(answered) }
        return send(jsonObj("type" to "ping", "pad" to pad))
    }

    fun receive(value: JsonElement): Boolean {
        if (value.str("type") != "pong" || !isPadded(value)) return false
        synchronized(asked) { asked.removeFirstOrNull() }?.invoke()
        return true
    }
}

/** A standby already has a reader. A fresh connection lends its reader to the trial until hello. */
internal class TrialPath(
    val path: PathRef,
    val channel: NoiseChannel,
    private val transport: HandoffTransport? = null,
    val pings: PaddedPings = PaddedPings { ping ->
        try {
            for (frame in channel.seal(NoiseChannel.Message.Json(ping))) checkNotNull(transport).send(frame)
            true
        } catch (_: Exception) {
            transport?.close()
            false
        }
    },
) {
    suspend fun listen(block: suspend (Channel<Long?>) -> Unit) = coroutineScope {
        val replies = Channel<Long?>(Channel.UNLIMITED)
        val end = pings.closed.invokeOnCompletion { replies.close() }
        val done = AtomicBoolean()
        val wire = transport
        if (wire != null) launch {
            // A cancelled receive would close the transport or discard a frame and lose the nonce.
            // Release it explicitly, as when promoting an AsideConnection.
            withContext(NonCancellable) {
                try {
                    while (!done.get()) {
                        val frame = wire.receive { done.get() }
                        if (done.get()) {
                            wire.putBack(frame)
                            break
                        }
                        val msg = channel.open(frame) as? NoiseChannel.Message.Json ?: continue
                        pings.receive(msg.value)
                    }
                } catch (_: HandoffTransport.ReleasedException) {
                    // The next reader will wait for the welcome.
                } catch (_: Exception) {
                    pings.closed.complete(Unit)
                    wire.close()
                }
            }
        }
        try {
            block(replies)
        } finally {
            done.set(true)
            wire?.release()
            end.dispose()
            replies.close()
        }
    }
}

/** One comparison, from its first handshake. All shared path history is protected by [lock]. */
internal class PathTrial(
    private val lock: Any,
    private val times: PathTimes,
    private val nowMs: () -> Long,
    urgent: Boolean,
    val picked: Boolean,
    val allowPaddedPings: Boolean,
    private val withdrawn: (HostReach) -> Boolean,
) {
    var skipped = urgent
        private set
    var draining = false
        private set
    var cancelled = false
        private set
    /** An eligible pick that became visible only after the comparison dial renewed its grants. */
    var renewedPick: String? = null
    var opening: Job? = null
    var beside: Job? = null
    private var asking: Job? = null
    val finished = CompletableDeferred<Unit>()
    private val relays = mutableMapOf<Transport, HostReach.Relay>()
    private val discarded = mutableSetOf<String>()
    private val withdrawnPaths = mutableSetOf<String>()
    private val dialing = mutableSetOf<String>()

    fun willDial(endpoints: List<RelayEndpoint>) {
        for (endpoint in endpoints) if (endpoint.sendsToken) dialing.add(endpoint.origin)
    }

    /** Null if unaffected. A barred dial may not have a transport to close yet. */
    fun barredBy(regions: RelayRegionService): List<Transport>? {
        val barred = relays.filterValues { regions.bars(it) }.keys.toList()
        return barred.takeIf { it.isNotEmpty() || (opening?.isActive == true && dialing.any(regions::isBarred)) }
    }

    /** Match the socket first: a probe beside the session may use the very same relay. */
    fun track(transport: Transport, reach: HostReach) {
        if (reach is HostReach.Relay) relays[transport] = reach
    }

    fun discard(transport: Transport): Boolean {
        val reach = relays.remove(transport) ?: return false
        discarded.add(reach.pathKey)
        return true
    }

    /** Detach just the disallowed probes. Their caller closes the sockets outside the channel lock. */
    fun withdrawRelays(): List<Transport> {
        val removed = relays.filterValues { withdrawn(it) }
        for ((transport, reach) in removed) {
            withdrawnPaths.add(reach.pathKey)
            discard(transport)
        }
        return removed.keys.toList()
    }

    // A drain also discards the trial but does not revoke permission to use the relay.
    fun wasWithdrawn(reach: HostReach): Boolean = reach.pathKey in withdrawnPaths || withdrawn(reach)

    fun accepts(reach: HostReach): Boolean = reach.pathKey !in discarded && !withdrawn(reach)

    /** The session must leave. Keep the handshakes ready to use, including any already timed. */
    fun skip(drain: Boolean = false) {
        skipped = true
        draining = draining || drain
        beside?.cancel()
        asking?.cancel()
    }

    fun cancel() {
        cancelled = true
        opening?.cancel()
        asking?.cancel()
    }

    suspend fun run(
        current: PathRef,
        paths: List<TrialPath>,
        own: TrialPath?,
        burst: (() -> Double)?,
        backlog: Boolean,
    ) {
        try {
            coroutineScope {
                val work = coroutineContext[Job]
                synchronized(lock) {
                    if (skipped || cancelled) return@coroutineScope
                    asking = work
                }
                if (backlog) {
                    val best = synchronized(lock) {
                        times.rank(paths.map { it.path }.filter { times.mayTry(it.key) }).take(MAX_TRIALS)
                    }
                    for (path in paths) if (path.path in best) launch { tryPath(path) }
                } else {
                    val timed = synchronized(lock) {
                        paths.filter { times.unsure(it.path.key) && (own != null || times.beats(it.path, current, it.path)) }
                    }
                    if (timed.isEmpty() && own == null) return@coroutineScope
                    // Keep the other candidates open while the timed ones answer.
                    for (path in paths) if (path !in timed) {
                        coroutineContext.ensureActive()
                        path.pings.ask(1)
                    }
                    val here = own?.let { launch { timePath(it, burst) } }
                    timed.map { launch { timePath(it, null) } }.joinAll()
                    // No need to wait if we would move even with no loss here.
                    val wouldMove = synchronized(lock) {
                        paths.any { it.path.key !in discarded && times.beats(it.path, current, current) }
                    }
                    if (wouldMove) here?.cancel()
                }
            }
        } catch (e: CancellationException) {
            coroutineContext.ensureActive()
            if (synchronized(lock) { !cancelled && !skipped }) throw e
        } finally {
            synchronized(lock) { asking = null }
        }
    }

    private suspend fun tryPath(path: TrialPath) = path.listen { replies ->
        val key = path.path.key
        var rtt = synchronized(lock) { times.least(key) ?: path.channel.handshakeMs }
        val before = path.channel.received
        val start = nowMs()
        for (pad in TRIAL_PADS) {
            coroutineContext.ensureActive()
            if (!path.pings.ask(pad) { replies.trySend(nowMs()) }) return@listen
        }
        val open = withTimeoutOrNull(TRIAL_TIMEOUT_MS) {
            repeat(TRIAL_PADS.size) { i ->
                val at = replies.receiveCatching().getOrNull() ?: return@withTimeoutOrNull false
                if (i == 0) rtt = minOf(rtt, (at - start).toDouble())
            }
            true
        }
        // On timeout what arrived so far is the measurement. A closed connection tells nothing.
        if (open == false) return@listen
        val came = (path.channel.received - before) * 1000.0
        val took = (nowMs() - start).toDouble()
        val likely = came / maxOf(1.0, rtt, took - TRIAL_ROUND_TRIPS * rtt)
        val seen = minOf(likely, came / maxOf(1.0, took - rtt))
        synchronized(lock) {
            if (!cancelled && !skipped && key !in discarded) times.carries(key, likely, seen)
        }
    }

    private suspend fun timePath(path: TrialPath, burst: (() -> Double)?) = path.listen { replies ->
        val took = arrayListOf(path.channel.handshakeMs)
        val sent = ArrayDeque<Long>()
        var left = TIMED_PINGS
        var behind = 0
        fun held(ms: Double) = ms > roundTrips(took).usual + PathTimes.HELD_UP_MS
        fun late() = sent.isNotEmpty() && held((nowMs() - sent.first()).toDouble())
        val open = withTimeoutOrNull(TIMED_MS) {
            // A null tick asks for one ping. An answer gives the time it arrived.
            val ticker = launch {
                while (true) {
                    delay(TIMED_GAP_MS)
                    replies.trySend(null)
                }
            }
            try {
                replies.trySend(null)
                for (at in replies) {
                    coroutineContext.ensureActive()
                    if (at == null) {
                        if (left == 0 || late()) continue
                        left--
                        sent.addLast(nowMs())
                        if (!path.pings.ask(1) { replies.trySend(nowMs()) }) return@withTimeoutOrNull false
                        continue
                    }
                    val ms = (at - sent.removeFirst()).toDouble()
                    // Replies queued behind a delayed one are not independent losses.
                    if (behind > 0) behind-- else {
                        if (held(ms)) behind = sent.size
                        took.add(ms)
                    }
                    val limit = roundTrips(took).usual + PathTimes.HELD_UP_MS
                    val heldCount = took.count { it > limit }
                    val enough = took.size >= PathTimes.WAITS_LEAST && (heldCount == 0 || heldCount >= PathTimes.HELD_UP_SURE)
                    if (enough || (left == 0 && sent.isEmpty())) return@withTimeoutOrNull true
                }
                false
            } finally {
                ticker.cancel()
            }
        }
        if (behind == 0 && late()) took.add((nowMs() - sent.first()).toDouble())
        coroutineContext.ensureActive()
        synchronized(lock) {
            if (cancelled || skipped || path.path.key in discarded) return@synchronized
            if ((burst?.invoke() ?: 0.0) >= PathTimes.BURST_BYTES) times.disturbed(path.path.key)
            else if (open != false) times.answers(path.path.key, took)
        }
    }
}
