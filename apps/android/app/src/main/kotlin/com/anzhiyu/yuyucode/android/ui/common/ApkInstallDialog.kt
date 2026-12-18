package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.ApkInstallController
import com.anzhiyu.yuyucode.android.system.ApkInstallState
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette

/**
 * Global dialog host for user-initiated installation of downloaded remote `.apk` files:
 * - Presents explicit Install / Share actions when triggered from file browsers without an inline viewer.
 * - Guides the user to Android's unknown-sources install permission settings and resumes seamlessly.
 * - Surfaces actionable error feedback when validation or the system package installer fails.
 */
@Composable
fun ApkInstallDialogHost(apkInstaller: ApkInstallController) {
    val _lang = LocalLanguageVersion.current
    val state by apkInstaller.state.collectAsState()
    if (state is ApkInstallState.Idle) return

    val colors = Palette.colors

    Dialog(onDismissRequest = { apkInstaller.dismiss() }) {
        Surface(
            shape = RoundedCornerShape(22.dp),
            color = colors.card,
            tonalElevation = 0.dp,
            modifier = Modifier
                .fillMaxWidth()
                .border(0.5.dp, colors.line, RoundedCornerShape(22.dp)),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                when (val s = state) {
                    is ApkInstallState.ReadyAction -> {
                        ApkInstallDialogHeader(
                            icon = YuyuIcon.Package,
                            iconTint = colors.primaryInk,
                            iconBg = colors.primaryBg,
                            title = YuyuStrings.t("Install app"),
                            subtitle = buildApkSubtitle(s.displayName, s.sizeBytes),
                        )
                        Text(
                            text = YuyuStrings.t(
                                "Install this APK using Android’s system package installer, or share the file with another app.",
                            ),
                            style = YuyuType.facts.copy(lineHeight = 19.sp),
                            color = colors.ink2,
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Install app"),
                                icon = YuyuIcon.Package,
                                onClick = { apkInstaller.installCurrent() },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = YuyuStrings.t("Share"),
                                    icon = YuyuIcon.Share,
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { apkInstaller.shareCurrent() },
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Cancel"),
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { apkInstaller.dismiss() },
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }

                    is ApkInstallState.NeedsInstallPermission -> {
                        ApkInstallDialogHeader(
                            icon = YuyuIcon.Shield,
                            iconTint = colors.primaryInk,
                            iconBg = colors.primaryBg,
                            title = YuyuStrings.t("Allow app installs"),
                            subtitle = buildApkSubtitle(s.displayName, s.sizeBytes),
                        )
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.primaryBg)
                                .padding(12.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Shield, size = 18.dp, tint = colors.primaryInk)
                            Text(
                                text = YuyuStrings.t(
                                    "Allow installs from Kettu in Android Settings, then return here to continue installing without downloading again.",
                                ),
                                style = YuyuType.facts.copy(lineHeight = 19.sp),
                                color = colors.ink,
                            )
                        }
                        if (!s.settingsLaunchError.isNullOrBlank()) {
                            Row(
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(colors.dangerTint)
                                    .border(0.5.dp, colors.dangerBorder, RoundedCornerShape(12.dp))
                                    .padding(12.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 18.dp, tint = colors.dangerStrong)
                                SelectionContainer(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = s.settingsLaunchError,
                                        style = YuyuType.facts,
                                        color = colors.dangerStrong,
                                    )
                                }
                            }
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            YuyuButton(
                                text = YuyuStrings.t("Open Settings"),
                                icon = YuyuIcon.External,
                                onClick = { apkInstaller.openPermissionSettings() },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = YuyuStrings.t("Share"),
                                    icon = YuyuIcon.Share,
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { apkInstaller.shareCurrent() },
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Not now"),
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { apkInstaller.dismiss() },
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }

                    is ApkInstallState.Failed -> {
                        ApkInstallDialogHeader(
                            icon = YuyuIcon.AlertCircle,
                            iconTint = colors.dangerStrong,
                            iconBg = colors.dangerTint,
                            title = YuyuStrings.t("Unable to install app"),
                            subtitle = s.displayName,
                        )
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.dangerTint)
                                .border(0.5.dp, colors.dangerBorder, RoundedCornerShape(12.dp))
                                .padding(12.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.AlertCircle, size = 18.dp, tint = colors.dangerStrong)
                            SelectionContainer(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = s.message,
                                    style = YuyuType.facts,
                                    color = colors.dangerStrong,
                                )
                            }
                        }
                        if (s.apkFile != null) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = YuyuStrings.t("Share"),
                                    icon = YuyuIcon.Share,
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { apkInstaller.shareCurrent() },
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Close"),
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { apkInstaller.dismiss() },
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        } else {
                            YuyuButton(
                                text = YuyuStrings.t("Close"),
                                style = YuyuButtonStyle.Subtle,
                                onClick = { apkInstaller.dismiss() },
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }

                    ApkInstallState.Idle -> Unit
                }
            }
        }
    }
}

@Composable
private fun ApkInstallDialogHeader(
    icon: YuyuIcon,
    iconTint: androidx.compose.ui.graphics.Color,
    iconBg: androidx.compose.ui.graphics.Color,
    title: String,
    subtitle: String,
) {
    val colors = Palette.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(iconBg),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = icon, size = 20.dp, tint = iconTint)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = title,
                style = YuyuType.navTitle.copy(fontSize = 17.sp),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private fun buildApkSubtitle(displayName: String, sizeBytes: Long): String {
    val sizeText = formatApkSize(sizeBytes)
    return if (sizeText.isNotBlank()) "$displayName · $sizeText" else displayName
}
