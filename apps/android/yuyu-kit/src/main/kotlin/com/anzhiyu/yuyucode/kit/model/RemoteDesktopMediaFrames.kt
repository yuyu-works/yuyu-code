package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound.Video

// One reservation spans the UI channel and decoder task. Handing a packet
// from one queue to the other never frees capacity. Config packets count
// toward bytes, not toward the 64-frame window.
internal class RemoteDesktopMediaFrames(
    private val lock: Any,
    private val emit: (Video) -> Unit,
) {
    private class Generation {
        @Volatile var live = true
        fun current() = live
    }

    private var generation = Generation()
    private val pending = mutableMapOf<Video, Boolean>()
    private var frames = 0
    private var bytes = 0

    fun offer(picture: MediaPicture): Boolean {
        val config = picture.config
        val size = picture.frame.wireByteCount + (config?.wireByteCount ?: 0)
        // Match the reorder window so repairing one gap can release a full burst.
        if (frames + 1 > 64 || bytes + size > 8 * 1024 * 1024) return false
        frames++
        bytes += size
        config?.let { enqueue(it, countsAsFrame = false) }
        enqueue(picture.frame, countsAsFrame = true)
        return true
    }

    private fun enqueue(packet: RemoteDesktopVideoPacket, countsAsFrame: Boolean) {
        val event = Video(packet, generation::current, ::finish)
        pending[event] = countsAsFrame
        emit(event)
    }

    private fun finish(event: Video) {
        synchronized(lock) {
            val countsAsFrame = pending.remove(event) ?: return
            if (countsAsFrame) frames--
            bytes -= event.packet?.wireByteCount ?: 0
        }
    }

    fun discard() {
        generation.live = false
        generation = Generation()
        pending.keys.forEach { it.discard() }
        pending.clear()
        frames = 0
        bytes = 0
    }
}
