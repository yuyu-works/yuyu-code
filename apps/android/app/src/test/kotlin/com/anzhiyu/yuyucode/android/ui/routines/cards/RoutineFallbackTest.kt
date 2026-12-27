package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import java.time.ZoneId
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineFallbackTest {
    @Test
    fun futureWireValuesStayHiddenWithoutLosingResultText() {
        val run = RoutineRun(
            id = "run", routineId = "r", trigger = RunTrigger.Other("future_source"),
            status = RunStatus.Other("future_status"), output = "Some output",
        )
        val clock = RoutineClock(0L, ZoneId.of("UTC"), zh = true, use24 = true)
        val previous = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("未知", Schedule.Unknown("future_schedule").label(clock))
            assertEquals("其他", run.trigger.resultLabel())
            assertEquals("未知\nSome output", run.bodyText())
            assertNull(RunTrigger.ScheduleTrigger.resultLabel())
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }
}
