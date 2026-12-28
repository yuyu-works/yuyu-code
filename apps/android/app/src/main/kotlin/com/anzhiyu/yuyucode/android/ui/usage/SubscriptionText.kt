package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.model.AgentStatus.Subscription
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private fun LocalDate.planDay(): String = format(
    DateTimeFormatter.ofPattern(if (YuyuStrings.isChinese()) "M月d日" else "MMM d", Locale.ENGLISH),
)

private fun readingTime(ms: Double, today: LocalDate, includeTime: Boolean = true): String {
    val time = Instant.ofEpochMilli(ms.toLong()).atZone(ZoneId.systemDefault())
    val label = when (val date = time.toLocalDate()) {
        today -> t("today")
        today.minusDays(1) -> t("yesterday")
        else -> date.planDay()
    }
    return if (includeTime) "$label ${time.format(DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT))}" else label
}

internal fun PlanStatus.badge(today: LocalDate): String? = when (attention(today)) {
    PlanAttention.STOPPED -> t("Plan: Ended")
    PlanAttention.LOGIN -> t("Plan: Sign in again")
    PlanAttention.SOON -> when (val left = subscription?.daysLeft(today)) {
        0L -> t("Ends today")
        1L -> t("Ends tomorrow")
        else -> tf("Ends in %lld days", left)
    }
    null -> null
}

internal data class SubscriptionText(
    val top: String,
    val bottom: String?,
    val title: String,
    val detail: String,
    val hint: String? = null,
    val recheck: Boolean = false,
    val missingDate: Boolean = false,
)

// The list and both detail pages must agree, even when another computer still has an old date.
internal fun PlanStatus.subscriptionText(today: LocalDate, loginHosts: String): SubscriptionText? {
    val plan = subscription
    val badge = badge(today)
    plan?.stopped?.let { stopped ->
        val day = Instant.ofEpochMilli(stopped.at.toLong()).atZone(ZoneId.systemDefault()).toLocalDate()
        return SubscriptionText(
            requireNotNull(badge), tf("Detected %@", readingTime(stopped.at, today, includeTime = false)),
            tf("Ended %@", day.planDay()),
            tf("Not renewed or payment failed. Detected %@.", readingTime(stopped.at, today)),
            hint = t("Not renewed or payment failed. New sessions can’t start."), recheck = true,
        )
    }
    if (loginRequired) {
        val message = tf("Sign-in expired. Sign in again on %@.", loginHosts)
        val title = requireNotNull(badge)
        return SubscriptionText(title, null, title, message, hint = message)
    }
    if (plan == null) return null
    val date = plan.date
    val day = date?.day?.let(::calendarDay)
    val left = plan.daysLeft(today)
    if (date == null || day == null || left == null) {
        val message = t("No date in the sign-in")
        return SubscriptionText(t("Set end date"), message, t("No expiry date yet"), tf("Plan: %@.", message),
            missingDate = true)
    }
    val manual = date.source == "user"
    val estimated = date.source == "estimated"
    if (left < 0) {
        val title = if (estimated) t("Waiting for the next estimate") else tf("%@ has passed", day.planDay())
        val note = when {
            manual -> t("Set by you")
            estimated -> t("Estimated from the subscription start date. Check the provider’s website")
            else -> t("No new date has been confirmed")
        }
        return SubscriptionText(title, note.takeUnless { estimated }, title, tf("Plan: %@.", note),
            recheck = date.source == "exact")
    }
    val label = if (estimated) tf("around %@", day.planDay()) else day.planDay()
    val title = if (plan.renews) tf("Renews %@", label) else tf("Ends %@", label)
    val remaining = when (left) {
        0L -> if (plan.renews) t("Renews today") else t("Ends today")
        1L -> t("1 day left")
        else -> tf("Plan: %lld days left", left)
    }
    if (badge != null) {
        val hint = t("New sessions can’t start after that.")
        return SubscriptionText(badge, label, title, tf("Plan: %@. %@", remaining, hint), hint = hint)
    }
    val asOf = date.asOf?.let(::calendarDay)?.let { tf("As of %@", it.planDay()) }
    val source = when {
        manual -> t("Set by you")
        asOf != null -> asOf
        estimated -> t("Estimated from the subscription start date. Check the provider’s website")
        else -> t("From the vendor’s sign-in")
    }
    val bottom = if (manual) "$source · $remaining" else asOf ?: remaining
    return SubscriptionText(title, bottom, title, tf("Plan: %@. %@", remaining, tf("Plan: %@.", source)))
}

internal fun Subscription.impactText(): String? {
    val jobs = routines?.takeIf { it > 0 }?.let { if (it == 1) t("1 routine") else tf("%lld routines", it) }
    val agents = bots?.takeIf { it > 0 }?.let { if (it == 1) t("1 Bot") else tf("%lld Bots", it) }
    val counts = if (jobs != null && agents != null) tf("%@, %@ (plan impact)", jobs, agents)
        else jobs ?: agents ?: return null
    return if (stopped == null) counts else tf("%@. Resumes after renewal.", counts)
}

internal fun CardGroup.planScopeLabel(): String? =
    scope?.takeIf { it.isNotBlank() } ?: windows.firstOrNull()?.limit?.model

internal fun PlanStatus.lastReadingText(today: LocalDate): String? {
    val limits = lastStoppedLimits ?: return null
    val time = limits.maxOfOrNull { it.observedAt }?.takeIf { it > 0 } ?: return null
    val zh = YuyuStrings.isChinese()
    // An old window can have reset since the last reading. Preserve its original percentage.
    val readings = limits.cardGroups(time).flatMap { group ->
        group.windows.mapNotNull { window ->
            val used = window.limit.usedPercent ?: return@mapNotNull null
            val label = listOfNotNull(group.planScopeLabel(), shortWindowLabel(window.limit, zh)).joinToString(" ")
            tf("%@: %@ used", label, "${kotlin.math.round(used).toInt()}%")
        }
    }
    if (readings.isEmpty()) return null
    return tf("Last read %@: %@.", readingTime(time, today), readings.joinToString(if (zh) "，" else ", "))
}

internal fun PlanCardItem.subscriptionText(today: LocalDate): SubscriptionText? {
    val names = hosts.filter { it.loginRequired }.distinctBy { it.hostId }.joinToString(" · ") { it.hostName }
    return status.subscriptionText(today, names)
}

internal val PlanCardItem.billingUrl: String?
    get() = if (isProvider) null else when (harness.substringBefore('~')) {
        "claude", "claude-code" -> "https://claude.ai/settings/billing"
        "codex" -> "https://chatgpt.com/#settings/Billing"
        else -> null
    }
