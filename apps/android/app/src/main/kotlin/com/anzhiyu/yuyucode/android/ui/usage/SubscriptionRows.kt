package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

internal fun LocalDate.planDay(): String {
    val chinese = YuyuStrings.isChinese()
    return format(DateTimeFormatter.ofPattern(if (chinese) "M月d日" else "MMM d",
        if (chinese) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH))
}

internal fun AgentStatus.Subscription.dateText(today: LocalDate): String {
    val date = date ?: return t("No expiry date yet")
    val day = calendarDay(date.day)?.planDay() ?: return t("No expiry date yet")
    val label = when (date.source) {
        "estimated" -> tf("around %@", day)
        "user" -> tf("%@ · Entered by you", day)
        else -> day
    }
    val past = (daysLeft(today) ?: 0L) < 0
    return when {
        past && date.source == "estimated" -> t("Waiting for the next estimate")
        past && date.source == "exact" -> tf("%@ has passed. Awaiting confirmation.", label)
        past -> tf("%@ has passed", label)
        renews -> tf("Renews %@", label)
        else -> tf("Plan: Expires %@", label)
    }
}

internal fun PlanStatus.badge(today: LocalDate): String? = when (attention(today)) {
    PlanAttention.STOPPED -> t("Plan stopped")
    PlanAttention.LOGIN -> t("Plan: Sign in again")
    PlanAttention.SOON -> when (val left = subscription?.daysLeft(today)) {
        0L -> t("Expires today")
        1L -> t("Expires tomorrow")
        else -> tf("Expires in %lld days", left)
    }
    null -> null
}

internal fun PlanReadError.description(): String = t(when (this) {
    PlanReadError.TIMEOUT -> "Reading limits timed out"
    PlanReadError.OFFLINE -> "Could not reach the provider"
    PlanReadError.DENIED -> "Access to limits was denied"
    PlanReadError.OTHER -> "Could not read plan limits"
})

@Composable
internal fun PlanAttentionSummary(cards: List<PlanCardItem>, today: LocalDate) {
    val counts = cards.mapNotNull { it.status.attention(today) }.groupingBy { it }.eachCount()
    val count = counts.values.sum()
    if (count == 0) return
    val colors = Palette.colors
    val stopped = counts[PlanAttention.STOPPED] ?: 0
    Text(
        if (count == 1) t("1 account needs your attention") else tf("%lld accounts need your attention", count),
        style = YuyuType.buttonSmall,
        color = if (stopped > 0) colors.danger else colors.warning,
    )
    Text(
        tf("Stopped %lld · Sign in %lld · Expiring %lld", stopped,
            counts[PlanAttention.LOGIN] ?: 0, counts[PlanAttention.SOON] ?: 0),
        style = YuyuType.tag, color = colors.ink3,
    )
}

@Composable
internal fun SubscriptionRows(
    app: AppModel,
    cards: List<PlanCardItem>,
    nowMs: Double,
    mode: PlanLimitDisplayMode,
    open: (PlanCardItem) -> Unit,
) {
    val colors = Palette.colors
    val today = LocalDate.now()
    val (urgent, rest) = cards.partition { it.status.attention(today) != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val groups = listOf(
            t("Plan: Needs your attention") to urgent.sortedBy { it.status.attention(today)?.ordinal },
            t("Plan: Other accounts") to rest.sortedByDescending { it.limits.tightest(nowMs)?.reached == true },
        )
        for ((title, group) in groups) {
            if (group.isEmpty()) continue
            if (urgent.isNotEmpty()) Text("$title  ${group.size}", style = YuyuType.section, color = colors.ink3)
            YuyuCard(Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                group.forEachIndexed { index, card ->
                    if (index > 0) HorizontalDivider(Modifier.padding(start = 60.dp), color = colors.line)
                    androidx.compose.runtime.key(card.cardKey) {
                        SubscriptionRow(app, card, today, nowMs, mode) { open(card) }
                    }
                }
            }
        }
        if (cards.any { it.status.subscription?.date?.source == "estimated" }) {
            Text(t("Approximate dates are based on the start date. Check the provider’s website."),
                style = YuyuType.tag, color = colors.ink3)
        }
    }
}

