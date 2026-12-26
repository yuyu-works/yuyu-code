package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import java.util.concurrent.atomic.AtomicBoolean

/** One local line per open and one per punch. Only enum names and numbers may enter a line. */
class RdDesktopTrace(
    automatic: Boolean,
    network: Network,
    private val now: () -> Long,
    private val write: (String) -> Unit,
) {
    enum class Network { WIFI, CELLULAR, VPN, ETHERNET, OTHER, UNKNOWN }
    enum class Result { PICTURE, FAILED, CANCELLED, DISCONNECTED, REFUSED, TIMEOUT }
    enum class Stage {
        GRANT, CONSENT, PREPARE, NODE_JOIN, NODE_HELLO, CONTROL, VIDEO, READY, RPC,
    }

    private val start = now()
    private val context = "network=$network retry=${if (automatic) 1 else 0}"
    private val done = AtomicBoolean()
    private val steps = mutableListOf<String>()
    @Volatile private var route: RemoteDesktopRouteKind? = null
    @Volatile private var latest: Punch? = null

    fun route(value: RemoteDesktopRouteKind?) { route = value }

    @Synchronized fun step(stage: Stage) {
        if (!done.get()) steps.add("${stage}_ms=${now() - start}")
    }

    @Synchronized internal fun started(way: RdWay) {
        if (!done.get()) steps.add("${way}_start_ms=${now() - start}")
    }

    @Synchronized internal fun ended(way: RdWay, failed: Enum<*>? = null) {
        if (done.get()) return
        steps.add("${way}_end_ms=${now() - start}")
        if (failed != null) steps.add("${way}_failure=${failed.name}")
    }

    internal fun punch(): Punch = Punch().also { latest = it }

    fun finish(result: Result, error: HostRpcException? = null) {
        if (!done.compareAndSet(false, true)) return
        val times = synchronized(this) { steps.joinToString(" ") }
        val line = buildString {
            append("VIEWER $context result=$result route=${route?.name ?: "NONE"} total_ms=${now() - start}")
            if (times.isNotEmpty()) append(" $times")
            latest?.let { append(" ${it.summary()}") }
            if (error != null) {
                val failure = when (error.code) {
                    "permission_denied", "forbidden", "unauthorized" -> "DENIED"
                    "timeout" -> "TIMEOUT"
                    "busy" -> "BUSY"
                    "host_offline" -> "OFFLINE"
                    "restricted" -> "RESTRICTED"
                    "unsupported" -> "UNSUPPORTED"
                    else -> "OTHER"
                }
                append(" error=$failure")
            }
            error?.dataLaneAttempts?.let { append(" direct=${it.direct} punch=${it.p2p} relay=${it.relay}") }
        }
        runCatching { write(line) }
    }

    private enum class Kind { HOST, SRFLX, PRFLX, RELAY, OTHER }

    inner class Punch internal constructor() {
        private val begin = now()
        private val localCounts = IntArray(Kind.entries.size)
        private val remoteCounts = IntArray(Kind.entries.size)
        private var offer = -1L
        private var answer = -1L
        private var fromHost = false
        private var outcome: String? = null

        @Synchronized internal fun offered() { offer = now() - begin }
        @Synchronized internal fun answered() { answer = now() - begin }
        @Synchronized internal fun hostClosed() { fromHost = true }

        @Synchronized internal fun candidate(line: String, local: Boolean) {
            val parts = line.trim().split(Regex("\\s+"), limit = 9)
            val kind = if (parts.size < 8 || parts[6] != "typ") Kind.OTHER
                else Kind.entries.firstOrNull { it.name.equals(parts[7], ignoreCase = true) } ?: Kind.OTHER
            val counts = if (local) localCounts else remoteCounts
            counts[kind.ordinal]++
        }

        @Synchronized internal fun summary(): String = buildString {
            append("local=${localCounts.sum()} remote=${remoteCounts.sum()}")
            for (kind in Kind.entries) {
                val i = kind.ordinal
                if (localCounts[i] > 0) append(" local_${kind.name}=${localCounts[i]}")
                if (remoteCounts[i] > 0) append(" remote_${kind.name}=${remoteCounts[i]}")
            }
            append(" offer_ms=$offer answer_ms=$answer")
            outcome?.let { append(" $it") }
        }

        internal fun finish(reason: P2pFailureReason? = null, cancelled: Boolean = false) {
            val line = synchronized(this) {
                if (outcome != null) return
                val side = when {
                    reason == null -> "NONE"
                    fromHost -> "HOST"
                    else -> "CLIENT"
                }
                val why = if (cancelled) "CANCELLED" else reason?.name ?: "OPEN"
                outcome = "side=$side reason=$why punch_ms=${now() - begin}"
                "PUNCH $context ${summary()}"
            }
            runCatching { write(line) }
        }
    }
}
