package com.anzhiyu.yuyucode.android.ui.main
import com.anzhiyu.yuyucode.android.ui.common.HeldBackLinkDialog
import com.anzhiyu.yuyucode.android.ui.common.ProvideThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.rememberTopSafeInsetDp
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.activity.BackEventCompat
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppPhase
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.AppTeams
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YouSubPage
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeBackgroundLayer
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackgroundRegion
import com.anzhiyu.yuyucode.android.ui.board.BoardPanelScreen
import com.anzhiyu.yuyucode.android.ui.board.ModelRequestsPanelScreen
import com.anzhiyu.yuyucode.android.ui.board.SubSessionsPanelScreen
import com.anzhiyu.yuyucode.android.ui.bots.BotPanelScreen
import com.anzhiyu.yuyucode.android.ui.changes.ChangesPanelScreen
import com.anzhiyu.yuyucode.android.ui.common.AccountAvatar
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.ApkInstallDialogHost
import com.anzhiyu.yuyucode.android.ui.common.AppUpdateDialogHost
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuToastBar
import com.anzhiyu.yuyucode.android.ui.common.LocalArtifactHosts
import com.anzhiyu.yuyucode.android.ui.common.resolveToastTimeoutMillis
import com.anzhiyu.yuyucode.android.ui.common.LocalDustCoordinator
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarScrollReporter
import com.anzhiyu.yuyucode.android.ui.common.LocalUsageTopBarRefreshState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PHONE_TOP_BAR_HEIGHT_DP
import com.anzhiyu.yuyucode.android.ui.common.RowDustHostOverlay
import com.anzhiyu.yuyucode.android.ui.common.TopBarRefreshActionState
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.yuyuShadow
import com.anzhiyu.yuyucode.android.ui.common.rememberDustCoordinator
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.files.FilesPanelScreen
import com.anzhiyu.yuyucode.android.ui.home.HomeScreen
import com.anzhiyu.yuyucode.android.ui.home.cards.homeCardsEnabled
import com.anzhiyu.yuyucode.android.ui.hosts.ExternalPairingPage
import com.anzhiyu.yuyucode.android.ui.hosts.PairingRequestSheetHost
import com.anzhiyu.yuyucode.android.ui.live.BrowserLiveScreen
import com.anzhiyu.yuyucode.android.ui.live.ComputerLiveScreen
import com.anzhiyu.yuyucode.android.ui.live.SurfaceInitialFocus
import com.anzhiyu.yuyucode.android.ui.live.SurfacesPanelScreen
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionScreen
import com.anzhiyu.yuyucode.android.ui.overview.InboxView
import com.anzhiyu.yuyucode.android.ui.overview.TrackOverviewAbsence
import com.anzhiyu.yuyucode.android.app.dockSection
import com.anzhiyu.yuyucode.android.app.visibleInboxThreads
import com.anzhiyu.yuyucode.android.ui.overview.OverviewScreen
import com.anzhiyu.yuyucode.android.ui.overview.computeOverviewBadgeState
import com.anzhiyu.yuyucode.android.ui.overview.inboxCounts
import com.anzhiyu.yuyucode.android.ui.overview.rememberInboxNow
import com.anzhiyu.yuyucode.android.ui.overview.countOverviewBlockingEntries
import com.anzhiyu.yuyucode.android.ui.overview.resolveScopedHosts
import com.anzhiyu.yuyucode.android.ui.overview.scopeWaitingEntries
import com.anzhiyu.yuyucode.android.ui.plugins.PluginPanelScreen
import com.anzhiyu.yuyucode.android.ui.requests.FloatingRequestBar
import com.anzhiyu.yuyucode.android.ui.requests.RequestSheetHost
import com.anzhiyu.yuyucode.android.ui.requests.RequestStoreObserver
import com.anzhiyu.yuyucode.android.ui.requests.rememberGlobalWaitingEntries
import com.anzhiyu.yuyucode.android.ui.search.SearchScreen
import com.anzhiyu.yuyucode.android.ui.session.LocalReturnToOriginSession
import com.anzhiyu.yuyucode.android.ui.session.LocalSessionActionBridge
import com.anzhiyu.yuyucode.android.ui.session.SessionActionBridge
import com.anzhiyu.yuyucode.android.ui.session.SessionScreen
import com.anzhiyu.yuyucode.android.ui.session.WorktreeRemovalSheetHost
import com.anzhiyu.yuyucode.android.ui.settings.YouScreen
import com.anzhiyu.yuyucode.android.ui.settings.YouSubPageScreen
import com.anzhiyu.yuyucode.android.ui.swarm.SwarmPanelScreen
import com.anzhiyu.yuyucode.android.ui.teams.HomePlace
import com.anzhiyu.yuyucode.android.ui.teams.TeamErrandPages
import com.anzhiyu.yuyucode.android.ui.teams.TeamHome
import com.anzhiyu.yuyucode.android.ui.teams.devicesToApprove
import com.anzhiyu.yuyucode.android.ui.teams.homePlace
import com.anzhiyu.yuyucode.android.ui.welcome.WelcomeScreen
import com.anzhiyu.yuyucode.android.ui.workbench.SessionWorkbenchArtifactsPane
import com.anzhiyu.yuyucode.android.ui.workbench.SessionWorkbenchContent
import com.anzhiyu.yuyucode.android.ui.workbench.SessionWorkbenchSheet
import com.anzhiyu.yuyucode.android.ui.workbench.WorkbenchPanel
import com.anzhiyu.yuyucode.android.ui.workbench.WorkbenchSessionAction
import com.anzhiyu.yuyucode.android.ui.workbench.toSessionPanelKind
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.core.YuyuJson

private fun emptyBackStacks(): SnapshotStateMap<AppSection, List<AppRoute>> =
    mutableStateMapOf<AppSection, List<AppRoute>>().apply { AppSection.entries.forEach { put(it, emptyList()) } }

/** Each tab's pages, kept for a recreated activity, as after a font size change, and a process death. */
private val BackStacksSaver = Saver<SnapshotStateMap<AppSection, List<AppRoute>>, String>(
    save = { YuyuJson.encodeToString<Map<AppSection, List<AppRoute>>>(it.toMap()) },
    restore = { saved ->
        // Pages another build saved and this one can't read start over at each tab's first page.
        val stacks = runCatching { YuyuJson.decodeFromString<Map<AppSection, List<AppRoute>>>(saved) }.getOrNull()
        emptyBackStacks().apply { stacks?.let(::putAll) }
    },
)

/**
 * Kettu Android 全局根入口与外壳（1:1 复刻 iOS MainView.swift + TabTopBar.swift + ComputerMenu.swift）。
 * - 统一管理 4-Tab 独立返回栈、`BackHandler` 返回手势与 `app.pendingRoute` 深链路由
 * - 窄屏（Phone < 720dp）：顶部用户头像/电脑胶囊/总览/搜索顶栏 + 底部悬浮毛玻璃 4-Tab 胶囊栏与独立圆形新建按钮
 * - 宽屏（Tablet >= 720dp）：左侧持久化导航列（4-Tab + 电脑列表 + 新建）+ 右侧内容/分屏详情
 * - 全局覆盖层：实色 ComputerMenuCard 菜单、崩溃报告提示横幅、主机操作错误弹窗、悬浮 YuyuToastBar、生物识别锁屏遮罩
 */
