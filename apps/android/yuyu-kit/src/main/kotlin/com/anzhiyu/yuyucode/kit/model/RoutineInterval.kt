package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit

/** Fixed intervals have one absolute start, even when the chosen computer changes. */
fun Schedule.Every.startIn(zone: ZoneId): ZonedDateTime = Instant.ofEpochMilli(from.toLong()).atZone(zone)

fun Schedule.Every.withStartClock(zone: ZoneId, hour: Int, minute: Int): Schedule.Every {
    val current = startIn(zone)
    var clock = LocalTime.of(hour, minute)
    // ZonedDateTime normally shifts a missing time forward, even for a backward step.
    val step = when ((hour - current.hour + 24) % 24) {
        1 -> 1L
        23 -> -1L
        else -> 0L
    }
    if (step != 0L && minute == current.minute) {
        val date = current.toLocalDate()
        while (zone.rules.getValidOffsets(date.atTime(clock)).isEmpty()) {
            clock = clock.plusHours(step)
        }
    }
    val start = current.with(clock)
    return copy(from = start.toInstant().toEpochMilli().toDouble())
}

fun newRoutineInterval(now: Double, zone: ZoneId): Schedule.Every {
    val here = Instant.ofEpochMilli(now.toLong()).atZone(zone)
    val nextHour = here.toLocalDateTime().truncatedTo(ChronoUnit.HOURS).plusHours(1).atZone(zone)
    return Schedule.Every(minutes = 60, from = nextHour.toInstant().toEpochMilli().toDouble())
}
