package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.directOnlyHostPageHint
import com.anzhiyu.yuyucode.android.ui.live.HostTerminalScreen
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.shouldApplyDeferredNavigation
import java.util.concurrent.atomic.AtomicBoolean
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.bots.BotWorkAttributionChip
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotSessionSourceLabel
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AttentionCountBadge
import com.anzhiyu.yuyucode.android.ui.common.BackgroundTasksMark
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinSheetRequest
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconPickerSheet
import com.anzhiyu.yuyucode.android.ui.common.showsComputerPinPlace
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlaceOption
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopHostNavEntry
import com.anzhiyu.yuyucode.android.ui.remotedesktop.rememberRemoteDesktopStatus
import com.anzhiyu.yuyucode.android.ui.remotedesktop.remoteDesktopPathText
import com.anzhiyu.yuyucode.kit.client.addProject
import com.anzhiyu.yuyucode.kit.client.completePath
import com.anzhiyu.yuyucode.kit.client.dashboardUsageTotal
import com.anzhiyu.yuyucode.kit.client.diagnosticsStatus
import com.anzhiyu.yuyucode.kit.client.gitStatus
import com.anzhiyu.yuyucode.kit.client.remoteStatus
import com.anzhiyu.yuyucode.kit.client.removeProject
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.client.setWorktreeSettings
import com.anzhiyu.yuyucode.kit.client.syncStatus
import com.anzhiyu.yuyucode.kit.client.worktreeSettings
import com.anzhiyu.yuyucode.kit.model.BranchName
import com.anzhiyu.yuyucode.kit.model.HostBattery
import com.anzhiyu.yuyucode.kit.model.HostConfigSyncState
import com.anzhiyu.yuyucode.kit.model.HostLoad
import com.anzhiyu.yuyucode.kit.model.HostPowerLoad
import com.anzhiyu.yuyucode.kit.model.HostUpdateStatus
import com.anzhiyu.yuyucode.kit.model.LiveLoad
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.model.LoadLevel
import com.anzhiyu.yuyucode.kit.model.PathCompletion
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.ProjectWorktreeSettings
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWork
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import com.anzhiyu.yuyucode.kit.model.waitsForTasks
import com.anzhiyu.yuyucode.kit.model.work
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.HostRelayPreference
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

internal fun Pair<Double, UsageTotal>.dashboardTotalAt(
    now: Double = System.currentTimeMillis().toDouble(),
    calendar: UsageCalendar = UsageCalendar(),
) = second.takeIf { first == calendar.day(now) }

internal suspend fun loadDashboardTodayUsage(
    day: Double,
    calendar: UsageCalendar = UsageCalendar(),
    nowMs: () -> Long = { System.currentTimeMillis() },
    fetch: suspend (from: Double, to: Double) -> UsageTotal?,
): Pair<Double, UsageTotal>? {
    val nextDay = calendar.addDays(1, day)
    val total = fetch(day, nextDay) ?: return null
    if (calendar.day(nowMs().toDouble()) != day) return null
    return day to total
}

internal suspend fun collectDashboardTodayUsage(
    calendar: UsageCalendar = UsageCalendar(),
    nowMs: () -> Long = { System.currentTimeMillis() },
    waitMs: suspend (Long) -> Unit = { delay(it) },
    fetch: suspend (from: Double, to: Double) -> UsageTotal?,
    onReading: (Pair<Double, UsageTotal>?) -> Unit,
) {
    while (true) {
        val day = calendar.day(nowMs().toDouble())
        val reading = runCatchingActive {
            loadDashboardTodayUsage(day = day, calendar = calendar, nowMs = nowMs, fetch = fetch)
        }.getOrNull()
        if (reading != null) {
            onReading(reading)
        } else if (calendar.day(nowMs().toDouble()) != day) {
            onReading(null)
            continue
        }
        val nextDay = calendar.addDays(1, day)
        val remainingMs = nextDay.toLong() - nowMs()
        if (remainingMs > 0L) {
            waitMs(remainingMs)
        }
        onReading(null)
        while (calendar.day(nowMs().toDouble()) == day) {
            waitMs((nextDay.toLong() - nowMs()).coerceAtLeast(1L))
        }
    }
}

// ============================================================================
// 4. HostDashboardScreen：单台电脑主机仪表盘（实时负载 4 格卡 + 完整管理入口）
// ============================================================================

