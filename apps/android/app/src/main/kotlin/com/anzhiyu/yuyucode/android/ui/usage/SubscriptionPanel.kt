package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DatePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.client.SubscriptionChange
import com.anzhiyu.yuyucode.kit.model.AgentStatus.Subscription
import com.anzhiyu.yuyucode.kit.model.calendarDay
import com.anzhiyu.yuyucode.kit.model.PlanStatus
import java.time.LocalDate

@Composable
internal fun SubscriptionPanel(
    app: AppModel,
    card: PlanCardItem,
    onNavigate: (AppRoute) -> Unit,
    inAgent: Boolean = false,
    sharedActions: SubscriptionActions? = null,
) {
    if (card.isProvider || card.status == PlanStatus()) return
    key(card.cardKey) {
        val actions = sharedActions ?: rememberSubscriptionActions(app)
        val colors = Palette.colors
        val sub = card.status.subscription
        val stopped = sub?.stopped
        val today = LocalDate.now()
        val badge = card.status.badge(today)
        val background = when {
            stopped != null -> colors.dangerTint
            badge != null -> colors.warningTint
            else -> colors.card
        }
        val ink = when {
            stopped != null -> colors.danger
            badge != null -> colors.warning
            else -> colors.ink
        }
        YuyuCard(Modifier.fillMaxWidth(), backgroundColor = background) {
            Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                if (stopped != null) {
                    Text(tf("Plan stopped · %@", formatExactDateTime(stopped.at, YuyuStrings.isChinese())),
                        style = YuyuType.navTitle, color = ink)
                    Text(t("The plan ended or a payment failed."), style = YuyuType.facts, color = colors.ink2)
                }
                if (sub != null) {
                    if (stopped == null || sub.date != null) {
                        Text(sub.dateText(today), style = YuyuType.navTitle, color = ink)
                    }
                    if (stopped == null && badge != null && !card.status.loginRequired) {
                        Text(badge, style = YuyuType.facts, color = ink)
                    }
                    val source = when (sub.date?.source) {
                        "exact" -> t("From the provider’s sign-in information")
                        "estimated" -> t("Estimated from the monthly start date")
                        "user" -> t("Entered by you")
                        else -> null
                    }
                    val asOf = sub.date?.asOf?.let(::calendarDay)?.let { tf("As of %@", it.planDay()) }
                    if (source != null) Text(listOfNotNull(source, asOf).joinToString(" · "),
                        style = YuyuType.facts, color = colors.ink2)
                }
                for (ref in card.hosts.filter { it.loginRequired }) {
                    Text(tf("Sign in again on %@", ref.hostName), style = YuyuType.rowTitle, color = colors.warning)
                    if (!inAgent && ref.deviceCode) YuyuButton(text = t("Sign in with a device code"),
                        compact = true, onClick = { onNavigate(AppRoute.AgentDetail(ref.hostId, ref.agentId)) })
                }
                for ((ref, reason) in card.status.errors) {
                    val name = card.hosts.firstOrNull { it.hostId == ref.first }?.hostName.orEmpty()
                    Text("$name · ${reason.description()}", style = YuyuType.facts, color = colors.warning)
                }
                UsageRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    YuyuButton(text = t("Check again"), compact = true, maxLines = 2,
                        enabled = !actions.press.waits && card.hosts.any { it.isOnline },
                        loading = actions.press.shows, onClick = { actions.run(card) })
                    if (sub != null) PlanWebsiteButton(card)
                }
                if (sub != null) {
                    SubscriptionEditor(card, sub, actions)
                    SubscriptionImpact(card, sub, onNavigate)
                }
                PlanActionError(card, actions)
            }
        }
    }
}

