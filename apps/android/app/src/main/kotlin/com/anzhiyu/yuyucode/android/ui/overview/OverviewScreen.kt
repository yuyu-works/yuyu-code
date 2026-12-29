package com.anzhiyu.yuyucode.android.ui.overview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.BatchPermissionTarget
import com.anzhiyu.yuyucode.android.app.DoneBlockingRecord
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.executeBatchPermissionAnswers
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarOpen
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarToggle
import com.anzhiyu.yuyucode.android.ui.main.TabletSidebarToggleButton
import com.anzhiyu.yuyucode.android.ui.requests.answerable
import com.anzhiyu.yuyucode.android.ui.requests.rememberGlobalWaitingEntries
import com.anzhiyu.yuyucode.android.ui.teams.devicesToApprove
import com.anzhiyu.yuyucode.android.ui.teams.teamsOn
import com.anzhiyu.yuyucode.kit.model.OverviewTab
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.countArchivableOpenReports
import com.anzhiyu.yuyucode.kit.model.countUnreadOpenAgentInboxMessages
import com.anzhiyu.yuyucode.kit.model.groupOverviewDecisions
import com.anzhiyu.yuyucode.kit.model.resolveDefaultOverviewTab

private val OVERVIEW_WIDE_SPLIT_BREAKPOINT = 720.dp

/**
 * Unified Overview workbench (`Needs review / Panorama / Resolved`):
 * - Left-aligned native App Bar (`Overview`) + live status summary subtitle + `⋮` More menu
 *   (Select safe permissions, Mark all read, Archive notices, Refresh overview, Multi-host filter).
 * - Native 3-segment control switching `Needs review / Panorama / Resolved`, with smart default
 *   landing (`resolveDefaultOverviewTab`: lands on `Panorama` automatically when `Needs review == 0`).
 * - On-demand single-line system alert strip (0dp when healthy).
 * - Adaptive layout: dual-pane split view on wide tablets/foldables (`>= 720dp`), full-screen
 *   stage navigation on phones (`< 720dp`).
 */
