package com.anzhiyu.yuyucode.kit.model

import java.time.ZoneOffset
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Test

class RoutineScheduleProblemCodeTest {

    private val nowMs = 1_767_225_600_000.0 // 2026-01-01T00:00:00Z

    @Test
    fun `Schedule problem emits structured FormatCode for every format error`() {
        val badOnceTime = Schedule.Once("2026-06-01T99:99").problem(nowMs, ZoneOffset.UTC)
        assertEquals(ScheduleField.TIME, badOnceTime?.field)
        assertEquals(
            ScheduleProblem.FormatCode.USE_HH_MM,
            (badOnceTime?.reason as? ScheduleProblem.Reason.Format)?.code,
        )

        val badOnceDate = Schedule.Once("not-a-date").problem(nowMs, ZoneOffset.UTC)
        assertEquals(ScheduleField.DATE, badOnceDate?.field)
        assertEquals(
            ScheduleProblem.FormatCode.CHOOSE_DATE,
            (badOnceDate?.reason as? ScheduleProblem.Reason.Format)?.code,
        )

        val badEveryStart = Schedule.Every(minutes = 30, from = Double.NaN).problem(nowMs, ZoneOffset.UTC)
        assertEquals(ScheduleField.EVERY, badEveryStart?.field)
        assertEquals(
            ScheduleProblem.FormatCode.START_TIME,
            (badEveryStart?.reason as? ScheduleProblem.Reason.Format)?.code,
        )

        val dupDays = Schedule.Weekly(days = listOf(1, 1), time = "09:00").problem(nowMs, ZoneOffset.UTC)
        assertEquals(ScheduleField.DAYS, dupDays?.field)
        assertEquals(
            ScheduleProblem.FormatCode.EACH_DAY_ONCE,
            (dupDays?.reason as? ScheduleProblem.Reason.Format)?.code,
        )

        val badWeeklyTime = Schedule.Weekly(days = listOf(1), time = "9:00").problem(nowMs, ZoneOffset.UTC)
        assertEquals(ScheduleField.TIME, badWeeklyTime?.field)
        assertEquals(
            ScheduleProblem.FormatCode.USE_HH_MM,
            (badWeeklyTime?.reason as? ScheduleProblem.Reason.Format)?.code,
        )

        val unknownKind = Schedule.Unknown("future_kind").problem(nowMs, ZoneOffset.UTC)
        assertEquals(ScheduleField.EXPRESSION, unknownKind?.field)
        assertEquals(
            ScheduleProblem.FormatCode.UNKNOWN_SCHEDULE_KIND,
            (unknownKind?.reason as? ScheduleProblem.Reason.Format)?.code,
        )
    }

    @Test
    fun `Cron parse emits structured FormatCode and argument for every syntax error`() {
        val badMacro = Schedule.CronExpr("@bogus").problem(nowMs, ZoneOffset.UTC)
        val macroReason = badMacro?.reason as? ScheduleProblem.Reason.Format
        assertNotNull(macroReason)
        assertEquals(ScheduleProblem.FormatCode.INVALID_CRON_MACRO, macroReason?.code)
        assertEquals("@bogus", macroReason?.argument)

        val wrongFieldCount = Schedule.CronExpr("0 9 * *").problem(nowMs, ZoneOffset.UTC)
        val fieldCountReason = wrongFieldCount?.reason as? ScheduleProblem.Reason.Format
        assertEquals(ScheduleProblem.FormatCode.USE_FIVE_FIELDS, fieldCountReason?.code)

        val badTerm = Schedule.CronExpr("abc 9 * * *").problem(nowMs, ZoneOffset.UTC)
        val termReason = badTerm?.reason as? ScheduleProblem.Reason.Format
        assertEquals(ScheduleProblem.FormatCode.INVALID_CRON_TERM, termReason?.code)
        assertEquals("abc", termReason?.argument)

        val invertedRange = Schedule.CronExpr("10-5 9 * * *").problem(nowMs, ZoneOffset.UTC)
        val rangeReason = invertedRange?.reason as? ScheduleProblem.Reason.Format
        assertEquals(ScheduleProblem.FormatCode.RANGE_ENDS_BEFORE_START, rangeReason?.code)
        assertEquals("10-5", rangeReason?.argument)

        val emptyItem = Schedule.CronExpr("0,,15 9 * * *").problem(nowMs, ZoneOffset.UTC)
        val emptyReason = emptyItem?.reason as? ScheduleProblem.Reason.Format
        assertEquals(ScheduleProblem.FormatCode.EMPTY_CRON_ITEM, emptyReason?.code)
        assertEquals("0,,15", emptyReason?.argument)
    }

    @Test
    fun `ScheduleProblem Format string constructor preserves fallback detail under OTHER`() {
        val fallback = ScheduleProblem.Reason.Format("custom detail")
        assertEquals(ScheduleProblem.FormatCode.OTHER, fallback.code)
        assertEquals("custom detail", fallback.detail)
    }
}
