package com.anzhiyu.yuyucode.android.ui.overview

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Stable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.approvalSubject
import com.anzhiyu.yuyucode.android.app.buildBotHomeHostSnapshots
import com.anzhiyu.yuyucode.android.app.forwardedBotWorkRequestId
import com.anzhiyu.yuyucode.android.app.visibleInboxThreads
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.LocalYuyuColors
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.requests.NeedItemMark
import com.anzhiyu.yuyucode.android.ui.requests.answerable
import com.anzhiyu.yuyucode.android.ui.requests.formatCompactRelativeMs
import com.anzhiyu.yuyucode.android.ui.requests.rememberGlobalWaitingEntries
import com.anzhiyu.yuyucode.android.ui.teams.DeviceToApprove
import com.anzhiyu.yuyucode.android.ui.teams.WaitingDeviceMark
import com.anzhiyu.yuyucode.android.ui.teams.devicesToApprove
import com.anzhiyu.yuyucode.android.ui.teams.title
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.isAgentInboxDeferred
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxSenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import kotlinx.coroutines.delay
import kotlin.math.ceil

/** One destination across notification, widget, deep-link and in-app request formats. */
internal data class InboxTarget(
    val key: String,
    val hostId: String,
    val sessionId: String?,
    val taskId: String?,
    val botId: String?,
    val requestIds: Set<String> = emptySet(),
    val messageId: String? = null,
    val entryId: String? = null,
    val parentId: String? = null,
    val waiting: Boolean = true,
    val placeholderId: String? = null,
    val forwardedWork: BotWorkRequestEntry? = null,
)

/** A notice from the work computer can outlive its row when the Bot takes over the request. */
private fun BotWorkRequestEntry.matchesWorkLink(
    chatHost: String,
    hostId: String?,
    address: String?,
    sessionId: String?,
): Boolean {
    if (!waits || hostId.isNullOrBlank() || hostId != (workHostId ?: chatHost) || workSessionId.isBlank()) return false
    if (!sessionId.isNullOrBlank() && workSessionId != sessionId) return false
    if (address == "session:$workSessionId") return true
    if (sessionId.isNullOrBlank() || address?.startsWith("request:") != true) return false
    val id = address.substringAfter(':')
    if (id.isBlank()) return false
    val forwardedId = permission?.requestId ?: return false
    return forwardedId == id || (hostId != chatHost && forwardedId == forwardedBotWorkRequestId(hostId, sessionId, id))
}

/** The global waiting bar sends an empty host. Only the embedded inbox inherits the filter. */
internal fun inboxHostScope(hostId: String?, parentId: String?, currentHost: String?): String? =
    if (hostId == null && parentId.isNullOrBlank()) currentHost else hostId?.takeIf { it.isNotBlank() }

internal fun resolveInboxTarget(
    targets: List<InboxTarget>,
    hostId: String?,
    parentId: String?,
    sessionId: String?,
): String? {
    val address = parentId?.takeIf { it.isNotBlank() } ?: return null
    val scoped = targets.filter {
        (hostId.isNullOrBlank() || it.hostId == hostId) && (sessionId.isNullOrBlank() || it.sessionId == sessionId)
    }
    val id = address.substringAfter(':')
    if (id.isBlank()) return null
    val matches = when (address.substringBefore(':', "")) {
        "inbox" -> scoped.filter { it.messageId == id || it.key == address }
        "request" -> scoped.filter { id in it.requestIds }
        "blocking" -> scoped.filter { id == it.entryId }.ifEmpty {
            scoped.filter { id == it.placeholderId }
        }
        "session" -> scoped.filter { it.waiting && id == it.sessionId }
        "task" -> scoped.filter { it.waiting && id == it.taskId }
            .sortedBy { it.sessionId != null }
        "bot" -> scoped.filter { it.waiting && id == it.botId }
        else -> scoped.filter {
            it.key == address || it.messageId == address || it.entryId == address || address in it.requestIds
        }.ifEmpty {
            scoped.filter { it.parentId == address || it.sessionId == address || it.taskId == address }
        }
    }
    if (matches.isEmpty()) {
        val forwarded = targets.filter {
            it.forwardedWork?.matchesWorkLink(it.hostId, hostId, address, sessionId) == true
        }
        if (forwarded.isNotEmpty()) return forwarded.singleOrNull()?.key
        // A reconnect can leave just the session row until its requests arrive. It offers
        // Open session without choosing a different approval, and keeps the link pending.
        if (!address.startsWith("request:") || hostId.isNullOrBlank() || sessionId.isNullOrBlank()) return null
        return scoped.singleOrNull {
            it.entryId != null && it.entryId == it.placeholderId && it.requestIds.isEmpty()
        }?.key
    }
    // A missing computer or session must not make two unrelated approvals interchangeable.
    if (matches.map { it.hostId }.distinct().size > 1) return null
    if (address.startsWith("request:") && matches.distinctBy { it.key }.size != 1) return null
    return matches.firstOrNull()?.key
}

