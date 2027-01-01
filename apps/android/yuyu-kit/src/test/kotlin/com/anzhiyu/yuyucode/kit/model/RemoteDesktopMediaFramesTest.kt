package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound.Video
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopMediaFramesTest {

    private fun packet(kind: RemoteDesktopFrameKind, seq: Int, payloadSize: Int = 16) = RemoteDesktopVideoPacket(
        kind = kind,
        displayIndex = 0,
        cursorIncluded = false,
        hardwareEncoded = true,
        seq = seq.toUInt(),
        timestampUs = seq.toULong() * 16_000uL,
        width = 1920,
        height = 1080,
        payload = ByteArray(payloadSize),
    )

    private fun picture(seq: Int, withConfig: Boolean = false, payloadSize: Int = 16, configSize: Int = 16) =
        MediaPicture(
            frame = packet(if (withConfig) RemoteDesktopFrameKind.KEY else RemoteDesktopFrameKind.DELTA, seq, payloadSize),
            config = if (withConfig) packet(RemoteDesktopFrameKind.CONFIG, seq, configSize) else null,
        )

    @Test
    fun `accepts full 64-frame burst with leading config rejects 65th and only decrements on frame completion`() {
        val lock = Any()
        val emitted = mutableListOf<Video>()
        val queue = RemoteDesktopMediaFrames(lock) { emitted += it }

        assertTrue(queue.offer(picture(1, withConfig = true)))
        for (seq in 2..64) {
            assertTrue(queue.offer(picture(seq)), "Frame $seq should fit in 64-frame window")
        }
        // 1 config packet + 64 frame packets emitted.
        assertEquals(65, emitted.size)
        assertEquals(RemoteDesktopFrameKind.CONFIG, emitted[0].packet?.kind)
        assertEquals(RemoteDesktopFrameKind.KEY, emitted[1].packet?.kind)

        // 65th frame is rejected.
        assertFalse(queue.offer(picture(65)))
        assertEquals(65, emitted.size)

        // Consuming the config packet does not free a frame slot.
        emitted[0].processed()
        assertFalse(queue.offer(picture(65)))
        assertEquals(65, emitted.size)

        // Consuming a frame frees exactly one slot; duplicate processed() does not free another.
        emitted[1].processed()
        emitted[1].processed()
        assertTrue(queue.offer(picture(65)))
        assertEquals(66, emitted.size)
        assertFalse(queue.offer(picture(66)))
    }

    @Test
    fun `discard resets frame and byte counters to zero and ignores late completions`() {
        val lock = Any()
        val emitted = mutableListOf<Video>()
        val queue = RemoteDesktopMediaFrames(lock) { emitted += it }

        assertTrue(queue.offer(picture(1, withConfig = true)))
        for (seq in 2..64) {
            assertTrue(queue.offer(picture(seq)))
        }
        assertFalse(queue.offer(picture(65)))

        val stale = emitted.toList()
        emitted.clear()
        queue.discard()
        stale.forEach {
            assertNull(it.packet)
            assertFalse(it.current!!.invoke())
            it.processed()
        }

        assertTrue(queue.offer(picture(101, withConfig = true)))
        for (seq in 102..164) {
            assertTrue(queue.offer(picture(seq)), "Frame $seq should fit after discard")
        }
        assertEquals(65, emitted.size)
        assertFalse(queue.offer(picture(165)))
    }

    @Test
    fun `switching generation with unconsumed frames still lets the new generation fill 64 and reject the 65th`() {
        val lock = Any()
        val emitted = mutableListOf<Video>()
        val queue = RemoteDesktopMediaFrames(lock) { emitted += it }

        // Leave a partial previous generation unconsumed when switching generations.
        assertTrue(queue.offer(picture(1, withConfig = true)))
        for (seq in 2..12) {
            assertTrue(queue.offer(picture(seq)))
        }
        val previousGen = emitted.toList()
        emitted.clear()

        queue.discard()

        // New generation still takes a full 64-frame burst with leading config and rejects the 65th.
        assertTrue(queue.offer(picture(201, withConfig = true)))
        for (seq in 202..264) {
            assertTrue(queue.offer(picture(seq)), "Frame $seq should fit in new generation")
        }
        assertEquals(65, emitted.size)
        assertFalse(queue.offer(picture(265)))

        // Late completions from the retired generation do not free capacity in the new generation.
        previousGen.forEach {
            assertNull(it.packet)
            assertFalse(it.current!!.invoke())
            it.processed()
        }
        assertFalse(queue.offer(picture(265)))

        // Consuming one frame from the new generation frees exactly one slot.
        emitted[1].processed()
        assertTrue(queue.offer(picture(265)))
        assertFalse(queue.offer(picture(266)))
    }

    @Test
    fun `byte limit still counts config and frame packets together`() {
        val lock = Any()
        val emitted = mutableListOf<Video>()
        val queue = RemoteDesktopMediaFrames(lock) { emitted += it }
        val limit = 8 * 1024 * 1024
        val header = RemoteDesktopBinaryConstants.VIDEO_HEADER_BYTES

        // Oversized config + frame exceeding 8 MB in one picture is rejected cleanly without consuming capacity.
        assertFalse(queue.offer(picture(1, withConfig = true, configSize = 1024, payloadSize = limit - header * 2 - 1023)))
        assertTrue(emitted.isEmpty())

        // Exact 8 MB across config + frame is accepted; any further frame is rejected until bytes are freed.
        assertTrue(queue.offer(picture(2, withConfig = true, configSize = 1024, payloadSize = limit - header * 2 - 1024)))
        assertEquals(2, emitted.size)
        assertFalse(queue.offer(picture(3, payloadSize = 1)))

        // Consuming config frees its bytes (1024 + 24), allowing a small frame while frame count stays within 64.
        emitted[0].processed()
        assertTrue(queue.offer(picture(3, payloadSize = 1024)))
        assertFalse(queue.offer(picture(4, payloadSize = 1)))
    }
}
