package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.client.SubscriptionChange
import com.anzhiyu.yuyucode.kit.model.AgentStatus.Subscription
import com.anzhiyu.yuyucode.kit.model.PlanAttention
import com.anzhiyu.yuyucode.kit.model.PlanReadError
import com.anzhiyu.yuyucode.kit.model.calendarDay
import java.time.LocalDate

internal class PlanEditor(
    val available: Boolean, val enabled: Boolean, val offline: Boolean, val missingAccount: Boolean,
    val noTargets: Boolean, val open: () -> Unit,
)

@Composable
internal fun rememberPlanEditor(card: PlanCardItem, actions: SubscriptionActions): PlanEditor {
    val sub = card.status.subscription
    val attention = card.status.attention(LocalDate.now())
    val editable = card.hosts.filter { it.editable }
    val targets = editable.filter { it.isOnline }
    val enabled = targets.isNotEmpty() && !actions.press.waits
    val available = sub != null && attention != PlanAttention.STOPPED &&
        (attention != PlanAttention.LOGIN || targets.isNotEmpty())
    var picking by remember(card.cardKey) { mutableStateOf(false) }
    if (picking && available && sub != null) PlanDateDialog(sub, enabled, targets, onDismiss = { picking = false }) { day ->
        picking = false
        actions.run(card, SubscriptionChange.Day(day))
    }
    return PlanEditor(available, enabled, card.hosts.none { it.isOnline }, editable.isEmpty(), targets.isEmpty()) {
        picking = true
    }
}

@Composable
internal fun PlanEditorHint(edit: PlanEditor, hasText: Boolean) {
    if ((edit.available && edit.noTargets) || (edit.offline && hasText)) {
        Text(if (!edit.offline && edit.missingAccount) t("Sign in with a verifiable account to edit this plan.")
            else t("No computer that can edit this account is online"),
            Modifier.padding(vertical = 8.dp), style = YuyuType.facts, color = Palette.colors.ink3)
    }
}

