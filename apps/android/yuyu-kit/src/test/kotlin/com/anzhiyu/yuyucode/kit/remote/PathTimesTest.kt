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
    fun `scores the same ordered round trips as paths test on desktop`() {
        fun score(expected: Double, vararg ms: Int, path: PathRef = current, failed: Boolean = false) {
            val times = PathTimes { 0L }
            for (sample in ms) times.sample(path.key, sample.toDouble())
            if (failed) times.failed(path.key)
            assertEquals(expected, times.score(path)!!, 0.000001)
        }
        score(12.25, 35, 35, 35, 35, 35)
        score(162.25, 35, 35, 35, 35, 35, path = current.copy(penaltyMs = 150))
        score(49.0, 140, 140, 140, 140, 140)
        score(60.5, 30, 30, 30, 30, 210)
        score(29.166666667, 100, path = lan.copy(penaltyMs = 400))
        score(132.25, 35, 35, 35, 35, 35, failed = true)
        score(35.0, 100)
        score(14.0, 40)
        score(3.5, 10)
        score(132.5, 230)
        score(202.5, 300)
        score(326.0, 230, 230, 230, 660, 230, 230, 230, 230, 660, 230,
            230, 230, 230, 660, 230, 230, 230, 230, 230, 230)
    }

    @Test
    fun `prefers steady 300 ms over 230 ms losing fifteen percent even after five quick answers`() {
        val times = PathTimes { 0L }
        repeat(20) { i ->
            times.sample(near.key, if (i == 3 || i == 8 || i == 13) 660.0 else 230.0)
            times.sample(current.key, 300.0)
        }
        assertEquals(current, times.rank(listOf(near, current)).first())
        assertTrue(times.shouldMove(near, current, failing = false))
    }

    @Test
    fun `tries two other relays by pace before unknown ones and skips known slow ones`() {
        val times = PathTimes { 0L }
        val origins = listOf("far", "near", "slow", "new", "enough", "fast")
        times.carries(current.key, 20.0)
        times.carries(near.key, 90.0)
        times.carries("relay slow", 29.0)
        times.carries("relay enough", 30.0)
        times.carries("relay fast", 60.0)
        assertEquals(listOf("fast", "enough"), times.carriers(origins, current.key, near.key))
        assertEquals(listOf("new"), times.carriers(origins.take(4), current.key, near.key))
    }

    @Test
    fun `stays where the backlog gets through until demand subsides or the network changes`() {
        var now = 0L
        val times = PathTimes { now }
        times.sample(lan.key, 230.0)
        times.sample(near.key, 250.0)
        times.sample(current.key, 520.0)
        times.carries(lan.key, 18.0 * 1024)
        times.carries(near.key, 30.0 * 1024)
        times.carries(current.key, 286.0 * 1024, 50.0 * 1024)
        assertEquals(current, times.shouldCarry(lan, listOf(near, current), 20_000))
        times.moved(lan.key, current.key, backlog = true)
        now += 20 * 60_000
        assertFalse(times.shouldMove(current, lan, false))
        times.needs(24.0 * 1024)
        now += 15 * 60_000
        assertFalse(times.shouldMove(current, lan, false))
        now += 15 * 60_000
        assertTrue(times.shouldMove(current, lan, false))
        times.moved(lan.key, current.key, backlog = true)
        times.networkChanged()
        assertTrue(times.shouldMove(current, lan, false))
        assertNull(times.pace(lan.key))
        times.sample(lan.key, 50.0)
        assertEquals(50.0, times.rtt(lan.key))
    }

    @Test
    fun `does not learn a slower path from a loaded ping and waits a minute to try an unknown pace`() {
        var now = 0L
        var received = 0L
        val times = PathTimes { now }
        times.sample(current.key, 300.0)
        times.sample(near.key, 230.0)
        val pings = PathPings(times, current.key, { now }, { true }, { _, _ -> }, {},
            received = { received }, relay = true)
        repeat(7) {
            pings.ping()
            received += 16_384
            now += 700
            pings.pong()
            if (it == 2) {
                assertTrue(pings.backlogMs >= 20_000)
                assertNull(times.shouldCarry(current, listOf(near), pings.backlogMs))
            }
            now += 10_000
        }
        assertEquals(near, times.shouldCarry(current, listOf(near), pings.backlogMs))
        assertEquals(300.0, times.rtt(current.key))
        pings.ping()
        now += 300
        pings.pong(0L)
        assertEquals(0L, pings.backlogMs)
        repeat(4) {
            pings.ping()
            received += 65_536
            now += 90
            pings.pong(5_000L)
        }
        assertEquals(90.0, times.rtt(current.key))
    }

    @Test
    fun `a burst cannot overwrite a trial and a failed capacity estimate expires sooner`() {
        var now = 0L
        val times = PathTimes { now }
        times.answers(near.key, List(20) { if (it % 5 == 0) 630.0 else 230.0 })
        assertEquals(80.0, times.extraWait(near.key))
        times.disturbed(near.key)
        assertEquals(80.0, times.extraWait(near.key))
        times.carries(near.key, 9_000.0, 8_000.0)
        times.carries(current.key, 18_000.0)
        assertFalse(times.mayTry(near.key))
        now += 600_000
        assertTrue(times.mayTry(near.key))
        assertFalse(times.mayTry(current.key))
        now += 1_200_000
        assertTrue(times.unsure(near.key))
        now += 1_800_000
        assertTrue(times.mayTry(current.key))
    }

    @Test
    fun `a return needs a much bigger gain for half an hour unless the path fails`() {
        var now = 0L
        val times = PathTimes { now }
        times.sample(near.key, 160.0)
        times.sample(current.key, 230.0)
        times.moved(near.key, current.key, false)
        assertTrue(times.shouldMove(current, near, true))
        assertFalse(times.shouldMove(current, near, false))
        assertFalse(times.doubt(near, current))
        now += 30 * 60_000
        assertTrue(times.shouldMove(current, near, false))
    }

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

    @Test
    fun `finds the path slow once it has risen from where the session settled`() = runTest {
        val path = Pinging(this, 150.0)
        path.pings.begin()
        path.answeredIn(150)
        // Less than half as long again is no rise, and neither one ping nor two show one.
        for (ms in listOf(220L, 220L, 220L, 220L, 220L, 290L, 290L)) path.ping(ms)
        assertEquals(listOf<Long>(), path.slow)
        val since = path.ping(290)
        assertEquals(listOf(since), path.slow)

        // It has until a comparison leaves the session there, and may rise again from then on.
        path.ping(290)
        assertEquals(2, path.slow.size)
        path.times.settled(KEY)
        for (ms in listOf(290L, 290L, 290L, 430L, 430L, 430L)) path.ping(ms)
        assertEquals(2, path.slow.size)
        for (ms in listOf(440L, 440L, 440L)) path.ping(ms)
        assertEquals(3, path.slow.size)
    }

    @Test
    fun `rises from where a comparison left it, however low its median gets by chance`() {
        val times = PathTimes(nowMs = { 0L })
        fun samples(ms: Double, count: Int) = repeat(count) { times.sample(KEY, ms) }
        samples(100.0, 5)
        times.began(KEY)
        samples(160.0, 3)
        assertTrue(times.hasRisen(KEY))
        times.settled(KEY)
        assertFalse(times.hasRisen(KEY))

        // Three quick ones are chance, so 160 ms is no rise after them either.
        samples(100.0, 3)
        times.settled(KEY)
        samples(160.0, 3)
        assertFalse(times.hasRisen(KEY))

        // Five are not: the path is as fast as it was.
        samples(100.0, 5)
        times.settled(KEY)
        samples(160.0, 3)
        assertTrue(times.hasRisen(KEY))

        // Nor is what it took on another session's time anything to go by.
        times.began(KEY)
        samples(100.0, 3)
        times.began(KEY)
        samples(160.0, 3)
        assertTrue(times.hasRisen(KEY))
    }

    @Test
    fun `takes no jitter of a near path for a rise`() = runTest {
        val path = Pinging(this, 20.0)
        path.pings.begin()
        path.answeredIn(20)
        for (ms in listOf(38L, 38L, 38L, 55L, 55L, 55L, 55L)) path.ping(ms)
        assertEquals(55.0, path.times.rtt(KEY))
        assertEquals(listOf<Long>(), path.slow)
    }

    @Test
    fun `learns nothing from an answer that waited behind something long`() = runTest {
        val path = Pinging(this, 40.0, 40.0, 40.0)
        // It came while the ping was out, or shortly before.
        path.pings.ping()
        path.pings.hold()
        path.answeredIn(500)
        path.pings.hold()
        path.pass(PathPings.HOLD_MS - 1)
        path.ping(500)
        assertEquals(2, path.sent)

        // Or while a slow one was checked, whose own answer may have waited just as well.
        path.pass(PathPings.HOLD_MS)
        path.ping(500)
        assertEquals(4, path.sent)
        path.pings.hold()
        path.answeredIn(400)
        assertEquals(40.0, path.times.rtt(KEY))
        assertEquals(0.0, path.times.jitterPenalty(KEY))
        assertEquals(listOf<Long>(), path.slow)

        // Once that is over, two slow ones are the path's again.
        path.pass(PathPings.HOLD_MS)
        path.ping(500)
        path.answeredIn(400)
        assertEquals(1, path.slow.size)
    }

    @Test
    fun `goes by the handshake of a new path when the check of it is held up`() = runTest {
        val fresh = Pinging(this, 90.0)
        fresh.pings.begin()
        fresh.pings.hold()
        fresh.pass(90)
        assertEquals(90.0, fresh.times.rtt(KEY))

        // One that was held up itself is found out all the same.
        val stalled = Pinging(this, 900.0)
        stalled.pings.begin()
        stalled.pings.hold()
        stalled.answeredIn(110)
        assertEquals(110.0, stalled.times.rtt(KEY))

        // A path known to be faster is not taken for slow.
        val known = Pinging(this, 40.0, 40.0, 40.0, 900.0)
        known.pings.begin()
        known.pings.hold()
        known.answeredIn(400)
        assertEquals(0.0, known.times.jitterPenalty(KEY))
        assertEquals(listOf<Long>(), fresh.slow + stalled.slow + known.slow)
    }

    @Test
    fun `tells which relays are worth moving to by what they were measured to take`() {
        val times = PathTimes(nowMs = { 0L })
        times.sample(current.key, 120.0)
        val score = times.score(current)!!
        // Scores of 42, 21 and 14: only the last is better by 25.
        assertFalse(times.isWorthMoving(near, 60.0, score))
        assertTrue(times.isWorthMoving(near, 40.0, score))
        assertFalse(times.isWorthMoving(near.copy(penaltyMs = 5), 40.0, score))
        // What the session knows of the relay itself counts as well.
        times.failed(near.key)
        assertFalse(times.isWorthMoving(near, 40.0, score))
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

        /** A ping goes now, whose answer comes after [ms]. Returns when it went. */
        fun ping(ms: Long): Long {
            val sentAtMs = scope.testScheduler.currentTime
            pings.ping()
            answeredIn(ms)
            return sentAtMs
        }
    }

    private companion object {
        const val KEY = "relay here"
    }
}
