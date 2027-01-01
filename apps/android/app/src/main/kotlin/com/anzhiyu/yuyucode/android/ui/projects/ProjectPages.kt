package com.anzhiyu.yuyucode.android.ui.projects
import com.anzhiyu.yuyucode.android.system.BackgroundWords
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AskTarget
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeBackgroundLayer
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.BackgroundTasksMark
import com.anzhiyu.yuyucode.android.ui.common.ChildRowMenuKind
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.DustKey
import com.anzhiyu.yuyucode.android.ui.common.DustPart
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.LocalDustCoordinator
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinMenuDropdownEntry
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesDropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.PinSheetRequest
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.SessionIdCopyActions
import com.anzhiyu.yuyucode.android.ui.common.SwipeRevealRow
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.common.swipeRevealSemantics
import com.anzhiyu.yuyucode.android.ui.common.TypingDotsCapsule
import com.anzhiyu.yuyucode.android.ui.common.WorkflowSegmentedRing
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeInsetPadding
import com.anzhiyu.yuyucode.android.app.buildBotHomeHostSnapshots
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.resolveBotHomeHost
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.copyResumeCommandToClipboard
import com.anzhiyu.yuyucode.android.ui.common.copySessionIdToClipboard
import com.anzhiyu.yuyucode.android.ui.common.dustAnchor
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.android.ui.common.showsComputerPinPlace
import com.anzhiyu.yuyucode.android.ui.home.ArchiveProjectConfirmDialog
import com.anzhiyu.yuyucode.android.ui.home.ArchiveSessionAsk
import com.anzhiyu.yuyucode.android.ui.home.ArchiveSessionConfirmSheet
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeExpandableChildRows
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.HomeNodeExpandPill
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.android.ui.home.HomeSessionContextMenuItems
import com.anzhiyu.yuyucode.android.ui.home.openChildSessionRoute
import com.anzhiyu.yuyucode.android.ui.home.SessionAgentBubble
import com.anzhiyu.yuyucode.android.ui.home.activeRunPlan
import com.anzhiyu.yuyucode.android.ui.home.archiveSessionWithUndo
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.formatLimitResetShort
import com.anzhiyu.yuyucode.android.ui.home.formatRelativeClock
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.android.ui.home.handleArchiveSessionRequest
import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import com.anzhiyu.yuyucode.android.ui.home.isWorking
import com.anzhiyu.yuyucode.android.ui.home.sessionSortLabel
import com.anzhiyu.yuyucode.android.ui.home.toSegmentStates
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletDetailHasBack
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarDocked
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarOpen
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarToggle
import com.anzhiyu.yuyucode.android.ui.main.TabletSidebarToggleButton
import com.anzhiyu.yuyucode.android.ui.newsession.resolveNewSessionEntryBadge
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.requests.requestIcon
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.android.ui.session.StopWorkflowConfirmDialog
import com.anzhiyu.yuyucode.android.ui.subagents.SubagentCountBadge
import com.anzhiyu.yuyucode.android.ui.swarm.SwarmSidebarMemberRows
import com.anzhiyu.yuyucode.android.ui.swarm.SwarmUiCoordinator
import com.anzhiyu.yuyucode.kit.client.gitStatus
import com.anzhiyu.yuyucode.kit.client.setWorktreeSettings
import com.anzhiyu.yuyucode.kit.client.worktreeSettings
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.GitStatus
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackgroundRegion
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinPlaceOption
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec
import com.anzhiyu.yuyucode.kit.model.resolveActiveWorkflowStepName
import com.anzhiyu.yuyucode.kit.model.ProjectSessionGroup
import com.anzhiyu.yuyucode.kit.model.ProjectSessionOrder
import com.anzhiyu.yuyucode.kit.model.ProjectWorktreeSettings
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.deriveSwarmSidebarMembers
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.yuyu.shownError
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

private data class ProjectBotWorkItem(
    val bot: BotView,
    val home: HostModel,
    val summary: SessionSummary,
)

/**
 * Full Project / No project screen (1:1 parity with iOS `ProjectPage.swift` & `NoProjectPage.swift`):
 * - Centered dual-line header with in-place project quick switcher (`DropdownMenu`, no nav push)
 * - Corner-badged circular Back button showing `waitingElsewhere` across all other projects/hosts
 * - Desktop session ordering (`Pinned`, `Today`, `Yesterday`, `Earlier this week`, Month)
 * - Expandable sub-session/task trees, live search, swipe & context actions, RowDust delete
 * - Waiting rows reading exact pending asks immediately from global [RequestStore]
 * - `Archived sessions` count row at foot + floating `ProjectNewSessionBar`
 */
