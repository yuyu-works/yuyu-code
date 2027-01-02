package com.anzhiyu.yuyucode.android.ui.overview

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.buildBotHomeHostSnapshots
import com.anzhiyu.yuyucode.android.app.resolveBotHomeHostId
import com.anzhiyu.yuyucode.android.system.BackgroundWords
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.visibleReplyMarkdown
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.buildHostHomeTree
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.requests.waitingEntrySummaryLine
import com.anzhiyu.yuyucode.kit.model.AgentInboxArtifact
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.isAgentInboxDeferred
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxSender
import com.anzhiyu.yuyucode.kit.model.AgentInboxSenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.resolveBotHomeHost
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.OverviewDecisionGroup
import com.anzhiyu.yuyucode.kit.model.OverviewDecisionGroups
import com.anzhiyu.yuyucode.kit.model.OverviewDecisionSource
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWork
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ThreadState
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.classifyOverviewDecisionGroup
import com.anzhiyu.yuyucode.kit.model.groupOverviewDecisions
import com.anzhiyu.yuyucode.kit.model.isBatchSelectablePermission
import com.anzhiyu.yuyucode.kit.model.isPendingBotWorktreeDelivery
import com.anzhiyu.yuyucode.kit.model.orderBlockingDecisionItems
import com.anzhiyu.yuyucode.kit.model.resolvePermissionRisk
import com.anzhiyu.yuyucode.kit.model.selectOpenAgentInboxItems
import com.anzhiyu.yuyucode.kit.model.selectPendingBotWorktreeDeliveries
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess
import com.anzhiyu.yuyucode.kit.model.waitsForTasks
import com.anzhiyu.yuyucode.kit.model.work

internal const val OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS = 24 * 3600_000L

internal enum class OverviewBadgeTone {
    None,
    Waiting,
    Unread,
}

internal data class OverviewBadgeState(
    val count: Int,
    val tone: OverviewBadgeTone,
) {
    val label: String get() = if (count > 99) "99+" else count.toString()
    val visible: Boolean get() = tone != OverviewBadgeTone.None && count > 0
}

/**
 * Whether a [WaitingRequestEntry] actively blocks an agent turn or workflow step.
 * Bot worktree deliveries (`ThreadRequest.BotDelivery`) are non-blocking deliverable decisions
 * that belong in the `delivery` tier and never inflate the strictly blocking orange badge.
 */
internal fun isOverviewBlockingWaitingEntry(entry: WaitingRequestEntry): Boolean =
    entry.request !is ThreadRequest.BotDelivery

/**
 * Counts strictly blocking waiting entries across the active host scope.
 * Matches `OverviewDecisionGroups.counts.blocking` and drives the orange entry badge.
 */
internal fun countOverviewBlockingEntries(entries: List<WaitingRequestEntry>): Int =
    entries.count(::isOverviewBlockingWaitingEntry)

internal fun computeOverviewBadgeState(
    waitingRequestCount: Int,
    unreadThreadCount: Int,
): OverviewBadgeState = when {
    waitingRequestCount > 0 -> OverviewBadgeState(count = waitingRequestCount, tone = OverviewBadgeTone.Waiting)
    unreadThreadCount > 0 -> OverviewBadgeState(count = unreadThreadCount, tone = OverviewBadgeTone.Unread)
    else -> OverviewBadgeState(count = 0, tone = OverviewBadgeTone.None)
}

// ============================================================================
// Host scoping, Ready bucket helpers (shared with HomeScreen greeting)
// ============================================================================

/**
 * Resolves the effective hosts and effective filter id for [hostFilter].
 * When [hostFilter] matches a paired host, returns only that host; when null or stale
 * (e.g., after removing a computer), falls back consistently to all paired hosts and a null filter.
 */
internal fun <H> resolveScopedHosts(
    hosts: List<H>,
    hostFilter: String?,
    idOf: (H) -> String,
): Pair<List<H>, String?> {
    if (hostFilter == null) return hosts to null
    val chosen = hosts.firstOrNull { idOf(it) == hostFilter }
    return if (chosen != null) listOf(chosen) to hostFilter else hosts to null
}

/** Filters global waiting entries to [effectiveHostFilter] and deduplicates by entry id. */
internal fun scopeWaitingEntries(
    entries: List<WaitingRequestEntry>,
    effectiveHostFilter: String?,
): List<WaitingRequestEntry> {
    val scoped = if (effectiveHostFilter == null) {
        entries
    } else {
        entries.filter { it.host.id == effectiveHostFilter }
    }
    return LazyListKeyUtils.deduplicateByKey(scoped) { it.id }
}

/** Builds the sorted, `stableListKey`-deduplicated list of top-level Overview nodes across [hosts]. */
internal fun buildOverviewNodes(
    hosts: List<Pair<HostModel, HostUiState>>,
): List<HomeNode> {
    val raw = hosts.flatMap { (host, state) ->
        buildHostHomeTree(host, state)
    }.sortedByDescending { it.updatedAt }
    return LazyListKeyUtils.deduplicateByKey(raw) { it.stableListKey }
}

/** Resolves cached [SessionOutputs] for a session [HomeNode] from a per-host cache map. */
internal fun sessionOutputsForNode(
    node: HomeNode,
    outputsByHost: Map<String, Map<String, SessionOutputs>>,
): SessionOutputs? {
    val sessionId = node.session?.id ?: return null
    return outputsByHost[node.host.id]?.get(sessionId)
}

internal fun SessionSummary.isOverviewFailed(): Boolean =
    status == SessionStatus.FAILED ||
        endedReason == LastTurn.Reason.FAILED ||
        endedReason == LastTurn.Reason.LIMIT ||
        endedReason == LastTurn.Reason.CANCELLED

internal fun SessionSummary.isOverviewPlanDone(): Boolean =
    plan != null && plan!!.total > 0 && plan!!.done >= plan!!.total

/** Counts unique Ready-to-deliver items from [nodes] using [outputsByHost] and [nowMs]. */
internal fun computeOverviewReadyCountForNodes(
    nodes: List<HomeNode>,
    outputsByHost: Map<String, Map<String, SessionOutputs>> = emptyMap(),
    nowMs: Long = System.currentTimeMillis(),
): Int = LazyListKeyUtils.deduplicateByKey(nodes) { it.stableListKey }.count { node ->
    classifyOverviewBucket(
        node = node,
        outputs = sessionOutputsForNode(node, outputsByHost),
        nowMs = nowMs,
    ) == OverviewBucket.Ready
}

