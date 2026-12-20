package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ComputerLiveFramePressureTest {
    private val viewer = ComputerLiveViewer("request")
    private val stream = ComputerLiveStatus(
        "request", "8b24c3c2-4a65-4c2a-b912-43a7b13a97d2", ComputerLiveStatus.State.STREAMING,
        null, false, setOf("click"), 2,
    )

    private fun frame(seq: Long, rev: Long = stream.rev) =
        ComputerLiveFrame(rev, "fd563ab0-d1ca-4979-95e6-bf7f44de8b05", seq, 640, 480, byteArrayOf())

    @Test
    fun `only the first frame in a burst reaches the decoder until it is displayed`() {
        assertTrue(viewer.receive(stream))
        val first = frame(1)
        assertTrue(viewer.receive(first))
        for (seq in 2L..64L) assertFalse(viewer.receive(frame(seq)))
        assertSame(first, viewer.frame)
        assertNull(viewer.ack(frame(2)))
        assertFalse(viewer.canTakeOver)
        assertNotNull(viewer.ack(first))
        assertTrue(viewer.canTakeOver)
        assertTrue(viewer.receive(frame(65)))
        assertFalse(viewer.canTakeOver)
    }

    @Test
    fun `a frame ahead of its status also occupies the single display slot`() {
        assertTrue(viewer.receive(stream.copy(state = ComputerLiveStatus.State.READY, rev = 1)))
        val first = frame(1)
        assertTrue(viewer.receive(first))
        assertFalse(viewer.receive(frame(2)))
        assertNull(viewer.frame)
        assertTrue(viewer.receive(stream))
        assertSame(first, viewer.frame)
        assertTrue(viewer.receive(stream))
        assertFalse(viewer.receive(frame(3)))
        assertNotNull(viewer.ack(first))
        assertTrue(viewer.receive(frame(4)))
    }

    @Test
    fun `revocation discards both a pending decode and an image waiting for status`() {
        assertTrue(viewer.receive(stream))
        val decoding = frame(1)
        assertTrue(viewer.receive(decoding))
        viewer.revoke()
        assertNull(viewer.frame)
        assertNull(viewer.ack(decoding))
        assertFalse(viewer.receive(decoding))

        val early = frame(2, rev = 3)
        assertTrue(viewer.receive(early))
        viewer.revoke()
        assertTrue(viewer.receive(stream.copy(rev = 3)))
        assertNull(viewer.frame)
        assertNull(viewer.ack(early))
        assertFalse(viewer.canTakeOver)
    }

    @Test
    fun `changing the target retires a slow frame without waiting for an obsolete display`() {
        assertTrue(viewer.receive(stream))
        val old = frame(1)
        assertTrue(viewer.receive(old))
        assertTrue(viewer.receive(stream.copy(rev = 3, state = ComputerLiveStatus.State.READY)))
        assertNull(viewer.frame)
        val next = frame(2, rev = 4)
        assertTrue(viewer.receive(next))
        assertTrue(viewer.receive(stream.copy(rev = 4)))
        assertSame(next, viewer.frame)
        assertNull(viewer.ack(old))
        assertNotNull(viewer.ack(next))
    }
}