@Composable
fun OverviewScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    @Suppress("UNUSED_VARIABLE")
    val langGuard = langVersion
    val scope = rememberCoroutineScope()
    val colors = Palette.colors

    val ui by app.state.collectAsState()
    val requestSnapshot by app.requests.state.collectAsState()
    val inboxState by app.agentInbox.state.collectAsState()
    val deferredBlocking by app.agentInbox.deferredBlocking.collectAsState()
    val recentDoneBlocking by app.agentInbox.recentDoneBlocking.collectAsState()
    val dismissedAlerts by app.agentInbox.dismissedAlerts.collectAsState()
    val appUpdateState by app.updater.state.collectAsState()
    val (globalWaitingEntries, allHostStates) = rememberGlobalWaitingEntries(app)

    val (scopedHosts, effectiveHostFilter) = remember(ui.hosts, ui.hostFilter) {
        resolveScopedHosts(ui.hosts, ui.hostFilter) { it.id }
    }
    val hostStates = scopedHosts.associate { it.id to it.state.collectAsState().value }
    val outputsByHost = scopedHosts.associate { it.id to it.sessionOutputs.collectAsState().value }
    val answersByHost = scopedHosts.associate { it.id to it.answers.state.collectAsState().value }
    val scopedHostPairs = remember(scopedHosts, hostStates) {
        scopedHosts.mapNotNull { host -> hostStates[host.id]?.let { host to it } }
    }
    val showHostInRows = effectiveHostFilter == null && ui.hosts.size > 1

    // Periodically tick relative wait/age timestamps while Overview is visible.
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    // Load agentInbox items from online scoped hosts on mount & manual refresh.
    var refreshNonce by remember { mutableIntStateOf(0) }
    val onlineHostsKey = scopedHostPairs
        .filter { it.second.linkVisual == HostLinkVisual.Online }
        .joinToString(",") { "${it.first.id}:${it.second.connectionEpoch}" }
    LaunchedEffect(onlineHostsKey, refreshNonce) {
        app.agentInbox.loadAll(scopedHosts)
    }

    // Prefetch recent SessionOutputs for context chips / artifacts without blocking UI.
    val allNodes = remember(scopedHostPairs) { buildOverviewNodes(scopedHostPairs) }
    val onlineTargets = remember(allNodes) {
        allNodes.filter { it.hostState.linkVisual == HostLinkVisual.Online }.take(OVERVIEW_OUTPUTS_PREFETCH_LIMIT)
    }
    LaunchedEffect(onlineTargets.size, refreshNonce) {
        val limiter = Semaphore(OVERVIEW_OUTPUTS_CONCURRENCY)
        coroutineScope {
            onlineTargets.map { node ->
                async {
                    limiter.withPermit {
                        val s = node.session ?: return@withPermit
                        val out = node.host.fetchSessionOutputsIfNeeded(
                            sessionId = s.id,
                            sessionUpdatedAt = s.updatedAt,
                            force = refreshNonce > 0,
                            maxAgeMs = OVERVIEW_SCREEN_OUTPUTS_FRESH_MS,
                        )
                        if (out != null) {
                            app.requests.recordLastAgentText(node.host.id, s.id, out.reply)
                        }
                    }
                }
            }.awaitAll()
        }
    }

    // Build 3-tier Review groups, Live jobs, and Resolved history.
    val scopedWaitingEntries = remember(globalWaitingEntries, effectiveHostFilter) {
        scopeWaitingEntries(globalWaitingEntries, effectiveHostFilter)
    }
    val allReviewGroups = remember(
        scopedWaitingEntries,
        scopedHostPairs,
        inboxState,
        effectiveHostFilter,
        deferredBlocking,
        nowMs,
    ) {
        buildOverviewReviewGroups(
            scopedWaitingEntries = scopedWaitingEntries,
            scopedHosts = scopedHostPairs,
            inboxState = inboxState,
            effectiveHostFilter = effectiveHostFilter,
            deferredBlocking = deferredBlocking,
            nowMs = nowMs,
        )
    }
    val allReviewItems = remember(allReviewGroups) { allReviewGroups.allOrdered }

    var reviewFilter by remember { mutableStateOf(OverviewReviewFilter.All) }
    val teamItems = app.devicesToApprove(nowMs)
    // A device that waits is counted with what holds an agent up, as somebody waits for it as well.
    val reviewCounts = allReviewGroups.counts.let { it.copy(blocking = it.blocking + teamItems.size) }
    val filterCounts = remember(allReviewItems, teamItems.size) {
        countOverviewReviewFilters(allReviewItems, teamItems.size)
    }
    val showsAll = reviewCounts.total <= OVERVIEW_FILTER_MIN_ITEMS || reviewFilter == OverviewReviewFilter.All
    val filteredTeamItems = if (showsAll || reviewFilter == OverviewReviewFilter.Team) teamItems else emptyList()
    val filteredReviewItems = remember(allReviewItems, reviewFilter, showsAll) {
        if (showsAll) allReviewItems else allReviewItems.filter { matchesOverviewReviewFilter(it, reviewFilter) }
    }
    val filteredReviewGroups = remember(filteredReviewItems) {
        groupOverviewDecisions(filteredReviewItems) { it.group }
    }

    val allHostPairs = remember(ui.hosts, allHostStates) {
        ui.hosts.mapNotNull { host -> allHostStates[host.id]?.let { host to it } }
    }
    val liveJobs = remember(scopedHostPairs, allHostPairs, effectiveHostFilter, requestSnapshot.routinesByHost) {
        buildOverviewLiveJobs(
            scopedHosts = scopedHostPairs,
            routinesByHost = requestSnapshot.routinesByHost,
            allHosts = allHostPairs,
            hostFilter = effectiveHostFilter,
        )
    }
    val runningJobsCount = remember(liveJobs) { runningLiveJobs(liveJobs).size }
    val teams = app.teamsOn(ui.activeInstance)?.teams.orEmpty()
    val resolvedEntries = remember(scopedHostPairs, inboxState, recentDoneBlocking, effectiveHostFilter, teams) {
        buildOverviewResolvedEntries(scopedHostPairs, inboxState, recentDoneBlocking, effectiveHostFilter, teams)
    }

    val unreadInboxCount = remember(inboxState, effectiveHostFilter) {
        countUnreadOpenAgentInboxMessages(inboxState, effectiveHostFilter)
    }
    val archivableReportsCount = remember(inboxState, effectiveHostFilter) {
        countArchivableOpenReports(inboxState, effectiveHostFilter)
    }

    // Smart default tab landing: automatically falls into Panorama when Needs review == 0,
    // locking once the user explicitly picks a tab.
    var tab by remember { mutableStateOf(resolveDefaultOverviewTab(reviewCounts.total)) }
    var tabLocked by remember { mutableStateOf(false) }
    LaunchedEffect(reviewCounts.total, tabLocked) {
        if (!tabLocked) {
            tab = resolveDefaultOverviewTab(reviewCounts.total)
        }
    }

    // Selected review item (phone opens full-screen stage; wide split view keeps right stage populated).
    var selectedReviewKey by remember { mutableStateOf<String?>(null) }
    var phoneStageOpen by remember { mutableStateOf(false) }

    // Batch safe-permission selection state
    var selecting by remember { mutableStateOf(false) }
    var selectedBatchIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var batchBusy by remember { mutableStateOf(false) }
    var menuExpanded by remember { mutableStateOf(false) }
    var busyReopenId by remember { mutableStateOf<String?>(null) }
    val snackbarHostState = remember { SnackbarHostState() }
    val snackbarController = remember(snackbarHostState, scope, app) {
        OverviewSnackbarController(
            snackbarHostState = snackbarHostState,
            uiScope = scope,
            launchAction = app::launchPersistentAction,
            onFallbackToast = { message, actionLabel, onAction ->
                if (actionLabel != null && onAction != null) {
                    app.showAsyncToast(
                        message = message,
                        actionLabel = actionLabel,
                        onAction = onAction,
                    )
                } else {
                    app.showToast(message)
                }
            },
        )
    }

    val visibleSafeEntryIds = remember(filteredReviewGroups.blocking) {
        filteredReviewGroups.blocking
            .mapNotNull { (it as? OverviewReviewItem.Blocking)?.entry }
            .filter(::isInboxEntryBatchEligible)
            .map { it.id }
            .toSet()
    }
    val activeSelectedBatchEntries = remember(filteredReviewGroups.blocking, selectedBatchIds) {
        filteredReviewGroups.blocking
            .mapNotNull { (it as? OverviewReviewItem.Blocking)?.entry }
            .filter { it.id in selectedBatchIds && isInboxEntryBatchEligible(it) }
    }

    LaunchedEffect(tab, visibleSafeEntryIds) {
        if (tab != OverviewTab.REVIEW || visibleSafeEntryIds.isEmpty()) {
            selecting = false
            selectedBatchIds = emptySet()
        } else if (selectedBatchIds.isNotEmpty()) {
            val cleaned = selectedBatchIds.intersect(visibleSafeEntryIds)
            if (cleaned != selectedBatchIds) selectedBatchIds = cleaned
        }
    }

    // Keep selectedReviewKey valid as items are answered or removed.
    val orderedVisibleReview = remember(filteredReviewGroups) { filteredReviewGroups.allOrdered }
    LaunchedEffect(orderedVisibleReview) {
        val current = selectedReviewKey
        if (orderedVisibleReview.isEmpty()) {
            selectedReviewKey = null
            phoneStageOpen = false
        } else if (current == null || orderedVisibleReview.none { it.key == current }) {
            selectedReviewKey = orderedVisibleReview.first().key
        }
    }

    BackHandler(enabled = selecting) {
        selecting = false
        selectedBatchIds = emptySet()
    }

    fun showOverviewSnackbar(
        message: String,
        actionLabel: String? = null,
        onAction: (suspend () -> Unit)? = null,
        duration: SnackbarDuration = SnackbarDuration.Short,
        withDismissAction: Boolean = false,
    ) {
        snackbarController.show(
            message = message,
            actionLabel = actionLabel,
            onAction = onAction,
            duration = duration,
            withDismissAction = withDismissAction,
        )
    }

    fun runBatchAllow(allow: Boolean) {
        if (batchBusy || activeSelectedBatchEntries.isEmpty()) return
        val targets = activeSelectedBatchEntries.mapNotNull { entry ->
            val sid = entry.sessionId ?: return@mapNotNull null
            val permReq = entry.request as? ThreadRequest.Permission ?: return@mapNotNull null
            BatchPermissionTarget(
                entryId = entry.id,
                sessionId = sid,
                request = permReq,
                answerer = entry.host.answers,
                onAnswered = {
                    app.requests.invalidateSession(entry.host.id, sid)
                    entry.host.scheduleRefresh()
                },
            )
        }
        if (targets.isEmpty()) return
        batchBusy = true
        val snapshotEntries = activeSelectedBatchEntries
        scope.launch {
            val dispatch = try {
                executeBatchPermissionAnswers(
                    targets = targets,
                    allow = allow,
                    verifyBatchAllow = { app.lock.mayAllow() },
                )
            } finally {
                batchBusy = false
            }
            if (!dispatch.verified) return@launch
            selectedBatchIds = emptySet()
            selecting = false
            val label = if (allow) YuyuStrings.t("Allow once") else YuyuStrings.t("Denied")
            snapshotEntries.filter { it.id in dispatch.dispatchedIds }.forEach { entry ->
                app.agentInbox.recordDoneBlocking(
                    DoneBlockingRecord(
                        key = "batch:${entry.id}@${System.currentTimeMillis()}",
                        hostId = entry.host.id,
                        sessionId = entry.sessionId,
                        taskId = null,
                        botId = null,
                        agentId = entry.needItem.agentIds.firstOrNull(),
                        projectPath = entry.needItem.folder,
                        title = entry.needItem.title,
                        answerLabel = label,
                        declined = !allow,
                        answeredAtMs = System.currentTimeMillis(),
                    ),
                )
            }
            val count = dispatch.dispatchedIds.size
            if (count > 0) {
                val msg = when {
                    dispatch.failedIds.isNotEmpty() -> YuyuStrings.t("Some answers failed")
                    allow -> YuyuStrings.tf("Allowed %lld permissions", count.toLong())
                    else -> YuyuStrings.tf("Denied %lld permissions", count.toLong())
                }
                showOverviewSnackbar(msg)
            }
        }
    }

    // Dynamic subtitle status summary for the left-aligned App Bar
    val subtitleText = remember(
        reviewCounts.total,
        runningJobsCount,
        effectiveHostFilter,
        scopedHostPairs,
        langVersion,
    ) {
        val status = when {
            reviewCounts.total > 0 && runningJobsCount > 0 ->
                YuyuStrings.tf("%lld to review · %lld running", reviewCounts.total.toLong(), runningJobsCount.toLong())
            reviewCounts.total > 0 ->
                YuyuStrings.tf("%lld to review", reviewCounts.total.toLong())
            runningJobsCount > 0 ->
                YuyuStrings.tf("%lld running (overview)", runningJobsCount.toLong())
            else -> YuyuStrings.t("All clear and quiet")
        }
        val scopedHostName = if (effectiveHostFilter != null) scopedHostPairs.firstOrNull()?.second?.name else null
        if (!scopedHostName.isNullOrBlank()) "$scopedHostName · $status" else status
    }

    val appUpdateReadyVersion = (appUpdateState as? com.anzhiyu.yuyucode.android.system.AppUpdateState.ReadyToInstall)?.release?.version

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk),
    ) {
        val isWide = maxWidth >= OVERVIEW_WIDE_SPLIT_BREAKPOINT
        val selectedIndex = orderedVisibleReview.indexOfFirst { it.key == selectedReviewKey }.coerceAtLeast(0)
        val selectedItem = orderedVisibleReview.getOrNull(selectedIndex)

        val stepSelectedItem: (Int) -> Unit = { delta ->
            if (orderedVisibleReview.isNotEmpty()) {
                val nextIdx = (selectedIndex + delta).coerceIn(0, orderedVisibleReview.lastIndex)
                selectedReviewKey = orderedVisibleReview[nextIdx].key
            }
        }

        // Another filter is the user's own move, so it starts afresh.
        val stagePause = remember(reviewFilter, effectiveHostFilter) { AnswerPause() }
        val stageShown = tab == OverviewTab.REVIEW && (isWide || phoneStageOpen)
        val reviewAnswerables = orderedVisibleReview.map { it.answerable(requestSnapshot) }
        stagePause.show(
            item = selectedItem?.takeIf { stageShown }?.answerable(requestSnapshot),
            waiting = reviewAnswerables.map { it.id },
        )
        val pauseView = stagePause.view()
        // While rows are being picked, one that comes on top or goes moves the rest under the finger.
        val rowsPause = remember(reviewFilter, effectiveHostFilter) { AnswerPause() }
        rowsPause.watch(reviewAnswerables)

        // Full-screen pushed Decision Stage on phones when an item is tapped
        if (!isWide && tab == OverviewTab.REVIEW && phoneStageOpen && selectedItem != null) {
            AnswerPauseScope(pauseView) {
                OverviewDecisionStage(
                    app = app,
                    item = selectedItem,
                    currentIndex = selectedIndex,
                    totalCount = orderedVisibleReview.size,
                    embeddedInSplit = false,
                    allHostStates = allHostStates,
                    outputsByHost = outputsByHost,
                    answersByHost = answersByHost,
                    requestSnapshot = requestSnapshot,
                    nowMs = nowMs,
                    onBack = { phoneStageOpen = false },
                    onStep = stepSelectedItem,
                    onNavigate = onNavigate,
                    onShowToast = { msg, undoLabel, onUndo -> showOverviewSnackbar(msg, undoLabel, onUndo) },
                    onShowNoteFailure = { msg, actionLabel, onAction ->
                        showOverviewSnackbar(
                            msg,
                            actionLabel,
                            onAction,
                            duration = SnackbarDuration.Indefinite,
                            withDismissAction = true,
                        )
                    },
                )
            }
        } else {
            Column(modifier = Modifier.fillMaxSize()) {
                // 1. Left-aligned native App Bar + subtitle summary + ⋮ More menu
                OverviewWorkbenchAppBar(
                    subtitle = subtitleText,
                    selecting = selecting,
                    hasSafePermissions = visibleSafeEntryIds.isNotEmpty(),
                    unreadInboxCount = unreadInboxCount,
                    archivableReportsCount = archivableReportsCount,
                    allHosts = ui.hosts.mapNotNull { h -> allHostStates[h.id]?.let { h.id to it } },
                    effectiveHostFilter = effectiveHostFilter,
                    menuExpanded = menuExpanded,
                    onMenuExpandedChange = { menuExpanded = it },
                    onBack = {
                        if (selecting) {
                            selecting = false
                            selectedBatchIds = emptySet()
                        } else {
                            onBack()
                        }
                    },
                    onExitSelect = {
                        selecting = false
                        selectedBatchIds = emptySet()
                    },
                    onStartSelectSafe = {
                        tab = OverviewTab.REVIEW
                        tabLocked = true
                        selecting = true
                        selectedBatchIds = visibleSafeEntryIds
                    },
                    onMarkAllRead = {
                        scope.launch {
                            app.agentInbox.markAllRead(scopedHosts, hostFilter = effectiveHostFilter)
                        }
                    },
                    onArchiveReports = {
                        scope.launch {
                            val count = app.agentInbox.archiveReports(scopedHosts, hostFilter = effectiveHostFilter)
                            if (count > 0) {
                                showOverviewSnackbar(YuyuStrings.tf("Archived %lld notices", count.toLong()))
                            }
                        }
                    },
                    onRefresh = {
                        refreshNonce++
                        scopedHosts.forEach { it.scheduleRefresh() }
                        app.teams.readSoon()
                        showOverviewSnackbar(YuyuStrings.t("Overview refreshed"))
                    },
                    onSelectHostFilter = { hostId ->
                        app.setHostFilter(hostId)
                    },
                )

                // 2. Native 3-segment control (`Needs review / Panorama / Resolved`)
                val reviewTabLabel = YuyuStrings.t("Needs review (overview)")
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.app)
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    YuyuSegmentedControl(
                        options = listOf(
                            OverviewTab.REVIEW to reviewTabLabel,
                            OverviewTab.PANORAMA to YuyuStrings.t("Panorama"),
                            OverviewTab.DONE to YuyuStrings.t("Resolved"),
                        ),
                        selected = tab,
                        onSelect = { next ->
                            tab = next
                            tabLocked = true
                            if (next != OverviewTab.REVIEW) {
                                selecting = false
                                selectedBatchIds = emptySet()
                                phoneStageOpen = false
                            }
                        },
                    )
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                // 3. On-demand System Alert Strip (0dp when healthy)
                OverviewAlertStrip(
                    scopedHosts = scopedHostPairs,
                    routinesByHost = requestSnapshot.routinesByHost,
                    dismissedAlertIds = dismissedAlerts,
                    nowMs = nowMs,
                    appUpdateReadyVersion = appUpdateReadyVersion,
                    onAction = { action ->
                        when (action) {
                            is OverviewAlertAction.OpenAgents -> {
                                if (action.agentId != null) {
                                    onNavigate(AppRoute.AgentDetail(action.hostId, action.agentId))
                                } else {
                                    onNavigate(AppRoute.HostManage(action.hostId, HostManagePage.Agents))
                                }
                            }
                            is OverviewAlertAction.ReconnectHosts -> {
                                action.hostIds.forEach { hid -> app.hostById(hid)?.remote?.retry() }
                                showOverviewSnackbar(YuyuStrings.t("Reconnect"))
                            }
                            OverviewAlertAction.OpenUsage -> onNavigate(AppRoute.Usage(effectiveHostFilter))
                            is OverviewAlertAction.OpenHostUpdate ->
                                onNavigate(AppRoute.HostManage(action.hostId, HostManagePage.Updates))
                            OverviewAlertAction.OpenAppUpdate -> app.updater.openDialog()
                        }
                    },
                    onDismiss = { ids ->
                        ids.forEach { app.agentInbox.dismissAlert(it) }
                    },
                )

                // 4. Active View Content
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    when (tab) {
                        OverviewTab.REVIEW -> {
                            if (isWide) {
                                Row(modifier = Modifier.fillMaxSize()) {
                                    OverviewReviewQueuePane(
                                        filteredTeamItems = filteredTeamItems,
                                        filteredGroups = filteredReviewGroups,
                                        activeFilter = reviewFilter,
                                        filterCounts = filterCounts,
                                        onSelectFilter = { reviewFilter = it },
                                        selectedItemKey = selectedReviewKey,
                                        highlightSelection = true,
                                        selecting = selecting,
                                        selectedBatchEntryIds = selectedBatchIds,
                                        visibleSafeEntryIds = visibleSafeEntryIds,
                                        batchBusy = batchBusy,
                                        onToggleSelectEntry = { id ->
                                            selectedBatchIds = if (id in selectedBatchIds) selectedBatchIds - id else selectedBatchIds + id
                                        },
                                        onToggleSelectAllSafe = {
                                            val allSelected = visibleSafeEntryIds.isNotEmpty() && visibleSafeEntryIds.all { it in selectedBatchIds }
                                            selectedBatchIds = if (allSelected) selectedBatchIds - visibleSafeEntryIds else selectedBatchIds + visibleSafeEntryIds
                                        },
                                        onRunBatchAllow = ::runBatchAllow,
                                        onOpenItem = { clicked -> selectedReviewKey = clicked.key },
                                        onOpenTeamItem = { app.teams.beginWith(it.team.id, it.device) },
                                        allHostStates = allHostStates,
                                        answersByHost = answersByHost,
                                        requestSnapshot = requestSnapshot,
                                        showHostInRows = showHostInRows,
                                        nowMs = nowMs,
                                        runningJobsCount = runningJobsCount,
                                        showFloatingPanoramaFooter = false,
                                        onGoToPanorama = {
                                            tab = OverviewTab.PANORAMA
                                            tabLocked = true
                                        },
                                        modifier = Modifier
                                            .width(356.dp)
                                            .fillMaxHeight()
                                            .dropsPausedTaps(rowsPause.takeIf { selecting }),
                                    )
                                    VerticalDivider(thickness = 0.5.dp, color = colors.line)
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .fillMaxHeight(),
                                    ) {
                                        if (selectedItem != null) {
                                            AnswerPauseScope(pauseView) {
                                                OverviewDecisionStage(
                                                    app = app,
                                                    item = selectedItem,
                                                    currentIndex = selectedIndex,
                                                    totalCount = orderedVisibleReview.size,
                                                    embeddedInSplit = true,
                                                    allHostStates = allHostStates,
                                                    outputsByHost = outputsByHost,
                                                    answersByHost = answersByHost,
                                                    requestSnapshot = requestSnapshot,
                                                    nowMs = nowMs,
                                                    onBack = {},
                                                    onStep = stepSelectedItem,
                                                    onNavigate = onNavigate,
                                                    onShowToast = { msg, undoLabel, onUndo -> showOverviewSnackbar(msg, undoLabel, onUndo) },
                                                    onShowNoteFailure = { msg, actionLabel, onAction ->
                                                        showOverviewSnackbar(
                                                            msg,
                                                            actionLabel,
                                                            onAction,
                                                            duration = SnackbarDuration.Indefinite,
                                                            withDismissAction = true,
                                                        )
                                                    },
                                                )
                                            }
                                        } else {
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxSize()
                                                    .background(colors.app),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Text(
                                                    text = YuyuStrings.t("Select an item to review"),
                                                    style = YuyuType.facts,
                                                    color = colors.ink3,
                                                )
                                            }
                                        }
                                    }
                                }
                            } else {
                                OverviewReviewQueuePane(
                                    filteredTeamItems = filteredTeamItems,
                                    filteredGroups = filteredReviewGroups,
                                    activeFilter = reviewFilter,
                                    filterCounts = filterCounts,
                                    onSelectFilter = { reviewFilter = it },
                                    selectedItemKey = selectedReviewKey,
                                    highlightSelection = false,
                                    selecting = selecting,
                                    selectedBatchEntryIds = selectedBatchIds,
                                    visibleSafeEntryIds = visibleSafeEntryIds,
                                    batchBusy = batchBusy,
                                    onToggleSelectEntry = { id ->
                                        selectedBatchIds = if (id in selectedBatchIds) selectedBatchIds - id else selectedBatchIds + id
                                    },
                                    onToggleSelectAllSafe = {
                                        val allSelected = visibleSafeEntryIds.isNotEmpty() && visibleSafeEntryIds.all { it in selectedBatchIds }
                                        selectedBatchIds = if (allSelected) selectedBatchIds - visibleSafeEntryIds else selectedBatchIds + visibleSafeEntryIds
                                    },
                                    onRunBatchAllow = ::runBatchAllow,
                                    onOpenItem = { clicked ->
                                        selectedReviewKey = clicked.key
                                        phoneStageOpen = true
                                    },
                                    onOpenTeamItem = { app.teams.beginWith(it.team.id, it.device) },
                                    allHostStates = allHostStates,
                                    answersByHost = answersByHost,
                                    requestSnapshot = requestSnapshot,
                                    showHostInRows = showHostInRows,
                                    nowMs = nowMs,
                                    runningJobsCount = runningJobsCount,
                                    showFloatingPanoramaFooter = true,
                                    onGoToPanorama = {
                                        tab = OverviewTab.PANORAMA
                                        tabLocked = true
                                    },
                                    modifier = Modifier.dropsPausedTaps(rowsPause.takeIf { selecting }),
                                )
                            }
                        }

                        OverviewTab.PANORAMA -> OverviewPanoramaView(
                            app = app,
                            isWide = isWide,
                            scopedHosts = scopedHostPairs,
                            effectiveHostFilter = effectiveHostFilter,
                            reviewCounts = reviewCounts,
                            liveJobs = liveJobs,
                            routinesByHost = requestSnapshot.routinesByHost,
                            refreshNonce = refreshNonce,
                            nowMs = nowMs,
                            onGoToReview = {
                                tab = OverviewTab.REVIEW
                                tabLocked = true
                            },
                            onNavigate = onNavigate,
                            onSwitchSection = { sec ->
                                app.setSection(sec)
                                onBack()
                            },
                            onShowToast = { msg -> showOverviewSnackbar(msg) },
                        )

                        OverviewTab.DONE -> OverviewResolvedView(
                            inbox = app.agentInbox,
                            entries = resolvedEntries,
                            busyItemId = busyReopenId,
                            showHostName = showHostInRows,
                            nowMs = nowMs,
                            onReopenMessage = { host, item ->
                                if (busyReopenId != null) return@OverviewResolvedView
                                busyReopenId = item.id
                                scope.launch {
                                    val res = app.agentInbox.reopen(host, item.id)
                                    busyReopenId = null
                                    res.onSuccess {
                                        showOverviewSnackbar(YuyuStrings.t("Reopened in Needs review"))
                                    }.onFailure { err ->
                                        err.message?.let { showOverviewSnackbar(it) }
                                    }
                                }
                            },
                            onOpenEntry = { entry ->
                                when (entry) {
                                    is OverviewResolvedEntry.InboxMessage -> {
                                        val msg = entry.item
                                        val msgTaskId = msg.taskId
                                        val msgBotId = msg.botId
                                        when {
                                            !msgTaskId.isNullOrBlank() -> onNavigate(AppRoute.Task(TaskRef(entry.hostId, msgTaskId)))
                                            msg.sessionId.isNotBlank() -> onNavigate(AppRoute.Session(SessionRef(entry.hostId, msg.sessionId)))
                                            !msgBotId.isNullOrBlank() -> onNavigate(AppRoute.BotPage(entry.hostId, msgBotId))
                                        }
                                    }
                                    is OverviewResolvedEntry.DoneBlocking -> {
                                        val rec = entry.record
                                        when {
                                            !rec.taskId.isNullOrBlank() -> onNavigate(AppRoute.Task(TaskRef(rec.hostId, rec.taskId)))
                                            !rec.sessionId.isNullOrBlank() -> onNavigate(AppRoute.Session(SessionRef(rec.hostId, rec.sessionId)))
                                            !rec.botId.isNullOrBlank() -> onNavigate(AppRoute.BotPage(rec.hostId, rec.botId))
                                        }
                                    }
                                    is OverviewResolvedEntry.Device -> onNavigate(AppRoute.TeamMembers(entry.team.id))
                                }
                            },
                        )
                    }
                }
            }
        }

        // Global Snackbar host for Undo / Archive / Reopen / Batch feedback
        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = 74.dp),
        ) { data ->
            Snackbar(
                snackbarData = data,
                containerColor = colors.toast,
                contentColor = colors.toastInk,
                actionColor = colors.toastInk,
                shape = RoundedCornerShape(12.dp),
            )
        }
    }
}

