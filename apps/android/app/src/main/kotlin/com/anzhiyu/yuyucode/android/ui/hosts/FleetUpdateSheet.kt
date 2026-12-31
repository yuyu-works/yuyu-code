package com.anzhiyu.yuyucode.android.ui.hosts

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.AppUpdateState
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuBrandIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.model.FleetHostPhase
import com.anzhiyu.yuyucode.kit.model.FleetHostSkipReason
import com.anzhiyu.yuyucode.kit.model.FleetHostSnapshot
import com.anzhiyu.yuyucode.kit.model.FleetOverallPhase
import com.anzhiyu.yuyucode.kit.model.FleetUpdateStrategy
import com.anzhiyu.yuyucode.kit.model.FleetUpdateSummary
import com.anzhiyu.yuyucode.kit.model.HostUpdateStatus
import com.anzhiyu.yuyucode.kit.model.UpdateConfirmationAction
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/**
 * Top banner shown on [HostsListScreen] whenever paired computers (or this Android device) have
 * updates available or an active multi-host update batch is in progress.
 */
@Composable
fun FleetUpdateBanner(
    summary: FleetUpdateSummary,
    localUpdateState: AppUpdateState,
    onOpen: () -> Unit,
    onUpdateAll: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val hasLocalUpdate = localUpdateState is AppUpdateState.Available ||
        localUpdateState is AppUpdateState.ReadyToInstall ||
        localUpdateState is AppUpdateState.NeedsInstallPermission
    val version = summary.highestTargetVersion
        ?: (localUpdateState as? AppUpdateState.Available)?.release?.version
        ?: (localUpdateState as? AppUpdateState.ReadyToInstall)?.release?.version
        ?: ""

    val title = when (summary.overallPhase) {
        FleetOverallPhase.Checking -> YuyuStrings.t("Checking computers for updates…")
        FleetOverallPhase.Available -> YuyuStrings.tf(
            "^[%lld computer](inflect: true) can update to %@",
            summary.triggerableCount,
            version,
        )
        FleetOverallPhase.Running -> YuyuStrings.tf(
            "Updating computers · %lld/%lld",
            summary.updatedCount,
            summary.primaryHosts.size,
        )
        FleetOverallPhase.Attention -> YuyuStrings.tf(
            "^[%lld computer](inflect: true) needs attention",
            summary.attentionCount + summary.failedCount,
        )
        FleetOverallPhase.Done -> YuyuStrings.tf(
            "^[%lld computer](inflect: true) updated to %@",
            summary.updatedCount,
            version,
        )
        FleetOverallPhase.Idle -> if (hasLocalUpdate) {
            YuyuStrings.tf("This Android device can update to %@", version)
        } else {
            YuyuStrings.t("All computers are up to date")
        }
    }

    val subtitle = when (summary.overallPhase) {
        FleetOverallPhase.Checking -> YuyuStrings.t("Checking online computers in parallel.")
        FleetOverallPhase.Available -> YuyuStrings.t("Busy computers finish running turns first by default.")
        FleetOverallPhase.Running -> YuyuStrings.t("Downloads and restarts run in parallel across online computers.")
        FleetOverallPhase.Attention -> YuyuStrings.t("Other computers continue updating normally.")
        FleetOverallPhase.Done -> YuyuStrings.t("Sessions come back automatically after restarting.")
        FleetOverallPhase.Idle -> if (hasLocalUpdate) {
            YuyuStrings.t("Review and install the updated Android APK.")
        } else {
            YuyuStrings.t("Nothing pending.")
        }
    }

    YuyuCard(
        modifier = modifier.fillMaxWidth(),
        borderColor = if (summary.overallPhase == FleetOverallPhase.Attention) colors.attRing else colors.line,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (summary.overallPhase == FleetOverallPhase.Running || summary.overallPhase == FleetOverallPhase.Checking) {
                Box(
                    modifier = Modifier.size(34.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    DotMatrix(
                        size = 22.dp,
                        color = colors.ink3,
                    )
                }
            } else {
                YuyuBrandIcon(size = 34.dp)
            }

            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        if (summary.overallPhase == FleetOverallPhase.Running || summary.overallPhase == FleetOverallPhase.Attention) {
            Spacer(Modifier.height(10.dp))
            LinearProgressIndicator(
                progress = { maxOf(0.05f, summary.progress) },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(4.dp)
                    .clip(RoundedCornerShape(999.dp)),
                color = if (summary.overallPhase == FleetOverallPhase.Attention) colors.attDot else colors.primaryInk,
                trackColor = colors.subtle,
                strokeCap = StrokeCap.Round,
            )
        }

        Spacer(Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Review"),
                onClick = onOpen,
                style = YuyuButtonStyle.Subtle,
                compact = true,
                modifier = Modifier.weight(1f),
            )
            if (summary.overallPhase == FleetOverallPhase.Available && summary.triggerableCount > 0) {
                YuyuButton(
                    text = YuyuStrings.tf("Update all (%lld)", summary.triggerableCount),
                    onClick = onUpdateAll,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/**
 * Interactive bottom sheet content orchestrating updates across all paired computers from Android,
 * paired with a local Android APK row that installs only after remote updates are dispatched.
 */
@Composable
fun FleetUpdateSheetContent(
    app: AppModel,
    hosts: List<HostModel>,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val fleetState by app.fleetUpdates.state.collectAsState()
    val localUpdateState by app.updater.state.collectAsState()
    val localAvailableRelease by app.updater.availableRelease.collectAsState()

    // Subscribe to every host's state so per-host progress and reconnects recompose immediately.
    hosts.forEach { host -> host.state.collectAsState() }

    // Periodic clock tick for evaluating the 90-second restart timeout hint.
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        app.fleetUpdates.bind(hosts)
        while (true) {
            delay(5_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    val summary = app.fleetUpdates.summary(hosts = hosts, controllerState = fleetState, nowMs = nowMs)
    val currentDeviceId = remember(app) {
        runCatching { KnownHost.deviceId(app.deviceKeyStore.key().publicKey) }.getOrNull()
    }
    var showSkipped by remember { mutableStateOf(false) }
    var copiedHostId by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp),
    ) {
        // Header row: title + refresh button (with 3x3 DotMatrix while checking) + close.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = YuyuStrings.t("Update all clients"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            if (fleetState.checkingAll) {
                Box(modifier = Modifier.size(36.dp), contentAlignment = Alignment.Center) {
                    DotMatrix(size = 15.dp, color = colors.ink3)
                }
            } else {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    onClick = { app.fleetUpdates.checkAll(hosts) },
                    contentDescription = YuyuStrings.t("Check all updates"),
                )
            }
            HostTopBarIconButton(
                icon = YuyuIcon.Close,
                onClick = onDismiss,
                contentDescription = YuyuStrings.t("Close"),
            )
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .heightIn(max = 520.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Strategy selector while updates are ready to start (stay visible if Download only skips all hosts).
            val showStrategySelector = summary.primaryHosts.isNotEmpty() && (
                summary.overallPhase == FleetOverallPhase.Available ||
                    (fleetState.strategy == FleetUpdateStrategy.DownloadOnly &&
                        summary.overallPhase == FleetOverallPhase.Idle &&
                        summary.primaryHosts.any {
                            it.phase == FleetHostPhase.Available || it.phase == FleetHostPhase.Ready
                        })
            )
            if (showStrategySelector) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = YuyuStrings.t("When a computer has running sessions"),
                        style = YuyuType.section,
                        color = colors.ink3,
                    )
                    YuyuSegmentedControl(
                        options = listOf(
                            FleetUpdateStrategy.WhenIdle to YuyuStrings.t("When idle"),
                            FleetUpdateStrategy.Now to YuyuStrings.t("Restart now"),
                            FleetUpdateStrategy.DownloadOnly to YuyuStrings.t("Download only"),
                        ),
                        selected = fleetState.strategy,
                        onSelect = { app.fleetUpdates.setStrategy(it) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = YuyuStrings.t("Computers with unsaved files are never restarted automatically."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }

            // Primary paired computers section.
            if (summary.primaryHosts.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = YuyuStrings.tf(
                                "Computers · %lld/%lld",
                                summary.updatedCount,
                                summary.primaryHosts.size,
                            ),
                            style = YuyuType.section,
                            color = colors.ink3,
                            modifier = Modifier.weight(1f),
                        )
                        summary.highestTargetVersion?.let { ver ->
                            Text(text = ver, style = YuyuType.code, color = colors.ink3)
                        }
                    }

                    YuyuCard(padding = PaddingValues(0.dp)) {
                        summary.primaryHosts.forEachIndexed { index, item ->
                            val host = hosts.firstOrNull { it.id == item.id }
                            if (host != null) {
                                FleetHostRow(
                                    item = item,
                                    host = host,
                                    currentDeviceId = currentDeviceId,
                                    onUpdateOne = { app.fleetUpdates.updateOne(host, joinBatch = true) },
                                    onRestartNow = { app.fleetUpdates.restartNow(host) },
                                    onConfirm = { reqId, action -> app.fleetUpdates.confirm(host, reqId, action) },
                                    onSkip = { app.fleetUpdates.skip(host) },
                                    onReconnect = { host.remote?.retry() },
                                )
                                if (index < summary.primaryHosts.lastIndex) {
                                    HorizontalDivider(
                                        color = colors.lineSubtle,
                                        thickness = 0.5.dp,
                                        modifier = Modifier.padding(horizontal = 14.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Local Android device section: installed last so remote dispatches are never interrupted.
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = YuyuStrings.t("This device"),
                    style = YuyuType.section,
                    color = colors.ink3,
                )
                LocalAndroidUpdateCard(
                    state = localUpdateState,
                    availableRelease = localAvailableRelease,
                    remoteBusy = summary.overallPhase == FleetOverallPhase.Running ||
                        summary.overallPhase == FleetOverallPhase.Checking,
                    onInstall = {
                        val state = localUpdateState
                        when (state) {
                            is AppUpdateState.Available -> app.updater.downloadAndInstall(state.release)
                            is AppUpdateState.ReadyToInstall -> app.updater.retryInstall()
                            is AppUpdateState.NeedsInstallPermission -> app.updater.openInstallPermissionSettings()
                            is AppUpdateState.Failed -> app.updater.retryInstall()
                            else -> localAvailableRelease?.let { app.updater.downloadAndInstall(it) }
                        }
                    },
                    onCancelDownload = { app.updater.cancelDownload() },
                )
            }

            // Collapsed skipped section (offline, up-to-date, legacy daemon with a manual update command).
            if (summary.skippedHosts.isNotEmpty()) {
                YuyuCard(padding = PaddingValues(0.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { showSkipped = !showSkipped }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = YuyuStrings.tf("Not included (%lld)", summary.skippedHosts.size),
                            style = YuyuType.buttonSmall,
                            color = colors.ink2,
                            modifier = Modifier.weight(1f),
                        )
                        YuyuIconView(
                            icon = if (showSkipped) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                            size = 16.dp,
                            tint = colors.ink3,
                        )
                    }
                    AnimatedVisibility(visible = showSkipped) {
                        Column {
                            summary.skippedHosts.forEachIndexed { index, item ->
                                HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                                SkippedHostRow(
                                    item = item,
                                    copied = copiedHostId == item.id,
                                    onCopy = { cmd ->
                                        copyCommandToClipboard(context, cmd)
                                        copiedHostId = item.id
                                    },
                                )
                                if (index == summary.skippedHosts.lastIndex) {
                                    Spacer(Modifier.height(2.dp))
                                }
                            }
                        }
                    }
                }
            }
            FleetPreferences(app, hosts)
        }

        Spacer(Modifier.height(12.dp))

        // Bottom primary action bar.
        FleetBottomActionBar(
            summary = summary,
            localUpdateState = localUpdateState,
            localAvailableRelease = localAvailableRelease,
            onStartAll = { app.fleetUpdates.startUpdateAll(hosts) },
            onRetryFailed = { app.fleetUpdates.retryFailed(hosts) },
            onCancelRemaining = { app.fleetUpdates.cancelRemaining(hosts) },
            onInstallLocal = {
                val rel = localAvailableRelease
                when (val st = localUpdateState) {
                    is AppUpdateState.Available -> app.updater.downloadAndInstall(st.release)
                    is AppUpdateState.ReadyToInstall -> app.updater.retryInstall()
                    is AppUpdateState.NeedsInstallPermission -> app.updater.openInstallPermissionSettings()
                    else -> if (rel != null) app.updater.downloadAndInstall(rel)
                }
            },
            onContinueInBackground = onDismiss,
            onDone = {
                app.fleetUpdates.dismissCompleted(hosts)
                onDismiss()
            },
        )
        Spacer(Modifier.height(10.dp))
    }
}

@Composable
private fun FleetHostRow(
    item: FleetHostSnapshot,
    host: HostModel,
    currentDeviceId: String?,
    onUpdateOne: () -> Unit,
    onRestartNow: () -> Unit,
    onConfirm: (String, UpdateConfirmationAction) -> Unit,
    onSkip: () -> Unit,
    onReconnect: () -> Unit,
) {
    val colors = Palette.colors
    val versionLine = when {
        item.phase == FleetHostPhase.Updated -> YuyuStrings.tf("%@ · Reconnected", item.currentVersion)
        item.targetVersion != null && item.targetVersion != item.currentVersion ->
            "${item.currentVersion} → ${item.targetVersion}"
        else -> item.currentVersion
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                HostSystemIcon(system = item.platform, size = 18.dp, tint = colors.ink)
            }

            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = item.name,
                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = versionLine,
                    style = YuyuType.code,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (item.downloadOnlyUnsupported) {
                    Text(
                        text = YuyuStrings.t("Doesn't support download only"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }

            FleetHostTrailingStatus(
                item = item,
                onUpdateOne = onUpdateOne,
                onRestartNow = onRestartNow,
            )
        }

        // Inline detail banner or progress bar per host phase.
        when (val phase = item.phase) {
            is FleetHostPhase.Downloading -> {
                LinearProgressIndicator(
                    progress = { (phase.percent / 100f).coerceIn(0.03f, 1f) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .clip(RoundedCornerShape(999.dp)),
                    color = colors.primaryInk,
                    trackColor = colors.subtle,
                    strokeCap = StrokeCap.Round,
                )
            }

            FleetHostPhase.WaitingForIdle -> {
                FleetInlineBanner(
                    icon = YuyuIcon.Clock,
                    tint = colors.warning,
                    background = colors.warningTint,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuStrings.tf(
                                "Restarts automatically after ^[%lld session](inflect: true) finish.",
                                maxOf(item.busySessions, 1),
                            ),
                            style = YuyuType.facts,
                            color = colors.warning,
                            modifier = Modifier.weight(1f),
                        )
                        YuyuButton(
                            text = YuyuStrings.t("Restart now"),
                            onClick = onRestartNow,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                        )
                    }
                }
            }

            FleetHostPhase.AwaitingHostConfirmation -> {
                val isWin = item.hostConfirmation?.kind == HostUpdateStatus.HostConfirmation.Kind.WindowsSystem ||
                    item.hostConfirmation?.platform == "win32"
                FleetInlineBanner(
                    icon = YuyuIcon.Shield,
                    tint = colors.att,
                    background = colors.attTint,
                ) {
                    Text(
                        text = if (isWin) {
                            YuyuStrings.tf(
                                "Approve the Windows UAC / SmartScreen prompt on %@ to finish installing.",
                                item.name,
                            )
                        } else {
                            YuyuStrings.tf(
                                "Approve the system authorization prompt on %@ to continue.",
                                item.name,
                            )
                        },
                        style = YuyuType.facts,
                        color = colors.att,
                    )
                }
            }

            FleetHostPhase.AwaitingConfirmation -> {
                val conf = item.confirmation
                if (conf != null) {
                    val canAnswer = conf.canAnswer(currentDeviceId ?: host.ownDeviceId)
                    if (item.unsavedFiles > 0) {
                        FleetInlineBanner(
                            icon = YuyuIcon.Alert,
                            tint = colors.danger,
                            background = colors.dangerTint,
                        ) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = YuyuStrings.tf(
                                        "%@ has ^[%lld unsaved file](inflect: true). Save on the computer first, skip it, or restart without saving.",
                                        item.name,
                                        item.unsavedFiles,
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.danger,
                                )
                                if (canAnswer) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        YuyuButton(
                                            text = YuyuStrings.t("Skip"),
                                            onClick = onSkip,
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                        )
                                        if (conf.allowsNow) {
                                            YuyuButton(
                                                text = YuyuStrings.t("Restart without saving"),
                                                onClick = { onConfirm(conf.requestId, UpdateConfirmationAction.NOW) },
                                                style = YuyuButtonStyle.Danger,
                                                compact = true,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    } else if (canAnswer) {
                        FleetInlineBanner(
                            icon = YuyuIcon.Alert,
                            tint = colors.warning,
                            background = colors.warningTint,
                        ) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = YuyuStrings.tf(
                                        "Work is still running on %@. Choose when to restart.",
                                        item.name,
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.warning,
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (conf.allowsWhenIdle) {
                                        YuyuButton(
                                            text = YuyuStrings.t("When idle"),
                                            onClick = { onConfirm(conf.requestId, UpdateConfirmationAction.WHEN_IDLE) },
                                            style = YuyuButtonStyle.Primary,
                                            compact = true,
                                        )
                                    }
                                    if (conf.allowsNow) {
                                        YuyuButton(
                                            text = YuyuStrings.t("Restart now"),
                                            onClick = { onConfirm(conf.requestId, UpdateConfirmationAction.NOW) },
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                        )
                                    }
                                    YuyuButton(
                                        text = YuyuStrings.t("Skip"),
                                        onClick = onSkip,
                                        style = YuyuButtonStyle.Ghost,
                                        compact = true,
                                    )
                                }
                            }
                        }
                    } else {
                        FleetInlineBanner(
                            icon = YuyuIcon.Info,
                            tint = colors.ink2,
                            background = colors.subtle,
                        ) {
                            Text(
                                text = YuyuStrings.tf(
                                    "Waiting for confirmation on %@.",
                                    conf.initiator.deviceName ?: item.name,
                                ),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    }
                }
            }

            FleetHostPhase.Restarting -> {
                if (item.restartTimedOut) {
                    FleetInlineBanner(
                        icon = YuyuIcon.Clock,
                        tint = colors.warning,
                        background = colors.warningTint,
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = YuyuStrings.tf(
                                    "Taking longer than usual. Check %@ for a system prompt.",
                                    item.name,
                                ),
                                style = YuyuType.facts,
                                color = colors.warning,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Reconnect"),
                                onClick = onReconnect,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                            )
                        }
                    }
                }
            }

            FleetHostPhase.Failed -> {
                FleetInlineBanner(
                    icon = YuyuIcon.AlertCircle,
                    tint = colors.danger,
                    background = colors.dangerTint,
                ) {
                    Text(
                        text = item.error ?: YuyuStrings.t("Update failed. Other computers continue normally."),
                        style = YuyuType.facts,
                        color = colors.danger,
                    )
                }
            }

            else -> Unit
        }
    }
}

@Composable
private fun FleetHostTrailingStatus(
    item: FleetHostSnapshot,
    onUpdateOne: () -> Unit,
    onRestartNow: () -> Unit,
) {
    val colors = Palette.colors
    when (val phase = item.phase) {
        FleetHostPhase.Available -> {
            if (item.downloadOnlyUnsupported) {
                Unit
            } else if (item.busySessions > 0) {
                YuyuTag(
                    text = YuyuStrings.tf("^[%lld running](inflect: true)", item.busySessions),
                    color = colors.warning,
                    background = colors.warningTint,
                )
            } else {
                YuyuButton(
                    text = YuyuStrings.t("Update"),
                    onClick = onUpdateOne,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                )
            }
        }

        is FleetHostPhase.Downloading -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DotMatrix(size = 13.dp, color = colors.ink3)
                Text(text = "${phase.percent}%", style = YuyuType.code, color = colors.ink2)
            }
        }

        FleetHostPhase.Ready -> {
            YuyuButton(
                text = YuyuStrings.t("Restart"),
                onClick = onRestartNow,
                style = YuyuButtonStyle.Subtle,
                compact = true,
            )
        }

        FleetHostPhase.WaitingForIdle -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DotMatrix(size = 13.dp, color = colors.ink3)
                Text(text = YuyuStrings.t("Waiting"), style = YuyuType.facts, color = colors.ink3)
            }
        }

        FleetHostPhase.AwaitingHostConfirmation -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DotMatrix(size = 13.dp, color = colors.fox)
                YuyuTag(
                    text = YuyuStrings.t("Confirm on host"),
                    color = colors.att,
                    background = colors.attTint,
                )
            }
        }

        FleetHostPhase.AwaitingConfirmation -> {
            YuyuTag(
                text = if (item.unsavedFiles > 0) YuyuStrings.t("Unsaved files") else YuyuStrings.t("Needs confirm (tag)"),
                // color-role: files that are not saved are a warning
                color = if (item.unsavedFiles > 0) colors.warning else colors.att,
                background = if (item.unsavedFiles > 0) colors.warningTint else colors.attTint,
            )
        }

        FleetHostPhase.Restarting -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DotMatrix(size = 13.dp, color = colors.ink3)
                Text(text = YuyuStrings.t("Restarting…"), style = YuyuType.facts, color = colors.ink2)
            }
        }

        FleetHostPhase.Updated -> {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                YuyuIconView(icon = YuyuIcon.CheckCircle, size = 15.dp, tint = colors.success)
                Text(
                    text = YuyuStrings.t("Updated"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.success,
                )
            }
        }

        FleetHostPhase.Failed -> {
            if (!item.downloadOnlyUnsupported) {
                YuyuButton(
                    text = YuyuStrings.t("Retry"),
                    onClick = onUpdateOne,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                )
            }
        }

        FleetHostPhase.Checking -> {
            DotMatrix(size = 13.dp, color = colors.ink3)
        }

        FleetHostPhase.Skipped -> Unit
    }
}

