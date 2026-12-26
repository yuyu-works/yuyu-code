package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.remote.RdWay.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RdViewerRaceTest {
    @Test fun directGetsTheFirst300AndCanStillWinAt1400() {
        val race = RdViewerRace(RdWay.entries.toSet())
        assertEquals(listOf(DIRECT), race.step(0).start)
        assertTrue(race.step(299).start.isEmpty())
        assertEquals(listOf(PUNCH, RELAY, NODE), race.step(300).start)
        race.through(PUNCH)
        assertEquals(1500L, race.step(500).next)
        assertNull(race.step(1399).use)
        race.through(DIRECT)
        assertEquals(DIRECT, race.step(1400).use)
    }

    @Test fun punchHasThreeSecondsUnlessItAlreadyFailedHere() {
        for (failed in listOf(true, false)) {
            val race = RdViewerRace(setOf(DIRECT, PUNCH, NODE), punchFailed = failed)
            race.step(0)
            race.failed(DIRECT, 50)
            assertEquals(listOf(PUNCH, NODE), race.step(50).start)
            race.through(NODE)
            assertEquals(if (failed) NODE else null, race.step(550).use)
            assertEquals(if (failed) NODE else null, race.step(3049).use)
            assertEquals(NODE, race.step(3050).use)
            assertTrue(race.punchLate(3050))
        }
    }

    @Test fun aRelayedSessionSkipsTheHeadStartAndReconnectPrefersItsLastWay() {
        val ways = setOf(DIRECT, PUNCH, NODE)
        val race = RdViewerRace(ways, relayed = true)
        assertEquals(ways, race.step(0).start.toSet())
        race.through(PUNCH)
        assertEquals(PUNCH, race.step(200).use)
        val again = RdViewerRace(ways, last = NODE)
        assertEquals(listOf(NODE), again.step(0).start)
        again.through(NODE)
        assertEquals(NODE, again.step(200).use)
    }

    @Test fun aBrokenNodeRetriesButARefusalEndsIt() {
        val race = RdViewerRace(setOf(NODE))
        race.step(0)
        race.failed(NODE, 6000, broken = true)
        assertEquals(7000L, race.step(6000).next)
        race.step(7000)
        race.failed(NODE, 13000, broken = true)
        assertEquals(15000L, race.step(13000).next)
        race.step(15000)
        race.failed(NODE, 21000, broken = true)
        assertTrue(race.step(21000).over)
        val declined = RdViewerRace(setOf(NODE))
        declined.step(0)
        declined.failed(NODE, 10)
        assertTrue(declined.step(10).over)
    }

    @Test fun cancellingDuringTheDirectHeadStartNeverStartsAPunchOrPreparesANode() = runTest {
        val started = mutableListOf<RdWay>()
        val dial = RdViewerDial<RdWay>(RdViewerRace(setOf(DIRECT, PUNCH, NODE)), { testScheduler.currentTime }, {})
        val job = launch {
            dial.run { way, _ ->
                started.add(way)
                awaitCancellation()
            }
        }
        advanceTimeBy(100)
        assertEquals(listOf(DIRECT), started)
        job.cancel()
        advanceTimeBy(30_000)
        assertTrue(job.isCompleted)
        assertEquals(listOf(DIRECT), started)
    }

    @Test fun aPunchCanWinWhileAskingWithoutContactingTheNode() = runTest {
        val asked = CompletableDeferred<Long>()
        var contacts = 0
        var withdrawn = false
        val dial = RdViewerDial<RdWay>(RdViewerRace(setOf(PUNCH, NODE)), { testScheduler.currentTime }, {})
        val way = dial.run { path, again ->
            if (path == NODE) {
                dial.ask {
                    asked.complete(testScheduler.currentTime)
                    try { delay(60_000) } finally { withdrawn = true }
                }
                contacts++
            } else if (!again) {
                delay(4000)
                return@run null
            }
            path
        }
        assertEquals(PUNCH, way)
        assertEquals(3000L, asked.await())
        assertEquals(14000L, testScheduler.currentTime)
        assertEquals(0, contacts)
        assertTrue(withdrawn)
    }

    @Test fun closesBothParkedAndLateLosers() = runTest {
        val closed = mutableSetOf<RdWay>()
        val dial = RdViewerDial<RdWay>(
            RdViewerRace(setOf(PUNCH, RELAY, NODE)), { testScheduler.currentTime }, { closed.add(it) },
        )
        val winner = dial.run { way, _ ->
            if (way == PUNCH) delay(500)
            if (way == NODE) runCatching { awaitCancellation() }
            way
        }
        assertEquals(PUNCH, winner)
        assertEquals(setOf(RELAY, NODE), closed)
    }
}