@Composable
fun YuyuAppRoot(
    app: AppModel,
    activity: AppCompatActivity,
) {
    val langVersion = LocalLanguageVersion.current
    val _langGuard = langVersion
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val crashNotice by app.crashReports.notice.collectAsState()
    val pendingRoute by app.pendingRoute.collectAsState()
    val dustCoordinator = rememberDustCoordinator()
    val sessionActionBridge = remember { SessionActionBridge() }
    val colors = Palette.colors

    TrackOverviewAbsence(app)
    val backStacks = rememberSaveable(saver = BackStacksSaver) { emptyBackStacks() }
    var botChatSelectionEpoch by rememberSaveable { mutableIntStateOf(0) }
    val botChatSelectionStore = rememberSaveable(saver = BotChatSelectionStore.Saver) { BotChatSelectionStore() }

    // Clear host-scoped routes whenever the active server instance switches so no screen from the
    // previous server remains mounted against a new isolated scope.
    var lastActiveInstanceKey by remember { mutableStateOf(ui.activeInstance.key) }
    LaunchedEffect(ui.activeInstance.key) {
        if (lastActiveInstanceKey != ui.activeInstance.key) {
            lastActiveInstanceKey = ui.activeInstance.key
            AppSection.entries.forEach { sec -> backStacks[sec] = emptyList() }
            botChatSelectionStore.clearAll()
        }
    }

    // The same goes for the pages of a team once another one, or the computers, are opened.
    val openTeams by app.teams.open.collectAsState()
    // Until something is chosen, the official service shows the computers.
    val openTeam = openTeams[ui.activeInstance.key] ?: AppTeams.COMPUTERS.takeIf { ui.activeInstance.isOfficial }
    var lastOpenTeam by remember { mutableStateOf(openTeam) }
    LaunchedEffect(openTeam) {
        if (lastOpenTeam != openTeam) {
            lastOpenTeam = openTeam
            backStacks[AppSection.Sessions] = emptyList()
        }
    }

    val currentStack = backStacks[ui.section].orEmpty()
    val activeRoute = currentStack.lastOrNull()
    val tabRootInFront = ui.phase == AppPhase.Main && activeRoute == null

    // Keep AppModel synchronized with current back stacks for ExternalNavigationPlanner warm-launch preservation.
    LaunchedEffect(
        ui.section,
        backStacks[AppSection.Overview],
        backStacks[AppSection.Library],
        backStacks[AppSection.Computers],
        backStacks[AppSection.Sessions],
        backStacks[AppSection.Artifacts],
        backStacks[AppSection.Routines],
        backStacks[AppSection.Usage],
    ) {
        app.updateActiveNavigationSnapshot(backStacks.toMap())
    }

    val overviewShown = activeRoute is AppRoute.Overview || activeRoute is AppRoute.OverviewDetail ||
        (tabRootInFront && ui.section == AppSection.Overview)
    val routeReadsRequests = ui.phase == AppPhase.Main && (
        tabRootInFront ||
            activeRoute is AppRoute.Project ||
            activeRoute is AppRoute.NoProject ||
            overviewShown
        )
    RequestStoreObserver(
        app = app,
        isMainPhase = ui.phase == AppPhase.Main,
        readingRequests = routeReadsRequests,
        overviewShown = overviewShown,
    )

    // 使用 remember 稳定顶层导航回调，避免每次 AppUiState 刷新都生成新 lambda 引发子树重组
    val pushRoute: (AppRoute) -> Unit = remember(app, backStacks) {
        { route: AppRoute ->
            app.setComputerMenuOpen(false)
            val sec = app.state.value.section
            val stack = backStacks[sec].orEmpty()
            if (route is AppRoute.Overview || route is AppRoute.OverviewDetail) {
                backStacks[AppSection.Overview] = if (route is AppRoute.Overview) emptyList() else listOf(route)
                app.setSection(AppSection.Overview)
                app.updateActiveNavigationSnapshot(backStacks.toMap())
            } else {
                if (route is AppRoute.BotChat) {
                    botChatSelectionStore.reset(route.hostId, route.botId)
                }
                if (shouldResetBotChatSelection(stack.lastOrNull(), route)) {
                    botChatSelectionEpoch += 1
                }
                if (stack.lastOrNull() != route) {
                    backStacks[sec] = stack + route
                    app.updateActiveNavigationSnapshot(backStacks.toMap())
                }
            }
        }
    }

    val popRouteIfNonEmpty: () -> Boolean = remember(app, backStacks) {
        {
            val sec = app.state.value.section
            val stack = backStacks[sec].orEmpty()
            if (stack.isEmpty()) {
                false
            } else {
                backStacks[sec] = stack.dropLast(1)
                app.updateActiveNavigationSnapshot(backStacks.toMap())
                true
            }
        }
    }

    val popRoute: () -> Unit = remember(popRouteIfNonEmpty) {
        {
            popRouteIfNonEmpty()
        }
    }

    val selectSection: (AppSection) -> Unit = remember(app, backStacks) {
        { targetSection: AppSection ->
            app.setComputerMenuOpen(false)
            if (app.state.value.section == targetSection) {
                // 再次点击当前 Tab 返回该 Tab 根目录
                backStacks[targetSection] = emptyList()
                app.updateActiveNavigationSnapshot(backStacks.toMap())
            } else {
                app.setSection(targetSection)
            }
        }
    }

    val clearStack: () -> Unit = remember(app, backStacks) {
        {
            val sec = app.state.value.section
            backStacks[sec] = emptyList()
            app.updateActiveNavigationSnapshot(backStacks.toMap())
        }
    }

    val replaceStack: (AppSection, List<AppRoute>) -> Unit = remember(app, backStacks) {
        { targetSection: AppSection, stack: List<AppRoute> ->
            app.setComputerMenuOpen(false)
            val previousTop = backStacks[app.state.value.section].orEmpty().lastOrNull()
            (stack.lastOrNull() as? AppRoute.BotChat)?.let {
                botChatSelectionStore.reset(it.hostId, it.botId)
            }
            if (shouldResetBotChatSelection(previousTop, stack.lastOrNull())) {
                botChatSelectionEpoch += 1
            }
            if (app.state.value.section != targetSection) {
                app.setSection(targetSection)
            }
            backStacks[targetSection] = stack
            app.updateActiveNavigationSnapshot(backStacks.toMap())
        }
    }

    val returnToOriginSession: (SessionRef) -> Unit = remember(app, backStacks) {
        { originRef: SessionRef ->
            app.setComputerMenuOpen(false)
            val sec = app.state.value.section
            val stack = backStacks[sec].orEmpty()
            val target = AppRoute.Session(originRef)
            val existingIdx = stack.indexOfLast { it == target }
            val next = when {
                existingIdx >= 0 -> stack.subList(0, existingIdx + 1)
                stack.isNotEmpty() -> stack.dropLast(1) + target
                else -> listOf(target)
            }
            backStacks[sec] = next
            app.updateActiveNavigationSnapshot(backStacks.toMap())
        }
    }

    var tabletRequestBarVisible by remember { mutableStateOf(false) }

    // Handle contextual external navigation stacks planned by ExternalNavigationPlanner.
    HandlePendingExternalNav(
        app = app,
        backStacks = backStacks,
        onResetBotChatSelection = { botChatSelectionEpoch += 1 },
        botChatSelectionStore = botChatSelectionStore,
    )

    // 响应外部深链或通知快捷跳转
    LaunchedEffect(pendingRoute) {
        val target = pendingRoute ?: return@LaunchedEffect
        if (ui.phase == AppPhase.Welcome && target !is AppRoute.Pairing) {
            app.finishWelcome()
        }
        if (target is AppRoute.Session) {
            app.consumePendingRoute()
            app.openExternalSession(target.ref.hostId, target.ref.sessionId)
            return@LaunchedEffect
        }
        if (target is AppRoute.Task) {
            app.consumePendingRoute()
            app.openExternalTask(target.ref.hostId, target.ref.taskId)
            return@LaunchedEffect
        }
        pushRoute(target)
        app.consumePendingRoute()
    }

    // Auto-dismiss top toast using AccessibilityManager recommended timeout and screen-reader floor.
    LaunchedEffect(ui.toast?.id) {
        val t = ui.toast ?: return@LaunchedEffect
        if (t.staysUp) return@LaunchedEffect
        val durationMs = resolveToastTimeoutMillis(activity, t)
        delay(durationMs)
        if (app.state.value.toast?.id == t.id) {
            app.dismissToast()
        }
    }

    // Android 14+ 预测性返回手势状态容器：120Hz 拖拽直接写入状态供 graphicsLayer 零重组读取；
    // 松手提交后保留进度直到 PhoneMainShell 重组接管为 Pop 转场并在 SideEffect 中按手势 ID 清理，
    // 防止提前清零在提交当帧触发单帧回弹闪屏。
    val predictiveBackState = remember { PredictiveBackGestureState() }
    val backCancelScope = rememberCoroutineScope()
    var backCancelJob by remember { mutableStateOf<Job?>(null) }

    PredictiveBackHandler(
        enabled = ui.phase == AppPhase.Main && currentStack.isNotEmpty(),
    ) { progressFlow ->
        backCancelJob?.cancel()
        backCancelJob = null
        val gestureId = predictiveBackState.onGestureStart()
        val startPlace = app.currentNavigationPlace()
        try {
            progressFlow.collect { event ->
                predictiveBackState.onGestureProgress(
                    progress = event.progress,
                    swipeEdge = event.swipeEdge,
                )
            }
            predictiveBackState.onGestureCommit()
            // A page can close itself, or the tab can change, while the finger is still down.
            if (app.currentNavigationPlace() != startPlace || !popRouteIfNonEmpty()) {
                predictiveBackState.finishGestureCleanup(gestureId)
            }
        } catch (e: CancellationException) {
            val startProgress = predictiveBackState.progressState.floatValue
            val edge = predictiveBackState.swipeEdgeState.intValue
            if (startProgress > 0.02f && edge != BackEventCompat.EDGE_RIGHT) {
                backCancelJob = backCancelScope.launch {
                    try {
                        animate(
                            initialValue = startProgress,
                            targetValue = 0f,
                            animationSpec = PushPopTransitionSpring,
                        ) { value, _ ->
                            if (predictiveBackState.activeGestureId == gestureId) {
                                predictiveBackState.progressState.floatValue = value.coerceIn(0f, 1f)
                            }
                        }
                    } finally {
                        predictiveBackState.finishGestureCleanup(gestureId)
                    }
                }
            } else {
                predictiveBackState.finishGestureCleanup(gestureId)
            }
            throw e
        }
    }

    LaunchedEffect(ui.section, currentStack) {
        if (backCancelJob?.isActive == true) {
            backCancelJob?.cancel()
            backCancelJob = null
        }
    }

    // Standard back handling on non-home root tabs.
    BackHandler(enabled = ui.phase == AppPhase.Main && currentStack.isEmpty() && ui.section != AppSection.Sessions) {
        app.setSection(if (ui.section.dockSection != ui.section) ui.section.dockSection else AppSection.Sessions)
    }

    CompositionLocalProvider(
        LocalDustCoordinator provides dustCoordinator,
        LocalSessionActionBridge provides sessionActionBridge,
        LocalArtifactHosts provides ui.hosts,
        LocalReturnToOriginSession provides returnToOriginSession,
        LocalBotChatSelectionEpoch provides botChatSelectionEpoch,
        LocalBotChatSelectionStore provides botChatSelectionStore,
    ) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        if (ui.phase == AppPhase.Welcome) {
            YuyuProtectedSurface {
                WelcomeScreen(app = app, activity = activity)
            }
        } else {
            ThemeBackgroundLayer(region = YuyuThemeBackgroundRegion.WINDOW)
            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                val isTablet = resolveTabletLayoutMode(maxWidth) != TabletLayoutMode.Compact

                if (isTablet) {
                    SideEffect { predictiveBackState.resetImmediate() }
                    TabletMainShell(
                        app = app,
                        activity = activity,
                        availableWidth = maxWidth,
                        section = ui.section,
                        hostFilter = ui.hostFilter,
                        profile = accountStatus.accountOrNull?.profile,
                        currentStack = currentStack,
                        sessionActionBridge = sessionActionBridge,
                        onSelectSection = selectSection,
                        onNavigate = pushRoute,
                        onReplaceStack = replaceStack,
                        onBack = popRoute,
                        onClearStack = clearStack,
                        onRequestBarVisibleChanged = { tabletRequestBarVisible = it },
                    )
                } else {
                    SideEffect { tabletRequestBarVisible = false }
                    PhoneMainShell(
                        app = app,
                        activity = activity,
                        section = ui.section,
                        hostFilter = ui.hostFilter,
                        showTabBarLabels = ui.showTabBarLabels,
                        profile = accountStatus.accountOrNull?.profile,
                        currentStack = currentStack,
                        predictiveBackState = predictiveBackState,
                        onSelectSection = selectSection,
                        onNavigate = pushRoute,
                        onBack = popRoute,
                    )
                }
            }
        }

        // Over the pages, under their sheets and dialogs; the lock's cover is drawn over all of this.
        BootScreen(app = app, pageOpen = { !backStacks[app.state.value.section].isNullOrEmpty() })

        // Global swipeable RequestSheet pager answering pending requests from every paired computer.
        if (ui.phase == AppPhase.Main) {
            RequestSheetHost(
                app = app,
                canStayOpen = tabRootInFront || activeRoute is AppRoute.Overview || tabletRequestBarVisible,
                onNavigate = pushRoute,
            )
        }

        // 全局悬浮 Toast：固定在顶部状态栏下方居中弹出，避免遮挡引导页/配对页底部按钮与软键盘
        Box(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .topSafeInsetPadding()
                .padding(top = 10.dp),
            contentAlignment = Alignment.TopCenter,
        ) {
            AnimatedVisibility(
                visible = ui.toast != null,
                enter = slideInVertically { -it } + fadeIn(),
                exit = slideOutVertically { -it } + fadeOut(),
            ) {
                ui.toast?.let { toast ->
                    key(toast.id) {
                        YuyuToastBar(
                            toast = toast,
                            onDismiss = { app.dismissToast() },
                            modifier = Modifier.widthIn(max = 520.dp),
                        )
                    }
                }
            }
        }

        // 崩溃报告提示横幅（隔离 barHeightDp 订阅，常态无崩溃提示时零监听、零根部重组）
        CrashReportBannerOverlay(
            app = app,
            visible = ui.phase == AppPhase.Main && activeRoute == null && crashNotice && ui.instancePolicy.allowProblemReportUpload,
            tabRootInFront = tabRootInFront,
            onSend = remember(pushRoute) { { pushRoute(AppRoute.PhoneReport(includeCrash = true)) } },
            onDismiss = remember(app) { { app.crashReports.closeNotice() } },
            modifier = Modifier.align(Alignment.BottomCenter),
        )

        // 全局应用内在线更新对话框（支持下载进度、SHA-256 校验与系统安装权限引导；私有实例下严禁展示）
        if (ui.instancePolicy.allowUpdateChecks) {
            AppUpdateDialogHost(updater = app.updater)
        }

        // Global downloaded APK install action / permission guidance / error dialog host.
        ApkInstallDialogHost(apkInstaller = app.apkInstaller)

        // Global same-account discovery pairing approval sheet above all tabs and overlays.
        PairingRequestSheetHost(app = app, activity = activity)
        // Every link, scan, paste and short code stops here until it is confirmed.
        ExternalPairingPage(app.externalPairing, activity, isOfficialRelay = app.regions::isOfficialOrigin)
        // What the user does about a team, one step at a time.
        TeamErrandPages(app, activity)

        // The question about removing a worktree, wherever it was asked.
        WorktreeRemovalSheetHost(app = app)

        // Global host action error alert isolated so host streaming updates never recompose YuyuAppRoot.
        HostActionErrorDialogHost(hosts = ui.hosts)

        // A link kept in by the active server's policy, whatever screen it was tapped on.
        HeldBackLinkDialog()

        // Full-screen touch-passthrough dust particle dissolve overlay.
        RowDustHostOverlay(coordinator = dustCoordinator)
    }
    }
}

@Composable
private fun CrashReportBannerOverlay(
    app: AppModel,
    visible: Boolean,
    tabRootInFront: Boolean,
    onSend: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val barHeightDp by app.requests.state.collectSliceAsState(visible, tabRootInFront) {
        if (visible && tabRootInFront) it.barHeightDp else 0f
    }
    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(bottom = 86.dp + barHeightDp.dp),
        contentAlignment = Alignment.BottomCenter,
    ) {
        AnimatedVisibility(
            visible = visible,
            enter = slideInVertically { it } + fadeIn(),
            exit = slideOutVertically { it } + fadeOut(),
        ) {
            CrashReportBanner(
                onSend = onSend,
                onDismiss = onDismiss,
            )
        }
    }
}

