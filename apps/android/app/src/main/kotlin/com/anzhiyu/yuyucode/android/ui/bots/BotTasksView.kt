package com.anzhiyu.yuyucode.android.ui.bots
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.formatModelChoiceLabel
import com.anzhiyu.yuyucode.android.app.work
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.SwipeRevealRow
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.common.swipeRevealSemantics
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.model.BotChannelReplyWait
import com.anzhiyu.yuyucode.kit.model.BotGrantAsk
import com.anzhiyu.yuyucode.kit.model.BotHandoffView
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotTargetAuthorization
import com.anzhiyu.yuyucode.kit.model.BotTaskSections
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.awaitsDeliveryAction
import com.anzhiyu.yuyucode.kit.model.canArchive
import com.anzhiyu.yuyucode.kit.model.endTimestampMs
import com.anzhiyu.yuyucode.kit.model.groupDoneByChat
import com.anzhiyu.yuyucode.kit.model.groupDoneByDay
import com.anzhiyu.yuyucode.kit.model.isCutOff
import com.anzhiyu.yuyucode.kit.model.interruptedRoutineId
import com.anzhiyu.yuyucode.kit.model.isInterruptedWaiting
import com.anzhiyu.yuyucode.kit.model.notDoneBuckets
import com.anzhiyu.yuyucode.kit.yuyu.shownSummary

// ============================================================================
// 1. BotTasksView (Live forward-flow tasks + bottom floating Not-Done dock)
// ============================================================================