private val AgentInboxItem.isOpenChoice: Boolean
    get() = status == AgentInboxStatus.OPEN && !options.isNullOrEmpty() &&
        (kind == AgentInboxKind.DEFAULT_CHOSEN || kind == AgentInboxKind.FAILED || kind == AgentInboxKind.REPORT)

/** Muting or deferring a message does not remove its actions. */
internal fun InboxSenderThread.opensBotChat(): Boolean =
    sender.kind == AgentInboxSenderKind.BOT && allItems.none {
        it.isOpenChoice || (it.kind == AgentInboxKind.HAND_OFF && it.status == AgentInboxStatus.OPEN)
    }

/** Keep a waiting hand-off reachable when the same sender posts a later status report. */
internal fun InboxSenderThread.waitingMessage(nowMs: Long, state: HostUiState? = null): AgentInboxItem? {
    if (isMuted) return null
    return allItems.firstOrNull {
        it.kind == AgentInboxKind.HAND_OFF && it.status == AgentInboxStatus.OPEN &&
            !isAgentInboxDeferred(it, nowMs, state?.clockOffsetMs ?: 0L)
    }
}

/** How many senders wait on the user at [nowMs], and how many of the others have something unread. */
internal fun List<InboxSenderThread>.inboxCounts(nowMs: Long, states: Map<String, HostUiState>): Pair<Int, Int> {
    val (waiting, others) = filter { !it.isMuted }.partition { it.waitingMessage(nowMs, states[it.hostId]) != null }
    return waiting.size to others.count { thread -> thread.allItems.any { it.unread } }
}

private const val INBOX_CLOCK_MS = 30_000L

/** How long the Inbox may go by [nowMs]: half a minute, or less when a message put off is due before. */
internal fun AgentInboxStoreState.clockStepMs(nowMs: Long, clockOffsets: Map<String, Long>): Long =
    byKey.values.minOfOrNull { (hostId, item) ->
        val offset = clockOffsets[hostId] ?: 0L
        if (!isAgentInboxDeferred(item, nowMs, offset)) INBOX_CLOCK_MS
        else ceil((item.laterAt ?: 0.0) + offset - nowMs).toLong().coerceAtMost(INBOX_CLOCK_MS)
    } ?: INBOX_CLOCK_MS

/** The time the Inbox and its badge both go by, so a message put off comes back in both at once. */
@Composable
internal fun rememberInboxNow(inbox: AgentInboxStoreState, states: Map<String, HostUiState>): Long {
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    val clockOffsets = states.mapValues { it.value.clockOffsetMs }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(foreground, inbox, clockOffsets) {
        while (foreground) {
            now = System.currentTimeMillis()
            delay(inbox.clockStepMs(now, clockOffsets))
        }
    }
    return now
}

internal fun OverviewReviewItem.target(): InboxTarget = when (this) {
    is OverviewReviewItem.Blocking -> {
        val request = entry.request
        InboxTarget(
            key, host.id, entry.sessionId,
            (entry.needItem.kind as? NeedItem.Kind.Task)?.task?.id
                ?: (entry.needItem.kind as? NeedItem.Kind.Session)?.summary?.task?.taskId,
            entry.needItem.bot(mapOf(host.id to hostState))?.botId,
            setOfNotNull(
                request?.id, request?.answerKey, entry.suggestion?.id,
                (request as? ThreadRequest.BotDelivery)?.entry?.requestId,
            ),
            entryId = entry.id,
            parentId = entry.needItem.node?.parentId,
            placeholderId = if (entry.sessionId == null) null else "${entry.needItem.id}::pending",
            forwardedWork = (request as? ThreadRequest.BotWorkRequest)?.entry,
        )
    }
    is OverviewReviewItem.BotWorktreeDelivery -> InboxTarget(
        key, host.id, request.sessionId, null, request.botId, setOf(request.id),
    )
    is OverviewReviewItem.InboxMessage -> InboxTarget(
        key, host.id, item.sessionId,
        item.taskId ?: item.effectiveSender.takeIf { it.kind == AgentInboxSenderKind.TASK }?.id,
        item.botId ?: item.effectiveSender.takeIf { it.kind == AgentInboxSenderKind.BOT }?.id,
        messageId = item.id,
        waiting = item.kind == AgentInboxKind.HAND_OFF && item.status == AgentInboxStatus.OPEN,
    )
}

private fun OverviewReviewItem.answerable(snapshot: RequestStore.Snapshot): AnswerableItem = when (this) {
    is OverviewReviewItem.Blocking -> entry.answerable(id = key, snapshot = snapshot)
    is OverviewReviewItem.BotWorktreeDelivery -> AnswerableItem(key) { host.answers.wasGivenHere(request.id) }
    is OverviewReviewItem.InboxMessage -> AnswerableItem(key, mayFollowAnswer = false) { host.answers.wasGivenHere(key) }
}