/** Returns the earliest epoch timestamp (ms) when a Ready node drops out of Ready due to 24h expiry. */
internal fun nextOverviewReadyExpiryMs(
    nodes: List<HomeNode>,
    outputsByHost: Map<String, Map<String, SessionOutputs>> = emptyMap(),
    nowMs: Long = System.currentTimeMillis(),
): Long? {
    var earliest: Long? = null
    for (node in nodes) {
        if (node.needsYou || node.running || node.waitsOnBackground || node.task != null) continue
        val session = node.session ?: continue
        if (session.endedReason != LastTurn.Reason.END_TURN) continue
        if (session.isOverviewFailed()) continue
        val outputs = sessionOutputsForNode(node, outputsByHost)
        val hasDeliverable = !session.prs.isNullOrEmpty() || session.pr != null ||
            (outputs?.artifacts?.isNotEmpty() == true)
        if (hasDeliverable || session.isOverviewPlanDone()) continue
        val expiryAt = session.updatedAt.toLong() + OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS + 1L
        if (expiryAt > nowMs) {
            earliest = if (earliest == null) expiryAt else minOf(earliest, expiryAt)
        }
    }
    return earliest
}

/** Home uses the same classification for recently finished sessions. */
internal enum class OverviewBucket {
    NeedsYou,
    Ready,
    Running,
    /** Replied, while background tasks go on: neither running nor ready. */
    Background,
    Stopped,
}

/** Classifies a [HomeNode] into its [OverviewBucket]. */
internal fun classifyOverviewBucket(
    node: HomeNode,
    outputs: SessionOutputs? = null,
    nowMs: Long = System.currentTimeMillis(),
): OverviewBucket {
    if (node.needsYou) return OverviewBucket.NeedsYou
    if (node.running || node.task?.status == TaskStatus.RUNNING) return OverviewBucket.Running
    if (node.waitsOnBackground) return OverviewBucket.Background

    val task = node.task
    if (task != null) {
        return when (task.status) {
            TaskStatus.DONE -> OverviewBucket.Ready
            else -> OverviewBucket.Stopped
        }
    }

    val session = node.session ?: return OverviewBucket.Stopped
    if (session.isOverviewFailed()) return OverviewBucket.Stopped

    val hasDeliverable = !session.prs.isNullOrEmpty() || session.pr != null ||
        (outputs?.artifacts?.isNotEmpty() == true)
    val planDone = session.isOverviewPlanDone()
    val recentlyActive = (nowMs - session.updatedAt.toLong()) <= OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS
    return if (hasDeliverable || planDone || (session.endedReason == LastTurn.Reason.END_TURN && recentlyActive)) {
        OverviewBucket.Ready
    } else {
        OverviewBucket.Stopped
    }
}

/** Semantic tone for inbox row badges. */
internal enum class InboxKindTone {
    Normal,
    Info,
    Risky,
    Destructive,
}

/** A request, delivery or message in the inbox. */
internal sealed interface OverviewReviewItem {
    val key: String
    val host: HostModel
    val hostState: HostUiState
    val group: OverviewDecisionGroup
    val timestampMs: Long

    data class Blocking(
        override val key: String,
        val entry: WaitingRequestEntry,
        override val host: HostModel,
        override val hostState: HostUiState,
        override val timestampMs: Long,
        val deferred: Boolean,
    ) : OverviewReviewItem {
        override val group: OverviewDecisionGroup
            get() = if (isOverviewBlockingWaitingEntry(entry)) {
                classifyOverviewDecisionGroup(OverviewDecisionSource.Blocking)
            } else {
                classifyOverviewDecisionGroup(OverviewDecisionSource.BotDelivery)
            }
    }

    data class BotWorktreeDelivery(
        override val key: String,
        val request: BotRequest,
        val bot: BotView?,
        override val host: HostModel,
        override val hostState: HostUiState,
        override val timestampMs: Long,
    ) : OverviewReviewItem {
        override val group: OverviewDecisionGroup
            get() = classifyOverviewDecisionGroup(OverviewDecisionSource.BotDelivery)
    }

    data class InboxMessage(
        override val key: String,
        val item: AgentInboxItem,
        override val host: HostModel,
        override val hostState: HostUiState,
        val deferred: Boolean,
    ) : OverviewReviewItem {
        override val timestampMs: Long get() = item.createdAtMs
        override val group: OverviewDecisionGroup
            get() = classifyOverviewDecisionGroup(OverviewDecisionSource.Inbox(item.kind))
    }
}

/**
 * Builds the 3-tier Review queue (`blocking`, `delivery`, `failure`) across scoped hosts from:
 * 1. Scoped waiting blocking requests (ordered newest-first, deferred at end)
 * 2. Pending Bot worktree deliveries (`isPendingBotWorktreeDelivery`)
 * 3. Open non-blocking `agentInbox` messages (ordered newest-first, `Later`-deferred at end)
 */
internal fun buildOverviewReviewGroups(
    scopedWaitingEntries: List<WaitingRequestEntry>,
    scopedHosts: List<Pair<HostModel, HostUiState>>,
    inboxState: AgentInboxStoreState,
    effectiveHostFilter: String?,
    deferredBlocking: Map<String, Long>,
    nowMs: Long,
): OverviewDecisionGroups<OverviewReviewItem> {
    val hostsById = scopedHosts.associate { it.first.id to it }
    val allItems = mutableListOf<OverviewReviewItem>()

    // Collect pending Bot worktree deliveries first so richer BotRequest metadata wins when
    // both a BotRequest delivery and a thread BotDelivery waiting entry exist for the same id.
    val pendingDeliveriesByHost = scopedHosts.map { (host, state) ->
        Triple(host, state, selectPendingBotWorktreeDeliveries(state.botRequests))
    }
    val pendingBotDeliveryIds = pendingDeliveriesByHost
        .flatMap { (host, _, list) -> list.map { host.id to it.id } }
        .toSet()

    // 1. Blocking waiting requests (excluding BotDelivery entries already represented below)
    val orderedBlocking = orderBlockingDecisionItems(
        items = scopedWaitingEntries.filter { entry ->
            val botDelId = (entry.request as? ThreadRequest.BotDelivery)?.entry?.requestId
            botDelId == null || (entry.host.id to botDelId) !in pendingBotDeliveryIds
        },
        deferredAt = deferredBlocking,
        keyOf = { "blocking:${it.id}" },
        askedAtOf = { it.askedAt.toLong() },
    )
    for (entry in orderedBlocking) {
        val key = "blocking:${entry.id}"
        allItems.add(
            OverviewReviewItem.Blocking(
                key = key,
                entry = entry,
                host = entry.host,
                hostState = entry.hostState,
                timestampMs = entry.askedAt.toLong(),
                deferred = deferredBlocking.containsKey(key),
            ),
        )
    }

    // 2. Pending Bot worktree deliveries
    for ((host, state, pendingDeliveries) in pendingDeliveriesByHost) {
        for (req in pendingDeliveries) {
            val reportedAt = (req.delivery?.reportedAt ?: req.endedAt ?: req.updatedAt).toLong()
            allItems.add(
                OverviewReviewItem.BotWorktreeDelivery(
                    key = "bot_delivery:${host.id}/${req.id}",
                    request = req,
                    bot = state.bot(req.botId),
                    host = host,
                    hostState = state,
                    timestampMs = reportedAt,
                ),
            )
        }
    }

    // 3. Open non-blocking agentInbox items
    val openInbox = selectOpenAgentInboxItems(
        state = inboxState,
        nowMs = nowMs,
        hostFilter = effectiveHostFilter,
    )
    for (hosted in openInbox) {
        val (host, state) = hostsById[hosted.hostId] ?: continue
        val deferred = isAgentInboxDeferred(hosted.item, nowMs, state.clockOffsetMs)
        allItems.add(
            OverviewReviewItem.InboxMessage(
                key = "inbox:${hosted.compositeKey}",
                item = hosted.item,
                host = host,
                hostState = state,
                deferred = deferred,
            ),
        )
    }

    return groupOverviewDecisions(allItems) { it.group }
}

