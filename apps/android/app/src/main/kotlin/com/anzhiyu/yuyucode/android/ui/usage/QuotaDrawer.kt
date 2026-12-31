package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import java.time.LocalDate

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QuotaDrawer(
    app: AppModel, state: QuotaListState, accounts: List<AccountRow>, now: Double, left: Boolean,
    reset: (PlanCardItem) -> Unit, navigate: (AppRoute) -> Unit,
) {
    val (host, id) = state.opened ?: return
    val close = { state.opened = null }
    val row = accounts.singleOrNull { it.id == id && it.card.hosts.any { h -> h.hostId == host } }
    if (row == null) {
        LaunchedEffect(host, id) { close() }
        return
    }
    key(host, id) {
        val card = row.card
        val go: (AppRoute) -> Unit = { close(); navigate(it) }
        val actions = rememberSubscriptionActions(app)
        val edit = rememberPlanEditor(card, actions)
        val windows = !row.unavailable && row.account.groups.any { it.windows.isNotEmpty() }
        ModalBottomSheet(
            onDismissRequest = close,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            shape = RoundedCornerShape(topStart = 32.dp, topEnd = 32.dp),
            containerColor = usageColors.page,
            dragHandle = {
                Box(Modifier.padding(top = 7.dp, bottom = 4.dp).size(36.dp, 5.dp)
                    .background(Palette.colors.ink3.copy(alpha = .36f), CircleShape))
            },
        ) {
            // Open to the end of the summary. The first upward scroll makes room for the existing controls.
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val density = LocalDensity.current
                val scroll = rememberScrollState()
                var summary by remember { mutableIntStateOf(0) }
                var expanded by remember { mutableStateOf(false) }
                LaunchedEffect(scroll) {
                    snapshotFlow { scroll.value }.collect { if (it > 0) expanded = true }
                }
                val cap = maxHeight * .94f
                val initial = if (summary > 0) with(density) { summary.toDp() } else minOf(550.dp, cap)
                val height by animateDpAsState(if (expanded) cap else minOf(initial, cap), label = "quota sheet")
                Column(Modifier.fillMaxWidth().heightIn(max = height).verticalScroll(scroll)) {
                    Column(Modifier.fillMaxWidth().onSizeChanged { summary = it.height }.padding(horizontal = 16.dp)) {
                        DrawerTitle(row, close)
                        DrawerReading(app, row, left, actions, go)
                        if (windows) {
                            DrawerWindows(row.account.groups, now, left, row.failed)
                            Spacer(Modifier.height(12.dp))
                        }
                        DrawerAccount(row, edit)
                        Spacer(Modifier.height(18.dp))
                    }
                    Column(Modifier.fillMaxWidth().padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        DrawerReminders(row, edit, actions, go)
                        if (windows) {
                            UsageRow(Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                UsageHeading(t("Usage windows"), Modifier.weight(1f))
                                PlanLimitDisplaySwitch(if (left) PlanLimitDisplayMode.LEFT else PlanLimitDisplayMode.USED,
                                    app::setPlanLimitDisplayMode)
                            }
                            PlanWindowNote(left)
                        }
                        PlanBalancesAndCredits(card, now) { reset(card) }
                        DrawerActions(card, host, actions, rememberUsageReadClock(now), go)
                        PlanComputers(app, card, go)
                    }
                }
            }
        }
    }
}

@Composable
private fun DrawerTitle(row: AccountRow, close: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(bottom = 20.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        AgentMark(row.card.harness, size = 26.dp, color = row.card.color)
        UsageRow(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(row.name, Modifier.weight(1f, fill = false), fontSize = 20.sp, lineHeight = 25.sp,
                color = Palette.colors.ink, fontWeight = FontWeight.SemiBold)
            row.card.planTier?.let { UsageCaption(it, size = 14) }
        }
        Box(Modifier.size(40.dp).clip(CircleShape).background(usageColors.track)
            .clickable(role = Role.Button, onClick = close), contentAlignment = Alignment.Center) {
            YuyuIconView(YuyuIcon.Close, size = 18.dp, tint = Palette.colors.ink2, contentDescription = t("Close"))
        }
    }
}