@Composable
internal fun InboxView(
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
    modifier: Modifier = Modifier,
    hostId: String? = null,
    parentId: String? = null,
    onBack: (() -> Unit)? = null,
    sessionId: String? = null,
) {
    val colors = Palette.colors
    val ui by app.state.collectAsState()
    val snapshot by app.requests.state.collectAsState()
    val inbox by app.agentInbox.state.collectAsState()
    val later by app.agentInbox.deferredBlocking.collectAsState()
    val (waiting, states) = rememberGlobalWaitingEntries(app)
    // Resolve a forwarded link before scoping the list to its computer. A session-only
    // notice still belongs to the work session if it has a request of its own.
    val chatHost = remember(waiting, hostId, parentId, sessionId) {
        if (hostId.isNullOrBlank() || parentId.isNullOrBlank()) return@remember null
        if (parentId.startsWith("session:") && waiting.any {
                it.host.id == hostId && it.sessionId == parentId.substringAfter(':')
            }
        ) return@remember null
        waiting.singleOrNull {
            val work = (it.request as? ThreadRequest.BotWorkRequest)?.entry
            work?.matchesWorkLink(it.host.id, hostId, parentId, sessionId) == true
        }?.host?.id
    }
    val scopedHost = remember(chatHost, hostId, parentId, ui.hosts, ui.hostFilter) {
        chatHost ?: inboxHostScope(
            hostId, parentId, resolveScopedHosts(ui.hosts, ui.hostFilter) { it.id }.second,
        )
    }
    val hosts = remember(ui.hosts, scopedHost) {
        ui.hosts.filter { scopedHost == null || it.id == scopedHost }
    }
    val hostPairs = remember(hosts, states) {
        hosts.mapNotNull { host -> states[host.id]?.let { host to it } }
    }
    val outputs = hosts.associate { it.id to it.sessionOutputs.collectAsState().value }
    val answers = hosts.associate { it.id to it.answers.state.collectAsState().value }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val foreground = lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    val connections = remember(hostPairs) {
        hostPairs.filter { it.second.linkVisual == HostLinkVisual.Online }
            .map { it.first.id to it.second.connectionEpoch }
    }
    val now = rememberInboxNow(inbox, states)
    var refreshing by remember { mutableStateOf(false) }
    LaunchedEffect(foreground, connections) {
        if (foreground) app.agentInbox.loadAll(hosts)
    }

    val team = app.devicesToApprove(now)
    val requests = remember(waiting, hostPairs, scopedHost, later, now) {
        // Sender messages include earlier and completed items and have their own grouping below.
        buildOverviewReviewGroups(
            scopeWaitingEntries(waiting, scopedHost), hostPairs, AgentInboxStoreState(), scopedHost, later, now,
        ).allOrdered
    }
    val botHomeSnapshots = rememberBotHomeHostSnapshots(states)
    val allThreads = remember(inbox, states) { inbox.visibleInboxThreads(states) }
    val threads = remember(allThreads, scopedHost) {
        if (scopedHost == null) allThreads else allThreads.filter { it.hostId == scopedHost }
    }
    // The RPC is computer-wide, independent of both the project and computer filters.
    val unreadHosts = remember(allThreads) {
        allThreads.filter { thread -> thread.allItems.any { it.unread } }.mapTo(mutableSetOf()) { it.hostId }
    }
    val readable = ui.hosts.filter { host ->
        host.id in unreadHosts && app.agentInbox.canMarkAllRead(host, states[host.id]?.onlineEpoch)
    }
    val allMessages = remember(threads, hostPairs, now) {
        val byId = hostPairs.associateBy { it.first.id }
        threads.flatMap { thread ->
            val (host, state) = byId[thread.hostId] ?: return@flatMap emptyList()
            thread.allItems.map { message ->
                OverviewReviewItem.InboxMessage(
                    "inbox:${host.id}/${message.id}", message, host, state,
                    isAgentInboxDeferred(message, now, state.clockOffsetMs),
                )
            }
        }
    }
    val targets = remember(requests, allMessages, waiting) {
        // A richer delivery can replace the row from the Bot chat. Both the chat entry
        // and the work request must continue to open that exact delivery.
        val deliveries = requests.filterIsInstance<OverviewReviewItem.BotWorktreeDelivery>()
            .associateBy { it.host.id to it.request.id }
        val aliases = waiting.mapNotNull { entry ->
            val chat = entry.request as? ThreadRequest.BotDelivery ?: return@mapNotNull null
            val delivery = deliveries[entry.host.id to chat.entry.requestId] ?: return@mapNotNull null
            delivery.target().copy(
                sessionId = entry.sessionId,
                entryId = entry.id,
                requestIds = setOf(chat.id, chat.entry.requestId),
            )
        }
        requests.map { it.target() } + aliases + allMessages.map { it.target() }
    }
    val requested = remember(hostId, parentId, sessionId, targets) {
        resolveInboxTarget(targets, hostId, parentId, sessionId)
    }
    var initial by rememberSaveable(hostId, parentId, sessionId) { mutableStateOf(!parentId.isNullOrBlank()) }
    var selectedKey by rememberSaveable(hostId, parentId, sessionId) { mutableStateOf<String?>(null) }
    LaunchedEffect(initial, requested) {
        if (initial && requested != null) {
            selectedKey = requested
            initial = (requests.firstOrNull { it.key == requested } as? OverviewReviewItem.Blocking)
                ?.entry?.isPlaceholder == true
        }
    }
    val selected = remember(requests, allMessages, selectedKey) {
        if (selectedKey == null) null
        else requests.firstOrNull { it.key == selectedKey } ?: allMessages.firstOrNull { it.key == selectedKey }
    }
    // A link can name a request that is over by now. Its session shows what became of it.
    val readSessions by app.requests.answerSessions.collectAsState()
    val ended = remember(initial, requested, selected, states, snapshot, readSessions) {
        val host = hostId?.let(app::hostById)
        initial && requested == null && selected == null && host != null && !sessionId.isNullOrBlank() &&
            parentId?.startsWith("request:") == true &&
            app.requests.hasEnded(host, sessionId, parentId.substringAfter(':'))
    }
    LaunchedEffect(ended) {
        if (ended && hostId != null && sessionId != null) app.openExternalSession(hostId, sessionId)
    }
    // Once an answer hides its request, return to the list without opening an unrelated
    // action. A stale external link stays on its missing-item page until dismissed.
    var opened by remember(selectedKey) { mutableStateOf<AnswerableItem?>(null) }
    LaunchedEffect(selectedKey, selected != null) {
        if (selected != null) opened = selected.answerable(snapshot)
        else if (opened != null && (parentId.isNullOrBlank() || opened?.answeredHere?.invoke() == true)) {
            selectedKey = null
        }
    }
    val selectedThread = remember(selected, threads) {
        (selected as? OverviewReviewItem.InboxMessage)?.let { chosen ->
            threads.firstOrNull { it.hostId == chosen.host.id && it.sender == chosen.item.effectiveSender }
        }
    }

    val rows = remember(requests, allMessages, threads, states, now) {
        val messages = allMessages.associateBy { it.host.id to it.item.id }
        requests + threads.mapNotNull { thread ->
            val front = thread.waitingMessage(now, states[thread.hostId])
                ?: thread.allItems.firstOrNull { it.isOpenChoice } ?: thread.latest
            messages[thread.hostId to front.id]
        }.sortedBy { it.deferred }
    }
    val projects = remember(rows) { rows.mapNotNull { it.projectPath() }.distinct().sorted() }
    var project by rememberSaveable(scopedHost) { mutableStateOf<String?>(null) }
    val activeProject = remember(project, projects) { project?.takeIf { it in projects } }
    val filtered = remember(rows, activeProject) {
        rows.filter { activeProject == null || it.projectPath() == activeProject }
    }
    val visibleThreads = remember(threads) { threads.associateBy { it.hostId to it.sender } }
    val groupedRows = remember(filtered, visibleThreads, now) {
        val (waitingRows, notices) = filtered.partition { item ->
            item !is OverviewReviewItem.InboxMessage ||
                visibleThreads[item.host.id to item.item.effectiveSender]?.waitingMessage(now, item.hostState) != null
        }
        val (unreadRows, readRows) = notices.partition { item ->
            (item as? OverviewReviewItem.InboxMessage)?.let {
                visibleThreads[it.host.id to it.item.effectiveSender]?.allItems?.any { msg -> msg.unread } == true
            } == true
        }
        Triple(waitingRows, unreadRows, readRows)
    }
    val (needsYou, unread, read) = groupedRows
    val visible = remember(needsYou, unread, read) { needsYou + unread + read }
    val languageVersion = LocalLanguageVersion.current
    val showHost = hosts.size > 1
    val rowPresentations = remember(
        visible, visibleThreads, states, snapshot, answers, showHost, botHomeSnapshots, languageVersion,
    ) { HashMap<String, InboxRowPresentation>() }
    val tracker = remember { InboxDetailReadTracker() }
    LaunchedEffect(foreground, selectedThread, selectedKey, selected?.hostState?.onlineEpoch) {
        if (selectedThread == null || selected !is OverviewReviewItem.InboxMessage) {
            tracker.reset()
            return@LaunchedEffect
        }
        // The sender menu needs the whole thread, but only the selected message is open.
        val current = selectedThread.copy(latest = selected.item, earlier = emptyList())
        app.agentInbox.markVisibleSenderRead(selected.host, current, tracker, foreground)
    }

    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val feedback = remember(app, scope) {
        OverviewSnackbarController(
            snackbarHostState = snackbar, uiScope = scope, launchAction = app::launchPersistentAction,
            onFallbackToast = { message, actionLabel, action ->
                if (actionLabel != null && action != null) app.showAsyncToast(message, actionLabel, action)
                else app.showToast(message)
            },
        )
    }
    val showToast: OverviewStageToast = remember(feedback) {
        { message, label, action ->
            feedback.show(message, label, onAction = action)
        }
    }
    val closeDetail = remember(parentId, onBack, hostId, sessionId) {
        {
            selectedKey = null
            initial = false
            if (!parentId.isNullOrBlank()) onBack?.invoke()
            Unit
        }
    }
    val openRow = remember(visibleThreads, app, onNavigate, tracker, hostId, parentId, sessionId) {
        { row: OverviewReviewItem ->
            val thread = (row as? OverviewReviewItem.InboxMessage)?.let {
                visibleThreads[it.host.id to it.item.effectiveSender]
            }
            val bot = thread?.takeIf { it.opensBotChat() }?.let { row.hostState.bot(it.sender.id) }
            if (row is OverviewReviewItem.InboxMessage && (bot != null || selectedKey == row.key)) {
                app.agentInbox.markRead(row.host, row.item.id)
            }
            if (bot != null) {
                onNavigate(AppRoute.BotPage(row.host.id, bot.id))
            } else {
                tracker.reset()
                initial = false
                selectedKey = row.key
            }
        }
    }
    val onSelectProject = remember(scopedHost) { { next: String? -> project = next } }
    val onReadAll = remember(app, readable, states) {
        {
            app.agentInbox.markAllRead(readable.filter { host ->
                host.state.value.onlineEpoch == states[host.id]?.onlineEpoch
            })
        }
    }
    val onRefresh: () -> Unit = remember(app, hosts) {
        {
            if (!refreshing) {
                refreshing = true
                app.launchPersistentAction {
                    try {
                        hosts.forEach { it.scheduleRefresh() }
                        app.agentInbox.loadAll(hosts)
                    } finally {
                        refreshing = false
                    }
                }
            }
            Unit
        }
    }
    val stagePause = remember(scopedHost) { AnswerPause() }
    val subject = when (selected) {
        is OverviewReviewItem.Blocking -> selected.entry.request?.let { it.approvalSubject() ?: it }
        is OverviewReviewItem.InboxMessage -> selected.item.copy(unread = false, updatedAt = 0.0)
        is OverviewReviewItem.BotWorktreeDelivery -> selected.request
        null -> null
    }
    val itemAnswers = remember(visible, snapshot) { visible.map { it.answerable(snapshot) } }
    val itemAnswerIds = remember(itemAnswers) { itemAnswers.map { it.id } }
    stagePause.show(selected?.answerable(snapshot), itemAnswerIds, subject = subject)
    val pause = stagePause.view()
    val selectionIndex = remember(visible, selectedKey) { visible.indexOfFirst { it.key == selectedKey } }
    val devices = remember(activeProject, team) { if (activeProject == null) team else emptyList() }
    val sections = remember(needsYou, unread, read) { listOf(null to needsYou, "Unread" to unread, "Read" to read) }
    val onStep = remember(visible, selectionIndex, hostId, parentId, sessionId) {
        { step: Int -> visible.getOrNull(selectionIndex + step)?.let { selectedKey = it.key }; Unit }
    }
    val onShowNoteFailure: OverviewStageToast = remember(feedback) {
        { msg, label, action ->
            feedback.show(msg, label, SnackbarDuration.Indefinite, withDismissAction = true, onAction = action)
        }
    }
    val selectedHostId = selected?.host?.id
    val onSelectMessage = remember(selectedHostId, hostId, parentId, sessionId) {
        { id: String -> if (selectedHostId != null) selectedKey = "inbox:$selectedHostId/$id" }
    }
    val detailVisible = initial || selectedKey != null
    BackHandler(detailVisible, closeDetail)

    BoxWithConstraints(modifier.fillMaxSize().background(colors.app)) {
        val wide = maxWidth >= 720.dp
        Row(Modifier.fillMaxSize()) {
            if (wide || !detailVisible) {
                InboxList(wide) {
                    item(key = "inbox-toolbar", contentType = "toolbar") {
                        InboxToolbar(
                            projects, activeProject, onBack, onProject = onSelectProject,
                            hasUnread = readable.isNotEmpty(),
                            onRead = onReadAll,
                            onRefresh = onRefresh,
                        )
                    }
                    if (needsYou.isNotEmpty() || devices.isNotEmpty()) {
                        item(key = "inbox-waiting", contentType = "section") {
                            InboxSection(YuyuStrings.t("Needs you (Inbox)"), needsYou.size + devices.size)
                        }
                        items(
                            devices,
                            key = { "team:${it.team.id}:${it.device.request}" },
                            contentType = { "device" },
                        ) { item ->
                            val info = remember(item, languageVersion) { item.rowPresentation() }
                            val onDeviceClick: () -> Unit = remember(app, item) {
                                { app.teams.beginWith(item.team.id, item.device); Unit }
                            }
                            InboxRow(
                                title = info.title, subtitle = info.sourceLabel, preview = info.kindLabel,
                                selected = false, time = formatCompactRelativeMs(info.timestampMs, now),
                                onClick = onDeviceClick,
                                mark = { WaitingDeviceMark(item.device, size = 28.dp) },
                            )
                        }
                    }
                    for ((heading, entries) in sections) {
                        if (heading != null && entries.isNotEmpty()) {
                            item("section:$heading", contentType = "section") {
                                InboxSection(if (heading == "Read") YuyuStrings.t("Read (Inbox)") else YuyuStrings.t("Unread"), entries.size)
                            }
                        }
                        items(
                            entries,
                            key = { it.key },
                            contentType = { if (it is OverviewReviewItem.InboxMessage) "inbox-row" else "review-row" },
                        ) { item ->
                            val presentation = rowPresentations.getOrPut(item.key) {
                                val row = buildReviewRowPresentation(item, states, snapshot, answers, showHost, botHomeSnapshots)
                                val thread = (item as? OverviewReviewItem.InboxMessage)?.let {
                                    visibleThreads[it.host.id to it.item.effectiveSender]
                                }
                                val status = when {
                                    thread?.isMuted == true -> YuyuStrings.t("Muted")
                                    row.deferred -> YuyuStrings.t("Later (overview)")
                                    else -> row.kindLabel
                                }
                                val title = if (thread != null) {
                                    thread.senderName(item.hostState, states, snapshot, botHomeSnapshots)
                                } else {
                                    row.sourceLabel
                                }
                                val subtitle = listOfNotNull(
                                    status, row.projectLabel, row.hostName.takeIf { row.showHost },
                                ).filter { it.isNotBlank() }.distinct().joinToString(" · ")
                                InboxRowPresentation(
                                    thread = thread,
                                    title = title,
                                    subtitle = subtitle,
                                    preview = row.title,
                                    failure = row.failureMessage,
                                    tone = if (thread?.isUnreadFailure == true) InboxKindTone.Destructive else row.kindTone,
                                    timestampMs = row.timestampMs,
                                )
                            }
                            val thread = presentation.thread
                            val onItemClick = remember(item, openRow) { { openRow(item) } }
                            InboxRow(
                                title = presentation.title,
                                subtitle = presentation.subtitle,
                                preview = presentation.preview,
                                failure = presentation.failure,
                                tone = presentation.tone,
                                time = formatCompactRelativeMs(presentation.timestampMs, now),
                                selected = wide && (selectedKey == item.key ||
                                    (thread != null && selectedThread?.scopedSender == thread.scopedSender)),
                                onClick = onItemClick,
                                mark = { ReviewItemLeadMark(item, states, botHomeSnapshots) },
                                menu = if (thread == null) null else {
                                    {
                                        InboxSenderMenu(app, thread, item.host, tracker, showToast)
                                    }
                                },
                            )
                        }
                    }
                    if (visible.isEmpty() && devices.isEmpty()) {
                        item(key = "inbox-empty", contentType = "empty") {
                            Column(
                                Modifier.fillMaxWidth().padding(vertical = 72.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Inbox, size = 42.dp, tint = colors.ink2)
                                Text(
                                    if (hostPairs.isNotEmpty() && connections.isEmpty()) YuyuStrings.t("Computer is offline")
                                    else YuyuStrings.t("Your inbox is empty"),
                                    style = YuyuType.rowTitle, color = colors.ink,
                                )
                            }
                        }
                    }
                }
            }
            if (wide) VerticalDivider(color = colors.line)
            if (wide || detailVisible) {
                Box(Modifier.weight(1f).fillMaxHeight(), contentAlignment = Alignment.Center) {
                    if (selected == null) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                if (detailVisible) YuyuStrings.t("This item is no longer available.")
                                else YuyuStrings.t("Select a message"),
                                style = YuyuType.body, color = colors.ink2,
                            )
                            if (detailVisible) {
                                YuyuButton(YuyuStrings.t("Back"), closeDetail, compact = true, maxLines = Int.MAX_VALUE)
                            }
                        }
                    } else {
                        key(selected.key) {
                            // The shared danger button uses the solid-fill red as text.
                            // Against its pale tint the inbox needs the semantic text red.
                            val decisionColors = remember(colors) { colors.copy(dangerStrong = colors.danger) }
                            CompositionLocalProvider(LocalYuyuColors provides decisionColors) {
                                AnswerPauseScope(pause) {
                                    OverviewDecisionStage(
                                        app, selected, if (parentId.isNullOrBlank()) selectionIndex.coerceAtLeast(0) else 0,
                                        if (selectionIndex < 0 || !parentId.isNullOrBlank()) 1 else visible.size,
                                        embeddedInSplit = wide,
                                        allHostStates = states, outputsByHost = outputs, answersByHost = answers,
                                        requestSnapshot = snapshot, nowMs = now, onBack = closeDetail,
                                        onStep = onStep,
                                        onNavigate = onNavigate, onShowToast = showToast,
                                        onShowNoteFailure = onShowNoteFailure,
                                        thread = selectedThread,
                                        onSelectMessage = onSelectMessage,
                                        tracker = tracker,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
        SnackbarHost(
            snackbar, modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, bottom = 78.dp),
        ) { data ->
            Snackbar(
                snackbarData = data, containerColor = colors.toast, contentColor = colors.toastInk,
                actionColor = colors.toastInk, shape = RoundedCornerShape(12.dp),
            )
        }
    }
}

@Stable
private data class InboxRowPresentation(
    val thread: InboxSenderThread?,
    val title: String,
    val subtitle: String,
    val preview: String,
    val failure: String?,
    val tone: InboxKindTone,
    val timestampMs: Long,
)

private fun OverviewReviewItem.projectPath(): String? = when (this) {
    is OverviewReviewItem.Blocking -> entry.needItem.folder
    is OverviewReviewItem.BotWorktreeDelivery -> request.projectPath
    is OverviewReviewItem.InboxMessage -> item.projectPath
}?.takeIf { it.isNotBlank() }

private data class BotHomeHostSnapshotKey(
    val hostId: String,
    val isPairedBotHomeHost: Boolean,
    val pairedDeviceHostIds: Map<String, String>,
    val bots: List<BotView>,
    val botRequests: List<BotRequest>,
    val sessions: List<SessionSummary>,
)

@Composable
internal fun rememberBotHomeHostSnapshots(
    allHostStates: Map<String, HostUiState>,
): List<BotHomeHostSnapshot> {
    val keys = allHostStates.entries.map { (id, st) ->
        BotHomeHostSnapshotKey(
            hostId = id,
            isPairedBotHomeHost = st.isPairedBotHomeHost,
            pairedDeviceHostIds = st.pairedDeviceHostIds,
            bots = st.bots,
            botRequests = st.botRequests,
            sessions = st.sessions,
        )
    }
    return remember(keys) { buildBotHomeHostSnapshots(allHostStates) }
}

internal fun InboxSenderThread.senderName(
    state: HostUiState,
    allHostStates: Map<String, HostUiState>,
    snapshot: RequestStore.Snapshot,
    botHomeSnapshots: List<BotHomeHostSnapshot>? = null,
): String = resolveInboxMessageSourceName(
    msg = latest,
    hostState = state,
    allHostStates = allHostStates,
    snapshot = snapshot,
    botHomeSnapshots = botHomeSnapshots,
    sender = sender,
)

internal fun inboxProjectChoices(projects: List<String>, active: String?): List<String?> =
    if (projects.size > 1 || active != null) listOf(null) + projects else emptyList()

@Composable
private fun InboxToolbar(
    projects: List<String>,
    active: String?,
    onBack: (() -> Unit)?,
    onProject: (String?) -> Unit,
    hasUnread: Boolean,
    onRead: () -> Unit,
    onRefresh: () -> Unit,
) {
    val colors = Palette.colors
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) InboxIcon(YuyuIcon.Back, YuyuStrings.t("Back"), onBack)
        val choices = inboxProjectChoices(projects, active)
        if (choices.isNotEmpty()) {
            Box(Modifier.weight(1f)) {
                var filtering by remember { mutableStateOf(false) }
                YuyuButton(
                    text = active?.substringAfterLast('/') ?: YuyuStrings.t("All projects"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    maxLines = Int.MAX_VALUE,
                    onClick = { filtering = true },
                )
                DropdownMenu(filtering, onDismissRequest = { filtering = false }) {
                    choices.forEach { path ->
                        DropdownMenuItem(
                            text = { Text(path ?: YuyuStrings.t("All projects"), color = colors.ink) },
                            onClick = { filtering = false; onProject(path) },
                        )
                    }
                }
            }
        } else {
            Text(YuyuStrings.t("Inbox"), color = colors.ink, style = YuyuType.navTitle, modifier = Modifier.weight(1f))
        }
        if (hasUnread) {
            InboxIcon(YuyuIcon.CheckDouble, YuyuStrings.t("Mark all as read"), onRead)
        }
        InboxIcon(YuyuIcon.Refresh, YuyuStrings.t("Refresh"), onRefresh)
    }
}

@Composable
internal fun InboxIcon(icon: YuyuIcon, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.semantics { contentDescription = label }) {
        YuyuIconView(icon = icon, size = 19.dp, tint = Palette.colors.ink2)
    }
}

@Composable
private fun InboxSection(label: String, count: Int) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().padding(top = 15.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(label, style = YuyuType.rowTitle, color = colors.ink)
        Text(
            count.toString(), style = YuyuType.tag, color = colors.ink2,
            modifier = Modifier.background(colors.subtle, RoundedCornerShape(7.dp)).padding(horizontal = 7.dp, vertical = 2.dp),
        )
    }
}

@Composable
internal fun InboxList(wide: Boolean, content: LazyListScope.() -> Unit) {
    LazyColumn(
        modifier = (if (wide) Modifier.width(344.dp).fillMaxHeight() else Modifier.fillMaxSize()).testTag("inbox_list"),
        contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 94.dp),
        content = content,
    )
}