/**
 * Returns true when a blocking row can be checked in batch Select mode:
 * only safe permissions belonging to a non-Bot session that offer an allow action, and whose row
 * says all they would do. The others are opened and answered one by one.
 */
internal fun isInboxEntryBatchEligible(entry: WaitingRequestEntry): Boolean {
    if (entry.sessionId == null) return false
    if (entry.needItem.kind is NeedItem.Kind.BotMain) return false
    if ((entry.needItem.kind as? NeedItem.Kind.Session)?.summary?.let { it.isBotWork || it.isBotMain } == true) return false
    val req = entry.request as? ThreadRequest.Permission ?: return false
    if (!isBatchSelectablePermission(req.permission, req.tool.toolKind) || req.tool.asksForAccess) return false
    if (!buildPermissionRequestPresentation(req).fitsOneLine) return false
    val options = req.permission.options
    return options.isEmpty() || options.any { it.kind == PermissionKind.ALLOW_ONCE }
}

/** Extracts the first heading or non-blank line from a plan's Markdown for single-line Inbox rows. */
internal fun extractPlanTitle(markdown: String): String? {
    val lines = markdown.visibleReplyMarkdown().lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
    if (lines.isEmpty()) return null
    val heading = lines.firstOrNull { it.startsWith("#") }
        ?.trimStart('#')
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
    return heading ?: lines.first()
}

/**
 * Render-ready presentation for one review item row in View 1. Where [title] is the first line of what a request
 * would run or touch, [wholeTitle] is all of it.
 */
internal data class OverviewReviewRowPresentation(
    val key: String,
    val title: String,
    val isTitleMono: Boolean,
    val kindLabel: String,
    val kindTone: InboxKindTone,
    val sourceLabel: String,
    val projectLabel: String?,
    val hostName: String,
    val hostPlatform: String?,
    val showHost: Boolean,
    val timestampMs: Long,
    val unread: Boolean,
    val deferred: Boolean,
    val batchEligible: Boolean,
    val failureMessage: String?,
    val wholeTitle: String = title,
)

internal data class ResolvedInboxBot(
    val hostId: String?,
    val botId: String,
    val bot: BotView?,
    val name: String?,
)

internal fun resolveInboxBot(
    botId: String?,
    sessionId: String,
    hostState: HostUiState,
    allHostStates: Map<String, HostUiState>,
    botHomeSnapshots: List<BotHomeHostSnapshot>? = null,
): ResolvedInboxBot? {
    val cleanBotId = botId?.takeIf { it.isNotBlank() } ?: return null
    val botRef = hostState.session(sessionId)?.bot
    if (botRef != null) {
        val hasHost = hostState.id in allHostStates
        val effectiveStates = if (hasHost) allHostStates else allHostStates + (hostState.id to hostState)
        val effectiveSnapshots = botHomeSnapshots?.takeIf { hasHost }
        val homeId = resolveBotHomeHostId(
            sessionHostId = hostState.id,
            botRef = botRef,
            hostStatesById = effectiveStates,
            snapshots = effectiveSnapshots,
        )
        val homeBotId = botRef.botId.ifBlank { cleanBotId }
        val homeState = effectiveStates[homeId]?.takeIf { it.isPairedBotHomeHost }
        val homeBot = homeState?.bot(homeBotId)
        if (homeBot != null) {
            return ResolvedInboxBot(
                hostId = homeState.id,
                botId = homeBot.id,
                bot = homeBot,
                name = homeBot.name.takeIf { it.isNotBlank() } ?: botRef.botName?.takeIf { it.isNotBlank() },
            )
        }
        val fallbackName = botRef.botName?.takeIf { it.isNotBlank() }
        return fallbackName?.let { ResolvedInboxBot(hostId = null, botId = homeBotId, bot = null, name = it) }
    }
    val localBot = hostState.takeIf { it.isPairedBotHomeHost }?.bot(cleanBotId) ?: return null
    return ResolvedInboxBot(
        hostId = hostState.id,
        botId = localBot.id,
        bot = localBot,
        name = localBot.name.takeIf { it.isNotBlank() },
    )
}

internal fun resolveInboxBotName(
    botId: String?,
    sessionId: String,
    hostState: HostUiState,
    allHostStates: Map<String, HostUiState>,
    botHomeSnapshots: List<BotHomeHostSnapshot>? = null,
): String? = resolveInboxBot(botId, sessionId, hostState, allHostStates, botHomeSnapshots)?.name

