package com.anzhiyu.yuyucode.android.ui.instances

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsItemRow
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.android.ui.teams.beforeTeams
import com.anzhiyu.yuyucode.android.ui.teams.teamsOn
import com.anzhiyu.yuyucode.kit.instance.ServerInstance

/**
 * The official service and the company servers, where a tap switches at once: only this device's
 * connections end, and the home of the server says what may be wrong with it.
 */
@Composable
fun ServersScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val t = YuyuInstanceStrings::t
    val ui by app.state.collectAsState()
    val account by app.account.status.collectAsState()
    val renewal by app.account.renewal.collectAsState()
    val watch by app.companyServerWatch.collectAsState()
    var removing by remember { mutableStateOf<ServerInstance?>(null) }

    val active = ui.activeInstance
    val official = ui.instances.firstOrNull { it.isOfficial } ?: ServerInstance.official()
    val companyServers = ui.instances.filterNot { it.isOfficial }
    val mayUseOfficial = ui.instancePolicy.allowPersonalOfficialInstance
    val condition = ui.activeServerCondition(watch, account, renewal)
    val stopsEverything = condition == ServerCondition.ServersLost ||
        condition == ServerCondition.NotAllowed || condition is ServerCondition.DeviceSettings

    fun use(server: ServerInstance) {
        if (server.key != active.key) app.switchInstance(server.key)
    }

    SettingsLazyPage(
        title = t("Servers"),
        onBack = onBack,
        trailing = {
            YuyuGlassIconButton(
                icon = YuyuIcon.Plus,
                contentDescription = t("Add company server"),
                onClick = { onNavigate(AppRoute.AddServer()) },
                badgeCutoutColor = Palette.colors.desk,
            )
        },
    ) {
        if (stopsEverything) {
            item(key = "stopped") {
                val page = serverPage(condition, active, ui.instancePolicy)
                ServerAlertBanner(title = page.title, body = page.body, actionLabel = null, danger = false, onAction = {})
            }
        }
        ui.pendingCertificateChange?.let { change ->
            item(key = "certificate_changed") {
                ServerAlertBanner(
                    title = YuyuInstanceStrings.tf("%@’s certificate changed", change.serverName),
                    body = t(
                        "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
                    ),
                    actionLabel = t("Check certificate"),
                    danger = true,
                    onAction = { onNavigate(AppRoute.VerifyServerCertificate(change.instanceKey)) },
                )
            }
        }

        item(key = "official_server") {
            SettingsGroupSection(header = t("Official service")) {
                ServerChoiceCardRow(
                    title = t("Yuyu Code official service"),
                    subtitle = if (mayUseOfficial) {
                        official.hostLabel
                    } else {
                        YuyuInstanceStrings.tf(
                            "Managed by your company · %@ only",
                            ui.managedPolicy?.lockedInstanceName ?: active.takeIf { it.isSelfHosted }?.name ?: t("Company server"),
                        )
                    },
                    subtitleIsError = false,
                    icon = YuyuIcon.Globe,
                    selected = active.isOfficial,
                    enabled = mayUseOfficial,
                    onClick = { use(official) },
                )
            }
        }

        item(key = "company_servers") {
            SettingsGroupSection(header = t("Company servers")) {
                if (companyServers.isEmpty()) {
                    NoCompanyServers(onAdd = { onNavigate(AppRoute.AddServer()) })
                } else {
                    companyServers.forEachIndexed { index, server ->
                        if (index > 0) SettingsRowDivider(startIndent = 16.dp)
                        val teams = app.teamsOn(server)
                        val state = ui.conditionOf(server, app.instanceManager, watch, account, renewal)
                            .let { if (server.key == active.key) it.beforeTeams(teams) else it }
                        val (status, isProblem) = state.rowStatus(server)
                        val hasTeams = state == ServerCondition.Ready && teams?.teams?.isNotEmpty() == true
                        ServerChoiceCardRow(
                            title = server.name,
                            subtitle = if (hasTeams) server.hostLabel else "${server.hostLabel} · $status",
                            subtitleIsError = isProblem,
                            icon = YuyuIcon.ServerStack,
                            selected = server.key == active.key,
                            enabled = true,
                            onClick = { use(server) },
                        )
                        ServerRowDetails(
                            server = server,
                            onCheckCertificate = { onNavigate(AppRoute.VerifyServerCertificate(server.key)) },
                            onRemove = { removing = server },
                        )
                    }
                    SettingsRowDivider(startIndent = 16.dp)
                    SettingsItemRow(
                        title = t("Add company server…"),
                        icon = YuyuIcon.Plus,
                        iconTint = Palette.colors.control,
                        titleColor = Palette.colors.control,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.AddServer()) },
                    )
                }
            }
        }
    }

    removing?.let { RemoveServerDialog(app = app, server = it, onDismiss = { removing = null }) }
}