@Composable
private fun DrawerReading(
    app: AppModel, row: AccountRow, left: Boolean, actions: SubscriptionActions, go: (AppRoute) -> Unit,
) {
    val card = row.card
    val colors = usageColors
    // When multiple windows are exhausted, the last one to reset determines recovery.
    val line = row.account.line
    val window = if (line.kind == "back") row.account.lead.firstOrNull {
        it.reached && !it.covered && it.name == line.window && it.resetsAt == line.at
    } else row.account.fullest
    val faded = if (row.failed && !row.unavailable) .42f else 1f
    val ink = when {
        row.unavailable || row.failed -> colors.status(row, Palette.colors.ink)
        window?.reached == true -> colors.red
        window?.analysis?.tone == QuotaTone.WARN -> colors.warn
        else -> colors.status(row, Palette.colors.ink)
    }
    UsageRow(Modifier.fillMaxWidth().padding(horizontal = 10.dp).padding(bottom = 22.dp),
        horizontalArrangement = Arrangement.spacedBy(26.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.alpha(faded)) { QuotaRings(row, left, 128, strokeWidth = 10f, gap = 3.5f) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (!row.unavailable && window != null) {
                val percent = window.displayPercent(left)
                Row(Modifier.fillMaxWidth().alpha(faded), verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (percent == null) {
                        Text(t("Used up"), fontSize = 23.sp, fontWeight = FontWeight.SemiBold, color = colors.red)
                    } else {
                        Text(buildAnnotatedString {
                            append(percent.toString())
                            withStyle(SpanStyle(fontSize = 24.sp)) { append("%") }
                        }, style = usageNumber(46), color = ink)
                    }
                    UsageCaption(window.name, Modifier.padding(bottom = 6.dp), 15)
                }
            }
            if (row.message.isNotBlank()) {
                Text(row.message, fontSize = 15.sp, lineHeight = 20.sp, color = ink, fontWeight = FontWeight.Medium)
            }
            when {
                row.account.attention == "stopped" -> card.subscriptionText(LocalDate.now())?.let { UsageCaption(it.title) }
                row.unavailable -> Unit
                row.failed -> row.age?.let { UsageCaption(it) }
                else -> window?.resetsAt?.let { UsageCaption(formatExactDateTime(it, YuyuStrings.isChinese())) }
            }
            if (row.unavailable || row.failed) Recovery(app, row, go, actions, showAge = false)
        }
    }
}

@Composable
private fun DrawerWindows(groups: List<PageGroup>, now: Double, left: Boolean, stale: Boolean) {
    var exact by remember { mutableStateOf(false) }
    val label = if (exact) t("Show time until reset") else t("Show exact reset times")
    UsageSurface(Modifier.clip(RoundedCornerShape(20.dp)).clickable(onClickLabel = label) { exact = !exact },
        20, PaddingValues(horizontal = 16.dp)) {
        var first = true
        for (group in groups) for (window in group.windows) {
            if (!first) PlanDivider()
            first = false
            val name = listOfNotNull(group.name?.takeUnless { it == window.name }, window.name).joinToString(" ")
            val countdown = window.resetText(now)
            val time = window.analysis?.limit?.resetsAt?.let { formatExactDateTime(it, YuyuStrings.isChinese()) }
            val value = window.quotaText(left)
            val read = listOfNotNull(name, value, countdown, time).joinToString(", ")
            val color = when (window.analysis?.tone) {
                QuotaTone.BAD -> usageColors.red
                QuotaTone.WARN -> usageColors.warn
                else -> Palette.colors.ink
            }
            UsageRow(Modifier.fillMaxWidth().heightIn(min = 50.dp).alpha(if (stale) .42f else 1f)
                .clearAndSetSemantics { contentDescription = read }.padding(vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Text(name, Modifier.weight(.34f), fontSize = 15.5.sp, color = Palette.colors.ink)
                Row(Modifier.weight(.66f), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End)) {
                    (if (exact) time ?: countdown else countdown ?: time)?.let {
                        Text(it, Modifier.weight(1f, fill = false), fontSize = 14.sp, color = Palette.colors.ink3,
                            textAlign = TextAlign.End)
                    }
                    val width = if (largeUsageText) Modifier else Modifier.width(54.dp)
                    if (window.displayPercent(left) == null) {
                        Text(value, width, fontSize = 15.sp, textAlign = TextAlign.End,
                            fontWeight = FontWeight.SemiBold, color = usageColors.red)
                    } else Text(value, width, style = usageNumber(16), textAlign = TextAlign.End, color = color)
                }
            }
        }
    }
}