@Composable
internal fun InboxRow(
    title: String,
    subtitle: String,
    preview: String,
    time: String,
    selected: Boolean,
    onClick: () -> Unit,
    mark: @Composable () -> Unit,
    menu: (@Composable () -> Unit)? = null,
    tone: InboxKindTone = InboxKindTone.Normal,
    failure: String? = null,
) {
    val colors = Palette.colors
    val (labelColor, labelBackground) = when (tone) {
        InboxKindTone.Destructive -> colors.danger to colors.dangerTint
        InboxKindTone.Risky -> colors.warning to colors.warningTint
        else -> colors.ink2 to colors.subtle
    }
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
            .background(if (selected) colors.selected else colors.app)
            .clickable(onClick = onClick).padding(start = 6.dp, top = 12.dp, bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { mark() }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    title, modifier = Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink,
                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
                Text(time, style = YuyuType.tag, color = colors.ink2)
            }
            if (preview != title) Text(preview, style = YuyuType.body, color = colors.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!failure.isNullOrBlank()) Text(failure, style = YuyuType.facts, color = colors.danger)
            Text(
                subtitle, style = YuyuType.tag, color = labelColor,
                modifier = Modifier.background(labelBackground, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 3.dp),
            )
        }
        menu?.invoke()
    }
    HorizontalDivider(Modifier.padding(start = 44.dp), color = colors.lineSubtle)
}

