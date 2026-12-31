@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import java.time.LocalDate

internal fun PlanReadError.description(): String = when (this) {
    PlanReadError.TIMEOUT -> t("Reading limits timed out")
    PlanReadError.OFFLINE -> t("Could not reach the provider")
    PlanReadError.DENIED -> t("Access to limits was denied")
    PlanReadError.SIGN_IN -> t("Plan: Sign in again")
    PlanReadError.VERIFY -> words("Verify your account", "要验证账号")
    PlanReadError.OTHER -> t("Could not read plan limits")
}

@Composable
internal fun PlanAttentionSummary(cards: List<PlanCardItem>, today: LocalDate) {
    val counts = cards.mapNotNull { it.status.attention(today) }.groupingBy { it }.eachCount()
    val count = counts.values.sum()
    val colors = Palette.colors
    val detail = listOfNotNull(
        counts[PlanAttention.STOPPED]?.let { tf("Plan: Ended %lld", it) },
        counts[PlanAttention.LOGIN]?.let { tf("Plan: Sign in %lld", it) },
        counts[PlanAttention.SOON]?.let { tf("Plan: Ending soon %lld", it) },
    ).joinToString(" · ")
    val style = YuyuType.facts.tabular.copy(fontSize = 14.5.sp, lineHeight = 20.sp)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            if (count == 1) t("1 account needs your attention") else tf("%lld accounts need your attention", count),
            style = style, fontWeight = FontWeight.SemiBold,
            color = if (PlanAttention.STOPPED in counts) colors.planBadText else colors.att,
        )
        Text(detail, style = style, color = colors.ink3)
    }
}

@Composable
internal fun SubscriptionRows(
    app: AppModel,
    cards: List<PlanCardItem>,
    nowMs: Double,
    mode: PlanLimitDisplayMode,
    open: (PlanCardItem) -> Unit,
    openResets: (PlanCardItem) -> Unit,
) {
    val colors = Palette.colors
    val today = LocalDate.now()
    val (urgent, rest) = cards.partition { it.status.attention(today) != null }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val groups = listOf(
            t("Plan: Needs your attention") to urgent.sortedBy { it.status.attention(today)?.ordinal },
            t("Plan: Other accounts") to rest.sortedByDescending { it.limits.leadTightest(nowMs)?.reached == true },
        )
        for ((groupIndex, entry) in groups.withIndex()) {
            val (title, group) = entry
            if (group.isEmpty()) continue
            if (urgent.isNotEmpty()) {
                Text("$title  ${group.size}", Modifier.padding(start = 4.dp, top = if (groupIndex > 0) 10.dp else 8.dp),
                    style = YuyuType.section, color = colors.ink3)
            }
            YuyuCard(Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                group.forEachIndexed { index, card ->
                    if (index > 0) HorizontalDivider(Modifier.padding(horizontal = 14.dp),
                        thickness = 0.5.dp, color = colors.lineSubtle)
                    key(card.cardKey) {
                        SubscriptionRow(app, card, today, nowMs, mode, { open(card) }, { openResets(card) })
                    }
                }
            }
        }
        if (cards.any { !it.status.unavailable && it.status.subscription?.date?.source == "estimated" }) {
            Text(t("Approximate dates are based on the start date. Check the provider’s website. Tap an account to edit."),
                Modifier.padding(horizontal = 4.dp), style = YuyuType.facts, fontSize = 12.5.sp, color = colors.ink3)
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
    openResets: () -> Unit,
) {
    val colors = Palette.colors
    val status = card.status
    val words = card.subscriptionText(today)
    val groups = card.limits.cardGroups(now)
    val windows = groups.firstOrNull()?.windows.orEmpty()
    val hosts = card.hosts.distinctBy { it.hostId }.joinToString(" · ") { it.hostName }
    // A clickable merges the account text for TalkBack. Nested clickables keep their own actions.
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open)
            .padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 13.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.padding(top = 1.dp), contentAlignment = Alignment.Center) {
            ConcentricLimitRings(ratios = windows.map { it.percent / 100f }.ifEmpty { listOf(0f, 0f) },
                size = 44.dp, strokeWidth = 4.dp, showRemaining = windows.isNotEmpty() && mode.showsRemaining)
            CompositionLocalProvider(LocalContentColor provides colors.ink) {
                AgentMark(card.agentId, size = 16.dp, mono = status.unavailable,
                    modifier = Modifier.alpha(if (status.unavailable) 0.6f else 1f),
                    color = card.color.takeUnless { status.unavailable })
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth()) {
                Layout(modifier = Modifier.weight(1f), content = {
                    Column(Modifier.padding(end = 8.dp)) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp),
                            itemVerticalAlignment = Alignment.CenterVertically) {
                            Text(card.title, style = YuyuType.rowTitle, color = colors.ink)
                            card.planTier?.let { PlanTier(it) }
                        }
                        card.listAccountLabel?.let { Text(it, style = YuyuType.facts, color = colors.ink2) }
                        Text(hosts, style = YuyuType.facts, color = colors.ink3)
                    }
                    if (words != null) DueLines(words, status.attention(today))
                }) { children, constraints ->
                    // Measure both date lines at the full available width before deciding where they fit.
                    val loose = constraints.copy(minWidth = 0, minHeight = 0)
                    val identity = children.first().measure(loose)
                    val dates = children.drop(1).map { it.measure(loose) }
                    val combined = identity.width + (dates.maxOfOrNull { it.width } ?: 0)
                    val width = constraints.constrainWidth(combined)
                    val stacked = combined > width
                    val dateTop = if (stacked) identity.height + 4.dp.roundToPx() else 0
                    layout(width, maxOf(identity.height, dateTop + dates.sumOf { it.height })) {
                        identity.placeRelative(0, 0)
                        var y = dateTop
                        for (line in dates) {
                            line.placeRelative(if (stacked) 0 else width - line.width, y)
                            y += line.height
                        }
                    }
                }
                YuyuIconView(YuyuIcon.ChevronRight, Modifier.padding(top = 3.dp, start = 2.dp),
                    size = 14.dp, tint = colors.faint)
            }
            groups.forEachIndexed { index, group -> WindowLine(group, mode, now, showReset = index == 0) }
            val locale = YuyuStrings.activeLocale()
            for (balance in card.balances) {
                Text(listOfNotNull(balance.localizedLabel(locale), balance.formattedAmount(locale),
                    balance.expiryNote(now, locale)).joinToString(" · "), style = YuyuType.facts, color = colors.ink2)
            }
            card.resets?.let {
                PlanButton(if (it.count > 0) tf("Reset credits · %lld", it.count) else t("Reset credits"),
                    enabled = card.resetSource != null, onClick = openResets)
            }
            if (status.errors.isNotEmpty()) SubscriptionFeedback(card, rememberSubscriptionActions(app))
            words?.hint?.let { hint ->
                UsageRow(Modifier.fillMaxWidth().padding(top = 2.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(hint, Modifier.weight(1f), style = YuyuType.facts, fontSize = 13.5.sp,
                        lineHeight = 19.sp, color = colors.ink2)
                    if (status.attention(today) != PlanAttention.LOGIN) PlanWebsiteButton(card)
                }
            }
        }
    }
}