@Composable
private fun HostActionErrorDialogHost(hosts: List<HostModel>) {
    val colors = Palette.colors
    // 仅订阅每台主机的 (name, actionError) 切片，避免流式会话刷新触发此弹窗宿主重组
    val hostErrors = hosts.map { host ->
        val slice by host.state.collectSliceAsState { it.name to it.actionError }
        host to slice
    }
    val firstActionError = remember(hostErrors) {
        hostErrors.firstOrNull { !it.second.second.isNullOrBlank() }
    }
    if (firstActionError != null) {
        val (errHost, slice) = firstActionError
        val (errHostName, errMessage) = slice
        AlertDialog(
            onDismissRequest = { errHost.clearActionError() },
            containerColor = colors.card,
            title = {
                Text(
                    text = errHostName,
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            text = {
                SelectionContainer {
                    Text(
                        text = errMessage.orEmpty(),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { errHost.clearActionError() }) {
                    Text(YuyuStrings.t("OK"), color = colors.control)
                }
            },
        )
    }
}

// ============================================================================
// Phone main shell: real 2-layer push/pop parallax + Android 14+ predictive back
// + overlaid scroll-glass top bar + spring-animated sliding tab dock
// ============================================================================

/** 单次手机端 2 层导航转场实例，独占独立 [anim] 与 [visualSource] 防止结束置空时发生单帧回弹闪屏。 */
private class ActivePhoneTransition(
    val id: Int,
    val kind: PhoneTransitionKind,
    val underlay: PhoneNavEntry,
    val overlay: PhoneNavEntry,
    val initialProgress: Float,
) {
    val anim = Animatable(initialProgress)
    val visualSource = PhoneLayerVisualSource.Transition(progressProvider = { anim.value })
}

/** 跨组合保存已稳定导航栈与待提交清理信息，避免在组合体中写入多余 MutableState 触发二次重组。 */
private class PhoneNavSettledState(
    var section: AppSection,
    var stack: List<AppRoute>,
) {
    var transitionCounter: Int = 0
    var pendingCleanupGestureId: Int? = null
    var pendingResetImmediate: Boolean = false
}

private val PushPopTransitionSpring = spring<Float>(
    dampingRatio = Spring.DampingRatioNoBouncy,
    stiffness = 560f,
)

@Composable
private fun PhoneMainShell(
    app: AppModel,
    activity: AppCompatActivity,
    section: AppSection,
    hostFilter: String?,
    showTabBarLabels: Boolean,
    profile: AccountProfile?,
    currentStack: List<AppRoute>,
    predictiveBackState: PredictiveBackGestureState,
    onSelectSection: (AppSection) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
) {
    val colors = Palette.colors
    val saveableStateHolder = rememberSaveableStateHolder()

    val settledState = remember { PhoneNavSettledState(section = section, stack = currentStack) }
    var activeTransition by remember { mutableStateOf<ActivePhoneTransition?>(null) }

    // 在 currentStack 变化的同一组合帧同步启动 Push/Pop 转场，避免等待 LaunchedEffect 产生 1 帧闪烁。
    if (section != settledState.section) {
        settledState.section = section
        settledState.stack = currentStack
        settledState.pendingCleanupGestureId = null
        settledState.pendingResetImmediate = true
        activeTransition = null
    } else if (currentStack != settledState.stack) {
        val prevTop = phoneTopNavEntry(section, settledState.stack)
        val nextTop = phoneTopNavEntry(section, currentStack)
        val committedBack = predictiveBackState.pendingCommit
        if (committedBack != null) {
            settledState.pendingCleanupGestureId = committedBack.gestureId
        }
        val transition = if (currentStack.size < settledState.stack.size) {
            val initialProgress = if (committedBack != null) {
                predictiveCommitStartProgress(committedBack.progress, committedBack.swipeEdge)
            } else {
                1f
            }
            ActivePhoneTransition(
                id = ++settledState.transitionCounter,
                kind = PhoneTransitionKind.Pop,
                underlay = nextTop,
                overlay = prevTop,
                initialProgress = initialProgress,
            )
        } else {
            ActivePhoneTransition(
                id = ++settledState.transitionCounter,
                kind = PhoneTransitionKind.Push,
                underlay = prevTop,
                overlay = nextTop,
                initialProgress = 0f,
            )
        }
        // 一次弹出多层路由时，清理中间被跳过页面的已保存状态。
        if (currentStack.size + 1 < settledState.stack.size) {
            for (idx in currentStack.size until settledState.stack.lastIndex) {
                saveableStateHolder.removeState(
                    PhoneNavEntry.Route(section, idx, settledState.stack[idx]).stateKey,
                )
            }
        }
        settledState.stack = currentStack
        activeTransition = transition
    }

    // 组合提交生效后再清理预测性返回手势进度：此时新转场层已绑定 tr.visualSource，不再读取手势进度。
    SideEffect {
        if (settledState.pendingResetImmediate) {
            settledState.pendingResetImmediate = false
            settledState.pendingCleanupGestureId = null
            predictiveBackState.resetImmediate()
        } else {
            val cleanupId = settledState.pendingCleanupGestureId
            if (cleanupId != null) {
                settledState.pendingCleanupGestureId = null
                predictiveBackState.finishGestureCleanup(cleanupId)
            }
        }
    }

    LaunchedEffect(activeTransition?.id) {
        val tr = activeTransition ?: return@LaunchedEffect
        try {
            when (tr.kind) {
                PhoneTransitionKind.Push -> tr.anim.animateTo(
                    targetValue = 1f,
                    animationSpec = PushPopTransitionSpring,
                )
                PhoneTransitionKind.Pop -> tr.anim.animateTo(
                    targetValue = 0f,
                    animationSpec = PushPopTransitionSpring,
                )
            }
            if (tr.kind == PhoneTransitionKind.Pop) {
                saveableStateHolder.removeState(tr.overlay.stateKey)
            }
            // tr.anim.value 已定格在目标端点（Pop 为 0f、Push 为 1f）；即便 Draw 先于下一帧重组执行，
            // 旧图层直接读取 tr.visualSource 也不会再回弹到 progress = 1f 引发闪屏。
            if (activeTransition?.id == tr.id) {
                activeTransition = null
            }
        } catch (e: CancellationException) {
            // 若 Pop 动画被后续导航打断，仍清理已离栈页面的保存状态避免状态滞留。
            if (tr.kind == PhoneTransitionKind.Pop && tr.overlay.stateKey != TAB_ROOT_STATE_KEY) {
                val stillInStack = settledState.stack.indices.any { idx ->
                    PhoneNavEntry.Route(settledState.section, idx, settledState.stack[idx]).stateKey == tr.overlay.stateKey
                }
                if (!stillInStack) {
                    saveableStateHolder.removeState(tr.overlay.stateKey)
                }
            }
            throw e
        }
    }

    val isPredictiveDragging by remember(currentStack, predictiveBackState) {
        derivedStateOf {
            currentStack.isNotEmpty() && shouldShowPredictiveBackLayer(
                progress = predictiveBackState.progressState.floatValue,
                swipeEdge = predictiveBackState.swipeEdgeState.intValue,
            )
        }
    }

    val layers = remember(activeTransition, isPredictiveDragging, section, currentStack, predictiveBackState) {
        val tr = activeTransition
        buildPhoneRenderLayers(
            transitionUnderlay = tr?.underlay,
            transitionOverlay = tr?.overlay,
            transitionVisualSource = tr?.visualSource,
            isPredictiveDragging = isPredictiveDragging,
            section = section,
            currentStack = currentStack,
            predictiveVisualSource = predictiveBackState.visualSource,
        )
    }

    val isDark = colors.isDark
    // 用普通 Box + onSizeChanged 取代全屏 BoxWithConstraints（SubcomposeLayout），
    // 容器宽度仅在 graphicsLayer 阶段读取，实现零重组测量。
    val containerWidthPxState = remember { mutableFloatStateOf(1f) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .onSizeChanged { size ->
                val w = size.width.toFloat().coerceAtLeast(1f)
                if (containerWidthPxState.floatValue != w) {
                    containerWidthPxState.floatValue = w
                }
            },
    ) {
        layers.forEach { layer ->
            // 在滑动覆盖层左侧边缘绘制羽化投影，显式绑定独立 key 与该层专属 visualSource。
            if (layer.role == PhoneLayerRole.Overlay) {
                key("edge_shadow:${layer.entry.stateKey}") {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .width(14.dp)
                            .graphicsLayer {
                                val v = resolvePhoneLayerVisuals(layer.visualSource, isDark)
                                alpha = v.edgeShadowAlpha
                                translationX = v.overlayOffsetFraction * containerWidthPxState.floatValue - size.width
                            }
                            .background(PhoneTransitionEdgeShadowBrush),
                    )
                }
            }

            key(layer.entry.stateKey) {
                // 所有角色保持统一的 graphicsLayer + background 修饰链，避免转场起止瞬间
                // 频繁增删 RenderNode 引发硬件图层与 Haze 背景模糊重绘闪烁。
                val layerModifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        when (layer.role) {
                            PhoneLayerRole.Active -> {
                                translationX = 0f
                                scaleX = 1f
                                scaleY = 1f
                                alpha = 1f
                            }
                            PhoneLayerRole.Underlay -> {
                                val v = resolvePhoneLayerVisuals(layer.visualSource, isDark)
                                translationX = v.underlayOffsetFraction * size.width
                                scaleX = 1f
                                scaleY = 1f
                                alpha = 1f
                            }
                            PhoneLayerRole.Overlay -> {
                                val v = resolvePhoneLayerVisuals(layer.visualSource, isDark)
                                translationX = v.overlayOffsetFraction * size.width + v.overlayOffsetDp.dp.toPx()
                                scaleX = v.overlayScale
                                scaleY = v.overlayScale
                                alpha = v.overlayAlpha
                            }
                        }
                    }
                    .background(colors.app)

                Box(modifier = layerModifier) {
                    saveableStateHolder.SaveableStateProvider(layer.entry.stateKey) {
                        when (val entry = layer.entry) {
                            is PhoneNavEntry.TabRoot -> PhoneTabRootContent(
                                app = app,
                                section = entry.section,
                                hostFilter = hostFilter,
                                showTabBarLabels = showTabBarLabels,
                                profile = profile,
                                saveableStateHolder = saveableStateHolder,
                                onSelectSection = onSelectSection,
                                onNavigate = onNavigate,
                            )
                            is PhoneNavEntry.Route -> RouteDispatcher(
                                app = app,
                                route = entry.route,
                                activity = activity,
                                onBack = onBack,
                                onNavigate = onNavigate,
                            )
                        }
                    }

                    // 转场或侧滑拖拽期间压暗底层页面并屏蔽误触，同样只读取该层专属 visualSource。
                    if (layer.role == PhoneLayerRole.Underlay) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .drawBehind {
                                    val scrimAlpha = resolvePhoneLayerVisuals(layer.visualSource, isDark).underlayScrimAlpha
                                    if (scrimAlpha > 0.001f) {
                                        drawRect(color = Color.Black.copy(alpha = scrimAlpha))
                                    }
                                }
                                .pointerInput(Unit) {
                                    awaitPointerEventScope {
                                        while (true) {
                                            awaitPointerEvent().changes.forEach { it.consume() }
                                        }
                                    }
                                },
                        )
                    }
                }
            }
        }
    }
}

private val PhoneTransitionEdgeShadowBrush = Brush.horizontalGradient(
    0f to Color.Transparent,
    0.45f to Color.Black.copy(alpha = 0.14f),
    0.78f to Color.Black.copy(alpha = 0.48f),
    1f to Color.Black,
)

private val TabDockPillSpring = spring<Float>(
    dampingRatio = 0.78f,
    stiffness = 430f,
)