@Composable
fun ProjectPageScreen(
    app: AppModel,
    host: HostModel,
    initialPath: String?,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val dustCoordinator = LocalDustCoordinator.current

    // 仅订阅项目页实际关心的全局字段切片，不再订阅全部主机的完整流式状态
    val projectAppSlice by app.state.collectSliceAsState {
        Triple(it.hosts, it.foldedParents, it.showsComputerPinPlace())
    }
    val allHosts = projectAppSlice.first
    val foldedParents = projectAppSlice.second
    val showComputerPlace = projectAppSlice.third
    val hostState by host.state.collectAsState()
    val requestSnapshot by app.requests.state.collectAsState()

    // Supports in-place project switching without pushing onto the nav stack.
    var activePath by remember(host.id, initialPath) { mutableStateOf(initialPath) }
    val screenActive = remember { AtomicBoolean(true) }
    DisposableEffect(Unit) {
        onDispose { screenActive.set(false) }
    }
    var query by remember { mutableStateOf("") }
    var gitStatus by remember { mutableStateOf<GitStatus?>(null) }
    var openedSwipeKey by remember { mutableStateOf<String?>(null) }
    var switcherMenuOpen by remember { mutableStateOf(false) }
    var moreMenuOpen by remember { mutableStateOf(false) }
    var pinSheetRequest by remember { mutableStateOf<PinSheetRequest?>(null) }
    val projectListState = rememberLazyListState()
    var importingOpen by remember { mutableStateOf(false) }
    var editingProjectOpen by remember { mutableStateOf(false) }
    var archivingProjectOpen by remember { mutableStateOf(false) }
    var removingOpen by remember { mutableStateOf(false) }
    var archiveSessionAsk by remember { mutableStateOf<ArchiveSessionAsk?>(null) }
    var activeBotsOpen by remember { mutableStateOf(false) }
    var renamingSession by remember { mutableStateOf<SessionSummary?>(null) }
    var renameText by remember { mutableStateOf("") }
    var pendingDeleteSession by remember { mutableStateOf<SessionSummary?>(null) }
    var pendingDeleteTask by remember { mutableStateOf<TaskSummary?>(null) }
    var pendingStopTask by remember(host) { mutableStateOf<TaskSummary?>(null) }

    val online = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val project = remember(activePath, hostState.projects) {
        activePath?.let { p -> hostState.projects.firstOrNull { it.path == p } }
    }
    val isRepo = gitStatus?.repo != null || project?.isRepository == true

    // Fetch Git status whenever switching projects while online.
    LaunchedEffect(online, activePath) {
        gitStatus = null
        val path = activePath ?: return@LaunchedEffect
        if (!online) return@LaunchedEffect
        gitStatus = runCatching { host.client.gitStatus(path) }.getOrNull()
    }

    val hostProjects = remember(host, hostState) { HomeProject.rowsForHost(host, hostState) }
    val currentItem = remember(hostProjects, activePath, project) {
        hostProjects.firstOrNull { it.project?.path == activePath }
            ?: HomeProject(host = host, hostState = hostState, project = project, nodes = emptyList())
    }
    val switcherChoices = remember(hostProjects, currentItem, activePath) {
        if (hostProjects.any { it.project?.path == activePath }) hostProjects
        else listOf(currentItem) + hostProjects
    }
    val hasTitleMenu = switcherChoices.size > 1 || project != null

    // 仅当本项目内确实存在活跃 Bot 工作会话时才跨主机匹配所属 Bot，避免常态订阅全主机状态
    val activeBotSessions = remember(activePath, hostState.sessions) {
        val path = activePath ?: return@remember emptyList()
        hostState.sessions
            .filter { s ->
                s.isBotWork &&
                    s.archivedAt == null &&
                    (s.isWorking || s.isWaitingUser) &&
                    !s.scratch &&
                    s.projectPath == path
            }
            .sortedByDescending { it.updatedAt }
    }
    val activeBotHostPairs = collectKeyedHostStates(
        if (activeBotSessions.any { !it.bot?.homeHostId.isNullOrBlank() }) allHosts else emptyList(),
    )
    val botsAtWork = remember(activeBotSessions, hostState, allHosts, activeBotHostPairs) {
        if (activeBotSessions.isEmpty()) return@remember emptyList()
        val hostStatesById = buildMap {
            put(host.id, hostState)
            for ((h, st) in activeBotHostPairs) put(h.id, st)
            for (h in allHosts) if (h.id !in this) put(h.id, h.state.value)
        }
        val hostsById = buildMap {
            put(host.id, host)
            for (h in allHosts) put(h.id, h)
        }
        var homeHostSnapshots: List<BotHomeHostSnapshot>? = null
        activeBotSessions.mapNotNull { summary ->
            val ref = summary.bot ?: return@mapNotNull null
            val homeId = resolveBotHomeHost(host.id, ref) {
                homeHostSnapshots ?: buildBotHomeHostSnapshots(hostStatesById).also { homeHostSnapshots = it }
            }
            val homeHost = hostsById[homeId]?.takeIf { it.isPairedBotHomeHost } ?: return@mapNotNull null
            val bot = hostStatesById[homeId]?.takeIf { it.isPairedBotHomeHost }?.bot(ref.botId) ?: return@mapNotNull null
            ProjectBotWorkItem(bot = bot, home = homeHost, summary = summary)
        }
    }

    // Worktrees created by Kettu for live sessions in this project
    val worktreesByPath = remember(activePath, hostState.sessions) {
        val path = activePath ?: return@remember emptyMap()
        ProjectRemoval.sessions(host, path)
            .filterNot { hostState.isSessionArchived(it.id) }
            .mapNotNull { it.worktree }
            .groupBy { it.path }
    }

    val allNodes = currentItem.nodes
    val trimmedQuery = query.trim()
    val filteredNodes = remember(allNodes, trimmedQuery) {
        if (trimmedQuery.isEmpty()) allNodes else allNodes.filter { it.matches(trimmedQuery) }
    }
    val groups = remember(filteredNodes, project, hostState.noProject) {
        val sort = (if (project == null) hostState.noProject?.sessionSort else project.sessionSort)
            ?: SessionSort.ACTIVITY
        val order = if (project == null) hostState.noProject?.sessionOrder else project.sessionOrder
        val pinnedSort = hostState.noProject?.pinnedSessionSort ?: SessionSort.PIN
        val pinnedOrder = hostState.noProject?.pinnedSessionOrder
        ProjectSessionOrder.groups(
            items = filteredNodes,
            sort = sort,
            order = order,
            pinnedSort = pinnedSort,
            pinnedOrder = pinnedOrder,
        )
    }

    val archivedCount = remember(hostState.archivedSessions, activePath) {
        hostState.archivedSessions.count { s ->
            if (activePath != null) !s.scratch && s.projectPath == activePath else s.scratch
        }
    }

    // Ensure pending asks for waiting sessions on this project page are fetched immediately.
    val waitingAskTargets = remember(allNodes, online) {
        if (!online) emptyList()
        else allNodes.mapNotNull { node ->
            val asker = node.askerSession() ?: return@mapNotNull null
            AskTarget(host, asker.id, asker.updatedAt, asker.permissionCount)
        }
    }
    val waitingKey = waitingAskTargets.joinToString("|") { "${it.sessionId}@${it.updatedAt}*${it.waiting}" }
    LaunchedEffect(waitingKey, hostState.onlineEpoch) {
        if (waitingAskTargets.isNotEmpty()) {
            app.requests.refreshSessionAsks(waitingAskTargets)
        }
    }

    // Tick every 30s for live waiting/running clocks.
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    LaunchedEffect(host.id, online, hostState.hostSettingsLoaded) {
        if (online && !hostState.hostSettingsLoaded) {
            host.refreshHostSettings()
        }
    }

    // Default agent + model pill for the floating ProjectNewSessionBar
    val defaultAgentBadge = remember(
        host.id,
        activePath,
        hostState.agents,
        hostState.agentOptions,
        hostState.defaultAgentId,
        hostState.defaultAgentUnset,
        hostState.lastUsedAgentId,
        hostState.disabledAgentIds,
        hostState.providers,
        hostState.agentProviders,
        hostState.prepared,
    ) {
        resolveNewSessionEntryBadge(
            hostState = hostState,
            projectPath = activePath,
        )
    }

    fun switchInPlace(nextPath: String?) {
        if (nextPath == activePath) return
        activePath = nextPath
        query = ""
        openedSwipeKey = null
    }

    val projectPinSpec = remember(
        project?.pinnedAt,
        project?.pinScope,
        activePath,
        hostState.noProject?.pinnedAt,
        hostState.noProject?.pinScope,
        showComputerPlace,
        hostState.supportsSidebarPins,
    ) {
        when {
            project != null -> buildPinMenuSpec(
                kind = PinTargetKind.PROJECT,
                isPinned = project.pinnedAt != null,
                rawScope = project.pinScope,
                showComputerPlace = showComputerPlace,
                hostSupportsSidebarPins = hostState.supportsSidebarPins,
            )
            activePath == null -> buildPinMenuSpec(
                kind = PinTargetKind.NO_PROJECT,
                isPinned = hostState.noProject?.pinnedAt != null,
                rawScope = hostState.noProject?.pinScope,
                showComputerPlace = showComputerPlace,
                hostSupportsSidebarPins = hostState.supportsSidebarPins,
            )
            else -> null
        }
    }

    fun openSessionPinPlaces(session: SessionSummary) {
        val spec = buildPinMenuSpec(
            kind = if (session.scratch) PinTargetKind.SCRATCH_SESSION else PinTargetKind.SESSION,
            isPinned = session.isPinned,
            rawScope = session.pinScope,
            showComputerPlace = showComputerPlace,
            hostSupportsSidebarPins = hostState.supportsSidebarPins,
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
            title = session.displayTitle,
            hostName = hostState.name,
            spec = placesSpec,
            onPickPlace = { place ->
                PinActionRunner.pinSession(
                    app = app,
                    host = host,
                    sessionId = session.id,
                    place = place,
                    showComputerPlace = showComputerPlace,
                    scope = scope,
                    listState = projectListState,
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

    fun openTaskPinPlaces(task: TaskSummary) {
        val spec = buildPinMenuSpec(
            kind = PinTargetKind.TASK,
            isPinned = task.isPinned,
            rawScope = task.pinScope,
            showComputerPlace = showComputerPlace,
            hostSupportsSidebarPins = hostState.supportsSidebarPins,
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
            title = task.title,
            hostName = hostState.name,
            spec = placesSpec,
            onPickPlace = { place ->
                PinActionRunner.pinTask(
                    app = app,
                    host = host,
                    taskId = task.id,
                    place = place,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
            onUnpin = {
                PinActionRunner.pinTask(
                    app = app,
                    host = host,
                    taskId = task.id,
                    place = null,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
        )
    }

    val hazeState = rememberYuyuHazeState()

    CompositionLocalProvider(LocalYuyuHazeState provides hazeState) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.app),
        ) {
            // Its own haze source below the list, so the bottom capsule blurs the theme image too.
            ThemeBackgroundLayer(
                region = YuyuThemeBackgroundRegion.WINDOW,
                modifier = Modifier.yuyuHazeSource(hazeState, zIndex = -1f),
            )
            Column(
                modifier = Modifier.fillMaxSize(),
            ) {
                // Centered dual-line top bar with corner-badged Back button + in-place quick switcher
                ProjectTopBar(
                    app = app,
                    hostId = host.id,
                    hostState = hostState,
                    project = project,
                    pinSpec = projectPinSpec,
                    currentSessionSort = currentItem.currentSessionSort,
                    isRepo = isRepo,
                    sessionCount = allNodes.size,
                    hasTitleMenu = hasTitleMenu,
                    switcherChoices = switcherChoices,
                    activePath = activePath,
                    switcherMenuOpen = switcherMenuOpen,
                    onSwitcherMenuChange = { switcherMenuOpen = it },
                    onSwitchProject = ::switchInPlace,
                    onEditProject = { editingProjectOpen = true },
                    onPickProjectPinPlace = { place ->
                        val targetPath = project?.path
                        if (project != null || activePath == null) {
                            PinActionRunner.pinProject(
                                app = app,
                                host = host,
                                projectPath = targetPath,
                                place = place,
                                showComputerPlace = showComputerPlace,
                                alwaysShowToast = true,
                            )
                        }
                    },
                    onUnpinProject = {
                        val targetPath = project?.path
                        if (project != null || activePath == null) {
                            PinActionRunner.pinProject(
                                app = app,
                                host = host,
                                projectPath = targetPath,
                                place = null,
                                showComputerPlace = showComputerPlace,
                                alwaysShowToast = true,
                            )
                        }
                    },
                    onChangeSessionSort = { sort ->
                        scope.launch {
                            ProjectRpcActions.setProjectSessionSort(host, activePath, sort)
                                .onFailure { host.reportActionError(it.message) }
                        }
                    },
                    botsAtWork = botsAtWork,
                    onOpenActiveBots = { activeBotsOpen = true },
                    moreMenuOpen = moreMenuOpen,
                    onMoreMenuChange = { moreMenuOpen = it },
                    online = online,
                    hasPanelSession = currentItem.panelSession != null,
                    worktreesCount = worktreesByPath.size,
                    onBack = onBack,
                    onOpenPanel = { kind ->
                        val sid = currentItem.panelSession?.id
                        val path = activePath
                        if (sid != null) {
                            onNavigate(AppRoute.SessionPanel(SessionRef(host.id, sid), kind))
                        } else if (path != null && (kind == SessionPanelKind.Files || kind == SessionPanelKind.Changes)) {
                            onNavigate(AppRoute.ProjectPanel(host.id, path, kind))
                        }
                    },
                    onImportSessions = { importingOpen = true },
                    onOpenTerminal = {
                        val sid = currentItem.panelSession?.id
                        if (sid != null) {
                            onNavigate(AppRoute.SessionPanel(SessionRef(host.id, sid), SessionPanelKind.Terminal))
                        }
                    },
                    onOpenWorktreeSettings = {
                        activePath?.let { onNavigate(AppRoute.ProjectWorktreeSettings(host.id, it)) }
                    },
                    onOpenWorktrees = {
                        activePath?.let { onNavigate(AppRoute.ProjectWorktrees(host.id, it)) }
                    },
                    onArchiveProject = { archivingProjectOpen = true },
                    onRemoveProject = { removingOpen = true },
                )

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .yuyuHazeSource(hazeState),
                    ) {
                        if (activePath != null && project == null) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth(),
                                contentAlignment = Alignment.Center,
                            ) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Folder, size = 32.dp, tint = colors.ink3)
                                    Text(
                                        text = YuyuStrings.t("This project is gone"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink2,
                                    )
                                }
                            }
                        } else {
                            // Live search bar
                            ProjectSearchBar(
                                query = query,
                                onQueryChange = { query = it },
                                placeholder = YuyuStrings.tf("Search %d sessions", allNodes.size),
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )

                            if (filteredNodes.isEmpty()) {
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxWidth()
                                        .padding(horizontal = 24.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Column(
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        YuyuIconView(
                                            icon = if (trimmedQuery.isNotEmpty()) YuyuIcon.Search else YuyuIcon.Sessions,
                                            size = 30.dp,
                                            tint = colors.ink3,
                                        )
                                        Text(
                                            text = if (trimmedQuery.isNotEmpty()) {
                                                YuyuStrings.tf("No results for \"%@\"", trimmedQuery)
                                            } else {
                                                YuyuStrings.t("No sessions yet")
                                            },
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                        )
                                        if (trimmedQuery.isEmpty()) {
                                            Text(
                                                text = if (project == null) {
                                                    YuyuStrings.tf("No sessions outside a project on %@.", hostState.name)
                                                } else {
                                                    YuyuStrings.tf("Sessions started in %@ show here.", project.name)
                                                },
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                            )
                                        }
                                        if (archivedCount > 0 && trimmedQuery.isEmpty()) {
                                            Spacer(modifier = Modifier.height(10.dp))
                                            ProjectArchivedFootRow(
                                                count = archivedCount,
                                                onClick = {
                                                    onNavigate(
                                                        AppRoute.ArchivedSessions(
                                                            hostId = host.id,
                                                            projectPath = activePath,
                                                            noProject = activePath == null,
                                                        ),
                                                    )
                                                },
                                            )
                                        }
                                    }
                                }
                            } else {
                                val pinnedShown = groups.firstOrNull()?.kind is ProjectSessionGroup.Kind.Pinned
                                LazyColumn(
                                    state = projectListState,
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxWidth(),
                                    contentPadding = PaddingValues(bottom = 104.dp),
                                ) {
                                    val deduplicatedGroups = LazyListKeyUtils.deduplicateAcrossSections(
                                        sections = groups.map { it.kind to it.items },
                                        keyOf = { it.stableListKey },
                                    )
                                    deduplicatedGroups.forEachIndexed { groupIdx, (groupKind, groupItems) ->
                                        val headerTitle = projectGroupTitle(groupKind, pinnedShown)
                                        if (headerTitle != null) {
                                            item(key = "hdr_${groupIdx}_${groupKind}", contentType = "project_group_header") {
                                                Row(
                                                    modifier = Modifier
                                                        .fillMaxWidth()
                                                        .padding(start = 20.dp, end = 16.dp, top = 14.dp, bottom = 4.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                ) {
                                                    Text(
                                                        text = headerTitle,
                                                        style = YuyuType.section.copy(fontSize = 14.sp),
                                                        color = colors.ink2,
                                                    )
                                                    Text(
                                                        text = groupItems.size.toString(),
                                                        style = YuyuType.facts,
                                                        color = colors.ink3,
                                                    )
                                                }
                                            }
                                        }
                                        items(
                                            items = groupItems,
                                            key = { "proj_${groupIdx}_${groupKind}_${it.stableListKey}" },
                                            contentType = { node -> if (node.isTask) "project_task_row" else "project_session_row" },
                                        ) { node ->
                                            val isExpanded = remember(node.id, foldedParents, node.defaultOpen) {
                                                val folded = node.id in foldedParents
                                                if (node.defaultOpen) !folded else folded
                                            }
                                            ProjectTreeNodeItem(
                                                app = app,
                                                node = node,
                                                showComputerPlace = showComputerPlace,
                                                online = online,
                                                expanded = isExpanded,
                                                nowMs = nowMs,
                                                requestSnapshot = requestSnapshot,
                                                openedSwipeKey = openedSwipeKey,
                                                onOpenedSwipeKeyChange = { openedSwipeKey = it },
                                                onToggleExpand = { app.toggleFoldParent(node.id) },
                                                onNavigate = onNavigate,
                                                onOpenSession = { sid -> onNavigate(AppRoute.Session(SessionRef(host.id, sid))) },
                                                onOpenTask = { tid -> onNavigate(AppRoute.Task(TaskRef(host.id, tid))) },
                                                onOpenSessionPinPlaces = ::openSessionPinPlaces,
                                                onPinSessionDirect = { s, place ->
                                                    PinActionRunner.pinSession(
                                                        app = app,
                                                        host = host,
                                                        sessionId = s.id,
                                                        place = place,
                                                        showComputerPlace = showComputerPlace,
                                                        alwaysShowToast = true,
                                                    )
                                                },
                                                onMarkSessionReadToggle = { s -> host.markSessionUnread(s.id, !s.isUnread) },
                                                onRenameSession = { s ->
                                                    renamingSession = s
                                                    renameText = s.title.orEmpty()
                                                },
                                                onArchiveSessionAll = { s ->
                                                    handleArchiveSessionRequest(app, host, s) { ask ->
                                                        archiveSessionAsk = ask
                                                    }
                                                },
                                                onArchiveSessionOnly = { s ->
                                                    archiveSessionWithUndo(app, host, s, cascadeChildren = false)
                                                },
                                                onDeleteSession = { s -> pendingDeleteSession = s },
                                                onOpenTaskPinPlaces = ::openTaskPinPlaces,
                                                onPinTaskDirect = { t, place ->
                                                    PinActionRunner.pinTask(
                                                        app = app,
                                                        host = host,
                                                        taskId = t.id,
                                                        place = place,
                                                        showComputerPlace = showComputerPlace,
                                                        alwaysShowToast = true,
                                                    )
                                                },
                                                onArchiveTask = { t -> host.archiveTask(t.id, true) },
                                                onStopTask = { t -> pendingStopTask = t },
                                                onDeleteTask = { t -> pendingDeleteTask = t },
                                            )
                                        }
                                    }

                                    if (archivedCount > 0 && trimmedQuery.isEmpty()) {
                                        item(key = "archived_foot", contentType = "project_archived_foot") {
                                            ProjectArchivedFootRow(
                                                count = archivedCount,
                                                onClick = {
                                                    onNavigate(
                                                        AppRoute.ArchivedSessions(
                                                            hostId = host.id,
                                                            projectPath = activePath,
                                                            noProject = activePath == null,
                                                        ),
                                                    )
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Floating Liquid Glass bottom capsule: "New session in <Project>" + default model pill
                    if (activePath == null || project != null) {
                        ProjectNewSessionBar(
                            title = if (project != null) {
                                YuyuStrings.tf("New session in %@", project.name)
                            } else {
                                YuyuStrings.t("New session")
                            },
                            agentBadge = defaultAgentBadge,
                            enabled = online && project?.missing != true,
                            onClick = {
                                onNavigate(
                                    AppRoute.NewSession(
                                        NewSessionTarget(
                                            hostId = host.id,
                                            projectPath = activePath,
                                            noProject = activePath == null,
                                        ),
                                    ),
                                )
                            },
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .bottomSafeInsetPadding(minBottomWhenNoNavBar = 10.dp)
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        )
                    }
                }
            }
        }
    }

    // Import sessions sheet
    if (importingOpen && project != null) {
        ImportSessionsSheet(
            host = host,
            project = project,
            onDismiss = { importingOpen = false },
            onImported = { count ->
                app.showToast(YuyuStrings.tf("Imported %d sessions", count))
            },
        )
    }

    // Edit project sheet (name, icon, multi-repo management, host folder browser with New Folder)
    if (editingProjectOpen && project != null) {
        val editedPath = project.path
        EditProjectSheet(
            host = host,
            project = project,
            onDismiss = { editingProjectOpen = false },
            isParentPageStillShowing = { screenActive.get() && activePath == editedPath },
            onRemoved = onBack,
        )
    }

    // Archive project confirmation dialog with Undo toast
    if (archivingProjectOpen && project != null) {
        ArchiveProjectConfirmDialog(
            app = app,
            host = host,
            project = project,
            onDismiss = { archivingProjectOpen = false },
            onArchived = onBack,
        )
    }

    pinSheetRequest?.let { request ->
        PinPlacesBottomSheet(
            request = request,
            onDismiss = { pinSheetRequest = null },
        )
    }

    // Archive session with running sub-sessions confirmation sheet
    archiveSessionAsk?.let { ask ->
        ArchiveSessionConfirmSheet(
            ask = ask,
            app = app,
            onDismiss = { archiveSessionAsk = null },
        )
    }

    // Remove project confirmation dialog
    if (removingOpen && project != null) {
        val removedPath = project.path
        ProjectRemovalDialog(
            host = host,
            project = project,
            onDismiss = { removingOpen = false },
            isOriginStillShowing = { screenActive.get() && activePath == removedPath },
            onRemoved = onBack,
        )
    }

    // Active Bots in this project sheet
    if (activeBotsOpen) {
        ProjectBotsAtWorkSheet(
            host = host,
            projectName = project?.name ?: YuyuStrings.t("Project"),
            items = botsAtWork,
            onDismiss = { activeBotsOpen = false },
            onOpenSession = { sid ->
                activeBotsOpen = false
                onNavigate(AppRoute.Session(SessionRef(host.id, sid)))
            },
            onOpenBot = { botHostId, botId ->
                activeBotsOpen = false
                onNavigate(AppRoute.BotPage(botHostId, botId))
            },
        )
    }

    // Rename session dialog
    renamingSession?.let { target ->
        AlertDialog(
            onDismissRequest = { renamingSession = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename session"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                YuyuDialogTextField(
                    value = renameText,
                    onValueChange = { renameText = it },
                    placeholder = YuyuStrings.t("Session name"),
                    singleLine = true,
                )
            },
            dismissButton = {
                TextButton(onClick = { renamingSession = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        host.renameSession(target.id, renameText)
                        renamingSession = null
                    },
                ) {
                    Text(YuyuStrings.t("Save"), color = colors.control)
                }
            },
        )
    }

    // Delete session confirmation triggering RowDust dissolve
    pendingDeleteSession?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingDeleteSession = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete session?"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.tf("This permanently deletes \"%@\".", target.displayTitle),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteSession = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val sid = target.id
                        pendingDeleteSession = null
                        if (dustCoordinator != null) {
                            dustCoordinator.deleteSession(host, sid, context)
                        } else {
                            host.deleteSession(sid)
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.danger)
                }
            },
        )
    }

    // Delete task confirmation triggering RowDust dissolve
    pendingDeleteTask?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingDeleteTask = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete task?"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.tf("This permanently deletes \"%@\".", target.title),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteTask = null }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val tid = target.id
                        pendingDeleteTask = null
                        if (dustCoordinator != null) {
                            dustCoordinator.deleteTask(host, tid, context)
                        } else {
                            host.deleteTask(tid)
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.danger)
                }
            },
        )
    }

    pendingStopTask?.let { target ->
        val localeKey = if (YuyuStrings.isChinese()) "zh-CN" else "en"
        val activeStepName = remember(target, localeKey) {
            resolveActiveWorkflowStepName(target, localeKey = localeKey)
        }
        StopWorkflowConfirmDialog(
            taskTitle = target.title.ifBlank { target.workflowName },
            activeStepName = activeStepName,
            onDismiss = { pendingStopTask = null },
            onConfirm = {
                val tid = target.id
                pendingStopTask = null
                scope.launch {
                    if (app.hostById(host.id) !== host || !host.isOnline ||
                        host.state.value.tasks.none { it.id == tid && it.isActiveWorkflowTask }
                    ) return@launch
                    runCatchingActive { host.stopWorkflow(tid) }
                        .onSuccess { stopped ->
                            if (stopped == null) return@onSuccess
                            host.scheduleRefresh()
                            app.showToast(YuyuStrings.t("Workflow stopped"))
                        }
                        .onFailure { err ->
                            app.showToast(err.message ?: YuyuStrings.t("Something went wrong"))
                        }
                }
            },
        )
    }
}

