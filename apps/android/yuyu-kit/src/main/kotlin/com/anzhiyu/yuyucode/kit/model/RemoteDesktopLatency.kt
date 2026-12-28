package com.anzhiyu.yuyucode.kit.model

/** Session heartbeats and local monotonic time, in milliseconds. */
class RemoteDesktopLatency {
    private val out = linkedMapOf<Int, Long>()
    private var waited = 0L
    private var slowAnswers = 0
    private var calmSince: Long? = null

    /** Round-trip time from matching replies only. The overlay also counts time still waiting. */
    var smoothedMs: Double? = null
        private set
    val shownMs: Double? get() = smoothedMs?.let { maxOf(it, waited.toDouble()) }
    var isPoor = false
        private set

    fun sent(id: Int, now: Long) {
        out[id] = now
        look(now)
    }

    fun answered(id: Int, now: Long) {
        val sent = out[id] ?: return
        out.keys.removeAll { it <= id }
        val sample = (now - sent).coerceAtLeast(0).toDouble()
        val delay = smoothedMs?.let { it * 0.7 + sample * 0.3 } ?: sample
        smoothedMs = delay
        slowAnswers = if (delay > 200) slowAnswers + 1 else 0
        look(now)
    }

    fun look(now: Long) {
        // Computers that predate the heartbeat never reply, even on an excellent network.
        if (smoothedMs == null) return
        waited = out.values.firstOrNull()?.let { now - it } ?: 0L
        if ((shownMs ?: return) > 200) {
            calmSince = null
            if (slowAnswers >= 3 || waited >= 4000) isPoor = true
        } else {
            val since = calmSince ?: now
            calmSince = since
            if (now - since >= 5000) isPoor = false
        }
    }
}
