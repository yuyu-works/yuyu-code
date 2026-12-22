package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** When a slow handshake or ping counts, of which PathMovesTest shows what comes of it. */
@OptIn(ExperimentalCoroutinesApi::class)
class PathTimesTest {
    private val current = PathRef("relay far", relay = true)
    private val near = PathRef("relay near", relay = true)
    private val lan = PathRef("direct lan", relay = false)

    @Test
    fun `a handshake that was held up counts only when the next is no faster`() {
        for ((path, before) in listOf(near to listOf(), lan to listOf(), near to listOf(40.0, 42.0, 41.0))) {
            val times = timed(path, before)
            times.sample(path.key, 450.0)
            assertFalse(times.shouldMove(current, path, failing = false))
            assertTrue(times.doubt(path, current))

            times.sample(path.key, 40.0)
            assertTrue(times.shouldMove(current, path, failing = false))
        }
    }

    @Test
    fun `a path that is slow twice is slow, and in doubt no more`() {
        val times = timed(near, listOf(450.0))
        assertTrue(times.doubt(near, current))
        times.sample(near.key, 460.0)
        assertEquals(450.0, times.rtt(near.key))
        assertFalse(times.shouldMove(current, near, failing = false))

        times.sample(near.key, 470.0)
        assertFalse(times.doubt(near, current))
        assertEquals(460.0, times.rtt(near.key))
    }

    @Test
    fun `a path that could not win anyway is not in doubt`() {
        // The current one is near enough that nothing is clearly better.
        val times = timed(near, listOf(450.0))
        repeat(5) { times.sample(current.key, 60.0) }
        assertFalse(times.doubt(near, current))
        assertEquals(450.0, times.rtt(near.key))

        // Once that one gets slow, something is.
        times.sample(current.key, 450.0)
        assertTrue(times.doubt(near, current))

        // Its penalty for a failure is larger than what it could win.
        val failed = timed(near, listOf(450.0))
        failed.failed(near.key)
        assertFalse(failed.doubt(near, current))

        assertFalse(timed(near, listOf()).doubt(near, current))
    }

    @Test
    fun `sends another ping at once after a slow one, and the faster of the two counts`() = runTest {
        val path = Pinging(this, 40.0, 40.0, 40.0)
        path.pings.ping()
        path.answeredIn(500)
        assertEquals(2, path.sent)

        path.answeredIn(40)
        assertEquals(0.0, path.times.jitterPenalty(KEY))
        assertEquals(listOf<Long>(), path.slow)

        // Nothing of that is left when the next one goes, which is slow for as long as it takes.
        path.pass(400)
        path.pings.ping()
        path.answeredIn(90)
        assertEquals(4, path.sent)
    }

    @Test
    fun `finds the path slow when two pings in a row are, by the faster`() = runTest {
        val path = Pinging(this, 40.0, 40.0, 40.0)
        path.pass(1_000)
        path.pings.ping()
        path.answeredIn(500)
        // One of the keepalive's goes meanwhile, whose answer comes after the one awaited.
        path.pass(300)
        path.pings.ping()
        path.answeredIn(100)
        assertEquals(listOf(1_000L), path.slow)
        assertEquals(PathTimes.jitterPenalty(listOf(40.0, 40.0, 40.0, 400.0)), path.times.jitterPenalty(KEY))
        path.answeredIn(500)
        assertEquals(3, path.sent)

        // The next slow one is checked by another of its own.
        path.pings.ping()
        path.answeredIn(500)
        assertEquals(5, path.sent)
        assertEquals(1, path.slow.size)
    }

    @Test
    fun `waits for the second ping no longer than the first took`() = runTest {
        val path = Pinging(this, 40.0, 40.0, 40.0)
        path.pings.ping()
        path.answeredIn(500)
        path.pass(499)
        assertEquals(listOf<Long>(), path.slow)
        // The time the device sleeps meanwhile is not the ping's.
        path.asleepMs = 3_600_000
        path.pass(1)
        assertEquals(1, path.slow.size)
        assertEquals(PathTimes.jitterPenalty(listOf(40.0, 40.0, 40.0, 500.0)), path.times.jitterPenalty(KEY))

        path.answeredIn(500)
        assertEquals(2, path.sent)
    }

    @Test
    fun `checks the handshake a session begins with, and the faster of the two counts`() = runTest {
        val fresh = Pinging(this, 500.0)
        fresh.pings.begin()
        assertEquals(1, fresh.sent)
        fresh.answeredIn(40)
        assertEquals(40.0, fresh.times.rtt(KEY))
        assertEquals(listOf<Long>(), fresh.slow)

        // Both are slow on a path known to be faster.
        val known = Pinging(this, 40.0, 40.0, 40.0, 500.0)
        val since = testScheduler.currentTime
        known.pings.begin()
        known.answeredIn(400)
        assertEquals(PathTimes.jitterPenalty(listOf(40.0, 40.0, 40.0, 400.0)), known.times.jitterPenalty(KEY))
        assertEquals(listOf(since), known.slow)

        // One no slower than ever is not in doubt for a ping that is.
        val quick = Pinging(this, 40.0)
        quick.pings.begin()
        quick.pass(40)
        assertEquals(40.0, quick.times.rtt(KEY))
        assertEquals(1, quick.sent)
    }

    @Test
    fun `has a comparison wait for a check, though not once the session left the path`() = runTest {
        val path = Pinging(this, 500.0)
        assertNull(path.pings.checking)

        path.pings.begin()
        val checked = path.pings.checking!!
        assertFalse(checked.isCompleted)
        path.answeredIn(40)
        assertTrue(checked.isCompleted)
        assertNull(path.pings.checking)

        path.pings.begin()
        val left = path.pings.checking!!
        path.pings.stop()
        assertTrue(left.isCompleted)
    }

    @Test
    fun `finds nothing once the session left the path`() = runTest {
        val path = Pinging(this, 40.0, 40.0, 40.0)
        path.pings.ping()
        path.answeredIn(500)
        path.pings.stop()
        path.pass(1_000)
        assertEquals(listOf<Long>(), path.slow)
    }

    /** [current] 200 ms away, and [path] with the [samples] given. */
    private fun timed(path: PathRef, samples: List<Double>): PathTimes {
        val times = PathTimes(nowMs = { 0L })
        repeat(3) { times.sample(current.key, 200.0) }
        for (ms in samples) times.sample(path.key, ms)
        return times
    }

    /** The pings on a path that took [samples], by the clock of the test. */
    private class Pinging(private val scope: TestScope, vararg samples: Double) {
        val times = PathTimes(nowMs = { 0L })

        /** Since when any two in a row were slow. */
        val slow = ArrayList<Long>()
        var sent = 0

        /** For how long the device slept, which a timer does not notice. */
        var asleepMs = 0L
        val pings = PathPings(
            times = times,
            key = KEY,
            nowMs = { scope.testScheduler.currentTime + asleepMs },
            send = {
                sent += 1
                true
            },
            later = { ms, then ->
                scope.launch {
                    delay(ms)
                    then()
                }
            },
            slow = { slow += it },
        )

        init {
            for (ms in samples) times.sample(KEY, ms)
        }

        fun pass(ms: Long) {
            scope.advanceTimeBy(ms)
            scope.runCurrent()
        }

        fun answeredIn(ms: Long) {
            pass(ms)
            pings.pong()
        }
    }

    private companion object {
        const val KEY = "relay here"
    }
}
