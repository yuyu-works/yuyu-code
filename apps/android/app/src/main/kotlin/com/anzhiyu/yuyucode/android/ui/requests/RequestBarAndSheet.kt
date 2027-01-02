package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AskTarget
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.botWorkReplyRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.isUnpairedTaskQuestionReply
import com.anzhiyu.yuyucode.android.app.NeedBot
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.ConflictReloadStatus
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.answerAllows
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.bots.BotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.findBotWorkRequest
import com.anzhiyu.yuyucode.android.ui.bots.isBotWorkHostRestricted
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkMainAnswerSession
import com.anzhiyu.yuyucode.android.ui.common.AnnounceItemByItself
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.WorkflowSegmentedRing
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.entersByItself
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.home.toSegmentStates
import com.anzhiyu.yuyucode.android.ui.hosts.HostBanner
import com.anzhiyu.yuyucode.android.ui.tasks.StaleTaskAnswer
import com.anzhiyu.yuyucode.android.ui.tasks.checkTaskAnswer
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.android.ui.tasks.taskNeedKey
import com.anzhiyu.yuyucode.kit.client.retryStep
import com.anzhiyu.yuyucode.kit.client.reviewRound
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.formatWorkflowQuestionPreview
import kotlin.math.max

/**
 * Observes all paired hosts while the app is active, keeping global [RequestStore] routine lists,
 * pending session requests, and waiting workflow task views fresh.
 */
@Composable
internal fun RequestStoreObserver(
    app: AppModel,
    isMainPhase: Boolean,
    readingRequests: Boolean,
    overviewShown: Boolean = false,
) {
    val appState by app.state.collectAsState()
    val requestSnapshot by app.requests.state.collectAsState()
    val effectiveReadingRequests = readingRequests || (isMainPhase && requestSnapshot.sheetOpen)
    val hosts = appState.hosts
    val hostStates = hosts.associate { it.id to it.state.collectAsState().value }

    val onlineKey = hosts.joinToString(",") { "${it.id}:${hostStates[it.id]?.linkVisual}" }
    LaunchedEffect(onlineKey) {
        app.requests.syncRoutineHosts(hosts)
    }

    WaitingRequestReads(
        requests = app.requests,
        hosts = hosts,
        hostStates = hostStates,
        reading = effectiveReadingRequests,
        overviewShown = isMainPhase && overviewShown,
        sheetShown = isMainPhase && requestSnapshot.sheetOpen,
    )
}

/**
 * Reads what each waiting session and task asks for while [reading], when it changes and when its
 * computer comes online. After a cold start the items come from the cache before any connection.
 * Overview and "Needs you" have it all read again as they come up.
 */
@Composable
internal fun WaitingRequestReads(
    requests: RequestStore,
    hosts: List<HostModel>,
    hostStates: Map<String, HostUiState>,
    reading: Boolean,
    overviewShown: Boolean = false,
    sheetShown: Boolean = false,
) {
    val requestSnapshot by requests.state.collectAsState()
    val askTargets = remember(reading, hosts, hostStates, requestSnapshot.routinesByHost) {
        if (reading) requests.collectAskTargets(hosts, hostStates, requestSnapshot) else emptyList()
    }
    val taskTargets = remember(reading, hosts, hostStates) {
        if (reading) requests.collectTaskTargets(hosts, hostStates) else emptyList()
    }

    LaunchedEffect(overviewShown) {
        if (overviewShown) requests.rereadSessionAsks(askTargets)
    }
    LaunchedEffect(sheetShown) {
        if (sheetShown) requests.rereadSessionAsks(askTargets)
    }
    LaunchedEffect(reading, waitingReadKey(askTargets, hostStates)) {
        requests.refreshSessionAsks(askTargets)
    }
    LaunchedEffect(reading, waitingReadKey(taskTargets.map { (host, id, stamp) -> AskTarget(host, id, stamp) }, hostStates)) {
        requests.refreshTaskViews(taskTargets)
    }
}

/** Changes when a target on an online computer changes, and when a computer with targets comes online. */
private fun waitingReadKey(
    targets: List<AskTarget>,
    hostStates: Map<String, HostUiState>,
): String = targets.mapNotNull { (host, id, stamp, waiting) ->
    hostStates[host.id]?.onlineEpoch?.let { epoch -> "${host.id}#$epoch/$id@$stamp*$waiting" }
}.joinToString("|")

/** Collects the global live [NeedItem] list across every paired host (ignoring hostFilter). */
@Composable
internal fun rememberGlobalNeedItems(app: AppModel): Pair<List<NeedItem>, Map<String, HostUiState>> {
    val appState by app.state.collectAsState()
    val requestSnapshot by app.requests.state.collectAsState()
    val hosts = appState.hosts
    val hostStates = hosts.associate { it.id to it.state.collectAsState().value }
    val answersByHost = hosts.associate { it.id to it.answers.state.collectAsState().value }
    val items = remember(hosts, hostStates, answersByHost, requestSnapshot) {
        app.requests.collectItems(
            hosts = hosts,
            hostStates = hostStates,
            answersByHost = answersByHost,
            snapshot = requestSnapshot,
        )
    }
    return items to hostStates
}

/** Collects the global live [WaitingRequestEntry] list across every paired host (ignoring hostFilter). */
@Composable
internal fun rememberGlobalWaitingEntries(app: AppModel): Pair<List<WaitingRequestEntry>, Map<String, HostUiState>> {
    val appState by app.state.collectAsState()
    val requestSnapshot by app.requests.state.collectAsState()
    val hosts = appState.hosts
    val hostStates = hosts.associate { it.id to it.state.collectAsState().value }
    val answersByHost = hosts.associate { it.id to it.answers.state.collectAsState().value }
    val entries = remember(hosts, hostStates, answersByHost, requestSnapshot) {
        app.requests.collectEntries(
            hosts = hosts,
            hostStates = hostStates,
            answersByHost = answersByHost,
            snapshot = requestSnapshot,
        )
    }
    return entries to hostStates
}