@Composable
fun BotTasksView(
    app: AppModel,
    host: HostModel,
    bot: BotView,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    val isOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val sessionsById = remember(hostState.sessions) { hostState.sessions.associateBy { it.id } }

    var selectedChatId by rememberSaveable(host.id, bot.id) { mutableStateOf<String?>(null) }
    var openedSwipeKey by remember { mutableStateOf<String?>(null) }
    var movingRequest by remember { mutableStateOf<BotRequest?>(null) }
    var showNotDoneSheet by remember { mutableStateOf(false) }

    val allBotRequests = remember(hostState.botRequests, bot.id) {
        hostState.botRequests.filter { it.botId == bot.id }
    }

    // Build per-chat filter options from requests carrying a source sessionId/chatId
    val chatFilters = remember(allBotRequests, bot.chats, sessionsById) {
        val seen = LinkedHashMap<String, String>()
        allBotRequests.forEach { req ->
            val chat = req.source.sessionId?.let { bot.chatForSessionId(it) }
                ?: req.source.chatId?.let { bot.chat(it) }
            if (chat != null && !seen.containsKey(chat.id)) {
                seen[chat.id] = chatDisplayTitle(chat, bot, sessionsById)
            }
        }
        seen.entries.map { it.key to it.value }
    }

    val filteredRequests = remember(allBotRequests, selectedChatId, bot.chats) {
        val cid = selectedChatId ?: return@remember allBotRequests
        val targetChat = bot.chat(cid)
        allBotRequests.filter { req ->
            req.source.chatId == cid ||
                (targetChat?.sessionId != null && req.source.sessionId == targetChat.sessionId)
        }
    }

    val sections = remember(filteredRequests) { BotTaskSections.build(filteredRequests) }
    val grantAsks = remember(bot.grantAsks, selectedChatId) {
        val asks = bot.grantAsks.orEmpty()
        if (selectedChatId == null) asks
        else {
            val sid = bot.chat(selectedChatId!!)?.sessionId
            asks.filter { it.sessionId == sid }
        }
    }
    val channelReplies = remember(bot.channelReplies, selectedChatId) {
        val waits = bot.channelReplies.orEmpty()
        if (selectedChatId == null) waits
        else waits.filter { it.chatId == selectedChatId }
    }
    val handedOff = remember(bot, hostState.botRequests) { handedOffJobs(bot, hostState.botRequests) }

    /** Rows for [jobs] of the group that own jobs in [status] are listed in. */
    fun LazyListScope.handedOffRows(jobs: List<BotHandoffView>, status: BotRequestStatus) {
        items(LazyListKeyUtils.deduplicateByKey(jobs) { it.id }, key = { "ho_${it.id}" }) { handoff ->
            BotHandoffRow(
                handoff = handoff,
                status = status,
                targetBotName = hostState.bot(handoff.toBotId)?.name ?: handoff.toBotId,
                cutOff = status == BotRequestStatus.WaitingUser &&
                    resolveLinkedHandoffRequest(hostState.botRequests, handoff.id)?.isCutOff == true,
                onClick = {
                    // What it asks waits in the chat that handed the job out.
                    val askedIn = bot.chatForSessionId(handoff.fromSessionId)
                        .takeIf { status == BotRequestStatus.WaitingUser }
                    when {
                        askedIn != null -> onNavigate(AppRoute.BotChat(host.id, bot.id, askedIn.id))
                        handoff.toBotId.isNotBlank() -> onNavigate(AppRoute.BotPage(host.id, handoff.toBotId))
                    }
                },
            )
        }
    }

    fun dismissRequestsWithUndo(ids: List<String>) {
        if (ids.isEmpty() || !isOnline) return
        scope.launch {
            host.archiveBotRequests(ids)
                .onSuccess {
                    val msg = if (ids.size == 1) {
                        YuyuStrings.t("Task dismissed")
                    } else {
                        YuyuStrings.tf("Dismissed %lld tasks", ids.size.toLong())
                    }
                    app.showAsyncToast(
                        message = msg,
                        actionLabel = YuyuStrings.t("Undo"),
                        onAction = {
                            host.unarchiveBotRequests(ids)
                                .onFailure { err ->
                                    app.showToast(
                                        err.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Undo failed"),
                                    )
                                }
                        },
                    )
                }
                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
        }
    }

    val hasAnyActiveContent = grantAsks.isNotEmpty() ||
        channelReplies.isNotEmpty() ||
        sections.needsYou.isNotEmpty() ||
        sections.running.isNotEmpty() ||
        sections.queued.isNotEmpty() ||
        sections.waitingHost.isNotEmpty() ||
        sections.todayDone.isNotEmpty() ||
        handedOff != HandedOffJobs()

    val bottomDockPadding = if (sections.notDone.isNotEmpty()) 116.dp else 28.dp

    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
                start = 16.dp,
                end = 16.dp,
                top = 12.dp,
                bottom = bottomDockPadding,
            ),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Slot & daily usage meter
            item(key = "tasks_meter") {
                BotQuotaMeterCard(
                    bot = bot,
                    activeCount = sections.running.size + sections.needsYou.count { it.status == BotRequestStatus.WaitingUser },
                    handedOffCount = handedOff.running.size,
                    todayCount = remember(bot, allBotRequests, handedOff) { jobsToday(bot, allBotRequests, handedOff) },
                )
            }

            // Per-chat filter chips
            if (chatFilters.size >= 2) {
                item(key = "tasks_chat_filter") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        BotFilterChip(
                            label = YuyuStrings.t("All chats"),
                            selected = selectedChatId == null,
                            onClick = { selectedChatId = null },
                        )
                        chatFilters.forEach { (cid, title) ->
                            BotFilterChip(
                                label = title,
                                selected = selectedChatId == cid,
                                onClick = { selectedChatId = cid },
                            )
                        }
                    }
                }
            }

            if (!hasAnyActiveContent) {
                item(key = "tasks_empty") {
                    BotDetailEmptyStage(
                        icon = YuyuIcon.TaskDaily,
                        title = YuyuStrings.t("No active tasks"),
                        subtitle = YuyuStrings.tf(
                            "Background jobs %@ runs across your computers appear here.",
                            bot.name,
                        ),
                    )
                }
            }

            // 1. Needs you (grant asks + channel reply waits + waiting requests/deliveries)
            if (grantAsks.isNotEmpty() || channelReplies.isNotEmpty() || sections.needsYou.isNotEmpty() ||
                handedOff.needsYou.isNotEmpty()
            ) {
                item(key = "sec_needs_you") {
                    val total = grantAsks.size + channelReplies.size + sections.needsYou.size + handedOff.needsYou.size
                    BotTaskSectionHeader(
                        title = YuyuStrings.t("Needs you"),
                        count = total,
                        tint = colors.att,
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(grantAsks) { it.id }, key = { "grant_${it.id}" }) { ask ->
                    BotGrantAskRow(
                        ask = ask,
                        onClick = {
                            val chat = bot.chatForSessionId(ask.sessionId)
                            if (chat != null) {
                                onNavigate(AppRoute.BotChat(host.id, bot.id, chat.id))
                            } else {
                                onNavigate(AppRoute.Session(SessionRef(host.id, ask.sessionId)))
                            }
                        },
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(channelReplies) { it.id }, key = { "creply_${it.id}" }) { reply ->
                    BotChannelReplyWaitRow(
                        wait = reply,
                        onClick = { onNavigate(AppRoute.BotChat(host.id, bot.id, reply.chatId)) },
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(sections.needsYou) { it.id }, key = { "needs_${it.id}" }) { req ->
                    BotTaskRequestRow(
                        req = req,
                        highlight = true,
                        onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id)) },
                        inlineActions = if (isOnline && req.isInterruptedWaiting) {
                            {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Resume"),
                                        icon = YuyuIcon.Play,
                                        style = YuyuButtonStyle.Primary,
                                        compact = true,
                                        onClick = { host.retryPendingBotRequest(req.id) },
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Cancel"),
                                        style = YuyuButtonStyle.Ghost,
                                        compact = true,
                                        onClick = { host.cancelBotRequest(req.id) },
                                    )
                                }
                            }
                        } else null,
                    )
                }
                handedOffRows(handedOff.needsYou, BotRequestStatus.WaitingUser)
            }

            // 2. Running
            if (sections.running.isNotEmpty() || handedOff.running.isNotEmpty()) {
                item(key = "sec_running") {
                    BotTaskSectionHeader(
                        title = YuyuStrings.t("Running"),
                        count = sections.running.size + handedOff.running.size,
                        tint = colors.att,
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(sections.running) { it.id }, key = { "run_${it.id}" }) { req ->
                    BotTaskRequestRow(
                        req = req,
                        onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id)) },
                    )
                }
                handedOffRows(handedOff.running, BotRequestStatus.Running)
            }

            // 3. Queued
            if (sections.queued.isNotEmpty() || handedOff.queued.isNotEmpty()) {
                item(key = "sec_queued") {
                    BotTaskSectionHeader(
                        title = YuyuStrings.t("Queued"),
                        count = sections.queued.size + handedOff.queued.size,
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(sections.queued) { it.id }, key = { "q_${it.id}" }) { req ->
                    BotTaskRequestRow(
                        req = req,
                        onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id)) },
                        inlineActions = if (isOnline) {
                            {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Move to front"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = {
                                            scope.launch {
                                                host.moveBotRequestToFront(req.id)
                                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
                                            }
                                        },
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Cancel"),
                                        style = YuyuButtonStyle.Ghost,
                                        compact = true,
                                        onClick = { host.cancelBotRequest(req.id) },
                                    )
                                }
                            }
                        } else null,
                    )
                }
                handedOffRows(handedOff.queued, BotRequestStatus.Queued)
            }

            // 4. Waiting for computer
            if (sections.waitingHost.isNotEmpty() || handedOff.waitingHost.isNotEmpty()) {
                item(key = "sec_waiting_host") {
                    BotTaskSectionHeader(
                        title = YuyuStrings.t("Waiting for computer"),
                        count = sections.waitingHost.size + handedOff.waitingHost.size,
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(sections.waitingHost) { it.id }, key = { "wh_${it.id}" }) { req ->
                    BotTaskRequestRow(
                        req = req,
                        onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id)) },
                        inlineActions = if (isOnline) {
                            {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Move computer"),
                                        icon = YuyuIcon.Swap,
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = { movingRequest = req },
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Retry"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = { host.retryPendingBotRequest(req.id) },
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Cancel"),
                                        style = YuyuButtonStyle.Ghost,
                                        compact = true,
                                        onClick = { host.cancelBotRequest(req.id) },
                                    )
                                }
                            }
                        } else null,
                    )
                }
                handedOffRows(handedOff.waitingHost, BotRequestStatus.WaitingHost)
            }

            // 5. Done today (swipe Dismiss + Undo)
            if (sections.todayDone.isNotEmpty() || handedOff.todayDone.isNotEmpty()) {
                item(key = "sec_done_today") {
                    BotTaskSectionHeader(
                        title = YuyuStrings.t("Done today"),
                        count = sections.todayDone.size + handedOff.todayDone.size,
                    )
                }
                items(LazyListKeyUtils.deduplicateByKey(sections.todayDone) { it.id }, key = { "done_${it.id}" }) { req ->
                    val cardShape = RoundedCornerShape(14.dp)
                    val actions = if (isOnline && req.canArchive) {
                        listOf(
                            SwipeRowAction(
                                icon = YuyuIcon.Archive,
                                label = YuyuStrings.t("Dismiss"),
                                backgroundColor = colors.info,
                                onClick = { dismissRequestsWithUndo(listOf(req.id)) },
                            ),
                        )
                    } else emptyList()

                    SwipeRevealRow(
                        itemKey = "done_${req.id}",
                        openedKey = openedSwipeKey,
                        onOpenedKeyChange = { openedSwipeKey = it },
                        trailingActions = actions,
                        contentBackground = colors.card,
                        idleBackground = Color.Transparent,
                        modifier = Modifier.clip(cardShape),
                    ) { isRevealed, close ->
                        BotTaskRequestRow(
                            req = req,
                            onClick = {
                                if (isRevealed) close()
                                else onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id))
                            },
                        )
                    }
                }
                handedOffRows(handedOff.todayDone, BotRequestStatus.Delivered)
            }

            // 7-day grouped history entry row
            if (sections.weekCount > 0) {
                item(key = "last_7_days_link") {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(0.5.dp, colors.line),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .clickable { onNavigate(AppRoute.BotDoneIssues(host.id, bot.id)) },
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Calendar, size = 16.dp, tint = colors.ink2)
                            Text(
                                text = YuyuStrings.t("Last 7 days"),
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = sections.weekCount.toString(),
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                        }
                    }
                }
            }
        }

        // Bottom floating Not-Done dock (1 item direct; 2+ collapsed bar -> BotNotDoneSheet)
        if (sections.notDone.isNotEmpty()) {
            BotNotDoneFloatingDock(
                items = sections.notDone,
                isOnline = isOnline,
                onOpenTask = { req -> onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id)) },
                onRetry = { req -> host.retryPendingBotRequest(req.id) },
                onDismissItem = { req -> dismissRequestsWithUndo(listOf(req.id)) },
                onOpenSheet = { showNotDoneSheet = true },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
            )
        }
    }

    if (showNotDoneSheet && sections.notDone.isNotEmpty()) {
        BotNotDoneSheet(
            items = sections.notDone,
            isOnline = isOnline,
            onOpenTask = { req ->
                showNotDoneSheet = false
                onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id))
            },
            onRetry = { req -> host.retryPendingBotRequest(req.id) },
            onDismissOne = { req -> dismissRequestsWithUndo(listOf(req.id)) },
            onDismissAll = {
                val ids = sections.notDone.filter { it.canArchive }.map { it.id }
                showNotDoneSheet = false
                dismissRequestsWithUndo(ids)
            },
            onDismiss = { showNotDoneSheet = false },
        )
    }

    movingRequest?.let { target ->
        BotMoveRequestSheet(
            host = host,
            bot = bot,
            request = target,
            onMoved = {
                movingRequest = null
                app.showToast(YuyuStrings.t("Task moved"))
            },
            onError = { app.showToast(it) },
            onDismiss = { movingRequest = null },
        )
    }
}

