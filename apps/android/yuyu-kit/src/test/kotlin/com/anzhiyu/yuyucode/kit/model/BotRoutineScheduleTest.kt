package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class BotRoutineScheduleTest {
    private val phone = ZoneId.of("Asia/Singapore")

    @Test
    fun nextRunUsesTheHostInstantEvenWhenThePhoneIsOnThePreviousDay() {
        val monday = Instant.parse("2026-12-21T00:30:00+09:00").toEpochMilli()
        val routine = ModelJson.decodeFromString<Routine>(
            """{"id":"r","botId":"b","name":"Weekly","agentId":"codex","prompt":"p","nextRunAt":$monday,
                "trigger":{"kind":"schedule","schedule":{"kind":"weekly","days":[1],"time":"00:30",
                "timeZone":"Asia/Tokyo"}}}""",
        )
        assertEquals(ZonedDateTime.parse("2026-12-20T23:30+08:00[Asia/Singapore]"), routine.botSchedule(phone).next)
        assertNull(routine.copy(enabled = false).botSchedule(phone).next)
        assertNull(routine.copy(waiting = Routine.Wait.BOT_SLOTS).botSchedule(phone).next)
    }

    @Test
    fun exhaustedScheduleKeepsLastFailureEvenWhenSeenOrRetrying() {
        val routine = ModelJson.decodeFromString<Routine>(
            """{"id":"r","botId":"b","name":"Once","agentId":"codex","prompt":"p","state":"done",
                "trigger":{"kind":"schedule","schedule":{"kind":"once","at":"2026-12-20T09:00"}},
                "lastRun":{"id":"last","routineId":"r","trigger":"schedule","status":"timed_out","seen":true},
                "activeRun":{"id":"retry","routineId":"r","trigger":"manual","status":"running"}}""",
        )
        val last = requireNotNull(routine.lastRun)
        assertEquals(RunStatus.TimedOut, routine.botSchedule(phone).failure?.status)
        val failed = last.copy(status = RunStatus.Failed, reason = "agent offline")
        assertEquals(failed, routine.copy(activeRun = null, lastRun = failed).botSchedule(phone).failure)
        val succeeded = routine.copy(lastRun = last.copy(status = RunStatus.Succeeded), unseen = Routine.Unseen(1, 2))
        assertNull(succeeded.botSchedule(phone).failure)
    }
}
