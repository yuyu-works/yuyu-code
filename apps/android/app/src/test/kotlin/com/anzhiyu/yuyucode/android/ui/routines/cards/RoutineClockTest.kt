package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.ui.routines.ListClock
import java.time.Instant
import java.time.ZoneId
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RoutineClockTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val now = Instant.parse("2026-12-26T16:30:00Z").toEpochMilli()
    private val clock = RoutineClock(now, zone, zh = true, use24 = true)

    private fun at(time: String) = Instant.parse(time).toEpochMilli()

    @Test
    fun previewUsesCalendarDaysInTheScheduleZoneAcrossNewYear() {
        assertEquals("周二 09:00", clock.dateTime(at("2026-12-29T01:00:00Z").toDouble()))
        assertEquals("周六 00:15", clock.dateTime(at("2027-01-01T16:15:00Z").toDouble()))
        assertEquals("1月3日 09:00", clock.dateTime(at("2027-01-03T01:00:00Z").toDouble()))
    }

    @Test
    fun listShowsShortWeekdaysUntilDaySeven() {
        val list = ListClock(now, zone, zh = false, use24 = true)
        assertEquals("tomorrow", list.day(at("2026-12-28T01:00:00Z")))
        assertEquals("Tue", list.day(at("2026-12-29T01:00:00Z")))
        assertEquals("Sat", list.day(at("2027-01-02T01:00:00Z")))
        assertEquals("Jan 3", list.day(at("2027-01-02T16:00:00Z")))
    }

    @Test
    fun nextRunUsesTheSameBoundaryWithoutATodayPrefix() {
        fun next(time: String) = clock.dateTime(at(time).toDouble(), includeToday = false)
        assertEquals("09:00", next("2026-12-27T01:00:00Z"))
        assertEquals("周二 09:00", next("2026-12-29T01:00:00Z"))
        assertEquals("1月3日 00:00", next("2027-01-02T16:00:00Z"))
    }
}
