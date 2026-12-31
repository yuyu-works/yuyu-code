package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

data class BotRoutineSchedule(val next: ZonedDateTime?, val failure: RoutineRun?)

/** The end of a schedule and the outcome of its last run are independent, even during a manual retry. */
fun Routine.botSchedule(phoneZone: ZoneId): BotRoutineSchedule {
    val next = nextRunAt?.takeIf { it.isFinite() && enabled && state == Routine.State.On && owedWait == null }
        ?.let { Instant.ofEpochMilli(it.toLong()).atZone(phoneZone) }
    return BotRoutineSchedule(next, lastRun?.takeIf { it.status.isFailed })
}