@Composable
private fun SubscriptionEditor(card: PlanCardItem, sub: Subscription, actions: SubscriptionActions) {
    val colors = Palette.colors
    val targets = card.hosts.filter { it.editable && it.isOnline }
    val enabled = targets.isNotEmpty() && !actions.press.waits
    var picking by remember { mutableStateOf(false) }
    HorizontalDivider(color = colors.line)
    val label = t("Renews automatically")
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Text(label, style = YuyuType.rowTitle, color = colors.ink)
            Text(t("Only remind me if renewal fails."), style = YuyuType.facts, color = colors.ink2)
        }
        YuyuSwitch(checked = sub.renews, enabled = enabled,
            modifier = Modifier.semantics { contentDescription = label },
            onCheckedChange = { actions.run(card, SubscriptionChange.Renews(it)) })
    }
    if (sub.renewsSet == true) TextButton(enabled = enabled,
        onClick = { actions.run(card, SubscriptionChange.Renews(null)) }) { Text(t("Use default renewal setting")) }
    UsageRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        YuyuButton(text = if (sub.date == null) t("Set date") else t("Change date"),
            compact = true, style = YuyuButtonStyle.Subtle, enabled = enabled, onClick = { picking = true })
        if (sub.date?.source == "user") TextButton(enabled = enabled,
            onClick = { actions.run(card, SubscriptionChange.Day(null)) }) { Text(t("Clear date")) }
    }
    val where = when {
        targets.isNotEmpty() -> tf("Saved only on %@", targets.map { it.hostName }.distinct().joinToString(", "))
        card.hosts.none { it.editable } -> t("Sign in with a verifiable account to edit this plan.")
        else -> t("No matching computer is online")
    }
    Text(where, style = YuyuType.tag, color = colors.ink3)
    if (picking) PlanDateDialog(sub, enabled, onDismiss = { picking = false }) { day ->
        picking = false
        actions.run(card, SubscriptionChange.Day(day))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlanDateDialog(sub: Subscription, enabled: Boolean, onDismiss: () -> Unit, save: (String) -> Unit) {
    // Material encodes a calendar cell as UTC midnight. Never shift it into the phone's zone.
    val dayMs = 86_400_000L
    val initial = sub.date?.day?.let(::calendarDay)?.takeIf { it.year in 1900..2100 }
    val state = rememberDatePickerState(initialSelectedDateMillis = initial?.toEpochDay()?.times(dayMs))
    val chosen = state.selectedDateMillis?.let { LocalDate.ofEpochDay(it / dayMs) }
    DatePickerDialog(onDismissRequest = onDismiss, confirmButton = {
        TextButton(enabled = chosen != null && enabled, onClick = { chosen?.let { save(it.toString()) } }) {
            Text(t("Save"))
        }
    }, dismissButton = {
        TextButton(onClick = onDismiss) { Text(t("Cancel")) }
    }) {
        if (chosen != null && chosen.isBefore(LocalDate.now())) {
            Text(t("This date has passed. You can still save it."), Modifier.padding(12.dp),
                color = Palette.colors.warning)
        }
        DatePicker(state = state, modifier = Modifier.verticalScroll(rememberScrollState()))
    }
}

@Composable
private fun SubscriptionImpact(card: PlanCardItem, sub: Subscription, onNavigate: (AppRoute) -> Unit) {
    val counts = listOfNotNull(
        sub.routines?.takeIf { it > 0 }?.let { tf("Routines · %lld", it) },
        sub.bots?.takeIf { it > 0 }?.let { tf("Bots · %lld", it) },
    )
    if (counts.isEmpty()) return
    val colors = Palette.colors
    var choose by remember { mutableStateOf(false) }
    HorizontalDivider(color = colors.line)
    Text(if (sub.stopped == null) t("Will stop when the plan ends") else t("Already stopped"),
        style = YuyuType.rowTitle, color = colors.ink)
    Text(counts.joinToString("   "), style = YuyuType.facts, color = colors.ink2)
    TextButton(onClick = { choose = true }) { Text(t("Switch account")) }
    if (choose) {
        // The host reports totals, not the affected IDs. Let the user select the actual work.
        AlertDialog(onDismissRequest = { choose = false }, title = { Text(t("Switch account")) },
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
internal fun PlanActionError(card: PlanCardItem, actions: SubscriptionActions) {
    actions.error?.let { message ->
        Text(message, style = YuyuType.facts, color = Palette.colors.danger)
        YuyuButton(text = t("Try again"), compact = true, enabled = !actions.press.waits,
            onClick = { actions.retry(card) })
    }
}
