package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class HostClockTest {
    private fun snapshot(hostNow: Double?, status: String = "running"): SessionSnapshot =
        YuyuJson.decodeFromString(
            """{"session":{"id":"s","status":"$status"},"entries":[],"seq":1,"older":null,"plan":null""" +
                (if (hostNow == null) "}" else ""","hostNow":$hostNow}"""),
        )

    @Test
    fun `the difference is read from the computer's clock, whichever is ahead`() {
        assertEquals(60_000L, clockOffsetAfter(0L, snapshot(1_000_000.0), 1_060_000L, 1_060_100L))
        assertEquals(-60_000L, clockOffsetAfter(0L, snapshot(1_000_000.0), 940_000L, 940_100L))
    }

    @Test
    fun `a slow answer or ordinary drift is no difference`() {
        // Asked at the computer's own time, and eight seconds on the way.
        assertEquals(0L, clockOffsetAfter(0L, snapshot(1_000_050.0), 1_000_000L, 1_008_000L))
        assertEquals(0L, clockOffsetAfter(0L, snapshot(1_000_000.0), 1_001_500L, 1_001_600L))
    }

    @Test
    fun `a later snapshot that agrees does not move the durations, and one that does not corrects them`() {
        assertEquals(60_000L, clockOffsetAfter(60_000L, snapshot(1_000_000.0), 1_059_000L, 1_063_000L))
        assertEquals(300_000L, clockOffsetAfter(60_000L, snapshot(1_000_000.0), 1_300_000L, 1_300_100L))
        assertEquals(0L, clockOffsetAfter(60_000L, snapshot(1_000_000.0), 1_000_000L, 1_000_100L))
    }

    @Test
    fun `a computer that does not send its clock is not corrected for`() {
        assertEquals(0L, clockOffsetAfter(0L, snapshot(null), 1_060_000L, 1_060_100L))
        assertEquals(0L, clockOffsetAfter(60_000L, snapshot(null, "awaiting_permission"), 1_060_000L, 1_060_100L))
    }

    @Test
    fun `a session that is not live tells nothing and keeps what is known`() {
        assertEquals(60_000L, clockOffsetAfter(60_000L, snapshot(null, "closed"), 1_060_000L, 1_060_100L))
    }
}
