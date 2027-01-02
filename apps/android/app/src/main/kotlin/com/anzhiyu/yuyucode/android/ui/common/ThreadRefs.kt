package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.resolveBotHomeHostId
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.kit.model.ThreadRefHost
import com.anzhiyu.yuyucode.kit.model.ThreadRefMark
import com.anzhiyu.yuyucode.kit.model.ThreadRefRecord
import com.anzhiyu.yuyucode.kit.model.ThreadRefTarget
import com.anzhiyu.yuyucode.kit.model.findThreadRef
import com.anzhiyu.yuyucode.kit.model.mark
import com.anzhiyu.yuyucode.kit.model.parseInlineThreadRef
import com.anzhiyu.yuyucode.kit.model.parseThreadRefLink

/** What a reference says in words; a change of it lays its text out again. */
internal data class ThreadRefText(
    val title: String,
    /** The computer it is on, when that is another than the thread's. */
    val hostName: String?,
    /** Archived, or on a computer that is offline. */
    val dim: Boolean,
)

internal data class ThreadRefView(val text: ThreadRefText, val mark: ThreadRefMark)

/** A computer as references see it. */
internal data class ThreadRefComputer(
    val records: ThreadRefHost,
    val name: String,
    val online: Boolean,
    val paired: Boolean = true,
)

/** A long-pressed reference, and the scope it opens from. */
internal data class ThreadRefDetails(val refs: ThreadRefs, val target: ThreadRefTarget)

/**
 * Finds and opens the sessions and Bot requests a thread names. Everything comes from the lists the
 * app already holds and opens only a record found there, since the links are an agent's words.
 */
@Stable
internal class ThreadRefs(
    private val app: AppModel,
    val threadHostId: String,
    private val computers: State<List<ThreadRefComputer>>,
    private val navigate: State<(AppRoute) -> Unit>,
    val details: MutableState<ThreadRefDetails?>,
    private val beforeOpen: () -> Unit = {},
) {
    /** The same references, for a sheet over the thread that has to close before one opens. */
    fun opening(beforeOpen: () -> Unit): ThreadRefs =
        ThreadRefs(app, threadHostId, computers, navigate, details, beforeOpen)

    fun find(target: ThreadRefTarget): ThreadRefRecord? =
        findThreadRef(target, computers.value.map { it.records }, threadHostId)

    fun computer(hostId: String?): ThreadRefComputer? =
        computers.value.firstOrNull { it.records.hostId == hostId }

    fun views(targets: Collection<ThreadRefTarget>): Map<ThreadRefTarget, ThreadRefView> {
        if (targets.isEmpty()) return emptyMap()
        val out = LinkedHashMap<ThreadRefTarget, ThreadRefView>()
        for (target in targets) {
            if (target !in out) find(target)?.let { out[target] = view(it) }
        }
        return out
    }

    private fun view(record: ThreadRefRecord) = ThreadRefView(
        text = ThreadRefText(
            title = title(record),
            hostName = if (record.hostId == threadHostId) null else hostName(record),
            dim = isArchived(record) || !isOnline(record),
        ),
        mark = record.mark,
    )

    fun title(record: ThreadRefRecord): String =
        record.session?.displayTitle
            ?: record.request?.title?.takeIf { it.isNotBlank() }
            ?: YuyuStrings.t("Untitled session")

    fun hostName(record: ThreadRefRecord): String? =
        computer(record.hostId)?.name ?: record.request?.targetHostName?.takeIf { it.isNotBlank() }

    fun isOnline(record: ThreadRefRecord): Boolean = computer(record.hostId)?.online == true

    fun isArchived(record: ThreadRefRecord): Boolean {
        val session = record.session
        return if (session != null) session.archivedAt != null else record.request?.archivedAt != null
    }

    /** Opens the session, or the job in its Bot's tasks while it has none this app lists. */
    fun open(target: ThreadRefTarget) {
        val route = find(target)?.let(::routeTo)
        if (route == null) {
            val pairedHostIds = computers.value.filter { it.paired }.mapTo(HashSet()) { it.records.hostId }
            val offlineHostIds = computers.value.filter { it.paired && !it.online }.mapTo(HashSet()) { it.records.hostId }
            beforeOpen()
            app.showToast(threadRefMissingMessage(target, pairedHostIds, offlineHostIds))
            return
        }
        beforeOpen()
        navigate.value(route)
    }

    private fun routeTo(record: ThreadRefRecord): AppRoute? {
        val session = record.session
        val bot = session?.bot
        val hostStatesById = if (session != null && bot != null && session.isBotMain && !bot.homeHostId.isNullOrBlank()) {
            buildMap {
                for (host in app.state.value.hosts) {
                    if (host.isPairedBotHomeHost) put(host.id, host.state.value)
                }
            }
        } else {
            val singleHostId = record.requestHostId ?: record.hostId
            app.pairedBotHomeHostById(singleHostId)?.let { mapOf(it.id to it.state.value) } ?: emptyMap()
        }
        return resolveThreadRefRoute(record, hostStatesById)
    }
}

/** The references of the thread on screen; null where text belongs to no thread. */
internal val LocalThreadRefs = staticCompositionLocalOf<ThreadRefs?> { null }