@Composable
fun HostDashboardScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onOpenProviders: (() -> Unit)? = null,
    onOpenSshServers: (() -> Unit)? = null,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val isTablet = LocalConfiguration.current.smallestScreenWidthDp >= 600
    val hostUi by host.state.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val online = hostUi.linkVisual == HostLinkVisual.Online
    val details = hostUi.hostDetails
    val updates = hostUi.updateStatus
    val updateBadge = hostUi.updateBadge()

    var remote by remember(host.id) { mutableStateOf<RemoteAccessStatus?>(null) }
    var syncState by remember(host.id) { mutableStateOf<HostConfigSyncState?>(null) }
    var todayUsage by remember(host.id) { mutableStateOf<Pair<Double, UsageTotal>?>(null) }
    LaunchedEffect(host.id, online) {
        if (!online) {
            val day = todayUsage?.first ?: return@LaunchedEffect
            val remainingMs = UsageCalendar().addDays(1, day).toLong() - System.currentTimeMillis()
            if (remainingMs > 0L) delay(remainingMs)
            if (todayUsage?.first == day) todayUsage = null
            return@LaunchedEffect
        }
        collectDashboardTodayUsage(
            fetch = { from, to -> host.client.dashboardUsageTotal(from = from, to = to) },
            onReading = { todayUsage = it },
        )
    }
    var activeRoutinesCount by remember(host.id) { mutableStateOf<Int?>(null) }
    val remoteDesktopStatus = rememberRemoteDesktopStatus(host = host, online = online)
    var showOverflowMenu by remember { mutableStateOf(false) }
    var showRenameDialog by remember { mutableStateOf(false) }
    var renameDraft by remember(host.id) { mutableStateOf(hostUi.name) }
    var confirmForget by remember { mutableStateOf(false) }
    // Local overlay sub-navigation for Model Providers & SSH Servers until Integration wires routes.
    var localSubScreen by remember(host.id) { mutableStateOf<String?>(null) }

    if (localSubScreen == "terminal") {
        BackHandler { localSubScreen = null }
        HostTerminalScreen(
            app = app,
            host = host,
            onBack = { localSubScreen = null },
            onRemoteAccess = {
                localSubScreen = null
                onNavigate(AppRoute.HostManage(host.id, HostManagePage.RemoteAccess))
            },
        )
        return
    }
    if (localSubScreen == "providers") {
        BackHandler { localSubScreen = null }
        ModelProvidersScreen(
            app = app,
            host = host,
            onBack = { localSubScreen = null },
            onNavigate = onNavigate,
        )
        return
    }
    if (localSubScreen == "ssh") {
        BackHandler { localSubScreen = null }
        SshServersScreen(
            app = app,
            host = host,
            onBack = { localSubScreen = null },
        )
        return
    }

    // 进入仪表盘自动监听实时系统负载，离开自动停止释放租约
    DisposableEffect(host.id) {
        host.startWatchingLoad()
        onDispose { host.stopWatchingLoad() }
    }

    LaunchedEffect(host.id, online) {
        if (!online) return@LaunchedEffect
        host.refreshUpdateAdminState()
        runCatching { host.client.remoteStatus() }.onSuccess { remote = it }
        if (YuyuBrand.CLOUD_SYNC) {
            runCatching { host.client.syncStatus() }.onSuccess { syncState = it }
        }
        runCatching { host.client.routines() }.onSuccess { list ->
            activeRoutinesCount = list.routines.count { it.state.rawValue == "on" }
        }
        if (hostUi.hostDetails?.diagnostics != false) {
            runCatching { host.client.diagnosticsStatus() }.onSuccess { status ->
                host.applyDiagnosticsStatus(status)
            }
        }
    }

    val pendingUpdateVersion = remember(updates, hostUi.updateReadyVersion) {
        when (val st = updates?.state) {
            is HostUpdateStatus.State.Ready -> if (updates.dismissed != st.version) st.version else null
            is HostUpdateStatus.State.Available -> if (updates.dismissed != st.version) st.version else null
            else -> hostUi.updateReadyVersion
        }
    }

    val activeSessions = remember(hostUi.sessions) { hostUi.visibleSessions }
    val archivedCount = remember(hostUi.sessions) { hostUi.archivedSessions.size }
    val syncPendingCount = syncState?.pendingAttentionCount ?: 0

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = hostUi.name,
            titlePlatform = hostUi.platform,
            subtitle = hostUi.displayReachLabel(regionSnapshot, app.regions.main).ifBlank { null },
            onBack = onBack,
            trailing = {
                Box {
                    HostTopBarIconButton(
                        icon = YuyuIcon.More,
                        onClick = { showOverflowMenu = true },
                        contentDescription = YuyuStrings.t("More"),
                    )
                    DropdownMenu(
                        expanded = showOverflowMenu,
                        onDismissRequest = { showOverflowMenu = false },
                        containerColor = colors.card,
                    ) {
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("New session here"), color = colors.ink) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.NewSession, size = 18.dp, tint = colors.ink2) },
                            enabled = online,
                            onClick = {
                                showOverflowMenu = false
                                onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = host.id)))
                            },
                        )
                        if (remoteDesktopStatus?.isReady == true) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Remote desktop"), color = colors.ink) },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Computer, size = 18.dp, tint = colors.control) },
                                enabled = online,
                                onClick = {
                                    showOverflowMenu = false
                                    onNavigate(AppRoute.RemoteDesktop(host.id))
                                },
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Rename…"), color = colors.ink) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Edit, size = 18.dp, tint = colors.ink2) },
                            onClick = {
                                showOverflowMenu = false
                                renameDraft = hostUi.name
                                showRenameDialog = true
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Reconnect"), color = colors.ink) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Refresh, size = 18.dp, tint = colors.ink2) },
                            enabled = host.remote != null,
                            onClick = {
                                showOverflowMenu = false
                                host.remote?.retry()
                                app.showToast(YuyuStrings.t("Reconnecting…"))
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Remove from this device…"), color = colors.dangerStrong) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Unlink, size = 18.dp, tint = colors.dangerStrong) },
                            onClick = {
                                showOverflowMenu = false
                                confirmForget = true
                            },
                        )
                    }
                }
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 12.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // 顶部主机信息卡
            item {
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(50.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(colors.subtle),
                            contentAlignment = Alignment.Center,
                        ) {
                            HostSystemIcon(system = hostUi.platform, size = 26.dp, tint = colors.ink)
                        }
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                text = hostUi.name,
                                style = YuyuType.navTitle.copy(fontSize = 18.sp),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val sysLabel = details?.system ?: platformDisplayName(hostUi.platform)
                            val verLabel = hostUi.effectiveVersion
                            Text(
                                text = listOfNotNull(sysLabel, verLabel?.let { "${YuyuBrand.shownName(YuyuStrings.isChinese())} $it" }).joinToString(" · "),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = when {
                                    !online && hostUi.isActivelyRestartingForUpdate() ->
                                        YuyuStrings.t("Restarting to install update…")
                                    hostUi.linkVisual == HostLinkVisual.Online ->
                                        hostUi.displayReachLabel(regionSnapshot, app.regions.main).ifBlank { YuyuStrings.t("Online") }
                                    hostUi.linkVisual == HostLinkVisual.Connecting -> YuyuStrings.t("Connecting…")
                                    hostUi.linkVisual == HostLinkVisual.Reconnecting -> YuyuStrings.t("Reconnecting…")
                                    hostUi.linkVisual == HostLinkVisual.Failed -> hostUi.displayNotice() ?: YuyuStrings.t("Couldn't connect")
                                    else -> hostUi.displayNotice() ?: YuyuStrings.t("Offline")
                                },
                                style = YuyuType.facts,
                                color = if (online) colors.ink2 else colors.ink3,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (hostUi.canRetry && host.remote != null && !hostUi.isActivelyRestartingForUpdate()) {
                            YuyuButton(
                                text = YuyuStrings.t("Retry"),
                                icon = YuyuIcon.Refresh,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { host.remote.retry() },
                            )
                        }
                    }

                    Spacer(Modifier.height(14.dp))
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    Spacer(Modifier.height(12.dp))

                    // 三格会话快速计数条（Running / Needs you / All）
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        DashboardFigureTile(
                            count = hostUi.runningCount,
                            label = YuyuStrings.t("Running"),
                            accent = if (hostUi.runningCount > 0) colors.fox else colors.ink,
                            modifier = Modifier.weight(1f),
                            onClick = { onNavigate(AppRoute.HostSessions(host.id, "running")) },
                        )
                        DashboardFigureTile(
                            count = hostUi.waitingCount,
                            label = YuyuStrings.t("Needs you"),
                            accent = if (hostUi.waitingCount > 0) colors.att else colors.ink,
                            modifier = Modifier.weight(1f),
                            onClick = { onNavigate(AppRoute.HostSessions(host.id, "waiting")) },
                        )
                        DashboardFigureTile(
                            count = activeSessions.size,
                            label = YuyuStrings.t("All"),
                            accent = colors.ink,
                            modifier = Modifier.weight(1f),
                            onClick = { onNavigate(AppRoute.HostSessions(host.id, "all")) },
                        )
                    }
                }
            }

            // Live diagnostics banners (active reproduction recording or debug mode)
            val liveDiagnostics = hostUi.diagnosticsStatus
            if (liveDiagnostics != null && (liveDiagnostics.recording != null || liveDiagnostics.debug.on)) {
                item {
                    HostDiagnosticsBanners(
                        host = host,
                        diagnostics = liveDiagnostics,
                        onError = { msg -> app.showToast(msg) },
                        onNavigate = onNavigate,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }

            // 更新生命周期与离线提示横幅（更新重启期间展示温和重连提示，而非通用离线告警）
            val activePhase = updates?.effectivePhase
            if (hostUi.isRestartingForUpdate) {
                item {
                    HostBanner(
                        title = YuyuStrings.tf("%@ is restarting to install an update.", hostUi.name),
                        text = YuyuStrings.t("This device will reconnect automatically once it finishes."),
                        icon = YuyuIcon.Refresh,
                        tone = "neutral",
                        actionLabel = YuyuStrings.t("Details"),
                        onAction = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            } else {
                val completed = hostUi.completedUpdate
                if (completed != null) {
                    item {
                        HostBanner(
                            title = YuyuStrings.tf("Updated to Kettu %@", completed.toVersion),
                            text = YuyuStrings.tf("Upgraded from %@ on %@.", completed.fromVersion, hostUi.name),
                            icon = YuyuIcon.CheckCircle,
                            tone = "ok",
                            onDismiss = { host.dismissCompletedUpdate() },
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                } else if (activePhase == HostUpdateStatus.Phase.AwaitingHostConfirmation) {
                    item {
                        HostBanner(
                            title = YuyuStrings.tf("Confirm on %@", hostUi.name),
                            text = YuyuStrings.t("Installer needs system confirmation on the computer"),
                            icon = YuyuIcon.Shield,
                            tone = "fox",
                            actionLabel = YuyuStrings.t("Details"),
                            onAction = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                } else if (activePhase == HostUpdateStatus.Phase.AwaitingConfirmation) {
                    item {
                        HostBanner(
                            title = YuyuStrings.t("Confirm update"),
                            text = YuyuStrings.tf("Work is still running on %@", hostUi.name),
                            icon = YuyuIcon.Alert,
                            tone = "fox",
                            actionLabel = YuyuStrings.t("Confirm"),
                            onAction = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                } else if (activePhase == HostUpdateStatus.Phase.WaitingForIdle) {
                    item {
                        HostBanner(
                            text = YuyuStrings.t("Waiting to restart"),
                            icon = YuyuIcon.Clock,
                            tone = "neutral",
                            actionLabel = YuyuStrings.t("Details"),
                            onAction = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                } else if (activePhase == HostUpdateStatus.Phase.Downloading) {
                    val pct = (updates.downloadPercent ?: 0.0).roundToInt()
                    val target = updates.targetVersion ?: ""
                    item {
                        HostBanner(
                            text = YuyuStrings.tf("Downloading %@ (%lld%%)", target, pct),
                            icon = YuyuIcon.Download,
                            tone = "neutral",
                            actionLabel = YuyuStrings.t("Details"),
                            onAction = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                } else if (!pendingUpdateVersion.isNullOrBlank()) {
                    item {
                        HostBanner(
                            text = YuyuStrings.tf("Kettu %@ is ready to install on %@", pendingUpdateVersion, hostUi.name),
                            icon = YuyuIcon.Download,
                            tone = "info",
                            actionLabel = YuyuStrings.t("Update"),
                            onAction = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                }

                // 离线提示横幅（非更新重启期展示）
                if (!online) {
                    item {
                        HostBanner(
                            text = hostDashboardOfflineBannerText(hostUi, isTablet = isTablet),
                            icon = YuyuIcon.WifiOff,
                            tone = "warn",
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                }
            }

            // Active route, failover status, Remote Desktop path, and per-host route override (three-tier + dual-relay).
            if (host.remote != null || hostUi.ownRelay != null || hostUi.ownRelays.isNotEmpty()) {
                item(key = "host_connection_detail") {
                    val routeStatus = remember(hostUi, regionSnapshot, app.regions.main, langVersion) {
                        RelayDisplay.computeHostDetailRouteStatus(
                            hostUi = hostUi,
                            snapshot = regionSnapshot,
                            main = app.regions.main,
                        )
                    }
                    val availablePathsText = RelayDisplay.formatHostAvailablePaths(hostUi)
                    val directAddr = hostUi.primaryDirectAddress
                    val deviceName = hostUi.deviceName?.trim()?.takeIf { it.isNotEmpty() }
                    val ownOnlyHost = (hostUi.ownRelay != null || hostUi.ownRelays.isNotEmpty()) && !hostUi.usesKettuRelay

                    YuyuSectionHeader(title = YuyuStrings.t("Connection"))
                    Spacer(Modifier.height(4.dp))

                    // Live failover banner when active priority tier != primary.
                    if (routeStatus.isFallback && routeStatus.fallbackReason != null) {
                        HostBanner(
                            title = YuyuStrings.tf("Failover active · #%lld", routeStatus.activeRank ?: 2),
                            text = routeStatus.fallbackReason,
                            icon = YuyuIcon.Alert,
                            tone = "warn",
                            modifier = Modifier
                                .padding(horizontal = 16.dp)
                                .padding(bottom = 8.dp),
                        )
                    }

                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        padding = PaddingValues(0.dp),
                    ) {
                        // Active route row with live primary/fallback pill
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = YuyuStrings.t("Current route"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                                Text(
                                    text = routeStatus.activeLabel,
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (hostUi.linkVisual == HostLinkVisual.Online) {
                                val badgeText = when {
                                    hostUi.reach is HostReach.Direct -> YuyuStrings.t("Direct")
                                    routeStatus.isFallback -> YuyuStrings.tf("Fallback #%lld", routeStatus.activeRank ?: 2)
                                    routeStatus.activeRank == 1 -> YuyuStrings.t("Primary")
                                    else -> YuyuStrings.t("Online")
                                }
                                YuyuTag(
                                    text = badgeText,
                                    color = if (routeStatus.isFallback) colors.warning else colors.success,
                                    background = if (routeStatus.isFallback) colors.warningTint else colors.successTint,
                                )
                            }
                        }
                        HostCardDivider()
                        HostConnectionDetailRow(
                            label = YuyuStrings.t("Available paths"),
                            value = availablePathsText,
                        )
                        if (hostUi.hasConfigurableRoutes) {
                            HostCardDivider()
                            HostConnectionDetailRow(
                                label = YuyuStrings.t("Route chain"),
                                value = routeStatus.normalPreviewText,
                            )
                        }
                        remoteDesktopPathText(routeStatus, remoteDesktopStatus)?.let { path ->
                            HostCardDivider()
                            HostConnectionDetailRow(
                                label = YuyuStrings.t("Remote Desktop path"),
                                value = path,
                                muted = !routeStatus.rdAllowed,
                            )
                        }
                        if (directAddr != null) {
                            HostCardDivider()
                            HostConnectionDetailRow(
                                label = YuyuStrings.t("Direct address"),
                                value = "${directAddr.host}:${directAddr.port}",
                                mono = true,
                            )
                        }
                        if (deviceName != null) {
                            HostCardDivider()
                            HostConnectionDetailRow(
                                label = YuyuStrings.t("This device"),
                                value = deviceName,
                            )
                        }
                        if (ownOnlyHost) {
                            HostCardDivider()
                            HostConnectionDetailRow(
                                label = YuyuStrings.t("Kettu account"),
                                value = YuyuStrings.t("Not needed"),
                                muted = true,
                            )
                        }
                    }

                    // Per-host route override picker (`Follow host` / `Auto` / `Prefer ...`)
                    if (hostUi.hasConfigurableRoutes && (YuyuBrand.PRO_RELAY || hostUi.hasDualRelay || hostUi.ownRelays.size > 1)) {
                        Spacer(Modifier.height(10.dp))
                        val overrideMode = when {
                            hostUi.relayRoutePreference == HostRelayPreference.FOLLOW -> "follow"
                            hostUi.relayRoutePreference == HostRelayPreference.AUTO -> "auto"
                            else -> "prefer"
                        }
                        val preferChoices = remember(hostUi, langVersion) {
                            buildList<Pair<HostRelayPreference, String>> {
                                for (own in hostUi.ownRelays) {
                                    val label = own.name?.takeIf { it.isNotBlank() } ?: OwnRelay.name(own.url)
                                    add(HostRelayPreference.PreferOwn(own.url) to label)
                                }
                                val legacyOwn = hostUi.ownRelay
                                if (hostUi.ownRelays.isEmpty() && legacyOwn != null) {
                                    add(HostRelayPreference.PreferOwn(legacyOwn) to (hostUi.ownRelayName ?: OwnRelay.name(legacyOwn)))
                                }
                                val groups = hostUi.relayGroups
                                if (groups != null) {
                                    if (YuyuBrand.PRO_RELAY && com.anzhiyu.yuyucode.kit.remote.RelayGroup.OFFICIAL in groups) {
                                        add(HostRelayPreference.PREFER_OFFICIAL to YuyuStrings.t("Official Relay (Pro)"))
                                    }
                                    if (com.anzhiyu.yuyucode.kit.remote.RelayGroup.COMMUNITY in groups) {
                                        add(HostRelayPreference.PREFER_COMMUNITY to YuyuStrings.t("Community pool"))
                                    }
                                } else if (hostUi.usesKettuRelay) {
                                    val pref = if (YuyuBrand.PRO_RELAY) HostRelayPreference.PREFER_OFFICIAL else HostRelayPreference.PREFER_COMMUNITY
                                    add(pref to YuyuStrings.t("Official relay"))
                                }
                            }
                        }

                        YuyuCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp),
                            padding = PaddingValues(14.dp),
                        ) {
                            Text(
                                text = YuyuStrings.t("Route override for this device"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                            Spacer(Modifier.height(8.dp))
                            YuyuSegmentedControl(
                                options = listOf(
                                    "follow" to YuyuStrings.t("Follow host"),
                                    "auto" to YuyuStrings.t("Auto"),
                                    "prefer" to YuyuStrings.t("Prefer"),
                                ),
                                selected = overrideMode,
                                onSelect = { selected ->
                                    when (selected) {
                                        "follow" -> host.setRelayRoutePreference(HostRelayPreference.FOLLOW)
                                        "auto" -> host.setRelayRoutePreference(HostRelayPreference.AUTO)
                                        "prefer" -> {
                                            val defaultTarget = preferChoices.firstOrNull()?.first
                                                ?: return@YuyuSegmentedControl
                                            if (!hostUi.relayRoutePreference.isPreferOverride) {
                                                host.setRelayRoutePreference(defaultTarget)
                                            }
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            )

                            if (overrideMode == "prefer" && preferChoices.isNotEmpty()) {
                                Spacer(Modifier.height(10.dp))
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    preferChoices.forEach { (prefValue, label) ->
                                        val isChosen = when {
                                            hostUi.relayRoutePreference == prefValue -> true
                                            hostUi.relayRoutePreference == HostRelayPreference.OWN &&
                                                prefValue is HostRelayPreference.PreferOwn &&
                                                prefValue.origin == hostUi.ownRelay -> true
                                            hostUi.relayRoutePreference == HostRelayPreference.OFFICIAL &&
                                                prefValue == HostRelayPreference.PREFER_OFFICIAL -> true
                                            else -> false
                                        }
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(10.dp))
                                                .background(if (isChosen) colors.primaryBg else colors.subtle)
                                                .clickable { host.setRelayRoutePreference(prefValue) }
                                                .padding(horizontal = 12.dp, vertical = 9.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(
                                                text = label,
                                                style = YuyuType.facts.copy(
                                                    fontWeight = if (isChosen) FontWeight.SemiBold else FontWeight.Normal,
                                                ),
                                                color = if (isChosen) colors.primaryInk else colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            if (isChosen) {
                                                YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.primaryInk)
                                            }
                                        }
                                    }
                                }
                            }

                            Spacer(Modifier.height(8.dp))
                            val helperText = when (hostUi.relayRoutePreference) {
                                HostRelayPreference.FOLLOW -> YuyuStrings.t(
                                    "Follows this computer's relay order and routing policy. Direct LAN always takes priority.",
                                )
                                HostRelayPreference.AUTO -> YuyuStrings.t(
                                    "Automatically picks the lowest-latency stable path among this computer's enabled relays.",
                                )
                                else -> YuyuStrings.t(
                                    "Prioritizes the selected relay on this device and automatically fails over to remaining tiers if unreachable.",
                                )
                            }
                            Text(
                                text = helperText,
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }

                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = YuyuStrings.tf(
                            "On the local network this %@ switches to a direct connection by itself.",
                            if (YuyuStrings.isChinese()) "设备" else "device",
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 20.dp),
                    )
                }
            }

            // 4 格实时系统负载卡 + 电池条（点击进入 HostLoadScreen）
            if (online) {
                item {
                    YuyuSectionHeader(
                        title = YuyuStrings.t("Load"),
                        trailing = {
                            Text(
                                text = YuyuStrings.t("Details"),
                                style = YuyuType.buttonSmall,
                                color = colors.primaryInk,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable { onNavigate(AppRoute.HostLoad(host.id)) }
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        },
                    )
                    Spacer(Modifier.height(4.dp))
                    HostLoadOverviewCard(
                        load = hostUi.load,
                        onClick = { onNavigate(AppRoute.HostLoad(host.id)) },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }

            // 分组 1：Sessions（全部 / 运行中 / 已归档）
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Sessions"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    padding = PaddingValues(0.dp),
                ) {
                    HostNavRow(
                        title = YuyuStrings.t("All sessions"),
                        icon = YuyuIcon.Sessions,
                        value = activeSessions.size.toString(),
                        badgeCount = hostUi.waitingCount,
                        onClick = { onNavigate(AppRoute.HostSessions(host.id, "all")) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Running sessions"),
                        icon = YuyuIcon.Play,
                        iconTint = if (hostUi.runningCount > 0) colors.fox else colors.iconInk,
                        value = hostUi.runningCount.toString(),
                        onClick = { onNavigate(AppRoute.HostSessions(host.id, "running")) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Archived sessions"),
                        icon = YuyuIcon.Archive,
                        value = archivedCount.toString(),
                        onClick = { onNavigate(AppRoute.ArchivedSessions(host.id)) },
                    )
                }
            }

            // 分组 2：工作区与能力（Projects / Agents / Harnesses / Marketplace / Routines / Usage）
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Workspace & Tools"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    padding = PaddingValues(0.dp),
                ) {
                    HostNavRow(
                        title = YuyuStrings.t("Projects"),
                        icon = YuyuIcon.Folder,
                        value = hostUi.projects.count { !it.missing }.toString(),
                        onClick = { onNavigate(AppRoute.HostProjects(host.id)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Agents"),
                        icon = YuyuIcon.Bot,
                        value = hostUi.agents.size.toString(),
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Agents)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Harnesses"),
                        icon = YuyuIcon.Package,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Harnesses)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Marketplace"),
                        icon = YuyuIcon.Marketplace,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.Marketplace(host.id, MarketTabKind.Discover)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Routines"),
                        icon = YuyuIcon.Routines,
                        value = activeRoutinesCount?.let {
                            if (it == 0) YuyuStrings.t("None (value)") else YuyuStrings.tf("%lld on", it)
                        },
                        enabled = online,
                        onClick = { onNavigate(AppRoute.Routines(host.id)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Usage"),
                        icon = YuyuIcon.Usage,
                        value = todayUsage?.dashboardTotalAt()?.let { formatCompactTokens(it.total) + " " + YuyuStrings.t("today") },
                        enabled = online,
                        onClick = { onNavigate(AppRoute.Usage(host.id)) },
                    )
                }
            }

            // Section: On this computer (Model providers, SSH servers, Cloud sync, Memory, Remote access)
            item {
                YuyuSectionHeader(title = YuyuStrings.t("On this computer"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    padding = PaddingValues(0.dp),
                ) {
                    HostNavRow(
                        title = YuyuStrings.t("Model providers"),
                        icon = YuyuIcon.Chip,
                        enabled = online,
                        onClick = {
                            if (onOpenProviders != null) onOpenProviders() else localSubScreen = "providers"
                        },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("SSH servers"),
                        icon = YuyuIcon.Server,
                        enabled = online,
                        onClick = {
                            if (onOpenSshServers != null) onOpenSshServers() else localSubScreen = "ssh"
                        },
                    )
                    if (YuyuBrand.CLOUD_SYNC) {
                        HostCardDivider()
                        HostNavRow(
                            title = YuyuStrings.t("Cloud sync"),
                            icon = YuyuIcon.Cloud,
                            tagText = if (syncPendingCount > 0) YuyuStrings.tf("%lld pending", syncPendingCount) else null,
                            tagColor = colors.warning,
                            tagBg = colors.warningTint,
                            enabled = online,
                            onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.CloudSync)) },
                        )
                    }
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Memory"),
                        icon = YuyuIcon.Memory,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Memory)) },
                    )
                    if (remoteDesktopStatus?.isOffered == true) {
                        HostCardDivider()
                        RemoteDesktopHostNavEntry(
                            status = remoteDesktopStatus,
                            hostName = hostUi.name,
                            online = online,
                            onOpenViewer = { onNavigate(AppRoute.RemoteDesktop(host.id)) },
                        )
                    }
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Remote access"),
                        icon = YuyuIcon.Devices,
                        value = remote?.let { YuyuStrings.tf("%lld devices", it.devices.size) },
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.RemoteAccess)) },
                    )
                }
            }

            // Section: Manage (Files, Notifications, Settings, Sharing, Computer use, Updates, Report a problem)
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Manage"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    padding = PaddingValues(0.dp),
                ) {
                    HostNavRow(
                        title = YuyuStrings.t("Browse files"),
                        icon = YuyuIcon.FolderOpen,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.HostFiles)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Terminal"),
                        icon = YuyuIcon.Terminal,
                        enabled = online,
                        onClick = { localSubScreen = "terminal" },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Notifications"),
                        icon = YuyuIcon.Bell,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostNotifications(host.id)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Settings"),
                        subtitle = YuyuStrings.t("General, Git, terminal, proxy & diagnostics"),
                        icon = YuyuIcon.Settings,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostSettings(host.id)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Sharing"),
                        icon = YuyuIcon.Share,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Sharing)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Computer use"),
                        icon = YuyuIcon.Cursor,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.ComputerUse)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Updates"),
                        icon = YuyuIcon.Download,
                        tagText = updateBadge?.label,
                        tagColor = updateBadgeColors(updateBadge?.tone).first,
                        tagBg = updateBadgeColors(updateBadge?.tone).second,
                        enabled = online || hostUi.isRestartingForUpdate,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.Updates)) },
                    )
                    HostCardDivider()
                    HostNavRow(
                        title = YuyuStrings.t("Report a problem"),
                        icon = YuyuIcon.Bug,
                        enabled = online,
                        onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.ReportProblem)) },
                    )
                }
            }

            // 危险区：忘记此电脑（二次确认后移除）
            item {
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    padding = PaddingValues(0.dp),
                ) {
                    HostNavRow(
                        title = YuyuStrings.t("Forget computer"),
                        subtitle = YuyuStrings.t("Removes this computer and its local cache from this device. Sessions stay on the computer."),
                        icon = YuyuIcon.Unlink,
                        iconTint = colors.dangerStrong,
                        titleColor = colors.dangerStrong,
                        showChevron = false,
                        onClick = { confirmForget = true },
                    )
                }
            }
        }
    }

    if (showRenameDialog) {
        AlertDialog(
            onDismissRequest = { showRenameDialog = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename computer"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                HostTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it.take(64) },
                    placeholder = hostUi.name,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = renameDraft.trim().isNotEmpty(),
                    onClick = {
                        val next = renameDraft.trim()
                        showRenameDialog = false
                        scope.launch {
                            runCatching { app.renameComputer(host, next) }
                                .onSuccess { app.showToast(it.message) }
                                .onFailure { err -> app.showToast(err.message ?: YuyuStrings.t("Couldn't rename")) }
                        }
                    },
                ) { Text(YuyuStrings.t("Save"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { showRenameDialog = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }

    if (confirmForget) {
        AlertDialog(
            onDismissRequest = { confirmForget = false },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.tf("Forget %@?", hostUi.name),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.tf(
                        "Its cached sessions leave this device, and you will need to pair again to reconnect. Sessions and settings stay safe on %@.",
                        hostUi.name,
                    ),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmForget = false
                        app.removeHost(host.id)
                        app.showToast(YuyuStrings.tf("Removed %@", hostUi.name))
                        onBack()
                    },
                ) {
                    Text(YuyuStrings.t("Forget computer (action)"), color = colors.dangerStrong, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmForget = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

@Composable
private fun HostConnectionDetailRow(
    label: String,
    value: String,
    mono: Boolean = false,
    muted: Boolean = false,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.rowTitle,
            color = colors.ink,
            maxLines = 1,
            softWrap = false,
        )
        Text(
            text = value,
            style = if (mono) YuyuType.code else YuyuType.facts,
            color = if (muted) colors.ink3 else colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
        )
    }
}

@Composable
private fun DashboardFigureTile(
    count: Int,
    label: String,
    accent: Color,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp, horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = count.toString(),
            style = YuyuType.navTitle.copy(fontSize = 19.sp, fontWeight = FontWeight.SemiBold),
            color = accent,
        )
        Spacer(Modifier.height(2.dp))
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun BatteryStatusBar(
    battery: HostBattery,
    power: HostPowerLoad? = null,
) {
    val colors = Palette.colors
    val accent = when (battery.level) {
        LoadLevel.CRITICAL -> colors.dangerStrong
        LoadLevel.WARN -> colors.limitWarn
        LoadLevel.OK -> if (battery.charging) colors.ok else colors.ink2
    }
    val pct = battery.percent?.roundToInt()
    val icon = when {
        battery.charging -> YuyuIcon.BatteryCharging
        pct != null && pct <= 5 -> YuyuIcon.BatteryEmpty
        pct != null && pct <= 20 -> YuyuIcon.BatteryLow
        else -> YuyuIcon.BatteryFull
    }
    val timeText = formatMinutesLeft(battery.minutesLeft)
    val batteryWattsText = buildHostPowerDisplaySpec(power)?.batteryWattsCompact
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(icon = icon, size = 16.dp, tint = accent)
        Text(
            text = buildString {
                if (pct != null) append("$pct%") else append(YuyuStrings.t("Battery"))
                if (battery.charging) append(" · ${YuyuStrings.t("Charging")}")
                else if (battery.onBattery) append(" · ${YuyuStrings.t("On battery")}")
                if (batteryWattsText != null) append(" · $batteryWattsText")
                if (timeText != null) {
                    append(
                        if (battery.charging) " · ${YuyuStrings.tf("%@ to full", timeText)}"
                        else " · ${YuyuStrings.tf("%@ left", timeText)}",
                    )
                }
            },
            style = YuyuType.facts,
            color = accent,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (pct != null) {
            Box(
                modifier = Modifier
                    .width(56.dp)
                    .height(6.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(colors.line),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth((pct / 100f).coerceIn(0f, 1f))
                        .height(6.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(accent),
                )
            }
        }
    }
}

private fun formatCompactTokens(tokens: Long): String {
    val sign = if (tokens < 0L) "-" else ""
    val absVal = kotlin.math.abs(tokens.toDouble())
    return when {
        absVal >= 1_000_000_000_000.0 -> String.format(Locale.US, "%s%.2fT", sign, absVal / 1_000_000_000_000.0)
        absVal >= 1_000_000_000.0 -> String.format(Locale.US, "%s%.2fB", sign, absVal / 1_000_000_000.0)
        absVal >= 1_000_000.0 -> String.format(Locale.US, "%s%.1fM", sign, absVal / 1_000_000.0)
        absVal >= 1_000.0 -> String.format(Locale.US, "%s%.1fK", sign, absVal / 1_000.0)
        else -> tokens.toString()
    }
}

// ============================================================================
// 5. HostLoadScreen：实时双折线图 + 详细硬件指标页
// ============================================================================

private enum class LoadTimeWindow(val label: String, val durationMs: Long) {
    FiveMin("5m", 5 * 60_000L),
    FifteenMin("15m", 15 * 60_000L),
    OneHour("1h", 60 * 60_000L),
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HostLoadScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    var window by remember { mutableStateOf(LoadTimeWindow.FiveMin) }

    DisposableEffect(host.id) {
        host.startWatchingLoad()
        onDispose { host.stopWatchingLoad() }
    }

    val live = hostUi.liveLoad
    val load = live?.load ?: hostUi.load

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Load"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = if (load != null) {
                {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(colors.successTint)
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(text = YuyuStrings.t("Live"), style = YuyuType.tag, color = colors.success)
                    }
                }
            } else null,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (load == null) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 28.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            if (hostUi.linkVisual == HostLinkVisual.Online) {
                                DotMatrix(size = 22.dp, color = colors.ink3)
                                Text(
                                    text = YuyuStrings.t("Waiting for live metrics…"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            } else {
                                YuyuIconView(icon = YuyuIcon.WifiOff, size = 28.dp, tint = colors.faint)
                                Text(
                                    text = YuyuStrings.tf("Opens once %@ is online.", hostUi.name),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
            } else {
                // 实时双折线图卡片（CPU 蓝线 + Memory 紫/压力色线）
                item {
                    val now = System.currentTimeMillis()
                    val filtered = remember(live?.readings, window) {
                        live?.readingsSince(now - window.durationMs).orEmpty()
                    }
                    val memLineColor = when (load.memory.level) {
                        LoadLevel.CRITICAL -> colors.dangerStrong
                        LoadLevel.WARN -> colors.limitWarn
                        LoadLevel.OK -> colors.violet
                    }

                    val powerSpec = buildHostPowerDisplaySpec(load.power)

                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            itemVerticalAlignment = Alignment.CenterVertically,
                        ) {
                            ChartLegendItem(
                                label = "CPU",
                                value = "${load.cpu.percent.roundToInt()}%",
                                color = colors.control,
                            )
                            ChartLegendItem(
                                label = YuyuStrings.t("Memory (RAM)"),
                                value = "${load.memory.percent.roundToInt()}%",
                                color = memLineColor,
                            )
                            if (powerSpec?.primaryKind != null) {
                                PowerHeaderBadge(spec = powerSpec)
                            }
                        }

                        Spacer(Modifier.height(10.dp))

                        YuyuSegmentedControl(
                            options = LoadTimeWindow.entries.map { it to YuyuStrings.t(it.label) },
                            selected = window,
                            onSelect = { window = it },
                            modifier = Modifier.fillMaxWidth(),
                        )

                        Spacer(Modifier.height(14.dp))

                        LiveLoadDualLineChart(
                            readings = filtered,
                            cpuColor = colors.control,
                            memoryColor = memLineColor,
                            gridColor = colors.line,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(168.dp),
                        )

                        Spacer(Modifier.height(6.dp))
                        val chartLocale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US
                        val fmt = remember(chartLocale) { SimpleDateFormat("HH:mm", chartLocale) }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            val startText = filtered.firstOrNull()?.receivedAtMillis?.let { fmt.format(Date(it)) } ?: "-${YuyuStrings.t(window.label)}"
                            Text(text = startText, style = YuyuType.tag, color = colors.faint)
                            Text(text = "50%", style = YuyuType.tag, color = colors.faint)
                            Text(text = YuyuStrings.t("Now (axis)"), style = YuyuType.tag, color = colors.faint)
                        }
                    }
                }

                // 详细硬件指标卡：CPU
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Cpu, size = 18.dp, tint = colors.ink2)
                            Text(text = "CPU", style = YuyuType.rowTitle, color = colors.ink, modifier = Modifier.weight(1f))
                            if (load.container) {
                                YuyuTag(text = YuyuStrings.t("Container quota"))
                            }
                            Text(
                                text = "${load.cpu.percent.roundToInt()}%",
                                style = YuyuType.navTitle,
                                color = colors.ink,
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        val coresStr = if (load.cpu.cores == load.cpu.cores.roundToInt().toDouble()) {
                            "${load.cpu.cores.roundToInt()}"
                        } else {
                            String.format(Locale.US, "%.1f", load.cpu.cores)
                        }
                        Text(
                            text = if (load.container) {
                                YuyuStrings.tf("%@ CPU quota · container limit", coresStr)
                            } else {
                                YuyuStrings.tf("%@ logical cores", coresStr)
                            },
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }

                // 详细硬件指标卡：Memory
                item {
                    val (stateText, stateColor, stateBg) = when (load.memory.state) {
                        HostLoad.MemoryState.PLENTY -> Triple(YuyuStrings.t("Plenty"), colors.success, colors.successTint)
                        HostLoad.MemoryState.TIGHT -> Triple(YuyuStrings.t("Tight"), colors.warning, colors.warningTint)
                        HostLoad.MemoryState.CRITICAL -> Triple(YuyuStrings.t("Critical"), colors.dangerStrong, colors.dangerTint)
                        HostLoad.MemoryState.UNKNOWN -> Triple(YuyuStrings.t("Normal"), colors.ink3, colors.subtle)
                    }
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Chip, size = 18.dp, tint = stateColor)
                            Text(
                                text = YuyuStrings.t("Memory (RAM)"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuTag(text = stateText, color = stateColor, background = stateBg)
                            Text(
                                text = "${load.memory.percent.roundToInt()}%",
                                style = YuyuType.navTitle,
                                color = colors.ink,
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = "${formatByteSize(load.memory.used)} / ${formatByteSize(load.memory.total)}",
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }

                // 详细硬件指标卡：Disk & Disk I/O
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val diskColor = when (load.disk?.level) {
                            LoadLevel.CRITICAL -> colors.dangerStrong
                            LoadLevel.WARN -> colors.limitWarn
                            else -> colors.ok
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.HardDrive, size = 18.dp, tint = diskColor)
                            Text(
                                text = load.disk?.name ?: YuyuStrings.t("Disk"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = load.disk?.let { YuyuStrings.tf("%@ free", formatByteSize(it.free)) } ?: "—",
                                style = YuyuType.rowTitle,
                                color = diskColor,
                            )
                        }
                        if (load.disk != null) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                text = YuyuStrings.tf(
                                    "%@ used of %@",
                                    formatByteSize(load.disk!!.total - load.disk!!.free),
                                    formatByteSize(load.disk!!.total),
                                ),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        if (load.io != null) {
                            Spacer(Modifier.height(10.dp))
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            Spacer(Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "${YuyuStrings.t("Read")}: ${formatRate(load.io!!.readPerSecond)}",
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                                Text(
                                    text = "${YuyuStrings.t("Write")}: ${formatRate(load.io!!.writePerSecond)}",
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            }
                        }
                    }
                }

                // 详细硬件指标卡：Network
                if (load.network != null) {
                    item {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Network, size = 18.dp, tint = colors.ink2)
                                Text(
                                    text = YuyuStrings.t("Network"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Spacer(Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "↓ ${YuyuStrings.t("Download")}: ${formatRate(load.network!!.receivePerSecond)}",
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                                Text(
                                    text = "↑ ${YuyuStrings.t("Upload")}: ${formatRate(load.network!!.sendPerSecond)}",
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            }
                        }
                    }
                }

                // Detailed hardware metric card: Power (omitted completely when power is absent).
                load.power?.let { power ->
                    val powerSpec = buildHostPowerDisplaySpec(power)
                    if (powerSpec != null && (powerSpec.primaryKind != null || load.battery == null)) {
                        item {
                            PowerDetailCard(
                                power = power,
                                hasBatteryCard = load.battery != null,
                            )
                        }
                    }
                }

                // Detailed hardware metric card: Battery (includes battery charge/discharge watts when present).
                load.battery?.let { bat ->
                    val batteryPowerDetail = buildHostPowerDisplaySpec(load.power)?.batteryPowerDetail
                    item {
                        YuyuCard(modifier = Modifier.fillMaxWidth()) {
                            Text(text = YuyuStrings.t("Battery"), style = YuyuType.rowTitle, color = colors.ink)
                            Spacer(Modifier.height(8.dp))
                            BatteryStatusBar(battery = bat, power = load.power)
                            if (batteryPowerDetail != null) {
                                Spacer(Modifier.height(8.dp))
                                BatteryPowerDetailRow(detailText = batteryPowerDetail)
                            }
                        }
                    }
                }

                // 隐私脚注
                item {
                    Text(
                        text = YuyuStrings.tf(
                            "Only these totals are read while you look. They travel end-to-end encrypted between %@ and your device; nothing is stored.",
                            hostUi.name,
                        ),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun ChartLegendItem(label: String, value: String, color: Color) {
    val colors = Palette.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(
            modifier = Modifier
                .size(width = 12.dp, height = 3.5.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(color),
        )
        Text(text = label, style = YuyuType.facts, color = colors.ink3)
        Text(text = value, style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold), color = colors.ink)
    }
}

/** 自定义 Compose Canvas 实时双折线图（CPU 蓝线 + Memory 橙/告警色线 + 网格线 + 渐变面积）。 */
@Composable
private fun LiveLoadDualLineChart(
    readings: List<LiveLoad.Reading>,
    cpuColor: Color,
    memoryColor: Color,
    gridColor: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        val padTop = 8.dp.toPx()
        val padBottom = 6.dp.toPx()
        val plotH = (h - padTop - padBottom).coerceAtLeast(1f)

        // 绘制 0% / 25% / 50% / 75% / 100% 水平网格线
        val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)
        for (i in 0..4) {
            val y = padTop + plotH * (i / 4f)
            drawLine(
                color = gridColor,
                start = Offset(0f, y),
                end = Offset(w, y),
                strokeWidth = 1f,
                pathEffect = if (i == 0 || i == 4) null else dash,
            )
        }

        if (readings.isEmpty()) return@Canvas

        fun drawSeries(values: List<Double>, strokeColor: Color, fillAlpha: Float) {
            if (values.size == 1) {
                val y = padTop + plotH * (1f - (values[0] / 100.0).toFloat().coerceIn(0f, 1f))
                drawLine(strokeColor, Offset(0f, y), Offset(w, y), strokeWidth = 2.dp.toPx())
                drawCircle(strokeColor, radius = 4.dp.toPx(), center = Offset(w - 4.dp.toPx(), y))
                return
            }
            val linePath = Path()
            val fillPath = Path()
            val stepX = w / (values.size - 1).coerceAtLeast(1)
            var lastX = 0f
            var lastY = padTop + plotH
            values.forEachIndexed { idx, v ->
                val x = idx * stepX
                val clamped = (v / 100.0).toFloat().coerceIn(0f, 1f)
                val y = padTop + plotH * (1f - clamped)
                if (idx == 0) {
                    linePath.moveTo(x, y)
                    fillPath.moveTo(x, padTop + plotH)
                    fillPath.lineTo(x, y)
                } else {
                    linePath.lineTo(x, y)
                    fillPath.lineTo(x, y)
                }
                lastX = x
                lastY = y
            }
            fillPath.lineTo(lastX, padTop + plotH)
            fillPath.close()

            drawPath(
                path = fillPath,
                brush = Brush.verticalGradient(
                    colors = listOf(strokeColor.copy(alpha = fillAlpha), Color.Transparent),
                    startY = padTop,
                    endY = padTop + plotH,
                ),
            )
            drawPath(
                path = linePath,
                color = strokeColor,
                style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
            drawCircle(color = strokeColor, radius = 3.8.dp.toPx(), center = Offset(lastX, lastY))
        }

        drawSeries(readings.map { it.memory }, memoryColor, 0.14f)
        drawSeries(readings.map { it.cpu }, cpuColor, 0.16f)
    }
}

// ============================================================================
// 6. HostProjectsScreen：主机项目列表 + 实时路径补全文件夹浏览添加 Sheet
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HostProjectsScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val online = hostUi.linkVisual == HostLinkVisual.Online

    var query by remember { mutableStateOf("") }
    var showAddSheet by remember { mutableStateOf(false) }
    var editingIconProject by remember { mutableStateOf<Project?>(null) }

    val filtered = remember(hostUi.projects, query) {
        val q = query.trim().lowercase(Locale.ROOT)
        hostUi.projects
            .filter { p -> q.isEmpty() || p.name.lowercase(Locale.ROOT).contains(q) || p.path.lowercase(Locale.ROOT).contains(q) }
            .sortedWith(compareBy<Project> { it.missing }.thenByDescending { it.lastOpenedAt })
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Projects"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Plus,
                    enabled = online,
                    onClick = { showAddSheet = true },
                    contentDescription = YuyuStrings.t("Add project"),
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item {
                HostTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = YuyuStrings.t("Filter projects…"),
                )
            }

            if (filtered.isEmpty()) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 20.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Folder, size = 28.dp, tint = colors.faint)
                            Text(
                                text = YuyuStrings.t("No projects found"),
                                style = YuyuType.rowTitle,
                                color = colors.ink2,
                            )
                            if (online) {
                                YuyuButton(
                                    text = YuyuStrings.t("Open a project…"),
                                    icon = YuyuIcon.FolderAdd,
                                    onClick = { showAddSheet = true },
                                )
                            }
                        }
                    }
                }
            } else {
                val uniqueFiltered = LazyListKeyUtils.deduplicateByKey(filtered) { it.path }
                items(uniqueFiltered, key = { "host_proj_${host.id}_${it.path}" }) { project ->
                    val sessionCount = hostUi.activeUserSessions.count { it.projectPath == project.path && !it.scratch }
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onNavigate(AppRoute.Project(host.id, project.path)) },
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(38.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(if (project.missing) colors.dangerTint else colors.subtle)
                                    .then(
                                        if (online && !project.missing) {
                                            Modifier.clickable { editingIconProject = project }
                                        } else {
                                            Modifier
                                        },
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (project.missing) {
                                    YuyuIconView(
                                        icon = YuyuIcon.Alert,
                                        size = 19.dp,
                                        tint = colors.dangerStrong,
                                    )
                                } else {
                                    ProjectIconMark(
                                        icon = project.icon,
                                        size = 19.dp,
                                        imageSize = 26.dp,
                                        defaultTint = colors.folder,
                                        iconDefaultTint = colors.iconInk,
                                        isRepository = project.isRepository,
                                    )
                                }
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = project.name,
                                        style = YuyuType.rowTitle,
                                        color = if (project.missing) colors.ink3 else colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (project.missing) {
                                        YuyuTag(
                                            text = YuyuStrings.t("Missing"),
                                            color = colors.dangerStrong,
                                            background = colors.dangerTint,
                                        )
                                    }
                                }
                                Text(
                                    text = project.path,
                                    style = YuyuType.code.copy(fontSize = 11.5.sp),
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val openedText = formatRelativeMs(project.lastOpenedAt)
                                Text(
                                    text = listOfNotNull(
                                        YuyuStrings.tf("%lld sessions", sessionCount),
                                        openedText.takeIf { it.isNotBlank() },
                                    ).joinToString(" · "),
                                    style = YuyuType.tag,
                                    color = colors.faint,
                                )
                            }
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                        }
                    }
                }
            }
        }
    }

    if (showAddSheet) {
        ModalBottomSheet(
            onDismissRequest = { showAddSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            AddProjectPathBrowserSheet(
                host = host,
                onAdded = { added ->
                    showAddSheet = false
                    app.showToast(YuyuStrings.tf("Added %@", added.name))
                    onNavigate(AppRoute.Project(host.id, added.path))
                },
                onClose = { showAddSheet = false },
            )
        }
    }

    editingIconProject?.let { target ->
        val liveProject = hostUi.projects.firstOrNull { it.path == target.path } ?: target
        ProjectIconPickerSheet(
            project = liveProject,
            online = online,
            onDismiss = { editingIconProject = null },
            onSave = { nextIcon -> host.updateProjectIcon(liveProject.path, nextIcon) },
            onSaved = { nextIcon ->
                editingIconProject = null
                app.showToast(
                    if (nextIcon == null) {
                        YuyuStrings.t("Project icon reset")
                    } else {
                        YuyuStrings.t("Project icon updated")
                    },
                )
            },
        )
    }
}

