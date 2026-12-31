package com.anzhiyu.yuyucode.kit.model

import java.time.ZoneId

/** An enabled one-time run can still be waiting for a slot after its scheduled time. */
fun Routine.isScheduleSpent(now: Long, hostTimeZone: String?, phoneZone: ZoneId = ZoneId.systemDefault()): Boolean {
    if (state == Routine.State.Done) return true
    val once = schedule as? Schedule.Once ?: return false
    if (state != Routine.State.Off) return false
    val zone = trigger.scheduleZone(hostTimeZone, phoneZone).id
    return once.problem(now.toDouble(), zone)?.reason == ScheduleProblem.Reason.Past
}
