package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job

/**
 * A path to a host as ranking knows it: its unique key, whether it goes through a relay,
 * and an optional server-reported load penalty in milliseconds for relay paths.
 */
data class PathRef(
    val key: String,
    val relay: Boolean,
    val penaltyMs: Int = 0,
) {
    constructor(reach: HostReach, penaltyMs: Int = 0) : this(
        key = reach.pathKey,
        relay = reach.isRelay,
        penaltyMs = if (reach.isRelay) penaltyMs else 0,
    )
}

/**
 * Tracks round-trip latency samples and recent failures per path to a host, and decides ranking
 * and path switches using composite stability scoring:
 * - Each path's base latency is the median of its last 5 RTT samples (compressed inside the 150 ms
 *   sweet spot by 0.35x and linear above 150 ms);
 * - Jitter (`max - median` above 80 ms) adds `0.5 * (jitter - 80)` capped at 300 ms;
 * - Relay paths include server-reported `penaltyMs`;
 * - Recent failures within 10 minutes add fixed-step penalties (1 -> +120, 2 -> +240, 3+ -> +480)
 *   and trigger a 90 s single-drop cooldown or 15 min repeated-failure cooldown (>= 2 in 10 min);
 * - Direct paths divide composite score by `1.2` so direct wins when close to a relay;
 * - Healthy switches require both `toScore <= fromScore * 0.7` and `fromScore - toScore >= 25.0`;
 * - A handshake that alone keeps a path from being switched to may only have been held up: see [doubt].
 */
