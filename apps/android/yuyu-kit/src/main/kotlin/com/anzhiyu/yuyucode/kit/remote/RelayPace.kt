package com.anzhiyu.yuyucode.kit.remote

import kotlin.math.ceil
import kotlin.math.pow

/**
 * Main-connection variant of shared/remote/relay-pace.ts. Time is monotonic milliseconds,
 * rate is bytes per millisecond. A caller serializes turns and supplies the time at each step.
 */
internal class RelayPace {
    private data class Ping(val at: Long, val sent: Long, val busyFrom: Double)
    private data class Answer(val ping: Ping, val at: Long, val took: Long, val jump: Double)

    private var pace = START
    private var growth = MAX_GROWTH
    private var grewAt = 0L
    private var held = false
    private var nextAt = Double.NEGATIVE_INFINITY
    private var sent = 0L
    private var busyFrom = Double.NEGATIVE_INFINITY
    private val pings = ArrayDeque<Ping>()
    private var lastPing: Ping? = null
    private val answers = ArrayDeque<Answer>()
    private var usual = Double.POSITIVE_INFINITY
    private var quickest = Double.POSITIVE_INFINITY
    private var slack = LATE_MS
    private var lateFrom: Long? = null
    private var changedAt = Double.NEGATIVE_INFINITY
    private var everFell = false
    private var falling = false

    /** A late timer may also have kept replies waiting. Skip that one check. */
    fun waitMs(now: Long, due: Long?): Long {
        if (due == null && now - nextAt > CATCH_UP_MS) busyFrom = now.toDouble()
        if (due == null || now - due <= CATCH_UP_MS) {
            for (ping in pings) {
                if (now - ping.at <= usual + slack) break
                late(ping, now)
            }
        }
        val oldest = pings.firstOrNull()
        val wait = if (falling && oldest != null && oldest.at < changedAt && now - oldest.at > usual + slack) {
            20.0
        } else nextAt - now
        if (wait <= 0) return 0
        held = true
        return ceil(minOf(wait, 100.0)).toLong()
    }

    /** Fill a padded frame. A ping counts the bytes before this piece, never the piece itself. */
    fun take(left: Int, now: Long, ping: () -> Unit): Int {
        val rate = if (quickest.isInfinite()) START else pace
        val most = (rate * PIECE_MS).coerceIn(MIN_PIECE.toDouble(), 65536.0)
        var size = Integer.highestOneBit(most.toInt())
        while (size > MIN_PIECE && left <= size * 0.75) size /= 2
        val piece = minOf(left, minOf(size, NoiseChannel.MAX_FRAME) - NoiseChannel.HEADER - UInt.SIZE_BYTES)
        nextAt = maxOf(nextAt, now - CATCH_UP_MS.toDouble()) + piece / pace
        if (pingDue(now)) ping()
        sent += piece
        return piece
    }

    private fun pingDue(now: Long): Boolean {
        val previous = lastPing ?: return true
        val close = !everFell || falling || lateFrom != null
        val interval = if (close) 50 else 100
        val bytes = if (close) 8 * 1024 else 16 * 1024
        val waited = now - previous.at
        return waited >= interval && (sent - previous.sent >= bytes || waited > 1_000)
    }

    fun pinged(now: Long) {
        if (now - nextAt > CATCH_UP_MS) busyFrom = now.toDouble()
        val ping = Ping(now, sent, busyFrom)
        pings.addLast(ping)
        lastPing = ping
    }

    fun answered(now: Long) {
        val ping = pings.removeFirstOrNull() ?: return
        val took = now - ping.at
        val last = answers.lastOrNull()
        val jump = if (last == null) 0.0 else took - last.took - (ping.at - last.ping.at) / 2.0
        while (answers.isNotEmpty() && answers.first().at < now - 8_000) answers.removeFirst()
        answers.addLast(Answer(ping, now, took, jump))
        usual = answers.minOf { it.took }.toDouble()
        // Leave half the delay budget for the socket's own outgoing queue.
        slack = LATE_MS + answers.maxOf { it.jump }.coerceIn(0.0, LATE_MS)
        quickest = minOf(quickest, took.toDouble())
        if (took > usual + slack) return late(ping, now)
        lateFrom = null
        if (ping.at < changedAt) return
        falling = false
        if (took > usual + slack / 2) return
        if (held) {
            val ms = minOf(1_000L, now - grewAt)
            pace += minOf(pace, (4 + pace * growth) * (ms / 1000.0))
            growth = minOf(MAX_GROWTH, growth * 2.0.pow(ms / 500.0))
            nextAt = minOf(nextAt, now + maxOf(PIECE_MS, MIN_PIECE / pace))
        }
        held = false
        grewAt = now
        if (!everFell) changedAt = now.toDouble()
    }

    private fun late(ping: Ping, now: Long) {
        if (ping.at < changedAt) return
        val start = lateFrom ?: ping.at.also { lateFrom = it }
        if (ping.at - start < LATE_FOR_MS) return
        val through = gotThrough(now)
        if (through == null) {
            if (pace <= START) return
            pace = START
            changedAt = now.toDouble()
            lateFrom = null
            return
        }
        val last = answers.last()
        val queued = (sent - last.ping.sent) / through - (now - last.at) - quickest
        nextAt = maxOf(nextAt, now + queued.coerceIn(0.0, 2_000.0))
        fall(through, now)
    }

    /** Across a gap a low rate only measures how little the application had to send. */
    private fun gotThrough(now: Long): Double? {
        var best = 0.0
        for (answer in answers) {
            if (answer.at < now - 1500) continue
            val from = answers.lastOrNull { answer.at - it.at >= 500 } ?: continue
            val speed = (answer.ping.sent - from.ping.sent).toDouble() / (answer.at - from.at)
            if (speed > START || from.ping.at >= answer.ping.busyFrom) best = maxOf(best, speed)
        }
        return minOf(pace, best).takeIf { it > 0 }
    }

    fun drained(bytes: Long, since: Long, now: Long) {
        if (since < changedAt || now - since < LATE_FOR_MS || bytes <= 0) return
        val through = bytes.toDouble() / (now - since)
        if (through >= pace) return
        nextAt = now.toDouble()
        fall(through, now)
    }

    private fun fall(through: Double, now: Long) {
        pace = through * 0.9
        growth = maxOf(0.05, growth / 64)
        grewAt = now
        changedAt = nextAt
        busyFrom = nextAt
        lateFrom = null
        everFell = true
        falling = true
    }

    private companion object {
        const val START = 128.0
        const val MAX_GROWTH = 10.0
        const val LATE_MS = 60.0
        const val LATE_FOR_MS = 300L
        const val PIECE_MS = 70.0
        const val MIN_PIECE = 2048
        const val CATCH_UP_MS = 30L
    }
}