private fun AppSection.tabOrder(): Int = when (this) {
    AppSection.Sessions -> 0
    AppSection.Overview -> 1
    AppSection.Library, AppSection.Artifacts, AppSection.Routines -> 2
    AppSection.Computers, AppSection.Usage -> 3
}

/**
 * 隔离顶栏磨砂遮罩的 160ms 透明度渐变动画：列表滚过 4dp 阈值时仅重组此纯遮罩层，
 * 不再波及 PhoneTabRootContent、AnimatedContent、列表页或底栏。
 */
@Composable
private fun PhoneTopBarGlassVeil(
    scrolled: () -> Boolean,
    modifier: Modifier = Modifier,
) {
    val topBarVeilAlpha by animateFloatAsState(
        targetValue = if (scrolled()) 1f else 0f,
        animationSpec = tween(durationMillis = 160),
        label = "phoneTopBarVeil",
    )
    if (topBarVeilAlpha > 0.001f) {
        Box(
            modifier = modifier.yuyuGlass(
                shape = RectangleShape,
                style = YuyuGlassStyle.Bar,
                alpha = topBarVeilAlpha,
            ),
        )
    }
}

@Composable
private fun PhoneTabRootContent(
    app: AppModel,
    section: AppSection,
    hostFilter: String?,
    showTabBarLabels: Boolean,
    profile: AccountProfile?,
    saveableStateHolder: SaveableStateHolder,
    onSelectSection: (AppSection) -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val hazeState = rememberYuyuHazeState()
    val usageTopBarRefresh = remember { TopBarRefreshActionState() }
    val topBarScrolledBySection = remember { mutableStateMapOf<AppSection, Boolean>() }
    // 为每个 Tab 记忆化独立的滚动上报回调，避免每次重组新建 lambda 导致子页面 LaunchedEffect 反复取消重启
    val scrollReportersBySection = remember(topBarScrolledBySection) {
        AppSection.entries.associateWith { targetSection ->
            { scrolled: Boolean ->
                if (topBarScrolledBySection[targetSection] != scrolled) {
                    topBarScrolledBySection[targetSection] = scrolled
                }
            }
        }
    }
    val currentScrollReporter = scrollReportersBySection.getValue(section)
    val isInTeam = section == AppSection.Sessions && app.homePlace() != HomePlace.Computers
    val onOpenYou = remember(onNavigate) { { onNavigate(AppRoute.You) } }
    val onOpenSearch = remember(onNavigate) { { onNavigate(AppRoute.Search) } }
    val onNewSession = remember(onNavigate, hostFilter) {
        { onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = hostFilter))) }
    }

    val statusBarTop = rememberTopSafeInsetDp()
    val topBarOverlayPadding = statusBarTop + PHONE_TOP_BAR_HEIGHT_DP.dp

    CompositionLocalProvider(
        LocalYuyuHazeState provides hazeState,
        LocalTopBarOverlayPadding provides topBarOverlayPadding,
        LocalTopBarScrollReporter provides currentScrollReporter,
        LocalUsageTopBarRefreshState provides usageTopBarRefresh,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.app),
        ) {
            // Scrollable primary tab body: sibling to top bar and bottom dock so Haze samples live blur.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .yuyuHazeSource(hazeState),
            ) {
                AnimatedContent(
                    targetState = section,
                    transitionSpec = {
                        val forward = targetState.tabOrder() >= initialState.tabOrder()
                        val direction = if (forward) 1 else -1
                        val enter = fadeIn(
                            animationSpec = tween(durationMillis = 190, easing = FastOutSlowInEasing),
                        ) + slideInHorizontally(
                            animationSpec = tween(durationMillis = 220, easing = FastOutSlowInEasing),
                            initialOffsetX = { (it * 0.045f * direction).roundToInt() },
                        )
                        val exit = fadeOut(
                            animationSpec = tween(durationMillis = 120, easing = FastOutSlowInEasing),
                        ) + slideOutHorizontally(
                            animationSpec = tween(durationMillis = 160, easing = FastOutSlowInEasing),
                            targetOffsetX = { (-it * 0.03f * direction).roundToInt() },
                        )
                        enter togetherWith exit using SizeTransform(clip = false)
                    },
                    label = "primaryTabTransition",
                ) { activeSection ->
                    CompositionLocalProvider(
                        LocalTopBarScrollReporter provides scrollReportersBySection.getValue(activeSection),
                    ) {
                        saveableStateHolder.SaveableStateProvider("tab_content:${activeSection.name}") {
                            PrimarySectionContent(
                                section = activeSection,
                                app = app,
                                onNavigate = onNavigate,
                            )
                        }
                    }
                }
            }

            // Computers owns its toolbar, including pairing and fleet updates.
            if (section != AppSection.Computers) Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth(),
            ) {
                PhoneTopBarGlassVeil(
                    scrolled = { topBarScrolledBySection[section] == true },
                    modifier = Modifier.matchParentSize(),
                )
                PhoneUnifiedTopBar(
                    app = app,
                    section = section,
                    isInTeam = isInTeam,
                    profile = profile,
                    onOpenYou = onOpenYou,
                    onOpenSearch = onOpenSearch,
                    onNavigate = onNavigate,
                )
            }

            // Bottom overlay stack: floating RequestBar directly above the 4-Tab capsule + Compose button.
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .bottomSafeInsetPadding(minBottomWhenNoNavBar = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FloatingRequestBar(
                    app = app,
                    visible = section != AppSection.Overview,
                )
                // The tabs are about the user's own computers.
                if (!isInTeam) {
                    PhoneFloatingBottomBar(
                        section = section.dockSection,
                        app = app,
                        showLabels = showTabBarLabels,
                        onSelectSection = onSelectSection,
                        onNewSession = onNewSession,
                        // 外层已通过 bottomSafeInsetPadding 处理导航栏与屏幕圆角避让，底部仅保留 2.dp 呼吸间距与输入托盘对齐
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 2.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun UsagePrimaryBar(app: AppModel) {
    val state = LocalUsageTopBarRefreshState.current
    Box(Modifier.fillMaxWidth().topSafeInsetPadding().height(PHONE_TOP_BAR_HEIGHT_DP.dp)
        .padding(horizontal = 11.dp), contentAlignment = Alignment.Center) {
        YuyuGlassIconButton(icon = YuyuIcon.Back, contentDescription = YuyuStrings.t("Back"),
            modifier = Modifier.align(Alignment.CenterStart), onClick = { app.setSection(AppSection.Computers) })
        Box(Modifier.fillMaxWidth().padding(horizontal = 88.dp)) { state?.title?.invoke() }
        Box(Modifier.align(Alignment.CenterEnd)) { state?.actions?.invoke() }
    }
}

@Composable
private fun PhoneUnifiedTopBar(
    app: AppModel,
    section: AppSection,
    isInTeam: Boolean,
    profile: AccountProfile?,
    onOpenYou: () -> Unit,
    onOpenSearch: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    if (section == AppSection.Usage) {
        UsagePrimaryBar(app)
        return
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .topSafeInsetPadding()
            .height(PHONE_TOP_BAR_HEIGHT_DP.dp)
            .padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Leading user avatar button (opens AppRoute.You)
        UserAvatarButton(profile = profile, onClick = onOpenYou)

        // Computer scope glass capsule (tap -> sheet, long press -> quick menu)
        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterStart,
        ) {
            ComputerScopeCapsule(
                app = app,
                onNavigate = onNavigate,
            )
        }

        // Trailing circular glass action controls (Overview / New routine / Refresh + Search)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            AnimatedContent(
                targetState = section,
                transitionSpec = {
                    val enter = fadeIn(tween(160, easing = FastOutSlowInEasing)) +
                        scaleIn(initialScale = 0.86f, animationSpec = tween(180, easing = FastOutSlowInEasing))
                    val exit = fadeOut(tween(110, easing = FastOutSlowInEasing)) +
                        scaleOut(targetScale = 0.86f, animationSpec = tween(110, easing = FastOutSlowInEasing))
                    (enter togetherWith exit).using(androidx.compose.animation.SizeTransform(clip = false))
                },
                label = "topBarSectionAction",
            ) { activeSection ->
                when (activeSection) {
                    AppSection.Overview, AppSection.Library, AppSection.Computers, AppSection.Sessions -> Unit
                    AppSection.Routines -> YuyuGlassIconButton(
                        icon = YuyuIcon.Plus,
                        contentDescription = YuyuStrings.t("New routine"),
                        onClick = { onNavigate(AppRoute.NewRoutine(app.state.value.hostFilter)) },
                        iconSize = 18.dp,
                    )
                    AppSection.Usage, AppSection.Artifacts -> Spacer(Modifier.size(0.dp))
                }
            }
            if (isInTeam) {
                TeamOverviewButton(app)
            } else {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Search,
                    contentDescription = YuyuStrings.t("Search"),
                    onClick = onOpenSearch,
                    iconSize = 18.dp,
                )
            }
        }
    }
}

@Composable
internal fun OverviewTabBadge(app: AppModel, modifier: Modifier) {
    val ui by app.state.collectAsState()
    val (entries, states) = rememberGlobalWaitingEntries(app)
    val inbox by app.agentInbox.state.collectAsState()
    val (_, filter) = resolveScopedHosts(ui.hosts, ui.hostFilter) { it.id }
    val threads = remember(inbox, states, filter) { inbox.visibleInboxThreads(states, filter) }
    val blocking = countOverviewBlockingEntries(scopeWaitingEntries(entries, filter))
    val now = rememberInboxNow(inbox, states)
    val (waitingSenders, unreadSenders) = threads.inboxCounts(now, states)
    val waiting = blocking + app.devicesToApprove(now).size + waitingSenders
    val badge = computeOverviewBadgeState(waiting, unreadSenders)
    if (!badge.visible) return
    val colors = Palette.colors
    Text(
        text = badge.label,
        color = colors.ink,
        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
        modifier = modifier.background(if (waiting > 0) colors.attTint else colors.controlTint, RoundedCornerShape(8.dp))
            .padding(horizontal = 4.dp),
    )
}

@Composable
private fun TeamOverviewButton(app: AppModel) {
    // Team home has no personal dock, so keep its only route to pending decisions here.
    Box {
        YuyuGlassIconButton(
            icon = YuyuIcon.Overview,
            contentDescription = YuyuStrings.t("Inbox"),
            onClick = { app.openInbox() },
            visualSize = 34.dp,
            touchSize = 38.dp,
            iconSize = 17.dp,
        )
        OverviewTabBadge(app, Modifier.align(Alignment.TopEnd))
    }
}

@Composable
private fun UserAvatarButton(
    profile: AccountProfile?,
    onClick: () -> Unit,
    visualSize: Dp = 38.dp,
    touchSize: Dp = 48.dp,
) {
    val accountLabel = YuyuStrings.t("Account")
    val interactionSource = remember { MutableInteractionSource() }
    val indication = LocalIndication.current
    Box(
        modifier = Modifier
            .size(touchSize)
            .semantics {
                contentDescription = accountLabel
                role = Role.Button
            }
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(visualSize)
                .yuyuPressScale(pressedScale = 0.92f, interactionSource = interactionSource)
                .yuyuShadow(elevation = 4.dp, shape = CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            AccountAvatar(
                name = profile?.displayName,
                avatarUrl = profile?.avatarUrl,
                size = visualSize,
                modifier = Modifier.indication(interactionSource = interactionSource, indication = indication),
                accountId = profile?.id,
            )
        }
    }
}

