package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.client.computerStatus
import com.anzhiyu.yuyucode.kit.client.hostDetails
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ComputerPermission
import com.anzhiyu.yuyucode.kit.model.ComputerUsePlatformDisplay
import com.anzhiyu.yuyucode.kit.model.ComputerUseShortcut
import com.anzhiyu.yuyucode.kit.model.ComputerUseStatus
import com.anzhiyu.yuyucode.kit.model.ComputerUseSupport
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostDetails
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.remote.DevicePlatform

/**
 * Read-only view of a host's Computer use state: whether it is enabled, pause-on-use, the stop
 * shortcut key caps, platform permissions or desktop capabilities, and always-allowed apps.
 * Changing settings and granting OS permissions stays strictly local on the host computer.
 */
@Composable
internal fun HostComputerUsePage(
    host: HostModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var details by remember(host.id) { mutableStateOf<HostDetails?>(hostUi.hostDetails) }
    var settings by remember(host.id) { mutableStateOf<HostSettings?>(null) }
    var status by remember(host.id) { mutableStateOf<ComputerUseStatus?>(null) }
    var statusUnsupported by remember(host.id) { mutableStateOf(false) }
    var statusFailed by remember(host.id) { mutableStateOf(false) }
    var loading by remember(host.id) { mutableStateOf(true) }

    val hostOS = remember(details?.system, hostUi.platform) {
        DevicePlatform.hostOS(details?.system ?: hostUi.platform.orEmpty())
    }

    suspend fun refreshStatus() {
        if (!host.isOnline) return
        statusFailed = false
        try {
            status = host.client.computerStatus()
            statusUnsupported = false
        } catch (err: HostRpcException) {
            if (err.code == "unknown_method") {
                statusUnsupported = true
                status = null
            } else {
                statusFailed = true
            }
        } catch (_: Throwable) {
            statusFailed = true
        }
    }

    suspend fun reload() {
        loading = true
        runCatching {
            val fetchedDetails = runCatching { host.client.hostDetails() }.getOrNull()
            if (fetchedDetails != null) details = fetchedDetails
            settings = runCatching { host.client.hostSettings() }.getOrNull() ?: settings
            refreshStatus()
        }
        loading = false
    }

    LaunchedEffect(host.id, host.isOnline) {
        if (host.isOnline) reload() else loading = false
    }

    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            val ev = HostAdminEvent.fromJson(obj)
            if (ev is HostAdminEvent.SettingsChanged) {
                settings = ev.settings
            }
        }
    }

    val support = remember(details, statusUnsupported) {
        if (statusUnsupported && details?.computerUse != false) {
            ComputerUseSupport.OLDER
        } else {
            ComputerUseSupport.from(details)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Computer use"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Refresh,
                    enabled = !loading && host.isOnline,
                    onClick = { scope.launch { reload() } },
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            when (support) {
                ComputerUseSupport.LOADING -> {
                    item {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                DotMatrix(size = 16.dp, color = colors.control, animated = true)
                                Text(
                                    text = YuyuStrings.tf("Reading from %@…", hostUi.name),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }

                ComputerUseSupport.UNSUPPORTED -> {
                    item {
                        ComputerUseNoticeCard(
                            title = YuyuStrings.t("Computer use needs the desktop app"),
                            detail = YuyuStrings.tf(
                                "Kettu’s desktop app drives desktop apps, and %@ runs Kettu without it.",
                                hostUi.name,
                            ),
                        )
                    }
                }

                ComputerUseSupport.OLDER -> {
                    item {
                        ComputerUseNoticeCard(
                            title = YuyuStrings.t("Computer use state is not available"),
                            detail = YuyuStrings.tf(
                                "Update Kettu on %@ to view its Computer use status, permissions and allowed apps here.",
                                hostUi.name,
                            ),
                        )
                    }
                }

                ComputerUseSupport.SUPPORTED -> {
                    val cfg = settings?.effectiveComputerUse
                    if (cfg == null) {
                        item {
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    DotMatrix(size = 16.dp, color = colors.control, animated = true)
                                    Text(
                                        text = YuyuStrings.tf("Reading from %@…", hostUi.name),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                        }
                    } else {
                        val platformDisplay = ComputerUsePlatformDisplay.resolve(hostOS = hostOS, status = status)

                        // 1. Core read-only state
                        item {
                            YuyuSectionHeader(title = YuyuStrings.t("Computer use"))
                            Spacer(Modifier.height(4.dp))
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                ComputerUseStateRow(
                                    title = YuyuStrings.tf("Let agents use %@", hostUi.name),
                                    detail = YuyuStrings.tf(
                                        "Agents read the windows of apps on %@ and click and type in them, in the background, for turns sent from %@. Each app asks you before its first use in a session.",
                                        hostUi.name,
                                        hostUi.name,
                                    ),
                                    trailing = { BooleanStatePill(cfg.enabled) },
                                )
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(10.dp))
                                ComputerUseStateRow(
                                    title = YuyuStrings.t("Pause when you use the same app"),
                                    detail = YuyuStrings.t(
                                        "Your click or key in the app an agent uses takes it over, and the agent waits; Hand back lets it go on.",
                                    ),
                                    trailing = { BooleanStatePill(cfg.pauseOnUse) },
                                )
                                Spacer(Modifier.height(10.dp))
                                HostCardDivider(startIndent = 0.dp)
                                Spacer(Modifier.height(10.dp))
                                ComputerUseStateRow(
                                    title = YuyuStrings.t("Stop from anywhere"),
                                    detail = YuyuStrings.t(
                                        "Stops using the computer from any app, also while Kettu is in the background, where a label shows at the top of the screen.",
                                    ),
                                    trailing = {
                                        ShortcutKeyCapsRow(
                                            keys = ComputerUseShortcut.keys(cfg.stopShortcut, hostOS),
                                            label = ComputerUseShortcut.displayText(cfg.stopShortcut, hostOS),
                                        )
                                    },
                                )
                            }
                            Spacer(Modifier.height(6.dp))
                            Column(
                                modifier = Modifier.padding(horizontal = 4.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.tf(
                                        "Computer use settings and permissions can only be changed on %@.",
                                        hostUi.name,
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                if (status != null && !status!!.driver) {
                                    Text(
                                        text = YuyuStrings.t(
                                            "This build carries no Cua Driver, so agents cannot use the computer.",
                                        ),
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.warning,
                                    )
                                }
                                Text(
                                    text = YuyuStrings.t(
                                        "Password managers, terminals, system settings, browsers and Kettu itself are never used. Web pages open in Kettu’s browser.",
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }

                        // 2. Platform permissions / capabilities
                        item {
                            YuyuSectionHeader(title = hostUi.name)
                            Spacer(Modifier.height(4.dp))
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                when (platformDisplay) {
                                    is ComputerUsePlatformDisplay.MacOSPermissions -> {
                                        ComputerUseStateRow(
                                            title = YuyuStrings.t("Accessibility"),
                                            detail = YuyuStrings.t(
                                                "Lets Kettu read apps’ windows and click and type in them.",
                                            ),
                                            trailing = { PermissionStatePill(platformDisplay.accessibility) },
                                        )
                                        Spacer(Modifier.height(10.dp))
                                        HostCardDivider(startIndent = 0.dp)
                                        Spacer(Modifier.height(10.dp))
                                        ComputerUseStateRow(
                                            title = YuyuStrings.t("Screen Recording"),
                                            detail = YuyuStrings.t("Lets Kettu take screenshots of apps’ windows."),
                                            trailing = { PermissionStatePill(platformDisplay.screenRecording) },
                                        )
                                    }

                                    ComputerUsePlatformDisplay.Windows -> {
                                        ComputerUseStateRow(
                                            title = "Windows",
                                            detail = YuyuStrings.t(
                                                "Needs no permission. Windows of apps run as administrator cannot be used, and most actions in Electron apps bring the window to the front.",
                                            ),
                                            trailing = {
                                                YuyuTag(
                                                    text = YuyuStrings.t("Nothing to allow"),
                                                    color = colors.success,
                                                    background = colors.successTint,
                                                )
                                            },
                                        )
                                        if (status == null && statusFailed) {
                                            Spacer(Modifier.height(10.dp))
                                            HostCardDivider(startIndent = 0.dp)
                                            Spacer(Modifier.height(10.dp))
                                            StatusFailureNotice(
                                                hostName = hostUi.name,
                                                online = host.isOnline,
                                                onRetry = { scope.launch { refreshStatus() } },
                                            )
                                        }
                                    }

                                    is ComputerUsePlatformDisplay.Linux -> {
                                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                            Text(
                                                text = YuyuStrings.t("Desktop"),
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                            )
                                            Text(
                                                text = formatLinuxCapabilityLine(platformDisplay.desktop),
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                    }

                                    ComputerUsePlatformDisplay.None -> {
                                        if (statusFailed) {
                                            StatusFailureNotice(
                                                hostName = hostUi.name,
                                                online = host.isOnline,
                                                onRetry = { scope.launch { refreshStatus() } },
                                            )
                                        } else {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            ) {
                                                if (host.isOnline) {
                                                    DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                                                    Text(
                                                        text = YuyuStrings.tf("Reading from %@…", hostUi.name),
                                                        style = YuyuType.facts,
                                                        color = colors.ink3,
                                                    )
                                                } else {
                                                    YuyuIconView(icon = YuyuIcon.Unavailable, size = 16.dp, tint = colors.faint)
                                                    Text(
                                                        text = YuyuStrings.tf("Opens once %@ is online.", hostUi.name),
                                                        style = YuyuType.facts,
                                                        color = colors.ink3,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            if (platformDisplay is ComputerUsePlatformDisplay.MacOSPermissions) {
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = YuyuStrings.t(
                                        "macOS asks for these for Kettu. If screenshots still fail after allowing Screen Recording, quit and reopen Kettu.",
                                    ),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 4.dp),
                                )
                            }
                        }

                        // 3. Always-allowed apps
                        item {
                            val apps = cfg.allowedApps
                            YuyuSectionHeader(
                                title = YuyuStrings.t("Always allowed"),
                                count = apps.size,
                            )
                            Spacer(Modifier.height(4.dp))
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                if (apps.isEmpty()) {
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = YuyuStrings.t("No apps yet"),
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = YuyuStrings.t("Apps you always allow from a session’s card show here."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                } else {
                                    apps.forEachIndexed { idx, appItem ->
                                        if (idx > 0) {
                                            Spacer(Modifier.height(8.dp))
                                            HostCardDivider(startIndent = 0.dp)
                                            Spacer(Modifier.height(8.dp))
                                        }
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            YuyuIconView(icon = YuyuIcon.Browser, size = 18.dp, tint = colors.ink2)
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    text = appItem.name.ifBlank { appItem.id },
                                                    style = YuyuType.rowTitle,
                                                    color = colors.ink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                Text(
                                                    text = appItem.id,
                                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                                    color = colors.ink3,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            if (apps.isNotEmpty()) {
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = YuyuStrings.t("Apps you always allow from a session’s card show here."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 4.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ComputerUseNoticeCard(
    title: String,
    detail: String,
) {
    val colors = Palette.colors
    YuyuCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Cursor, size = 28.dp, tint = colors.ink3)
            Text(text = title, style = YuyuType.navTitle, color = colors.ink)
            Text(text = detail, style = YuyuType.facts, color = colors.ink3)
        }
    }
}

@Composable
private fun ComputerUseStateRow(
    title: String,
    detail: String,
    trailing: @Composable () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
            Text(text = detail, style = YuyuType.facts, color = colors.ink3)
        }
        trailing()
    }
}

@Composable
private fun BooleanStatePill(enabled: Boolean) {
    val colors = Palette.colors
    YuyuTag(
        text = if (enabled) YuyuStrings.t("On") else YuyuStrings.t("Off"),
        color = if (enabled) colors.success else colors.ink3,
        background = if (enabled) colors.successTint else colors.subtle,
    )
}

@Composable
private fun PermissionStatePill(state: ComputerPermission) {
    val colors = Palette.colors
    val (label, fg, bg) = when (state) {
        ComputerPermission.GRANTED -> Triple(YuyuStrings.t("Allowed"), colors.success, colors.successTint)
        ComputerPermission.DENIED -> Triple(YuyuStrings.t("Denied"), colors.warning, colors.warningTint)
        ComputerPermission.NOT_DETERMINED -> Triple(YuyuStrings.t("Not allowed"), colors.warning, colors.warningTint)
        ComputerPermission.UNKNOWN -> Triple(YuyuStrings.t("Unknown"), colors.ink3, colors.subtle)
    }
    YuyuTag(text = label, color = fg, background = bg)
}

@Composable
private fun ShortcutKeyCapsRow(
    keys: List<String>,
    label: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.clearAndSetSemantics { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        keys.forEach { key ->
            Box(
                modifier = Modifier
                    .widthIn(min = 22.dp)
                    .height(22.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(colors.subtle)
                    .border(0.5.dp, colors.lineStrong, RoundedCornerShape(6.dp))
                    .padding(horizontal = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = key,
                    style = YuyuType.code.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun StatusFailureNotice(
    hostName: String,
    online: Boolean,
    onRetry: () -> Unit,
) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.dangerStrong)
            Text(
                text = YuyuStrings.tf("Could not read permissions from %@.", hostName),
                style = YuyuType.facts,
                color = colors.ink,
            )
        }
        YuyuButton(
            text = YuyuStrings.t("Try again"),
            style = YuyuButtonStyle.Subtle,
            compact = true,
            enabled = online,
            onClick = onRetry,
        )
    }
}

private fun formatLinuxCapabilityLine(capability: ComputerUsePlatformDisplay.LinuxDesktop): String = when (capability) {
    is ComputerUsePlatformDisplay.LinuxDesktop.X11 -> {
        val name = capability.desktop ?: YuyuStrings.t("Unknown desktop")
        YuyuStrings.tf("%@ on X11: apps can be read and driven, most actions in the foreground.", name)
    }
    is ComputerUsePlatformDisplay.LinuxDesktop.WaylandGNOME -> {
        val name = capability.desktop ?: YuyuStrings.t("Unknown desktop")
        YuyuStrings.tf("%@ on Wayland: screenshots ask you first, and input needs Cua’s GNOME helper.", name)
    }
    is ComputerUsePlatformDisplay.LinuxDesktop.WaylandKDE -> {
        val name = capability.desktop ?: YuyuStrings.t("Unknown desktop")
        YuyuStrings.tf("%@ on Wayland: apps can be read but not driven yet.", name)
    }
    is ComputerUsePlatformDisplay.LinuxDesktop.WaylandOther -> {
        val name = capability.desktop ?: YuyuStrings.t("Unknown desktop")
        YuyuStrings.tf("%@ on Wayland: screenshots ask you first, and some input may not work.", name)
    }
    ComputerUsePlatformDisplay.LinuxDesktop.None ->
        YuyuStrings.t("No graphical desktop was found for Kettu.")
}
