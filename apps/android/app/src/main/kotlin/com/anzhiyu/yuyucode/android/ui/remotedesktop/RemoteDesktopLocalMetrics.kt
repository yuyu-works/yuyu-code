package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

/** Rolling local FPS, bitrate, keyframe rate, and sequence-gap counters for the active viewer. */
internal class RemoteDesktopLocalMetrics(private val state: MutableStateFlow<RemoteDesktopSessionUiState>) {
    var lastVideoSeq: UInt? = null
        private set
    private val recentFrameTimesMs = ArrayDeque<Long>()
    private val recentByteSamples = ArrayDeque<Pair<Long, Int>>()
    private val recentIdrTimesMs = ArrayDeque<Long>()
    private var localDroppedFrames: Int = 0

    fun resetSequence() {
        lastVideoSeq = null
    }

    fun reset() {
        lastVideoSeq = null
        recentFrameTimesMs.clear()
        recentByteSamples.clear()
        recentIdrTimesMs.clear()
        localDroppedFrames = 0
    }

    fun record(
        kind: RemoteDesktopFrameKind,
        seq: UInt,
        wireBytes: Int,
        nowMs: Long,
    ) {
        if (kind != RemoteDesktopFrameKind.CONFIG) {
            val prev = lastVideoSeq
            if (prev != null && seq > prev + 1u) {
                val gap = (seq - prev - 1u).toInt().coerceIn(0, 1000)
                localDroppedFrames += gap
            }
            lastVideoSeq = seq

            recentFrameTimesMs.addLast(nowMs)
            val fpsCutoff = nowMs - 2_000L
            while (recentFrameTimesMs.isNotEmpty() && recentFrameTimesMs.first() < fpsCutoff) {
                recentFrameTimesMs.removeFirst()
            }
        }
        if (kind == RemoteDesktopFrameKind.KEY) {
            recentIdrTimesMs.addLast(nowMs)
        }
        val idrCutoff = nowMs - 60_000L
        while (recentIdrTimesMs.isNotEmpty() && recentIdrTimesMs.first() < idrCutoff) {
            recentIdrTimesMs.removeFirst()
        }

        recentByteSamples.addLast(nowMs to wireBytes)
        val brCutoff = nowMs - 2_000L
        while (recentByteSamples.isNotEmpty() && recentByteSamples.first().first < brCutoff) {
            recentByteSamples.removeFirst()
        }

        val fpsSpanSec = if (recentFrameTimesMs.size >= 2) {
            maxOf(0.5, (nowMs - recentFrameTimesMs.first()) / 1_000.0)
        } else {
            1.0
        }
        val localFps = if (recentFrameTimesMs.isNotEmpty()) recentFrameTimesMs.size / fpsSpanSec else null
        val totalBytes = recentByteSamples.sumOf { it.second }
        val brSpanSec = if (recentByteSamples.size >= 2) {
            maxOf(0.5, (nowMs - recentByteSamples.first().first) / 1_000.0)
        } else {
            1.0
        }
        val localBitrateBps = if (totalBytes > 0) (totalBytes * 8.0) / brSpanSec else null

        state.update { cur ->
            cur.copy(
                localFps = localFps,
                localBitrateBps = localBitrateBps,
                localIdrPerMin = recentIdrTimesMs.size,
                localDroppedFrames = localDroppedFrames,
            )
        }
    }
}