internal fun resolveInboxMessageSourceName(
    msg: AgentInboxItem,
    hostState: HostUiState,
    allHostStates: Map<String, HostUiState>,
    snapshot: RequestStore.Snapshot,
    botHomeSnapshots: List<BotHomeHostSnapshot>? = null,
    sender: AgentInboxSender = msg.effectiveSender,
): String {
    val source = when (sender.kind) {
        AgentInboxSenderKind.BOT -> resolveInboxBotName(
            botId = sender.id,
            sessionId = msg.sessionId,
            hostState = hostState,
            allHostStates = allHostStates,
            botHomeSnapshots = botHomeSnapshots,
        ) ?: msg.agentName?.takeIf { it.isNotBlank() }
            ?: msg.agentId?.let { hostState.agentName(it) }
        AgentInboxSenderKind.TASK -> hostState.tasks.firstOrNull { it.id == sender.id }?.title
        AgentInboxSenderKind.ROUTINE -> snapshot.routinesByHost[hostState.id]?.firstOrNull { it.id == sender.id }?.name
        AgentInboxSenderKind.SESSION -> msg.taskTitle.takeIf { it.isNotBlank() }
            ?: hostState.session(msg.sessionId)?.displayTitle
            ?: msg.agentName?.takeIf { it.isNotBlank() }
            ?: msg.agentId?.let { hostState.agentName(it) }
    }
    return source?.takeIf { it.isNotBlank() }
        ?: msg.taskTitle.takeIf { it.isNotBlank() }
        ?: msg.agentName?.takeIf { it.isNotBlank() }
        ?: msg.agentId?.let { hostState.agentName(it) }
        ?: msg.title.takeIf { it.isNotBlank() }
        ?: YuyuStrings.t("Agent")
}

internal fun buildReviewRowPresentation(
    item: OverviewReviewItem,
    allHostStates: Map<String, HostUiState>,
    snapshot: RequestStore.Snapshot,
    answersByHost: Map<String, Map<String, SessionAnswers>>,
    showHost: Boolean,
    botHomeSnapshots: List<BotHomeHostSnapshot>? = null,
): OverviewReviewRowPresentation = when (item) {
    is OverviewReviewItem.Blocking -> {
        val entry = item.entry
        val (wholeTitle, isMono) = resolveInboxRowTitle(entry, snapshot)
        val (kindLabel, kindTone) = resolveInboxRowKind(entry)
        val sessionAnswers = entry.sessionId?.let { answersByHost[entry.host.id]?.get(it) } ?: SessionAnswers()
        val failure = entry.request?.let { sessionAnswers.failure(it) }
        val projectPath = entry.needItem.folder
        OverviewReviewRowPresentation(
            key = item.key,
            title = wholeTitle,
            isTitleMono = isMono,
            kindLabel = kindLabel,
            kindTone = kindTone,
            sourceLabel = entry.needItem.name(allHostStates),
            projectLabel = projectPath?.takeIf { it.isNotBlank() }?.let { entry.hostState.projectName(it) },
            hostName = entry.hostState.name,
            hostPlatform = entry.hostState.platform,
            showHost = showHost,
            timestampMs = item.timestampMs,
            unread = false,
            deferred = item.deferred,
            batchEligible = isInboxEntryBatchEligible(entry),
            failureMessage = failure,
            wholeTitle = wholeTitle,
        )
    }
    is OverviewReviewItem.BotWorktreeDelivery -> {
        val req = item.request
        val projName = req.projectName.ifBlank { item.hostState.projectName(req.projectPath) }
        val stuck = req.delivery?.stuck != null
        val title = req.delivery?.summary?.takeIf { it.isNotBlank() }
            ?: if (stuck) {
                YuyuStrings.tf("%@ delivery stopped short", projName)
            } else {
                YuyuStrings.tf("%@ worktree ready to deliver", projName)
            }
        OverviewReviewRowPresentation(
            key = item.key,
            title = title,
            isTitleMono = false,
            kindLabel = YuyuStrings.t("Bot delivery"),
            kindTone = if (stuck) InboxKindTone.Risky else InboxKindTone.Info,
            sourceLabel = item.bot?.name ?: YuyuStrings.t("Bot"),
            projectLabel = projName,
            hostName = item.hostState.name,
            hostPlatform = item.hostState.platform,
            showHost = showHost,
            timestampMs = item.timestampMs,
            unread = false,
            deferred = false,
            batchEligible = false,
            failureMessage = null,
        )
    }
    is OverviewReviewItem.InboxMessage -> {
        val msg = item.item
        val source = resolveInboxMessageSourceName(
            msg = msg,
            hostState = item.hostState,
            allHostStates = allHostStates,
            snapshot = snapshot,
            botHomeSnapshots = botHomeSnapshots,
        )
        val (kindLabel, kindTone) = when (msg.kind) {
            AgentInboxKind.HAND_OFF -> YuyuStrings.t("Your turn (overview)") to InboxKindTone.Info
            AgentInboxKind.DEFAULT_CHOSEN -> YuyuStrings.t("Picked a default") to InboxKindTone.Info
            AgentInboxKind.REPORT -> YuyuStrings.t("Report (overview)") to InboxKindTone.Normal
            AgentInboxKind.FAILED -> YuyuStrings.t("Failed (overview)") to InboxKindTone.Destructive
        }
        OverviewReviewRowPresentation(
            key = item.key,
            title = msg.title,
            isTitleMono = false,
            kindLabel = kindLabel,
            kindTone = kindTone,
            sourceLabel = source,
            projectLabel = msg.projectPath?.takeIf { it.isNotBlank() }?.let { item.hostState.projectName(it) },
            hostName = item.hostState.name,
            hostPlatform = item.hostState.platform,
            showHost = showHost,
            timestampMs = item.timestampMs,
            unread = msg.unread,
            deferred = item.deferred,
            batchEligible = false,
            failureMessage = null,
        )
    }
}

/** All of what a permission's page shows as asked for: the input as sent, else the file or page it names. */
internal fun permissionDetail(tool: ToolEntry): String? =
    tool.rawInput?.trim()?.takeIf { it.isNotEmpty() } ?: buildPermissionRequestPresentation(tool).targetText

internal fun resolveInboxRowTitle(
    entry: WaitingRequestEntry,
    snapshot: RequestStore.Snapshot,
): Pair<String, Boolean> {
    return when (val req = entry.request) {
        is ThreadRequest.Permission -> {
            buildPermissionRequestPresentation(req).line to (req.tool.toolKind == ToolEntry.Kind.EXECUTE)
        }
        is ThreadRequest.Questions -> {
            val text = req.questions.firstOrNull()?.question?.trim()?.takeIf { it.isNotEmpty() }
                ?: req.tool.question?.trim()?.takeIf { it.isNotEmpty() }
                ?: requestHeadline(req, entry.hostState.name)
            text to false
        }
        is ThreadRequest.PlanApproval -> {
            val title = extractPlanTitle(req.plan.markdown)
                ?: requestHeadline(req, entry.hostState.name)
            title to false
        }
        is ThreadRequest.Decision -> {
            req.entry.title.ifBlank { requestHeadline(req, entry.hostState.name) } to false
        }
        is ThreadRequest.FileAccess -> {
            requestHeadline(req, entry.hostState.name) to false
        }
        else -> waitingEntrySummaryLine(entry, snapshot) to false
    }
}