/**
 * How many of the jobs listed for [bot] came in or ended today, those handed on among them.
 * The host's `todayCount` is for the daily limit, which cancelled and repeated work uses up too.
 */
internal fun jobsToday(
    bot: BotView,
    ownRequests: List<BotRequest>,
    handedOff: HandedOffJobs,
    nowMs: Double = System.currentTimeMillis().toDouble(),
    zoneId: java.time.ZoneId = java.time.ZoneId.systemDefault(),
): Int = BotTaskSections.build(ownRequests, nowMs = nowMs, zoneId = zoneId)
    .todayCount(nowMs = nowMs, zoneId = zoneId) + handedOff.todayCount(nowMs = nowMs, zoneId = zoneId)

@Composable
private fun BotQuotaMeterCard(
    bot: BotView,
    activeCount: Int,
    handedOffCount: Int,
    todayCount: Int,
) {
    val colors = Palette.colors
    // 仅在用户主动设置上限时展示「当前 / 上限」，默认无限制只展示计数
    val maxSlots = bot.limits.maxConcurrent?.takeIf { it > 0 }
    val maxDaily = bot.limits.maxDaily?.takeIf { it > 0 }
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = if (maxSlots != null) YuyuStrings.t("Active slots") else YuyuStrings.t("Running"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
                Text(
                    // A job handed on takes a slot of the Bot doing it.
                    text = if (maxSlots != null) "$activeCount / $maxSlots" else "${activeCount + handedOffCount}",
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = if (maxSlots != null && activeCount >= maxSlots) colors.warning else colors.ink,
                )
            }
            Box(
                modifier = Modifier
                    .size(width = 0.5.dp, height = 28.dp)
                    .background(colors.line),
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    // Against a limit only the Bot's own jobs count, so that figure goes by another name.
                    text = if (maxDaily != null) YuyuStrings.t("Daily limit") else YuyuStrings.t("Today"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
                Text(
                    text = if (maxDaily != null) "${bot.todayCount} / $maxDaily" else "$todayCount",
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = if (maxDaily != null && bot.todayCount >= maxDaily) colors.dangerStrong else colors.ink,
                )
            }
        }
    }
}

@Composable
private fun BotTaskSectionHeader(
    title: String,
    count: Int,
    tint: Color = Palette.colors.ink3,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp)
            .padding(top = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = title,
            style = YuyuType.section.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
            color = tint,
        )
        Text(text = count.toString(), style = YuyuType.tag, color = Palette.colors.faint)
    }
}