@Composable
private fun SubscriptionRow(
    app: AppModel,
    card: PlanCardItem,
    today: LocalDate,
    now: Double,
    mode: PlanLimitDisplayMode,
    open: () -> Unit,
) {
    val colors = Palette.colors
    val status = card.status
    val sub = status.subscription
    val badge = status.badge(today)
    val stopped = sub?.stopped != null
    val windows = card.limits.cardWindows(now)
    val hosts = card.hosts.distinctBy { it.hostId }.joinToString(" · ") { it.hostName }
    val zh = YuyuStrings.isChinese()
    Row(
        Modifier.fillMaxWidth().clickable(onClick = open).padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            ConcentricLimitRings(ratios = windows.map { it.percent / 100f }.ifEmpty { listOf(0f, 0f) },
                size = 38.dp, strokeWidth = 2.5.dp, showRemaining = windows.isNotEmpty() && mode.showsRemaining)
            AgentMark(card.agentId, size = 15.dp)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            UsageRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(listOfNotNull(card.title, card.planTier).joinToString(" · "),
                        style = YuyuType.rowTitle, color = colors.ink, maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis)
                    if (card.isProvider) card.subtitle?.let { Text(it, style = YuyuType.tag, color = colors.ink2) }
                    Text(hosts, style = YuyuType.tag, color = colors.ink3, maxLines = usageLineLimit,
                        overflow = TextOverflow.Ellipsis)
                }
                Column(horizontalAlignment = Alignment.End, modifier = Modifier.widthIn(max = 154.dp)) {
                    if (badge != null) Text(badge,
                        Modifier.background(if (stopped) colors.dangerTint else colors.warningTint,
                            RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
                        style = YuyuType.buttonSmall, color = if (stopped) colors.danger else colors.warning)
                    if (sub != null && !stopped) {
                        Text(sub.dateText(today), style = YuyuType.facts, color = colors.ink2)
                        sub.date?.asOf?.let(::calendarDay)?.let {
                            Text(tf("As of %@", it.planDay()), style = YuyuType.tag, color = colors.ink3)
                        }
                    }
                }
            }
            if (stopped) Text(t("The plan ended or a payment failed."), style = YuyuType.facts, color = colors.ink2)
            else if (status.loginRequired) {
                val where = card.hosts.filter { it.loginRequired }.joinToString(" · ") { it.hostName }
                Text(tf("Sign in again on %@", where), style = YuyuType.facts, color = colors.ink2)
            }
            for ((ref, reason) in status.errors) {
                val name = card.hosts.firstOrNull { it.hostId == ref.first }?.hostName.orEmpty()
                Text("$name · ${reason.description()}", style = YuyuType.facts, color = colors.warning)
            }
            if (status.errors.isNotEmpty()) {
                val actions = rememberSubscriptionActions(app)
                if (actions.error == null) {
                    YuyuButton(text = t("Try again"), compact = true, loading = actions.press.shows,
                        enabled = !actions.press.waits, onClick = { actions.run(card) })
                } else PlanActionError(card, actions)
            }
            val tightest = card.limits.tightest(now)
            val shown = if (card.limits.cardGroups(now).usesModelGroupPresentation()) listOfNotNull(tightest)
                else windows
            for (window in shown) {
                val label = listOfNotNull(window.limit.model, shortWindowLabel(window.limit, zh)).joinToString(" · ")
                val reset = window.limit.resetsAt?.let { formatResetShort(it, now, zh) }
                val value = if (window.limit.isStale(now)) "0%" else window.formattedPercent(mode)
                val color = when (window.level) {
                    PlanLimitLevel.BAD -> colors.planBadText
                    PlanLimitLevel.WARN -> colors.planWarnText
                    PlanLimitLevel.OK -> colors.ink2
                }
                Text(listOfNotNull(label, value, reset).joinToString("  "), style = YuyuType.facts.tabular, color = color)
            }
            val locale = YuyuStrings.activeLocale()
            for (balance in card.balances) {
                Text(listOfNotNull(balance.localizedLabel(locale), balance.formattedAmount(locale),
                    balance.expiryNote(now, locale)).joinToString(" · "), style = YuyuType.facts, color = colors.ink2)
            }
            card.resets?.let {
                Text(if (it.count > 0) tf("Reset credits · %lld", it.count) else t("Reset credits"),
                    style = YuyuType.facts, color = colors.ink2)
            }
            if (badge != null && sub != null) PlanWebsiteButton(card)
        }
    }
}

@Composable
internal fun PlanWebsiteButton(card: PlanCardItem) {
    if (card.harness !in setOf("claude", "claude-code") || card.isProvider) return
    val context = LocalContext.current
    YuyuButton(text = t("Plan: Open website"), icon = YuyuIcon.External, compact = true,
        style = YuyuButtonStyle.Subtle, maxLines = 2,
        onClick = { openExternalUrl(context, "https://claude.ai/settings/billing") })
}
