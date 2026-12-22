package com.anzhiyu.yuyucode.android.ui.instances

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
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
import com.anzhiyu.yuyucode.android.app.PendingCertificateChange
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsItemRow
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyBlock
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import kotlinx.coroutines.launch

/**
 * Server management and switching screen for the official service vs. company servers.
 * Uses plain status lines (no cluttered internal badges), asks before interrupting live host
 * connections, and never emits transient "switched" toasts.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ServersScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val colors = Palette.colors
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    val scope = rememberCoroutineScope()

    var pendingSwitch by remember { mutableStateOf<ServerInstance?>(null) }
    var pendingRemove by remember { mutableStateOf<ServerInstance?>(null) }
    var recheckingKey by remember { mutableStateOf<String?>(null) }
    var statusError by remember { mutableStateOf<Pair<String, String>?>(null) }

    val activeInstance = ui.activeInstance
    val officialInstance = remember(ui.instances) {
        ui.instances.firstOrNull { it.isOfficial } ?: ServerInstance.official()
    }
    val companyInstances = remember(ui.instances) {
        ui.instances.filterNot { it.isOfficial }
    }
    val policy = ui.instancePolicy
    val officialLockedOut = !policy.allowPersonalOfficialInstance
    val hasActiveHostConnections = ui.hosts.any { it.state.value.effectiveLinkVisual() == HostLinkVisual.Online }

    fun requestSwitch(target: ServerInstance) {
        if (target.key == activeInstance.key) return
        if (hasActiveHostConnections) {
            pendingSwitch = target
        } else {
            app.switchInstance(target.key)
        }
    }

    fun recheckServer(target: ServerInstance) {
        val trust = target.certificateTrust ?: return
        recheckingKey = target.key
        statusError = null
        scope.launch {
            when (val res = app.fetchServerDiscovery(target.origin, trust)) {
                is InstanceDiscoveryResult.Success -> {
                    runCatching {
                        app.saveCompanyServer(
                            origin = target.origin,
                            discovery = res.discovery,
                            trust = trust,
                            select = target.key == activeInstance.key,
                        )
                    }.onFailure {
                        statusError = YuyuInstanceStrings.tf("%@ is now a different server", target.hostLabel) to
                            YuyuInstanceStrings.t(
                                "It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again.",
                            )
                    }
                }
                is InstanceDiscoveryResult.CertificateChanged -> {
                    app.reportCertificateChange(
                        PendingCertificateChange(
                            instanceKey = target.key,
                            origin = target.origin,
                            serverName = target.name,
                            previous = res.previous,
                            current = res.current,
                        ),
                    )
                    onNavigate(AppRoute.VerifyServerCertificate(target.key))
                }
                InstanceDiscoveryResult.RedirectRejected -> {
                    statusError = target.name to YuyuInstanceStrings.t(
                        "This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address.",
                    )
                }
                is InstanceDiscoveryResult.HttpError -> {
                    statusError = target.name to YuyuInstanceStrings.tf(
                        "Something went wrong on %@. It’s not on your side. Try again in a bit, and tell IT if it keeps happening.",
                        target.name,
                    )
                }
                is InstanceDiscoveryResult.InvalidDocument -> {
                    statusError = target.name to describeDiscoveryError(res.error)
                }
                is InstanceDiscoveryResult.NetworkError -> {
                    statusError = YuyuInstanceStrings.tf("Can’t connect to %@", target.name) to
                        YuyuInstanceStrings.t(
                            "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
                        )
                }
            }
            recheckingKey = null
        }
    }

    SettingsLazyPage(
        title = YuyuInstanceStrings.t("Servers"),
        onBack = onBack,
        trailing = {
            YuyuGlassIconButton(
                icon = YuyuIcon.Plus,
                contentDescription = YuyuInstanceStrings.t("Add company server"),
                onClick = { onNavigate(AppRoute.AddServer()) },
                badgeCutoutColor = colors.desk,
            )
        },
    ) {
        // Certificate changed banner
        ui.pendingCertificateChange?.let { change ->
            item(key = "cert_change_banner") {
                ServerAlertBanner(
                    title = YuyuInstanceStrings.tf("%@’s certificate changed", change.serverName),
                    body = YuyuInstanceStrings.t(
                        "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
                    ),
                    actionLabel = YuyuInstanceStrings.t("Review certificate"),
                    danger = true,
                    onAction = { onNavigate(AppRoute.VerifyServerCertificate(change.instanceKey)) },
                )
            }
        }

        // Active instance policy block banner
        if (policy.blocks.isNotEmpty()) {
            item(key = "policy_block_banner") {
                val title = if (policy.upgradeRequired != null) {
                    YuyuInstanceStrings.t("Update Yuyu Code first")
                } else {
                    YuyuInstanceStrings.tf("%@’s settings need an update", activeInstance.name)
                }
                val body = policy.blocks.joinToString("\n") { describePolicyBlock(it, activeInstance.name) }
                ServerAlertBanner(
                    title = title,
                    body = body,
                    actionLabel = if (activeInstance.isSelfHosted && activeInstance.certificateTrust != null) {
                        YuyuInstanceStrings.t("Check again")
                    } else {
                        null
                    },
                    danger = false,
                    onAction = { recheckServer(activeInstance) },
                )
            }
        }

        // Inline error from server check (explicitly states "won't switch to public internet")
        item(key = "status_error") {
            AnimatedVisibility(
                visible = statusError != null,
                enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
                exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
            ) {
                statusError?.let { (errTitle, errBody) ->
                    ServerAlertBanner(
                        title = errTitle,
                        body = errBody,
                        actionLabel = null,
                        danger = true,
                        onAction = {},
                    )
                }
            }
        }

        // 1. Official service
        item(key = "official_server") {
            val isActive = activeInstance.isOfficial
            val firstCompanyName = companyInstances.firstOrNull()?.name ?: YuyuInstanceStrings.t("Company server")
            val subtitle = when {
                officialLockedOut -> YuyuInstanceStrings.tf("Managed by your company · %@ only", firstCompanyName)
                else -> officialInstance.hostLabel
            }
            SettingsGroupSection(header = YuyuInstanceStrings.t("Official service")) {
                ServerChoiceCardRow(
                    title = YuyuInstanceStrings.t("Yuyu Code official service"),
                    subtitle = subtitle,
                    subtitleIsError = false,
                    icon = YuyuIcon.Globe,
                    selected = isActive,
                    enabled = !officialLockedOut,
                    onClick = {
                        if (!isActive && !officialLockedOut) {
                            requestSwitch(officialInstance)
                        }
                    },
                )
            }
        }

        // 2. Company servers
        item(key = "company_servers") {
            SettingsGroupSection(header = YuyuInstanceStrings.t("Company servers")) {
                if (companyInstances.isEmpty()) {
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
                                .clip(CircleShape)
                                .background(colors.subtle),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.ServerStack, size = 22.dp, tint = colors.ink2)
                        }
                        Text(
                            text = YuyuInstanceStrings.t("No company servers yet"),
                            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.semantics { heading() },
                        )
                        Text(
                            text = YuyuInstanceStrings.t(
                                "Add the address from your company’s IT to use a company server.",
                            ),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            textAlign = TextAlign.Center,
                        )
                        Spacer(Modifier.height(4.dp))
                        YuyuButton(
                            text = YuyuInstanceStrings.t("Add company server"),
                            icon = YuyuIcon.Plus,
                            style = YuyuButtonStyle.Primary,
                            onClick = { onNavigate(AppRoute.AddServer()) },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            maxLines = 2,
                        )
                    }
                } else {
                    companyInstances.forEachIndexed { idx, inst ->
                        if (idx > 0) SettingsRowDivider(startIndent = 16.dp)
                        val isActive = activeInstance.key == inst.key
                        val instPolicy = remember(inst) { app.instanceManager.evaluatePolicy(inst) }
                        val isRechecking = recheckingKey == inst.key
                        val hasCertDrift = ui.pendingCertificateChange?.instanceKey == inst.key
                        val statusLine = companyServerStatusLine(
                            isActive = isActive,
                            isRechecking = isRechecking,
                            hasCertDrift = hasCertDrift,
                            policy = instPolicy,
                            accountStatus = if (isActive) accountStatus else null,
                        )

                        Column(modifier = Modifier.fillMaxWidth()) {
                            ServerChoiceCardRow(
                                title = inst.name,
                                subtitle = "${inst.hostLabel} · ${statusLine.first}",
                                subtitleIsError = statusLine.second,
                                icon = YuyuIcon.ServerStack,
                                selected = isActive,
                                enabled = true,
                                onClick = {
                                    if (!isActive) {
                                        requestSwitch(inst)
                                    }
                                },
                            )

                            FlowRow(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 62.dp, end = 16.dp, bottom = 12.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (inst.certificateTrust != null) {
                                    YuyuButton(
                                        text = if (isRechecking) {
                                            YuyuInstanceStrings.t("Connecting…")
                                        } else {
                                            YuyuInstanceStrings.t("Check again")
                                        },
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = recheckingKey == null,
                                        onClick = { recheckServer(inst) },
                                    )
                                }
                                YuyuButton(
                                    text = YuyuInstanceStrings.t("Remove this server…"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = recheckingKey == null,
                                    onClick = { pendingRemove = inst },
                                )
                                if (isRechecking) {
                                    Box(
                                        modifier = Modifier.heightIn(min = 34.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        DotMatrix(
                                            size = 14.dp,
                                            color = colors.control,
                                            animated = animationsOn,
                                        )
                                    }
                                }
                            }
                        }
                    }
                    SettingsRowDivider(startIndent = 16.dp)
                    SettingsItemRow(
                        title = YuyuInstanceStrings.t("Add company server…"),
                        icon = YuyuIcon.Plus,
                        iconTint = colors.control,
                        titleColor = colors.control,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.AddServer()) },
                    )
                }
            }
        }
    }

    pendingSwitch?.let { target ->
        val displayTitle = if (target.isOfficial) {
            YuyuInstanceStrings.t("Yuyu Code official service")
        } else {
            target.name
        }
        AlertDialog(
            onDismissRequest = { pendingSwitch = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuInstanceStrings.tf("Switch to %@?", displayTitle),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuInstanceStrings.t(
                        "Active connections on your current server will disconnect. Your own computers and sessions stay saved.",
                    ),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingSwitch = null
                        app.switchInstance(target.key)
                    },
                ) {
                    Text(YuyuInstanceStrings.t("Switch"), color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingSwitch = null }) {
                    Text(YuyuInstanceStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    pendingRemove?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingRemove = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuInstanceStrings.tf("Remove %@?", target.name),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuInstanceStrings.t(
                        "This device forgets its certificate and your sign-in there. Nothing on the server is deleted. To use it again, you’ll add, check and sign in again.",
                    ),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingRemove = null
                        app.removeCompanyServer(target.key)
                    },
                ) {
                    Text(YuyuInstanceStrings.t("Remove"), color = colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingRemove = null }) {
                    Text(YuyuInstanceStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

/** Formats the plain-language status line for a company server row. */
internal fun companyServerStatusLine(
    isActive: Boolean,
    isRechecking: Boolean,
    hasCertDrift: Boolean,
    policy: EffectiveInstancePolicy,
    accountStatus: AccountStatus?,
): Pair<String, Boolean> = when {
    isRechecking -> YuyuInstanceStrings.t("Connecting…") to false
    hasCertDrift -> YuyuInstanceStrings.t("Certificate changed · Check again") to true
    policy.upgradeRequired != null -> YuyuInstanceStrings.t("Update Yuyu Code first") to true
    !policy.canOperate -> YuyuInstanceStrings.t("Company settings need an update") to true
    isActive && accountStatus is AccountStatus.SignedIn ->
        YuyuInstanceStrings.t("Company server · No teams yet") to false
    isActive && accountStatus is AccountStatus.SignedOut && accountStatus.reason == SignedOutReason.EXPIRED ->
        YuyuInstanceStrings.t("Sign in again") to true
    isActive && accountStatus is AccountStatus.SignedOut && accountStatus.reason == SignedOutReason.DISABLED ->
        YuyuInstanceStrings.t("Account turned off") to true
    else -> YuyuInstanceStrings.t("Company server · Not signed in") to false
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
                maxLines = 2,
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
    val bg = if (danger) colors.dangerTint else colors.attTint
    val border = if (danger) colors.dangerBorder else colors.warning.copy(alpha = 0.35f)
    val tint = if (danger) colors.danger else colors.att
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

internal fun describePolicyBlock(block: InstancePolicyBlock, serverName: String = ""): String = when (block) {
    is InstancePolicyBlock.ClientUpgradeRequired -> YuyuInstanceStrings.tf(
        "%@ needs version %@ or later. This device has %@. Your own computers and sessions aren’t affected.",
        serverName.ifBlank { YuyuInstanceStrings.t("Company server") },
        block.minimumVersion,
        block.currentVersion,
    )
    is InstancePolicyBlock.PolicyExpired,
    is InstancePolicyBlock.PolicyVersionRollback,
    -> YuyuInstanceStrings.t(
        "To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it.",
    )
    is InstancePolicyBlock.UnsupportedPolicyFeature ->
        YuyuInstanceStrings.t("This version is missing a safety feature your company requires") + "\n" +
            YuyuInstanceStrings.t("Update Yuyu Code, then try again.")
    is InstancePolicyBlock.ManagedLockViolation -> YuyuInstanceStrings.t(
        "This device is managed by your company and can only use allowed company servers.",
    )
    is InstancePolicyBlock.ManagedCertificateMismatch -> YuyuInstanceStrings.t(
        "Certificate changed · Check again",
    )
    InstancePolicyBlock.RegistryRecoveryFailed -> YuyuInstanceStrings.t(
        "Can’t load saved company server settings.",
    ) + "\n" + YuyuInstanceStrings.t(
        "To stay safe, public internet access is paused until you choose a server again.",
    )
    InstancePolicyBlock.HostedCompanyRecoveryForbidden -> YuyuInstanceStrings.t(
        "This isn’t a Yuyu Code company server. Check the address or ask IT.",
    )
}