/** The item as a page that can answer it sees it. */
private fun OverviewReviewItem.answerable(snapshot: com.anzhiyu.yuyucode.android.app.RequestStore.Snapshot): AnswerableItem = when (this) {
    is OverviewReviewItem.Blocking -> entry.answerable(id = key, snapshot = snapshot)
    is OverviewReviewItem.BotWorktreeDelivery -> AnswerableItem(key) { host.answers.wasGivenHere(request.id) }
    is OverviewReviewItem.InboxMessage -> AnswerableItem(key) { host.answers.wasGivenHere(key) }
}

/**
 * Left-aligned native Overview App Bar with live status summary subtitle and `⋮` More menu.
 */
@Composable
private fun OverviewWorkbenchAppBar(
    subtitle: String,
    selecting: Boolean,
    hasSafePermissions: Boolean,
    unreadInboxCount: Int,
    archivableReportsCount: Int,
    allHosts: List<Pair<String, com.anzhiyu.yuyucode.android.app.HostUiState>>,
    effectiveHostFilter: String?,
    menuExpanded: Boolean,
    onMenuExpandedChange: (Boolean) -> Unit,
    onBack: () -> Unit,
    onExitSelect: () -> Unit,
    onStartSelectSafe: () -> Unit,
    onMarkAllRead: () -> Unit,
    onArchiveReports: () -> Unit,
    onRefresh: () -> Unit,
    onSelectHostFilter: (String?) -> Unit,
) {
    val colors = Palette.colors
    val tabletSidebarToggle = LocalTabletSidebarToggle.current
    val tabletSidebarOpen = LocalTabletSidebarOpen.current

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (tabletSidebarToggle != null) {
                TabletSidebarToggleButton(
                    isOpen = tabletSidebarOpen,
                    onClick = tabletSidebarToggle,
                )
            }
            YuyuGlassIconButton(
                icon = YuyuIcon.Back,
                contentDescription = YuyuStrings.t("Back"),
                onClick = onBack,
                hazeState = null,
            )

            // Left-aligned title + subtitle status summary
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Overview"),
                    style = YuyuType.navTitle.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = YuyuType.tag.copy(fontSize = 11.5.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (selecting) {
                Text(
                    text = YuyuStrings.t("Done"),
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.primaryInk,
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .clickable(onClick = onExitSelect)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                )
            } else {
                Box {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(CircleShape)
                            .background(colors.card)
                            .border(0.5.dp, colors.line, CircleShape)
                            .clickable { onMenuExpandedChange(true) },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.More, size = 18.dp, tint = colors.ink)
                    }
                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = { onMenuExpandedChange(false) },
                        modifier = Modifier.background(colors.card),
                    ) {
                        if (hasSafePermissions) {
                            DropdownMenuItem(
                                text = {
                                    Text(YuyuStrings.t("Select safe"), style = YuyuType.buttonSmall, color = colors.ink)
                                },
                                leadingIcon = {
                                    YuyuIconView(icon = YuyuIcon.CheckDouble, size = 16.dp, tint = colors.ink2)
                                },
                                onClick = {
                                    onMenuExpandedChange(false)
                                    onStartSelectSafe()
                                },
                            )
                        }
                        if (unreadInboxCount > 0) {
                            DropdownMenuItem(
                                text = {
                                    Text(YuyuStrings.t("Mark all read (overview)"), style = YuyuType.buttonSmall, color = colors.ink)
                                },
                                leadingIcon = {
                                    YuyuIconView(icon = YuyuIcon.MailOpen, size = 16.dp, tint = colors.ink2)
                                },
                                onClick = {
                                    onMenuExpandedChange(false)
                                    onMarkAllRead()
                                },
                            )
                        }
                        if (archivableReportsCount > 0) {
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = "${YuyuStrings.t("Archive notices")} ($archivableReportsCount)",
                                        style = YuyuType.buttonSmall,
                                        color = colors.ink,
                                    )
                                },
                                leadingIcon = {
                                    YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink2)
                                },
                                onClick = {
                                    onMenuExpandedChange(false)
                                    onArchiveReports()
                                },
                            )
                        }
                        DropdownMenuItem(
                            text = {
                                Text(YuyuStrings.t("Refresh overview"), style = YuyuType.buttonSmall, color = colors.ink)
                            },
                            leadingIcon = {
                                YuyuIconView(icon = YuyuIcon.Refresh, size = 16.dp, tint = colors.ink2)
                            },
                            onClick = {
                                onMenuExpandedChange(false)
                                onRefresh()
                            },
                        )

                        if (allHosts.size > 1) {
                            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                            DropdownMenuItem(
                                text = {
                                    Text(YuyuStrings.t("All computers"), style = YuyuType.buttonSmall, color = colors.ink)
                                },
                                leadingIcon = {
                                    if (effectiveHostFilter == null) {
                                        YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                    } else {
                                        YuyuIconView(icon = YuyuIcon.Computer, size = 15.dp, tint = colors.ink3)
                                    }
                                },
                                onClick = {
                                    onMenuExpandedChange(false)
                                    onSelectHostFilter(null)
                                },
                            )
                            allHosts.forEach { (hostId, hState) ->
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = hState.name,
                                            style = YuyuType.buttonSmall,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    },
                                    leadingIcon = {
                                        if (effectiveHostFilter == hostId) {
                                            YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                        } else {
                                            HostSystemIcon(system = hState.platform, size = 15.dp, tint = colors.ink3)
                                        }
                                    },
                                    onClick = {
                                        onMenuExpandedChange(false)
                                        onSelectHostFilter(hostId)
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