internal fun resolveInboxRowKind(entry: WaitingRequestEntry): Pair<String, InboxKindTone> {
    if (entry.suggestion != null) {
        return YuyuStrings.t("Workflow") to InboxKindTone.Normal
    }
    return when (val req = entry.request) {
        is ThreadRequest.Permission -> {
            when (resolvePermissionRisk(req.permission, req.tool.toolKind)) {
                PermissionRisk.DESTRUCTIVE ->
                    "${YuyuStrings.t("Permission (inbox)")} · ${YuyuStrings.t("Destructive")}" to InboxKindTone.Destructive
                PermissionRisk.RISKY ->
                    "${YuyuStrings.t("Permission (inbox)")} · ${YuyuStrings.t("Risky")}" to InboxKindTone.Risky
                PermissionRisk.SAFE ->
                    YuyuStrings.t("Permission (inbox)") to InboxKindTone.Normal
            }
        }
        is ThreadRequest.Questions -> YuyuStrings.t("Question (inbox)") to InboxKindTone.Normal
        is ThreadRequest.Decision -> YuyuStrings.t("Decision") to InboxKindTone.Normal
        is ThreadRequest.FileAccess -> YuyuStrings.t("File access") to InboxKindTone.Normal
        is ThreadRequest.PlanApproval -> YuyuStrings.t("Confirm plan") to InboxKindTone.Normal
        is ThreadRequest.WorkflowProposal -> YuyuStrings.t("Workflow") to InboxKindTone.Normal
        is ThreadRequest.BotDelivery -> YuyuStrings.t("Bot delivery") to InboxKindTone.Info
        is ThreadRequest.BotWorkRequest -> {
            val risk = req.entry.permission?.let { resolvePermissionRisk(it, req.entry.toolKind) }
            if (risk == PermissionRisk.DESTRUCTIVE) {
                "${YuyuStrings.t("Permission (inbox)")} · ${YuyuStrings.t("Destructive")}" to InboxKindTone.Destructive
            } else {
                YuyuStrings.t("Permission (inbox)") to InboxKindTone.Normal
            }
        }
        null -> when (entry.needItem.kind) {
            is NeedItem.Kind.Task -> YuyuStrings.t("Task") to InboxKindTone.Normal
            is NeedItem.Kind.BotMain -> YuyuStrings.t("Bot") to InboxKindTone.Normal
            else -> YuyuStrings.t("Request") to InboxKindTone.Normal
        }
        else -> YuyuStrings.t("Request") to InboxKindTone.Normal
    }
}

// ============================================================================
// Work across sessions, tasks, Bots and routines
// ============================================================================

internal enum class OverviewLiveJobKind {
    Workflow,
    Bot,
    Session,
    Routine,
}

internal enum class OverviewLiveJobState {
    NeedsYou,
    Running,
    /** Replied, while background tasks go on. */
    Background,
    Paused,
    Queued,
}

internal data class OverviewLiveJob(
    val id: String,
    val kind: OverviewLiveJobKind,
    val host: HostModel,
    val hostState: HostUiState,
    val botHost: HostModel? = null,
    val botHostState: HostUiState? = null,
    val targetId: String,
    val sessionId: String?,
    val runId: String?,
    val botId: String?,
    val agentId: String?,
    val taskId: String?,
    val projectPath: String,
    val projectLabel: String,
    val title: String,
    val stepBadge: String,
    val statusLine: String,
    val startedAtMs: Long,
    val state: OverviewLiveJobState,
    val canStop: Boolean,
    val canResume: Boolean,
    val taskBranch: String? = null,
    val activeStepName: String? = null,
)

/** The jobs at work now, without the ones that wait for an answer, wait on background tasks, are queued, or are paused. */
internal fun runningLiveJobs(jobs: List<OverviewLiveJob>): List<OverviewLiveJob> =
    jobs.filter { it.state == OverviewLiveJobState.Running }

