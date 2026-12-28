package com.anzhiyu.yuyucode.android.ui.workflow

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.workflowStep
import com.anzhiyu.yuyucode.kit.model.workflowStepAt
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val CLOCK = DateTimeFormatter.ofPattern("H:mm", Locale.US)
private val DAY_ZH = DateTimeFormatter.ofPattern("M月d日 H:mm", Locale.SIMPLIFIED_CHINESE)
private val DAY_EN = DateTimeFormatter.ofPattern("MMM d, H:mm", Locale.US)

/** The language a workflow's own names and texts are shown in. */
internal val workflowLocale: String get() = if (YuyuStrings.isChinese()) "zh-CN" else "en"

/** A step's name in this language, once the whole workflow is known. */
internal fun TaskStepSummary.shownName(view: TaskView?): String =
    if (view?.workflow?.stepIndex(id) != null) view.workflow.stepName(id, workflowLocale) else name

/** The name of the step a workflow is at, or stopped at. */
internal fun TaskSummary.currentStep(view: TaskView?): String? = workflowStep?.shownName(view)

/** Several names in a row. */
internal fun listed(names: List<String>): String = names.joinToString(if (YuyuStrings.isChinese()) "、" else ", ")

/** The place of the step a workflow is at, or of the last one once it is done. */
internal val TaskSummary.stepNumber: Int get() = if (status == TaskStatus.DONE) steps.size else workflowStepAt

/** A moment with its day: "Today 8:45", "Yesterday 13:52", "Dec 20, 9:10". */
private fun dayTime(at: Instant, now: Instant): String {
    val zone = ZoneId.systemDefault()
    val time = at.atZone(zone)
    val today = now.atZone(zone).toLocalDate()
    return when (time.toLocalDate()) {
        today -> YuyuStrings.tf("Today %@", time.format(CLOCK))
        today.minusDays(1) -> YuyuStrings.tf("Yesterday %@", time.format(CLOCK))
        else -> time.format(if (YuyuStrings.isChinese()) DAY_ZH else DAY_EN)
    }
}

/** When a workflow ended, as its card, its page and its project's record say it. */
internal fun endedText(epochMs: Double, nowMs: Long): String =
    if (nowMs - epochMs < 60_000) YuyuStrings.t("Just now")
    else dayTime(Instant.ofEpochMilli(epochMs.toLong()), Instant.ofEpochMilli(nowMs))

/** When a workflow started: the time alone on the same day. */
internal fun startedText(epochMs: Double, nowMs: Long): String {
    val zone = ZoneId.systemDefault()
    val at = Instant.ofEpochMilli(epochMs.toLong())
    val now = Instant.ofEpochMilli(nowMs)
    val sameDay = at.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate()
    return if (sameDay) at.atZone(zone).format(CLOCK) else dayTime(at, now)
}

/** How long something took, in minutes: "9 min", "1 h 5 min". */
internal fun tookText(ms: Double): String {
    val minutes = (ms / 60_000).toLong()
    val hours = minutes / 60
    return when {
        minutes < 1 -> YuyuStrings.t("<1 min")
        hours == 0L -> YuyuStrings.tf("%lld min", minutes)
        minutes % 60 == 0L -> YuyuStrings.tf("%lld h", hours)
        else -> YuyuStrings.tf("%lld h %lld min", hours, minutes % 60)
    }
}

/** How long ago a computer was last in reach; null when that is not known. */
internal fun HostUiState.lastOnlineText(nowMs: Long): String? {
    val since = (lastOnlineMs ?: disconnectedAtMs)?.takeIf { it > 0 } ?: return null
    return if (nowMs - since < 60_000) YuyuStrings.t("Just now")
    else YuyuStrings.tf("%@ ago", formatShortAgo(since.toDouble(), nowMs))
}