/** Floating Liquid Glass 4-tab dock with spring-sliding active lens, finger scrubbing, and detached circular `+` compose button. */
@Composable
private fun PhoneFloatingBottomBar(
    app: AppModel,
    section: AppSection,
    showLabels: Boolean,
    onSelectSection: (AppSection) -> Unit,
    onNewSession: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val langVersion = LocalLanguageVersion.current
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()
    val tabs = remember(langVersion) {
        listOf(
            Triple(AppSection.Sessions, YuyuStrings.t("Home"), YuyuIcon.Home),
            Triple(AppSection.Overview, YuyuStrings.t("Overview"), YuyuIcon.Overview),
            Triple(AppSection.Library, YuyuStrings.t("Library"), YuyuIcon.FolderLibrary),
            Triple(AppSection.Computers, YuyuStrings.t("Computers"), YuyuIcon.Computer),
        )
    }
    val dockHeight = if (showLabels) 58.dp else 54.dp
    val selectedIndex = tabs.indexOfFirst { it.first == section }.coerceAtLeast(0)
    val currentSelectedIndex by rememberUpdatedState(selectedIndex)
    val currentOnSelectSection by rememberUpdatedState(onSelectSection)

    val pillPos = remember { Animatable(selectedIndex.toFloat()) }
    var isDragging by remember { mutableStateOf(false) }

    LaunchedEffect(selectedIndex, isDragging) {
        if (!isDragging) {
            pillPos.animateTo(
                targetValue = selectedIndex.toFloat(),
                animationSpec = TabDockPillSpring,
            )
        }
    }

    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Floating frosted-glass 4-tab dock capsule with spring-sliding indicator pill + live finger scrub
        Box(
            modifier = Modifier
                .weight(1f)
                .height(dockHeight)
                .yuyuGlass(
                    shape = CircleShape,
                    style = YuyuGlassStyle.Surface,
                    shadowElevation = 10.dp,
                ),
        ) {
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = if (showLabels) 6.dp else 5.dp, vertical = 5.dp)
                    .pointerInput(tabs.size) {
                        var dragX = 0f
                        var lastIndex = -1
                        detectHorizontalDragGestures(
                            onDragStart = { startOffset ->
                                isDragging = true
                                dragX = startOffset.x
                                lastIndex = currentSelectedIndex
                                val slotW = size.width.toFloat() / tabs.size
                                val pos = tabSlotPositionFromOffset(dragX, slotW, tabs.size)
                                scope.launch { pillPos.snapTo(pos) }
                                val idx = nearestTabIndex(pos, tabs.size)
                                if (idx != lastIndex) {
                                    lastIndex = idx
                                    haptics.segmentFrequentTick()
                                    currentOnSelectSection(tabs[idx].first)
                                }
                            },
                            onDragEnd = {
                                isDragging = false
                            },
                            onDragCancel = {
                                isDragging = false
                            },
                            onHorizontalDrag = { change, dragAmount ->
                                change.consume()
                                dragX += dragAmount
                                val slotW = size.width.toFloat() / tabs.size
                                val pos = tabSlotPositionFromOffset(dragX, slotW, tabs.size)
                                scope.launch { pillPos.snapTo(pos) }
                                val idx = nearestTabIndex(pos, tabs.size)
                                if (idx != lastIndex) {
                                    lastIndex = idx
                                    haptics.segmentFrequentTick()
                                    currentOnSelectSection(tabs[idx].first)
                                }
                            },
                        )
                    },
            ) {
                val tabWidth = maxWidth / tabs.size
                val slotWidthPx = constraints.maxWidth.toFloat() / tabs.size
                val pillFill = if (colors.isDark) {
                    colors.raised.copy(alpha = if (isDragging) 0.94f else 0.88f)
                } else {
                    colors.subtle.copy(alpha = if (isDragging) 0.96f else 0.92f)
                }
                val pillSpecularBorder = remember(colors.isDark, isDragging) {
                    if (colors.isDark) {
                        Brush.verticalGradient(
                            listOf(
                                Color.White.copy(alpha = if (isDragging) 0.28f else 0.18f),
                                Color.White.copy(alpha = 0.04f),
                            ),
                        )
                    } else {
                        Brush.verticalGradient(
                            listOf(
                                Color.White.copy(alpha = if (isDragging) 0.95f else 0.75f),
                                Color.Black.copy(alpha = 0.07f),
                            ),
                        )
                    }
                }

                // Sliding Liquid Glass lens positioned & stretched entirely in graphicsLayer for 120Hz fluidity.
                Box(
                    modifier = Modifier
                        .width(tabWidth)
                        .fillMaxHeight()
                        .graphicsLayer {
                            val pos = pillPos.value
                            translationX = pos * slotWidthPx
                            val (sx, sy) = computeTabPillLiquidScale(
                                currentPosition = pos,
                                targetIndex = selectedIndex,
                                isDragging = isDragging,
                            )
                            scaleX = sx
                            scaleY = sy
                        }
                        .clip(CircleShape)
                        .background(pillFill)
                        .border(0.75.dp, pillSpecularBorder, CircleShape),
                )

                Row(
                    modifier = Modifier.fillMaxSize(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    tabs.forEach { (tabSection, label, icon) ->
                        PhoneDockTabItem(
                            app = app,
                            tabSection = tabSection,
                            label = label,
                            icon = icon,
                            selected = section == tabSection,
                            showLabels = showLabels && androidx.compose.ui.platform.LocalDensity.current.fontScale <= 1.15f,
                            onSelect = {
                                if (section != tabSection) {
                                    haptics.segmentTick()
                                }
                                onSelectSection(tabSection)
                            },
                        )
                    }
                }
            }
        }

        // Detached frosted-glass circular "+" compose button
        val newSessionLabel = YuyuStrings.t("New session")
        val composeInteraction = remember { MutableInteractionSource() }
        Box(
            modifier = Modifier
                .size(dockHeight)
                .semantics {
                    contentDescription = newSessionLabel
                    role = Role.Button
                }
                .yuyuPressScale(pressedScale = 0.91f, interactionSource = composeInteraction)
                .yuyuGlass(
                    shape = CircleShape,
                    style = YuyuGlassStyle.Surface,
                    shadowElevation = 10.dp,
                )
                .clickable(
                    interactionSource = composeInteraction,
                    indication = null,
                    onClick = onNewSession,
                ),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = YuyuIcon.Plus,
                size = if (showLabels) 23.dp else 22.dp,
                tint = colors.ink,
            )
        }
    }
}