@Composable
private fun DrawerAccount(row: AccountRow, editor: PlanEditor) {
    val card = row.card
    val context = LocalContext.current
    val info = card.subscriptionText(LocalDate.now())
    UsageSurface(radius = 20, padding = PaddingValues(horizontal = 16.dp)) {
        if (info != null || editor.available) {
            val change = if (editor.available) Modifier.clickable(enabled = editor.enabled,
                role = Role.Button, onClickLabel = t("Change date"), onClick = editor.open) else Modifier
            UsageRow(change.fillMaxWidth().heightIn(min = 50.dp).padding(vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(t("Plan: Subscription"), Modifier.weight(.29f), fontSize = 15.5.sp, color = Palette.colors.ink)
                val days = row.account.days?.takeIf { it >= 0 && !row.unavailable }
                val title = if (info == null || info.missingDate) t("Set end date") else info.title
                val secondary = Palette.colors.ink3
                Text(buildAnnotatedString {
                    append(title)
                    if (days != null) withStyle(SpanStyle(color = secondary, fontWeight = FontWeight.Normal)) {
                        append("  " + tf("Plan: %lld days left", days))
                    }
                }, Modifier.weight(.71f), textAlign = TextAlign.End, fontSize = 14.5.sp,
                    color = Palette.colors.ink, fontWeight = FontWeight.Medium)
                if (editor.available) YuyuIconView(YuyuIcon.ChevronRight, size = 15.dp, tint = Palette.colors.ink3)
            }
            PlanDivider()
        }
        UsageRow(Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(t("Computer"), fontSize = 15.5.sp, color = Palette.colors.ink)
            val hosts = card.hosts.distinctBy { it.hostId }.joinToString(words(", ", "、")) { it.hostName }
            Text(hosts, Modifier.weight(1f), color = Palette.colors.ink3, textAlign = TextAlign.End, fontSize = 14.5.sp)
        }
        card.billingUrl?.let { url ->
            PlanDivider()
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { openExternalUrl(context, url) }
                .heightIn(min = 50.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(t("Plan: Website"), Modifier.weight(1f), fontSize = 15.5.sp, color = Palette.colors.ink)
                UsageCaption(t("Open"), size = 14)
                YuyuIconView(YuyuIcon.ChevronRight, size = 15.dp, tint = Palette.colors.ink3)
            }
        }
    }
}

@Composable
private fun DrawerReminders(row: AccountRow, edit: PlanEditor, actions: SubscriptionActions, go: (AppRoute) -> Unit) {
    val card = row.card
    val sub = card.status.subscription
    val impact = row.account.attention in listOf("soon", "stopped")
    val note = card.subscriptionText(LocalDate.now())
    if (note == null && actions.error == null && !(row.unavailable && row.failed)) return
    UsageSurface(Modifier.padding(horizontal = 16.dp), 20, PaddingValues(horizontal = 16.dp)) {
        if (note != null) UsageCaption(note.detail, Modifier.padding(vertical = 10.dp))
        if (edit.available && sub != null) RenewalRow(card, sub, actions, edit.enabled)
        if (impact && sub != null) SubscriptionImpact(card, sub, go, divider = edit.available, enabled = !edit.offline)
        if (row.account.attention == "stopped") card.status.lastReadingText(LocalDate.now())?.let {
            UsageCaption(it, Modifier.padding(vertical = 8.dp))
        }
        if (note?.recheck == true) PlanLinkRow(t("Recheck"), !edit.offline && !actions.press.waits) { actions.run(card) }
        if (row.account.attention == "login") {
            card.hosts.filter { it.loginRequired && it.deviceCode }.forEach { host ->
                PlanLinkRow(t("Sign in with a device code") + " · " + host.hostName, host.isOnline) {
                    go(AppRoute.AgentDetail(host.hostId, host.agentId))
                }
            }
        }
        PlanEditorHint(edit, note != null)
        if (!row.failed || row.unavailable) SubscriptionFeedback(card, actions)
    }
}

@Composable
private fun DrawerActions(
    card: PlanCardItem, host: String, actions: SubscriptionActions, clock: UsageReadClock, go: (AppRoute) -> Unit,
) {
    UsageSurface(Modifier.padding(horizontal = 16.dp), 20, PaddingValues(horizontal = 16.dp)) {
        card.subtitle?.let { UsageCaption(it, Modifier.padding(top = 12.dp)) }
        val owner = card.hosts.firstOrNull { it.hostId == host }
        if (!card.isProvider && owner != null) {
            PlanLinkRow(t("View usage for this account")) {
                go(AppRoute.Usage(owner.hostId, owner.agentId, card.cardKey, quota = false))
            }
            PlanDivider()
            PlanLinkRow(t("Account settings")) { go(AppRoute.AgentDetail(owner.hostId, owner.agentId)) }
            PlanDivider()
        }
        val enabled = card.hosts.any { it.isOnline } && !actions.press.waits
        UsageRow(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button) { actions.run(card) }
            .heightIn(min = 50.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(t("Plan: Read again"), Modifier.weight(1f), style = YuyuType.rowTitle,
                color = if (enabled) Palette.colors.ink else Palette.colors.ink3)
            if (actions.press.shows) DotMatrix(size = 16.dp, color = Palette.colors.ink3, animated = true)
            else card.readAt?.let {
                UsageCaption(if (owner?.isOnline == false) clock.lastRead(it, true)
                    else tf("Plan: Last %@", clock.stamp(it)), size = 14)
            }
        }
    }
}