@Composable
private fun LocalAndroidUpdateCard(
    state: AppUpdateState,
    availableRelease: com.anzhiyu.yuyucode.kit.update.AndroidReleaseInfo?,
    remoteBusy: Boolean,
    onInstall: () -> Unit,
    onCancelDownload: () -> Unit,
) {
    val colors = Palette.colors
    val deviceLabel = remember { Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android" }
    val targetVersion = when (state) {
        is AppUpdateState.Available -> state.release.version
        is AppUpdateState.Downloading -> state.release.version
        is AppUpdateState.Verifying -> state.release.version
        is AppUpdateState.ReadyToInstall -> state.release.version
        is AppUpdateState.NeedsInstallPermission -> state.release.version
        is AppUpdateState.Failed -> state.release?.version
        else -> availableRelease?.version
    }

    val subtitle = when (state) {
        is AppUpdateState.Checking -> YuyuStrings.t("Checking Android release…")
        is AppUpdateState.Downloading -> "${BuildConfig.VERSION_NAME} → ${state.release.version}"
        is AppUpdateState.Verifying -> YuyuStrings.t("Verifying APK checksum…")
        is AppUpdateState.NeedsInstallPermission -> YuyuStrings.t("Allow app installs from Kettu to continue")
        is AppUpdateState.ReadyToInstall -> "${BuildConfig.VERSION_NAME} → ${state.release.version}"
        is AppUpdateState.Available -> if (remoteBusy) {
            YuyuStrings.tf("%@ → %@ · Installs last after computers settle", BuildConfig.VERSION_NAME, state.release.version)
        } else {
            "${BuildConfig.VERSION_NAME} → ${state.release.version}"
        }
        is AppUpdateState.Failed -> state.message
        else -> if (targetVersion != null) {
            "${BuildConfig.VERSION_NAME} → $targetVersion"
        } else {
            YuyuStrings.tf("Android %@ · Up to date", BuildConfig.VERSION_NAME)
        }
    }

    YuyuCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(36.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Phone, size = 18.dp, tint = colors.ink)
            }

            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = deviceLabel,
                        style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    YuyuTag(text = YuyuStrings.t("This device"))
                }
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = if (state is AppUpdateState.Failed) colors.danger else colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            when (state) {
                is AppUpdateState.Checking -> DotMatrix(size = 13.dp, color = colors.ink3)
                is AppUpdateState.Downloading -> {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        DotMatrix(size = 13.dp, color = colors.ink3)
                        Text(
                            text = "${(state.progress * 100f).toInt()}%",
                            style = YuyuType.code,
                            color = colors.ink2,
                        )
                    }
                }
                is AppUpdateState.Verifying -> DotMatrix(size = 13.dp, color = colors.ink3)
                is AppUpdateState.NeedsInstallPermission -> {
                    YuyuButton(
                        text = YuyuStrings.t("Allow"),
                        onClick = onInstall,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                    )
                }
                is AppUpdateState.ReadyToInstall -> {
                    YuyuButton(
                        text = YuyuStrings.t("Install"),
                        onClick = onInstall,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = !remoteBusy,
                    )
                }
                is AppUpdateState.Available -> {
                    YuyuButton(
                        text = YuyuStrings.t("Update"),
                        onClick = onInstall,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = !remoteBusy,
                    )
                }
                is AppUpdateState.Failed -> {
                    YuyuButton(
                        text = YuyuStrings.t("Retry"),
                        onClick = onInstall,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                    )
                }
                else -> {
                    if (targetVersion != null) {
                        YuyuButton(
                            text = YuyuStrings.t("Update"),
                            onClick = onInstall,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = !remoteBusy,
                        )
                    } else {
                        YuyuIconView(icon = YuyuIcon.CheckCircle, size = 16.dp, tint = colors.success)
                    }
                }
            }
        }

        if (state is AppUpdateState.Downloading) {
            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                LinearProgressIndicator(
                    progress = { maxOf(0.03f, state.progress) },
                    modifier = Modifier
                        .weight(1f)
                        .height(4.dp)
                        .clip(RoundedCornerShape(999.dp)),
                    color = colors.primaryInk,
                    trackColor = colors.subtle,
                    strokeCap = StrokeCap.Round,
                )
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    onClick = onCancelDownload,
                    style = YuyuButtonStyle.Ghost,
                    compact = true,
                )
            }
        }
    }
}

