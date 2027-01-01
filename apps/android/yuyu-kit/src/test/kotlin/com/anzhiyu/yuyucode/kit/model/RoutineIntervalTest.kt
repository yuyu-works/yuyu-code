package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test

class RoutineIntervalTest {
    private val utc = ZoneId.of("UTC")
    private val kathmandu = ZoneId.of("Asia/Kathmandu")
    private fun ms(text: String) = Instant.parse(text).toEpochMilli().toDouble()

    @Test
    fun switchingHostsChangesTheClockWithoutChangingTheStartOrTheRuns() {
        val now = ms("2026-12-19T23:58:00Z")
        val interval = Schedule.Every(90, ms("2026-12-19T23:59:00Z"))
        assertEquals(LocalTime.of(23, 59), interval.startIn(utc).toLocalTime())
        assertEquals(LocalTime.of(5, 44), interval.startIn(kathmandu).toLocalTime())
        assertEquals(interval.nextThreeRuns(now, utc), interval.nextThreeRuns(now, kathmandu))
        val changed = interval.copy(minutes = 120)
        assertEquals(interval.from, changed.nextThreeRuns(now, kathmandu).first().at)
        val wire = ModelJson.encodeToJsonElement(RoutineTrigger(schedule = changed)).jsonObject
        assertFalse("timeZone" in wire.getValue("schedule").jsonObject)
    }

    @Test
    fun editingTheStartClockUsesTheAnchorDateOnTheNewComputer() {
        val interval = Schedule.Every(30, ms("2026-12-19T23:59:00Z"))
        val edited = interval.withStartClock(kathmandu, 8, 15)
        assertEquals(ms("2026-12-20T02:30:00Z"), edited.from)
        assertEquals(LocalTime.of(2, 30), edited.startIn(utc).toLocalTime())
        assertEquals(30, edited.minutes)
    }

    @Test
    fun aNewIntervalStartsAtTheNextFullHourOnTheChosenComputer() {
        val now = ms("2026-12-19T23:58:30Z")
        assertEquals(Schedule.Every(60, ms("2026-12-20T00:15:00Z")), newRoutineInterval(now, kathmandu))
    }

    @Test
    fun steppingHoursSkipsTheSpringGapInEitherDirection() {
        val zone = ZoneId.of("America/New_York")
        val before = Schedule.Every(90, ms("2026-03-08T06:15:00Z"))
        val after = Schedule.Every(90, ms("2026-03-08T07:15:00Z"))
        assertEquals(before, after.withStartClock(zone, 2, 15))
        assertEquals(after, before.withStartClock(zone, 2, 15))
        assertEquals(LocalTime.of(3, 15), after.startIn(zone).toLocalTime())
        assertEquals(after.from, after.copy(minutes = 120).from)
    }

    @Test
    fun editingAnOverlappingClockKeepsTheLaterOffset() {
        val interval = Schedule.Every(60, ms("2026-11-01T06:10:00Z"))
        val edited = interval.withStartClock(ZoneId.of("America/New_York"), 1, 15)
        assertEquals(ms("2026-11-01T06:15:00Z"), edited.from)
    }
}
