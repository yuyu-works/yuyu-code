package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.hosts.HostNavRow
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostStatus

/**
 * Queries `remoteDesktop.status` when the host is online and stays subscribed to live
 * `remoteDesktop.status` updates. Returns `null` for older hosts or offline hosts so
 * callers hide the entry cleanly on unsupported/headless daemons.
 */
@Composable
internal fun rememberRemoteDesktopStatus(
    host: HostModel,
    online: Boolean,
): RemoteDesktopHostStatus? {
    var status by remember(host.id) { mutableStateOf<RemoteDesktopHostStatus?>(null) }

    LaunchedEffect(host.id, online) {
        if (!online) return@LaunchedEffect
        runCatching { host.remoteDesktop.status() }
            .onSuccess { status = it }
    }

    LaunchedEffect(host.id) {
        host.remoteDesktop.events.collect { ev ->
            if (ev is RemoteDesktopEvent.Status) {
                status = ev.status
            }
        }
    }

    return status
}

/** Formats a clear, host-specific explanation when Remote Desktop needs local setup on the computer. */
internal fun remoteDesktopSetupExplanation(
    status: RemoteDesktopHostStatus,
    hostName: String,
): String = when {
    !status.installed -> YuyuStrings.tf(
        "Install and turn on Remote Desktop in Settings on %@. For security, it can only be enabled on the computer.",
        hostName,
    )
    !status.enabled -> YuyuStrings.tf(
        "Turn on Remote Desktop in Settings › Remote access on %@. Remote devices cannot enable it.",
        hostName,
    )
    !status.permissionsReady -> {
        val missing = buildList {
            if (!status.permissions.screenRecording) add(YuyuStrings.t("Mac screen permission"))
            if (!status.permissions.accessibility) add(YuyuStrings.t("Mac control permission"))
        }.joinToString(" & ")
        if (missing.isNotEmpty()) {
            YuyuStrings.tf(
                "Grant %@ permission in System Settings on %@ to start Remote Desktop.",
                missing,
                hostName,
            )
        } else {
            YuyuStrings.tf(
                "Grant desktop capture and input permissions on %@ to start Remote Desktop.",
                hostName,
            )
        }
    }
    else -> ""
}

/** Compact row entry for host detail screens (`HostDashboardScreen`). */
@Composable
internal fun RemoteDesktopHostNavEntry(
    status: RemoteDesktopHostStatus,
    hostName: String,
    online: Boolean,
    onOpenViewer: () -> Unit,
) {
    if (!status.supported) return
    val colors = Palette.colors
    var showHint by remember(status.isReady) { mutableStateOf(!status.isReady) }

    val langVersion = LocalLanguageVersion.current
    val readySubtitle = remember(status, langVersion) {
        val controller = status.activeController?.deviceName?.takeIf { it.isNotBlank() }
        val primaryDisplay = status.displays.firstOrNull { it.primary } ?: status.displays.firstOrNull()
        when {
            controller != null -> YuyuStrings.tf("%@ is controlling", controller)
            status.displays.size > 1 -> YuyuStrings.tf("%lld displays ready", status.displays.size)
            primaryDisplay != null && primaryDisplay.width > 0 && primaryDisplay.height > 0 ->
                "${primaryDisplay.width} × ${primaryDisplay.height}"
            else -> YuyuStrings.t("View and control desktop screen")
        }
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        HostNavRow(
            title = YuyuStrings.t("Remote desktop"),
            subtitle = if (status.isReady) readySubtitle else null,
            icon = YuyuIcon.Computer,
            iconTint = if (status.isReady) colors.control else colors.warning,
            tagText = if (status.isReady) {
                if (status.viewerCount > 0) YuyuStrings.t("Live") else null
            } else {
                YuyuStrings.t("Enable on computer")
            },
            tagColor = if (status.isReady) colors.success else colors.warning,
            tagBg = if (status.isReady) colors.successTint else colors.warningTint,
            enabled = online,
            showChevron = status.isReady,
            onClick = {
                if (status.isReady) {
                    onOpenViewer()
                } else {
                    showHint = !showHint
                }
            },
        )
        if (!status.isReady && showHint) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 14.dp, end = 14.dp, bottom = 12.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.warningTint)
                    .border(0.5.dp, colors.warning.copy(alpha = 0.25f), RoundedCornerShape(10.dp))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Shield, size = 15.dp, tint = colors.warning)
                Text(
                    text = remoteDesktopSetupExplanation(status, hostName),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }
        }
    }
}

/** Dedicated Remote Desktop status & launch section for `HostRemoteAccessPage`. */
@Composable
internal fun RemoteDesktopSettingsSection(
    status: RemoteDesktopHostStatus,
    hostName: String,
    online: Boolean,
    onOpenViewer: () -> Unit,
) {
    if (!status.supported) return
    val colors = Palette.colors

    Column(modifier = Modifier.fillMaxWidth()) {
        YuyuSectionHeader(title = YuyuStrings.t("Remote desktop"))
        Spacer(Modifier.height(4.dp))
        YuyuCard(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Computer,
                    size = 20.dp,
                    tint = if (status.isReady) colors.control else colors.warning,
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Remote desktop"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                    )
                    Text(
                        text = if (status.isReady) {
                            val count = status.displays.size
                            if (count > 1) {
                                YuyuStrings.tf("%lld displays available · H.264 stream", count)
                            } else {
                                YuyuStrings.t("View and control this computer’s screen")
                            }
                        } else {
                            YuyuStrings.t("Must be turned on locally on this computer")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
                YuyuTag(
                    text = if (status.isReady) {
                        YuyuStrings.t("Ready")
                    } else {
                        YuyuStrings.t("Enable on computer")
                    },
                    color = if (status.isReady) colors.success else colors.warning,
                    background = if (status.isReady) colors.successTint else colors.warningTint,
                )
            }

            Spacer(Modifier.height(10.dp))

            if (status.isReady) {
                YuyuButton(
                    text = YuyuStrings.t("Open Remote Desktop"),
                    icon = YuyuIcon.Computer,
                    enabled = online,
                    onClick = onOpenViewer,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.warningTint)
                        .border(0.5.dp, colors.warning.copy(alpha = 0.25f), RoundedCornerShape(10.dp))
                        .padding(horizontal = 10.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Alert, size = 16.dp, tint = colors.warning)
                    Text(
                        text = remoteDesktopSetupExplanation(status, hostName),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
            }
        }
    }
}