/** 独立的底部 Dock 单个 Tab 项：将颜色与缩放动画的每帧重组严格隔离在单个图标内。 */
@Composable
private fun RowScope.PhoneDockTabItem(
    app: AppModel,
    tabSection: AppSection,
    label: String,
    icon: YuyuIcon,
    selected: Boolean,
    showLabels: Boolean,
    onSelect: () -> Unit,
) {
    val colors = Palette.colors
    val tabInteraction = remember(tabSection) { MutableInteractionSource() }
    val contentTint by animateColorAsState(
        targetValue = if (selected) colors.ink else colors.ink3,
        animationSpec = tween(durationMillis = 180, easing = FastOutSlowInEasing),
        label = "tabItemTint",
    )
    val iconScale by animateFloatAsState(
        targetValue = if (selected) 1.06f else 1.0f,
        animationSpec = spring(dampingRatio = 0.72f, stiffness = 520f),
        label = "tabIconScale",
    )
    Box(
        modifier = Modifier
            .weight(1f)
            .fillMaxHeight()
            .testTag("dock_${tabSection.name.lowercase()}")
            .semantics {
                contentDescription = label
                role = Role.Tab
                this.selected = selected
            }
            .yuyuPressScale(pressedScale = 0.90f, interactionSource = tabInteraction)
            .clickable(
                interactionSource = tabInteraction,
                indication = null,
                onClick = onSelect,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            YuyuIconView(
                icon = icon,
                size = if (showLabels) 19.dp else 21.dp,
                tint = contentTint,
                modifier = Modifier.graphicsLayer {
                    scaleX = iconScale
                    scaleY = iconScale
                },
            )
            if (showLabels) {
                Spacer(Modifier.height(2.dp))
                Text(
                    text = label,
                    style = YuyuType.tag.copy(
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    color = contentTint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (tabSection == AppSection.Overview) {
            OverviewTabBadge(app, Modifier.align(Alignment.TopEnd).padding(end = 3.dp, top = 2.dp))
        }
    }
}

// ============================================================================
// Tablet adaptive 3-column shell (W1 TabletAdaptiveShell + W3 SessionWorkbenchPane)
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TabletMainShell(
    app: AppModel,
    activity: AppCompatActivity,
    availableWidth: Dp,
    section: AppSection,
    hostFilter: String?,
    profile: AccountProfile?,
    currentStack: List<AppRoute>,
    sessionActionBridge: SessionActionBridge,
    onSelectSection: (AppSection) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onReplaceStack: (AppSection, List<AppRoute>) -> Unit,
    onBack: () -> Unit,
    onClearStack: () -> Unit,
    onRequestBarVisibleChanged: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    val mode = resolveTabletLayoutMode(availableWidth)
    val workbenchState = rememberTabletWorkbenchState()
    val saveableStateHolder = rememberSaveableStateHolder()

    val topRoute = currentStack.lastOrNull()
    val newSessionRoute = topRoute as? AppRoute.NewSession
    val detailRoute = if (newSessionRoute != null) {
        currentStack.dropLast(1).lastOrNull()
    } else {
        topRoute
    }

    val showingYouSidebar = detailRoute is AppRoute.You ||
        detailRoute is AppRoute.YouPage ||
        detailRoute is AppRoute.Language ||
        detailRoute is AppRoute.ThemeLibrary ||
        ((detailRoute is AppRoute.CompanyServer ||
            detailRoute is AppRoute.Servers ||
            detailRoute is AppRoute.AddServer ||
            detailRoute is AppRoute.JoinTeam ||
            detailRoute is AppRoute.VerifyServerCertificate) &&
            currentStack.any { it is AppRoute.You })

    val isFullScreenArtifact = detailRoute is AppRoute.Artifact || detailRoute is AppRoute.RemoteDesktop
    val hasDetailRoute = detailRoute != null

    val activeSessionRef = when (detailRoute) {
        is AppRoute.Session -> detailRoute.ref
        is AppRoute.RoutineRun -> SessionRef(detailRoute.runRef.hostId, detailRoute.runRef.sessionId)
        else -> null
    }

    val column3Context: TabletColumn3Context = when (detailRoute) {
        is AppRoute.Session -> {
            val host = app.hostById(detailRoute.ref.hostId)
            val summary = host?.sessionSummary(detailRoute.ref.sessionId)
            TabletColumn3Context.Session(
                ref = detailRoute.ref,
                title = summary?.title,
                waitingRequestCount = summary?.permissionCount ?: 0,
            )
        }
        is AppRoute.RoutineRun -> {
            val ref = SessionRef(detailRoute.runRef.hostId, detailRoute.runRef.sessionId)
            val host = app.hostById(ref.hostId)
            val summary = host?.sessionSummary(ref.sessionId)
            TabletColumn3Context.Session(
                ref = ref,
                title = detailRoute.runRef.routineName.ifBlank { summary?.title.orEmpty() },
                waitingRequestCount = summary?.permissionCount ?: 0,
            )
        }
        is AppRoute.BotPage -> {
            val hostState = app.hostById(detailRoute.hostId)?.state?.value
            val botName = hostState?.bot(detailRoute.botId)?.name
            TabletColumn3Context.Bot(
                hostId = detailRoute.hostId,
                botId = detailRoute.botId,
                name = botName,
                hostName = hostState?.name,
            )
        }
        is AppRoute.BotChat -> {
            val hostState = app.hostById(detailRoute.hostId)?.state?.value
            val botName = hostState?.bot(detailRoute.botId)?.name
            TabletColumn3Context.Bot(
                hostId = detailRoute.hostId,
                botId = detailRoute.botId,
                name = botName,
                hostName = hostState?.name,
            )
        }
        else -> TabletColumn3Context.None
    }

    val showDockedColumn3 = shouldDockTabletColumn3(mode, isFullScreenArtifact) &&
        workbenchState.isOpen &&
        column3Context !is TabletColumn3Context.None
    val showsDockedSidebar = shouldDockTabletSidebar(
        mode = mode,
        sidebarOpenWide = workbenchState.sidebarOpenWide,
        column3DockedOpen = showDockedColumn3,
        isFullScreenArtifact = isFullScreenArtifact,
    )
    val showsPrimaryInDetail = shouldShowPrimaryInDetail(
        hasDetailRoute = hasDetailRoute,
        showsDockedSidebar = showsDockedSidebar,
        selectedSection = section,
    )
    val sidebarShowsYou = showingYouSidebar && showsDockedSidebar
    val showMediumDrawer = mode == TabletLayoutMode.Medium && workbenchState.sidebarOpenMedium
    val effectiveDetailStack = if (newSessionRoute != null) currentStack.dropLast(1) else currentStack
    val detailHasBack = if (sidebarShowsYou) {
        detailRoute is AppRoute.Language ||
            detailRoute is AppRoute.ThemeLibrary ||
            detailRoute is AppRoute.CompanyServer ||
            detailRoute is AppRoute.Servers ||
            detailRoute is AppRoute.AddServer ||
            detailRoute is AppRoute.JoinTeam ||
            detailRoute is AppRoute.VerifyServerCertificate
    } else {
        effectiveDetailStack.size > 1
    }

    SideEffect {
        val requestBarShown = !isFullScreenArtifact && (
            (showsDockedSidebar && !sidebarShowsYou) ||
                showsPrimaryInDetail ||
                (showMediumDrawer && hasDetailRoute)
            )
        onRequestBarVisibleChanged(requestBarShown)
    }

    val closeYouFlow: () -> Unit = remember(section, currentStack, onReplaceStack, onClearStack) {
        {
            val youIndex = currentStack.indexOfLast { it is AppRoute.You }
            if (youIndex >= 0) {
                onReplaceStack(section, currentStack.take(youIndex))
            } else {
                onClearStack()
            }
        }
    }

    val selectSectionFromSidebar: (AppSection) -> Unit = remember(
        section,
        onSelectSection,
        onReplaceStack,
        workbenchState,
        mode,
    ) {
        { targetSection ->
            if (targetSection == section) {
                onReplaceStack(targetSection, emptyList())
            } else {
                onSelectSection(targetSection)
            }
            workbenchState.closeSidebarIfMedium(mode)
        }
    }

    val navigateFromSidebar: (AppRoute) -> Unit = remember(
        section,
        currentStack,
        sidebarShowsYou,
        onReplaceStack,
        workbenchState,
        mode,
    ) {
        { route ->
            val targetSection = if (sidebarShowsYou || route is AppRoute.You || route is AppRoute.NewSession) {
                section
            } else {
                AppSection.Sessions
            }
            val baseStack = if (targetSection == section) currentStack else emptyList()
            val nextStack = resolveTabletSidebarNavigationStack(
                currentStack = baseStack,
                route = route,
                sidebarShowsYou = sidebarShowsYou,
            )
            onReplaceStack(targetSection, nextStack)
            workbenchState.closeSidebarIfMedium(mode)
        }
    }

    val openNewSession: () -> Unit = remember(onNavigate, hostFilter) {
        { onNavigate(AppRoute.NewSession(NewSessionTarget(hostId = hostFilter))) }
    }

    val openNewSessionFromSidebar: () -> Unit = remember(openNewSession, workbenchState, mode) {
        {
            workbenchState.closeSidebarIfMedium(mode)
            openNewSession()
        }
    }

    // Intercept system back for tablet overlays (lowest to highest priority).
    BackHandler(enabled = mode == TabletLayoutMode.Medium && workbenchState.isOpen && column3Context !is TabletColumn3Context.None) {
        workbenchState.close()
    }
    BackHandler(enabled = showMediumDrawer) {
        workbenchState.sidebarOpenMedium = false
    }
    BackHandler(enabled = workbenchState.shortcutsSheetOpen) {
        workbenchState.closeShortcuts()
    }

    val shortcutHandlers = remember(
        openNewSession,
        onNavigate,
        onBack,
        workbenchState,
        mode,
        activeSessionRef,
        sessionActionBridge,
    ) {
        TabletKeyboardShortcutHandlers(
            newSession = openNewSession,
            search = { onNavigate(AppRoute.Search) },
            openYou = {
                if (canDockTwoColumns(mode)) {
                    workbenchState.setSidebarOpen(mode, true)
                }
                onNavigate(AppRoute.You)
            },
            goBack = onBack,
            closeOrLeave = {
                when {
                    workbenchState.shortcutsSheetOpen -> workbenchState.closeShortcuts()
                    mode == TabletLayoutMode.Medium && workbenchState.sidebarOpenMedium -> workbenchState.sidebarOpenMedium = false
                    workbenchState.isOpen -> workbenchState.close()
                    else -> onBack()
                }
            },
            stopActiveSession = {
                if (workbenchState.shortcutsSheetOpen) {
                    workbenchState.closeShortcuts()
                } else {
                    sessionActionBridge.stopTurn?.invoke()
                }
            },
            findInSession = { sessionActionBridge.openFind?.invoke() },
            jumpToMessage = { sessionActionBridge.openOutline?.invoke() },
            toggleSideChat = { sessionActionBridge.openSideChat?.invoke() },
            toggleTerminal = {
                if (activeSessionRef != null) {
                    if (workbenchState.isOpen && workbenchState.selectedPanel == SessionPanelKind.Terminal) {
                        workbenchState.close()
                    } else {
                        workbenchState.open(SessionPanelKind.Terminal)
                    }
                }
            },
            newTerminal = {
                if (activeSessionRef != null) {
                    workbenchState.open(SessionPanelKind.Terminal)
                }
            },
        )
    }

    Box(modifier = Modifier.fillMaxSize()) {
        TabletAdaptiveShell(
            availableWidth = availableWidth,
            selectedSection = section,
            hasDetailRoute = hasDetailRoute,
            detailHasBack = detailHasBack,
            onSelectSection = selectSectionFromSidebar,
            onNewSession = openNewSession,
            isFullScreenArtifact = isFullScreenArtifact,
            showingYouSidebar = showingYouSidebar,
            column3Context = column3Context,
            workbenchState = workbenchState,
            workbenchAttention = (column3Context as? TabletColumn3Context.Session)?.waitingRequestCount?.let { it > 0 } == true,
            shortcutHandlers = shortcutHandlers,
            onSideChat = { sessionActionBridge.openSideChat?.invoke() },
            onOutline = { sessionActionBridge.openOutline?.invoke() },
            onFindInSession = { sessionActionBridge.openFind?.invoke() },
            onSessionInfo = { sessionActionBridge.openSessionInfo?.invoke() },
            sidebarBackground = if (!sidebarShowsYou && homeCardsEnabled() && app.homePlace() == HomePlace.Computers) {
                Palette.colors.desk
            } else Palette.colors.app,
            sidebarRequestBar = {
                FloatingRequestBar(app = app, visible = true)
            },
            sidebarContent = {
                if (sidebarShowsYou) {
                    YouScreen(
                        app = app,
                        activity = activity,
                        onBack = closeYouFlow,
                        onNavigate = navigateFromSidebar,
                    )
                } else {
                    TabletSidebarPane(
                        app = app,
                        selectedSection = section,
                        profile = profile,
                        saveableStateHolder = saveableStateHolder,
                        onSelectSection = selectSectionFromSidebar,
                        onNewSession = openNewSessionFromSidebar,
                        onNavigate = navigateFromSidebar,
                    )
                }
            },
            primaryDetailContent = {
                TabletPrimarySectionPane(
                    app = app,
                    section = section,
                    profile = profile,
                    saveableStateHolder = saveableStateHolder,
                    stateKeyPrefix = "tablet_primary",
                    showsDockedSidebar = showsDockedSidebar,
                    showRequestBar = !showsDockedSidebar,
                    onNewSession = openNewSession,
                    onNavigate = onNavigate,
                )
            },
            emptyDetailContent = if (app.homePlace() == HomePlace.Computers) {
                null
            } else {
                { TabletEmptyDetailState(onNewSession = null, onOpenShortcuts = workbenchState::openShortcuts) }
            },
            detailContent = {
                when (detailRoute) {
                    null -> Unit
                    is AppRoute.You -> if (showsDockedSidebar) {
                        YouSubPageScreen(
                            app = app,
                            activity = activity,
                            page = YouSubPage.Account,
                            onBack = closeYouFlow,
                            onNavigate = onNavigate,
                        )
                    } else {
                        YouScreen(
                            app = app,
                            activity = activity,
                            onBack = onBack,
                            onNavigate = onNavigate,
                        )
                    }
                    else -> RouteDispatcher(
                        app = app,
                        route = detailRoute,
                        activity = activity,
                        onBack = onBack,
                        onNavigate = onNavigate,
                    )
                }
            },
            workbenchGridContent = { ref, onOpenPanel ->
                val host = app.hostById(ref.hostId)
                if (host != null) {
                    val summary = host.sessionSummary(ref.sessionId)
                    val title = summary?.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Session")
                    SessionWorkbenchContent(
                        app = app,
                        host = host,
                        sessionRef = ref,
                        title = title,
                        showHeader = false,
                        onSelectPanel = { panel ->
                            when (panel) {
                                is WorkbenchPanel.PluginPanel -> workbenchState.openPluginPanel(panel.panelId)
                                else -> panel.toSessionPanelKind()?.let(onOpenPanel)
                            }
                        },
                        onSelectAction = { action -> dispatchWorkbenchSessionAction(action, sessionActionBridge) },
                        onOpenMarketplace = { onNavigate(AppRoute.Marketplace(host.id)) },
                        onClose = { workbenchState.close() },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            },
            workbenchPanelContent = { ref, panelKind ->
                val host = app.hostById(ref.hostId)
                if (host != null) {
                    val hostUi by host.state.collectAsState()
                    val summary = host.sessionSummary(ref.sessionId)
                    val sessionModel = remember(host.id, ref.sessionId) { host.sessionModel(ref.sessionId) }
                    val sessionUi by sessionModel.state.collectAsState()
                    val projectPath = summary?.folder
                        ?: sessionUi.sessionView?.projectPath
                        ?: hostUi.projects.firstOrNull()?.path
                        ?: ""
                    val backToGrid = { workbenchState.backToGrid() }
                    when (panelKind) {
                        SessionPanelKind.Files -> FilesPanelScreen(
                            app = app,
                            host = host,
                            projectPath = projectPath,
                            onBack = backToGrid,
                            onNavigate = onNavigate,
                            sessionRef = ref,
                            embedded = true,
                        )
                        SessionPanelKind.Changes -> ChangesPanelScreen(
                            app = app,
                            host = host,
                            projectPath = projectPath,
                            onBack = backToGrid,
                            onNavigate = onNavigate,
                            sessionRef = ref,
                            embedded = true,
                        )
                        SessionPanelKind.Terminal -> SurfacesPanelScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            initialFocus = SurfaceInitialFocus.Terminal,
                            embedded = true,
                        )
                        SessionPanelKind.Browser -> BrowserLiveScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            embedded = true,
                        )
                        SessionPanelKind.Devices -> SurfacesPanelScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            initialFocus = SurfaceInitialFocus.Device,
                            embedded = true,
                        )
                        SessionPanelKind.Computer -> ComputerLiveScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            embedded = true,
                        )
                        SessionPanelKind.Board -> BoardPanelScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            onNavigate = onNavigate,
                            embedded = true,
                        )
                        SessionPanelKind.SubSessions -> SubSessionsPanelScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            onNavigate = onNavigate,
                            embedded = true,
                        )
                        SessionPanelKind.Requests -> ModelRequestsPanelScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            embedded = true,
                        )
                        SessionPanelKind.Artifacts -> SessionWorkbenchArtifactsPane(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            projectPath = projectPath,
                            onBack = backToGrid,
                            onNavigate = onNavigate,
                            embedded = true,
                        )
                        SessionPanelKind.Swarm -> SwarmPanelScreen(
                            app = app,
                            host = host,
                            sessionRef = ref,
                            onBack = backToGrid,
                            onNavigate = onNavigate,
                            embedded = true,
                        )
                    }
                }
            },
            workbenchPluginPanelContent = { ref, panelId ->
                val host = app.hostById(ref.hostId)
                if (host != null) {
                    val hostUi by host.state.collectAsState()
                    val summary = host.sessionSummary(ref.sessionId)
                    val sessionModel = remember(host.id, ref.sessionId) { host.sessionModel(ref.sessionId) }
                    val sessionUi by sessionModel.state.collectAsState()
                    val projectPath = summary?.folder
                        ?: sessionUi.sessionView?.projectPath
                        ?: hostUi.projects.firstOrNull()?.path
                        ?: ""
                    val backToGrid = { workbenchState.backToGrid() }
                    PluginPanelScreen(
                        app = app,
                        host = host,
                        panelId = panelId,
                        onBack = backToGrid,
                        sessionRef = ref,
                        projectPath = projectPath,
                        onOpenPluginSettings = { pid -> onNavigate(AppRoute.PluginHome(host.id, pid)) },
                        onRemovedFromWorkbench = backToGrid,
                        embedded = true,
                    )
                }
            },
            botColumnContent = { hostId, botId, tab ->
                val host = app.hostById(hostId)
                if (host != null) {
                    BotPanelScreen(
                        app = app,
                        host = host,
                        botId = botId,
                        section = tab,
                        onNavigate = onNavigate,
                        onBack = { workbenchState.close() },
                        embedded = true,
                    )
                }
            },
        )

        // Centered 640dp New Session modal sheet on tablets (matching g14-tablet / TABLET_NEW_SESSION_SHEET_MAX_WIDTH).
        if (newSessionRoute != null) {
            ModalBottomSheet(
                onDismissRequest = onBack,
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                sheetMaxWidth = TABLET_NEW_SESSION_SHEET_MAX_WIDTH,
                containerColor = colors.app,
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(680.dp),
                ) {
                    NewSessionScreen(
                        app = app,
                        target = newSessionRoute.target,
                        onBack = onBack,
                        onNavigate = { next ->
                            onBack()
                            onNavigate(next)
                        },
                    )
                }
            }
        }
    }
}

