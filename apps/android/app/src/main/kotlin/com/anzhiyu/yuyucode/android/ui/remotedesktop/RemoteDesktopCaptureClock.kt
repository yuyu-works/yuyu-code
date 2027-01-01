package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants.KEYFRAME_RECOVERY_MIN_GAP_MS
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** Translate a display interruption into the host's capture clock, shared by video and legacy RPC. */
internal class RemoteDesktopCaptureClock(private val elapsedNanos: () -> Long) {
    // All three transports carry the capture sequence. Its boundary outlives video stream changes.
    private var retiredThrough = -1L
    private var lastUs = 0L
    private var offsetUs: Long? = null
    private var afterUs: Long? = null
    private var undatedAfterUs = 0L
    private var checkSeq: UInt? = null
    private var checkUs: Long? = null
    var retryAtMs = 0L
        private set

    fun reset() {
        retiredThrough = -1L
        lastUs = 0L
        offsetUs = null
        afterUs = null
        undatedAfterUs = 0L
        checkSeq = null
        checkUs = null
        retryAtMs = 0L
    }

    /** Unlike an interruption this drops nothing: pictures go on, and [answers] picks out the newer ones. */
    fun check(received: UInt?) {
        checkSeq = received
        checkUs = offsetUs?.let { nowUs() - it }
    }

    /** Whether a drawn picture was captured after [check]. Hosts without timestamps go by arrival. */
    fun answers(seq: UInt, capturedUs: Long): Boolean {
        val received = checkSeq
        val limit = checkUs
        return (received == null || seq > received) && (limit == null || capturedUs <= 0L || capturedUs > limit)
    }

    fun locked(afterSeq: Long?) {
        if (afterSeq != null) retiredThrough = maxOf(retiredThrough, afterSeq)
    }

    fun retired(seq: UInt): Boolean = seq.toLong() <= retiredThrough

    fun interrupted(code: String): Boolean {
        if (code != "display_asleep" && code != "no_active_display") return false
        interrupted()
        return true
    }

    fun interrupted(): Boolean {
        // A ready notice or the return of the same display does not make an in-flight picture fresh.
        val now = nowUs()
        afterUs = offsetUs?.let { now - it }
        // Let old packets drain before falling back to an untimed keyframe.
        undatedAfterUs = now + 3_000_000L
        return afterUs != null
    }

    fun accepts(kind: RemoteDesktopFrameKind, capturedUs: Long): Boolean {
        if (kind == RemoteDesktopFrameKind.CONFIG) return true
        // Older Windows hosts restart the clock when capture restarts. Count rejected samples too.
        if (capturedUs > 0) {
            if (capturedUs < lastUs) {
                afterUs = null
                offsetUs = null
                checkUs = null
            }
            lastUs = capturedUs
        }
        val limit = afterUs
        retryAtMs = if (capturedUs == 0L) (undatedAfterUs + 999) / 1000 else 0L
        if (limit != null && capturedUs == 0L) return nowUs() >= undatedAfterUs
        if (limit != null && capturedUs <= limit) return false
        // Some legacy hosts have no timestamps. They still use the decoder reset and display checks.
        if (capturedUs > 0) {
            val offset = nowUs() - capturedUs
            offsetUs = minOf(offsetUs ?: offset, offset)
        }
        return true
    }

    private fun nowUs() = elapsedNanos() / 1_000L
}

/** A sleeping, static desktop may only produce another frame in answer to a request. */
internal class DesktopKeyframes(
    private val scope: CoroutineScope,
    private val now: () -> Long,
    private val resumed: StateFlow<Boolean>,
) {
    private var next = 0L
    private var earliest = 0L
    private var pending: Job? = null

    fun cancel() {
        pending?.cancel()
        pending = null
        earliest = 0L
    }

    fun reset() {
        cancel()
        next = 0L
    }

    fun permit(force: Boolean, recoveryAt: Long?, retry: () -> Unit): Boolean {
        val time = now()
        val allowed = resumed.value && (force || time >= next)
        if (recoveryAt != null && (!allowed || recoveryAt > time)) {
            earliest = maxOf(earliest, recoveryAt)
            if (pending?.isActive == true) return false
            pending = scope.launch {
                // Another request can move the rate limit while this one sleeps.
                while (true) {
                    resumed.first { it }
                    val wait = maxOf(next, earliest) - now()
                    if (wait <= 0) break
                    delay(wait)
                }
                pending = null
                earliest = 0L
                retry()
            }
        }
        if (allowed) next = time + KEYFRAME_RECOVERY_MIN_GAP_MS
        return allowed
    }
}
