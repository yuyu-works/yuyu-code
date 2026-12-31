package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotRoutineScheduleTest {
    private val phone = ZoneId.of("Asia/Singapore")
    private val nine = Instant.parse("2026-12-20T09:00:00Z").toEpochMilli()
    private val off = ModelJson.decodeFromString<Routine>(
        """{"id":"r","botId":"b","name":"Once","agentId":"codex","prompt":"p","enabled":false,
            "state":"off","trigger":{"kind":"schedule","schedule":{"kind":"once","at":"2026-12-20T09:00"}}}""",
    )

    @Test
    fun expiredOneTimeRunsCannotBeReenabledEvenIfThePageOpenedEarlier() {
        assertFalse(off.isScheduleSpent(nine - 1, "UTC", phone))
        assertTrue(off.isScheduleSpent(nine, "UTC", phone))
        assertTrue(off.isScheduleSpent(nine - 1, null, phone))
        val override = off.copy(trigger = off.trigger.copy(timeZone = "UTC"))
        assertFalse(override.isScheduleSpent(nine - 1, "Asia/Singapore", phone))
    }

    @Test
    fun completedRunsAreSpentButWaitingAndRecurringRunsCanStillBeStopped() {
        assertTrue(off.copy(state = Routine.State.Done).isScheduleSpent(nine - 1, "UTC", phone))
        val waiting = off.copy(enabled = true, state = Routine.State.Paused, waiting = Routine.Wait.BOT_SLOTS)
        assertEquals(Routine.Wait.BOT_SLOTS, waiting.owedWait)
        assertFalse(waiting.isScheduleSpent(nine, "UTC", phone))
        val recurring = off.copy(trigger = RoutineTrigger(schedule = Schedule.Every(30, nine.toDouble())))
        assertFalse(recurring.isScheduleSpent(nine + 1, "UTC", phone))
    }
}
