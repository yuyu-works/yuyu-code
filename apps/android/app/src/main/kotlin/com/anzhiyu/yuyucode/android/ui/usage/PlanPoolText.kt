package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.FullestPlanLimit
import com.anzhiyu.yuyucode.kit.model.PlanPool
import com.anzhiyu.yuyucode.kit.model.isFiveHourWindow
import com.anzhiyu.yuyucode.kit.model.isWeeklyWindow

/** Whose limit it is: the plan's name alone, or with the pool when only that one is meant. */
internal fun planPoolSubject(plan: String, pool: PlanPool): String =
    pool.name?.let { "$plan · $it" } ?: plan

/** What is used up: the whole plan, or the pool and the window of it. */
internal fun planUsedUpText(fullest: FullestPlanLimit): String {
    val lead = fullest.summary.lead
    if (fullest.summary.usedUp) return YuyuStrings.tf("%@ plan limit reached", fullest.label)
    // A provider's window has the provider in front of its id.
    val limit = lead.window.limit.let { it.copy(window = it.window.substringAfter(':')) }
    val key = when {
        limit.isFiveHourWindow -> "%@ 5-hour limit used up"
        limit.isWeeklyWindow -> "%@ weekly limit used up"
        limit.window == "monthly" -> "%@ monthly limit used up"
        else -> "%@ limit used up"
    }
    return YuyuStrings.tf(key, planPoolSubject(fullest.label, lead))
}