@Composable
private fun SkippedHostRow(
    item: FleetHostSnapshot,
    copied: Boolean,
    onCopy: (String) -> Unit,
) {
    val colors = Palette.colors
    val reason = when (item.skipReason) {
        FleetHostSkipReason.Offline -> YuyuStrings.t("Offline")
        FleetHostSkipReason.UpToDate -> YuyuStrings.t("Up to date")
        FleetHostSkipReason.Development -> YuyuStrings.t("Development build")
        FleetHostSkipReason.PackageManager -> YuyuStrings.t("Managed by package manager")
        FleetHostSkipReason.LinkOnly -> YuyuStrings.t("Manual DMG download required")
        FleetHostSkipReason.ManualDaemon -> YuyuStrings.t("Legacy daemon · run kettu update")
        null -> YuyuStrings.t("Up to date")
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = item.name,
                style = YuyuType.rowTitle,
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = reason,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        val cmd = item.manualCommand
        if (cmd != null) {
            YuyuButton(
                text = if (copied) YuyuStrings.t("Copied") else cmd,
                icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                onClick = { onCopy(cmd) },
                style = YuyuButtonStyle.Subtle,
                compact = true,
            )
        } else {
            Text(text = item.currentVersion, style = YuyuType.code, color = colors.ink3)
        }
    }
}