/** Collects active jobs across the selected computers, including remote Bot sessions. */
internal fun buildOverviewLiveJobs(
    scopedHosts: List<Pair<HostModel, HostUiState>>,
    routinesByHost: Map<String, List<Routine>>,
    allHosts: List<Pair<HostModel, HostUiState>> = scopedHosts,
    hostFilter: String? = null,
): List<OverviewLiveJob> {
    val out = mutableListOf<OverviewLiveJob>()
    val seenSessions = HashSet<String>()
    val hostById = HashMap<String, Pair<HostModel, HostUiState>>(allHosts.size + scopedHosts.size)
    for (pair in allHosts) hostById[pair.first.id] = pair
    for (pair in scopedHosts) hostById[pair.first.id] = pair
    val hostStatesById = hostById.mapValues { (_, pair) -> pair.second }
    var homeHostSnapshots: List<BotHomeHostSnapshot>? = null
    val scopedHostIds = scopedHosts.mapTo(HashSet()) { it.first.id }
    val requestSources = if (allHosts.isNotEmpty()) allHosts else scopedHosts

    // 1. Active Bot dispatches across all hosts, scoped and deduplicated by target host.
    for ((homeHost, homeState) in requestSources) {
        for (req in homeState.botRequests) {
            if (req.archivedAt != null) continue
            val isLive = req.status == BotRequestStatus.Running ||
                req.status == BotRequestStatus.Queued ||
                req.status == BotRequestStatus.Received
            if (!isLive) continue
            val targetHostId = req.targetHostId?.takeIf { it.isNotBlank() } ?: homeHost.id
            if (hostFilter != null) {
                if (targetHostId != hostFilter) continue
            } else if (targetHostId !in scopedHostIds) {
                continue
            }
            val targetPair = hostById[targetHostId]
            val runHost = targetPair?.first ?: homeHost
            val runState = targetPair?.second ?: homeState
            val pairedHome = homeHost.isPairedBotHomeHost && homeState.isPairedBotHomeHost
            val bot = if (pairedHome) homeState.bot(req.botId) else null
            val sid = req.sessionId?.takeIf { it.isNotBlank() }
            if (sid != null && !seenSessions.add("$targetHostId/$sid")) continue
            val targetSession = sid?.let { runState.session(it) }
            val waiting = targetSession != null && (
                targetSession.permissionCount > 0 ||
                    targetSession.attention == SessionAttention.PERMISSION ||
                    targetSession.status == SessionStatus.AWAITING_PERMISSION
                )
            val jobState = when {
                waiting -> OverviewLiveJobState.NeedsYou
                req.status == BotRequestStatus.Queued -> OverviewLiveJobState.Queued
                else -> OverviewLiveJobState.Running
            }
            val statusLine = when (jobState) {
                OverviewLiveJobState.NeedsYou -> YuyuStrings.t("Needs you")
                OverviewLiveJobState.Queued -> YuyuStrings.t("Queued")
                else -> YuyuStrings.t("Working")
            }
            out.add(
                OverviewLiveJob(
                    id = "botreq:${homeHost.id}/${req.id}",
                    kind = OverviewLiveJobKind.Bot,
                    host = runHost,
                    hostState = runState,
                    botHost = if (pairedHome) homeHost else null,
                    botHostState = if (pairedHome) homeState else null,
                    targetId = req.id,
                    sessionId = sid,
                    runId = null,
                    botId = req.botId,
                    agentId = req.agentId,
                    taskId = null,
                    projectPath = req.projectPath,
                    projectLabel = req.projectName.ifBlank { runState.projectName(req.projectPath) },
                    title = req.title.ifBlank { bot?.name ?: YuyuStrings.t("Bot") },
                    stepBadge = bot?.name ?: YuyuStrings.t("Bot"),
                    statusLine = statusLine,
                    startedAtMs = homeState.phoneTime(req.startedAt ?: req.updatedAt).toLong(),
                    state = jobState,
                    canStop = sid != null && jobState == OverviewLiveJobState.Running,
                    canResume = false,
                ),
            )
        }
    }

    for ((host, state) in scopedHosts) {

        // 2. Running workflow tasks
        for (task in state.tasks) {
            if (task.archivedAt != null || task.status != TaskStatus.RUNNING) continue
            val done = task.steps.count { it.state == StepState.DONE }
            val total = task.steps.size
            val front = task.steps.firstOrNull {
                it.heldByUser == null && (it.state == StepState.NEEDS_YOU || it.state == StepState.ERROR)
            } ?: task.steps.firstOrNull {
                it.state == StepState.RUNNING
            } ?: task.steps.firstOrNull { it.state != StepState.DONE }
            for (s in task.steps) {
                s.sessionId?.let { seenSessions.add("${host.id}/$it") }
            }
            val unheldError = task.error && !(task.heldStep != null && task.steps.none { it.state == StepState.ERROR && it.heldByUser == null })
            val unheldNeedsYou = task.needsYou && !(task.heldStep != null && task.steps.none { it.state == StepState.NEEDS_YOU && it.heldByUser == null })
            val jobState = when {
                unheldNeedsYou -> OverviewLiveJobState.NeedsYou
                unheldError -> OverviewLiveJobState.Paused
                task.heldStep != null && task.steps.none { it.state == StepState.RUNNING && it.heldByUser == null } -> OverviewLiveJobState.Paused
                else -> OverviewLiveJobState.Running
            }
            val stepProgress = if (total > 0) "$done/$total" else null
            val activeStepName = com.anzhiyu.yuyucode.kit.model.resolveActiveWorkflowStepName(task)
            out.add(
                OverviewLiveJob(
                    id = "task:${host.id}/${task.id}",
                    kind = OverviewLiveJobKind.Workflow,
                    host = host,
                    hostState = state,
                    targetId = task.id,
                    sessionId = front?.sessionId,
                    runId = null,
                    botId = null,
                    agentId = front?.agentId,
                    taskId = task.id,
                    projectPath = task.projectPath,
                    projectLabel = state.projectName(task.projectPath),
                    title = task.title.ifBlank { task.workflowName },
                    stepBadge = if (stepProgress != null) {
                        "${YuyuStrings.t("Workflow")} · $stepProgress"
                    } else {
                        YuyuStrings.t("Workflow")
                    },
                    statusLine = front?.name?.takeIf { it.isNotBlank() } ?: when (jobState) {
                        OverviewLiveJobState.NeedsYou -> YuyuStrings.t("Needs you")
                        OverviewLiveJobState.Paused -> YuyuStrings.t("Paused")
                        OverviewLiveJobState.Queued -> YuyuStrings.t("Queued")
                        OverviewLiveJobState.Running, OverviewLiveJobState.Background -> YuyuStrings.t("Working")
                    },
                    startedAtMs = state.phoneTime(task.createdAt.takeIf { it > 0.0 } ?: task.updatedAt).toLong(),
                    state = jobState,
                    canStop = jobState == OverviewLiveJobState.Running,
                    canResume = false,
                    taskBranch = task.branch?.takeIf { it.isNotBlank() },
                    activeStepName = activeStepName,
                ),
            )
        }

        // 3. Active sessions (waiting, running, starting, interrupted)
        for (summary in state.sessions) {
            if (summary.prepared != null || state.isSessionArchived(summary.id)) continue
            if (summary.origin == com.anzhiyu.yuyucode.kit.model.SessionOrigin.SUBAGENT) continue
            val composite = "${host.id}/${summary.id}"
            if (composite in seenSessions) continue
            val waiting = summary.permissionCount > 0 || summary.status == SessionStatus.AWAITING_PERMISSION
            val running = summary.work == SessionWork.Running
            val background = !waiting && summary.waitsForTasks
            val paused = !waiting && !running && !background && summary.isInterrupted
            if (!waiting && !running && !background && !paused) continue
            seenSessions.add(composite)
            val isBot = summary.isBotMain || summary.isBotWork
            val resolvedBotHomeId = summary.bot?.let { ref ->
                resolveBotHomeHost(host.id, ref) {
                    homeHostSnapshots ?: buildBotHomeHostSnapshots(hostStatesById).also { homeHostSnapshots = it }
                }
            }
            val homePair = resolvedBotHomeId?.let { id ->
                hostById[id]?.takeIf { (h, st) -> h.isPairedBotHomeHost && st.isPairedBotHomeHost }
            }
            val botHost = homePair?.first
            val botHostState = homePair?.second
            val bot = summary.bot?.botId?.let { botHostState?.bot(it) }
            val jobState = when {
                waiting -> OverviewLiveJobState.NeedsYou
                running -> OverviewLiveJobState.Running
                background -> OverviewLiveJobState.Background
                else -> OverviewLiveJobState.Paused
            }
            out.add(
                OverviewLiveJob(
                    id = "session:$composite",
                    kind = if (isBot) OverviewLiveJobKind.Bot else OverviewLiveJobKind.Session,
                    host = host,
                    hostState = state,
                    botHost = botHost,
                    botHostState = botHostState,
                    targetId = summary.id,
                    sessionId = summary.id,
                    runId = null,
                    botId = summary.bot?.botId,
                    agentId = summary.agentId,
                    taskId = summary.task?.taskId,
                    projectPath = summary.projectPath,
                    projectLabel = if (summary.scratch) YuyuStrings.t("No project") else state.projectName(summary.projectPath),
                    title = (bot?.name ?: summary.bot?.botName)?.let { bName ->
                        val base = summary.displayTitle
                        if (base.startsWith(bName)) base else "$bName · $base"
                    } ?: summary.displayTitle,
                    stepBadge = if (isBot) YuyuStrings.t("Bot") else YuyuStrings.t("Session"),
                    statusLine = when (jobState) {
                        OverviewLiveJobState.NeedsYou -> YuyuStrings.t("Needs you")
                        OverviewLiveJobState.Paused -> YuyuStrings.t("Paused")
                        OverviewLiveJobState.Queued -> YuyuStrings.t("Queued")
                        OverviewLiveJobState.Background -> BackgroundWords.of(summary).orEmpty()
                        OverviewLiveJobState.Running -> summary.plan?.current?.text?.takeIf { it.isNotBlank() }
                            ?: YuyuStrings.t("Working")
                    },
                    startedAtMs = state.phoneTime(summary.turnStartedAt ?: summary.updatedAt).toLong(),
                    state = jobState,
                    canStop = summary.status.isRunning,
                    canResume = paused,
                ),
            )
        }

        // 4. Running routines not already represented by their session
        for (routine in routinesByHost[host.id].orEmpty()) {
            val run = routine.activeRun ?: continue
            if (!run.status.isActive) continue
            val sid = run.sessionId
            if (sid != null && "${host.id}/$sid" in seenSessions) continue
            val routineState = when (run.status) {
                com.anzhiyu.yuyucode.kit.model.RunStatus.Waiting -> OverviewLiveJobState.NeedsYou
                com.anzhiyu.yuyucode.kit.model.RunStatus.Queued -> OverviewLiveJobState.Queued
                else -> OverviewLiveJobState.Running
            }
            out.add(
                OverviewLiveJob(
                    id = "routine:${host.id}/${routine.id}:${run.id}",
                    kind = OverviewLiveJobKind.Routine,
                    host = host,
                    hostState = state,
                    botHost = if (routine.botId != null && host.isPairedBotHomeHost && state.isPairedBotHomeHost) host else null,
                    botHostState = if (routine.botId != null && host.isPairedBotHomeHost && state.isPairedBotHomeHost) state else null,
                    targetId = routine.id,
                    sessionId = sid,
                    runId = run.id,
                    botId = routine.botId,
                    agentId = routine.agentId,
                    taskId = null,
                    projectPath = routine.projectPath.orEmpty(),
                    projectLabel = routine.projectPath?.takeIf { it.isNotBlank() }?.let { state.projectName(it) }
                        ?: YuyuStrings.t("No project"),
                    title = routine.name.ifBlank { YuyuStrings.t("Routine") },
                    stepBadge = YuyuStrings.t("Routine"),
                    statusLine = when (routineState) {
                        OverviewLiveJobState.NeedsYou -> YuyuStrings.t("Needs you")
                        OverviewLiveJobState.Queued -> YuyuStrings.t("Queued")
                        OverviewLiveJobState.Paused -> YuyuStrings.t("Paused")
                        OverviewLiveJobState.Running, OverviewLiveJobState.Background -> YuyuStrings.t("Working")
                    },
                    startedAtMs = state.phoneTime(run.startedAt ?: routine.updatedAt).toLong(),
                    state = routineState,
                    canStop = true,
                    canResume = false,
                ),
            )
        }
    }

    val stateRank: (OverviewLiveJobState) -> Int = {
        when (it) {
            OverviewLiveJobState.NeedsYou -> 0
            OverviewLiveJobState.Running -> 1
            OverviewLiveJobState.Background -> 2
            OverviewLiveJobState.Queued -> 3
            OverviewLiveJobState.Paused -> 4
        }
    }
    return out.sortedWith(
        compareBy<OverviewLiveJob> { stateRank(it.state) }
            .thenByDescending { it.startedAtMs }
            .thenBy { it.id },
    )
}