/** 基于 `host.client.completePath(...)` 的实时文件夹补全浏览器 Sheet。 */
@Composable
private fun AddProjectPathBrowserSheet(
    host: HostModel,
    onAdded: (Project) -> Unit,
    onClose: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var typed by remember { mutableStateOf("~/") }
    var completion by remember { mutableStateOf<PathCompletion?>(null) }
    var loading by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var errorText by remember { mutableStateOf<String?>(null) }

    // 随输入实时防抖调用主机路径补全
    LaunchedEffect(typed) {
        delay(180)
        loading = true
        runCatchingActive { host.client.completePath(typed.ifBlank { "~/" }) }
            .onSuccess {
                completion = it
                errorText = null
            }
            .onFailure { errorText = it.message }
        loading = false
    }

    val folders = remember(completion) {
        completion?.entries?.filter { it.kind == "folder" }.orEmpty()
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .imePadding()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = YuyuStrings.t("Add a project"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = YuyuStrings.t("Cancel"),
                style = YuyuType.buttonSmall,
                color = colors.ink2,
                modifier = Modifier
                    .clickable(onClick = onClose)
                    .padding(6.dp),
            )
        }

        HostTextField(
            value = typed,
            onValueChange = { typed = it },
            placeholder = "/Users/you/Projects/my-app",
            mono = true,
            enabled = !adding,
        )

        // 当前所在目录与返回上一级快捷条
        val currentFolder = completion?.folder
        if (!currentFolder.isNullOrBlank()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.FolderOpen, size = 15.dp, tint = colors.folder)
                Text(
                    text = currentFolder,
                    style = YuyuType.code.copy(fontSize = 12.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                val parent = currentFolder.trimEnd('/', '\\').substringBeforeLast('/', "")
                if (parent.isNotEmpty() && parent != currentFolder) {
                    Text(
                        text = YuyuStrings.t("Up (folder)"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.primaryInk,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(colors.primaryBg)
                            .clickable { typed = "$parent/" }
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            }
        }

        if (!errorText.isNullOrBlank()) {
            HostBanner(text = errorText!!, tone = "danger")
        }

        // 实时文件夹补全列表
        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .height(230.dp)
                .sheetProtectedBody(),
            padding = PaddingValues(0.dp),
        ) {
            if (loading && folders.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    DotMatrix(size = 20.dp, color = colors.ink3)
                }
            } else if (folders.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = YuyuStrings.t("No matching folders"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            } else {
                LazyColumn(modifier = Modifier.fillMaxSize()) {
                    items(folders, key = { it.name }) { entry ->
                        val base = (completion?.folder ?: typed).trimEnd('/', '\\')
                        val nextPath = if (base.isEmpty()) "/${entry.name}/" else "$base/${entry.name}/"
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { typed = nextPath }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Folder, size = 17.dp, tint = colors.folder)
                            Text(
                                text = entry.name,
                                style = YuyuType.body,
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (entry.repo == true) {
                                YuyuTag(
                                    text = "Git",
                                    color = colors.success,
                                    background = colors.successTint,
                                )
                            }
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                        }
                        HostCardDivider()
                    }
                }
            }
        }

        YuyuButton(
            text = if (adding) YuyuStrings.t("Adding…") else YuyuStrings.t("Add this folder"),
            icon = YuyuIcon.FolderAdd,
            enabled = !adding && typed.trim().isNotEmpty(),
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                adding = true
                errorText = null
                val targetPath = typed.trim().trimEnd('/').ifEmpty { "/" }
                scope.launch {
                    runCatching {
                        val added = host.client.addProject(targetPath)
                        host.refreshAll()
                        added
                    }.onSuccess { onAdded(it) }
                        .onFailure {
                            errorText = it.message ?: YuyuStrings.t("Could not add folder")
                            adding = false
                        }
                }
            },
        )
        Spacer(Modifier.height(6.dp))
    }
}