/**
 * Unified single-column tablet sidebar (docked on >= 820dp tablets and slide-over drawer on
 * 600..<820dp foldables): compact top bar (`Avatar`, `ComputerScope`, `Overview`, `Search`, `+`)
 * above the 4 horizontal primary section rows and the greeting-free Bots/Projects tree.
 */
@Composable
private fun TabletSidebarPane(
    app: AppModel,
    selectedSection: AppSection,
    profile: AccountProfile?,
    saveableStateHolder: SaveableStateHolder,
    onSelectSection: (AppSection) -> Unit,
    onNewSession: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val hazeState = rememberYuyuHazeState()
    var scrolled by remember { mutableStateOf(false) }
    val scrollReporter = remember { { next: Boolean -> if (scrolled != next) scrolled = next } }
    val statusBarTop = rememberTopSafeInsetDp()
    val topOverlayPadding = statusBarTop + PHONE_TOP_BAR_HEIGHT_DP.dp
    val place = app.homePlace()

    CompositionLocalProvider(
        LocalYuyuHazeState provides hazeState,
        LocalTopBarOverlayPadding provides topOverlayPadding,
        LocalTopBarScrollReporter provides scrollReporter,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.app),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .yuyuHazeSource(hazeState),
            ) {
                ThemeBackgroundLayer(
                    region = YuyuThemeBackgroundRegion.SIDEBAR,
                    fallbackRegion = YuyuThemeBackgroundRegion.WINDOW,
                )
                saveableStateHolder.SaveableStateProvider("tablet_sidebar:sessions") {
                    if (place != HomePlace.Computers) {
                        TeamHome(app = app, place = place, onNavigate = onNavigate, isTransparent = true)
                    } else {
                        HomeScreen(
                            app = app,
                            onNavigate = onNavigate,
                            hideGreeting = true,
                            transparentBackground = true,
                            topHeaderContent = {
                                TabletSidebarSectionRows(
                                    overviewBadge = { OverviewTabBadge(app, Modifier) },
                                    selectedSection = selectedSection,
                                    onSelectSection = onSelectSection,
                                )
                            },
                        )
                    }
                }
            }
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth(),
            ) {
                PhoneTopBarGlassVeil(
                    scrolled = { scrolled },
                    modifier = Modifier.matchParentSize(),
                )
                TabletSidebarTopBar(
                    app = app,
                    isInTeam = place != HomePlace.Computers,
                    profile = profile,
                    onOpenYou = { onNavigate(AppRoute.You) },
                    onOpenSearch = { onNavigate(AppRoute.Search) },
                    onNewSession = onNewSession,
                    onNavigate = onNavigate,
                )
            }
        }
    }
}

@Composable
private fun TabletSidebarTopBar(
    app: AppModel,
    isInTeam: Boolean,
    profile: AccountProfile?,
    onOpenYou: () -> Unit,
    onOpenSearch: () -> Unit,
    onNewSession: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .topSafeInsetPadding()
            .height(PHONE_TOP_BAR_HEIGHT_DP.dp)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        UserAvatarButton(
            profile = profile,
            onClick = onOpenYou,
            visualSize = 34.dp,
            touchSize = 38.dp,
        )
        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterStart,
        ) {
            ComputerScopeCapsule(
                app = app,
                onNavigate = onNavigate,
            )
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            if (isInTeam) {
                TeamOverviewButton(app)
            } else {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Search,
                    contentDescription = YuyuStrings.t("Search"),
                    onClick = onOpenSearch,
                    visualSize = 34.dp,
                    touchSize = 36.dp,
                    iconSize = 17.dp,
                )
                YuyuGlassIconButton(
                    icon = YuyuIcon.Plus,
                    contentDescription = YuyuStrings.t("New session"),
                    onClick = onNewSession,
                    visualSize = 34.dp,
                    touchSize = 36.dp,
                    iconSize = 17.dp,
                )
            }
        }
    }
}

/**
 * Primary tab surface hosted in Column 2 when no detail route is open:
 * - Beside the docked sidebar (`Artifacts` / `Routines` / `Usage` on >= 820dp): minimalist top bar
 *   with leading Sidebar toggle and section-only trailing action (no duplicate Avatar/Computer/Search).
 * - Without docked sidebar (`Medium` 600..<820dp foldables or collapsed sidebar): full-width top bar
 *   with leading Sidebar toggle, Avatar, ComputerScope, section action, Search, `+`, and RequestBar.
 * Each mount owns an isolated [HazeState] so animated sidebar/detail transitions never share blur state.
 */
@Composable
private fun TabletPrimarySectionPane(
    app: AppModel,
    section: AppSection,
    profile: AccountProfile?,
    saveableStateHolder: SaveableStateHolder,
    stateKeyPrefix: String,
    showsDockedSidebar: Boolean,
    showRequestBar: Boolean,
    onNewSession: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val hazeState = rememberYuyuHazeState()
    val usageRefresh = remember { TopBarRefreshActionState() }
    val topBarScrolledBySection = remember { mutableStateMapOf<AppSection, Boolean>() }
    val scrollReportersBySection = remember(topBarScrolledBySection) {
        AppSection.entries.associateWith { targetSection ->
            { scrolled: Boolean ->
                if (topBarScrolledBySection[targetSection] != scrolled) {
                    topBarScrolledBySection[targetSection] = scrolled
                }
            }
        }
    }
    val statusBarTop = rememberTopSafeInsetDp()
    val topOverlayPadding = statusBarTop + PHONE_TOP_BAR_HEIGHT_DP.dp

    CompositionLocalProvider(
        LocalYuyuHazeState provides hazeState,
        LocalTopBarOverlayPadding provides topOverlayPadding,
        LocalTopBarScrollReporter provides scrollReportersBySection.getValue(section),
        LocalUsageTopBarRefreshState provides usageRefresh,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.app),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .yuyuHazeSource(hazeState),
            ) {
                saveableStateHolder.SaveableStateProvider("$stateKeyPrefix:${section.name}") {
                    PrimarySectionContent(
                        section = section,
                        app = app,
                        onNavigate = onNavigate,
                    )
                }
            }
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth(),
            ) {
                PhoneTopBarGlassVeil(
                    scrolled = { topBarScrolledBySection[section] == true },
                    modifier = Modifier.matchParentSize(),
                )
                if (section != AppSection.Computers) TabletPrimaryTopBar(
                    app = app,
                    section = section,
                    profile = profile,
                    showsDockedSidebar = showsDockedSidebar,
                    onOpenYou = { onNavigate(AppRoute.You) },
                    onOpenSearch = { onNavigate(AppRoute.Search) },
                    onNewSession = onNewSession,
                    onNavigate = onNavigate,
                )
            }
            if (showRequestBar && section != AppSection.Overview) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .bottomSafeInsetPadding(minBottomWhenNoNavBar = 10.dp)
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    FloatingRequestBar(
                        app = app,
                        visible = true,
                        modifier = Modifier.widthIn(max = 560.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun TabletPrimaryTopBar(
    app: AppModel,
    section: AppSection,
    profile: AccountProfile?,
    showsDockedSidebar: Boolean,
    onOpenYou: () -> Unit,
    onOpenSearch: () -> Unit,
    onNewSession: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    if (section == AppSection.Usage) {
        UsagePrimaryBar(app)
        return
    }
    val sidebarToggle = LocalTabletSidebarToggle.current
    val sidebarOpen = LocalTabletSidebarOpen.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .topSafeInsetPadding()
            .height(PHONE_TOP_BAR_HEIGHT_DP.dp)
            .padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (sidebarToggle != null) {
            TabletSidebarToggleButton(
                isOpen = sidebarOpen,
                onClick = sidebarToggle,
            )
        }

        if (!showsDockedSidebar) {
            UserAvatarButton(
                profile = profile,
                onClick = onOpenYou,
                visualSize = 36.dp,
                touchSize = 42.dp,
            )
            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart,
            ) {
                ComputerScopeCapsule(
                    app = app,
                    onNavigate = onNavigate,
                )
            }
        } else {
            Spacer(Modifier.weight(1f))
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            when (section) {
                AppSection.Overview, AppSection.Library, AppSection.Computers, AppSection.Sessions -> Unit
                AppSection.Routines -> YuyuGlassIconButton(
                    icon = YuyuIcon.Plus,
                    contentDescription = YuyuStrings.t("New routine"),
                    onClick = { onNavigate(AppRoute.NewRoutine(app.state.value.hostFilter)) },
                    iconSize = 18.dp,
                )
                AppSection.Usage, AppSection.Artifacts -> Unit
            }
            val isInTeam = section == AppSection.Sessions && app.homePlace() != HomePlace.Computers
            if (!showsDockedSidebar && !isInTeam) {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Search,
                    contentDescription = YuyuStrings.t("Search"),
                    onClick = onOpenSearch,
                    iconSize = 18.dp,
                )
                YuyuGlassIconButton(
                    icon = YuyuIcon.Plus,
                    contentDescription = YuyuStrings.t("New session"),
                    onClick = onNewSession,
                    iconSize = 18.dp,
                )
            }
        }
    }
}

private fun dispatchWorkbenchSessionAction(
    action: WorkbenchSessionAction,
    bridge: SessionActionBridge?,
) {
    when (action) {
        WorkbenchSessionAction.SideChat -> bridge?.openSideChat?.invoke()
        WorkbenchSessionAction.Outline -> bridge?.openOutline?.invoke()
        WorkbenchSessionAction.FindInSession -> bridge?.openFind?.invoke()
        WorkbenchSessionAction.SessionInfo -> bridge?.openSessionInfo?.invoke()
    }
}

