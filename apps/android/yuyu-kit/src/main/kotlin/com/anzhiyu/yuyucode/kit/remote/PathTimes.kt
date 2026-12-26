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

/** A quarter of the samples can still be quick even when most packets get held up. */
internal data class RoundTrips(val usual: Double, val extra: Double, val sure: Boolean)

internal fun roundTrips(took: List<Double>): RoundTrips {
    val usual = took.sorted()[took.size / 4]
    val held = took.map { it - usual }.filter { it > PathTimes.HELD_UP_MS }
    val many = took.size >= PathTimes.WAITS_LEAST
    val often = held.size >= PathTimes.HELD_UP_LEAST
    return RoundTrips(usual, if (many && !often) 0.0 else held.sum() / took.size, many || often)
}

/** The short round trips, carrying capacity and failures of each path, under the channel lock. */
class PathTimes(
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    private data class Wait(val ms: Double, val usual: Double, val at: Long)
    private data class Answer(val extra: Double, val at: Long, val until: Long)
    private data class Carried(val bytesPerSec: Double, val seen: Double?, val at: Long)
    private data class Level(val usual: Double, val own: Double, val known: Double)
    private data class Demand(val rate: Double, val at: Long)

    private val times = HashMap<String, ArrayDeque<Double>>()
    private val waits = HashMap<String, ArrayDeque<Wait>>()
    private val asked = HashMap<String, Answer>()
    private val questioned = HashSet<String>()
    private val carried = HashMap<String, Carried>()
    private val demand = ArrayDeque<Demand>()
    private val leftAt = HashMap<String, Long>()
    private val guessed = HashSet<String>()
    private val doubted = HashMap<String, Double>()
    private val levels = HashMap<String, Level>()
    private val failures = HashMap<String, MutableList<Long>>()
    private val repeatedCooldownUntil = HashMap<String, Long>()

    /** The faster checked time sets the median. The original wait still happened. */
    fun sample(key: String, rttMs: Double, first: Double = rttMs): Boolean {
        if (!rttMs.isFinite() || rttMs < 0.0) return false
        val kept = times.getOrPut(key) { ArrayDeque(PATH_SAMPLES) }
        if (guessed.remove(key)) kept.clear()
        val usual = rtt(key) ?: rttMs
        kept.addLast(minOf(rttMs, doubted.remove(key) ?: rttMs))
        if (kept.size > PATH_SAMPLES) kept.removeFirst()
        val recent = waits.getOrPut(key) { ArrayDeque() }
        recent.addLast(Wait(first, usual, nowMs()))
        if (recent.size > WAITS_KEPT) recent.removeFirst()
        return first - usual > HELD_UP_MS
    }

    fun takeLast(key: String): Double? {
        waits[key]?.removeLastOrNull()
        return times[key]?.removeLastOrNull()
    }

    fun least(key: String): Double? = times[key]?.minOrNull()

    private fun answered(key: String): Double? = asked[key]?.takeIf { nowMs() < it.until }?.extra

    fun extraWait(key: String): Double? = answered(key) ?: ownWait(key)

    /** A lasting rise in RTT is no longer a delay beyond the usual round trip. */
    private fun ownWait(key: String): Double? {
        val recent = waits[key] ?: return null
        val usual = rtt(key) ?: 0.0
        val since = nowMs() - WAITS_MS
        var count = 0
        var held = 0
        var sum = 0.0
        for (wait in recent) {
            if (wait.at < since) continue
            count++
            val extra = wait.ms - maxOf(usual, wait.usual)
            if (extra > HELD_UP_MS) {
                held++
                sum += extra
            }
        }
        if (held < HELD_UP_LEAST) return if (count < WAITS_LEAST) null else 0.0
        return sum / maxOf(count, WAITS_LEAST)
    }

    internal fun answers(key: String, took: List<Double>) {
        val (usual, extra, sure) = roundTrips(took)
        times[key] = ArrayDeque(listOf(usual, usual, usual))
        waits.remove(key)
        guessed.remove(key)
        doubted.remove(key)
        questioned.remove(key)
        val at = nowMs()
        asked[key] = Answer(extra, at, at + (if (sure) ASKED_MS else ASK_AGAIN_MS))
    }

    /** A burst during the trial explains the wait. Keep any earlier answer. */
    internal fun disturbed(key: String) {
        questioned.remove(key)
        val at = nowMs()
        asked[key] = asked[key]?.takeIf { at < it.until }?.copy(at = at)
            ?: Answer(0.0, at, at + ASK_AGAIN_MS)
    }

    internal fun unsure(key: String): Boolean = answered(key) == null

    internal fun question(key: String): Boolean {
        if (asked[key]?.let { nowMs() - it.at < ASK_AGAIN_MS } == true ||
            (rtt(key) ?: 0.0) < NEAR_MS || (answered(key) ?: 0.0) > 0
        ) return false
        questioned.add(key)
        return true
    }

    internal fun inQuestion(key: String): Boolean {
        if (key in questioned || hasRisen(key)) return true
        val own = ownWait(key) ?: 0.0
        if (own == 0.0 || unsure(key)) return own > 0
        val usual = rtt(key) ?: 0.0
        return nowMs() - asked.getValue(key).at >= ASK_AGAIN_MS &&
            isRise(usual + waitCost(key), usual + waitCost(key, own))
    }

    private fun waitCost(key: String, extra: Double? = extraWait(key)): Double =
        (extra ?: 0.0) * (if ((rtt(key) ?: 0.0) < NEAR_MS) 1 else WAIT_WEIGHT)

    /** A relay shares the ends of the best known route. A direct path gets the benefit of the doubt. */
    internal fun heldUp(path: PathRef): Double {
        val jitter = jitterPenalty(path.key)
        val extra = extraWait(path.key)
        if (extra != null) return maxOf(waitCost(path.key, extra), jitter - 2 * extra)
        val least = if (path.relay) times.keys.mapNotNull(::extraWait).minOrNull() else null
        return maxOf((least ?: 0.0) * WAIT_WEIGHT, jitter)
    }

    internal fun carries(key: String, bytesPerSec: Double, seen: Double? = null) {
        carried[key] = Carried(bytesPerSec, seen, nowMs())
    }

    internal fun pace(key: String): Double? =
        carried[key]?.takeIf { nowMs() - it.at < CARRIED_MS }?.bytesPerSec

    internal fun mayTry(key: String): Boolean {
        val known = carried[key] ?: return true
        return pace(key) == null || (known.seen != null && nowMs() - known.at >= TRY_AGAIN_MS)
    }

    /** Decreasing peaks, so a smaller rate survives until the older, higher one expires. */
    internal fun needs(bytesPerSec: Double) {
        val now = nowMs()
        while (demand.isNotEmpty() && now - demand.first().at >= RETURN_MS) demand.removeFirst()
        while (demand.isNotEmpty() && demand.last().rate <= bytesPerSec) demand.removeLast()
        demand.addLast(Demand(bytesPerSec, now))
    }

    private fun overrun(key: String, current: String): Boolean {
        val pace = pace(key) ?: return false
        val enough = minOf(pace(current) ?: Double.POSITIVE_INFINITY, CARRIES_ENOUGH.toDouble())
        val now = nowMs()
        val peak = demand.firstOrNull { now - it.at < RETURN_MS }?.rate ?: 0.0
        return (carried[key]?.seen ?: pace) < minOf(enough, peak * CARRY_RATIO)
    }

    internal fun moved(from: String, to: String, backlog: Boolean) {
        leftAt[from] = nowMs()
        leftAt.remove(to)
        if (backlog) needs((pace(to) ?: 0.0) / CARRY_RATIO)
    }

    internal fun awayFrom(current: String): Boolean {
        val usual = rtt(current) ?: 0.0
        return leftAt.any { (key, at) ->
            nowMs() - at < RETURN_MS + AWAY_COMPARE_MS || (least(key) ?: Double.POSITIVE_INFINITY) < usual
        }
    }

    /** Only a first guess at the RTT survives a change of network. */
    internal fun networkChanged() {
        for ((key, kept) in times) {
            val usual = rtt(key) ?: continue
            kept.clear()
            kept.addLast(usual)
            guessed.add(key)
        }
        val expired = nowMs() - RETURN_MS - AWAY_COMPARE_MS
        leftAt.keys.forEach { leftAt[it] = expired }
        doubted.clear()
        waits.clear()
        asked.clear()
        questioned.clear()
        carried.clear()
        demand.clear()
    }

    /** Returns whether a round trip of [rttMs] is far slower than [key] has been. */
    fun isSlow(key: String, rttMs: Double): Boolean {
        val median = rtt(key) ?: return false
        return rttMs > median * SLOW_RATIO
    }

    /** A session begins on the path, whose median may rise from what it is now. */
    fun began(key: String) {
        leftAt.remove(key)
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
        val known = waitCost(key)
        val own = maxOf(known, waitCost(key, ownWait(key)))
        val was = levels[key]
        fun level(from: Double?, held: Double): Double =
            if (from != null && median + held < from && !isRise(slowest + held, from)) from else median + held
        levels[key] = Level(level(was?.usual, 0.0), level(was?.own, own), level(was?.known, known))
    }

    fun hasRisen(key: String, known: Boolean = false): Boolean {
        val level = levels[key] ?: return false
        val usual = rtt(key) ?: return false
        if (isRise(level.usual, usual)) return true
        return if (known) isRise(level.known, usual + waitCost(key))
        else isRise(level.own, usual + waitCost(key, ownWait(key)))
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
        if (isClearlyBetter(score(path, atMs) ?: return false, from)) return false
        // Set aside the handshake for ranking only. It still counts in the wait history.
        val last = times[path.key]?.removeLastOrNull() ?: return false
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

    private fun scoreAt(path: PathRef, rttMs: Double, atMs: Long, held: Double = heldUp(path)): Double {
        val base = effectiveRtt(rttMs) + held +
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
        return beats(to, from, atMs = atMs)
    }

    /** With [steady], would the outcome change if this path held nothing up? */
    internal fun beats(to: PathRef, from: PathRef, steady: PathRef? = null, atMs: Long = nowMs()): Boolean {
        fun cost(path: PathRef): Double? = rtt(path.key)?.let {
            scoreAt(path, it, atMs, if (path === steady) 0.0 else heldUp(path))
        }
        val toScore = cost(to) ?: return false
        val fromScore = cost(from) ?: return true
        if (overrun(to.key, from.key)) return false
        val lately = leftAt[to.key]?.let { atMs - it < RETURN_MS } == true
        return isClearlyBetter(toScore, fromScore) &&
            (!lately || hasRisen(from.key, known = true) || toScore <= fromScore * RETURN_RATIO)
    }

    internal fun shouldCarry(current: PathRef, paths: List<PathRef>, lastedMs: Long): PathRef? {
        val from = pace(current.key) ?: return null
        if (from >= CARRIES_ENOUGH) return null
        var most = from * CARRY_RATIO
        var best: PathRef? = null
        for (path in paths) {
            val rate = pace(path.key) ?: continue
            if (path.key == current.key || rate < most) continue
            best = path
            most = rate
        }
        if (best != null || lastedMs < UNTRIED_MS) return best
        return rank(paths.filter { it.key != current.key && pace(it.key) == null && rtt(it.key) != null }).firstOrNull()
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
        const val PATH_SAMPLES: Int = 5
        const val SWEET_SPOT_RTT_MS: Double = 150.0
        const val SWEET_SPOT_SLOPE: Double = 0.35
        const val JITTER_THRESHOLD_MS: Double = 80.0
        const val JITTER_WEIGHT: Double = 0.5
        const val MAX_JITTER_PENALTY_MS: Double = 300.0
        const val FAILURE_WINDOW_MS: Long = 600_000L
        const val MAX_FAILURE_DOUBLINGS: Int = 3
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
        const val WORSE_COMPARE_GAP_MS = 30_000L
        const val HOLD_MS = 2_000L
        const val WAITS_KEPT = 60
        const val WAITS_LEAST = 20
        const val HELD_UP_LEAST = 3
        const val WAITS_MS = 60 * 60_000L
        const val HELD_UP_SURE = 5
        const val HELD_UP_MS = 100
        const val WAIT_WEIGHT = 3
        const val LOAD_BYTES = 4 * 1024
        const val BURST_BYTES = 64 * 1024
        const val BACKLOG_MS = 20_000L
        const val BEHIND_MS = 300
        const val NEAR_MS = 30
        const val LATE_MS = 3_000L
        const val CARRY_RATIO = 1.5
        const val CARRIES_ENOUGH = 512 * 1024
        const val CARRIED_MS = 60 * 60_000L
        const val TRY_AGAIN_MS = 10 * 60_000L
        const val UNTRIED_MS = 60_000L
        const val RETURN_MS = 30 * 60_000L
        const val AWAY_COMPARE_MS = 10 * 60_000L
        const val RETURN_RATIO = 0.4
        const val ASKED_MS = RETURN_MS
        const val ASK_AGAIN_MS = 5 * 60_000L
        const val RATE_MS = 8_000L
        const val PROBE_TIMEOUT_MS = 4_000L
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
            return FAILURE_BASE_PENALTY_MS * (1 shl (minOf(MAX_FAILURE_DOUBLINGS, count) - 1)).toDouble()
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
    private val received: () -> Long = { 0L },
    private val relay: Boolean = false,
    private val backlog: () -> Unit = {},
    private val heldUp: (Long) -> Unit = {},
    private val worse: (Long) -> Unit = slow,
) {
    private var unanswered = 0
    private var ahead = 0
    private var from = 0L
    private var more: () -> Double = { 0.0 }
    private var behindMs = 0L
    private var lateSince: Long? = null
    private var wasLate = false
    private var lookedAt: Long? = null
    private var lookedBytes = 0L
    private val rates = ArrayDeque<Double>(2)

    val backlogMs: Long
        get() = when {
            behindMs < PathTimes.BACKLOG_MS -> 0L
            (times.pace(key) ?: 0.0) >= PathTimes.CARRIES_ENOUGH -> 0L
            !relay && (times.rtt(key) ?: 0.0) < PathTimes.NEAR_MS -> 0L
            else -> behindMs
        }

    fun networkChanged() {
        stop()
        lateSince = null
        wasLate = false
        behindMs = 0L
        lookedAt = null
        heldUntilMs = Long.MIN_VALUE
        rates.clear()
    }

    /** How much arrives beyond the stream already coming over the session. */
    fun countMore(): () -> Double {
        val at = nowMs()
        val start = received()
        return {
            val always = if (rates.size < 2) 0.0 else minOf(rates.first(), rates.last())
            received() - start - always * (nowMs() - at) / 1000
        }
    }

    private fun look(now: Long) {
        val last = lookedAt
        if (last != null) {
            if (now - last < PathTimes.RATE_MS) return
            val rate = (from - lookedBytes) * 1000.0 / (now - last)
            if (rates.size == 2) rates.removeFirst()
            rates.addLast(rate)
            times.needs(rate)
        }
        lookedAt = now
        lookedBytes = from
    }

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
            ahead = unanswered
            from = received()
            more = countMore()
            held = now < heldUntilMs
            look(now)
        }
        unanswered++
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

    /** An older host omits [behind]. One ping can slip past its queue, but rarely two. */
    fun pong(behind: Long? = null) {
        if (unanswered > 0) unanswered--
        val sentAt = sentAtMs ?: return
        if (ahead > 0) {
            ahead--
            return
        }
        val now = nowMs()
        val ms = maxOf(0L, now - sentAt).toDouble()
        val usual = times.rtt(key)
        val late = received() - from >= PathTimes.LOAD_BYTES && usual != null && ms >= usual + PathTimes.BEHIND_MS
        if (late) lateSince = lateSince ?: sentAt else if (!wasLate) lateSince = null
        wasLate = late
        behindMs = behind ?: lateSince?.let { now - it } ?: 0L
        if (behindMs >= PathTimes.BACKLOG_MS) {
            rates.maxOrNull()?.let { times.carries(key, it) }
            if (backlogMs > 0) backlog()
        }
        val extra = more()
        val loaded = behindMs >= PathTimes.LATE_MS || extra >= PathTimes.LOAD_BYTES
        val checked = first
        if (checked != null) {
            held = held || loaded
            return settle(checked, ms)
        }
        stop()
        if (held) return
        if (loaded && usual != null && ms > usual) {
            if (behindMs < PathTimes.LATE_MS && extra < PathTimes.BURST_BYTES && ms - usual > PathTimes.HELD_UP_MS) {
                heldUp(sentAt)
            }
            return
        }
        if (times.isSlow(key, ms)) return check(RoundTrip(sentAt, ms))
        judge(sentAt, times.sample(key, ms))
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
        val delayed = isKnown && times.sample(key, faster, trip.ms)
        if (trip.isHandshake) times.began(key)
        stop()
        if (isKnown) judge(trip.sentAtMs, delayed && !trip.isHandshake, isSlow)
    }

    private fun judge(since: Long, delayed: Boolean, isSlow: Boolean = false) {
        val risen = times.hasRisen(key)
        if (delayed) heldUp(since)
        if (risen) worse(since) else if (isSlow) slow(since)
    }

    companion object {
        /**
         * How long after something long went over a path a ping may still wait behind more of it:
         * longer than a host that takes something long goes between the pings it sends meanwhile.
         */
        const val HOLD_MS: Long = PathTimes.HOLD_MS
    }
}