@Composable
private fun NoCompanyServers(onAdd: () -> Unit) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 18.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.ServerStack, size = 24.dp, tint = colors.ink2)
        }
        Text(
            text = YuyuInstanceStrings.t("No company servers added yet"),
            style = YuyuType.rowTitle,
            color = colors.ink,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { heading() },
        )
        Text(
            text = YuyuInstanceStrings.t("Add one using the address or QR code from your company’s IT."),
            style = YuyuType.facts,
            color = colors.ink3,
            textAlign = TextAlign.Center,
        )
        YuyuButton(
            text = YuyuInstanceStrings.t("Add company server"),
            icon = YuyuIcon.Plus,
            onClick = onAdd,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 4.dp)
                .heightIn(min = 48.dp),
            maxLines = 2,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ServerRowDetails(server: ServerInstance, onCheckCertificate: () -> Unit, onRemove: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 62.dp, end = 16.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        server.certificateTrust?.let { trust ->
            Text(
                text = YuyuInstanceStrings.tf("Certificate: Checked · %@", serverDate(trust.confirmedAtMs)),
                style = YuyuType.facts,
                color = Palette.colors.ink3,
            )
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = YuyuInstanceStrings.t("Check certificate"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onCheckCertificate,
            )
            YuyuButton(
                text = YuyuInstanceStrings.t("Remove this server…"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onRemove,
            )
        }
    }
}

@Composable
private fun ServerChoiceCardRow(
    title: String,
    subtitle: String,
    subtitleIsError: Boolean,
    icon: YuyuIcon,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 60.dp)
            .alpha(if (enabled) 1f else 0.56f)
            .semantics {
                this.role = Role.RadioButton
                this.selected = selected
            }
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(if (selected) colors.primaryBg else colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = icon,
                size = 18.dp,
                tint = if (selected) colors.primaryInk else colors.ink2,
            )
        }
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = YuyuType.facts,
                color = if (subtitleIsError) colors.danger else colors.ink3,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (selected) {
            Box(
                modifier = Modifier
                    .size(22.dp)
                    .clip(CircleShape)
                    .background(colors.control),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Check, size = 13.dp, tint = colors.onFill)
            }
        }
    }
}

@Composable
internal fun ServerAlertBanner(
    title: String,
    body: String,
    actionLabel: String?,
    danger: Boolean,
    onAction: () -> Unit,
) {
    val colors = Palette.colors
    val bg = if (danger) colors.dangerTint else colors.warningTint
    val border = if (danger) colors.dangerBorder else colors.warning.copy(alpha = 0.35f)
    val tint = if (danger) colors.danger else colors.warning
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(bg)
            .border(0.75.dp, border, RoundedCornerShape(16.dp))
            .padding(14.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Alert, size = 18.dp, tint = tint)
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                color = tint,
                modifier = Modifier.weight(1f),
            )
        }
        Text(
            text = body,
            style = YuyuType.facts.copy(lineHeight = 19.sp),
            color = colors.ink2,
        )
        if (!actionLabel.isNullOrBlank()) {
            YuyuButton(
                text = actionLabel,
                style = if (danger) YuyuButtonStyle.Danger else YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onAction,
                maxLines = 2,
            )
        }
    }
}
