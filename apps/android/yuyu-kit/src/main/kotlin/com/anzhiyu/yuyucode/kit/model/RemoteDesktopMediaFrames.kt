package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound.Video

// One reservation spans the UI channel and decoder task. Handing a packet
// from one queue to the other never frees capacity. Count config packets too.
internal class RemoteDesktopMediaFrames(
    private val lock: Any,
    private val emit: (Video) -> Unit,
) {
    private class Generation {
        @Volatile var live = true
        fun current() = live
    }

    private var generation = Generation()
    private val pending = mutableSetOf<Video>()
    private var bytes = 0

    fun offer(picture: MediaPicture): Boolean {
        val config = picture.config
        val count = if (config == null) 1 else 2
        val size = picture.frame.wireByteCount + (config?.wireByteCount ?: 0)
        // Match the reorder window so repairing one gap can release a full burst.
        if (pending.size + count > 64 || bytes + size > 8 * 1024 * 1024) return false
        bytes += size
        config?.let(::enqueue)
        enqueue(picture.frame)
        return true
    }

    private fun enqueue(packet: RemoteDesktopVideoPacket) {
        val event = Video(packet, generation::current, ::finish)
        pending.add(event)
        emit(event)
    }

    private fun finish(event: Video) {
        synchronized(lock) {
            if (pending.remove(event)) bytes -= event.packet?.wireByteCount ?: 0
        }
    }

    fun discard() {
        generation.live = false
        generation = Generation()
        pending.forEach { it.discard() }
        pending.clear()
        bytes = 0
    }
}