// ============================================================================
// 7. ProjectDetailScreen：项目详情（活跃会话、Files/Changes/Archived 入口 + Worktree 设置卡）
// ============================================================================

@Composable
fun ProjectDetailScreen(
    app: AppModel,
    host: HostModel,
    projectPath: String,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val screenActive = remember { AtomicBoolean(true) }
    DisposableEffect(Unit) {
        onDispose { screenActive.set(false) }
    }
    val online = hostUi.linkVisual == HostLinkVisual.Online

    val project = remember(hostUi.projects, projectPath) {
        hostUi.projects.firstOrNull { it.path == projectPath }
            ?: Project(path = projectPath, name = projectPath.trimEnd('/', '\\').substringAfterLast('/'))
    }
    val projectSessions = remember(hostUi.sessions, projectPath) {
        hostUi.activeUserSessions
            .filter { it.projectPath == projectPath && !it.scratch }
            .sortedByDescending { it.updatedAt }
    }
    val archivedCount = remember(hostUi.sessions, projectPath) {
        hostUi.archivedSessions.count { it.projectPath == projectPath && !it.scratch }
    }
    val anchorSession = projectSessions.firstOrNull()

    // Git 分支状态
    var gitBranch by remember(projectPath) { mutableStateOf<String?>(null) }

    // Worktree 设置编辑状态
    var wtLoaded by remember(projectPath) { mutableStateOf(false) }
    var wtTemplate by remember(projectPath) { mutableStateOf(ProjectWorktreeSettings.DEFAULT_TEMPLATE) }
    var wtCopyLines by remember(projectPath) { mutableStateOf("") }
    var wtSetup by remember(projectPath) { mutableStateOf("") }
    var wtWaitForSetup by remember(projectPath) { mutableStateOf(false) }
    var wtSaving by remember { mutableStateOf(false) }
    var wtError by remember { mutableStateOf<String?>(null) }
    var confirmRemoveProject by remember { mutableStateOf(false) }
    var showIconPicker by remember { mutableStateOf(false) }

    LaunchedEffect(host.id, projectPath, online) {
        if (!online) return@LaunchedEffect
        runCatching { host.client.gitStatus(projectPath) }.onSuccess { st ->
            gitBranch = st.head.branch
        }
        runCatching { host.client.worktreeSettings(projectPath) }.onSuccess { settings ->
            wtTemplate = settings.branchTemplate
            wtCopyLines = settings.copy.joinToString("\n")
            wtSetup = settings.setup.orEmpty()
            wtWaitForSetup = settings.waitForSetup
            wtLoaded = true
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = project.name,
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.NewSession,
                    enabled = online && !project.missing,
                    onClick = {
                        onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = host.id, projectPath = projectPath)))
                    },
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 12.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // 项目概览卡 + 快捷入口（New session / Files / Changes / Archived）
            item {
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.subtle)
                                .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                                .clickable(enabled = online && !project.missing) {
                                    showIconPicker = true
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            ProjectIconMark(
                                icon = project.icon,
                                size = 22.dp,
                                imageSize = 30.dp,
                                defaultTint = colors.folder,
                                iconDefaultTint = colors.iconInk,
                                isRepository = project.isRepository,
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(text = project.name, style = YuyuType.navTitle, color = colors.ink)
                            Text(
                                text = project.path,
                                style = YuyuType.code.copy(fontSize = 11.5.sp),
                                color = colors.ink3,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (!gitBranch.isNullOrBlank()) {
                                Spacer(Modifier.height(3.dp))
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Branch, size = 13.dp, tint = colors.ink3)
                                    Text(text = gitBranch!!, style = YuyuType.facts, color = colors.ink2)
                                }
                            }
                        }
                        if (online && !project.missing) {
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(colors.subtle)
                                    .clickable { showIconPicker = true }
                                    .padding(horizontal = 9.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Paint, size = 13.dp, tint = colors.ink2)
                                Text(
                                    text = YuyuStrings.t("Customize icon"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink2,
                                )
                            }
                        }
                    }

                    Spacer(Modifier.height(14.dp))
                    YuyuButton(
                        text = YuyuStrings.t("New session in this project"),
                        icon = YuyuIcon.NewSession,
                        enabled = online && !project.missing,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = host.id, projectPath = projectPath)))
                        },
                    )
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuButton(
                            text = YuyuStrings.t("Files"),
                            icon = YuyuIcon.Folder,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = online,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                if (anchorSession != null) {
                                    onNavigate(
                                        AppRoute.SessionPanel(
                                            SessionRef(host.id, anchorSession.id),
                                            SessionPanelKind.Files,
                                        ),
                                    )
                                } else {
                                    onNavigate(
                                        AppRoute.ProjectPanel(
                                            hostId = host.id,
                                            projectPath = projectPath,
                                            kind = SessionPanelKind.Files,
                                        ),
                                    )
                                }
                            },
                        )
                        YuyuButton(
                            text = YuyuStrings.t("Changes"),
                            icon = YuyuIcon.GitCompare,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = online,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                if (anchorSession != null) {
                                    onNavigate(
                                        AppRoute.SessionPanel(
                                            SessionRef(host.id, anchorSession.id),
                                            SessionPanelKind.Changes,
                                        ),
                                    )
                                } else {
                                    onNavigate(
                                        AppRoute.ProjectPanel(
                                            hostId = host.id,
                                            projectPath = projectPath,
                                            kind = SessionPanelKind.Changes,
                                        ),
                                    )
                                }
                            },
                        )
                        YuyuButton(
                            text = "${YuyuStrings.t("Archived")} ($archivedCount)",
                            icon = YuyuIcon.Archive,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            modifier = Modifier.weight(1f),
                            onClick = { onNavigate(AppRoute.ArchivedSessions(host.id, projectPath)) },
                        )
                    }
                }
            }

            // 该项目活跃会话列表
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Active sessions"), count = projectSessions.size)
            }
            if (projectSessions.isEmpty()) {
                item {
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("No active sessions in this project yet."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            } else {
                item {
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        padding = PaddingValues(0.dp),
                    ) {
                        projectSessions.forEachIndexed { idx, s ->
                            if (idx > 0) HostCardDivider()
                            HostSessionRow(
                                session = s,
                                projectName = project.name,
                                projectIcon = project.icon,
                                onClick = { onNavigate(AppRoute.Session(SessionRef(host.id, s.id))) },
                            )
                        }
                    }
                }
            }

            // 可编辑保存的 Worktree 设置卡片
            item {
                YuyuSectionHeader(title = YuyuStrings.t("Worktree settings"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = YuyuStrings.t("Branch template"),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                            )
                            HostTextField(
                                value = wtTemplate,
                                onValueChange = { wtTemplate = it },
                                placeholder = ProjectWorktreeSettings.DEFAULT_TEMPLATE,
                                mono = true,
                                enabled = online && !wtSaving,
                            )
                            val previewBranch = remember(wtTemplate) {
                                BranchName.named("fix-login", wtTemplate) ?: ProjectWorktreeSettings.DEFAULT_TEMPLATE
                            }
                            Text(
                                text = "${YuyuStrings.t("Preview")}: $previewBranch",
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = YuyuStrings.t("Copy files into new worktree (one per line)"),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                            )
                            HostTextField(
                                value = wtCopyLines,
                                onValueChange = { wtCopyLines = it },
                                placeholder = ".env.local\nconfig/secrets.json",
                                mono = true,
                                singleLine = false,
                                minLines = 2,
                                maxLines = 5,
                                enabled = online && !wtSaving,
                            )
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = YuyuStrings.t("Setup command"),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                            )
                            HostTextField(
                                value = wtSetup,
                                onValueChange = { wtSetup = it },
                                placeholder = "pnpm install",
                                mono = true,
                                singleLine = false,
                                minLines = 1,
                                maxLines = 3,
                                enabled = online && !wtSaving,
                            )
                        }

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .kettuSwitchRow(
                                    checked = wtWaitForSetup,
                                    enabled = online && !wtSaving,
                                    onCheckedChange = { wtWaitForSetup = it },
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = YuyuStrings.t("Wait for setup before first message"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.t("Hold the first turn until files are copied and setup finishes."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            YuyuSwitch(
                                checked = wtWaitForSetup,
                                onCheckedChange = { wtWaitForSetup = it },
                                enabled = online && !wtSaving,
                                decorative = true,
                            )
                        }

                        if (!wtError.isNullOrBlank()) {
                            HostBanner(text = wtError!!, tone = "danger")
                        }

                        YuyuButton(
                            text = if (wtSaving) YuyuStrings.t("Saving…") else YuyuStrings.t("Save worktree settings"),
                            icon = YuyuIcon.Save,
                            enabled = online && !wtSaving,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                wtSaving = true
                                wtError = null
                                val payload = ProjectWorktreeSettings(
                                    branchTemplate = wtTemplate.trim().ifEmpty { ProjectWorktreeSettings.DEFAULT_TEMPLATE },
                                    copy = wtCopyLines.lines().map { it.trim() }.filter { it.isNotEmpty() },
                                    setup = wtSetup.trim().takeIf { it.isNotEmpty() },
                                    waitForSetup = wtWaitForSetup,
                                )
                                scope.launch {
                                    runCatching { host.client.setWorktreeSettings(projectPath, payload) }
                                        .onSuccess {
                                            app.showToast(YuyuStrings.t("Worktree settings saved"))
                                        }
                                        .onFailure {
                                            wtError = it.message ?: YuyuStrings.t("Could not save settings")
                                        }
                                    wtSaving = false
                                }
                            },
                        )
                        if (!wtLoaded && online) {
                            Text(
                                text = YuyuStrings.t("Syncing current settings from computer…"),
                                style = YuyuType.tag,
                                color = colors.faint,
                            )
                        }
                    }
                }
            }

            // 移除项目（仅从列表移除，不删除磁盘文件）
            item {
                YuyuCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    padding = PaddingValues(0.dp),
                ) {
                    HostNavRow(
                        title = YuyuStrings.t("Remove project from Kettu"),
                        subtitle = YuyuStrings.t("Files on disk are not deleted."),
                        icon = YuyuIcon.Trash,
                        iconTint = colors.dangerStrong,
                        titleColor = colors.dangerStrong,
                        enabled = online,
                        showChevron = false,
                        onClick = { confirmRemoveProject = true },
                    )
                }
            }
        }
    }

    if (confirmRemoveProject) {
        AlertDialog(
            onDismissRequest = { confirmRemoveProject = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Remove %@?", project.name), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    YuyuStrings.t("This removes the project from Kettu's list. Your folder and files stay untouched."),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val originPlace = app.currentNavigationPlace()
                        confirmRemoveProject = false
                        app.launchPersistentAction {
                            host.removeProject(projectPath)
                                .onSuccess {
                                    if (shouldApplyDeferredNavigation(originPlace, app.currentNavigationPlace(), screenActive.get())) {
                                        onBack()
                                    }
                                }
                                .onFailure {
                                    app.showToast(it.message ?: YuyuStrings.t("Could not remove project"))
                                }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Remove"), color = colors.dangerStrong, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemoveProject = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    if (showIconPicker) {
        ProjectIconPickerSheet(
            project = project,
            online = online,
            onDismiss = { showIconPicker = false },
            onSave = { nextIcon -> host.updateProjectIcon(project.path, nextIcon) },
            onSaved = { nextIcon ->
                showIconPicker = false
                app.showToast(
                    if (nextIcon == null) {
                        YuyuStrings.t("Project icon reset")
                    } else {
                        YuyuStrings.t("Project icon updated")
                    },
                )
            },
        )
    }
}

// ============================================================================
// 8. HostSessionsScreen 与 ArchivedSessionsScreen：主机全量会话与已归档会话
// ============================================================================

@Composable
fun HostSessionsScreen(
    app: AppModel,
    host: HostModel,
    filter: String = "all",
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    var pinSheetRequest by remember { mutableStateOf<PinSheetRequest?>(null) }

    var currentFilter by remember(filter) {
        mutableStateOf(
            when (filter.lowercase(Locale.ROOT)) {
                "running", "waiting" -> filter.lowercase(Locale.ROOT)
                else -> "all"
            },
        )
    }

    val filtered = remember(hostUi.sessions, currentFilter) {
        val visible = hostUi.visibleSessions
        val list = when (currentFilter) {
            "running" -> visible.filter { it.work == SessionWork.Running }
            "waiting" -> visible.filter { it.permissionCount > 0 }
            else -> visible
        }
        list.sortedWith(
            compareByDescending<SessionSummary> { it.isPinned }
                .thenByDescending { it.pinnedAt ?: 0.0 }
                .thenByDescending { it.updatedAt },
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Sessions"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.NewSession,
                    enabled = hostUi.linkVisual == HostLinkVisual.Online,
                    onClick = { onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = host.id))) },
                )
            },
        )

        YuyuSegmentedControl(
            options = listOf(
                "all" to YuyuStrings.t("All"),
                "running" to YuyuStrings.t("Running"),
                "waiting" to YuyuStrings.t("Needs you"),
            ),
            selected = currentFilter,
            onSelect = { currentFilter = it },
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
        )

        if (filtered.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    YuyuIconView(icon = YuyuIcon.Sessions, size = 32.dp, tint = colors.faint)
                    Text(
                        text = YuyuStrings.t("No matching sessions"),
                        style = YuyuType.body,
                        color = colors.ink3,
                    )
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val uniqueSessions = LazyListKeyUtils.deduplicateByKey(filtered) { it.id }
                items(uniqueSessions, key = { "host_sess_${host.id}_${it.id}" }) { session ->
                    val matchedProject = if (session.scratch) {
                        null
                    } else {
                        hostUi.projects.firstOrNull { it.path == session.projectPath }
                    }
                    val canPin = session.parentId == null && !session.isBotWork && !session.isBotMain
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        padding = PaddingValues(0.dp),
                    ) {
                        HostSessionRow(
                            session = session,
                            projectName = matchedProject?.name,
                            projectIcon = matchedProject?.icon,
                            onClick = { onNavigate(AppRoute.Session(SessionRef(host.id, session.id))) },
                            onTogglePin = if (canPin) {
                                {
                                    val showComputerPlace = app.state.value.showsComputerPinPlace()
                                    val spec = buildPinMenuSpec(
                                        kind = if (session.scratch) PinTargetKind.SCRATCH_SESSION else PinTargetKind.SESSION,
                                        isPinned = session.isPinned,
                                        rawScope = session.pinScope,
                                        showComputerPlace = showComputerPlace,
                                        hostSupportsSidebarPins = hostUi.supportsSidebarPins,
                                    )
                                    val placesSpec = when (spec) {
                                        is PinMenuSpec.Places -> spec
                                        is PinMenuSpec.PlainToggle -> PinMenuSpec.Places(
                                            options = listOf(PinPlaceOption(spec.targetPlace, selected = spec.isPinned, enabled = true)),
                                            showUnpin = spec.isPinned,
                                            currentPlace = if (spec.isPinned) spec.targetPlace else null,
                                        )
                                    }
                                    pinSheetRequest = PinSheetRequest(
                                        title = session.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Untitled session"),
                                        hostName = hostUi.name,
                                        spec = placesSpec,
                                        onPickPlace = { place ->
                                            PinActionRunner.pinSession(
                                                app = app,
                                                host = host,
                                                sessionId = session.id,
                                                place = place,
                                                showComputerPlace = showComputerPlace,
                                                alwaysShowToast = true,
                                            )
                                        },
                                        onUnpin = {
                                            PinActionRunner.pinSession(
                                                app = app,
                                                host = host,
                                                sessionId = session.id,
                                                place = null,
                                                showComputerPlace = showComputerPlace,
                                                alwaysShowToast = true,
                                            )
                                        },
                                    )
                                }
                            } else {
                                null
                            },
                            onArchive = { host.archiveSession(session.id) },
                        )
                    }
                }
            }
        }
    }

    pinSheetRequest?.let { request ->
        PinPlacesBottomSheet(
            request = request,
            onDismiss = { pinSheetRequest = null },
        )
    }
}

