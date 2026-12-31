package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.AgentStatus.Subscription
import java.time.LocalDate
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit

val subscriptionPlansEnabled = true

enum class PlanAttention { STOPPED, LOGIN, SOON }
enum class PlanReadError { TIMEOUT, OFFLINE, DENIED, SIGN_IN, VERIFY, OTHER }

val AgentStatus.needsPlanLogin: Boolean
    get() = credentialExpired == true || signIn == "expired" ||
        (signIn == "required" && (account?.kind == "account" || subscription != null))

val AgentStatus.planUnavailable: Boolean
    get() = needsPlanLogin || subscription?.stopped != null

val AgentStatus.canEditSubscription: Boolean
    get() = subscription != null && signIn == "signed-in" && !needsPlanLogin &&
        isListed && officialDisabled != true && accountKey != null

fun calendarDay(day: String): LocalDate? {
    if (day.length != 10) return null
    return try {
        LocalDate.parse(day).takeIf { it.year in 100..9999 }
    } catch (_: DateTimeParseException) {
        null
    }
}

fun Subscription.daysLeft(today: LocalDate): Long? =
    date?.day?.let(::calendarDay)?.let { ChronoUnit.DAYS.between(today, it) }

data class PlanStatus(
    val subscription: Subscription? = null,
    val loginRequired: Boolean = false,
    val errors: Map<Pair<String, String>, PlanReadError> = emptyMap(),
    /** Historical only. Never count these windows as available quota. */
    val lastStoppedLimits: List<PlanLimit>? = null,
) {
    val unavailable: Boolean get() = loginRequired || subscription?.stopped != null

    fun attention(today: LocalDate): PlanAttention? = when {
        subscription?.stopped != null -> PlanAttention.STOPPED
        loginRequired -> PlanAttention.LOGIN
        subscription != null && !subscription.renews &&
            (subscription.daysLeft(today) ?: -1L) in 0L..7L -> PlanAttention.SOON
        else -> null
    }
}

private fun Subscription.rank(): Int = when (date?.source) {
    "exact" -> 0
    "user" -> 1
    "estimated" -> 2
    else -> if (date == null) 4 else 3
}

// Date quality, explicit renewal choice and live quota observations have independent clocks.
internal fun mergeSubscriptions(known: List<Subscription>): Subscription? {
    val best = known.minWithOrNull(compareBy<Subscription> { it.rank() }
        .thenByDescending { it.date?.checkedAt ?: 0.0 }) ?: return null
    val chosen = best.takeIf { it.renewsSet == true } ?: known.firstOrNull { it.renewsSet == true }
    return best.copy(
        renews = chosen?.renews ?: best.renews,
        renewsSet = chosen?.renewsSet,
        stopped = known.mapNotNull { it.stopped }.minByOrNull { it.at },
        routines = known.mapNotNull { it.routines }.takeIf { it.isNotEmpty() }?.sum(),
        bots = known.mapNotNull { it.bots }.takeIf { it.isNotEmpty() }?.sum(),
    )
}

private fun safeReason(error: String, verify: Boolean): PlanReadError = when {
    verify -> PlanReadError.VERIFY
    error.contains("401") || error.contains("unauthorized", true) ||
        error.contains("sign in", true) || error.contains("login expired", true) -> PlanReadError.SIGN_IN
    error.contains("timeout", true) || error.contains("timed out", true) -> PlanReadError.TIMEOUT
    error.contains("offline", true) || error.contains("network", true) || error.contains("proxy", true) -> PlanReadError.OFFLINE
    error.contains("403") || error.contains("denied", true) -> PlanReadError.DENIED
    else -> PlanReadError.OTHER
}

internal fun PlanLimitSource.withPlanStatus(agents: Map<Pair<String, String>, AgentStatus>): PlanLimitSource {
    if (cardKey.startsWith("provider:")) return this
    val members = hostAgentRefs.mapNotNull(agents::get)
    val subscription = mergeSubscriptions(members.mapNotNull { it.subscription })
    val status = PlanStatus(
        subscription = subscription,
        lastStoppedLimits = limits.takeIf { subscription?.stopped != null && it.isNotEmpty() },
        loginRequired = members.any { it.needsPlanLogin },
        errors = hostAgentRefs.mapNotNull { ref ->
            agents[ref]?.limitsError?.let { ref to safeReason(it, agents[ref]?.limitsErrorAction?.kind == "verify-account") }
        }.toMap(),
    )
    val stale = status.unavailable || (primaryHostId to agentId) in status.errors
    return copy(status = status, limits = if (stale) emptyList() else limits)
}