// ============================================================================
// Context Preview Sheet pure extraction (Diff files + Recent thread messages)
// ============================================================================

internal enum class OverviewContextTab {
    Diff,
    Artifact,
    Thread,
}

internal data class OverviewDeliveryHost(
    val hostId: String,
    val host: HostModel?,
    val hostState: HostUiState?,
)

internal sealed interface OverviewSourceAction {
    data class Navigate(val route: AppRoute) : OverviewSourceAction
    data object UnpairedTarget : OverviewSourceAction
    data object None : OverviewSourceAction
}

internal fun resolveDeliverySessionHost(
    item: OverviewReviewItem.BotWorktreeDelivery,
    allHostStates: Map<String, HostUiState>,
    hostById: (String) -> HostModel?,
): OverviewDeliveryHost {
    val rawTargetId = item.request.targetHostId?.trim()?.takeIf { it.isNotEmpty() }
    if (rawTargetId == null || rawTargetId == item.host.id) {
        return OverviewDeliveryHost(item.host.id, item.host, item.hostState)
    }
    val targetHost = hostById(rawTargetId)
    val targetState = targetHost?.let { allHostStates[it.id] ?: it.state.value }
    return OverviewDeliveryHost(rawTargetId, targetHost, targetState)
}

internal fun resolveDeliverySourceAction(
    item: OverviewReviewItem.BotWorktreeDelivery,
    allHostStates: Map<String, HostUiState>,
    hostById: (String) -> HostModel?,
): Pair<String, OverviewSourceAction> {
    val req = item.request
    val sid = req.sessionId?.takeIf { it.isNotBlank() }
    if (sid != null) {
        val target = resolveDeliverySessionHost(item, allHostStates, hostById)
        val action = if (target.host != null) {
            OverviewSourceAction.Navigate(AppRoute.Session(SessionRef(target.host.id, sid)))
        } else {
            OverviewSourceAction.UnpairedTarget
        }
        return YuyuStrings.t("Open session") to action
    }
    return YuyuStrings.t("Open Bot") to OverviewSourceAction.Navigate(AppRoute.BotPage(item.host.id, req.botId))
}

