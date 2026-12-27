package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.model.Schedule
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineTimeSelectionTest {
    private val phone = ZoneId.of("Asia/Singapore")
    private val host = ZoneId.of("UTC")
    private val openedAt = Instant.parse("2026-12-20T18:35:47Z").toEpochMilli()

    @Test
    fun intervalStepsBracketCustomValuesAndStopAtBothEnds() {
        val steps = listOf(5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720)
        for ((lower, upper) in steps.zipWithNext()) {
            assertEquals(upper, adjacentRoutineInterval(lower, increase = true))
            assertEquals(lower, adjacentRoutineInterval(upper, increase = false))
        }
        assertEquals(30, adjacentRoutineInterval(45, increase = false))
        assertEquals(60, adjacentRoutineInterval(45, increase = true))
        assertNull(adjacentRoutineInterval(5, increase = false))
        assertNull(adjacentRoutineInterval(720, increase = true))
    }

    @Test
    fun lateZoneMovesOnlyAnUnchosenDefaultDate() {
        val selection = RoutineTimeSelection(Schedule.STANDARD, openedAt)
        assertEquals(LocalDate.of(2026, 12, 22), selection.date(phone))
        assertEquals(LocalDate.of(2026, 12, 21), selection.date(host))
        selection.chosenDate = LocalDate.of(2026, 12, 22)
        assertEquals(selection.date(phone), selection.date(host))
        val once = RoutineTimeSelection(Schedule.Once("2026-12-29T09:00"), openedAt)
        assertEquals(LocalDate.of(2026, 12, 29), once.date(host))
        once.chosenDate = LocalDate.of(2027, 1, 1)
        assertEquals(LocalDate.of(2027, 1, 1), once.date(host))
        assertEquals(once.date(host), once.date(phone))
    }

    @Test
    fun untouchedIntervalsKeepTheirInstantAndEditedOnesKeepTheChosenClockTime() {
        val previous = Instant.parse("2026-12-18T00:11:32Z").toEpochMilli().toDouble()
        val selection = RoutineTimeSelection(Schedule.Every(15, previous), openedAt)
        assertEquals(previous, selection.from(phone))
        assertEquals(previous, selection.from(host))
        selection.chosenFrom = LocalTime.of(9, 15)
        assertEquals(Instant.parse("2026-12-21T01:15:00Z").toEpochMilli().toDouble(), selection.from(phone))
        assertEquals(Instant.parse("2026-12-20T09:15:00Z").toEpochMilli().toDouble(), selection.from(host))
        val interval = Schedule.Every(15, selection.from(host))
        val next = interval.nextThreeRuns(openedAt.toDouble(), host).first()
        assertEquals(Instant.parse("2026-12-20T18:45:00Z").toEpochMilli().toDouble(), next.at)
    }
}