@Composable
private fun BotFilterChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = Modifier
            .clip(shape)
            .background(if (selected) colors.control else colors.card)
            .border(0.5.dp, if (selected) colors.control else colors.line, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 6.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.tag.copy(fontSize = 12.5.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = if (selected) colors.onFill else colors.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun BotGrantAskRow(
    ask: BotGrantAsk,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(
                icon = when {
                    ask.ssh != null -> YuyuIcon.Server
                    ask.registerProjectOnly -> YuyuIcon.FolderAdd
                    else -> YuyuIcon.FolderOpen
                },
                size = 17.dp,
                tint = colors.att,
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = ask.ssh?.alias ?: ask.projectName ?: ask.hostName.ifBlank { YuyuStrings.t("Resource access") },
                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = if (ask.registerProjectOnly) {
                        YuyuStrings.t("Register folder as project · tap to review in chat")
                    } else {
                        YuyuStrings.t("Asking for access · tap to review in chat")
                    },
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            if (ask.ssh != null) {
                BotSshLevelPill(ask.ssh!!.level)
            } else {
                BotGrantLevelPill(ask.level)
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}

@Composable
private fun BotChannelReplyWaitRow(
    wait: BotChannelReplyWait,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Send, size = 16.dp, tint = colors.att)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = wait.chatTitle.ifBlank { YuyuStrings.t("Channel reply") },
                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = YuyuStrings.t("Reply waiting for review · tap to open chat"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}

@Composable
private fun BotTaskStatusIcon(status: BotRequestStatus, awaitsDeliveryAction: Boolean = false) {
    val colors = Palette.colors
    Box(modifier = Modifier.size(20.dp), contentAlignment = Alignment.Center) {
        when {
            status == BotRequestStatus.Running -> DotMatrix(size = 14.dp, color = colors.fox, animated = true)
            status == BotRequestStatus.WaitingUser || awaitsDeliveryAction ->
                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.att)
            status == BotRequestStatus.Delivered ->
                YuyuIconView(icon = YuyuIcon.CheckCircle, size = 16.dp, tint = colors.success)
            status == BotRequestStatus.Failed || status == BotRequestStatus.ApprovalTimeout ->
                YuyuIconView(icon = YuyuIcon.XCircle, size = 16.dp, tint = colors.dangerStrong)
            status == BotRequestStatus.WaitingHost ->
                YuyuIconView(icon = YuyuIcon.WifiOff, size = 15.dp, tint = colors.ink3)
            else ->
                YuyuIconView(icon = YuyuIcon.Clock, size = 15.dp, tint = colors.ink3)
        }
    }
}

@Composable
private fun BotHandoffRow(
    handoff: BotHandoffView,
    status: BotRequestStatus,
    targetBotName: String,
    cutOff: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val waits = status == BotRequestStatus.WaitingUser
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.card,
        border = BorderStroke(if (waits) 1.dp else 0.5.dp, if (waits) colors.attRing else colors.line),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BotTaskStatusIcon(status)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = handoff.title.ifBlank { YuyuStrings.tf("Handed off to %@", targetBotName) },
                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = listOfNotNull(
                        YuyuStrings.tf("Handoff · %@", targetBotName),
                        YuyuStrings.t("Interrupted").takeIf { cutOff },
                    ).joinToString(" · "),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}

@Composable
private fun BotTaskRequestRow(
    req: BotRequest,
    highlight: Boolean = false,
    onClick: () -> Unit,
    inlineActions: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(14.dp)
    val subtitle = buildList {
        val target = when {
            req.workspace == true -> YuyuStrings.t("Bot space")
            req.projectName.isNotBlank() -> req.projectName
            req.projectPath.isNotBlank() -> BotV2Labels.shortenGrantPath(req.projectPath)
            else -> ""
        }
        if (target.isNotBlank()) add(target)
        if (req.targetHostName.isNotBlank()) add(req.targetHostName)
        val rel = BotV2Labels.formatRelativeTime(req.endTimestampMs.takeIf { it > 0.0 } ?: req.createdAt)
        if (rel.isNotBlank()) add(rel)
    }.joinToString(" · ")

    Surface(
        shape = shape,
        color = colors.card,
        border = BorderStroke(if (highlight) 1.dp else 0.5.dp, if (highlight) colors.attRing else colors.line),
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .swipeRevealSemantics()
            .clickable(onClick = onClick),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 13.dp, vertical = 11.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (req.interruptedRoutineId == null) BotTaskStatusIcon(req.status, req.awaitsDeliveryAction)
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = req.title.ifBlank { YuyuStrings.t("Bot task") },
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (subtitle.isNotBlank()) {
                        Text(
                            text = subtitle,
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    val interrupted = req.isInterruptedWaiting
                    val detailLine = when {
                        req.interruptedRoutineId != null -> YuyuStrings.t("Interrupted")
                        interrupted -> "${YuyuStrings.t("Interrupted")} · ${YuyuStrings.t("What it did so far is kept")}"
                        req.awaitsDeliveryAction && req.delivery != null -> BotV2Labels.deliveryHeadline(req.delivery!!)
                        !req.failureLine.isNullOrBlank() -> req.failureLine!!
                        else -> req.shownSummary?.let { ReplyCard.plain(it) }
                    }
                    if (!detailLine.isNullOrBlank()) {
                        Text(
                            text = detailLine,
                            style = YuyuType.tag,
                            color = when {
                                req.interruptedRoutineId != null -> colors.ink2
                                interrupted -> colors.warning
                                !req.failureLine.isNullOrBlank() -> colors.dangerStrong
                                else -> colors.ink2
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                req.level?.let { BotGrantLevelPill(it) }
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
            }
            inlineActions?.invoke()
        }
    }
}

/**
 * What went wrong, with its line breaks. An expired job names the computer that stayed away, the others say
 * what [BotRequest.shownError] does. Not named like that member, which would win over this.
 */
internal val BotRequest.failureText: String?
    get() {
        val expired = if (status == BotRequestStatus.Expired) expiredJobReason(this) else null
        // The computer's own words are left to the member, which has some of them in the app's language.
        val words = expired?.takeIf { it != error } ?: shownError
        return words?.trim()?.takeIf { it.isNotEmpty() }
    }

/** [failureText] on one line, for rows. */
internal val BotRequest.failureLine: String?
    get() = failureText?.replace(Regex("\\s+"), " ")

private fun interruptedTitle(count: Int): String =
    if (YuyuStrings.isChinese()) "$count 项已中断" else "$count interrupted"

@Composable
private fun BotNotDoneFloatingDock(
    items: List<BotRequest>,
    isOnline: Boolean,
    onOpenTask: (BotRequest) -> Unit,
    onRetry: (BotRequest) -> Unit,
    onDismissItem: (BotRequest) -> Unit,
    onOpenSheet: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    if (items.size == 1) {
        val single = items.first()
        val interrupted = single.interruptedRoutineId != null
        Surface(
            modifier = modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .clickable { onOpenTask(single) },
            shape = RoundedCornerShape(16.dp),
            color = colors.card,
            border = BorderStroke(1.dp, if (interrupted) colors.line else colors.dangerBorder),
            shadowElevation = if (colors.isDark) 2.dp else 6.dp,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (!interrupted) YuyuIconView(icon = YuyuIcon.XCircle, size = 16.dp, tint = colors.dangerStrong)
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(
                            text = single.title.ifBlank { YuyuStrings.t("Task did not finish") },
                            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val reason = if (interrupted) YuyuStrings.t("Interrupted") else single.failureLine ?: BotV2Labels.requestStatusLabel(single.status)
                        Text(
                            text = reason,
                            style = YuyuType.tag,
                            color = if (interrupted) colors.ink2 else colors.dangerStrong,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    YuyuButton(
                        text = YuyuStrings.t(if (interrupted) "Run again" else "Retry"),
                        icon = YuyuIcon.Refresh,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = isOnline,
                        modifier = Modifier.weight(1f),
                        onClick = { onRetry(single) },
                    )
                    if (single.canArchive) {
                        YuyuButton(
                            text = YuyuStrings.t("Dismiss"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = isOnline,
                            modifier = Modifier.weight(1f),
                            onClick = { onDismissItem(single) },
                        )
                    }
                }
            }
        }
    } else {
        val otherCount = items.count { it.interruptedRoutineId == null }
        val buckets = remember(items) { BotRequest.notDoneBuckets(items, maxBuckets = 3) }
        val summary = buckets.joinToString(" · ") { b ->
            "${BotV2Labels.notDoneCategoryLabel(b.category)} ${b.count}"
        }
        Surface(
            modifier = modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .clickable(onClick = onOpenSheet),
            shape = RoundedCornerShape(16.dp),
            color = colors.card,
            border = BorderStroke(1.dp, if (otherCount == 0) colors.line else colors.dangerBorder),
            shadowElevation = if (colors.isDark) 2.dp else 6.dp,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (otherCount > 0) {
                    YuyuIconView(icon = YuyuIcon.AlertCircle, size = 18.dp, tint = colors.dangerStrong)
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = if (otherCount == 0) interruptedTitle(items.size)
                        else YuyuStrings.tf("%lld tasks did not finish", otherCount.toLong()),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    if (otherCount > 0 && summary.isNotBlank()) {
                        Text(
                            text = summary,
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                YuyuIconView(icon = YuyuIcon.ChevronUp, size = 15.dp, tint = colors.ink3)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotNotDoneSheet(
    items: List<BotRequest>,
    isOnline: Boolean,
    onOpenTask: (BotRequest) -> Unit,
    onRetry: (BotRequest) -> Unit,
    onDismissOne: (BotRequest) -> Unit,
    onDismissAll: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val otherCount = items.count { it.interruptedRoutineId == null }
                Text(
                    text = if (otherCount == 0) interruptedTitle(items.size)
                    else YuyuStrings.tf("Not done (%lld)", otherCount.toLong()),
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                if (isOnline && items.any { it.canArchive }) {
                    TextButton(onClick = onDismissAll) {
                        Text(YuyuStrings.t("Dismiss all"), color = colors.control)
                    }
                }
                TextButton(onClick = onDismiss) {
                    Text(YuyuStrings.t("Done"), color = colors.ink2)
                }
            }
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(340.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(LazyListKeyUtils.deduplicateByKey(items) { it.id }, key = { "waiting_host_${it.id}" }) { req ->
                    BotTaskRequestRow(
                        req = req,
                        onClick = { onOpenTask(req) },
                        inlineActions = if (isOnline) {
                            {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    YuyuButton(
                                        text = YuyuStrings.t(if (req.interruptedRoutineId != null) "Run again" else "Retry"),
                                        icon = YuyuIcon.Refresh,
                                        style = YuyuButtonStyle.Primary,
                                        compact = true,
                                        onClick = { onRetry(req) },
                                    )
                                    if (req.canArchive) {
                                        YuyuButton(
                                            text = YuyuStrings.t("Dismiss"),
                                            style = YuyuButtonStyle.Subtle,
                                            compact = true,
                                            onClick = { onDismissOne(req) },
                                        )
                                    }
                                }
                            }
                        } else null,
                    )
                }
            }
        }
    }
}

// ============================================================================
// 2. BotMoveRequestSheet (`bots.moveRequest`)
// ============================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotMoveRequestSheet(
    host: HostModel,
    bot: BotView,
    request: BotRequest,
    onMoved: () -> Unit,
    onError: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    var moving by remember { mutableStateOf(false) }

    LaunchedEffect(host.id, bot.id) {
        host.refreshBotTargets(bot.id)
    }

    val targets = remember(hostState.botTargets, bot, host.id) {
        BotTargetAuthorization.authorizedTargets(bot, hostState.botTargets, host.id)
            .filter { target ->
                val targetId = if (target.isSelf) null else target.hostId
                targetId != request.targetHostId
            }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!moving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Move to another computer"),
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(enabled = !moving, onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            if (targets.isEmpty()) {
                Text(
                    text = YuyuStrings.t("No other authorized computers are available for this Bot."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            } else {
                BotFormSectionCard {
                    targets.forEachIndexed { idx, target ->
                        val targetId = if (target.isSelf) null else target.hostId
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = !moving) {
                                    moving = true
                                    scope.launch {
                                        host.moveBotRequest(request.id, targetId)
                                            .onSuccess {
                                                moving = false
                                                onMoved()
                                            }
                                            .onFailure { err ->
                                                moving = false
                                                onError(err.message ?: YuyuStrings.t("Move failed"))
                                            }
                                    }
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HostSystemIcon(system = target.platform, size = 18.dp, tint = colors.ink2)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = target.name,
                                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                                    color = colors.ink,
                                )
                                Text(
                                    text = if (target.online) YuyuStrings.t("Online") else YuyuStrings.t("Offline"),
                                    style = YuyuType.tag,
                                    color = if (target.online) colors.success else colors.ink3,
                                )
                            }
                            if (moving) {
                                DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                            } else {
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                            }
                        }
                        if (idx < targets.lastIndex) {
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        }
                    }
                }
            }
        }
    }
}

// ============================================================================
// 3. BotDoneIssuesScreen (Last 7 days grouped by day or by chat)
// ============================================================================

private enum class DoneFilterMode { All, NotDone }
private enum class DoneGroupMode { ByDay, ByChat }

@Composable
fun BotDoneIssuesScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val hostState by host.state.collectAsState()
    val bot = hostState.bot(botId)
    val sessionsById = remember(hostState.sessions) { hostState.sessions.associateBy { it.id } }

    var filterMode by rememberSaveable(host.id, botId) { mutableStateOf(DoneFilterMode.All) }
    var groupMode by rememberSaveable(host.id, botId) { mutableStateOf(DoneGroupMode.ByDay) }

    val weekRequests = remember(hostState.botRequests, botId, filterMode) {
        val cutoff = System.currentTimeMillis().toDouble() - 7.0 * 24.0 * 60.0 * 60.0 * 1000.0
        val rows = BotRequest.groupedAttempts(hostState.botRequests.filter { it.botId == botId }).first
        rows.filter { req ->
            val ended = req.status.isTerminal || req.status == BotRequestStatus.ApprovalTimeout
            ended && req.endTimestampMs >= cutoff
        }.filter { req ->
            when (filterMode) {
                DoneFilterMode.All -> true
                DoneFilterMode.NotDone -> req.status != BotRequestStatus.Delivered
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Last 7 days"),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    if (bot != null) {
                        Text(text = bot.name, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuSegmentedControl(
                    options = listOf(
                        DoneFilterMode.All to YuyuStrings.t("All"),
                        DoneFilterMode.NotDone to YuyuStrings.t("Not done"),
                    ),
                    selected = filterMode,
                    onSelect = { filterMode = it },
                    modifier = Modifier.weight(1f),
                )
                YuyuSegmentedControl(
                    options = listOf(
                        DoneGroupMode.ByDay to YuyuStrings.t("By day"),
                        DoneGroupMode.ByChat to YuyuStrings.t("By chat"),
                    ),
                    selected = groupMode,
                    onSelect = { groupMode = it },
                    modifier = Modifier.weight(1f),
                )
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (weekRequests.isEmpty()) {
                item(key = "week_empty") {
                    BotDetailEmptyStage(
                        icon = YuyuIcon.Calendar,
                        title = YuyuStrings.t("No finished tasks"),
                        subtitle = YuyuStrings.t("Completed or failed tasks from the past 7 days appear here."),
                    )
                }
            } else if (groupMode == DoneGroupMode.ByDay) {
                val daySections = BotRequest.groupDoneByDay(weekRequests)
                daySections.forEach { sec ->
                    item(key = "day_${sec.dayStartMs}") {
                        BotTaskSectionHeader(
                            title = BotV2Labels.formatDayHeader(sec.dayStartMs),
                            count = sec.requests.size,
                        )
                    }
                    items(LazyListKeyUtils.deduplicateByKey(sec.requests) { it.id }, key = { "day_${sec.dayStartMs}_${it.id}" }) { req ->
                        BotTaskRequestRow(
                            req = req,
                            onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, botId, req.id)) },
                        )
                    }
                }
            } else {
                val chatSections = BotRequest.groupDoneByChat(weekRequests) { req ->
                    val b = bot
                    val chat = b?.let {
                        req.source.sessionId?.let { sid -> it.chatForSessionId(sid) }
                            ?: req.source.chatId?.let { cid -> it.chat(cid) }
                    }
                    if (chat != null) {
                        chat.id to chatDisplayTitle(chat, b, sessionsById)
                    } else {
                        val kindKey = "src:${req.source.kind.rawValue}"
                        kindKey to botSourceShortLabel(req.source.kind, req.source.badgeLabel)
                    }
                }
                chatSections.forEach { sec ->
                    item(key = "chatgrp_${sec.id}") {
                        BotTaskSectionHeader(title = sec.title, count = sec.requests.size)
                    }
                    items(LazyListKeyUtils.deduplicateByKey(sec.requests) { it.id }, key = { "chatgrp_${sec.id}_${it.id}" }) { req ->
                        BotTaskRequestRow(
                            req = req,
                            onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, botId, req.id)) },
                        )
                    }
                }
            }
        }
    }
}

// ============================================================================
// 4. BotTaskDetailScreen (Full detail + error copy + delivery + actions)
// ============================================================================

@Composable
fun BotTaskDetailScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    requestId: String,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val hostState by host.state.collectAsState()
    val isOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val bot = hostState.bot(botId)
    val req = remember(hostState.botRequests, requestId) {
        hostState.botRequests.firstOrNull { it.id == requestId }
    }
    var movingOpen by remember { mutableStateOf(false) }

    val earlierAttempts = remember(hostState.botRequests, req?.groupTaskId, requestId) {
        val gid = req?.groupTaskId ?: return@remember emptyList()
        hostState.botRequests
            .filter { it.botId == botId && it.groupTaskId == gid && it.id != requestId }
            .sortedByDescending { it.attempt ?: 1 }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Task details"),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    if (bot != null) {
                        Text(text = bot.name, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        if (req == null) {
            BotDetailEmptyStage(
                icon = YuyuIcon.TaskDaily,
                title = YuyuStrings.t("Task not found"),
            )
            return
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Header card
            item(key = "detail_hdr") {
                BotFormSectionCard {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            BotMiniTag(
                                text = BotV2Labels.requestStatusLabel(req.status, req),
                                fg = if (req.interruptedRoutineId != null) colors.ink2 else when (req.status) {
                                    BotRequestStatus.WaitingUser -> colors.att
                                    BotRequestStatus.Running -> colors.att
                                    BotRequestStatus.Delivered -> colors.success
                                    BotRequestStatus.Failed, BotRequestStatus.ApprovalTimeout -> colors.dangerStrong
                                    else -> colors.ink2
                                },
                                bg = if (req.interruptedRoutineId != null) colors.subtle else when (req.status) {
                                    BotRequestStatus.WaitingUser -> colors.attTint
                                    BotRequestStatus.Running -> colors.attTint
                                    BotRequestStatus.Delivered -> colors.successTint
                                    BotRequestStatus.Failed, BotRequestStatus.ApprovalTimeout -> colors.dangerTint
                                    else -> colors.subtle
                                },
                            )
                            req.level?.let { BotGrantLevelPill(it) }
                            req.attempt?.takeIf { it > 1 }?.let { att ->
                                BotMiniTag(
                                    text = YuyuStrings.tf("Attempt %lld", att.toLong()),
                                    fg = colors.ink2,
                                    bg = colors.subtle,
                                )
                            }
                        }
                        Text(
                            text = req.title.ifBlank { YuyuStrings.t("Bot task") },
                            style = YuyuType.navTitle.copy(fontSize = 18.sp),
                            color = colors.ink,
                        )
                        if (req.isInterruptedWaiting) {
                            Text(
                                text = YuyuStrings.t("What it did so far is kept"),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                        req.shownSummary?.let { ReplyCard.plain(it) }?.takeIf { it.isNotBlank() }?.let { summary ->
                            Text(text = summary, style = YuyuType.facts, color = colors.ink2)
                        }
                    }
                }
            }

            // Error card with copy button
            val errorText = if (req.interruptedRoutineId == null) req.failureText else null
            if (!errorText.isNullOrBlank()) {
                item(key = "detail_err") {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.dangerTint,
                        border = BorderStroke(0.5.dp, colors.dangerBorder),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(13.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = YuyuStrings.t("Error"),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.dangerStrong,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = YuyuStrings.t("Copy"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.dangerStrong,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable {
                                            clipboard.setText(AnnotatedString(errorText))
                                            app.showToast(YuyuStrings.t("Copied"))
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                            }
                            SelectionContainer {
                                Text(
                                    text = errorText,
                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                    color = colors.dangerStrong,
                                )
                            }
                        }
                    }
                }
            }

            // Delivery detail block
            req.delivery?.let { delivery ->
                item(key = "detail_delivery") {
                    BotFormSectionCard(title = YuyuStrings.t("Code delivery")) {
                        Box(modifier = Modifier.padding(14.dp)) {
                            BotDeliveryDetailBlock(
                                delivery = delivery,
                                work = req.work(host),
                                workActive = req.blocksDeliveryActions,
                            )
                        }
                    }
                }
            }

            // Metadata rows
            item(key = "detail_meta") {
                BotFormSectionCard(title = YuyuStrings.t("Details")) {
                    val targetLabel = when {
                        req.workspace == true -> YuyuStrings.t("Bot space")
                        req.projectName.isNotBlank() -> req.projectName
                        req.projectPath.isNotBlank() -> req.projectPath
                        else -> "—"
                    }
                    BotDetailKeyValueRow(YuyuStrings.t("Target"), targetLabel)
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotDetailKeyValueRow(
                        YuyuStrings.t("Computer"),
                        req.targetHostName.ifBlank { hostState.name },
                    )
                    if (!req.branch.isNullOrBlank()) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotDetailKeyValueRow(YuyuStrings.t("Branch"), req.branch!!, mono = true)
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    val agentDisplay = hostState.agents.firstOrNull { it.id == req.agentId }?.name ?: req.agentId
                    val modelDisplay = hostState.formatModelChoiceLabel(req.agentId, req.model)
                    BotDetailKeyValueRow(
                        YuyuStrings.t("Agent"),
                        listOfNotNull(agentDisplay, modelDisplay).joinToString(" · "),
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotDetailKeyValueRow(
                        YuyuStrings.t("Source"),
                        botSourceShortLabel(req.source.kind, req.source.badgeLabel),
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotDetailKeyValueRow(
                        YuyuStrings.t("Created"),
                        BotV2Labels.formatDateTime(req.createdAt),
                    )
                    if (req.workedMs != null && req.workedMs!! > 0.0) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotDetailKeyValueRow(
                            YuyuStrings.t("Duration"),
                            BotV2Labels.formatDurationMs(req.workedMs),
                        )
                    }
                }
            }

            // Prompt instruction
            if (req.prompt.isNotBlank()) {
                item(key = "detail_prompt") {
                    BotFormSectionCard(title = YuyuStrings.t("Instruction")) {
                        SelectionContainer {
                            Text(
                                text = req.prompt,
                                style = YuyuType.facts,
                                color = colors.ink,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                    }
                }
            }

            // Earlier retry attempts
            if (earlierAttempts.isNotEmpty()) {
                item(key = "detail_attempts") {
                    BotFormSectionCard(title = YuyuStrings.tf("Earlier attempts (%lld)", earlierAttempts.size.toLong())) {
                        earlierAttempts.forEachIndexed { idx, old ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onNavigate(AppRoute.BotTaskDetail(host.id, botId, old.id)) }
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.tf("Attempt %lld", (old.attempt ?: 1).toLong()),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                Text(
                                    text = BotV2Labels.requestStatusLabel(old.status, old),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = BotV2Labels.formatRelativeTime(old.endTimestampMs),
                                    style = YuyuType.tag,
                                    color = colors.faint,
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                            }
                            if (idx < earlierAttempts.lastIndex) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            }
                        }
                    }
                }
            }
        }

        // Bottom action bar
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding(),
            color = colors.card,
            border = BorderStroke(0.5.dp, colors.line),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val canResume = isOnline && req.isInterruptedWaiting && req.archivedAt == null
                if (canResume) {
                    YuyuButton(
                        text = YuyuStrings.t("Resume"),
                        icon = YuyuIcon.Play,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        modifier = Modifier.weight(1f),
                        onClick = { host.retryPendingBotRequest(req.id) },
                    )
                }
                if (!req.sessionId.isNullOrBlank()) {
                    YuyuButton(
                        text = YuyuStrings.t("Work session"),
                        icon = YuyuIcon.External,
                        style = if (canResume) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                        compact = true,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            onNavigate(AppRoute.Session(SessionRef(req.targetHostId ?: host.id, req.sessionId!!)))
                        },
                    )
                }
                if (req.status == BotRequestStatus.WaitingHost && isOnline && bot != null) {
                    YuyuButton(
                        text = YuyuStrings.t("Move"),
                        icon = YuyuIcon.Swap,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = { movingOpen = true },
                    )
                }
                if (isOnline && (req.status == BotRequestStatus.Failed || req.status == BotRequestStatus.WaitingHost || req.status == BotRequestStatus.ApprovalTimeout)) {
                    YuyuButton(
                        text = YuyuStrings.t(if (req.interruptedRoutineId != null) "Run again" else "Retry"),
                        icon = YuyuIcon.Refresh,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = { host.retryPendingBotRequest(req.id) },
                    )
                }
                if (canResume || isOnline && (req.status == BotRequestStatus.Queued || req.status == BotRequestStatus.Running || req.status == BotRequestStatus.WaitingHost)) {
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        onClick = { host.cancelBotRequest(req.id) },
                    )
                }
            }
        }
    }

    if (movingOpen && bot != null && req != null) {
        BotMoveRequestSheet(
            host = host,
            bot = bot,
            request = req,
            onMoved = {
                movingOpen = false
                app.showToast(YuyuStrings.t("Task moved"))
            },
            onError = { app.showToast(it) },
            onDismiss = { movingOpen = false },
        )
    }
}