/** The entry as a page that can answer it sees it, naming a task's current step after a tab. */
internal fun WaitingRequestEntry.answerable(
    id: String = this.id,
    snapshot: RequestStore.Snapshot? = null,
): AnswerableItem {
    val taskKind = needItem.kind as? NeedItem.Kind.Task
    val needKey = if (taskKind != null && snapshot != null) {
        needItem.taskNeed(snapshot.taskViewFor(host.id, taskKind.task.id))?.let(::taskNeedKey)
    } else {
        null
    }
    val itemId = if (taskKind != null && snapshot != null) "$id\t${needKey.orEmpty()}" else id
    val waitingOnTaskView = taskKind != null && snapshot != null && needKey == null
    return AnswerableItem(
        id = itemId,
        group = needItem.id,
        loading = isPlaceholder || waitingOnTaskView,
        answeredHere = ::answeredHere,
    )
}

/** Orders sheet entries according to an optional Inbox order, dropping any entries no longer waiting. */
internal fun orderSheetEntries(
    allEntries: List<WaitingRequestEntry>,
    orderedIds: List<String>?,
): List<WaitingRequestEntry> {
    if (orderedIds == null) return allEntries
    val byId = allEntries.associateBy { it.id }
    return orderedIds.mapNotNull { byId[it] }
}

/**
 * Floating fox-orange-ringed translucent bar mounted directly above the bottom tab bar on every
 * tab root whenever >=1 waiting request awaits input across any paired computer.
 */
@Composable
internal fun FloatingRequestBar(
    app: AppModel,
    visible: Boolean,
    modifier: Modifier = Modifier,
) {
    val appState by app.state.collectAsState()
    val requestSnapshot by app.requests.state.collectAsState()
    val (entries, hostStates) = rememberGlobalWaitingEntries(app)
    val shouldShow = visible && entries.isNotEmpty()
    val density = LocalDensity.current

    DisposableEffect(shouldShow) {
        if (!shouldShow) {
            app.requests.setBarHeightDp(0f)
        }
        onDispose {
            app.requests.setBarHeightDp(0f)
        }
    }

    AnimatedVisibility(
        visible = shouldShow,
        enter = slideInVertically(initialOffsetY = { it / 2 }) + fadeIn(),
        exit = slideOutVertically(targetOffsetY = { it / 2 }) + fadeOut(),
        modifier = modifier,
    ) {
        if (entries.isNotEmpty()) {
            RequestBarPill(
                entries = entries,
                hostStates = hostStates,
                activeHostFilter = appState.hostFilter,
                snapshot = requestSnapshot,
                onClick = {
                    val only = entries.singleOrNull()
                    if (only == null) app.openInbox()
                    else app.openInbox(only.host.id, "blocking:${only.id}", only.sessionId)
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp)
                    .onSizeChanged { size ->
                        val dp = with(density) { size.height.toDp().value }
                        app.requests.setBarHeightDp(dp + 8f)
                    },
            )
        }
    }
}

