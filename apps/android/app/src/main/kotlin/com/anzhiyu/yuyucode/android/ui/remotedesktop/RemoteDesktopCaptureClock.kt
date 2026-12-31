package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind

/** Translate a display interruption into the host's capture clock, shared by video and legacy RPC. */
internal class RemoteDesktopCaptureClock(private val elapsedNanos: () -> Long) {
    private var offsetUs: Long? = null
    private var afterUs: Long? = null

    fun reset() {
        offsetUs = null
        afterUs = null
    }

    fun interrupted(code: String): Boolean {
        if (code != "display_asleep" && code != "no_active_display") return false
        interrupted()
        return true
    }

    fun interrupted(): Boolean {
        // A ready notice or the return of the same display does not make an in-flight picture fresh.
        afterUs = offsetUs?.let { nowUs() - it }
        return afterUs != null
    }

    fun accepts(kind: RemoteDesktopFrameKind, capturedUs: Long): Boolean {
        if (kind == RemoteDesktopFrameKind.CONFIG) return true
        val limit = afterUs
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