class PathTimes(
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    private val times = HashMap<String, ArrayDeque<Double>>()
    /** Samples set aside until the path's next one, as they may have been held up. */
    private val doubted = HashMap<String, Double>()
    /** What each path's median was when the session settled on it, from which it may rise. */
    private val levels = HashMap<String, Double>()
    private val failures = HashMap<String, MutableList<Long>>()
    private val repeatedCooldownUntil = HashMap<String, Long>()

    /** Records an RTT sample (ms) for [key]. The faster counts of one that was in [doubt] and the next. */
    fun sample(key: String, rttMs: Double) {
        if (!rttMs.isFinite() || rttMs < 0.0) return
        val kept = times.getOrPut(key) { ArrayDeque(SAMPLES) }
        kept.addLast(minOf(rttMs, doubted.remove(key) ?: rttMs))
        if (kept.size > SAMPLES) kept.removeFirst()
    }

    /** Takes back the last sample of [key], which is to be checked; null when it has none. */
    fun takeLast(key: String): Double? = times[key]?.removeLastOrNull()

    /** Returns whether a round trip of [rttMs] is far slower than [key] has been. */
    fun isSlow(key: String, rttMs: Double): Boolean {
        val median = rtt(key) ?: return false
        return rttMs > median * SLOW_RATIO
    }

    /** A session begins on the path, whose median may rise from what it is now. */
    fun began(key: String) {
        levels.remove(key)
        settled(key)
    }

    /**
     * A comparison left the session on the path, whose median may rise from what it is now. A lower
     * one replaces what it could rise from only once every sample is far below that: where round
     * trips jitter, the median dips by chance now and then, and would soon seem to have risen again.
     */
    fun settled(key: String) {
        val slowest = times[key]?.maxOrNull() ?: return
        val median = rtt(key) ?: return
        val level = levels[key]
        if (level != null && median < level && !isRise(slowest, level)) return
        levels[key] = median
    }

    /** Whether the path has become far slower than when the session settled on it. */
    fun hasRisen(key: String): Boolean {
        val level = levels[key] ?: return false
        return isRise(level, rtt(key) ?: return false)
    }

    /** Whether a round trip that went from [from] to [to] got far slower. */
    private fun isRise(from: Double, to: Double): Boolean = to > from * RISE_RATIO && to - from > RISE_MS

    /** Records a path drop, failure, or timeout at [atMs], updating drop and repeated cooldowns. */
    fun failed(key: String, atMs: Long = nowMs()) {
        val existingUntil = repeatedCooldownUntil[key]
        if (existingUntil != null && atMs >= existingUntil) {
            repeatedCooldownUntil.remove(key)
        }
        val kept = retainedFailures(key, atMs).toMutableList()
        kept.add(atMs)
        failures[key] = kept
        val inWindow = kept.count { recorded ->
            val age = atMs - recorded
            age in 0L..FAILURE_WINDOW_MS
        }
        if (inWindow >= 2) {
            val until = atMs + REPEATED_FAILURE_COOLDOWN_MS
            val prev = repeatedCooldownUntil[key]
            repeatedCooldownUntil[key] = if (prev != null) maxOf(prev, until) else until
        }
    }

    /** Clears recorded path failures and cooldowns (e.g. after a network change or manual retry). */
    fun clearFailures() {
        failures.clear()
        repeatedCooldownUntil.clear()
    }

    /** Returns the median of recent RTT samples (ms) for [key], or null before the first sample. */
    fun rtt(key: String): Double? {
        val kept = times[key]
        if (kept.isNullOrEmpty()) return null
        val sorted = kept.sorted()
        val mid = sorted.size / 2
        return if (sorted.size % 2 == 1) sorted[mid] else (sorted[mid - 1] + sorted[mid]) / 2.0
    }

    /** Returns the jitter penalty derived from recent RTT samples on [key]. */
    fun jitterPenalty(key: String): Double {
        val kept = times[key]
        if (kept.isNullOrEmpty()) return 0.0
        return Companion.jitterPenalty(kept)
    }

    /** Returns the number of failures recorded for [key] within [FAILURE_WINDOW_MS] (10 min). */
    fun recentFailureCount(key: String, atMs: Long = nowMs()): Int =
        retainedFailures(key, atMs).count { recorded ->
            val age = atMs - recorded
            age in 0L..FAILURE_WINDOW_MS
        }

    /** Returns true when >= 2 failures within [FAILURE_WINDOW_MS] keep a 15-minute cooldown active. */
    fun isRepeatedFailureCoolingDown(key: String, atMs: Long = nowMs()): Boolean {
        val until = repeatedCooldownUntil[key] ?: return false
        return atMs < until
    }

    /**
     * Returns true when [key] should be deprioritized on reconnect: within 90 s of its last failure,
     * or within 15 min of a repeated failure (>= 2 failures within 10 min).
     */
    fun isCoolingDown(key: String, atMs: Long = nowMs()): Boolean {
        if (isRepeatedFailureCoolingDown(key, atMs)) return true
        val last = retainedFailures(key, atMs).lastOrNull() ?: return false
        val age = atMs - last
        return age in 0L until RECENT_DROP_COOLDOWN_MS
    }

    /**
     * After a comparison that did not move to [path]: true, setting its last sample aside, when that
     * alone kept the session from moving there from [current]. The path did well enough before it, or
     * was never timed and may yet, so the handshake may only have been held up.
     */
    fun doubt(path: PathRef, current: PathRef, atMs: Long = nowMs()): Boolean {
        val from = score(current, atMs) ?: return false
        val last = takeLast(path.key) ?: return false
        val hoped = score(path, atMs) ?: scoreAt(path, 0.0, atMs)
        if (isClearlyBetter(hoped, from)) {
            doubted[path.key] = last
            return true
        }
        times[path.key]?.addLast(last)
        return false
    }

    /** Computes the composite stability score (lower is better), or null when [path] has no samples. */
    fun score(path: PathRef, atMs: Long = nowMs()): Double? = rtt(path.key)?.let { scoreAt(path, it, atMs) }

    private fun scoreAt(path: PathRef, rttMs: Double, atMs: Long): Double {
        val base = effectiveRtt(rttMs) +
            jitterPenalty(path.key) +
            failurePenalty(recentFailureCount(path.key, atMs))
        if (path.relay) {
            val loadPenalty = if (path.penaltyMs > 0) path.penaltyMs.toDouble() else 0.0
            return base + loadPenalty
        }
        return base / NO_RELAY_MARGIN
    }

    /** Orders [paths] from best composite score to worst; unmeasured paths come last in input order. */
    fun rank(paths: List<PathRef>, atMs: Long = nowMs()): List<PathRef> {
        data class Entry(val path: PathRef, val order: Int, val score: Double?)
        return paths.mapIndexed { order, path -> Entry(path, order, score(path, atMs)) }
            .sortedWith { a, b ->
                when {
                    a.score != null && b.score != null && a.score != b.score -> a.score.compareTo(b.score)
                    a.score == null && b.score != null -> 1
                    a.score != null && b.score == null -> -1
                    else -> a.order.compareTo(b.order)
                }
            }
            .map { it.path }
    }

    /**
     * Returns whether to switch from [from] to [to]: always switch off a failing path, or switch
     * between healthy paths only when composite score improves by both [MOVE_RATIO] and [MIN_MOVE_GAIN].
     */
    fun shouldMove(from: PathRef, to: PathRef, failing: Boolean, atMs: Long = nowMs()): Boolean {
        if (to.key == from.key) return false
        if (failing) return true
        val toScore = score(to, atMs) ?: return false
        val fromScore = score(from, atMs) ?: return true
        return isClearlyBetter(toScore, fromScore)
    }

    /** Whether the session would leave a path that scores [current] for [path], if that took [rttMs]. */
    fun isWorthMoving(path: PathRef, rttMs: Double, current: Double, atMs: Long = nowMs()): Boolean =
        isClearlyBetter(scoreAt(path, rttMs, atMs), current)

    /** Whether a path's score beats the current one's by enough to move there. */
    private fun isClearlyBetter(score: Double, current: Double): Boolean =
        score <= current * MOVE_RATIO && current - score >= MIN_MOVE_GAIN

    private fun retainedFailures(key: String, atMs: Long): List<Long> =
        (failures[key] ?: emptyList()).filter { recorded ->
            val age = atMs - recorded
            age in 0L..REPEATED_FAILURE_COOLDOWN_MS
        }

    companion object {
        const val SAMPLES: Int = 5
        const val SWEET_SPOT_RTT_MS: Double = 150.0
        const val SWEET_SPOT_SLOPE: Double = 0.35
        const val JITTER_THRESHOLD_MS: Double = 80.0
        const val JITTER_WEIGHT: Double = 0.5
        const val MAX_JITTER_PENALTY_MS: Double = 300.0
        const val FAILURE_WINDOW_MS: Long = 600_000L
        const val MAX_DOUBLINGS: Int = 3
        const val FAILURE_BASE_PENALTY_MS: Double = 120.0
        const val RECENT_DROP_COOLDOWN_MS: Long = 90_000L
        const val REPEATED_FAILURE_COOLDOWN_MS: Long = 900_000L
        const val NO_RELAY_MARGIN: Double = 1.2
        const val MOVE_RATIO: Double = 0.7
        const val MIN_MOVE_GAIN: Double = 25.0
        /** Two pings in a row over this many times the median make the device compare its paths. */
        const val SLOW_RATIO: Double = 2.0
        /**
         * So does a median over this many times what it was when the session settled on the path. No
         * single ping shows a path that slows bit by bit, or to less than twice as long.
         */
        const val RISE_RATIO: Double = 1.5
        /** How much more than it was that median has to be as well, or the jitter of a near path would do. */
        const val RISE_MS: Double = 40.0
        /** Minimum cooldown between slow-ping path comparisons (2 minutes). */
        const val SLOW_COMPARE_GAP_MS: Long = 120_000L
        /** How long after a comparison the paths it left in doubt are tried again (10 s). */
        const val COMPARE_AGAIN_MS: Long = 10_000L

        /** Compresses latency differences inside the 150 ms sweet spot, leaving higher RTT linear. */
        fun effectiveRtt(ms: Double): Double {
            val clamped = maxOf(0.0, ms)
            return if (clamped <= SWEET_SPOT_RTT_MS) {
                clamped * SWEET_SPOT_SLOPE
            } else {
                SWEET_SPOT_RTT_MS * SWEET_SPOT_SLOPE + (clamped - SWEET_SPOT_RTT_MS)
            }
        }

        /** Fixed-step failure penalty: 0 -> 0, 1 -> 120, 2 -> 240, 3+ -> 480. */
        fun failurePenalty(count: Int): Double {
            if (count <= 0) return 0.0
            return FAILURE_BASE_PENALTY_MS * (1 shl (minOf(MAX_DOUBLINGS, count) - 1)).toDouble()
        }

        /** Jitter penalty from recent RTT samples: half of `(max - median - 80)`, capped at 300. */
        fun jitterPenalty(samples: Collection<Double>): Double {
            if (samples.isEmpty()) return 0.0
            val sorted = samples.sorted()
            val mid = sorted.size / 2
            val median = if (sorted.size % 2 == 1) sorted[mid] else (sorted[mid - 1] + sorted[mid]) / 2.0
            val maxSample = sorted.last()
            val jitter = maxOf(0.0, maxSample - median)
            return if (jitter > JITTER_THRESHOLD_MS) {
                minOf(MAX_JITTER_PENALTY_MS, (jitter - JITTER_THRESHOLD_MS) * JITTER_WEIGHT)
            } else {
                0.0
            }
        }

        /**
         * Returns the cooldown delay (ms) before running a path compare triggered by a slow ping:
         * waits until [gapMs] has elapsed since [lastCompareAtMs], the last one that slow pings asked
         * for, or 0 ms when ready.
         */
        fun slowCompareDelayMs(
            lastCompareAtMs: Long?,
            nowMs: Long,
            gapMs: Long = SLOW_COMPARE_GAP_MS,
        ): Long {
            val last = lastCompareAtMs ?: return 0L
            return maxOf(0L, last + gapMs - nowMs)
        }
    }
}

