package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RoutineHistoryTest {
    private val zone = ZoneId.of("Asia/Singapore")
    private val midnight = Instant.parse("2026-12-24T16:00:00Z").toEpochMilli()
    private fun runAt(delta: Int, status: RunStatus, count: Int = 1) = RoutineRun(
        id = delta.toString(), routineId = "a", trigger = RunTrigger.Manual, status = status,
        startedAt = (midnight + delta).toDouble(), count = count, seen = false,
    )

    @Test
    fun groupsByPhoneDayAndCountsOverlappingPagesOnce() {
        val ok = runAt(-1, RunStatus.Succeeded)
        val history = routineHistory(
            listOf(ok, runAt(2, RunStatus.Running), runAt(0, RunStatus.Failed),
                runAt(1, RunStatus.TimedOut), runAt(-2, RunStatus.Skipped, 3), ok), zone,
        )
        assertEquals(listOf(LocalDate.of(2026, 12, 25), LocalDate.of(2026, 12, 24)), history.days.keys.toList())
        assertEquals(listOf("2", "1", "0"), history.days.values.first().map { it.id })
        assertEquals("1", history.latestFailure)
        assertEquals(2, history.failureStreak)
        assertEquals("-1", history.latestSuccess)
        assertEquals(listOf(6, 1, 2, 3), listOf(history.total, history.succeeded, history.failed, history.skipped))
    }

    @Test
    fun matchesHostUnseenEndedStatusesAndClearsOldFailure() {
        val runs = listOf(RunStatus.Failed, RunStatus.Cancelled, RunStatus.Interrupted, RunStatus.Skipped,
            RunStatus.TimedOut, RunStatus.Succeeded, RunStatus.Waiting).mapIndexed { i, status -> runAt(i, status) }
        assertEquals(listOf("0", "1", "2", "4", "5"), runs.filter { it.isUnseenResult() }.map { it.id })
        assertEquals(false, runs.first().copy(seen = true).isUnseenResult())
        assertEquals(null, routineHistory(runs, zone).latestFailure)
    }

    @Test
    fun floorsRatherThanRoundingUp() {
        assertEquals(0L to false, routineTimeLeft(midnight - 1, midnight))
        assertEquals(0L to false, routineTimeLeft(midnight + 59_999, midnight))
        assertEquals(2L to false, routineTimeLeft(midnight + 179_999, midnight))
        assertEquals(1L to true, routineTimeLeft(midnight + 7_199_999, midnight))
    }
}