@Composable
private fun HostSessionRow(
    session: SessionSummary,
    projectName: String? = null,
    projectIcon: ProjectIcon? = null,
    onClick: () -> Unit,
    onTogglePin: (() -> Unit)? = null,
    onArchive: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        AgentMark(agentId = session.agentId, size = 24.dp)
        Column(modifier = Modifier.weight(1f)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (session.isPinned) {
                    YuyuIconView(icon = YuyuIcon.Pin, size = 13.dp, tint = colors.control)
                }
                Text(
                    text = session.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Untitled session"),
                    style = YuyuType.rowTitle.copy(
                        fontWeight = if (session.isUnread) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            val resolvedProjectName = if (session.scratch) {
                YuyuStrings.t("No project")
            } else {
                projectName?.takeIf { it.isNotBlank() } ?: session.projectPath.substringAfterLast('/')
            }
            val meta = buildList {
                add(resolvedProjectName)
                session.branch?.takeIf { it.isNotBlank() }?.let { add(it) }
                formatRelativeMs(session.updatedAt).takeIf { it.isNotBlank() }?.let { add(it) }
            }.joinToString(" · ")
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (!session.scratch) {
                    ProjectIconMark(
                        icon = projectIcon,
                        size = 12.dp,
                        defaultTint = colors.ink3,
                        iconDefaultTint = colors.ink3,
                    )
                }
                Text(
                    text = meta,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (session.permissionCount > 0) {
            AttentionCountBadge(count = session.permissionCount)
        } else if (session.work == SessionWork.Running) {
            DotMatrix(size = 13.dp, color = colors.fox)
        } else if (session.waitsForTasks) {
            BackgroundTasksMark(session = session, size = 13.dp)
        }
        if (onTogglePin != null) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onTogglePin),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Pin,
                    size = 15.dp,
                    tint = if (session.isPinned) colors.control else colors.ink3,
                )
            }
        }
        if (onArchive != null) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onArchive),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Archive, size = 15.dp, tint = colors.ink3)
            }
        }
    }
}