private fun navigateFromWorkbenchPanel(
    panel: WorkbenchPanel,
    hostId: String,
    sessionRef: SessionRef,
    projectPath: String,
    onNavigate: (AppRoute) -> Unit,
) {
    when (panel) {
        WorkbenchPanel.Swarm -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Swarm))
        WorkbenchPanel.Files -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Files))
        WorkbenchPanel.Changes -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Changes))
        WorkbenchPanel.Terminal -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Terminal))
        WorkbenchPanel.Browser -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Browser))
        WorkbenchPanel.Devices -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Devices))
        WorkbenchPanel.Computer -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Computer))
        WorkbenchPanel.Board -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Board))
        WorkbenchPanel.SubSessions -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.SubSessions))
        WorkbenchPanel.Requests -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Requests))
        WorkbenchPanel.Artifacts -> onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Artifacts))
        is WorkbenchPanel.PluginPanel -> onNavigate(
            AppRoute.PluginPanel(
                hostId = hostId,
                pluginId = panel.panelId.pluginId,
                viewId = panel.panelId.viewId,
                sessionId = sessionRef.sessionId,
                projectPath = projectPath,
            ),
        )
    }
}

// ============================================================================
// 主内容区与全量路由分发
// ============================================================================

@Composable
private fun PrimarySectionContent(
    section: AppSection,
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
) {
    when (section) {
        AppSection.Sessions -> when (val place = app.homePlace()) {
            HomePlace.Computers -> HomeScreen(app = app, onNavigate = onNavigate)
            else -> TeamHome(app = app, place = place, onNavigate = onNavigate)
        }
        AppSection.Overview,
        AppSection.Library,
        AppSection.Computers,
        AppSection.Artifacts,
        AppSection.Routines,
        AppSection.Usage -> SecondaryTabPlaceholder(
            section = section,
            app = app,
            onNavigate = onNavigate,
        )
    }
}

@Composable
private fun SessionRouteWithWorkbenchHost(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef,
    routineRun: com.anzhiyu.yuyucode.android.app.RoutineRunRef? = null,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val tabletWorkbench = LocalTabletWorkbenchState.current
    val actionBridge = LocalSessionActionBridge.current
    var phoneWorkbenchOpen by remember(sessionRef) { mutableStateOf(false) }

    val openSwarm: () -> Unit = remember(tabletWorkbench, sessionRef, onNavigate) {
        {
            if (tabletWorkbench != null) {
                tabletWorkbench.open(SessionPanelKind.Swarm)
            } else {
                onNavigate(AppRoute.SessionPanel(sessionRef, SessionPanelKind.Swarm))
            }
        }
    }

    ProvideThreadRefs(app = app, host = host, onNavigate = onNavigate) {
        SessionScreen(
            app = app,
            host = host,
            sessionRef = sessionRef,
            routineRun = routineRun,
            onBack = onBack,
            onNavigate = onNavigate,
            onOpenWorkbench = {
                if (tabletWorkbench != null) {
                    tabletWorkbench.toggle()
                } else {
                    phoneWorkbenchOpen = true
                }
            },
            onOpenSwarm = openSwarm,
        )
    }

    if (phoneWorkbenchOpen && tabletWorkbench == null) {
        val hostUi by host.state.collectAsState()
        val summary = host.sessionSummary(sessionRef.sessionId)
        val sessionModel = remember(host.id, sessionRef.sessionId) { host.sessionModel(sessionRef.sessionId) }
        val sessionUi by sessionModel.state.collectAsState()
        val projectPath = summary?.folder
            ?: sessionUi.sessionView?.projectPath
            ?: hostUi.projects.firstOrNull()?.path
            ?: ""
        val sheetTitle = summary?.title?.takeIf { it.isNotBlank() }
            ?: routineRun?.routineName?.takeIf { it.isNotBlank() }
            ?: YuyuStrings.t("Workbench")
        SessionWorkbenchSheet(
            app = app,
            host = host,
            sessionRef = sessionRef,
            title = sheetTitle,
            onSelectPanel = { panel ->
                navigateFromWorkbenchPanel(
                    panel = panel,
                    hostId = host.id,
                    sessionRef = sessionRef,
                    projectPath = projectPath,
                    onNavigate = onNavigate,
                )
            },
            onSelectAction = { action -> dispatchWorkbenchSessionAction(action, actionBridge) },
            onOpenMarketplace = { onNavigate(AppRoute.Marketplace(host.id)) },
            onDismiss = { phoneWorkbenchOpen = false },
        )
    }
}

@Composable
private fun RouteDispatcher(
    app: AppModel,
    route: AppRoute,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    when (route) {
        is AppRoute.Session -> RouteHostGate(
            app = app,
            hostId = route.ref.hostId,
            onBack = onBack,
        ) { host ->
            SessionRouteWithWorkbenchHost(
                app = app,
                host = host,
                sessionRef = route.ref,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }
        is AppRoute.RoutineRun -> RouteHostGate(
            app = app,
            hostId = route.runRef.hostId,
            onBack = onBack,
        ) { host ->
            SessionRouteWithWorkbenchHost(
                app = app,
                host = host,
                sessionRef = SessionRef(route.runRef.hostId, route.runRef.sessionId),
                routineRun = route.runRef,
                onBack = onBack,
                onNavigate = onNavigate,
            )
        }
        is AppRoute.Search -> SearchScreen(
            app = app,
            onBack = onBack,
            onNavigate = onNavigate,
        )
        is AppRoute.Overview -> OverviewScreen(
            app = app,
            onBack = onBack,
            onNavigate = onNavigate,
        )
        is AppRoute.OverviewDetail -> InboxView(
            app = app,
            modifier = Modifier.fillMaxSize().topSafeInsetPadding().bottomSafeInsetPadding(),
            sessionId = route.sessionId,
            hostId = route.hostId,
            parentId = route.parentId,
            onBack = onBack,
            onNavigate = onNavigate,
        )
        is AppRoute.NewSession -> NewSessionScreen(
            app = app,
            target = route.target,
            onBack = onBack,
            onNavigate = onNavigate,
        )
        else -> SecondaryRouteHost(
            app = app,
            route = route,
            activity = activity,
            onBack = onBack,
            onNavigate = onNavigate,
        )
    }
}

@Composable
internal fun RouteHostGate(
    app: AppModel,
    hostId: String,
    onBack: () -> Unit,
    content: @Composable (HostModel) -> Unit,
) {
    val hosts by app.state.collectSliceAsState { it.hosts }
    val host = hosts.firstOrNull { it.id == hostId } ?: app.hostById(hostId)
    if (host != null) {
        content(host)
    } else {
        MissingHostFallback(onBack = onBack)
    }
}

@Composable
private fun MissingHostFallback(onBack: () -> Unit) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SecondaryTopBar(title = YuyuStrings.t("Session"), onBack = onBack)
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(
                text = YuyuStrings.t("Computer is no longer paired"),
                style = YuyuType.body,
                color = colors.ink3,
            )
        }
    }
}

// ============================================================================
// 崩溃报告横幅与生物识别锁屏遮罩
// ============================================================================

@Composable
private fun CrashReportBanner(
    onSend: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(
        modifier = Modifier
            .widthIn(max = 520.dp)
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        borderColor = colors.warning,
        padding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.AlertCircle, size = 18.dp, tint = colors.warning)
            SelectionContainer(modifier = Modifier.weight(1f)) {
                Column {
                    Text(
                        text = YuyuStrings.t("Kettu closed unexpectedly last time"),
                        style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("Send the diagnostic log to help fix it."),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
            }
            YuyuButton(
                text = YuyuStrings.t("Report"),
                compact = true,
                onClick = onSend,
            )
            Box(
                modifier = Modifier
                    .size(26.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.faint)
            }
        }
    }
}

internal data class BotChatSelectionKey(val hostId: String, val botId: String)

private data class BotChatSelectionEntry(
    val routeChatId: String,
    val selectionEpoch: Int,
    val selectedChatId: String,
)

/**
 * Root-level store of each Bot's in-place selected chat, keyed by (hostId, botId), so switching
 * between compact and wide/foldable layout slots keeps both the active chat and its unsent draft.
 */
@Stable
internal class BotChatSelectionStore(initial: Map<BotChatSelectionKey, String> = emptyMap()) {
    private val entries = mutableStateMapOf<BotChatSelectionKey, BotChatSelectionEntry>().apply {
        for ((key, encoded) in initial) {
            val parts = encoded.split(' ')
            if (parts.size == 3) {
                put(key, BotChatSelectionEntry(parts[0], parts[1].toIntOrNull() ?: 0, parts[2]))
            }
        }
    }

    fun resolve(hostId: String, botId: String, routeChatId: String, selectionEpoch: Int): String {
        val saved = entries[BotChatSelectionKey(hostId, botId)]
        return if (saved != null && saved.routeChatId == routeChatId && saved.selectionEpoch == selectionEpoch) {
            saved.selectedChatId
        } else {
            routeChatId
        }
    }

    fun select(hostId: String, botId: String, routeChatId: String, selectionEpoch: Int, selectedChatId: String) {
        entries[BotChatSelectionKey(hostId, botId)] = BotChatSelectionEntry(
            routeChatId = routeChatId,
            selectionEpoch = selectionEpoch,
            selectedChatId = selectedChatId,
        )
    }

    fun reset(hostId: String, botId: String) {
        entries.remove(BotChatSelectionKey(hostId, botId))
    }

    fun clearAll() {
        entries.clear()
    }

    fun saveEntries(): List<String> = entries.entries.flatMap { (k, v) ->
        listOf(k.hostId, k.botId, "${v.routeChatId} ${v.selectionEpoch} ${v.selectedChatId}")
    }

    companion object {
        val Saver: Saver<BotChatSelectionStore, List<String>> = Saver(
            save = { it.saveEntries() },
            restore = { saved ->
                val map = LinkedHashMap<BotChatSelectionKey, String>()
                var i = 0
                while (i + 2 < saved.size) {
                    map[BotChatSelectionKey(saved[i], saved[i + 1])] = saved[i + 2]
                    i += 3
                }
                BotChatSelectionStore(map)
            },
        )
    }
}

internal val LocalBotChatSelectionStore = compositionLocalOf<BotChatSelectionStore?> { null }

internal val LocalBotChatSelectionEpoch = compositionLocalOf { 0 }

@Composable
internal fun HandlePendingExternalNav(
    app: AppModel,
    backStacks: SnapshotStateMap<AppSection, List<AppRoute>>,
    onResetBotChatSelection: () -> Unit,
    botChatSelectionStore: BotChatSelectionStore? = null,
) {
    val ui by app.state.collectAsState()
    val pendingExternalNav by app.pendingExternalNav.collectAsState()
    LaunchedEffect(pendingExternalNav?.id) {
        val cmd = pendingExternalNav ?: return@LaunchedEffect
        val usage = cmd.stack.singleOrNull() as? AppRoute.Usage
        if (usage != null && !app.canOpenUsage(usage)) {
            app.consumePendingExternalNav()
            return@LaunchedEffect
        }
        if (ui.phase == AppPhase.Welcome) {
            app.finishWelcome()
        }
        val previousTop = backStacks[app.state.value.section].orEmpty().lastOrNull()
        (cmd.stack.lastOrNull() as? AppRoute.BotChat)?.let {
            botChatSelectionStore?.reset(it.hostId, it.botId)
        }
        if (shouldResetBotChatSelection(previousTop, cmd.stack.lastOrNull())) {
            onResetBotChatSelection()
        }
        val sectionChanged = app.state.value.section != cmd.section
        val stackChanged = backStacks[cmd.section] != cmd.stack
        if (sectionChanged) {
            app.setSection(cmd.section)
        }
        if (stackChanged) {
            backStacks[cmd.section] = cmd.stack
        }
        if (sectionChanged || stackChanged) {
            app.updateActiveNavigationSnapshot(backStacks.toMap())
        }
        app.consumePendingExternalNav()
    }
}

/** True when re-navigating to the same BotChat route must reset any in-place chat switch back to its target chat. */
internal fun shouldResetBotChatSelection(currentTop: AppRoute?, nextTop: AppRoute?): Boolean =
    currentTop is AppRoute.BotChat &&
        nextTop is AppRoute.BotChat &&
        currentTop.hostId == nextTop.hostId &&
        currentTop.botId == nextTop.botId &&
        currentTop.chatId == nextTop.chatId