@Composable
internal fun PlanTier(tier: String) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(6.dp)
    Text(tier, Modifier.background(colors.subtle, shape).border(0.5.dp, colors.line, shape)
        .padding(horizontal = 6.dp, vertical = 1.dp), style = YuyuType.tag, lineHeight = 15.sp, color = colors.ink2)
}

@Composable
private fun DueLines(words: SubscriptionText, attention: PlanAttention?) {
    val colors = Palette.colors
    if (attention != null) {
        val stopped = attention == PlanAttention.STOPPED
        Text(words.top, Modifier.background(if (stopped) colors.dangerTint else colors.attTint,
            RoundedCornerShape(6.dp)).padding(horizontal = 8.dp), style = YuyuType.tag.tabular,
            fontSize = 12.sp, lineHeight = 20.sp, color = if (stopped) colors.danger else colors.att)
    } else {
        Text(words.top, style = YuyuType.facts.tabular, fontSize = 13.5.sp, lineHeight = 21.sp,
            color = if (words.missingDate) colors.control else colors.ink)
    }
    words.bottom?.let { Text(it, style = YuyuType.facts.tabular, color = colors.ink3) }
}

@Composable
private fun WindowLine(group: CardGroup, mode: PlanLimitDisplayMode, now: Double, showReset: Boolean) {
    val colors = Palette.colors
    val zh = YuyuStrings.isChinese()
    val style = YuyuType.facts.tabular.copy(fontSize = 12.5.sp)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        group.planScopeLabel()?.let { Text(it, style = style, color = colors.ink2) }
        for (window in group.windows) {
            val color = when (window.level) {
                PlanLimitLevel.BAD -> colors.planBadText
                PlanLimitLevel.WARN -> colors.planWarnText
                PlanLimitLevel.OK -> colors.ink
            }
            Text(buildAnnotatedString {
                append(shortWindowLabel(window.limit, zh))
                append(" ")
                withStyle(SpanStyle(color = color, fontWeight = FontWeight.SemiBold)) {
                    append(window.formattedPercent(mode))
                }
                if (showReset) window.limit.resetsAt?.let { append(" " + formatResetShort(it, now, zh)) }
            }, style = style, color = colors.ink3)
        }
    }
}

@Composable
internal fun PlanWebsiteButton(card: PlanCardItem, pill: Boolean = false) {
    val url = card.billingUrl ?: return
    val context = LocalContext.current
    PlanButton(t("Plan: Open website"), external = true, pill = pill) { openExternalUrl(context, url) }
}

@Composable
internal fun PlanButton(
    label: String,
    enabled: Boolean = true,
    external: Boolean = false,
    loading: Boolean = false,
    pill: Boolean = false,
    onClick: () -> Unit,
) {
    if (pill) {
        UsagePill(label, Modifier.fillMaxWidth(), enabled, loading, onClick)
        return
    }
    val colors = Palette.colors
    val shape = RoundedCornerShape(8.dp)
    val surface = Modifier.background(colors.card).border(1.dp, colors.lineStrong, shape)
    Row(Modifier.alpha(if (enabled || loading) 1f else 0.5f).clip(shape).then(surface)
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .heightIn(min = 32.dp).padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (loading) DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
        Text(label, Modifier.weight(1f, fill = false), style = YuyuType.buttonSmall, color = colors.ink)
        if (external) YuyuIconView(YuyuIcon.External, size = 14.dp, tint = colors.ink)
    }
}