internal fun resolveInboxMessageSourceAction(
    item: OverviewReviewItem.InboxMessage,
    conversationRoute: (HostModel, SessionSummary) -> AppRoute,
): Pair<String, OverviewSourceAction>? {
    val msg = item.item
    val msgTaskId = msg.taskId?.takeIf { it.isNotBlank() }
    if (msgTaskId != null) {
        return YuyuStrings.t("Open task") to OverviewSourceAction.Navigate(AppRoute.Task(TaskRef(item.host.id, msgTaskId)))
    }
    if (msg.sessionId.isNotBlank()) {
        val session = item.hostState.session(msg.sessionId)
        val route = if (session != null) {
            conversationRoute(item.host, session)
        } else {
            AppRoute.Session(SessionRef(item.host.id, msg.sessionId))
        }
        val label = if (route is AppRoute.BotChat) YuyuStrings.t("Open Bot") else YuyuStrings.t("Open session")
        return label to OverviewSourceAction.Navigate(route)
    }
    val msgBotId = msg.botId?.takeIf { it.isNotBlank() }
    if (msgBotId != null && item.hostState.bot(msgBotId) != null) {
        return YuyuStrings.t("Open Bot") to OverviewSourceAction.Navigate(AppRoute.BotPage(item.host.id, msgBotId))
    }
    return null
}

internal data class OverviewContextSubject(
    val host: HostModel,
    val hostState: HostUiState,
    val sessionId: String?,
    val taskId: String?,
    val projectPath: String,
    val extraArtifacts: List<AgentInboxArtifact> = emptyList(),
    val delivery: BotDelivery? = null,
    val focusEntryId: String? = null,
)

internal data class OverviewParsedDiffLine(
    val kind: DiffLine.Kind,
    val text: String,
)

internal data class OverviewParsedDiffFile(
    val path: String,
    val displayPath: String,
    val added: Int,
    val removed: Int,
    val lines: List<OverviewParsedDiffLine>,
)

internal data class OverviewRecentMessage(
    val id: String,
    val isUser: Boolean,
    val text: String,
    val atMs: Long?,
)

private const val MAX_CONTEXT_DIFF_FILES = 12
private const val MAX_CONTEXT_DIFF_LINES_PER_FILE = 40
private const val MAX_CONTEXT_THREAD_MESSAGES = 10

internal fun relativeDisplayPath(path: String, projectPath: String): String {
    if (projectPath.isBlank()) return path
    val normalizedProject = projectPath.trimEnd('/', '\\')
    return when {
        path.startsWith("$normalizedProject/") -> path.removePrefix("$normalizedProject/")
        path.startsWith("$normalizedProject\\") -> path.removePrefix("$normalizedProject\\")
        else -> path
    }
}

/** Extracts diff files from a loaded [ThreadState] (focus entry first, then newest tool entries). */
internal fun extractOverviewDiffFiles(
    state: ThreadState?,
    projectPath: String,
    focusEntryId: String? = null,
): List<OverviewParsedDiffFile> {
    if (state == null) return emptyList()
    val byPath = LinkedHashMap<String, OverviewParsedDiffFile>()

    fun inspectEntry(entry: ThreadEntry) {
        if (entry !is ThreadEntry.Tool) return
        val tool = entry.entry
        for (content in tool.content) {
            if (content !is ToolContent.Diff) continue
            val lineDiff = content.computeLineDiff(context = 2)
            val parsedLines = lineDiff.lines
                .take(MAX_CONTEXT_DIFF_LINES_PER_FILE)
                .map { dl ->
                    val prefix = when (dl.kind) {
                        DiffLine.Kind.ADDED -> "+"
                        DiffLine.Kind.REMOVED -> "-"
                        DiffLine.Kind.CONTEXT -> " "
                    }
                    OverviewParsedDiffLine(kind = dl.kind, text = "$prefix${dl.text}")
                }
            val display = relativeDisplayPath(content.path, projectPath)
            val existing = byPath[content.path]
            if (existing != null) {
                val mergedLines = if (existing.lines.size < MAX_CONTEXT_DIFF_LINES_PER_FILE) {
                    existing.lines + parsedLines.take(MAX_CONTEXT_DIFF_LINES_PER_FILE - existing.lines.size)
                } else {
                    existing.lines
                }
                byPath[content.path] = existing.copy(
                    added = existing.added + lineDiff.insertions,
                    removed = existing.removed + lineDiff.deletions,
                    lines = mergedLines,
                )
            } else {
                byPath[content.path] = OverviewParsedDiffFile(
                    path = content.path,
                    displayPath = display,
                    added = lineDiff.insertions,
                    removed = lineDiff.deletions,
                    lines = parsedLines,
                )
            }
        }
        if (tool.toolKind == ToolEntry.Kind.EDIT || tool.toolKind == ToolEntry.Kind.DELETE) {
            for (loc in tool.locations) {
                if (byPath.containsKey(loc.path)) continue
                byPath[loc.path] = OverviewParsedDiffFile(
                    path = loc.path,
                    displayPath = relativeDisplayPath(loc.path, projectPath),
                    added = 0,
                    removed = 0,
                    lines = emptyList(),
                )
            }
        }
    }

    val entries = state.entries
    if (!focusEntryId.isNullOrBlank()) {
        entries.firstOrNull { it.id == focusEntryId }?.let(::inspectEntry)
    }
    for (i in entries.lastIndex downTo 0) {
        if (byPath.size >= MAX_CONTEXT_DIFF_FILES) break
        val entry = entries[i]
        if (entry.id == focusEntryId) continue
        inspectEntry(entry)
    }
    return byPath.values.take(MAX_CONTEXT_DIFF_FILES)
}

/** Extracts the last user & agent text messages from a [ThreadState] for the Context sheet. */
internal fun extractOverviewRecentMessages(state: ThreadState?): List<OverviewRecentMessage> {
    if (state == null) return emptyList()
    val out = mutableListOf<OverviewRecentMessage>()
    val entries = state.entries
    for (i in entries.lastIndex downTo 0) {
        if (out.size >= MAX_CONTEXT_THREAD_MESSAGES) break
        when (val entry = entries[i]) {
            is ThreadEntry.Agent -> {
                val text = entry.entry.markdown.visibleReplyMarkdown().trim()
                if (text.isNotEmpty()) {
                    out.add(
                        OverviewRecentMessage(
                            id = entry.id,
                            isUser = false,
                            text = text.take(420),
                            atMs = entry.entry.at?.toLong(),
                        ),
                    )
                }
            }
            is ThreadEntry.User -> {
                if (entry.entry.approval == true || entry.entry.kettu == true) continue
                val text = entry.entry.content.mapNotNull { part ->
                    when (part) {
                        is UserContent.Text -> part.text
                        is UserContent.Command -> part.text
                        is UserContent.Ref -> null
                    }
                }.joinToString("\n").trim()
                if (text.isNotEmpty()) {
                    out.add(
                        OverviewRecentMessage(
                            id = entry.id,
                            isUser = true,
                            text = text.take(320),
                            atMs = entry.entry.at?.toLong(),
                        ),
                    )
                }
            }
            else -> Unit
        }
    }
    return out.reversed()
}