@Composable
private fun RequestBarPill(
    entries: List<WaitingRequestEntry>,
    hostStates: Map<String, HostUiState>,
    activeHostFilter: String?,
    snapshot: RequestStore.Snapshot,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(30.dp)
    val single = entries.singleOrNull()

    Box(
        modifier = modifier
            .yuyuPressScale(pressedScale = 0.97f)
            .yuyuGlass(
                shape = shape,
                style = YuyuGlassStyle.Tray,
                borderColor = colors.attRing,
                borderWidth = 1.dp,
            )
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (single != null) {
                Box {
                    NeedItemMark(item = single.needItem, bot = single.needItem.bot(hostStates), size = 30.dp)
                    AttentionDot(
                        size = 9.dp,
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = 3.dp, y = (-3).dp),
                    )
                }
            } else {
                // Up to 3 overlapping source marks (deduplicated by source session/task).
                val shown = entries.distinctBy { it.needItem.id }.take(3)
                Box(modifier = Modifier.width((30 + (shown.size - 1) * 18).dp)) {
                    shown.forEachIndexed { idx, entry ->
                        Box(
                            modifier = Modifier
                                .offset(x = (idx * 18).dp)
                                .border(1.5.dp, colors.card, CircleShape)
                                .clip(CircleShape),
                        ) {
                            NeedItemMark(item = entry.needItem, bot = entry.needItem.bot(hostStates), size = 28.dp)
                        }
                    }
                }
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Text(
                    text = if (single != null) {
                        single.needItem.name(hostStates)
                    } else {
                        YuyuStrings.tf("%d need you", entries.size)
                    },
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )

                if (single != null) {
                    val otherHost = activeHostFilter != null && activeHostFilter != single.host.id
                    val line = waitingEntrySummaryLine(single, snapshot)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        if (otherHost) {
                            HostSystemIcon(
                                system = single.hostState.platform,
                                size = 11.dp,
                                tint = colors.ink2,
                            )
                            Text(
                                text = "${single.hostState.name} · $line",
                                style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        } else {
                            YuyuIconView(
                                icon = waitingEntryIcon(single, snapshot),
                                size = 14.dp,
                                tint = colors.attDot,
                            )
                            Text(
                                text = line,
                                style = YuyuType.facts.copy(fontSize = 13.5.sp),
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                } else {
                    Text(
                        text = entries.map { it.needItem.name(hostStates) }.distinct().joinToString(" · "),
                        style = YuyuType.facts.copy(fontSize = 13.5.sp),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            YuyuIconView(
                icon = YuyuIcon.ChevronUp,
                size = 15.dp,
                tint = colors.ink3,
            )
        }
    }
}

/**
 * Swipeable modal bottom sheet answering EVERY pending request across all paired computers
 * in-place, auto-advancing on answer and auto-closing when the queue becomes empty.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RequestSheetHost(
    app: AppModel,
    canStayOpen: Boolean,
    onNavigate: (AppRoute) -> Unit,
) {
    val requestSnapshot by app.requests.state.collectAsState()
    val appState by app.state.collectAsState()
    val (allEntries, hostStates) = rememberGlobalWaitingEntries(app)
    val entries = remember(allEntries, requestSnapshot.sheetOrderIds) {
        orderSheetEntries(allEntries, requestSnapshot.sheetOrderIds)
    }

    LaunchedEffect(canStayOpen) {
        if (!canStayOpen && requestSnapshot.sheetOpen) {
            app.requests.closeSheet()
        }
    }
    LaunchedEffect(entries.isEmpty(), requestSnapshot.sheetOpen) {
        if (requestSnapshot.sheetOpen && entries.isEmpty()) {
            app.requests.closeSheet()
        }
    }

    if (!requestSnapshot.sheetOpen || entries.isEmpty()) return

    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    key(requestSnapshot.sheetOpenNonce) {
        val initialEntryIds = entries.map { it.id }
        val initialIndex = requestSnapshot.sheetTargetEntryId
            ?.let { target -> initialEntryIds.indexOf(target).takeIf { it >= 0 } }
            ?: 0

        var shownId by remember { mutableStateOf<String?>(initialEntryIds.getOrNull(initialIndex)) }
        var place by remember { mutableIntStateOf(initialIndex) }

        val entryIds = entries.map { it.id }
        val resolvedIndex = entryIds.indexOf(shownId).takeIf { it >= 0 }
            ?: place.coerceIn(0, max(0, entries.lastIndex))

        val pagerState = rememberPagerState(
            initialPage = resolvedIndex,
            pageCount = { entries.size },
        )

        // Keep pager synchronized when entries arrive or disappear after being answered.
        LaunchedEffect(entryIds) {
            if (entryIds.isEmpty()) {
                app.requests.closeSheet()
                return@LaunchedEffect
            }
            val currentIdx = entryIds.indexOf(shownId)
            val nextIdx = if (currentIdx >= 0) currentIdx else place.coerceIn(0, entryIds.lastIndex)
            shownId = entryIds[nextIdx]
            place = nextIdx
            if (pagerState.currentPage != nextIdx) {
                pagerState.animateScrollToPage(nextIdx)
            }
        }

        // Update tracked shownId/place when the user swipes horizontally between requests.
        LaunchedEffect(pagerState.currentPage, entryIds) {
            val page = pagerState.currentPage
            if (page in entryIds.indices) {
                shownId = entryIds[page]
                place = page
            }
        }

        // When the list changes the pager finds the shown entry again only once it is laid out.
        val pause = remember { AnswerPause() }
        var pagedIds by remember { mutableStateOf(entryIds) }
        val shownEntry = entries.firstOrNull { it.id == shownId }.takeIf { pagedIds != entryIds }
            ?: entries[pagerState.currentPage.coerceIn(0, entries.lastIndex)]
        SideEffect { pagedIds = entryIds }
        pause.show(
            item = shownEntry.answerable(snapshot = requestSnapshot),
            subject = shownEntry.request as? ThreadRequest.BotTargetAccess,
            waiting = entries.map { it.answerable(snapshot = requestSnapshot).id },
        )
        val pauseView = pause.view()
        AnnounceItemByItself(pauseView, waitingEntrySummaryLine(shownEntry, requestSnapshot))

        ModalBottomSheet(
            onDismissRequest = { app.requests.closeSheet() },
            sheetState = sheetState,
            containerColor = colors.app,
            dragHandle = null,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(bottom = 12.dp),
            ) {
                // Sheet header: "Needs you" + < 1 / N > pager
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 18.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = YuyuStrings.t("Needs you"),
                        style = YuyuType.navTitle.copy(fontSize = 18.sp),
                        color = colors.ink,
                        modifier = Modifier.weight(1f),
                    )
                    if (entries.size > 1) {
                        RequestPagerBar(
                            index = pagerState.currentPage.coerceIn(0, entries.lastIndex),
                            count = entries.size,
                            onPrev = {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                val target = (pagerState.currentPage - 1 + entries.size) % entries.size
                                scope.launch { pagerState.animateScrollToPage(target) }
                            },
                            onNext = {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                val target = (pagerState.currentPage + 1) % entries.size
                                scope.launch { pagerState.animateScrollToPage(target) }
                            },
                        )
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.line)

                HorizontalPager(
                    state = pagerState,
                    key = { page -> entries.getOrNull(page)?.id ?: page },
                    modifier = Modifier.fillMaxWidth(),
                ) { page ->
                    val entry = entries.getOrNull(page) ?: return@HorizontalPager
                    AnswerPauseScope(pauseView) {
                        RequestSheetPage(
                            app = app,
                            entry = entry,
                            hostStates = hostStates,
                            activeHostFilter = appState.hostFilter,
                            snapshot = requestSnapshot,
                            onOpen = {
                                val taskView = (entry.needItem.kind as? NeedItem.Kind.Task)?.let {
                                    requestSnapshot.taskViewFor(entry.host.id, it.task.id)
                                }
                                app.requests.closeSheet()
                                if (entry.needItem.isUnpairedTaskQuestionReply(hostStates, taskView)) {
                                    app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
                                } else {
                                    onNavigate(entry.needItem.openRoute(hostStates, taskView))
                                }
                            },
                            onOpenRoutine = { routineId ->
                                app.requests.closeSheet()
                                onNavigate(AppRoute.RoutineDetail(entry.host.id, routineId))
                            },
                            onAnswered = {
                                entry.sessionId?.let { app.requests.invalidateSession(entry.host.id, it) }
                                entry.host.scheduleRefresh()
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RequestSheetPage(
    app: AppModel,
    entry: WaitingRequestEntry,
    hostStates: Map<String, HostUiState>,
    activeHostFilter: String?,
    snapshot: RequestStore.Snapshot,
    onOpen: () -> Unit,
    onOpenRoutine: (String) -> Unit,
    onAnswered: () -> Unit,
) {
    val item = entry.needItem
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostAnswers by item.host.answers.state.collectAsState()
    val sessionAnswers = item.sessionId?.let { hostAnswers[it] } ?: SessionAnswers()
    val bot = item.bot(hostStates)
    val canOpenBot = item.canOpenBot(hostStates)
    val connected = item.hostState.linkVisual == HostLinkVisual.Online
    val elsewhere = activeHostFilter != null && activeHostFilter != item.host.id

    // Load last agent message on demand when showing a permission request.
    val isPermissionRequest = entry.request is ThreadRequest.Permission
    val permissionSessionId = entry.sessionId
    LaunchedEffect(isPermissionRequest, item.host.id, permissionSessionId, entry.askedAt, connected) {
        if (isPermissionRequest && permissionSessionId != null) {
            app.requests.ensureLastAgentText(item.host, permissionSessionId, entry.askedAt)
        }
    }
    val lastAgentText = if (isPermissionRequest && permissionSessionId != null) {
        item.host.cachedLastAgentMessage(permissionSessionId)
            ?: snapshot.lastAgentTextFor(item.host.id, permissionSessionId)
    } else {
        null
    }

    // Periodically tick relative age while the sheet is visible.
    var nowMs by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    val density = androidx.compose.ui.platform.LocalDensity.current
    val screenHeightDp = LocalConfiguration.current.screenHeightDp
    val imeBottomDp = with(density) {
        androidx.compose.foundation.layout.WindowInsets.ime.getBottom(density).toDp().value
    }
    val visibleBudgetDp = (screenHeightDp - imeBottomDp - 120f).coerceAtLeast(240f)
    val maxPageHeight = minOf(
        resolveRequestSheetMaxHeightDp(screenHeightDp),
        visibleBudgetDp,
    ).dp
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = maxPageHeight)
            .verticalScroll(rememberCardScrollState(entry.cardVersion(snapshot), writing = imeBottomDp > 0f))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // NeedHead
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .entersByItself()
                .padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(modifier = Modifier.padding(top = 2.dp)) {
                NeedItemMark(item = item, bot = bot, size = 32.dp)
                AttentionDot(
                    size = 9.dp,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 3.dp, y = (-3).dp),
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = bot?.name ?: item.title,
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (item.node?.pinnedAt != null) {
                        YuyuIconView(icon = YuyuIcon.Pin, size = 12.dp, tint = colors.faint)
                    }
                    Text(
                        text = formatRequestMeta(entry, nowMs),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }

                // Facts row (project, parent/bot/routine, host)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    when (val kind = item.kind) {
                        is NeedItem.Kind.Session -> {
                            if (bot != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    modifier = Modifier.weight(1f, fill = false),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Bot, size = 12.dp, tint = colors.ink3)
                                    Text(
                                        text = item.title,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            } else if (item.parentTitle != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    modifier = Modifier.weight(1f, fill = false),
                                ) {
                                    if (kind.summary.origin == SessionOrigin.SUBAGENT) {
                                        AgentMark(agentId = kind.summary.agentId, size = 12.dp)
                                    } else {
                                        YuyuIconView(icon = YuyuIcon.Subsession, size = 12.dp, tint = colors.ink3)
                                    }
                                    Text(
                                        text = item.parentTitle,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            } else if (kind.summary.scratch) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Chat, size = 12.dp, tint = colors.ink3)
                                    Text(
                                        text = YuyuStrings.t("No project"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                    )
                                }
                            } else {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    modifier = Modifier.weight(1f, fill = false),
                                ) {
                                    ProjectIconMark(
                                        icon = item.hostState.projectIcon(kind.summary.projectPath),
                                        size = 13.dp,
                                        defaultTint = colors.ink3,
                                    )
                                    Text(
                                        text = item.hostState.projectName(kind.summary.projectPath),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                        is NeedItem.Kind.BotMain -> {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                modifier = Modifier.weight(1f, fill = false),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Bot, size = 12.dp, tint = colors.ink3)
                                Text(
                                    text = kind.bot.name,
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        is NeedItem.Kind.Task -> {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                modifier = Modifier.weight(1f, fill = false),
                            ) {
                                ProjectIconMark(
                                    icon = item.hostState.projectIcon(kind.task.projectPath),
                                    size = 13.dp,
                                    defaultTint = colors.ink3,
                                )
                                Text(
                                    text = item.hostState.projectName(kind.task.projectPath),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        is NeedItem.Kind.Run -> {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                modifier = Modifier.weight(1f, fill = false),
                            ) {
                                val path = kind.routine.projectPath
                                if (!path.isNullOrBlank()) {
                                    ProjectIconMark(
                                        icon = item.hostState.projectIcon(path),
                                        size = 13.dp,
                                        defaultTint = colors.ink3,
                                    )
                                    Text(
                                        text = item.hostState.projectName(path),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                } else {
                                    YuyuIconView(icon = YuyuIcon.Chat, size = 12.dp, tint = colors.ink3)
                                    Text(
                                        text = YuyuStrings.t("No project"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                    )
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.weight(1f))

                    if (elsewhere || hostStates.size > 1) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            HostSystemIcon(
                                system = item.hostState.platform,
                                size = 11.dp,
                                tint = colors.ink3,
                            )
                            Text(
                                text = item.hostState.name,
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        // Tinted "It just said" context block above permission requests when the session has a last agent message.
        if (!lastAgentText.isNullOrBlank()) {
            LastAgentContextBlock(
                text = lastAgentText,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        // Request body
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = colors.card,
            border = BorderStroke(0.5.dp, colors.line),
            modifier = Modifier
                .fillMaxWidth()
                .dropsPausedTaps()
                .alpha(if (connected) 1f else 0.6f),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val explicitRequest = entry.request
                val explicitSuggestion = entry.suggestion
                when {
                    explicitSuggestion != null -> {
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Workflow, size = 16.dp, tint = colors.attDot)
                            Text(
                                text = YuyuStrings.tf(
                                    "Suggests running %@ as a workflow",
                                    explicitSuggestion.title ?: explicitSuggestion.task,
                                ),
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                            )
                        }
                    }
                    explicitRequest != null && item.sessionId != null -> {
                        val sessionSummary = (item.kind as? NeedItem.Kind.Session)?.summary
                        val isBotWorkSession = sessionSummary?.isBotWork == true
                        val botMainTarget = resolveBotWorkMainAnswerSession(
                            isBotWorkSession = isBotWorkSession,
                            request = explicitRequest,
                            needBot = bot,
                        )
                        val botHomeHost = (bot?.hostId ?: botMainTarget?.first)?.let { app.pairedBotHomeHostById(it) }
                        val botHomeState = botHomeHost?.state?.collectAsState()?.value
                        val matchingWorkReq = if (isBotWorkSession) {
                            findBotWorkRequest(
                                requests = botHomeState?.botRequests.orEmpty(),
                                workSessionId = item.sessionId!!,
                                explicitRequestId = sessionSummary?.bot?.requestId,
                                workHostId = item.host.id,
                                botId = sessionSummary?.bot?.botId,
                            )
                        } else {
                            null
                        }
                        var directRestricted by remember(item.id, explicitRequest.id) { mutableStateOf(false) }
                        val route = resolveBotWorkApprovalRoute(
                            isBotWorkSession = isBotWorkSession,
                            request = explicitRequest,
                            workHostId = item.host.id,
                            workSessionId = item.sessionId!!,
                            workRequest = matchingWorkReq,
                            botHomeHostId = bot?.hostId ?: botMainTarget?.first,
                            botHomeHostOnline = botHomeHost?.isOnline == true,
                            botMainSessionId = botMainTarget?.second ?: bot?.bot?.mainSessionId,
                            directRestrictedByHost = directRestricted,
                        )
                        val effectiveFailure = sessionAnswers.failure(explicitRequest)
                        if (route is BotWorkApprovalRoute.FallbackBanner) {
                            // 旧版主机拒绝工作会话直审且无可用自动回落目标时，引导前往 Bot 主对话处理
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = YuyuStrings.t("Respond to this request in the Bot's chat."),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                                YuyuButton(
                                    text = if (canOpenBot) YuyuStrings.t("Open Bot chat") else YuyuStrings.t("Open session"),
                                    icon = YuyuIcon.Chat,
                                    style = YuyuButtonStyle.Primary,
                                    compact = true,
                                    onClick = onOpen,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        } else {
                            val directRoute = route as BotWorkApprovalRoute.Direct
                            val targetHost = if (botHomeHost != null && directRoute.targetHostId == botHomeHost.id) {
                                botHomeHost
                            } else {
                                item.host
                            }
                            val fallbackHost = directRoute.fallbackHostId?.let { fhid ->
                                if (fhid == botHomeHost?.id) botHomeHost else app.pairedBotHomeHostById(fhid)
                            }
                            val targetConnected = if (targetHost.id != item.host.id) {
                                targetHost.isOnline
                            } else {
                                connected
                            }
                            val trackingSid = item.sessionId!!
                            val reloadStatus = sessionAnswers.conflictReloadStatus(explicitRequest)
                            SheetThreadRequestBody(
                                request = explicitRequest,
                                host = item.host,
                                failure = effectiveFailure,
                                hostState = item.hostState,
                                sessionId = trackingSid,
                                connected = targetConnected,
                                reloadStatus = reloadStatus,
                                onReload = {
                                    scope.launch {
                                        item.host.answers.reloadAfterConflict(
                                            sessionId = trackingSid,
                                            request = explicitRequest,
                                        ) {
                                            app.requests.rereadSessionForConflict(item.host, trackingSid)
                                        }
                                    }
                                },
                                onAnswer = { decision, payload ->
                                    if (!targetConnected) return@SheetThreadRequestBody
                                    item.host.answers.answerWithFallback(
                                        trackingSessionId = item.sessionId!!,
                                        targetSessionId = directRoute.targetSessionId,
                                        targetClient = targetHost.client,
                                        request = explicitRequest,
                                        decision = decision,
                                        payload = payload,
                                        fallbackClient = fallbackHost?.client,
                                        fallbackSessionId = directRoute.fallbackSessionId,
                                        botWork = botWorkReplyRoute(
                                            item.host, item.sessionId!!, botHomeHost, explicitRequest,
                                            sessionSummary?.bot, matchingWorkReq, directRoute,
                                        ),
                                        onRestrictedFailure = { directRestricted = true },
                                        onAnswered = {
                                            if (targetHost.id != item.host.id) {
                                                app.requests.invalidateSession(targetHost.id, directRoute.targetSessionId)
                                                targetHost.scheduleRefresh()
                                            }
                                            if (fallbackHost != null && directRoute.fallbackSessionId != null) {
                                                app.requests.invalidateSession(fallbackHost.id, directRoute.fallbackSessionId)
                                                fallbackHost.scheduleRefresh()
                                            }
                                            onAnswered()
                                        },
                                    )
                                },
                                onOpenSession = onOpen,
                                onOpenRoutine = onOpenRoutine,
                            )
                        }
                    }
                    item.kind is NeedItem.Kind.Task -> {
                        val kind = item.kind
                        val view = snapshot.taskViewFor(item.host.id, kind.task.id)
                        val need = item.taskNeed(view)
                        val epoch = item.hostState.onlineEpoch
                        var busy by remember(item.host, kind.task.id, epoch, view, need) { mutableStateOf(false) }
                        var taskError by remember(item.host, kind.task.id, epoch, view, need) { mutableStateOf<String?>(null) }
                        var taskNeedsReload by remember(item.host, kind.task.id, epoch, view, need) { mutableStateOf(false) }
                        var taskReloading by remember(item.host, kind.task.id, epoch, view, need) { mutableStateOf(false) }
                        val askingQuestion = (need as? TaskNeed.Asking)?.question?.takeIf { it.isNotBlank() }
                            ?: if (need == null) kind.task.askingQuestionStep?.question?.takeIf { it.isNotBlank() } else null
                        val askingStepName = when {
                            need is TaskNeed.Asking -> {
                                val localeKey = if (YuyuStrings.isChinese()) "zh-CN" else "en"
                                view?.workflow?.stepName(need.stepId, localeKey)
                                    ?: kind.task.steps.firstOrNull { it.id == need.stepId }?.name
                                    ?: need.stepId
                            }
                            askingQuestion != null -> kind.task.askingQuestionStep?.name.orEmpty()
                            else -> ""
                        }

                        if (askingQuestion != null) {
                            Row(
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.ChatQuestion, size = 16.dp, tint = colors.attDot)
                                Text(
                                    text = if (askingStepName.isNotBlank()) {
                                        YuyuStrings.tf("Waiting for you · %@ (step)", askingStepName)
                                    } else {
                                        YuyuStrings.t("Waiting for you (step)")
                                    },
                                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                    color = colors.ink,
                                )
                            }
                            YuyuMarkdown(
                                markdown = askingQuestion,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Open session to reply"),
                                icon = YuyuIcon.Chat,
                                style = YuyuButtonStyle.Primary,
                                maxLines = Int.MAX_VALUE,
                                onClick = onOpen,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        } else {
                            Row(
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Review, size = 16.dp, tint = colors.attDot)
                                Text(
                                    text = taskNeedSummaryLine(need, view, kind.task, connected),
                                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                    color = colors.ink,
                                )
                            }

                            when (need) {
                                is TaskNeed.Review -> {
                                    AnswerRow {
                                        YuyuButton(
                                            text = YuyuStrings.t("Approve"),
                                            style = YuyuButtonStyle.Primary,
                                            enabled = connected && !busy && !taskNeedsReload && !taskReloading,
                                            onClick = {
                                                busy = true
                                                taskError = null
                                                scope.launch {
                                                    item.host.answers.verifiedGivenHere(entry.id, allows = true) {
                                                        runCatching {
                                                            checkTaskAnswer(app, item.host, epoch, view, need)
                                                            item.host.client.reviewRound(
                                                                taskId = kind.task.id,
                                                                roundId = need.roundId,
                                                                approve = true,
                                                                note = null,
                                                            )
                                                        }
                                                    }?.onSuccess {
                                                        if (app.lock.locked.value || app.hostById(item.host.id) !== item.host ||
                                                            item.host.state.value.onlineEpoch != epoch) return@onSuccess
                                                        item.host.scheduleRefresh()
                                                        onAnswered()
                                                    }?.onFailure { err ->
                                                        taskError = err.message ?: YuyuStrings.t("Could not approve step")
                                                        if (err is StaleTaskAnswer || (err as? HostRpcException)?.code == "conflict") {
                                                            taskReloading = true
                                                            val refreshed = app.requests.readTask(item.host, kind.task.id)
                                                            taskReloading = false
                                                            taskNeedsReload = !refreshed
                                                        }
                                                    }
                                                    busy = false
                                                }
                                            },
                                            modifier = Modifier.mainAnswer().weight(1f),
                                        )
                                        YuyuButton(
                                            text = YuyuStrings.t("Open task"),
                                            style = YuyuButtonStyle.Subtle,
                                            onClick = onOpen,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                                is TaskNeed.Stuck -> {
                                    AnswerRow {
                                        YuyuButton(
                                            text = YuyuStrings.t("Retry step"),
                                            style = YuyuButtonStyle.Primary,
                                            enabled = connected && !busy && !taskNeedsReload && !taskReloading,
                                            onClick = {
                                                busy = true
                                                taskError = null
                                                scope.launch {
                                                    item.host.answers.givenHere(entry.id) {
                                                        runCatching {
                                                            checkTaskAnswer(app, item.host, epoch, view, need)
                                                            item.host.client.retryStep(
                                                                taskId = kind.task.id,
                                                                stepId = need.stepId,
                                                                note = null,
                                                            )
                                                        }
                                                    }.onSuccess {
                                                        if (app.lock.locked.value || app.hostById(item.host.id) !== item.host ||
                                                            item.host.state.value.onlineEpoch != epoch) return@onSuccess
                                                        item.host.scheduleRefresh()
                                                        onAnswered()
                                                    }.onFailure { err ->
                                                        taskError = err.message ?: YuyuStrings.t("Could not retry step")
                                                        if (err is StaleTaskAnswer || (err as? HostRpcException)?.code == "conflict") {
                                                            taskReloading = true
                                                            val refreshed = app.requests.readTask(item.host, kind.task.id)
                                                            taskReloading = false
                                                            taskNeedsReload = !refreshed
                                                        }
                                                    }
                                                    busy = false
                                                }
                                            },
                                            modifier = Modifier.mainAnswer().weight(1f),
                                        )
                                        YuyuButton(
                                            text = YuyuStrings.t("Open task"),
                                            style = YuyuButtonStyle.Subtle,
                                            onClick = onOpen,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                                else -> {
                                    YuyuButton(
                                        text = YuyuStrings.t("Open task"),
                                        icon = YuyuIcon.External,
                                        style = YuyuButtonStyle.Primary,
                                        onClick = onOpen,
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                }
                            }
                        }

                        if (taskError != null) {
                            HostBanner(text = taskError!!)
                        }
                        if (taskNeedsReload || taskReloading) {
                            YuyuButton(
                                text = YuyuStrings.t("Read again"),
                                icon = YuyuIcon.Refresh,
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                loading = taskReloading,
                                enabled = connected && !taskReloading,
                                onClick = {
                                    taskReloading = true
                                    scope.launch {
                                        val ok = app.requests.readTask(item.host, kind.task.id)
                                        taskReloading = false
                                        if (ok) {
                                            taskNeedsReload = false
                                            taskError = null
                                        }
                                    }
                                },
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                    else -> {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Clock, size = 15.dp, tint = colors.attDot)
                            Text(
                                text = waitingEntrySummaryLine(entry, snapshot),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    }
                }
            }
        }

        // Footer link ("Open session" / "Open <Bot>" / "Open run") -- tasks already have Open task button
        val footerText = requestSheetFooterText(item, hostStates, bot, canOpenBot)
        if (footerText != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(onClick = onOpen)
                    .padding(vertical = 12.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = footerText,
                    style = YuyuType.button,
                    color = colors.primaryInk,
                )
                Spacer(modifier = Modifier.width(4.dp))
                YuyuIconView(
                    icon = YuyuIcon.ChevronRight,
                    size = 13.dp,
                    tint = colors.primaryInk,
                )
            }
        }
    }
}

/**
 * Tinted "It just said" context block placed above a permission card in the request sheet.
 * Shows three lines with a subtle bottom fade when truncated; tapping toggles full expansion.
 */
@Composable
private fun LastAgentContextBlock(
    text: String,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    var expanded by remember(text) { mutableStateOf(false) }
    var overflowed by remember(text) { mutableStateOf(false) }
    val bgColor = colors.subtle

    Column(
        modifier = modifier
            .clip(shape)
            .background(bgColor)
            .border(0.5.dp, colors.lineSubtle, shape)
            .clickable { expanded = !expanded }
            .animateContentSize()
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = YuyuStrings.t("It just said"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink3,
                modifier = Modifier.weight(1f),
            )
            if (overflowed || expanded) {
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                    size = 13.dp,
                    tint = colors.ink3,
                )
            }
        }
        Box(modifier = Modifier.fillMaxWidth()) {
            Text(
                text = text.trim(),
                style = YuyuType.facts.copy(lineHeight = 19.sp),
                color = colors.ink2,
                maxLines = if (expanded) Int.MAX_VALUE else 3,
                overflow = TextOverflow.Clip,
                onTextLayout = { layout ->
                    if (!expanded) {
                        overflowed = layout.hasVisualOverflow
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
            if (!expanded && overflowed) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .height(24.dp)
                        .background(
                            Brush.verticalGradient(
                                colors = listOf(Color.Transparent, bgColor),
                            ),
                        ),
                )
            }
        }
    }
}

@Composable
internal fun SheetThreadRequestBody(
    request: ThreadRequest,
    host: HostModel,
    failure: String?,
    hostState: HostUiState,
    sessionId: String?,
    connected: Boolean,
    onAnswer: (decision: String, payload: Map<String, Any?>) -> Unit,
    onOpenSession: () -> Unit,
    onOpenRoutine: (String) -> Unit,
    reloadStatus: ConflictReloadStatus? = null,
    onReload: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val sessionAgentName = resolveSessionAgentName(hostState, sessionId)
    Row(
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .padding(top = 1.dp)
                .size(22.dp)
                .clip(RoundedCornerShape(6.dp))
                .background(colors.attTint),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = requestIcon(request), size = 13.dp, tint = colors.attDot)
        }
        Text(
            text = formatRequestHeaderHeadline(requestHeader(request, hostState.name, sessionAgentName)),
            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
            color = colors.ink,
            maxLines = REQUEST_HEADER_MAX_LINES,
            overflow = TextOverflow.Ellipsis,
            softWrap = true,
            modifier = Modifier.weight(1f),
        )
    }

    val needsReload = reloadStatus != null
    RequestInteractiveContent(
        request = request,
        host = host,
        compact = false,
        confirmEnabled = !needsReload,
        onAnswer = { decision, payload ->
            if (connected && (!needsReload || !answerAllows(request, decision, payload))) {
                onAnswer(decision, payload)
            }
        },
        onOpenSession = onOpenSession,
        hostState = hostState,
        onOpenRoutine = onOpenRoutine,
        sessionId = sessionId,
    )

    if (failure != null) {
        HostBanner(text = failure)
    }
    if (reloadStatus != null && onReload != null) {
        YuyuButton(
            text = YuyuStrings.t("Read again"),
            icon = YuyuIcon.Refresh,
            style = YuyuButtonStyle.Primary,
            compact = true,
            loading = reloadStatus == ConflictReloadStatus.REFRESHING,
            enabled = connected && reloadStatus != ConflictReloadStatus.REFRESHING,
            onClick = onReload,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** Source mark for a pending request: Bot avatar, agent bubble, or segmented task ring. */
@Composable
internal fun NeedItemMark(
    item: NeedItem,
    bot: NeedBot?,
    size: Dp = 30.dp,
) {
    val colors = Palette.colors
    val avatarHost = bot?.let {
        if (it.hostId == item.host.id) {
            item.host.takeIf { h -> h.isPairedBotHomeHost }
        } else {
            item.host.app?.pairedBotHomeHostById(it.hostId)
        }
    }
    if (bot != null && bot.bot != null && avatarHost != null) {
        BotAvatarView(
            avatar = bot.bot.avatar,
            name = bot.name,
            size = size,
            host = avatarHost,
            botId = bot.botId,
        )
    } else {
        when (val kind = item.kind) {
            is NeedItem.Kind.Session -> {
                Box(
                    modifier = Modifier
                        .size(size)
                        .clip(CircleShape)
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    AgentMark(
                        agentId = kind.summary.agentId,
                        size = size * 0.56f,
                        color = item.hostState.agentColor(kind.summary.agentId),
                        dotRingColor = colors.subtle,
                    )
                }
            }
            is NeedItem.Kind.BotMain -> {
                BotAvatarView(
                    avatar = kind.bot.avatar,
                    name = kind.bot.name,
                    size = size,
                    host = item.host,
                    botId = kind.bot.id,
                    isPrivate = kind.bot.isPrivate,
                )
            }
            is NeedItem.Kind.Task -> {
                WorkflowSegmentedRing(steps = kind.task.toSegmentStates(), size = size)
            }
            is NeedItem.Kind.Run -> {
                Box(
                    modifier = Modifier
                        .size(size)
                        .clip(CircleShape)
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    AgentMark(agentId = item.hostState.runAgentId(kind.routine), size = size * 0.56f)
                }
            }
        }
    }
}

/** Footer label for [RequestSheetPage], matching [NeedItem.openRoute] via `canOpenBotOnHost`. */
internal fun requestSheetFooterText(
    item: NeedItem,
    hostStates: Map<String, HostUiState>,
    bot: NeedBot? = item.bot(hostStates),
    canOpenBot: Boolean = item.canOpenBot(hostStates),
): String? = when (val kind = item.kind) {
    is NeedItem.Kind.Session -> if (canOpenBot && bot != null) {
        YuyuStrings.tf("Open %@", bot.name)
    } else {
        YuyuStrings.t("Open session")
    }
    is NeedItem.Kind.BotMain -> when {
        canOpenBot -> YuyuStrings.tf("Open %@", kind.bot.name)
        kind.sessionId != null -> YuyuStrings.t("Open session")
        else -> null
    }
    is NeedItem.Kind.Run -> YuyuStrings.t("Open run")
    is NeedItem.Kind.Task -> null
}

/** Single-line summary of what a [WaitingRequestEntry] is asking for. */
internal fun waitingEntrySummaryLine(entry: WaitingRequestEntry, snapshot: RequestStore.Snapshot): String {
    entry.suggestion?.let { s ->
        return YuyuStrings.tf("Suggests a workflow: %@", s.title ?: s.task)
    }
    entry.request?.let { req ->
        return requestHeadline(req, entry.hostState.name)
    }
    return needItemSummaryLine(entry.needItem, snapshot)
}

internal fun waitingEntryIcon(entry: WaitingRequestEntry, snapshot: RequestStore.Snapshot): YuyuIcon {
    if (entry.suggestion != null) return YuyuIcon.Workflow
    entry.request?.let { return requestIcon(it) }
    return needItemIcon(entry.needItem, snapshot)
}

/** Single-line summary of what a [NeedItem] is asking for. */
internal fun needItemSummaryLine(item: NeedItem, snapshot: RequestStore.Snapshot): String {
    val connected = item.hostState.linkVisual == HostLinkVisual.Online
    when (val kind = item.kind) {
        is NeedItem.Kind.BotMain -> {
            val sid = kind.sessionId
            if (sid != null) {
                snapshot.suggestionFor(item.host.id, sid)?.let { s ->
                    return YuyuStrings.tf("Suggests a workflow: %@", s.title ?: s.task)
                }
                val ask = snapshot.waitingRequestsFor(item.host.id, sid).firstOrNull()
                if (ask != null) return requestHeadline(ask, item.hostState.name)
            }
            return if (kind.bot.needsYouCount > 1) {
                YuyuStrings.tf("%lld waiting", kind.bot.needsYouCount)
            } else {
                YuyuStrings.t("Needs your answer")
            }
        }
        is NeedItem.Kind.Task -> {
            val view = snapshot.taskViewFor(item.host.id, kind.task.id)
            return taskNeedSummaryLine(item.taskNeed(view), view, kind.task, connected)
        }
        is NeedItem.Kind.Session -> {
            snapshot.suggestionFor(item.host.id, kind.summary.id)?.let { s ->
                return YuyuStrings.tf("Suggests a workflow: %@", s.title ?: s.task)
            }
            val ask = snapshot.waitingRequestsFor(item.host.id, kind.summary.id).firstOrNull()
            if (ask != null) return requestHeadline(ask, item.hostState.name)
            return if (connected) YuyuStrings.t("Reading the request…") else YuyuStrings.t("Waiting for you (board)")
        }
        is NeedItem.Kind.Run -> {
            val ask = snapshot.waitingRequestsFor(item.host.id, kind.sessionId).firstOrNull()
            if (ask != null) return requestHeadline(ask, item.hostState.name)
            return if (connected) YuyuStrings.t("Reading the request…") else YuyuStrings.t("Waiting for you (board)")
        }
    }
}

internal fun needItemIcon(item: NeedItem, snapshot: RequestStore.Snapshot): YuyuIcon {
    if (item.kind is NeedItem.Kind.Task) {
        val view = snapshot.taskViewFor(item.host.id, item.kind.task.id)
        val need = item.taskNeed(view)
        val hasQuestion = (need as? TaskNeed.Asking)?.question?.isNotBlank() == true ||
            (need == null && item.kind.task.askingQuestionStep != null)
        return if (hasQuestion) YuyuIcon.ChatQuestion else YuyuIcon.Review
    }
    val sid = item.sessionId ?: return YuyuIcon.Clock
    if (snapshot.suggestionFor(item.host.id, sid) != null) return YuyuIcon.Workflow
    return snapshot.waitingRequestsFor(item.host.id, sid).firstOrNull()?.let { requestIcon(it) }
        ?: YuyuIcon.Clock
}

internal fun taskNeedSummaryLine(
    need: TaskNeed?,
    view: TaskView?,
    task: TaskSummary,
    connected: Boolean,
): String {
    fun stepName(stepId: String): String =
        task.steps.firstOrNull { it.id == stepId }?.name
            ?: view?.workflow?.steps?.firstOrNull { it.id == stepId }?.name
            ?: stepId

    return when (need) {
        is TaskNeed.Review -> YuyuStrings.tf("%@ is waiting for your review", stepName(need.stepId))
        is TaskNeed.Person -> YuyuStrings.tf("Your turn: %@", stepName(need.stepId))
        is TaskNeed.Asking -> need.question?.takeIf { it.isNotBlank() }?.let(::formatWorkflowQuestionPreview)
            ?: if (connected) YuyuStrings.t("Reading what it waits for…") else YuyuStrings.t("Waiting for you (board)")
        is TaskNeed.Stuck -> YuyuStrings.tf("%@ is stuck", stepName(need.stepId))
        is TaskNeed.Blocked -> YuyuStrings.tf("%@ can’t start", stepName(need.stepId))
        is TaskNeed.EndMerge -> YuyuStrings.t("The task’s branch didn’t merge at the end")
        is TaskNeed.CircuitBreaker -> YuyuStrings.t("Task paused by circuit breaker")
        else -> task.askingQuestionStep?.question?.let(::formatWorkflowQuestionPreview)
            ?: if (connected) YuyuStrings.t("Reading what it waits for…") else YuyuStrings.t("Waiting for you (board)")
    }
}

private fun formatRequestMeta(entry: WaitingRequestEntry, nowMs: Long): String {
    val ago = formatCompactRelativeMs(entry.askedAt.toLong(), nowMs)
    val item = entry.needItem
    if (item.kind is NeedItem.Kind.Task) {
        val total = item.kind.task.steps.size
        val done = item.kind.task.steps.count { it.state == StepState.DONE }
        if (total > 0) return "$done/$total · $ago"
    }
    return ago
}

internal fun formatCompactRelativeMs(epochMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (epochMs <= 0L) return ""
    val diffSec = max(0L, (nowMs - epochMs) / 1000L)
    return when {
        diffSec < 60L -> YuyuStrings.t("Now")
        diffSec < 3600L -> YuyuStrings.tf("%dm", (diffSec / 60L).toInt())
        diffSec < 86400L -> YuyuStrings.tf("%dh", (diffSec / 3600L).toInt())
        diffSec < 7 * 86400L -> YuyuStrings.tf("%dd", (diffSec / 86400L).toInt())
        else -> YuyuStrings.tf("%dw", (diffSec / (7 * 86400L)).toInt())
    }
}