/** 已归档会话列表页（支持查看、恢复 Unarchive 与二次确认永久删除）。 */
@Composable
fun ArchivedSessionsScreen(
    app: AppModel,
    host: HostModel,
    projectPath: String? = null,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recomposeGuard = langVersion
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    var deletingTarget by remember { mutableStateOf<SessionSummary?>(null) }

    val archived = remember(hostUi.sessions, projectPath) {
        hostUi.archivedSessions
            .filter { projectPath == null || (!it.scratch && it.projectPath == projectPath) }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("Archived sessions"),
            subtitle = projectPath?.substringAfterLast('/') ?: hostUi.name,
            subtitlePlatform = if (projectPath == null) hostUi.platform else null,
            onBack = onBack,
        )

        if (archived.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    YuyuIconView(icon = YuyuIcon.Archive, size = 32.dp, tint = colors.faint)
                    Text(
                        text = YuyuStrings.t("No archived sessions"),
                        style = YuyuType.body,
                        color = colors.ink3,
                    )
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val uniqueArchived = LazyListKeyUtils.deduplicateByKey(archived) { it.id }
                items(uniqueArchived, key = { "host_arch_${host.id}_${it.id}" }) { s ->
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onNavigate(AppRoute.Session(SessionRef(host.id, s.id))) },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            AgentMark(agentId = s.agentId, size = 24.dp)
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = s.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Untitled session"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    // D9: Show a compact Bot badge on archived bot_work sessions.
                                    s.bot?.let { botRef ->
                                        BotWorkAttributionChip(
                                            ref = botRef,
                                            sourceBadgeLabel = resolveBotSessionSourceLabel(botRef, hostUi.botRequests),
                                        )
                                    }
                                }
                                val matchedProject = if (s.scratch) {
                                    null
                                } else {
                                    hostUi.projects.firstOrNull { it.path == s.projectPath }
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    if (!s.scratch) {
                                        ProjectIconMark(
                                            icon = matchedProject?.icon,
                                            size = 12.dp,
                                            defaultTint = colors.ink3,
                                            iconDefaultTint = colors.ink3,
                                            isRepository = matchedProject?.isRepository == true,
                                        )
                                    }
                                    Text(
                                        text = listOfNotNull(
                                            if (s.scratch) {
                                                YuyuStrings.t("No project")
                                            } else {
                                                matchedProject?.name?.takeIf { it.isNotBlank() }
                                                    ?: s.projectPath.substringAfterLast('/')
                                            },
                                            formatRelativeMs(s.archivedAt ?: s.updatedAt).takeIf { it.isNotBlank() },
                                        ).joinToString(" · "),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuButton(
                                text = YuyuStrings.t("Unarchive"),
                                icon = YuyuIcon.Undo,
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                modifier = Modifier.weight(1f),
                                onClick = {
                                    host.unarchiveSession(s.id)
                                    app.showToast(YuyuStrings.t("Session restored"))
                                },
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Delete"),
                                icon = YuyuIcon.Trash,
                                style = YuyuButtonStyle.Danger,
                                compact = true,
                                modifier = Modifier.weight(1f),
                                onClick = { deletingTarget = s },
                            )
                        }
                    }
                }
            }
        }
    }

    deletingTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingTarget = null },
            containerColor = colors.card,
            title = {
                Text(
                    text = YuyuStrings.t("Delete session permanently?"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                Text(
                    text = YuyuStrings.tf(
                        "“%@” and its conversation are deleted on %@.",
                        target.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Untitled session"),
                        hostUi.name,
                    ),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        host.deleteSession(target.id)
                        app.showToast(YuyuStrings.t("Session deleted"))
                        deletingTarget = null
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingTarget = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

internal fun hostDashboardOfflineBannerText(
    hostUi: HostUiState,
    isTablet: Boolean,
    nowMs: Long = System.currentTimeMillis(),
): String {
    val notice = directOnlyHostPageHint(hostUi, isTablet = isTablet, nowMs = nowMs)
        ?: hostUi.displayNotice()
    val savedNote = YuyuStrings.tf(
        "You can still read saved sessions. Management actions wait until %@ is back.",
        hostUi.name,
    )
    return if (!notice.isNullOrBlank()) "$notice\n$savedNote" else savedNote
}