@Composable
private fun BotDetailKeyValueRow(
    label: String,
    value: String,
    mono: Boolean = false,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text = label, style = YuyuType.facts, color = colors.ink3)
        Spacer(Modifier.weight(1f))
        Text(
            text = value,
            style = if (mono) YuyuType.code.copy(fontSize = 12.5.sp) else YuyuType.facts.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// ============================================================================
// 5. BotWorkRecordScreen (Search + Source/Result filters + groupedAttempts)
// ============================================================================

@Composable
fun BotWorkRecordScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val hostState by host.state.collectAsState()
    val bot = hostState.bot(botId)

    var query by rememberSaveable(host.id, botId) { mutableStateOf("") }
    var statusFilter by rememberSaveable(host.id, botId) { mutableStateOf("all") }
    var sourceFilter by rememberSaveable(host.id, botId) { mutableStateOf("all") }

    val (groupedRows, earlierMap) = remember(hostState.botRequests, botId) {
        BotRequest.groupedAttempts(
            hostState.botRequests
                .filter { it.botId == botId }
                .sortedByDescending { it.updatedAt },
        )
    }

    val filtered = remember(groupedRows, query, statusFilter, sourceFilter) {
        val q = query.trim()
        groupedRows.filter { req ->
            val matchQuery = q.isEmpty() ||
                req.title.contains(q, ignoreCase = true) ||
                req.projectName.contains(q, ignoreCase = true) ||
                req.prompt.contains(q, ignoreCase = true)
            val matchStatus = when (statusFilter) {
                "done" -> req.status == BotRequestStatus.Delivered
                "failed" -> req.status == BotRequestStatus.Failed || req.status == BotRequestStatus.ApprovalTimeout || req.status == BotRequestStatus.Expired
                "active" -> !req.status.isTerminal
                else -> true
            }
            val matchSource = when (sourceFilter) {
                "main" -> req.source.kind == BotRequestSourceKind.Main
                "channel" -> req.source.kind == BotRequestSourceKind.Channel
                "webhook" -> req.source.kind == BotRequestSourceKind.Webhook
                "handoff" -> req.source.kind == BotRequestSourceKind.Handoff
                else -> true
            }
            matchQuery && matchStatus && matchSource
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Work record"),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    if (bot != null) {
                        Text(
                            text = YuyuStrings.tf("%@ · %lld records", bot.name, filtered.size.toLong()),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val shape = RoundedCornerShape(12.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(40.dp)
                    .clip(shape)
                    .background(colors.card)
                    .border(0.5.dp, colors.line, shape)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Search, size = 15.dp, tint = colors.faint)
                Box(modifier = Modifier.weight(1f)) {
                    if (query.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Search tasks…"),
                            style = YuyuType.facts.copy(fontSize = 14.5.sp),
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = YuyuType.facts.copy(fontSize = 14.5.sp, color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (query.isNotEmpty()) {
                    YuyuIconView(
                        icon = YuyuIcon.XCircle,
                        size = 15.dp,
                        tint = colors.faint,
                        modifier = Modifier.clickable { query = "" },
                    )
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                BotFilterChip(YuyuStrings.t("All"), statusFilter == "all") { statusFilter = "all" }
                BotFilterChip(YuyuStrings.t("Active (tasks)"), statusFilter == "active") { statusFilter = "active" }
                BotFilterChip(YuyuStrings.t("Done"), statusFilter == "done") { statusFilter = "done" }
                BotFilterChip(YuyuStrings.t("Not done"), statusFilter == "failed") { statusFilter = "failed" }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                BotFilterChip(YuyuStrings.t("All sources"), sourceFilter == "all") { sourceFilter = "all" }
                BotFilterChip(YuyuStrings.t("Chat"), sourceFilter == "main") { sourceFilter = "main" }
                BotFilterChip(YuyuStrings.t("Channel"), sourceFilter == "channel") { sourceFilter = "channel" }
                BotFilterChip(YuyuStrings.t("Webhook"), sourceFilter == "webhook") { sourceFilter = "webhook" }
                BotFilterChip(YuyuStrings.t("Handoff"), sourceFilter == "handoff") { sourceFilter = "handoff" }
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (filtered.isEmpty()) {
                item(key = "rec_empty") {
                    BotDetailEmptyStage(
                        icon = YuyuIcon.History,
                        title = YuyuStrings.t("No matching records"),
                        subtitle = YuyuStrings.t("Try adjusting the search or filters."),
                    )
                }
            } else {
                items(LazyListKeyUtils.deduplicateByKey(filtered) { it.id }, key = { "rec_${it.id}" }) { req ->
                    val earlierCount = earlierMap[req.id]?.size ?: 0
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        BotTaskRequestRow(
                            req = req,
                            onClick = { onNavigate(AppRoute.BotTaskDetail(host.id, botId, req.id)) },
                        )
                        if (earlierCount > 0) {
                            Text(
                                text = YuyuStrings.tf("+%lld earlier attempts", earlierCount.toLong()),
                                style = YuyuType.tag,
                                color = colors.ink3,
                                modifier = Modifier.padding(start = 14.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}