/** Lets the text in [content], a thread on [host], show sessions and requests as references. */
@Composable
internal fun ProvideThreadRefs(
    app: AppModel,
    host: HostModel,
    onNavigate: (AppRoute) -> Unit,
    beforeOpen: () -> Unit = {},
    content: @Composable () -> Unit,
) {
    val paired by app.state.collectSliceAsState { it.hosts }
    val hosts = remember(paired, host) { if (paired.any { it.id == host.id }) paired else paired + host }
    val computers = rememberUpdatedState(
        collectKeyedHostStates(hosts).map { (model, state) ->
            key(model.id) {
                val records = remember(state.sessions, state.botRequests) {
                    ThreadRefHost(model.id, state.sessions, state.botRequests)
                }
                threadRefComputer(model, state, records)
            }
        },
    )
    val navigate = rememberUpdatedState(onNavigate)
    val latestBeforeOpen by rememberUpdatedState(beforeOpen)
    val refs = remember(app, host.id) {
        ThreadRefs(
            app = app,
            threadHostId = host.id,
            computers = computers,
            navigate = navigate,
            details = mutableStateOf(null),
            beforeOpen = { latestBeforeOpen() },
        )
    }
    CompositionLocalProvider(LocalThreadRefs provides refs, content = content)
    refs.details.value?.let { shown ->
        ThreadRefDetailsSheet(app = app, details = shown, onDismiss = { refs.details.value = null })
    }
}

internal fun threadRefComputer(
    model: HostModel,
    state: HostUiState,
    records: ThreadRefHost = ThreadRefHost(model.id, state.sessions, state.botRequests),
): ThreadRefComputer = ThreadRefComputer(
    records = records,
    name = state.name,
    online = state.effectiveLinkVisual() == HostLinkVisual.Online,
    paired = model.isPairedBotHomeHost && state.isPairedBotHomeHost,
)

/** The links and inline code of [nodes] that could name a session or request, in reading order. */
internal fun collectThreadRefTargets(nodes: List<InlineMdNode>): Map<InlineMdNode, ThreadRefTarget> {
    val out = LinkedHashMap<InlineMdNode, ThreadRefTarget>()
    fun visit(list: List<InlineMdNode>) {
        for (node in list) {
            when (node) {
                is InlineMdNode.Link -> parseThreadRefLink(node.url.trim())?.let { out[node] = it }
                is InlineMdNode.Code -> parseInlineThreadRef(node.code)?.let { out[node] = it }
                is InlineMdNode.Bold -> visit(node.children)
                is InlineMdNode.Italic -> visit(node.children)
                is InlineMdNode.Strike -> visit(node.children)
                is InlineMdNode.Text, is InlineMdNode.Math -> Unit
            }
        }
    }
    visit(nodes)
    return out
}

/**
 * Resolves the navigation route for a thread reference record. Cross-host `bot_main` sessions
 * resolve `bot.homeHostId` (which may be a paired device ID) through [resolveBotHomeHostId] and
 * only open `BotChat` when the owning computer is still paired; unrecognized or unpaired owners
 * fall back to opening the session on its own computer instead of another computer's same-ID Bot.
 */
internal fun resolveThreadRefRoute(
    record: ThreadRefRecord,
    hostStatesById: Map<String, HostUiState>,
): AppRoute? {
    val session = record.session
    val bot = session?.bot
    if (session != null && bot != null && session.isBotMain) {
        val homeId = resolveBotHomeHostId(
            sessionHostId = record.hostId,
            botRef = bot,
            hostStatesById = hostStatesById,
        )
        val homeState = hostStatesById[homeId]?.takeIf { it.isPairedBotHomeHost }
        val home = homeState?.bot(bot.botId)
        val chatId = home?.chatForSessionId(session.id)?.id ?: home?.defaultChat?.id
        if (homeState != null && chatId != null) return AppRoute.BotChat(homeId, bot.botId, chatId)
    }
    if (session != null) return AppRoute.Session(SessionRef(record.hostId, session.id))
    val request = record.request ?: return null
    val requestHostId = record.requestHostId ?: record.hostId
    if (hostStatesById[requestHostId]?.isPairedBotHomeHost != true) return null
    return AppRoute.BotTaskDetail(requestHostId, request.botId, request.id)
}

/**
 * Resolves the paired computer holding the Bot metadata for a thread reference record, or null
 * when the owning computer is unrecognized or unpaired (never falling back to the session's host).
 */
internal fun resolveThreadRefBotHomeHostId(
    record: ThreadRefRecord,
    hostStatesById: Map<String, HostUiState>,
): String? {
    val requestHostId = record.requestHostId
    if (requestHostId != null) {
        return requestHostId.takeIf { hostStatesById[it]?.isPairedBotHomeHost == true }
    }
    val bot = record.session?.bot ?: return null
    val resolved = resolveBotHomeHostId(
        sessionHostId = record.hostId,
        botRef = bot,
        hostStatesById = hostStatesById,
    )
    return resolved.takeIf { hostStatesById[it]?.isPairedBotHomeHost == true }
}

internal fun threadRefMissingMessage(
    target: ThreadRefTarget,
    pairedHostIds: Set<String>,
    offlineHostIds: Set<String> = emptySet(),
): String {
    val namedHost = target.hostId?.takeIf { it.isNotBlank() }
    return when {
        namedHost != null && namedHost !in pairedHostIds ->
            YuyuStrings.t("Target computer is not paired on this device.")
        namedHost != null && namedHost in offlineHostIds ->
            YuyuStrings.t("Computer is offline")
        else ->
            YuyuStrings.t("Not in this app’s list. It may be archived or deleted.")
    }
}