/** What the card of a device that waits to be let into a team says. */
private fun DeviceToApprove.rowPresentation(): OverviewReviewRowPresentation {
    val isPhone = device.kind == TeamDeviceKind.PHONE
    val whose = device.name ?: YuyuTeamStrings.t("the new member")
    return OverviewReviewRowPresentation(
        key = device.request,
        title = when {
            device.isMine -> YuyuTeamStrings.t(if (isPhone) "Approve your new phone" else "Approve your new computer")
            else -> YuyuTeamStrings.tf(if (isPhone) "Approve %@’s phone" else "Approve %@’s computer", whose)
        },
        isTitleMono = false,
        kindLabel = YuyuTeamStrings.t("Device"),
        kindTone = InboxKindTone.Normal,
        sourceLabel = YuyuTeamStrings.tf(
            if (device.isMine) "%@ · Scan" else "%@ · Check 3 groups of digits",
            team.title,
        ),
        projectLabel = null,
        hostName = "",
        hostPlatform = null,
        showHost = false,
        timestampMs = device.askedAtMs,
        unread = false,
        deferred = false,
        batchEligible = false,
        failureMessage = null,
    )
}
@Composable
internal fun ReviewItemLeadMark(
    item: OverviewReviewItem,
    allHostStates: Map<String, HostUiState>,
    botHomeSnapshots: List<BotHomeHostSnapshot>? = null,
) {
    val colors = Palette.colors
    when (item) {
        is OverviewReviewItem.Blocking -> {
            NeedItemMark(
                item = item.entry.needItem,
                bot = item.entry.needItem.bot(allHostStates),
                size = 24.dp,
            )
        }
        is OverviewReviewItem.BotWorktreeDelivery -> {
            val bot = item.bot
            if (bot != null) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 24.dp,
                    botId = bot.id,
                    host = item.host,
                )
            } else {
                YuyuIconView(icon = YuyuIcon.Bot, size = 20.dp, tint = colors.ink2)
            }
        }
        is OverviewReviewItem.InboxMessage -> {
            val msg = item.item
            val botId = msg.effectiveSender.takeIf { it.kind == AgentInboxSenderKind.BOT }?.id ?: msg.botId
            val resolved = resolveInboxBot(
                botId = botId,
                sessionId = msg.sessionId,
                hostState = item.hostState,
                allHostStates = allHostStates,
                botHomeSnapshots = botHomeSnapshots,
            )
            val bot = resolved?.bot
            val avatarHost = resolved?.hostId?.let { homeId ->
                if (homeId == item.host.id) {
                    item.host.takeIf { it.isPairedBotHomeHost }
                } else {
                    item.host.app?.pairedBotHomeHostById(homeId)
                }
            }
            val msgAgentId = msg.agentId
            when {
                bot != null && avatarHost != null -> BotAvatarView(
                    avatar = bot.avatar,
                    name = resolved.name ?: bot.name,
                    size = 24.dp,
                    botId = bot.id,
                    host = avatarHost,
                )
                !msgAgentId.isNullOrBlank() -> AgentMark(agentId = msgAgentId, size = 22.dp)
                else -> YuyuIconView(icon = YuyuIcon.Inbox, size = 20.dp, tint = colors.ink2)
            }
        }
    }
}