/**
 * The pings that time the path a session is on. A slow one may only have been held up, so another
 * goes at once and the faster of the two counts, which is the first once the second has taken as
 * long. The handshake a session begins with is checked so as well, slow or not: of a new path there
 * is nothing else to go by. Guarded by the channel's lock, as [times] is.
 */
internal class PathPings(
    private val times: PathTimes,
    private val key: String,
    private val nowMs: () -> Long,
    /** Sends a ping. False when the connection takes no more. */
    private val send: () -> Boolean,
    /** Does something after so many milliseconds. */
    private val later: (Long, () -> Unit) -> Unit,
    /** Two in a row were slow, or the path has risen: the ping that showed it went at that time. */
    private val slow: (Long) -> Unit,
) {
    private class RoundTrip(val sentAtMs: Long, val ms: Double, val isHandshake: Boolean = false) {
        val checked = CompletableDeferred<Unit>()
    }

    /** When the ping went whose answer is awaited. */
    private var sentAtMs: Long? = null
    /** Whether that answer may have waited behind something long, and until when others may. */
    private var held = false
    private var heldUntilMs = Long.MIN_VALUE
    /** The slow ping, or the handshake, that one checks. */
    private var first: RoundTrip? = null

    /** The check under way, which a comparison waits for so as not to go by a stall. */
    val checking: Job?
        get() = first?.checked

    /** The session begins, its handshake being the path's last sample. */
    fun begin() {
        times.takeLast(key)?.let { check(RoundTrip(nowMs(), it, isHandshake = true)) }
    }

    /** Sends a ping, whose answer comes after that to any still awaited. Returns what [send] does. */
    fun ping(): Boolean {
        if (sentAtMs == null) {
            val now = nowMs()
            sentAtMs = now
            held = now < heldUntilMs
        }
        return send()
    }

    /**
     * Something long goes over the path, either way: a part of it came, or the host pinged, as it does
     * while it takes one. Pings and their answers wait behind it, so a slow one tells nothing.
     */
    fun hold() {
        held = true
        heldUntilMs = nowMs() + HOLD_MS
    }

    /** An answer came. */
    fun pong() {
        val sentAt = sentAtMs ?: return
        val ms = maxOf(0L, nowMs() - sentAt).toDouble()
        val checked = first
        if (checked != null) return settle(checked, ms)
        stop()
        if (held) return
        if (times.isSlow(key, ms)) return check(RoundTrip(sentAt, ms))
        times.sample(key, ms)
        if (times.hasRisen(key)) slow(sentAt)
    }

    /** Lets a comparison that waits for the check go ahead, as the path may be failing. */
    fun stopWaiting() {
        first?.checked?.complete(Unit)
    }

    /** Times nothing more until the next ping. */
    fun stop() {
        val checked = first
        sentAtMs = null
        first = null
        checked?.checked?.complete(Unit)
    }

    /** Checks [trip] by a ping that goes now and is waited for no longer than that took. */
    private fun check(trip: RoundTrip) {
        first = trip
        later(trip.ms.toLong()) { if (first === trip) settle(trip, trip.ms) }
        ping()
    }

    /** The ping that checks [trip] took [ms], or has gone as long without an answer. */
    private fun settle(trip: RoundTrip, ms: Double) {
        val faster = minOf(ms, trip.ms)
        val isSlow = times.isSlow(key, faster)
        // Of two slow ones nothing is known when the second waited behind something long.
        val isKnown = !isSlow || !held
        if (isKnown) times.sample(key, faster)
        if (trip.isHandshake) times.began(key)
        stop()
        if (isKnown && (isSlow || times.hasRisen(key))) slow(trip.sentAtMs)
    }

    companion object {
        /**
         * How long after something long went over a path a ping may still wait behind more of it:
         * longer than a host that takes something long goes between the pings it sends meanwhile.
         */
        const val HOLD_MS: Long = 2_000L
    }
}
