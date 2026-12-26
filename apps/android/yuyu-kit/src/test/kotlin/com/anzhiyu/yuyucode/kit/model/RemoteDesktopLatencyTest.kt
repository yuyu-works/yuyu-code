package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class RemoteDesktopLatencyTest {
    private val latency = RemoteDesktopLatency()
    private var id = 0
    private var now = 0L
    private val changes = mutableListOf<Pair<Long, Boolean>>()
    private val shown = mutableListOf<Double>()

    private fun note(time: Long, update: () -> Unit) {
        val before = latency.isPoor
        update()
        if (before != latency.isPoor) changes.add(time to latency.isPoor)
        latency.shownMs?.let { shown.add(it) }
    }

    private fun beat(delay: Long?) {
        id++
        note(now) { latency.sent(id, now) }
        if (delay != null) note(now + delay) { latency.answered(id, now + delay) }
        note(now + 1000) { latency.look(now + 1000) }
        now += 2000
    }

    @Test fun slowThenCalmChangesTwice() {
        repeat(10) { beat(40) }
        assertEquals(40.0, latency.shownMs)
        val slow = now
        repeat(15) { beat(300) }
        val good = now
        repeat(15) { beat(40) }
        assertEquals(listOf(slow + 8300 to true, good + 8000 to false), changes)
    }

    @Test fun silenceGrowsUntilANewerAnswerSettlesTheOlderBeats() {
        repeat(5) { beat(40) }
        val start = now
        repeat(3) { beat(null) }
        assertEquals(listOf(40.0, 1000.0, 2000.0, 3000.0, 4000.0, 5000.0), shown.takeLast(6))
        assertEquals(listOf(start + 4000 to true), changes)
        beat(40)
        latency.answered(id - 1, now)
        latency.answered(id, now)
        latency.answered(id + 1, now)
        assertEquals(40.0, latency.shownMs)
        repeat(9) { beat(40) }
        assertEquals(listOf(true, false), changes.map { it.second })
    }

    @Test fun noFlickerAtTheBoundary() {
        beat(190)
        repeat(50) { beat(250); beat(150) }
        assertTrue(changes.isEmpty())
        repeat(10) { beat(300) }
        repeat(50) { beat(150); beat(250) }
        assertEquals(listOf(true), changes.map { it.second })
    }

    @Test fun computersThatNeverAnswerHaveNoMeasurement() {
        repeat(300) { beat(null) }
        assertTrue(changes.isEmpty())
        assertNull(latency.shownMs)
    }
}