// Both callers supply a card with zero padding so the header fills its rounded corners.
@Composable
internal fun SubscriptionPanel(
    app: AppModel,
    card: PlanCardItem,
    onNavigate: (AppRoute) -> Unit,
    inAgent: Boolean = false,
    sharedActions: SubscriptionActions? = null,
) {
    key(card.cardKey) {
        val actions = sharedActions ?: rememberSubscriptionActions(app)
        val today = LocalDate.now()
        val words = card.subscriptionText(today)
        val attention = card.status.attention(today)
        val sub = card.status.subscription
        val stopped = attention == PlanAttention.STOPPED
        val soon = attention == PlanAttention.SOON
        val online = card.hosts.any { it.isOnline }
        val edit = rememberPlanEditor(card, actions)
        val editor = edit.available
        val enabled = edit.enabled
        if (words != null) {
            SubscriptionHeader(card, words, attention, actions, enabled, inAgent, onNavigate, edit.open)
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp)) {
            if (editor && sub != null) {
                RenewalRow(card, sub, actions, enabled)
                if (!soon) {
                    PlanDivider()
                    PlanLinkRow(if (sub.date?.day?.let(::calendarDay) == null) t("Set end date") else t("Change date"),
                        enabled = enabled, onClick = edit.open)
                }
            }
            if (soon || stopped) {
                sub?.let { SubscriptionImpact(card, it, onNavigate, divider = editor, enabled = online) }
            } else if (words != null) {
                card.billingUrl?.let { url ->
                    val context = LocalContext.current
                    if (editor) PlanDivider()
                    PlanLinkRow(t("Manage subscription"), enabled = online, external = true) { openExternalUrl(context, url) }
                }
            }
            PlanEditorHint(edit, words != null)
            if (card.status.errors.isNotEmpty() || actions.error != null) {
                Column(Modifier.padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    SubscriptionFeedback(card, actions)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SubscriptionHeader(
    card: PlanCardItem,
    words: SubscriptionText,
    attention: PlanAttention?,
    actions: SubscriptionActions,
    enabled: Boolean,
    inAgent: Boolean,
    onNavigate: (AppRoute) -> Unit,
    edit: () -> Unit,
) {
    val colors = Palette.colors
    val (background, ink) = when (attention) {
        PlanAttention.STOPPED -> colors.dangerTint to colors.danger
        PlanAttention.LOGIN, PlanAttention.SOON -> colors.attTint to colors.att
        null -> colors.card to colors.ink
    }
    val login = if (!inAgent && attention == PlanAttention.LOGIN) {
        card.hosts.filter { it.loginRequired && it.deviceCode }
    } else emptyList()
    Column(Modifier.fillMaxWidth().background(background).padding(start = 14.dp, end = 14.dp, top = 14.dp, bottom = 13.dp)) {
        Text(words.title, style = YuyuType.navTitle, fontSize = 20.sp, lineHeight = 27.sp, color = ink)
        Text(words.detail, Modifier.padding(top = 2.dp), style = YuyuType.facts,
            color = if (attention != null) colors.ink2 else colors.ink3)
        if (words.recheck || attention == PlanAttention.SOON || login.isNotEmpty()) {
            FlowRow(Modifier.padding(top = 11.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (words.recheck) {
                    PlanButton(t("Recheck"), enabled = !actions.press.waits && card.hosts.any { it.isOnline },
                        loading = actions.press.shows) { actions.run(card) }
                }
                if (attention == PlanAttention.SOON) PlanButton(t("Change date"), enabled, onClick = edit)
                if (attention == PlanAttention.SOON || attention == PlanAttention.STOPPED) PlanWebsiteButton(card)
                for (host in login) {
                    val label = t("Sign in with a device code")
                    PlanButton(if (login.size == 1) label else "$label · ${host.hostName}", enabled = host.isOnline) {
                        onNavigate(AppRoute.AgentDetail(host.hostId, host.agentId))
                    }
                }
            }
        }
    }
}

@Composable
internal fun PlanDivider() {
    HorizontalDivider(thickness = 0.5.dp, color = Palette.colors.lineSubtle)
}

@Composable
internal fun PlanLinkRow(label: String, enabled: Boolean = true, external: Boolean = false, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.5f)
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .heightIn(min = 50.dp).padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
        YuyuIconView(if (external) YuyuIcon.External else YuyuIcon.ChevronRight,
            size = if (external) 17.dp else 15.dp, tint = colors.ink3)
    }
}

@Composable
internal fun RenewalRow(card: PlanCardItem, sub: Subscription, actions: SubscriptionActions, enabled: Boolean) {
    val colors = Palette.colors
    val toggle: (Boolean) -> Unit = { actions.run(card, SubscriptionChange.Renews(it)) }
    Row(Modifier.fillMaxWidth().kettuSwitchRow(sub.renews, enabled, toggle).heightIn(min = 50.dp).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(t("Renews automatically"), style = YuyuType.rowTitle, color = colors.ink)
            Text(t("Skip advance reminders. You’ll still hear if it stops."), style = YuyuType.facts, color = colors.ink3)
        }
        YuyuSwitch(checked = sub.renews, enabled = enabled, decorative = true, onCheckedChange = toggle)
    }
    if (sub.renewsSet == true) {
        Text(t("Use default renewal setting"), Modifier.clickable(enabled = enabled, role = Role.Button) {
            actions.run(card, SubscriptionChange.Renews(null))
        }.padding(bottom = 10.dp), style = YuyuType.facts, color = if (enabled) colors.control else colors.ink3)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlanDateDialog(
    sub: Subscription,
    enabled: Boolean,
    targets: List<PlanCardHostRef>,
    onDismiss: () -> Unit,
    save: (String?) -> Unit,
) {
    // Material encodes a calendar cell as UTC midnight. Never shift it into the phone's zone.
    val dayMs = 86_400_000L
    val initial = sub.date?.day?.let(::calendarDay)?.takeIf { it.year in 1900..2100 }
    val state = rememberDatePickerState(initialSelectedDateMillis = initial?.toEpochDay()?.times(dayMs))
    val chosen = state.selectedDateMillis?.let { LocalDate.ofEpochDay(it / dayMs) }
    val calendarColors = DatePickerDefaults.colors(containerColor = Palette.colors.card)
    DatePickerDialog(onDismissRequest = onDismiss, colors = calendarColors, tonalElevation = 0.dp, confirmButton = {
        TextButton(enabled = chosen != null && enabled, onClick = { chosen?.let { save(it.toString()) } }) {
            Text(t("Save"))
        }
    }, dismissButton = {
        TextButton(onClick = onDismiss) { Text(t("Cancel")) }
    }) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            if (chosen != null && chosen.isBefore(LocalDate.now())) {
                Text(t("This date has passed. You can still save it."), Modifier.padding(horizontal = 16.dp),
                    color = Palette.colors.warning)
            }
            DatePicker(state = state, colors = calendarColors, title = {
                val hosts = targets.distinctBy { it.hostId }.joinToString(", ") { it.hostName }
                Text(if (hosts.isEmpty()) t("No computer that can edit this account is online")
                    else tf("Choose the date shown on the website. It stays on %@ and isn’t sent elsewhere.", hosts),
                    Modifier.padding(start = 24.dp, end = 24.dp, top = 12.dp),
                    style = YuyuType.facts, color = Palette.colors.ink2)
            })
            if (sub.date?.source == "user") {
                TextButton(enabled = enabled, onClick = { save(null) }) { Text(t("Clear date")) }
            }
        }
    }
}

@Composable
internal fun SubscriptionImpact(
    card: PlanCardItem,
    sub: Subscription,
    onNavigate: (AppRoute) -> Unit,
    divider: Boolean,
    enabled: Boolean,
) {
    val counts = sub.impactText() ?: return
    val colors = Palette.colors
    var choose by remember { mutableStateOf(false) }
    if (divider) PlanDivider()
    UsageRow(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button) { choose = true }
        .heightIn(min = 50.dp).padding(vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(if (sub.stopped == null) t("Will stop when the plan ends") else t("Already stopped"),
                style = YuyuType.rowTitle, color = colors.ink)
            Text(counts, style = YuyuType.facts, color = colors.ink3)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(t("Choose another account"), Modifier.weight(1f, fill = false),
                style = YuyuType.facts, fontSize = 13.5.sp, color = colors.ink2)
            YuyuIconView(YuyuIcon.ChevronRight, size = 15.dp, tint = colors.ink3)
        }
    }
    if (choose && enabled) {
        // The host reports totals, not the affected IDs. Let the user select the actual work.
        AlertDialog(onDismissRequest = { choose = false }, title = { Text(t("Choose another account")) },
            confirmButton = { TextButton(onClick = { choose = false }) { Text(t("Cancel")) } },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(t("Choose a routine or Bot, then select its new account."))
                    if ((sub.routines ?: 0) > 0) card.hosts.distinctBy { it.hostId }.forEach { ref ->
                        TextButton(onClick = {
                            choose = false
                            onNavigate(AppRoute.Routines(ref.hostId))
                        }) { Text(tf("Routines on %@", ref.hostName)) }
                    }
                    if ((sub.bots ?: 0) > 0) TextButton(onClick = {
                        choose = false
                        onNavigate(AppRoute.Bots)
                    }) { Text(t("Bots")) }
                }
            })
    }
}

@Composable
internal fun SubscriptionFeedback(card: PlanCardItem, actions: SubscriptionActions, showsFailure: Boolean = false) {
    val multiple = card.hosts.map { it.hostId }.distinct().size > 1
    for ((ref, reason) in card.status.errors) {
        if (showsFailure && !multiple && reason == PlanReadError.OTHER) continue
        val name = if (multiple) card.hosts.firstOrNull { it.hostId == ref.first }?.hostName else null
        Text(listOfNotNull(name, reason.description()).joinToString(" · "),
            style = YuyuType.facts, color = Palette.colors.warning)
    }
    if (actions.error != null) PlanActionError(card, actions)
    else if (card.status.errors.isNotEmpty()) {
        PlanButton(t("Plan: Try again"), enabled = !actions.press.waits && card.hosts.any { it.isOnline },
            loading = actions.press.shows, pill = showsFailure) { actions.run(card) }
    }
}

@Composable
internal fun PlanActionError(card: PlanCardItem, actions: SubscriptionActions) {
    actions.error?.let { message ->
        Text(message, style = YuyuType.facts, color = Palette.colors.danger)
        PlanButton(t("Plan: Try again"), enabled = !actions.press.waits) { actions.retry(card) }
    }
}