@Composable
private fun FleetInlineBanner(
    icon: YuyuIcon,
    tint: Color,
    background: Color,
    content: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(background)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 16.dp,
            tint = tint,
            modifier = Modifier.padding(top = 1.dp),
        )
        Box(modifier = Modifier.weight(1f)) {
            content()
        }
    }
}

@Composable
private fun FleetBottomActionBar(
    summary: FleetUpdateSummary,
    localUpdateState: AppUpdateState,
    localAvailableRelease: com.anzhiyu.yuyucode.kit.update.AndroidReleaseInfo?,
    onStartAll: () -> Unit,
    onRetryFailed: () -> Unit,
    onCancelRemaining: () -> Unit,
    onInstallLocal: () -> Unit,
    onContinueInBackground: () -> Unit,
    onDone: () -> Unit,
) {
    val localVersion = when (localUpdateState) {
        is AppUpdateState.Available -> localUpdateState.release.version
        is AppUpdateState.ReadyToInstall -> localUpdateState.release.version
        is AppUpdateState.NeedsInstallPermission -> localUpdateState.release.version
        else -> localAvailableRelease?.version
    }
    val localReadyToTrigger = localVersion != null &&
        localUpdateState !is AppUpdateState.Downloading &&
        localUpdateState !is AppUpdateState.Verifying

    when {
        summary.overallPhase == FleetOverallPhase.Available && summary.triggerableCount > 0 -> {
            YuyuButton(
                text = YuyuStrings.tf("Update all computers (%lld)", summary.triggerableCount),
                onClick = onStartAll,
                style = YuyuButtonStyle.Primary,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        summary.overallPhase == FleetOverallPhase.Attention &&
            summary.primaryHosts.any { it.phase == FleetHostPhase.Failed && it.canTrigger } -> {
            val retryableFailed = summary.primaryHosts.count { it.phase == FleetHostPhase.Failed && it.canTrigger }
            YuyuButton(
                text = YuyuStrings.tf("Retry failed (%lld)", retryableFailed),
                onClick = onRetryFailed,
                style = YuyuButtonStyle.Primary,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        summary.overallPhase == FleetOverallPhase.Running -> {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    onClick = onCancelRemaining,
                    style = YuyuButtonStyle.Subtle,
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("Continue in background"),
                    onClick = onContinueInBackground,
                    style = YuyuButtonStyle.Primary,
                    modifier = Modifier.weight(1.4f),
                )
            }
        }

        (summary.overallPhase == FleetOverallPhase.Done || summary.overallPhase == FleetOverallPhase.Idle) &&
            localReadyToTrigger -> {
            // Remote hosts have settled; safely offer to install this Android device's APK last.
            YuyuButton(
                text = YuyuStrings.tf("Update this Android (%@)", localVersion),
                onClick = onInstallLocal,
                style = YuyuButtonStyle.Primary,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        summary.overallPhase == FleetOverallPhase.Done -> {
            YuyuButton(
                text = YuyuStrings.t("Done"),
                onClick = onDone,
                style = YuyuButtonStyle.Primary,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

private fun copyCommandToClipboard(context: Context, command: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText(command, command))
}