// ============================================================================
// Centered dual-line top bar + in-place project quick switcher (#128)
// ============================================================================

/** 隔离跨主机待审批计数订阅的项目页返回按钮，避免其他电脑流式更新引起整页项目列表重组。 */
@Composable
private fun ProjectWaitingElsewhereBackButton(
    app: AppModel,
    currentHostId: String,
    activePath: String?,
    onClick: () -> Unit,
) {
    val hosts by app.state.collectSliceAsState { it.hosts }
    var waitingElsewhere = 0
    for (h in hosts) {
        val count by h.state.collectSliceAsState(currentHostId, activePath) { st ->
            val total = st.cachedPermissionCount()
            if (st.id == currentHostId) {
                val local = st.cachedPermissionCount(
                    inProject = activePath,
                    noProjectOnly = activePath == null,
                )
                maxOf(0, total - local)
            } else {
                total
            }
        }
        waitingElsewhere += count
    }
    SessionBackButton(
        otherWaitingCount = waitingElsewhere,
        onClick = onClick,
    )
}

@Composable
private fun ProjectTopBar(
    app: AppModel,
    hostId: String,
    hostState: HostUiState,
    project: Project?,
    pinSpec: PinMenuSpec?,
    currentSessionSort: SessionSort,
    isRepo: Boolean,
    sessionCount: Int,
    hasTitleMenu: Boolean,
    switcherChoices: List<HomeProject>,
    activePath: String?,
    switcherMenuOpen: Boolean,
    onSwitcherMenuChange: (Boolean) -> Unit,
    onSwitchProject: (String?) -> Unit,
    onEditProject: () -> Unit,
    onPickProjectPinPlace: (PinPlace) -> Unit,
    onUnpinProject: () -> Unit,
    onChangeSessionSort: (SessionSort) -> Unit,
    botsAtWork: List<ProjectBotWorkItem>,
    onOpenActiveBots: () -> Unit,
    moreMenuOpen: Boolean,
    onMoreMenuChange: (Boolean) -> Unit,
    online: Boolean,
    hasPanelSession: Boolean,
    worktreesCount: Int,
    onBack: () -> Unit,
    onOpenPanel: (SessionPanelKind) -> Unit,
    onImportSessions: () -> Unit,
    onOpenTerminal: () -> Unit,
    onOpenWorktreeSettings: () -> Unit,
    onOpenWorktrees: () -> Unit,
    onArchiveProject: () -> Unit,
    onRemoveProject: () -> Unit,
) {
    val colors = Palette.colors
    var switcherEverOpened by remember { mutableStateOf(false) }
    var moreMenuEverOpened by remember { mutableStateOf(false) }
    var sortMenuOpen by remember { mutableStateOf(false) }
    var pinPlacesOpen by remember { mutableStateOf(false) }
    if (switcherMenuOpen) switcherEverOpened = true
    if (moreMenuOpen) moreMenuEverOpened = true
    val duplicateNames = remember(switcherChoices) {
        switcherChoices.mapNotNull { it.project }
            .groupBy { it.name }
            .filterValues { it.size > 1 }
            .keys
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .topSafeInsetPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val tabletSidebarToggle = LocalTabletSidebarToggle.current
            val tabletSidebarOpen = LocalTabletSidebarOpen.current
            val tabletSidebarDocked = LocalTabletSidebarDocked.current
            val tabletDetailHasBack = LocalTabletDetailHasBack.current
            if (tabletSidebarToggle != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    TabletSidebarToggleButton(
                        isOpen = tabletSidebarOpen,
                        onClick = tabletSidebarToggle,
                    )
                    if (!tabletSidebarDocked || tabletDetailHasBack) {
                        ProjectWaitingElsewhereBackButton(
                            app = app,
                            currentHostId = hostId,
                            activePath = activePath,
                            onClick = onBack,
                        )
                    }
                }
            } else {
                ProjectWaitingElsewhereBackButton(
                    app = app,
                    currentHostId = hostId,
                    activePath = activePath,
                    onClick = onBack,
                )
            }

            // Centered dual-line title + in-place quick switcher DropdownMenu
            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable(enabled = hasTitleMenu) { onSwitcherMenuChange(true) }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (project != null) {
                            ProjectIconMark(
                                icon = project.icon,
                                size = 16.dp,
                                isRepository = isRepo,
                            )
                        } else {
                            DashedFolderMark(size = 16.dp, color = colors.iconInk)
                        }
                        Text(
                            text = project?.name ?: YuyuStrings.t("No project"),
                            style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 180.dp),
                        )
                        if (hasTitleMenu) {
                            Box(
                                modifier = Modifier
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(colors.selected),
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 11.dp, tint = colors.ink2)
                            }
                        }
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        HostSystemIcon(system = hostState.platform, size = 11.dp, tint = colors.ink3)
                        Text(
                            text = "${hostState.name} · ${YuyuStrings.tf("%d sessions", sessionCount)}",
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                if (switcherEverOpened || switcherMenuOpen) {
                    DropdownMenu(
                        expanded = switcherMenuOpen,
                        onDismissRequest = { onSwitcherMenuChange(false) },
                    ) {
                    switcherChoices.forEach { choice ->
                        val choicePath = choice.project?.path
                        val isCurrent = choicePath == activePath
                        val sessLabel = YuyuStrings.tf("%d sessions", choice.nodes.size)
                        val subtitle = if (choice.project != null && choice.project.name in duplicateNames) {
                            "${shortenPath(choice.project.path)} · $sessLabel"
                        } else {
                            sessLabel
                        }
                        DropdownMenuItem(
                            text = {
                                Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                    Text(
                                        text = choice.displayName,
                                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = subtitle,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            },
                            leadingIcon = {
                                if (choice.project != null) {
                                    ProjectIconMark(
                                        icon = choice.project.icon,
                                        size = 16.dp,
                                        isRepository = choice.project.isRepository,
                                    )
                                } else {
                                    DashedFolderMark(size = 16.dp, color = colors.iconInk)
                                }
                            },
                            trailingIcon = if (isCurrent) {
                                { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                            } else null,
                            onClick = {
                                onSwitcherMenuChange(false)
                                onSwitchProject(choicePath)
                            },
                        )
                    }
                    if (project != null) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Edit project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                            leadingIcon = { YuyuIconView(icon = YuyuIcon.Edit, size = 16.dp, tint = colors.ink) },
                            enabled = online,
                            onClick = {
                                onSwitcherMenuChange(false)
                                onEditProject()
                            },
                        )
                    }
                    }
                }
            }

            // Trailing: active Bots glass avatar + unified `…` glass button
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                botsAtWork.firstOrNull()?.let { first ->
                    val botInteraction = remember { MutableInteractionSource() }
                    val indication = LocalIndication.current
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clickable(
                                interactionSource = botInteraction,
                                indication = null,
                                onClick = onOpenActiveBots,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .yuyuPressScale(pressedScale = 0.92f, interactionSource = botInteraction),
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(38.dp)
                                    .yuyuGlass(
                                        shape = CircleShape,
                                        style = YuyuGlassStyle.Surface,
                                        hazeState = null,
                                        shadowElevation = 4.dp,
                                    )
                                    .indication(interactionSource = botInteraction, indication = indication),
                                contentAlignment = Alignment.Center,
                            ) {
                                BotAvatarView(
                                    avatar = first.bot.avatar,
                                    name = first.bot.name,
                                    size = 28.dp,
                                    botId = first.bot.id,
                                    host = first.home,
                                )
                            }
                            if (botsAtWork.size > 1) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.BottomEnd)
                                        .offset(x = 3.dp, y = 2.dp)
                                        .size(16.dp)
                                        .clip(CircleShape)
                                        .background(colors.control),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = botsAtWork.size.toString(),
                                        style = YuyuType.tag.copy(fontSize = 9.sp, fontWeight = FontWeight.Bold),
                                        color = colors.onFill,
                                    )
                                }
                            } else {
                                TypingDotsCapsule(
                                    modifier = Modifier
                                        .align(Alignment.BottomEnd)
                                        .offset(x = 3.dp, y = 2.dp),
                                )
                            }
                        }
                    }
                }

                Box {
                    YuyuGlassIconButton(
                        icon = YuyuIcon.More,
                        contentDescription = YuyuStrings.t("More"),
                        onClick = { onMoreMenuChange(true) },
                        tint = colors.ink2,
                        hazeState = null,
                    )

                    if (moreMenuEverOpened || moreMenuOpen) {
                        DropdownMenu(
                            expanded = moreMenuOpen,
                            onDismissRequest = { onMoreMenuChange(false) },
                        ) {
                            if (pinSpec != null) {
                                PinMenuDropdownEntry(
                                    spec = pinSpec,
                                    enabled = online,
                                    onDismissParent = { onMoreMenuChange(false) },
                                    onOpenPlaces = { pinPlacesOpen = true },
                                    onPickPlace = onPickProjectPinPlace,
                                    onUnpin = onUnpinProject,
                                )
                            }
                            DropdownMenuItem(
                                text = {
                                    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                        Text(YuyuStrings.t("Sort by"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink)
                                        Text(sessionSortLabel(currentSessionSort), style = YuyuType.facts, color = colors.ink3)
                                    }
                                },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Sort, size = 16.dp, tint = colors.ink) },
                                trailingIcon = { YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint) },
                                enabled = online,
                                onClick = {
                                    onMoreMenuChange(false)
                                    sortMenuOpen = true
                                },
                            )
                            if (project != null) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Files"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Folder, size = 16.dp, tint = colors.ink) },
                                    enabled = online,
                                    onClick = {
                                        onMoreMenuChange(false)
                                        onOpenPanel(SessionPanelKind.Files)
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Changes"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Branch, size = 16.dp, tint = colors.ink) },
                                    enabled = online,
                                    onClick = {
                                        onMoreMenuChange(false)
                                        onOpenPanel(SessionPanelKind.Changes)
                                    },
                                )
                                if (hasPanelSession) {
                                    DropdownMenuItem(
                                        text = { Text(YuyuStrings.t("Artifacts"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Artifacts, size = 16.dp, tint = colors.ink) },
                                        enabled = online,
                                        onClick = {
                                            onMoreMenuChange(false)
                                            onOpenPanel(SessionPanelKind.Artifacts)
                                        },
                                    )
                                }
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Import sessions…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Download, size = 16.dp, tint = colors.ink) },
                                    enabled = online && !project.missing,
                                    onClick = {
                                        onMoreMenuChange(false)
                                        onImportSessions()
                                    },
                                )
                                if (hostState.terminalAllowed && hasPanelSession) {
                                    DropdownMenuItem(
                                        text = { Text(YuyuStrings.t("Open in terminal"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Terminal, size = 16.dp, tint = colors.ink) },
                                        enabled = online && !project.missing,
                                        onClick = {
                                            onMoreMenuChange(false)
                                            onOpenTerminal()
                                        },
                                    )
                                }
                                if (isRepo) {
                                    DropdownMenuItem(
                                        text = { Text(YuyuStrings.t("Worktree settings…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                        leadingIcon = { YuyuIconView(icon = YuyuIcon.GitFork, size = 16.dp, tint = colors.ink) },
                                        enabled = online && !project.missing,
                                        onClick = {
                                            onMoreMenuChange(false)
                                            onOpenWorktreeSettings()
                                        },
                                    )
                                }
                                if (worktreesCount > 0) {
                                    DropdownMenuItem(
                                        text = { Text(YuyuStrings.t("Worktrees"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Branch, size = 16.dp, tint = colors.ink) },
                                        onClick = {
                                            onMoreMenuChange(false)
                                            onOpenWorktrees()
                                        },
                                    )
                                }
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Edit project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Edit, size = 16.dp, tint = colors.ink) },
                                    enabled = online,
                                    onClick = {
                                        onMoreMenuChange(false)
                                        onEditProject()
                                    },
                                )
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Archive project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                                    enabled = online,
                                    onClick = {
                                        onMoreMenuChange(false)
                                        onArchiveProject()
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Remove project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.danger) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 16.dp, tint = colors.danger) },
                                    enabled = online,
                                    onClick = {
                                        onMoreMenuChange(false)
                                        onRemoveProject()
                                    },
                                )
                            }
                        }
                    }

                    if (pinPlacesOpen && pinSpec is PinMenuSpec.Places) {
                        PinPlacesDropdownMenu(
                            expanded = pinPlacesOpen,
                            spec = pinSpec,
                            hostName = hostState.name,
                            onDismiss = { pinPlacesOpen = false },
                            onPickPlace = onPickProjectPinPlace,
                            onUnpin = onUnpinProject,
                        )
                    }

                    if (sortMenuOpen) {
                        DropdownMenu(
                            expanded = sortMenuOpen,
                            onDismissRequest = { sortMenuOpen = false },
                        ) {
                            listOf(
                                SessionSort.ACTIVITY to YuyuStrings.t("Recent activity"),
                                SessionSort.CREATED to YuyuStrings.t("Created"),
                                SessionSort.NAME to YuyuStrings.t("Name"),
                                SessionSort.CUSTOM to YuyuStrings.t("Custom"),
                            ).forEach { (option, label) ->
                                DropdownMenuItem(
                                    text = { Text(label, style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                    trailingIcon = if (currentSessionSort == option) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        sortMenuOpen = false
                                        onChangeSessionSort(option)
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

// ============================================================================
// Project session & task rows with RowDust anchors and RequestStore previews
// ============================================================================

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ProjectTreeNodeItem(
    app: AppModel,
    node: HomeNode,
    showComputerPlace: Boolean,
    online: Boolean,
    expanded: Boolean,
    nowMs: Long,
    requestSnapshot: RequestStore.Snapshot,
    openedSwipeKey: String?,
    onOpenedSwipeKeyChange: (String?) -> Unit,
    onToggleExpand: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenSessionPinPlaces: (SessionSummary) -> Unit,
    onPinSessionDirect: (SessionSummary, PinPlace?) -> Unit,
    onMarkSessionReadToggle: (SessionSummary) -> Unit,
    onRenameSession: (SessionSummary) -> Unit,
    onArchiveSessionAll: (SessionSummary) -> Unit,
    onArchiveSessionOnly: (SessionSummary) -> Unit,
    onDeleteSession: (SessionSummary) -> Unit,
    onOpenTaskPinPlaces: (TaskSummary) -> Unit,
    onPinTaskDirect: (TaskSummary, PinPlace?) -> Unit,
    onArchiveTask: (TaskSummary) -> Unit,
    onStopTask: ((TaskSummary) -> Unit)? = null,
    onDeleteTask: (TaskSummary) -> Unit,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val session = node.session
    val task = node.task
    val canPinSession = session != null &&
        session.parentId == null &&
        !session.isBotWork &&
        !session.isBotMain
    val sessionPinSpec = remember(
        session?.id,
        session?.scratch,
        session?.pinnedAt,
        session?.pinScope,
        showComputerPlace,
        node.hostState.supportsSidebarPins,
    ) {
        if (session != null && canPinSession) {
            buildPinMenuSpec(
                kind = if (session.scratch) PinTargetKind.SCRATCH_SESSION else PinTargetKind.SESSION,
                isPinned = session.isPinned,
                rawScope = session.pinScope,
                showComputerPlace = showComputerPlace,
                hostSupportsSidebarPins = node.hostState.supportsSidebarPins,
            )
        } else {
            null
        }
    }
    val taskPinSpec = remember(
        task?.id,
        task?.pinnedAt,
        task?.pinScope,
        showComputerPlace,
        node.hostState.supportsSidebarPins,
    ) {
        task?.let { t ->
            buildPinMenuSpec(
                kind = PinTargetKind.TASK,
                isPinned = t.isPinned,
                rawScope = t.pinScope,
                showComputerPlace = showComputerPlace,
                hostSupportsSidebarPins = node.hostState.supportsSidebarPins,
            )
        }
    }
    val cachedSwarmSnapshot = session?.let { SwarmUiCoordinator.cachedSnapshot(node.host.id, it.id) }
    val swarmMembers = remember(session, cachedSwarmSnapshot, node.subagents) {
        if (session == null) {
            emptyList()
        } else {
            val hasSwarm = session.swarm != null || cachedSwarmSnapshot != null
            deriveSwarmSidebarMembers(
                hasSwarm = hasSwarm,
                snapshot = cachedSwarmSnapshot,
                subagents = node.subagents,
            )
        }
    }
    val isWorktree = session?.worktree?.isLive == true
    val isMuted = session != null && session.id in node.host.cachedNotificationChoices.muted
    val dustKey = when {
        session != null -> DustKey.session(node.host.id, session.id)
        task != null -> DustKey.task(node.host.id, task.id)
        else -> node.id
    }
    var menuOpen by remember(node.id) { mutableStateOf(false) }
    var menuEverOpened by remember(node.id) { mutableStateOf(false) }
    var pinPlacesMenuOpen by remember(node.id) { mutableStateOf(false) }
    val latestOnOpenSessionPinPlaces by rememberUpdatedState(onOpenSessionPinPlaces)
    val latestOnMarkSessionReadToggle by rememberUpdatedState(onMarkSessionReadToggle)
    val latestOnArchiveSessionAll by rememberUpdatedState(onArchiveSessionAll)
    val latestOnDeleteSession by rememberUpdatedState(onDeleteSession)
    val latestOnOpenTaskPinPlaces by rememberUpdatedState(onOpenTaskPinPlaces)
    val latestOnArchiveTask by rememberUpdatedState(onArchiveTask)
    val latestOnDeleteTask by rememberUpdatedState(onDeleteTask)

    val pinLabel = YuyuStrings.t("Pin")
    val readLabel = if (session != null) {
        if (session.isUnread) YuyuStrings.t("Read (mark read)") else YuyuStrings.t("Unread")
    } else {
        ""
    }
    val leadingActions = remember(session, task, canPinSession, pinLabel, readLabel, colors.info, colors.control) {
        if (session != null) {
            buildList {
                if (canPinSession) {
                    add(
                        SwipeRowAction(
                            icon = YuyuIcon.Pin,
                            label = pinLabel,
                            backgroundColor = colors.info,
                            onClick = { latestOnOpenSessionPinPlaces(session) },
                        ),
                    )
                }
                add(
                    SwipeRowAction(
                        icon = YuyuIcon.CheckDouble,
                        label = readLabel,
                        backgroundColor = colors.control,
                        onClick = { latestOnMarkSessionReadToggle(session) },
                    ),
                )
            }
        } else if (task != null) {
            listOf(
                SwipeRowAction(
                    icon = YuyuIcon.Pin,
                    label = pinLabel,
                    backgroundColor = colors.info,
                    onClick = { latestOnOpenTaskPinPlaces(task) },
                ),
            )
        } else {
            emptyList()
        }
    }

    val archiveLabel = YuyuStrings.t("Archive")
    val deleteLabel = YuyuStrings.t("Delete")
    val trailingActions = remember(session, task, archiveLabel, deleteLabel, colors.info, colors.danger) {
        listOf(
            SwipeRowAction(
                icon = YuyuIcon.Archive,
                label = archiveLabel,
                backgroundColor = colors.info,
                onClick = {
                    if (session != null) latestOnArchiveSessionAll(session)
                    else if (task != null) latestOnArchiveTask(task)
                },
            ),
            SwipeRowAction(
                icon = YuyuIcon.Trash,
                label = deleteLabel,
                backgroundColor = colors.danger,
                onClick = {
                    if (session != null) latestOnDeleteSession(session)
                    else if (task != null) latestOnDeleteTask(task)
                },
            ),
        )
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        SwipeRevealRow(
            itemKey = "pnode_${node.id}",
            openedKey = openedSwipeKey,
            onOpenedKeyChange = onOpenedSwipeKeyChange,
            leadingActions = leadingActions,
            trailingActions = trailingActions,
            contentBackground = colors.app,
            idleBackground = Color.Transparent,
            modifier = Modifier.dustAnchor(key = dustKey, part = DustPart.Primary, background = colors.app),
        ) { isRevealed, close ->
            Box {
                val asker = node.askerSession()
                val waitingAsk = asker?.let { s ->
                    requestSnapshot.waitingRequestsFor(node.host.id, s.id).firstOrNull()
                }
                val suggestion = asker?.let { s ->
                    requestSnapshot.suggestionFor(node.host.id, s.id)
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .swipeRevealSemantics()
                        .combinedClickable(
                            onClick = {
                                if (isRevealed || openedSwipeKey != null) {
                                    close()
                                    onOpenedSwipeKeyChange(null)
                                } else if (session != null) {
                                    onOpenSession(session.id)
                                } else if (task != null) {
                                    onOpenTask(task.id)
                                }
                            },
                            onLongClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                menuEverOpened = true
                                menuOpen = true
                            },
                        )
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    // Leading agent / task mark with corner AskDot or TypingBadge
                    Box {
                        if (task != null) {
                            WorkflowSegmentedRing(
                                steps = task.toSegmentStates(),
                                size = 30.dp,
                                strokeWidth = 3.dp,
                            )
                        } else if (session != null) {
                            SessionAgentBubble(session.agentId)
                        }
                        if (node.needsYou) {
                            AttentionDot(
                                size = 9.dp,
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .offset(x = 3.dp, y = (-3).dp),
                            )
                        } else if (node.running) {
                            TypingDotsCapsule(
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .offset(x = 5.dp, y = 4.dp),
                            )
                        }
                    }

                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        val showUnread = node.showsUnreadIndicator(expanded = expanded)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = node.title,
                                style = YuyuType.rowTitle.copy(
                                    fontWeight = if (showUnread || node.needsYou) FontWeight.SemiBold else FontWeight.Medium,
                                ),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (isWorktree) {
                                YuyuIconView(icon = YuyuIcon.GitFork, size = 12.dp, tint = colors.faint)
                            }
                            if (isMuted) {
                                YuyuIconView(icon = YuyuIcon.BellOff, size = 12.dp, tint = colors.faint)
                            }
                            if (node.pinnedAt != null) {
                                YuyuIconView(icon = YuyuIcon.Pin, size = 12.dp, tint = colors.faint)
                            }
                            if (node.updatedAt > 0.0) {
                                Text(
                                    text = if (node.needsYou || node.running) {
                                        formatShortAgo(node.updatedAt, nowMs)
                                    } else {
                                        formatRelativeClock(node.updatedAt, nowMs)
                                    },
                                    style = YuyuType.facts.tabular,
                                    color = colors.ink3,
                                )
                            }
                            if (showUnread) {
                                Box(
                                    modifier = Modifier
                                        .size(7.dp)
                                        .clip(CircleShape)
                                        .background(colors.control),
                                )
                            }
                        }

                        // Second line: exact pending ask from RequestStore > running plan > branch/status
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            when {
                                node.needsYou -> {
                                    val askIcon = when {
                                        suggestion != null -> YuyuIcon.Workflow
                                        waitingAsk != null -> requestIcon(waitingAsk)
                                        else -> YuyuIcon.Clock
                                    }
                                    val askText = when {
                                        suggestion != null -> YuyuStrings.tf(
                                            "Suggests a workflow: %@",
                                            suggestion.title ?: suggestion.task,
                                        )
                                        waitingAsk != null -> requestHeadline(waitingAsk)
                                        else -> YuyuStrings.t("Waiting for you (board)")
                                    }
                                    YuyuIconView(icon = askIcon, size = 13.dp, tint = colors.attDot)
                                    Text(
                                        text = askText,
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.att,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                node.running -> {
                                    val plan = session?.activeRunPlan()
                                    val runningText = when {
                                        plan != null -> YuyuStrings.tf("Running · Step %d/%d", plan.number, plan.total)
                                        task != null -> {
                                            val cur = task.steps.firstOrNull { it.state == StepState.RUNNING }?.name
                                            if (!cur.isNullOrBlank()) cur else YuyuStrings.t("Running")
                                        }
                                        else -> YuyuStrings.t("Running")
                                    }
                                    Text(
                                        text = runningText,
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                session != null && node.waitsOnBackground -> {
                                    Text(
                                        text = BackgroundWords.of(session).orEmpty(),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                session?.lastTurn?.reason == LastTurn.Reason.LIMIT -> {
                                    val lim = session.lastTurn?.limit
                                    val label = lim?.let { localizedPlanLimitLabel(it.label, it.window) }
                                        ?.takeIf { it.isNotBlank() }
                                        ?: YuyuStrings.t("Subscription plan")
                                    val reset = lim?.resetsAt?.let { formatLimitResetShort(it, nowMs) }
                                    Text(
                                        text = if (reset != null) "${YuyuStrings.tf("%@ limit", label)} · $reset"
                                        else YuyuStrings.tf("%@ limit reached", label),
                                        style = YuyuType.facts,
                                        color = colors.danger,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                session?.lastTurn?.reason == LastTurn.Reason.FAILED -> {
                                    Text(
                                        text = session.lastTurn?.shownError?.takeIf { it.isNotBlank() }
                                            ?: YuyuStrings.t("Failed"),
                                        style = YuyuType.facts,
                                        color = colors.danger,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                task?.status == TaskStatus.CANCELLED -> {
                                    Text(
                                        text = YuyuStrings.t("Stopped"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                node.isInterrupted -> {
                                    YuyuIconView(icon = YuyuIcon.AlertCircle, size = 12.dp, tint = colors.warning)
                                    Text(
                                        text = YuyuStrings.t("Interrupted"),
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.warning,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                                else -> {
                                    val branch = session?.branch ?: task?.branch
                                    if (!branch.isNullOrBlank()) {
                                        YuyuIconView(icon = YuyuIcon.Branch, size = 12.dp, tint = colors.ink3)
                                        Text(
                                            text = branch,
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                    } else {
                                        Text(
                                            text = node.hostState.agentName(session?.agentId),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                            }

                            if (session != null) {
                                SubagentCountBadge(app = app, host = node.host, sessionId = session.id, onNavigate = onNavigate)
                            }

                            if (node.children.isNotEmpty()) {
                                HomeNodeExpandPill(
                                    count = node.children.size,
                                    expanded = expanded,
                                    isTask = node.isTask,
                                    compact = false,
                                    onToggle = onToggleExpand,
                                )
                            }
                        }
                    }
                }

                // Full iOS-parity session/task long-press context menu
                if (menuEverOpened || menuOpen) {
                    DropdownMenu(
                        expanded = menuOpen,
                        onDismissRequest = { menuOpen = false },
                    ) {
                        if (session != null) {
                            HomeSessionContextMenuItems(
                                app = app,
                                host = node.host,
                                session = session,
                                showComputerPlace = showComputerPlace,
                                hasKids = node.children.any { it.session != null },
                                online = online,
                                onDismiss = { menuOpen = false },
                                onNavigate = onNavigate,
                                onOpenPinPlaces = { pinPlacesMenuOpen = true },
                                onPinDirect = { place -> onPinSessionDirect(session, place) },
                                onMarkReadToggle = { onMarkSessionReadToggle(session) },
                                onRename = { onRenameSession(session) },
                                onArchiveAll = { onArchiveSessionAll(session) },
                                onArchiveOnlyThis = { onArchiveSessionOnly(session) },
                                onDelete = { onDeleteSession(session) },
                            )
                        } else if (task != null) {
                            if (taskPinSpec != null) {
                                PinMenuDropdownEntry(
                                    spec = taskPinSpec,
                                    enabled = online,
                                    onDismissParent = { menuOpen = false },
                                    onOpenPlaces = { pinPlacesMenuOpen = true },
                                    onPickPlace = { place -> onPinTaskDirect(task, place) },
                                    onUnpin = { onPinTaskDirect(task, null) },
                                )
                            }
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Archive"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                                onClick = {
                                    menuOpen = false
                                    onArchiveTask(task)
                                },
                            )
                            if (task.status == TaskStatus.RUNNING && onStopTask != null) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            YuyuStrings.t("Stop workflow…"),
                                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                            color = colors.dangerStrong,
                                        )
                                    },
                                    leadingIcon = {
                                        YuyuIconView(icon = YuyuIcon.StopCircle, size = 16.dp, tint = colors.dangerStrong)
                                    },
                                    enabled = online,
                                    onClick = {
                                        menuOpen = false
                                        onStopTask(task)
                                    },
                                )
                            }
                            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Delete…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.danger) },
                                leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 16.dp, tint = colors.danger) },
                                onClick = {
                                    menuOpen = false
                                    onDeleteTask(task)
                                },
                            )
                        }
                    }
                }
                if (pinPlacesMenuOpen && session != null && sessionPinSpec is PinMenuSpec.Places) {
                    PinPlacesDropdownMenu(
                        expanded = pinPlacesMenuOpen,
                        spec = sessionPinSpec,
                        hostName = node.hostState.name,
                        onDismiss = { pinPlacesMenuOpen = false },
                        onPickPlace = { place -> onPinSessionDirect(session, place) },
                        onUnpin = { onPinSessionDirect(session, null) },
                    )
                }
                if (pinPlacesMenuOpen && task != null && taskPinSpec is PinMenuSpec.Places) {
                    PinPlacesDropdownMenu(
                        expanded = pinPlacesMenuOpen,
                        spec = taskPinSpec,
                        hostName = node.hostState.name,
                        onDismiss = { pinPlacesMenuOpen = false },
                        onPickPlace = { place -> onPinTaskDirect(task, place) },
                        onUnpin = { onPinTaskDirect(task, null) },
                    )
                }
            }
        }

        // Swarm member rows under a Coordinator session
        if (swarmMembers.isNotEmpty() && session != null) {
            SwarmSidebarMemberRows(
                members = swarmMembers,
                indentStart = 44.dp,
                onSelectMember = { member ->
                    val targetSid = member.sessionId
                    if (targetSid != null) {
                        onOpenSession(targetSid)
                    } else {
                        SwarmUiCoordinator.setFocus(cachedSwarmSnapshot?.id ?: session.id, member.name)
                        onOpenSession(session.id)
                    }
                },
            )
        }

        // Expandable child rows ("Started here", workflow steps, and sub-sessions), anchored as DustPart.Children
        if (node.children.isNotEmpty()) {
            HomeExpandableChildRows(
                app = app,
                node = node,
                expanded = expanded,
                showComputerPlace = showComputerPlace,
                online = online,
                dustKey = dustKey,
                indentStart = 42.dp,
                indentEnd = 16.dp,
                onNavigate = onNavigate,
                onOpenSession = { targetHostId, sid ->
                    if (targetHostId == node.host.id) {
                        onOpenSession(sid)
                    } else {
                        onNavigate(openChildSessionRoute(targetHostId, sid))
                    }
                },
                onOpenTask = onOpenTask,
                onMarkSessionReadToggle = onMarkSessionReadToggle,
                onRenameSession = onRenameSession,
                onArchiveSessionAll = onArchiveSessionAll,
                onArchiveSessionOnly = onArchiveSessionOnly,
                onDeleteSession = onDeleteSession,
            )
        }
    }
}

@Composable
private fun ProjectSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Search, size = 15.dp, tint = colors.ink3)
            Box(modifier = Modifier.weight(1f)) {
                if (query.isEmpty()) {
                    Text(
                        text = placeholder,
                        style = YuyuType.facts,
                        color = colors.faint,
                        maxLines = 1,
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = YuyuType.facts.copy(color = colors.ink),
                    cursorBrush = SolidColor(colors.control),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (query.isNotEmpty()) {
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .clickable { onQueryChange("") },
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Close, size = 11.dp, tint = colors.ink3)
                }
            }
        }
    }
}

@Composable
private fun ProjectArchivedFootRow(
    count: Int,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Column(modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) {
        HorizontalDivider(
            thickness = 0.5.dp,
            color = colors.line,
            modifier = Modifier.padding(horizontal = 20.dp),
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onClick)
                .padding(horizontal = 20.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Archive, size = 18.dp, tint = colors.iconInk)
            Text(
                text = YuyuStrings.t("Archived sessions"),
                style = YuyuType.body,
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = count.toString(),
                style = YuyuType.facts.tabular,
                color = colors.ink3,
            )
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
        }
    }
}

@Composable
private fun ProjectNewSessionBar(
    title: String,
    agentBadge: Pair<String, String>?,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val interactionSource = remember { MutableInteractionSource() }
    val indication = LocalIndication.current

    Box(
        modifier = modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.5f)
            .yuyuPressScale(
                pressedScale = 0.97f,
                enabled = enabled,
                interactionSource = interactionSource,
            )
            .yuyuGlass(
                shape = CircleShape,
                style = YuyuGlassStyle.Tray,
            )
            .indication(interactionSource = interactionSource, indication = indication)
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                enabled = enabled,
                onClick = onClick,
            ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .padding(start = 18.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.NewSession, size = 19.dp, tint = colors.ink2)
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 15.5.sp),
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (agentBadge != null) {
                Row(
                    modifier = Modifier
                        .height(38.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    AgentMark(agentId = agentBadge.first, size = 15.dp)
                    Text(
                        text = agentBadge.second,
                        style = YuyuType.buttonSmall,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 148.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ProjectBotsAtWorkSheet(
    host: HostModel,
    projectName: String,
    items: List<ProjectBotWorkItem>,
    onDismiss: () -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenBot: (hostId: String, botId: String) -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Active Bots"),
                    style = YuyuType.navTitle.copy(fontSize = 16.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onDismiss) {
                    Text(YuyuStrings.t("Done"), color = colors.control)
                }
            }
            if (items.isEmpty()) {
                Text(
                    text = YuyuStrings.tf("Active Bot tasks in %@ appear here.", projectName),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            } else {
                items.forEach { item ->
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        cornerRadius = 16.dp,
                        borderColor = colors.lineSubtle,
                        padding = PaddingValues(14.dp),
                    ) {
                        Column(
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(11.dp),
                            ) {
                                BotAvatarView(
                                    avatar = item.bot.avatar,
                                    name = item.bot.name,
                                    size = 40.dp,
                                    botId = item.bot.id,
                                    host = item.home,
                                )
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            text = item.bot.name,
                                            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.ink,
                                            maxLines = 1,
                                        )
                                        if (item.summary.isWaitingUser) {
                                            Text(
                                                text = YuyuStrings.t("Needs you"),
                                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.att,
                                            )
                                        } else {
                                            DotMatrix(size = 11.dp, color = colors.fox)
                                        }
                                    }
                                    Text(
                                        text = item.summary.displayTitle,
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                YuyuButton(
                                    text = YuyuStrings.t("View work session"),
                                    icon = YuyuIcon.External,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = { onOpenSession(item.summary.id) },
                                )
                                YuyuButton(
                                    text = YuyuStrings.tf("Open %@", item.bot.name),
                                    style = YuyuButtonStyle.Ghost,
                                    compact = true,
                                    onClick = { onOpenBot(item.home.id, item.bot.id) },
                                )
                            }
                        }
                    }
                }
                Text(
                    text = YuyuStrings.t("Bot work sessions are read-only. Tell the Bot from its page or the session footer to steer."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
        }
    }
}

// ============================================================================
// Dedicated Worktree settings & Worktrees subpages
// ============================================================================

/** Dedicated Worktree settings page (matches iOS `WorktreeSettingsPage.swift`). */
@Composable
fun ProjectWorktreeSettingsScreen(
    host: HostModel,
    projectPath: String,
    onBack: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    val project = remember(hostState.projects, projectPath) {
        hostState.projects.firstOrNull { it.path == projectPath }
    }
    val online = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val allowed = hostState.terminalAllowed

    var loaded by remember { mutableStateOf<ProjectWorktreeSettings?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableStateOf(0) }
    var branchTemplate by remember { mutableStateOf("") }
    var copyText by remember { mutableStateOf("") }
    var setupCmd by remember { mutableStateOf("") }
    var waitForSetup by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(projectPath, attempt) {
        loadError = null
        runCatchingActive { host.client.worktreeSettings(projectPath) }
            .onSuccess { settings ->
                loaded = settings
                branchTemplate = settings.branchTemplate
                copyText = settings.copy.joinToString("\n")
                setupCmd = settings.setup.orEmpty()
                waitForSetup = settings.waitForSetup
            }
            .onFailure { err ->
                loadError = err.message ?: YuyuStrings.t("Could not load worktree settings")
            }
    }

    val fieldsDisabled = loaded == null || !allowed || saving || !online

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .topSafeInsetPadding()
            .navigationBarsPadding(),
    ) {
        // Top bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SessionBackButton(otherWaitingCount = 0, onClick = onBack)
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 8.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Worktree settings"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = 1,
                )
                Text(
                    text = project?.name ?: hostState.projectName(projectPath),
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (allowed && loaded != null) {
                if (saving) {
                    DotMatrix(size = 14.dp, color = colors.ink3, modifier = Modifier.padding(end = 14.dp))
                } else {
                    TextButton(
                        enabled = !fieldsDisabled,
                        onClick = {
                            saving = true
                            saveError = null
                            val next = ProjectWorktreeSettings(
                                branchTemplate = branchTemplate.trim().ifEmpty { ProjectWorktreeSettings.DEFAULT_TEMPLATE },
                                copy = copyText.lines().map { it.trim() }.filter { it.isNotEmpty() },
                                setup = setupCmd.trim().ifEmpty { null },
                                waitForSetup = waitForSetup,
                            )
                            scope.launch {
                                runCatching { host.client.setWorktreeSettings(projectPath, next) }
                                    .onSuccess {
                                        saving = false
                                        onBack()
                                    }
                                    .onFailure { err ->
                                        saving = false
                                        saveError = err.message ?: YuyuStrings.t("Could not save worktree settings")
                                    }
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Save"), color = if (fieldsDisabled) colors.faint else colors.control)
                    }
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            when {
                loadError != null -> {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        padding = PaddingValues(16.dp),
                    ) {
                        Column(
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(text = loadError!!, style = YuyuType.body, color = colors.danger)
                            YuyuButton(
                                text = YuyuStrings.t("Retry"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = { attempt++ },
                            )
                        }
                    }
                }
                loaded == null -> {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        DotMatrix(size = 18.dp, color = colors.ink3)
                    }
                }
                else -> {
                    if (!allowed) {
                        YuyuCard(
                            modifier = Modifier.fillMaxWidth(),
                            padding = PaddingValues(14.dp),
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.Top,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Lock, size = 16.dp, tint = colors.ink3)
                                Text(
                                    text = YuyuStrings.t("Only the owner of this host can change these from here, unless they let paired devices use its terminal."),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            }
                        }
                    }

                    // Branch name template
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(YuyuStrings.t("Branch name"), style = YuyuType.section, color = colors.ink2)
                        OutlinedTextField(
                            value = branchTemplate,
                            onValueChange = { branchTemplate = it },
                            enabled = !fieldsDisabled,
                            singleLine = true,
                            textStyle = YuyuType.body.copy(fontFamily = FontFamily.Monospace),
                            placeholder = { Text(ProjectWorktreeSettings.DEFAULT_TEMPLATE) },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(
                            text = YuyuStrings.tf(
                                "Supports {slug}, {type}, and {issue}. Default: %@",
                                ProjectWorktreeSettings.DEFAULT_TEMPLATE,
                            ),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }

                    // Files to copy
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(YuyuStrings.t("Files to copy"), style = YuyuType.section, color = colors.ink2)
                        OutlinedTextField(
                            value = copyText,
                            onValueChange = { copyText = it },
                            enabled = !fieldsDisabled,
                            minLines = 2,
                            maxLines = 6,
                            textStyle = YuyuType.body.copy(fontFamily = FontFamily.Monospace),
                            placeholder = { Text(".env") },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(
                            text = YuyuStrings.t("Paths in the project, one per line, copied into each new worktree. The project’s .worktreeinclude is read too."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }

                    // Setup command
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(YuyuStrings.t("Setup command"), style = YuyuType.section, color = colors.ink2)
                        OutlinedTextField(
                            value = setupCmd,
                            onValueChange = { setupCmd = it },
                            enabled = !fieldsDisabled,
                            minLines = 1,
                            maxLines = 4,
                            textStyle = YuyuType.body.copy(fontFamily = FontFamily.Monospace),
                            placeholder = { Text("pnpm install") },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text(
                            text = YuyuStrings.tf(
                                "Runs on %@ in each new worktree, for at most 10 minutes. Kept in Kettu, never read from the repository.",
                                hostState.name,
                            ),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }

                    // First message waits for setup toggle
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        padding = PaddingValues(14.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .kettuSwitchRow(
                                    checked = waitForSetup,
                                    enabled = !fieldsDisabled,
                                    onCheckedChange = { waitForSetup = it },
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("First message waits for setup"),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.t("The agent starts once files are copied and the command has finished."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                            YuyuSwitch(
                                checked = waitForSetup,
                                onCheckedChange = { waitForSetup = it },
                                enabled = !fieldsDisabled,
                                decorative = true,
                            )
                        }
                    }

                    if (saveError != null) {
                        Text(text = saveError!!, style = YuyuType.facts, color = colors.danger)
                    }

                    // Cleanup info note
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        padding = PaddingValues(14.dp),
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Info, size = 16.dp, tint = colors.ink3)
                            Text(
                                text = YuyuStrings.t("When the last session in a worktree is archived, Kettu asks whether to remove it. Merged and clean, the branch can go too; unsaved changes are kept unless you choose otherwise. Worktrees you made yourself are never touched."),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Dedicated page listing Kettu-created worktrees for a project. */
@Composable
fun ProjectWorktreesScreen(
    host: HostModel,
    projectPath: String,
    onBack: () -> Unit,
) {
    val colors = Palette.colors
    val hostState by host.state.collectAsState()
    val worktreesByPath = remember(hostState.sessions, projectPath) {
        ProjectRemoval.sessions(host, projectPath)
            .filterNot { hostState.isSessionArchived(it.id) }
            .mapNotNull { it.worktree }
            .groupBy { it.path }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app)
            .topSafeInsetPadding()
            .navigationBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SessionBackButton(otherWaitingCount = 0, onClick = onBack)
            Text(
                text = YuyuStrings.t("Worktrees"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.padding(horizontal = 8.dp),
            )
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val sortedPaths = worktreesByPath.keys.sorted()
            if (sortedPaths.isEmpty()) {
                item(key = "empty_wt") {
                    Text(
                        text = YuyuStrings.t("No active worktrees for this project."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            } else {
                item(key = "wt_card") {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        cornerRadius = 16.dp,
                        padding = PaddingValues(0.dp),
                    ) {
                        sortedPaths.forEachIndexed { idx, path ->
                            val group = worktreesByPath[path].orEmpty()
                            val tree: SessionWorktree = group.first()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.GitFork, size = 18.dp, tint = colors.iconInk)
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = tree.branch,
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = shortenPath(path),
                                        style = YuyuType.tag.copy(fontFamily = FontFamily.Monospace),
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Sessions, size = 13.dp, tint = colors.faint)
                                    Text(text = group.size.toString(), style = YuyuType.facts.tabular, color = colors.ink2)
                                }
                            }
                            if (idx < sortedPaths.lastIndex) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line, modifier = Modifier.padding(start = 44.dp))
                            }
                        }
                    }
                }
                item(key = "wt_footer") {
                    Text(
                        text = YuyuStrings.t("Made by Kettu for its sessions."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                }
            }
        }
    }
}

// ============================================================================
// Helpers
// ============================================================================

private fun HomeNode.askerSession(): SessionSummary? {
    val s = session ?: return null
    if (s.isWaitingUser) return s
    return askingSubagent ?: children.firstNotNullOfOrNull { it.asking }
}

private fun projectGroupTitle(kind: ProjectSessionGroup.Kind, pinnedShown: Boolean): String? = when (kind) {
    ProjectSessionGroup.Kind.Pinned -> YuyuStrings.t("Pinned")
    ProjectSessionGroup.Kind.Today -> YuyuStrings.t("Today")
    ProjectSessionGroup.Kind.Yesterday -> YuyuStrings.t("Yesterday")
    ProjectSessionGroup.Kind.ThisWeek -> YuyuStrings.t("Earlier this week")
    is ProjectSessionGroup.Kind.Month -> formatYearMonthHeader(kind.yearMonth)
    ProjectSessionGroup.Kind.All -> if (pinnedShown) YuyuStrings.t("Sessions") else null
}

internal fun formatYearMonthHeader(ym: YearMonth): String {
    val nowYm = YearMonth.now()
    val locale = if (YuyuStrings.isChinese()) Locale.SIMPLIFIED_CHINESE else Locale.US
    val pattern = if (ym.year == nowYm.year) {
        if (YuyuStrings.isChinese()) "M月" else "MMMM"
    } else {
        if (YuyuStrings.isChinese()) "yyyy年M月" else "MMMM yyyy"
    }
    return DateTimeFormatter.ofPattern(pattern, locale).format(ym)
}

internal fun shortenPath(path: String): String {
    val parts = path.trimEnd('/', '\\').split('/', '\\').filter { it.isNotEmpty() }
    return if (parts.size <= 2) path else "…/${parts.takeLast(2).joinToString("/")}"
}
