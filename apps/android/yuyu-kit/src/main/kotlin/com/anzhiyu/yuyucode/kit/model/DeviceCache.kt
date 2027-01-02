package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

// ============================================================================
// 会话归档继承与默认/归档列表统一筛选规则（1:1 对照桌面端与 iOS HostModel）
// ============================================================================

/**
 * 判断指定会话是否已归档（自身带有 `archivedAt`，或沿 `parentId` 链向上的任一祖先已归档）。
 * 桌面端整树归档父会话时仅对父会话写入 `archivedAt`，子会话随父树一同隐藏，不会提升回默认列表。
 */
fun isSessionArchived(summariesById: Map<String, SessionSummary>, sessionId: String): Boolean =
    sessionArchivedAt(summariesById, sessionId) != null

/** When a session left the list, on its own or with a parent; null while it is in the list. */
fun sessionArchivedAt(summariesById: Map<String, SessionSummary>, sessionId: String): Double? =
    archivedRoot(summariesById, sessionId)?.archivedAt

/** The session that was archived itself and took this one along: this one, or a parent of it. */
fun archivedRoot(summariesById: Map<String, SessionSummary>, sessionId: String): SessionSummary? {
    val seen = hashSetOf<String>()
    var current = summariesById[sessionId]
    while (current != null && seen.add(current.id)) {
        if (current.archivedAt != null) return current
        current = current.parentId?.let { summariesById[it] }
    }
    return null
}

/**
 * 返回默认会话列表应展示的顶层未归档会话（排除自身或祖先已归档、预热会话、子会话以及 Routine/Task 会话）。
 */
fun filterVisibleSessions(summariesById: Map<String, SessionSummary>): List<SessionSummary> =
    summariesById.values.filter {
        it.prepared == null &&
            it.parentId == null &&
            (it.origin == SessionOrigin.USER || it.origin == SessionOrigin.SUBAGENT) &&
            !it.isHiddenFromNormalProjectList &&
            !isSessionArchived(summariesById, it.id)
    }

/**
 * 返回所有未归档的用户发起会话（包含未随父归档的子会话，排除预热会话、Subagent 与 Routine/Task）。
 */
fun filterActiveUserSessions(summariesById: Map<String, SessionSummary>): List<SessionSummary> =
    summariesById.values.filter {
        it.origin == SessionOrigin.USER &&
            !it.isHiddenFromNormalProjectList &&
            it.prepared == null &&
            !isSessionArchived(summariesById, it.id)
    }

/**
 * 返回归档页面应展示的会话（按 `archivedAt` 降序）：
 * 包含顶层归档会话，以及父会话未归档而单独归档的子会话；排除 Subagent、预热会话及随已归档父会话一并隐藏的子会话。
 */
fun filterArchivedSessions(summariesById: Map<String, SessionSummary>): List<SessionSummary> =
    summariesById.values
        .filter { summary ->
            summary.archivedAt != null &&
                summary.prepared == null &&
                summary.origin != SessionOrigin.SUBAGENT &&
                !summary.isBotMain &&
                !(summary.parentId?.let { isSessionArchived(summariesById, it) } == true)
        }
        .sortedByDescending { it.archivedAt ?: it.updatedAt }

// ============================================================================
// 主机内存态列表缓存与本地磁盘离线缓存（1:1 对照 HostCache.swift / DeviceCache.swift）
// ============================================================================

/** 单台主机在本地内存中的列表缓存（含离线会话乐观归档与步骤会话保留逻辑）。 */
class HostCache {
    private val _summaries = linkedMapOf<String, SessionSummary>()
    private val _tasks = linkedMapOf<String, TaskSummary>()
    private val _bots = linkedMapOf<String, BotView>()
    private val botChatsOrder = BotChatsOrder()
    private val _botRequests = linkedMapOf<String, BotRequest>()
    private var _botChannels: List<BotChannelView> = emptyList()
    private var _botPins: Map<String, BotPin> = emptyMap()
    private val _botMemoryProposals = linkedMapOf<String, List<BotMemoryProposal>>()
    private var _personalBotId: String? = null
    private var _botRoutingMode: BotRoutingMode = BotRoutingMode.AUTO
    private var _botOrder: List<String>? = null
    private var _supportsPersonalAgent: Boolean = false
    private val archiving = hashMapOf<String, ArchivingSession>()
    private val leaving = hashMapOf<String, LeavingSubSession>()
    private val pendingDeletes = hashMapOf<String, PendingSessionDelete>()
    private val pendingTaskDeletes = hashMapOf<String, PendingTaskDelete>()

    private data class ArchivingSession(
        val at: Double,
        val previousPin: PinSnapshot,
    )

    private data class LeavingSubSession(
        val at: Double,
        val parentId: String,
        var reported: String?,
    )

    private data class PendingSessionDelete(
        val at: Double,
        var holding: Boolean,
        var hostConfirmed: Boolean,
        val saved: MutableMap<String, SessionSummary>,
    )

    private data class PendingTaskDelete(
        val at: Double,
        var holding: Boolean,
        var hostConfirmed: Boolean,
        var task: TaskSummary,
        val steps: MutableMap<String, SessionSummary>,
    )

    val summaries: Map<String, SessionSummary> get() = _summaries.toMap()
    var projects: List<Project> = emptyList()
        private set
    /** The No project group's orders and the Pinned group's orders; null until a host sends them. */
    var noProject: NoProject? = null
        private set
    var agents: List<AgentStatus> = emptyList()
        private set
    var agentOptions: List<AgentOptions> = emptyList()
        private set
    val tasks: Map<String, TaskSummary> get() = _tasks.toMap()
    /** The host's Bots, dispatch requests, and installed plugin Bot channels. */
    val bots: Map<String, BotView> get() = _bots.toMap()
    /** Grows with every state a Bot's chats are taken from; to be read before asking for a list of Bots. */
    val botChatsTaken: Long get() = botChatsOrder.taken
    val botRequests: Map<String, BotRequest> get() = _botRequests.toMap()
    val botChannels: List<BotChannelView> get() = _botChannels
    val botPins: Map<String, BotPin> get() = _botPins
    val botMemoryProposals: Map<String, List<BotMemoryProposal>> get() = _botMemoryProposals.toMap()
    val personalBotId: String? get() = _personalBotId
    val botRoutingMode: BotRoutingMode get() = _botRoutingMode
    /** The user's order of the Bots by ID, empty until they set one; null on a host from before it kept one. */
    val botOrder: List<String>? get() = _botOrder
    val supportsPersonalAgent: Boolean get() = _supportsPersonalAgent
    /** 当前连接专属的预热会话。 */
    var prepared: SessionSummary? = null
        private set
    /** 是否至少从主机或离线缓存加载过一次列表。 */
    var loaded: Boolean = false
        private set

    /** 判断会话自身或其任一祖先是否已归档。 */
    fun isArchived(sessionId: String): Boolean = isSessionArchived(_summaries, sessionId)

    /** 默认顶层活跃会话列表。 */
    fun visibleSessions(): List<SessionSummary> = filterVisibleSessions(_summaries)

    /** 全部活跃的用户会话（含未随父归档的子会话）。 */
    fun activeUserSessions(): List<SessionSummary> = filterActiveUserSessions(_summaries)

    /** 归档会话页列表（按归档时间降序）。 */
    fun archivedSessions(): List<SessionSummary> = filterArchivedSessions(_summaries)

    /** 载入主机返回的最新会话、项目、Agent 及选项列表。 */
    fun load(
        sessions: List<SessionSummary>,
        projects: List<Project>,
        agents: List<AgentStatus>,
        agentOptions: List<AgentOptions>,
    ) {
        loadSessions(sessions)
        this.projects = projects
        this.agents = agents
        this.agentOptions = agentOptions
        loaded = true
    }

    /**
     * Replaces the listed sessions (keeping known workflow step sessions and held dust-deleting rows).
     * The [unread] ones are on the host too, only not readable here, so they stay as last known.
     */
    fun loadSessions(
        sessions: List<SessionSummary>,
        clearPrepared: Boolean = true,
        unread: List<String> = emptyList(),
    ) {
        val kept = _summaries.filter { (id, s) ->
            (s.origin == SessionOrigin.TASK || id in unread) && !isDeletingSession(id)
        }
        val next = linkedMapOf<String, SessionSummary>()
        for ((id, session) in kept) next[id] = session
        for (session in sessions) {
            if (isDeletingSession(session.id)) continue
            next[session.id] = listed(session)
        }
        reapplyHoldingSessions(next)
        _summaries.clear()
        _summaries.putAll(next)
        if (clearPrepared) prepared = null
        loaded = true
    }

    /** Clears the connection-bound prepared session summary (for example on disconnect or adoption). */
    fun clearPrepared() {
        prepared = null
    }

    /**
     * Applies a `sessions.list` delta response (`session-list-delta`):
     * - when [full] is true, replaces regular sessions while preserving workflow step sessions
     *   and the [unread] ones;
     * - when [full] is false, removes [removed] and upserts [changed].
     */
    fun applySessionsDelta(
        full: Boolean,
        changed: List<SessionSummary>,
        removed: List<String>,
        clearPreparedOnFull: Boolean = true,
        unread: List<String> = emptyList(),
    ) {
        if (full) {
            loadSessions(changed, clearPrepared = clearPreparedOnFull, unread = unread)
            return
        }
        for (sessionId in removed) {
            if (prepared?.id == sessionId) prepared = null
            if (interceptHoldingRemoval(sessionId)) continue
            _summaries.remove(sessionId)
            archiving.remove(sessionId)
            leaving.remove(sessionId)
        }
        for (session in changed) {
            val info = session.prepared
            if (info != null) {
                val current = prepared
                val newer = current == null ||
                    current.id == session.id ||
                    (current.prepared?.openedAt ?: 0.0) <= info.openedAt
                if (newer && session.status == SessionStatus.READY) {
                    prepared = session
                }
            } else {
                if (prepared?.id == session.id) prepared = null
                if (isDeletingSession(session.id)) continue
                val shown = listed(session)
                updateHoldingSnapshot(shown)
                _summaries[session.id] = shown
            }
        }
        loaded = true
    }

    /** 仅替换项目列表（全量替换，避免已删除项目残留）。 */
    fun loadProjects(projects: List<Project>) {
        this.projects = projects
        loaded = true
    }

    /**
     * The sessions of [before], the summaries held until the host sent its lists again, that it
     * deleted meanwhile. It lists no Routine's sessions, nor maybe those of a kind newer than this
     * app, so that one of these is missing says nothing.
     */
    fun deletedSessions(before: Map<String, SessionSummary>): Set<String> = before.values
        .filter { it.id !in _summaries && it.origin != SessionOrigin.ROUTINE && it.origin != SessionOrigin.UNKNOWN }
        .mapTo(hashSetOf()) { it.id }

    /** Updates the No project group's sort orders from the host. */
    fun loadNoProject(noProject: NoProject?) {
        this.noProject = noProject
    }

    /**
     * Optimistically updates [sessionSort] and optional [sessionOrder] for a project (`path != null`)
     * or No project (`path == null`), returning the prior `(sort, order)` for rollback/undo.
     */
    fun setSessionSort(
        projectPath: String?,
        sort: SessionSort,
        order: List<String>?,
    ): Pair<SessionSort?, List<String>?>? {
        if (projectPath == null) {
            val current = noProject ?: NoProject()
            val previous = current.sessionSort to current.sessionOrder
            noProject = current.copy(
                sessionSort = sort,
                sessionOrder = order ?: current.sessionOrder,
            )
            return previous
        }
        val idx = projects.indexOfFirst { it.path == projectPath }
        if (idx < 0) return null
        val current = projects[idx]
        val previous = current.sessionSort to current.sessionOrder
        projects = projects.toMutableList().also {
            it[idx] = current.copy(
                sessionSort = sort,
                sessionOrder = order ?: current.sessionOrder,
            )
        }
        return previous
    }

    /** Restores a previously captured `(sort, order)` pair after a failed `projects.setSessionSort`. */
    fun currentSessionSort(projectPath: String?): Pair<SessionSort?, List<String>?>? =
        if (projectPath == null) {
            val current = noProject ?: NoProject()
            current.sessionSort to current.sessionOrder
        } else {
            projects.firstOrNull { it.path == projectPath }?.let { it.sessionSort to it.sessionOrder }
        }

    fun restoreSessionSort(
        projectPath: String?,
        sort: SessionSort?,
        order: List<String>?,
    ) {
        if (projectPath == null) {
            val current = noProject ?: NoProject()
            noProject = current.copy(sessionSort = sort, sessionOrder = order)
            return
        }
        val idx = projects.indexOfFirst { it.path == projectPath }
        if (idx < 0) return
        val current = projects[idx]
        projects = projects.toMutableList().also {
            it[idx] = current.copy(sessionSort = sort, sessionOrder = order)
        }
    }

    /** Optimistically updates `noProject.pinnedBotOrder`, returning the previous list. */
    fun setPinnedBotOrder(order: List<String>?): List<String>? {
        val current = noProject ?: NoProject()
        val previous = current.pinnedBotOrder
        noProject = current.copy(pinnedBotOrder = order)
        return previous
    }

    fun setPinnedProjectOrder(order: List<String>?): List<String>? {
        val current = noProject ?: NoProject()
        val previous = current.pinnedProjectOrder
        noProject = current.copy(pinnedProjectOrder = order)
        return previous
    }

    /**
     * Optimistically moves [path] immediately before [before] (or last when null), matching
     * `projects.move`. Returns false if either path is not found or they are identical.
     */
    fun moveProject(path: String, before: String?): Boolean {
        if (path == before) return false
        val from = projects.indexOfFirst { it.path == path }
        if (from < 0) return false
        val ordered = projects.toMutableList()
        val moved = ordered.removeAt(from)
        val insertIndex = if (before != null) {
            val idx = ordered.indexOfFirst { it.path == before }
            if (idx < 0) return false
            idx
        } else {
            ordered.size
        }
        ordered.add(insertIndex, moved)
        projects = ordered.mapIndexed { index, project ->
            project.copy(order = index.toDouble(), movable = true)
        }
        return true
    }

    /** Inserts or updates a single project entry in place without reordering existing items. */
    fun upsertProject(project: Project) {
        val index = projects.indexOfFirst { it.path == project.path }
        projects = if (index >= 0) {
            projects.toMutableList().also { it[index] = project }
        } else {
            projects + project
        }
        loaded = true
    }

    /** 仅替换 Agent 状态列表。 */
    fun loadAgents(agents: List<AgentStatus>) {
        this.agents = agents
        loaded = true
    }

    /** 仅替换 Agent 选项列表。 */
    fun loadAgentOptions(agentOptions: List<AgentOptions>) {
        this.agentOptions = agentOptions
        loaded = true
    }

    /** Loads workflow tasks from the host, preserving held dust-deleting rows and dropping gone steps. */
    fun loadTasks(tasks: List<TaskSummary>) {
        val next = linkedMapOf<String, TaskSummary>()
        for (task in tasks) {
            if (isDeletingTask(task.id)) continue
            next[task.id] = task
        }
        reapplyHoldingTasks(next)
        _tasks.clear()
        _tasks.putAll(next)
        val live = _tasks.keys
        _summaries.entries.removeAll { (_, s) ->
            val taskId = s.task?.taskId ?: return@removeAll false
            taskId !in live
        }
        reconcileTaskStepSessions(checkOrphansWithoutRef = true)
    }

    /**
     * Loads Bots, dispatch requests, personal agent state, and installed plugin Bot channels from bots.list.
     * [askedAt] is what [botChatsTaken] was when the list was asked for, by default just now.
     */
    fun loadBots(list: BotList, askedAt: Long = botChatsTaken) {
        _bots.clear()
        for (bot in list.bots) _bots[bot.id] = botChatsOrder.listed(bot, askedAt)
        botChatsOrder.keepOnly(_bots.keys)
        _botRequests.clear()
        for (req in list.requests) _botRequests[req.id] = req
        _botChannels = list.channels
        _personalBotId = list.personalBotId?.takeIf { it in _bots }
        _botRoutingMode = list.routingMode ?: BotRoutingMode.AUTO
        _botOrder = list.order
    }

    /** Takes a Bot from the answer to a call, which may come before events the host sent earlier. */
    fun applyBotAnswer(bot: BotView) {
        _bots[bot.id] = botChatsOrder.answered(bot)
    }

    /** Takes a Bot read with `bots.get`; [askedAt] is what [botChatsTaken] was when it was asked for. */
    fun applyBotSnapshot(bot: BotView, askedAt: Long = botChatsTaken) {
        _bots[bot.id] = botChatsOrder.listed(bot, askedAt)
    }

    /** Read-only pages do not acknowledge a pending answer or advance [botChatsTaken]. */
    fun appendBotChats(
        result: BotChatsResult,
        botId: String,
        archived: Boolean,
        before: BotChatPage.Cursor,
        askedAt: Long,
    ): Boolean {
        val bot = _bots[botId] ?: return false
        if (!botChatsOrder.append(result, botId, archived, before, askedAt)) return false
        _bots[botId] = botChatsOrder.withHostChats(bot)
        return true
    }

    /** The host is on a new connection, which brings nothing that waited on the last one. */
    fun reconnected() {
        botChatsOrder.reconnected()
    }

    /** Takes the order the host answered a move with. */
    fun loadBotOrder(order: List<String>?) {
        _botOrder = order
    }

    /** Updates cached Personal Agent configuration from `bots.setPersonal` or `bot.personalChanged`. */
    fun updatePersonalBot(personalBotId: String?, routingMode: BotRoutingMode) {
        _personalBotId = personalBotId?.takeIf { it.isNotBlank() }
        _botRoutingMode = routingMode
    }

    /** Updates cached `personal-agent-v1` capability flag reported by host welcome features. */
    fun updatePersonalAgentSupport(supported: Boolean) {
        _supportsPersonalAgent = supported
        if (!supported) {
            _personalBotId = null
            _botRoutingMode = BotRoutingMode.AUTO
        }
    }

    /** Loads host-persisted Bot pins from `bots.groups`. */
    fun loadBotGroups(state: BotGroupsState) {
        _botPins = state.pins.toMap()
    }

    /** Optimistically updates one Bot's host-side pin and returns its previous pin state. */
    fun setBotPin(botId: String, pin: BotPin?): BotPin? {
        val prev = _botPins[botId]
        _botPins = if (pin == null) _botPins - botId else _botPins + (botId to pin)
        return prev
    }

    /** Optimistically updates one session's pin state and returns its previous snapshot. */
    fun setSessionPin(sessionId: String, pinnedAt: Double?, pinScope: PinScope?): PinSnapshot? {
        val current = _summaries[sessionId] ?: return null
        val prev = PinSnapshot(current.pinnedAt, current.pinScope)
        _summaries[sessionId] = current.copy(
            pinnedAt = pinnedAt,
            pinScope = if (pinnedAt != null) pinScope else null,
        )
        return prev
    }

    /** Optimistically updates one workflow task's pin state and returns its previous snapshot. */
    fun setTaskPin(taskId: String, pinnedAt: Double?, pinScope: PinScope?): PinSnapshot? {
        val current = _tasks[taskId] ?: return null
        val prev = PinSnapshot(current.pinnedAt, current.pinScope)
        _tasks[taskId] = current.copy(
            pinnedAt = pinnedAt,
            pinScope = if (pinnedAt != null) pinScope else null,
        )
        return prev
    }

    /** Optimistically archives or unarchives a workflow task (clearing its pin on archive). */
    fun setTaskArchived(
        taskId: String,
        archivedAt: Double?,
        clearPin: Boolean = archivedAt != null,
    ): Pair<Double?, PinSnapshot>? {
        val current = _tasks[taskId] ?: return null
        val prev = current.archivedAt to PinSnapshot(current.pinnedAt, current.pinScope)
        _tasks[taskId] = current.copy(
            archivedAt = archivedAt,
            pinnedAt = if (clearPin) null else current.pinnedAt,
            pinScope = if (clearPin) null else current.pinScope,
        )
        return prev
    }

    /**
     * Optimistically updates a project's (`path != null`) or No project's (`path == null`) pin
     * state and returns its previous snapshot.
     */
    fun setProjectPin(path: String?, pinnedAt: Double?, pinScope: PinScope?): PinSnapshot? {
        val normalizedScope = if (pinnedAt != null) pinScope else null
        if (path == null) {
            val current = noProject ?: NoProject()
            val prev = PinSnapshot(current.pinnedAt, current.pinScope)
            noProject = current.copy(pinnedAt = pinnedAt, pinScope = normalizedScope)
            return prev
        }
        val idx = projects.indexOfFirst { it.path == path }
        if (idx < 0) return null
        val current = projects[idx]
        val prev = PinSnapshot(current.pinnedAt, current.pinScope)
        projects = projects.toMutableList().also {
            it[idx] = current.copy(pinnedAt = pinnedAt, pinScope = normalizedScope)
        }
        return prev
    }

    /** Upserts a single channel view returned by bots.channelConfigure or pairing. */
    fun upsertBotChannel(channel: BotChannelView) {
        val next = _botChannels.toMutableList()
        val idx = next.indexOfFirst { it.channelKey == channel.channelKey }
        if (idx >= 0) next[idx] = channel else next.add(channel)
        _botChannels = next
    }

    /** Stores pending external-channel memory proposals for [botId]. */
    fun loadBotMemoryProposals(botId: String, proposals: List<BotMemoryProposal>) {
        if (proposals.isEmpty()) {
            _botMemoryProposals.remove(botId)
        } else {
            _botMemoryProposals[botId] = proposals
        }
    }

    /**
     * Optimistically clears a Bot's `unread` indicator while the user is looking at it.
     * Returns true if the cached Bot actually transitioned from unread to read.
     */
    fun clearBotUnread(botId: String): Boolean {
        val bot = _bots[botId] ?: return false
        if (!bot.unread) return false
        _bots[botId] = bot.copy(unread = false)
        return true
    }

    /** 增量补充列表外的会话摘要（例如 Workflow 任务页加载的步骤会话）。 */
    fun addSessions(sessions: List<SessionSummary>) {
        for (session in sessions) _summaries[session.id] = session
    }

    fun isOlderBotRequest(request: BotRequest): Boolean {
        val current = _botRequests[request.id] ?: return false
        return request.updatedAt < current.updatedAt
    }

    /** 将主机推送的列表类事件应用到内存缓存。 */
    fun apply(event: HostEventMessage) {
        when (event) {
            is HostEventMessage.SessionSummaryUpdated -> {
                val summary = event.summary
                val info = summary.prepared
                if (info != null) {
                    val current = prepared
                    val newer = current == null ||
                        current.id == summary.id ||
                        (current.prepared?.openedAt ?: 0.0) <= info.openedAt
                    if (newer && summary.status == SessionStatus.READY) {
                        prepared = summary
                    }
                } else {
                    if (prepared?.id == summary.id) prepared = null
                    if (isDeletingSession(summary.id)) return
                    val shown = listed(summary)
                    updateHoldingSnapshot(shown)
                    _summaries[summary.id] = shown
                }
            }
            is HostEventMessage.SessionRemoved -> {
                if (prepared?.id == event.sessionId) prepared = null
                if (interceptHoldingRemoval(event.sessionId)) return
                _summaries.remove(event.sessionId)
                archiving.remove(event.sessionId)
                leaving.remove(event.sessionId)
            }
            is HostEventMessage.AgentStatusUpdated -> {
                val next = agents.toMutableList()
                val idx = next.indexOfFirst { it.id == event.status.id }
                if (idx >= 0) next[idx] = event.status else next.add(event.status)
                agents = next
            }
            is HostEventMessage.AgentRemoved -> {
                agents = agents.filterNot { it.id == event.agentId }
                agentOptions = agentOptions.filterNot { it.agentId == event.agentId }
            }
            is HostEventMessage.AgentOptionsUpdated -> {
                val next = agentOptions.toMutableList()
                val idx = next.indexOfFirst { it.agentId == event.options.agentId }
                if (idx >= 0) next[idx] = event.options else next.add(event.options)
                agentOptions = next
            }
            is HostEventMessage.ProjectsChanged -> {
                projects = event.projects
                if (event.noProject != null) noProject = event.noProject
            }
            is HostEventMessage.TaskChanged -> {
                if (isDeletingTask(event.task.id)) return
                val holding = pendingTaskDeletes[event.task.id]
                if (holding != null && holding.holding) {
                    holding.task = event.task
                }
                _tasks[event.task.id] = event.task
                reconcileTaskStepSessionsForTask(event.task)
            }
            is HostEventMessage.TaskRemoved -> {
                val holding = pendingTaskDeletes[event.taskId]
                if (holding != null && holding.holding) {
                    holding.hostConfirmed = true
                    return
                }
                _tasks.remove(event.taskId)
                _summaries.entries.removeAll { (_, s) -> s.task?.taskId == event.taskId }
            }
            is HostEventMessage.BotChanged -> {
                _bots[event.bot.id] = botChatsOrder.pushed(event.bot)
            }
            is HostEventMessage.BotRemoved -> {
                _bots.remove(event.botId)
                botChatsOrder.keepOnly(_bots.keys)
                _botRequests.entries.removeAll { it.value.botId == event.botId }
                _botMemoryProposals.remove(event.botId)
                _botPins = _botPins - event.botId
                if (_personalBotId == event.botId) {
                    _personalBotId = null
                }
            }
            is HostEventMessage.BotPersonalChanged -> {
                updatePersonalBot(event.personalBotId, event.routingMode)
            }
            is HostEventMessage.BotOrderChanged -> {
                loadBotOrder(event.order)
            }
            is HostEventMessage.BotRequestUpdated -> {
                if (!isOlderBotRequest(event.request)) _botRequests[event.request.id] = event.request
            }
            is HostEventMessage.BotChannelsChanged -> {
                _botChannels = event.channels
            }
            is HostEventMessage.BotGroupsChanged -> {
                _botPins = event.state.pins.toMap()
            }
            is HostEventMessage.BotMemoryProposals -> {
                loadBotMemoryProposals(event.botId, event.proposals)
            }
            is HostEventMessage.BotTargetsChanged,
            is HostEventMessage.BotHostOnline,
            is HostEventMessage.SshVaultChanged,
            is HostEventMessage.SshLeases,
            is HostEventMessage.SessionPatches,
            is HostEventMessage.BrowserTabs,
            is HostEventMessage.McpCheckChanged,
            is HostEventMessage.McpToolsChanged,
            is HostEventMessage.MarketConnectionChanged,
            is HostEventMessage.ProvidersChanged,
            is HostEventMessage.AgentProvidersChanged,
            is HostEventMessage.AgentInboxChanged,
            is HostEventMessage.Other,
            -> Unit
        }
    }

    /** 乐观标记会话为已归档（`subSessions = false` 时把子会话临时提升到顶层列表；归档同步清除置顶）。 */
    fun archiveNow(id: String, subSessions: Boolean, at: Double) {
        val current = _summaries[id]
        archiving[id] = ArchivingSession(
            at = at,
            previousPin = PinSnapshot(current?.pinnedAt, current?.pinScope),
        )
        if (current != null && current.archivedAt == null) {
            _summaries[id] = current.copy(archivedAt = at, pinnedAt = null, pinScope = null)
        }
        if (subSessions) return
        for (kid in listedSubSessionsOf(id)) {
            val parentId = kid.parentId ?: continue
            leaving[kid.id] = LeavingSubSession(at = at, parentId = parentId, reported = parentId)
            _summaries[kid.id] = kid.copy(parentId = null)
        }
    }

    /** 归档 RPC 落地后提交或回滚乐观状态。 */
    fun archiveSettled(id: String, at: Double, archived: Boolean) {
        val entry = archiving[id] ?: return
        if (entry.at != at) return
        archiving.remove(id)
        if (!archived) {
            _summaries[id]?.let { current ->
                if (current.archivedAt == at) {
                    _summaries[id] = current.copy(
                        archivedAt = null,
                        pinnedAt = entry.previousPin.pinnedAt,
                        pinScope = entry.previousPin.pinScope,
                    )
                }
            }
        }
        val toRestore = leaving.entries.filter { it.value.at == at }
        for ((kidId, left) in toRestore) {
            leaving.remove(kidId)
            if (!archived || left.reported != null) {
                _summaries[kidId]?.let { kid ->
                    _summaries[kidId] = kid.copy(parentId = left.parentId)
                }
            }
        }
    }

    // ========================================================================
    // Optimistic deletion with 3-phase hold / commit / settle for row dust dissolve
    // ========================================================================

    /** Holds a session tree in cache while its dust-dissolve sweep is playing. */
    fun holdDelete(id: String, at: Double): Set<String> {
        val ids = sessionTreeIds(id)
        val saved = linkedMapOf<String, SessionSummary>()
        for (sessionId in ids) {
            _summaries[sessionId]?.let { saved[sessionId] = it }
        }
        pendingDeletes[id] = PendingSessionDelete(
            at = at,
            holding = true,
            hostConfirmed = false,
            saved = saved,
        )
        return ids
    }

    /** Removes a held session tree from cache once the dust sweep clears the row. */
    fun commitDelete(id: String, at: Double): Set<String> {
        val pending = pendingDeletes[id] ?: return emptySet()
        if (pending.at != at) return emptySet()
        if (!pending.holding) return pending.saved.keys.toSet()
        pending.holding = false
        val removed = pending.saved.keys + id
        for (sessionId in removed) {
            _summaries.remove(sessionId)
            if (prepared?.id == sessionId) prepared = null
        }
        if (pending.hostConfirmed) {
            pendingDeletes.remove(id)
        }
        return removed
    }

    /** Immediately removes a session tree optimistically (for reduced-motion or detail deletion). */
    fun deleteNow(id: String, at: Double): Set<String> {
        holdDelete(id, at)
        return commitDelete(id, at)
    }

    /** Settles a pending session deletion after the host responds; restores on failure. */
    fun deleteSettled(id: String, at: Double, deleted: Boolean) {
        val pending = pendingDeletes[id] ?: return
        if (pending.at != at) return
        if (deleted) {
            if (pending.holding) {
                pending.hostConfirmed = true
            } else {
                pendingDeletes.remove(id)
            }
            return
        }
        pendingDeletes.remove(id)
        if (pending.holding) return
        for ((sessionId, summary) in pending.saved) {
            if (_summaries[sessionId] == null) {
                _summaries[sessionId] = summary
            }
        }
    }

    /** Holds a workflow task and its step sessions while dust sweep is playing. */
    fun holdDeleteTask(id: String, at: Double): Set<String> {
        val task = _tasks[id] ?: return emptySet()
        val steps = _summaries.filterValues { it.task?.taskId == id }.toMutableMap()
        pendingTaskDeletes[id] = PendingTaskDelete(
            at = at,
            holding = true,
            hostConfirmed = false,
            task = task,
            steps = steps,
        )
        return steps.keys.toSet()
    }

    /** Removes a held workflow task and its step sessions once the sweep finishes. */
    fun commitDeleteTask(id: String, at: Double): Set<String> {
        val pending = pendingTaskDeletes[id] ?: return emptySet()
        if (pending.at != at) return emptySet()
        if (!pending.holding) return pending.steps.keys.toSet()
        pending.holding = false
        _tasks.remove(id)
        val stepIds = pending.steps.keys.toSet()
        _summaries.entries.removeAll { (_, s) -> s.task?.taskId == id }
        if (pending.hostConfirmed) {
            pendingTaskDeletes.remove(id)
        }
        return stepIds
    }

    /** Immediately removes a workflow task optimistically. */
    fun deleteTaskNow(id: String, at: Double): Set<String> {
        holdDeleteTask(id, at)
        return commitDeleteTask(id, at)
    }

    /** Settles a pending task deletion after host response; restores task and steps on failure. */
    fun deleteTaskSettled(id: String, at: Double, deleted: Boolean) {
        val pending = pendingTaskDeletes[id] ?: return
        if (pending.at != at) return
        if (deleted) {
            if (pending.holding) {
                pending.hostConfirmed = true
            } else {
                pendingTaskDeletes.remove(id)
            }
            return
        }
        pendingTaskDeletes.remove(id)
        if (pending.holding) return
        if (_tasks[id] == null) _tasks[id] = pending.task
        for ((stepId, summary) in pending.steps) {
            if (_summaries[stepId] == null) {
                _summaries[stepId] = summary
            }
        }
    }

    private fun sessionTreeIds(rootId: String): Set<String> {
        val result = linkedSetOf(rootId)
        val queue = ArrayDeque<String>()
        queue.add(rootId)
        while (queue.isNotEmpty()) {
            val current = queue.removeFirst()
            for (summary in _summaries.values) {
                if (summary.parentId == current && result.add(summary.id)) {
                    queue.add(summary.id)
                }
            }
        }
        return result
    }

    /** True while an optimistic session or task deletion involving [id] is still unsettled. */
    fun isPendingDelete(id: String): Boolean =
        id in pendingDeletes ||
            pendingDeletes.values.any { it.saved.containsKey(id) } ||
            pendingTaskDeletes.values.any { it.steps.containsKey(id) }

    private fun isDeletingSession(id: String): Boolean =
        pendingDeletes.values.any { !it.holding && it.saved.containsKey(id) } ||
            pendingTaskDeletes.values.any { !it.holding && it.steps.containsKey(id) }

    private fun isDeletingTask(id: String): Boolean =
        pendingTaskDeletes[id]?.holding == false

    private fun updateHoldingSnapshot(summary: SessionSummary) {
        for (pending in pendingDeletes.values) {
            if (pending.holding && pending.saved.containsKey(summary.id)) {
                pending.saved[summary.id] = summary
            }
        }
    }

    private fun interceptHoldingRemoval(sessionId: String): Boolean {
        var intercepted = false
        for ((rootId, pending) in pendingDeletes) {
            if (pending.holding && (rootId == sessionId || pending.saved.containsKey(sessionId))) {
                intercepted = true
                if (rootId == sessionId) {
                    pending.hostConfirmed = true
                }
            }
        }
        for (pending in pendingTaskDeletes.values) {
            if (pending.holding && pending.steps.containsKey(sessionId)) {
                intercepted = true
            }
        }
        return intercepted
    }

    private fun reapplyHoldingSessions(next: MutableMap<String, SessionSummary>) {
        for ((rootId, pending) in pendingDeletes) {
            if (!pending.holding) continue
            if (!next.containsKey(rootId)) {
                pending.hostConfirmed = true
            }
            for ((sessionId, saved) in pending.saved.toMap()) {
                val fresh = next[sessionId]
                if (fresh != null) {
                    pending.saved[sessionId] = fresh
                } else {
                    next[sessionId] = saved
                }
            }
        }
        for (pending in pendingTaskDeletes.values) {
            if (!pending.holding) continue
            for ((stepId, saved) in pending.steps) {
                if (!next.containsKey(stepId)) {
                    next[stepId] = saved
                }
            }
        }
    }

    private fun reapplyHoldingTasks(next: MutableMap<String, TaskSummary>) {
        for ((taskId, pending) in pendingTaskDeletes) {
            if (!pending.holding) continue
            val fresh = next[taskId]
            if (fresh != null) {
                pending.task = fresh
            } else {
                pending.hostConfirmed = true
                next[taskId] = pending.task
            }
        }
    }

    /** 导出为可持久化至磁盘的 [CachedLists]。 */
    fun cached(savedAtMillis: Long = System.currentTimeMillis()): CachedLists = CachedLists(
        savedAt = savedAtMillis,
        sessions = _summaries.values.toList(),
        projects = projects,
        noProject = noProject,
        agents = agents,
        agentOptions = agentOptions,
        tasks = _tasks.values.toList(),
        bots = _bots.values.toList(),
        botRequests = _botRequests.values.toList(),
        botChannels = _botChannels,
        personalBotId = _personalBotId,
        botRoutingMode = _botRoutingMode,
        botOrder = _botOrder,
        supportsPersonalAgent = _supportsPersonalAgent,
        botPins = _botPins.takeIf { it.isNotEmpty() },
    )

    /** 从磁盘离线缓存初始化列表。 */
    fun loadCached(cached: CachedLists) {
        load(
            sessions = cached.sessions,
            projects = cached.projects,
            agents = cached.agents,
            agentOptions = cached.agentOptions,
        )
        noProject = cached.noProject
        loadTasks(cached.tasks ?: emptyList())
        _supportsPersonalAgent = cached.supportsPersonalAgent == true
        loadBots(
            BotList(
                bots = cached.bots ?: emptyList(),
                requests = cached.botRequests ?: emptyList(),
                channels = cached.botChannels ?: emptyList(),
                personalBotId = if (_supportsPersonalAgent) cached.personalBotId else null,
                routingMode = cached.botRoutingMode,
                order = cached.botOrder,
            ),
        )
        _botPins = cached.botPins?.toMap().orEmpty()
    }

    /** 按 ID 查询 Agent 名称；未知时返回 `"the agent"`。 */
    fun agentName(agentId: String?): String =
        agents.firstOrNull { it.id == agentId }?.name ?: "the agent"

    /** 主机关闭连接时，如属于被移除/被拒则彻底清空本地缓存。 */
    fun closed(reason: ClosingReason) {
        if (!reason.forgetsDevice) return
        _summaries.clear()
        _tasks.clear()
        _bots.clear()
        botChatsOrder.keepOnly(emptySet())
        _botRequests.clear()
        _botChannels = emptyList()
        _botPins = emptyMap()
        _botMemoryProposals.clear()
        _personalBotId = null
        _botRoutingMode = BotRoutingMode.AUTO
        _botOrder = null
        _supportsPersonalAgent = false
        archiving.clear()
        leaving.clear()
        pendingDeletes.clear()
        pendingTaskDeletes.clear()
        projects = emptyList()
        noProject = null
        agents = emptyList()
        agentOptions = emptyList()
        prepared = null
        loaded = false
    }

    private fun listed(summary: SessionSummary): SessionSummary {
        var shown = summary
        val arch = archiving[summary.id]
        if (arch != null && shown.archivedAt == null) {
            shown = shown.copy(archivedAt = arch.at, pinnedAt = null, pinScope = null)
        }
        val left = leaving[summary.id]
        if (left != null) {
            left.reported = summary.parentId
            shown = shown.copy(parentId = null)
        }
        return shown
    }

    private fun listedSubSessionsOf(id: String): List<SessionSummary> =
        _summaries.values.filter { it.parentId == id }.flatMap { kid ->
            if (kid.origin == SessionOrigin.SUBAGENT) {
                listedSubSessionsOf(kid.id)
            } else if (kid.archivedAt == null) {
                listOf(kid)
            } else {
                emptyList()
            }
        }

    /**
     * 按权威 Workflow 任务摘要核对并收口本地残留的步骤会话摘要：
     * 由于 `sessions.list` 不返回 `origin == TASK` 的步骤会话，一旦错过实时终态事件或恢复旧离线缓存，
     * 步骤会话可能永久滞留在 `RUNNING` / `AWAITING_PERMISSION`，因此需在全量拉取任务与收到 `task.changed` 时即时对齐。
     */
    private fun reconcileTaskStepSessions(checkOrphansWithoutRef: Boolean) {
        if (_summaries.isEmpty()) return
        val anyTaskActive = _tasks.values.any { task ->
            task.archivedAt == null &&
                task.status == TaskStatus.RUNNING &&
                (task.running || task.needsYou || task.steps.any {
                    it.state == StepState.RUNNING || it.state == StepState.NEEDS_YOU
                })
        }
        val updates = ArrayList<Pair<String, SessionSummary>>()
        for ((id, summary) in _summaries) {
            val taskRef = summary.task
            if (taskRef != null) {
                val task = _tasks[taskRef.taskId] ?: continue
                reconcileSingleStepSession(summary, task)?.let { updates.add(id to it) }
            } else if (checkOrphansWithoutRef &&
                summary.origin == SessionOrigin.TASK &&
                !anyTaskActive &&
                (summary.status.isRunning || summary.permissionCount > 0 || summary.attention == SessionAttention.PERMISSION)
            ) {
                updates.add(
                    id to summary.copy(
                        status = SessionStatus.READY,
                        permissionCount = 0,
                        attention = if (summary.attention == SessionAttention.PERMISSION) SessionAttention.NONE else summary.attention,
                        turnStartedAt = null,
                        lastTurn = summary.lastTurn ?: LastTurn(
                            reason = LastTurn.Reason.END_TURN,
                            endedAt = summary.updatedAt,
                        ),
                    ),
                )
            }
        }
        for ((id, updated) in updates) {
            _summaries[id] = updated
        }
    }

    /** 针对单个发生状态变更的 Workflow 任务，即时收口其已完结或已切轮的陈旧步骤会话摘要。 */
    private fun reconcileTaskStepSessionsForTask(task: TaskSummary) {
        if (_summaries.isEmpty()) return
        val updates = ArrayList<Pair<String, SessionSummary>>()
        for ((id, summary) in _summaries) {
            if (summary.task?.taskId != task.id) continue
            reconcileSingleStepSession(summary, task)?.let { updates.add(id to it) }
        }
        for ((id, updated) in updates) {
            _summaries[id] = updated
        }
    }

    private fun reconcileSingleStepSession(
        summary: SessionSummary,
        task: TaskSummary,
    ): SessionSummary? {
        val taskRef = summary.task ?: return null
        val inheritedArchivedAt = summary.archivedAt ?: task.archivedAt
        val isActiveSummary = summary.status.isRunning ||
            summary.permissionCount > 0 ||
            summary.attention == SessionAttention.PERMISSION

        if (!isActiveSummary) {
            return if (inheritedArchivedAt != summary.archivedAt) {
                summary.copy(archivedAt = inheritedArchivedAt)
            } else {
                null
            }
        }

        val step = task.steps.firstOrNull { it.id == taskRef.stepId }
        val taskFinished = task.status == TaskStatus.DONE ||
            task.status == TaskStatus.DROPPED ||
            task.status == TaskStatus.CANCELLED ||
            task.archivedAt != null
        val taskIdleWithSteps = task.steps.isNotEmpty() && !task.running && !task.needsYou
        val stepReplacedByNewerSession = step?.sessionId != null && step.sessionId != summary.id
        val stepNotActive = step != null &&
            step.state != StepState.RUNNING &&
            step.state != StepState.NEEDS_YOU

        if (taskFinished || taskIdleWithSteps || stepReplacedByNewerSession || stepNotActive) {
            val stepFailed = step?.state == StepState.ERROR
            val settledStatus = if (stepFailed) SessionStatus.FAILED else SessionStatus.READY
            val settledReason = when {
                stepFailed -> LastTurn.Reason.FAILED
                task.status == TaskStatus.CANCELLED || task.status == TaskStatus.DROPPED -> LastTurn.Reason.CANCELLED
                else -> LastTurn.Reason.END_TURN
            }
            val settledEndedAt = step?.endedAt ?: task.endedAt ?: task.updatedAt
            val settledAttention = if (summary.attention == SessionAttention.PERMISSION) {
                SessionAttention.NONE
            } else {
                summary.attention
            }
            return summary.copy(
                status = settledStatus,
                permissionCount = 0,
                attention = settledAttention,
                turnStartedAt = null,
                archivedAt = inheritedArchivedAt,
                lastTurn = summary.lastTurn ?: LastTurn(reason = settledReason, endedAt = settledEndedAt),
            )
        }

        // 任务与步骤仍在运行但已不再等待审批时，清除步骤会话上陈旧的权限待审批状态
        if (step?.state == StepState.RUNNING && !task.needsYou &&
            (summary.status == SessionStatus.AWAITING_PERMISSION ||
                summary.permissionCount > 0 ||
                summary.attention == SessionAttention.PERMISSION)
        ) {
            return summary.copy(
                status = SessionStatus.RUNNING,
                permissionCount = 0,
                attention = if (summary.attention == SessionAttention.PERMISSION) SessionAttention.NONE else summary.attention,
                archivedAt = inheritedArchivedAt,
            )
        }

        return if (inheritedArchivedAt != summary.archivedAt) {
            summary.copy(archivedAt = inheritedArchivedAt)
        } else {
            null
        }
    }
}

/** 磁盘序列化的主机列表缓存。 */
@Serializable
data class CachedLists(
    /** 保存时间戳（Unix 毫秒）。 */
    val savedAt: Long,
    val sessions: List<SessionSummary> = emptyList(),
    val projects: List<Project> = emptyList(),
    val noProject: NoProject? = null,
    val agents: List<AgentStatus> = emptyList(),
    val agentOptions: List<AgentOptions> = emptyList(),
    val tasks: List<TaskSummary>? = null,
    /** Null in cache files saved before Bots support. */
    val bots: List<BotView>? = null,
    val botRequests: List<BotRequest>? = null,
    val botChannels: List<BotChannelView>? = null,
    val personalBotId: String? = null,
    val botRoutingMode: BotRoutingMode? = null,
    val botOrder: List<String>? = null,
    val supportsPersonalAgent: Boolean? = null,
    val botPins: Map<String, BotPin>? = null,
)

/** 磁盘序列化的单会话离线对话流缓存。 */
@Serializable
data class CachedThread(
    /** 保存时间戳（Unix 毫秒）。 */
    val savedAt: Long,
    val session: JsonObject,
    val entries: List<JsonObject> = emptyList(),
)

/** Whether a host asks the user to act on a session. */
val SessionSummary.waits: Boolean
    get() = permissionCount > 0 || attention == SessionAttention.PERMISSION

/** Host-side timestamps used to decide whether a cached thread is current. */
@Serializable
data class CachedThreadNote(
    val sessionId: String,
    val listedAt: Double,
    val updatedAt: Double,
    val waits: Boolean,
    val isReadAhead: Boolean = false,
    val origin: SessionOrigin? = null,
) {
    fun isCurrent(summary: SessionSummary): Boolean =
        summary.updatedAt in minOf(listedAt, updatedAt)..maxOf(listedAt, updatedAt) && waits == summary.waits

    companion object {
        fun from(
            thread: CachedThread,
            summary: SessionSummary? = null,
            isReadAhead: Boolean = false,
        ): CachedThreadNote? {
            val id = thread.session["id"]?.jsonPrimitive?.contentOrNull ?: return null
            val status = thread.session["status"]?.jsonPrimitive?.contentOrNull
            return CachedThreadNote(
                sessionId = id,
                listedAt = summary?.updatedAt ?: (thread.session["updatedAt"]?.jsonPrimitive?.doubleOrNull ?: 0.0),
                updatedAt = thread.session["updatedAt"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
                waits = summary?.waits ?: (status == SessionStatus.AWAITING_PERMISSION.rawValue),
                isReadAhead = isReadAhead,
                origin = summary?.origin
                    ?: thread.session["origin"]?.jsonPrimitive?.contentOrNull?.let(SessionOrigin::fromRaw),
            )
        }
    }
}

/**
 * 本地离线磁盘缓存：启动时立刻绘制列表与最近对话，防抖批量原子写盘，按条数/字节数裁剪并按 LRU 淘汰旧会话。
 */
class DeviceCache(
    val folder: File,
    val limits: Limits = Limits(),
    /** 静默防抖延迟（毫秒）：流式输出期间连续更新会推迟落盘，等待静默后再写盘。 */
    private val delayMillis: Long = 2_000L,
    /** 最长等待上限（毫秒）：持续流式输出时最多间隔此时长强制落盘一次，防止无限推迟。 */
    private val maxWaitMillis: Long = 10_000L,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) {
    data class Limits(
        /** 每台主机最多保留最近保存的会话数。 */
        val threadsPerHost: Int = 10,
        /** 每台主机另外保留多少条预读会话，与已打开会话分开计数。 */
        val threadsAheadPerHost: Int = 30,
        /** 单个会话最多保留末尾多少条条目。 */
        val entriesPerThread: Int = 500,
        /** 单个会话最大序列化字节数（避免图片条目撑爆缓存）。 */
        val bytesPerThread: Int = 512 * 1024,
    )

    @Serializable
    private data class Envelope<T>(
        val version: Int = 1,
        val content: T,
    )

    private sealed class Content {
        abstract val savedAt: Long

        data class Lists(val lists: CachedLists) : Content() {
            override val savedAt: Long get() = lists.savedAt
        }

        data class Thread(
            val snapshot: ThreadCacheSnapshot,
            override val savedAt: Long,
            val shouldWrite: (() -> Boolean)? = null,
        ) : Content()
    }

    private data class Pending(
        val hostId: String,
        val generation: Int,
        val cleared: Int,
        val change: Int,
        val content: Content,
    )

    private val lock = Any()
    private val pending = linkedMapOf<File, Pending>()
    private var scheduledTask: ScheduledFuture<*>? = null
    private var firstDirtyAtMs: Long = 0L
    private val generations = hashMapOf<String, Int>()
    private val readAheadEpochs = hashMapOf<String, Int>()
    private var cleared = 0
    private var usageGeneration = 0L
    private var usageCleared = 0L
    private val usageRemoved = mutableMapOf<String, Long>()
    private val changes = hashMapOf<File, Int>()
    private val notesCache = hashMapOf<String, Map<String, CachedThreadNote>>()
    private val expectedThreads = hashMapOf<String, Set<String>>()
    private var lastReadAheadAt = 0L
    private var isStopped = false

    /** 按条目 ID 缓存已完成条目（引用不变）的 UTF-8 字节数，避免每次写盘重复序列化未变动条目。 */
    private val sizeCacheLock = Any()
    private val entryByteSizes = object : LinkedHashMap<String, Pair<JsonObject, Int>>(512, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<JsonObject, Int>>?): Boolean =
            size > MAX_CACHED_ENTRY_SIZES
    }

    /** 统计实际执行 JSON 字节长度编码的条目次数（仅供单元测试断言缓存命中）。 */
    internal var encodedEntryCountForTest: Int = 0
        private set

    /** Test hook invoked on the cache writer thread right after reading host metadata inside [writeReadAhead]. */
    @Volatile
    internal var onAfterReadAheadNotesForTest: (() -> Unit)? = null

    /** Test hook to override reading a thread file's UTF-8 text while rebuilding host metadata. */
    @Volatile
    internal var readTextForTest: ((File) -> String?)? = null

    /** Test hook invoked right before decoding a thread file's JSON text while rebuilding host metadata. */
    @Volatile
    internal var onBeforeDecodeThreadForTest: ((File) -> Unit)? = null

    /** Counts read-ahead file writes attempted on disk, for deterministic race tests. */
    @Volatile
    internal var readAheadWritesForTest: Int = 0
        private set

    private val executor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "kettu-device-cache").apply { isDaemon = true }
    }

    // ------------------------------------------------------------------------
    // 读取接口
    // ------------------------------------------------------------------------

    fun lists(hostId: String): CachedLists? {
        val file = listsFile(hostId)
        val mem = synchronized(lock) { pending[file]?.content as? Content.Lists }
        if (mem != null) return mem.lists
        return readFile<CachedLists>(file)
    }

    fun thread(sessionId: String, hostId: String): CachedThread? {
        val file = threadFile(sessionId, hostId)
        val mem = synchronized(lock) { pending[file]?.content as? Content.Thread }
        if (mem != null && mem.shouldWrite?.invoke() != false) {
            // Return the latest in-memory trim result directly (including null when the newest
            // entry exceeds bytesPerThread) rather than falling back to an outdated disk file.
            return trimmed(mem.snapshot, mem.savedAt)
        }
        return readFile<CachedThread>(file)
    }

    /** A Bot's avatar file as this device last read it from the host. */
    fun avatar(file: String, botId: String, hostId: String): ByteArray? {
        val target = avatarFile(file, botId, hostId)
        if (!target.isFile) return null
        return runCatching {
            val len = target.length()
            if (len <= 0L || len > MAX_AVATAR_FILE_BYTES) null else target.readBytes()
        }.getOrNull()
    }

    @Serializable
    private data class UsageNumbers(
        val version: Int,
        val readAt: Double,
        val from: Double,
        val to: Double,
        val all: Boolean,
        val days: Map<Int, TokenParts>,
    )

    fun usageFiles(accountId: String?): UsageFiles = synchronized(lock) {
        UsageFiles(hashId(accountId.orEmpty()), usageGeneration)
    }

    // Only the serial disk executor touches these fences. Advancing the file name first
    // keeps a failed deletion from becoming a valid preview again, even after a restart.
    private val blockedUsage = mutableSetOf<File>()
    private fun usageFence(dir: File): File = File(dir, ".usage-generation")
    private fun usageEpoch(dir: File): Long {
        val marker = usageFence(dir)
        return if (marker.exists()) marker.readText().toLong() else 0L
    }

    private fun invalidateUsage(dir: File) {
        if (!dir.exists()) return
        runCatching { writeAtomic(usageFence(dir), (usageEpoch(dir) + 1).toString()) }
            .onSuccess { blockedUsage.remove(dir) }
            .onFailure { blockedUsage.add(dir) }
        val targets = if (dir == folder) dir.listFiles()?.filter { it.isDirectory }.orEmpty() else listOf(dir)
        for (host in targets) {
            host.listFiles()?.filter { it.name.startsWith("usage-") }?.forEach { it.delete() }
        }
    }

    private fun expireUsageLocked(hostId: String?) {
        usageGeneration++
        if (hostId == null) {
            usageCleared = usageGeneration
            usageRemoved.clear()
        } else usageRemoved[hostId] = usageGeneration
    }

    fun clearUsage(hostId: String? = null) {
        synchronized(lock) {
            expireUsageLocked(hostId)
            executor.submit { invalidateUsage(if (hostId == null) folder else hostFolder(hostId)) }
        }
    }

    /** The same serial queue, host folder and atomic writes as the session cache. */
    inner class UsageFiles internal constructor(private val owner: String, private val generation: Long) {
        private fun current(hostId: String) = synchronized(lock) {
            !isStopped && generation >= usageCleared && generation >= (usageRemoved[hostId] ?: 0L)
        }

        private fun file(hostId: String): File? {
            val dir = hostFolder(hostId)
            if (!current(hostId) || dir in blockedUsage || folder in blockedUsage) return null
            return File(dir, "usage-$owner-" + usageEpoch(folder) + "-" + usageEpoch(dir) + ".json")
        }

        fun save(hostId: String, page: UsagePageSnapshot, readAt: Double, range: UsageRange? = null) {
            runCatching {
                executor.submit {
                    val target = file(hostId) ?: return@submit
                    val first = page.starts.indexOf(page.range.from)
                    val end = page.starts.indexOf(page.range.to)
                    if (first < 0 || end <= first) return@submit
                    val days = mutableMapOf<Int, TokenParts>()
                    for (row in page.summary.days) {
                        if (row.day !in first until end) continue
                        val parts = row.parts.let {
                            if (it.currencies == null) it else it.copy(currencies = null, cost = null, cacheSaved = 0.0)
                        }
                        val offset = row.day - first
                        days[offset] = (days[offset] ?: TokenParts()) + parts
                    }
                    val data = UsageNumbers(2, readAt, page.range.from, page.range.to, range == UsageRange.All, days)
                    writeAtomic(target, ModelJson.encodeToString(data))
                }
            }
        }

        suspend fun load(hostId: String, cal: UsageCalendar, today: Double, range: UsageRange):
            Pair<UsagePageSnapshot, Double>? = suspendCancellableCoroutine { continuation ->
            val task = runCatching {
                executor.submit {
                    val result = runCatching decode@{
                        val saved = file(hostId) ?: return@decode null
                        if (!saved.isFile || saved.length() > 8 * 1024 * 1024) return@decode null
                        val data = ModelJson.decodeFromString<UsageNumbers>(saved.readText())
                        if (data.version != 2 || data.all != (range == UsageRange.All) || data.readAt <= 0) return@decode null
                        val dayRange = cal.range(range, today, data.from)
                        if (data.from != dayRange.from || data.to != dayRange.to) return@decode null
                        require(cal.days(data.from, data.to) in 1..100_000)
                        val starts = cal.dayStarts(dayRange)
                        val days = data.days.map { (offset, parts) ->
                            require(offset in 0 until starts.lastIndex && parts.currencies == null)
                            DayUsage(offset, "", parts)
                        }
                        UsagePageSnapshot(cal, today, starts, dayRange, UsageSummary(days = days)) to data.readAt
                    }.getOrNull()
                    if (continuation.isActive) continuation.resume(result.takeIf { current(hostId) })
                }
            }.getOrNull()
            if (task == null) continuation.resume(null) else continuation.invokeOnCancellation { task.cancel(false) }
        }
    }

    private inline fun <reified T> readFile(file: File): T? {
        if (!file.isFile) return null
        return runCatching {
            val text = file.readText(Charsets.UTF_8)
            val saved = ModelJson.decodeFromString<Envelope<T>>(text)
            if (saved.version == 1) saved.content else null
        }.getOrNull()
    }

    // ------------------------------------------------------------------------
    // 写入与清理接口
    // ------------------------------------------------------------------------

    fun save(lists: CachedLists, hostId: String) {
        put(Content.Lists(lists), listsFile(hostId), hostId)
    }

    val clearings: Int get() = synchronized(lock) { cleared }

    fun save(
        thread: ThreadState,
        hostId: String,
        savedAtMillis: Long = System.currentTimeMillis(),
        shouldWrite: (() -> Boolean)? = null,
    ) {
        // 仅提取末尾条目不可变引用构成轻快照，避免在主线程深拷贝整棵 ThreadState
        val snapshot = thread.cacheSnapshot(limits.entriesPerThread)
        put(Content.Thread(snapshot, savedAtMillis, shouldWrite), threadFile(snapshot.sessionId, hostId), hostId)
    }

    internal fun pendingThreadSessionIds(hostId: String): Set<String> = synchronized(lock) {
        pending.values.mapNotNullTo(hashSetOf()) { item ->
            if (item.hostId == hostId) (item.content as? Content.Thread)?.snapshot?.sessionId else null
        }
    }

    /** Reads read-ahead metadata without blocking the host event loop. */
    suspend fun readAheadNotes(hostId: String): Map<String, CachedThreadNote>? =
        suspendCancellableCoroutine { continuation ->
            val task = runCatching {
                executor.submit {
                    runCatching {
                        notesOnExecutor(hostId)?.values?.associateBy { it.sessionId }
                    }.fold(
                        onSuccess = { runCatching { if (continuation.isActive) continuation.resume(it) } },
                        onFailure = { runCatching { if (continuation.isActive) continuation.resume(null) } },
                    )
                }
            }.getOrNull()
            if (task == null) {
                continuation.resume(null)
            } else {
                continuation.invokeOnCancellation { task.cancel(false) }
            }
        }

    /** Host-side cache metadata. Null means the saved state could not be read safely. */
    fun notes(hostId: String): Map<String, CachedThreadNote>? =
        runCatching {
            executor.submit<Map<String, CachedThreadNote>?> {
                notesOnExecutor(hostId)?.values?.associateBy { it.sessionId }
            }.get()
        }.getOrNull()

    /** Marks which read-ahead threads still belong to the host's likely-to-open set. */
    fun expect(sessionIds: List<String>, hostId: String) {
        synchronized(lock) { expectedThreads[hostId] = sessionIds.mapTo(hashSetOf(), ::hashId) }
    }

    /** Captures a cache generation before a host snapshot is requested. */
    fun reading(sessionId: String, hostId: String): ReadAheadRead {
        val file = threadFile(sessionId, hostId)
        return synchronized(lock) {
            ReadAheadRead(
                file,
                hostId,
                generations[hostId] ?: 0,
                readAheadEpochs[hostId] ?: 0,
                cleared,
                changes[file] ?: 0,
                sessionId,
            )
        }
    }

    /** Voids snapshots already requested without disturbing threads saved by opened sessions. */
    fun cancelReadAhead(hostId: String) {
        synchronized(lock) { readAheadEpochs[hostId] = (readAheadEpochs[hostId] ?: 0) + 1 }
    }

    /** Saves only if the session cache has not been opened, removed, or cleared since [reading]. */
    fun saveReadAhead(
        thread: ThreadState,
        summary: SessionSummary,
        hostId: String,
        reading: ReadAheadRead = reading(summary.id, hostId),
    ): Boolean {
        if (summary.id != reading.sessionId || reading.hostId != hostId) return false
        val cached = trimmed(thread.cacheSnapshot(limits.entriesPerThread), nowMs(), rememberEntrySizes = false) ?: return false
        val note = CachedThreadNote.from(cached, summary, isReadAhead = true) ?: return false
        return runCatching {
            executor.submit<Boolean> { writeReadAhead(cached, note, reading) }.get()
        }.getOrDefault(false)
    }

    /** Writes read-ahead snapshots on the cache's serialized writer without blocking its caller. */
    suspend fun saveReadAheadAsync(
        thread: ThreadState,
        summary: SessionSummary,
        hostId: String,
        reading: ReadAheadRead,
    ): Boolean {
        if (summary.id != reading.sessionId || reading.hostId != hostId) return false
        return suspendCancellableCoroutine { continuation ->
            val task = runCatching {
                executor.submit {
                    runCatching {
                        val cached = trimmed(thread.cacheSnapshot(limits.entriesPerThread), nowMs(), rememberEntrySizes = false)
                        val note = cached?.let { CachedThreadNote.from(it, summary, isReadAhead = true) }
                        cached != null && note != null && writeReadAhead(cached, note, reading)
                    }.fold(
                        onSuccess = { runCatching { if (continuation.isActive) continuation.resume(it) } },
                        onFailure = { runCatching { if (continuation.isActive) continuation.resume(false) } },
                    )
                }
            }.getOrNull()
            if (task == null) {
                continuation.resume(false)
            } else {
                continuation.invokeOnCancellation { task.cancel(false) }
            }
        }
    }

    class ReadAheadRead internal constructor(
        internal val file: File,
        val hostId: String,
        internal val generation: Int,
        internal val readAheadEpoch: Int,
        internal val cleared: Int,
        internal val change: Int,
        val sessionId: String,
    )

    private fun notesOnExecutor(hostId: String): Map<String, CachedThreadNote>? {
        synchronized(lock) { notesCache[hostId]?.let { return it } }
        val sidecar = notesFile(hostId)
        val saved = if (!sidecar.exists()) {
            emptyMap()
        } else {
            readFile<Map<String, CachedThreadNote>>(sidecar) ?: return null
        }
        val directory = threadsFolder(hostId)
        if (!directory.exists()) {
            if (sidecar.exists() && saved.isNotEmpty()) return keepNotes(hostId, emptyMap())
            synchronized(lock) { notesCache[hostId] = emptyMap() }
            return emptyMap()
        }
        if (!directory.isDirectory) return null
        val files = directory.listFiles() ?: return null
        val notes = linkedMapOf<String, CachedThreadNote>()
        for (file in files.filter { it.isFile && it.extension == "json" }) {
            val name = file.nameWithoutExtension
            val existing = saved[name]
            if (existing != null) {
                notes[name] = existing
                continue
            }
            val text = try {
                if (!file.exists()) continue
                readTextForTest?.invoke(file) ?: file.readText(Charsets.UTF_8)
            } catch (_: IOException) {
                val gone = try {
                    !file.exists()
                } catch (_: Throwable) {
                    false
                }
                if (gone) continue
                return null
            } catch (_: Throwable) {
                return null
            }
            val note = try {
                onBeforeDecodeThreadForTest?.invoke(file)
                val decoded = ModelJson.decodeFromString<Envelope<CachedThread>>(text)
                if (decoded.version == 1) CachedThreadNote.from(decoded.content) else null
            } catch (_: IllegalArgumentException) {
                null
            } catch (_: Throwable) {
                return null
            }
            if (note != null) notes[name] = note
        }
        return if (notes != saved) keepNotes(hostId, notes) else {
            synchronized(lock) { notesCache[hostId] = notes }
            notes
        }
    }

    private fun keepNotes(hostId: String, notes: Map<String, CachedThreadNote>): Map<String, CachedThreadNote>? {
        val file = notesFile(hostId)
        val skip = synchronized(lock) {
            if (isStopped) return null
            notesCache[hostId] == notes && file.isFile
        }
        if (skip) return notes
        return runCatching {
            writeAtomic(file, ModelJson.encodeToString(Envelope(version = 1, content = notes)))
            synchronized(lock) { notesCache[hostId] = notes }
            notes
        }.getOrNull()
    }

    /** Must be called while holding [lock]. */
    private fun isReadAheadCurrentLocked(reading: ReadAheadRead): Boolean =
        !isStopped &&
            (generations[reading.hostId] ?: 0) == reading.generation &&
            (readAheadEpochs[reading.hostId] ?: 0) == reading.readAheadEpoch &&
            cleared == reading.cleared &&
            (changes[reading.file] ?: 0) == reading.change

    private fun writeReadAhead(cached: CachedThread, note: CachedThreadNote, reading: ReadAheadRead): Boolean {
        val saved = cached.copy(savedAt = nowMs())
        val name = hashId(note.sessionId)
        val (current, pendingSavedAt) = synchronized(lock) {
            isReadAheadCurrentLocked(reading) to
                pending[reading.file]?.takeIf { it.change == reading.change }?.content?.savedAt
        }
        if (!current) return false
        val loadedNotes = notesOnExecutor(reading.hostId)
        onAfterReadAheadNotesForTest?.invoke()
        val notes = loadedNotes ?: run {
            if (!reading.file.exists() && synchronized(lock) { isReadAheadCurrentLocked(reading) }) {
                readAheadWritesForTest += 1
                runCatching {
                    writeAtomic(reading.file, ModelJson.encodeToString(Envelope(version = 1, content = saved)))
                    reading.file.setLastModified(saved.savedAt)
                }
            }
            return false
        }
        val existingNote = notes[name]
        val openedAt = pendingSavedAt ?: reading.file.takeIf { it.exists() }?.lastModified() ?: 0L
        val wasOpened = existingNote?.isReadAhead == false || pendingSavedAt != null
        val fileDate = if (wasOpened) {
            openedAt
        } else {
            lastReadAheadAt = maxOf(lastReadAheadAt + 1L, nowMs())
            lastReadAheadAt
        }
        if (synchronized(lock) { !isReadAheadCurrentLocked(reading) }) return false
        readAheadWritesForTest += 1
        writeAtomic(reading.file, ModelJson.encodeToString(Envelope(version = 1, content = saved)))
        reading.file.setLastModified(fileDate)
        val savedNote = if (wasOpened) note.copy(isReadAhead = false) else note
        val updated = notes.toMutableMap().apply { put(name, savedNote) }
        val deleted = evictThreads(reading.hostId, updated)
        val finalNotes = if (deleted.isEmpty()) updated else updated - deleted.toSet()
        keepNotes(reading.hostId, finalNotes) ?: return false
        synchronized(lock) {
            if (pending[reading.file]?.change == reading.change) pending.remove(reading.file)
        }
        return name in finalNotes
    }

    /** Keeps a Bot's avatar file beside its computer's saved lists for the next launch. */
    fun saveAvatar(data: ByteArray, file: String, botId: String, hostId: String) {
        if (data.isEmpty() || data.size > MAX_AVATAR_FILE_BYTES) return
        val copy = data.copyOf()
        val target = avatarFile(file, botId, hostId)
        val (generation, savedCleared) = synchronized(lock) {
            (generations[hostId] ?: 0) to cleared
        }
        executor.execute {
            val stillValid = synchronized(lock) {
                !isStopped && (generations[hostId] ?: 0) == generation && cleared == savedCleared
            }
            if (!stillValid) return@execute
            runCatching { writeBytesAtomically(copy, target) }
        }
    }

    /** Deletes a Bot's avatar files except [except], the ones its avatar still uses. */
    fun removeAvatars(botId: String, hostId: String, except: Set<String> = emptySet()) {
        val target = avatarFolder(botId, hostId)
        val keptNames = except.mapTo(HashSet(except.size)) { hashId(it) }
        executor.execute {
            if (synchronized(lock) { isStopped } || !target.isDirectory) return@execute
            val children = target.listFiles() ?: return@execute
            for (child in children) {
                if (child.name !in keptNames) {
                    child.deleteRecursively()
                }
            }
            if (target.listFiles()?.isEmpty() == true) {
                target.delete()
            }
        }
    }

    private fun put(content: Content, file: File, hostId: String) {
        synchronized(lock) {
            val now = nowMs()
            if (firstDirtyAtMs == 0L) {
                firstDirtyAtMs = now
            }
            val change = (changes[file] ?: 0) + 1
            changes[file] = change
            pending[file] = Pending(
                hostId = hostId,
                generation = generations[hostId] ?: 0,
                cleared = cleared,
                change = change,
                content = content,
            )
            val effectiveMaxWait = maxWaitMillis.coerceAtLeast(delayMillis)
            val remainingMax = (firstDirtyAtMs + effectiveMaxWait - now).coerceAtLeast(0L)
            val waitMs = minOf(delayMillis, remainingMax)
            scheduledTask?.cancel(false)
            scheduledTask = executor.schedule({ writePending() }, waitMs, TimeUnit.MILLISECONDS)
        }
    }

    /** 异步立即将待写数据刷入磁盘（例如应用切到后台前调用）。 */
    fun flush() {
        synchronized(lock) {
            scheduledTask?.cancel(false)
            scheduledTask = null
        }
        executor.execute { writePending() }
    }

    /** 同步将待写数据刷入磁盘并等待完成（便于测试和退出前落盘）。 */
    fun flushNow() {
        synchronized(lock) {
            scheduledTask?.cancel(false)
            scheduledTask = null
        }
        executor.submit { writePending() }.get()
    }

    /** Deletes only these sessions and invalidates writes already queued for their files. */
    fun remove(sessionIds: Iterable<String>, hostId: String) {
        val files = sessionIds.map { threadFile(it, hostId) }.distinct()
        if (files.isEmpty()) return
        synchronized(lock) {
            for (file in files) {
                pending.remove(file)
                changes[file] = (changes[file] ?: 0) + 1
            }
            if (pending.isEmpty()) {
                scheduledTask?.cancel(false)
                scheduledTask = null
                firstDirtyAtMs = 0L
            }
        }
        executor.execute {
            if (synchronized(lock) { isStopped }) return@execute
            val deleted = mutableSetOf<String>()
            for (file in files) {
                if (!file.exists() || file.delete()) deleted += file.nameWithoutExtension
            }
            val notes = notesOnExecutor(hostId) ?: return@execute
            val remaining = notes - deleted
            if (remaining.size != notes.size) keepNotes(hostId, remaining)
        }
    }

    /** 删除指定主机的所有磁盘缓存与待写队列项。 */
    fun remove(hostId: String) {
        synchronized(lock) {
            expireUsageLocked(hostId)
            generations[hostId] = (generations[hostId] ?: 0) + 1
            readAheadEpochs[hostId] = (readAheadEpochs[hostId] ?: 0) + 1
            pending.entries.removeAll { it.value.hostId == hostId }
            notesCache.remove(hostId)
            expectedThreads.remove(hostId)
            if (pending.isEmpty()) {
                scheduledTask?.cancel(false)
                scheduledTask = null
                firstDirtyAtMs = 0L
            }
        }
        synchronized(sizeCacheLock) { entryByteSizes.clear() }
        val target = hostFolder(hostId)
        executor.submit {
            if (target.exists() && !target.deleteRecursively()) invalidateUsage(target)
            synchronized(lock) { notesCache.remove(hostId) }
        }.get()
    }

    /** 清空全部主机的缓存文件与待写队列。 */
    fun removeAll() {
        synchronized(lock) {
            expireUsageLocked(null)
            cleared += 1
            pending.clear()
            notesCache.clear()
            expectedThreads.clear()
            scheduledTask?.cancel(false)
            scheduledTask = null
            firstDirtyAtMs = 0L
        }
        synchronized(sizeCacheLock) { entryByteSizes.clear() }
        executor.submit {
            if (folder.exists() && !folder.deleteRecursively()) invalidateUsage(folder)
            synchronized(lock) { notesCache.clear() }
        }.get()
    }

    /** Keeps what is yet to be written, and all that comes later, off the disk, as the folder is about to go. */
    fun stopWriting() {
        synchronized(lock) { isStopped = true }
        // A write under way ends first.
        executor.submit {}.get()
    }

    /** 计算缓存目录当前占用的总字节数。 */
    fun size(): Long {
        if (!folder.exists()) return 0L
        return folder.walkTopDown().filter { it.isFile }.sumOf { it.length() }
    }

    /** 关闭内部写盘线程（可选生命周期回收）。 */
    fun close() {
        flushNow()
        executor.shutdown()
    }

    private fun writePending() {
        val work: List<Pair<File, Pending>> = synchronized(lock) {
            scheduledTask = null
            firstDirtyAtMs = 0L
            val snapshot = if (isStopped) emptyList() else pending.entries.map { it.key to it.value }
            pending.clear()
            snapshot
        }
        // 按保存时间升序写盘，保证文件修改时间与保存顺序一致
        for ((file, item) in work.sortedBy { it.second.content.savedAt }) {
            val current = synchronized(lock) {
                !isStopped &&
                    (generations[item.hostId] ?: 0) == item.generation &&
                    cleared == item.cleared &&
                    (changes[file] ?: 0) == item.change
            }
            if (!current) continue
            if (item.content is Content.Thread && item.content.shouldWrite?.invoke() == false) continue
            val ok = runCatching { writeSingle(item.content, file, item.hostId) }.isSuccess
            if (!ok) {
                synchronized(lock) {
                    if (!isStopped &&
                        pending[file] == null &&
                        (generations[item.hostId] ?: 0) == item.generation &&
                        cleared == item.cleared &&
                        (changes[file] ?: 0) == item.change
                    ) {
                        pending[file] = item
                    }
                }
            }
        }
    }

    private fun writeSingle(content: Content, file: File, hostId: String) {
        var writtenThread: CachedThread? = null
        val jsonText = when (content) {
            is Content.Lists -> ModelJson.encodeToString(Envelope(version = 1, content = content.lists))
            is Content.Thread -> {
                val cached = trimmed(content.snapshot, content.savedAt) ?: run {
                    val deleted = !file.exists() || file.delete()
                    if (deleted) {
                        val notes = notesOnExecutor(hostId)
                        if (notes != null && file.nameWithoutExtension in notes) {
                            keepNotes(hostId, notes - file.nameWithoutExtension)
                        }
                    }
                    return
                }
                writtenThread = cached
                ModelJson.encodeToString(Envelope(version = 1, content = cached))
            }
        }
        writeAtomic(file, jsonText)
        if (content is Content.Thread) {
            file.setLastModified(content.savedAt)
            val existing = notesOnExecutor(hostId)
            if (existing != null) {
                val note = writtenThread?.let { CachedThreadNote.from(it) }
                val notes = existing.toMutableMap()
                if (note == null) notes.remove(file.nameWithoutExtension) else notes[file.nameWithoutExtension] = note
                val deleted = evictThreads(hostId, notes)
                val finalNotes = if (deleted.isEmpty()) notes else notes - deleted.toSet()
                keepNotes(hostId, finalNotes)
            }
        }
    }

    private fun writeAtomic(file: File, jsonText: String) =
        writeBytesAtomically(jsonText.toByteArray(Charsets.UTF_8), file)

    private fun writeBytesAtomically(bytes: ByteArray, file: File) {
        val parent = file.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()
        val tmp = File(parent, "${file.name}.tmp")
        tmp.writeBytes(bytes)
        runCatching {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        }.recoverCatching {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }.getOrThrow()
    }

    /** 从对话末尾倒序截取满足条数与字节数上限的连续条目；若有条目但一条都放不下则返回 null。 */
    private fun trimmed(
        snapshot: ThreadCacheSnapshot,
        savedAt: Long,
        rememberEntrySizes: Boolean = true,
    ): CachedThread? {
        val selected = ArrayList<JsonObject>(minOf(snapshot.entriesNewestFirst.size, limits.entriesPerThread))
        var bytes = 0
        for ((id, entry) in snapshot.entriesNewestFirst) {
            if (selected.size >= limits.entriesPerThread) break
            val size = encodedEntryBytes(id, entry, rememberEntrySizes)
            if (bytes + size > limits.bytesPerThread) break
            bytes += size
            selected.add(entry)
        }
        if (selected.isEmpty() && snapshot.totalEntries > 0) return null
        return CachedThread(
            savedAt = savedAt,
            session = snapshot.sessionJson,
            entries = selected.asReversed(),
        )
    }

    /** 查询或计算单条原始 JSON 的 UTF-8 序列化字节数；未变更条目按引用直接命中缓存。 */
    private fun encodedEntryBytes(id: String, entry: JsonObject, remember: Boolean): Int {
        if (remember) {
            synchronized(sizeCacheLock) {
                val cached = entryByteSizes[id]
                if (cached != null && cached.first === entry) return cached.second
            }
        }
        val computed = ModelJson.encodeToString(entry).toByteArray(Charsets.UTF_8).size
        if (remember) {
            synchronized(sizeCacheLock) {
                encodedEntryCountForTest += 1
                entryByteSizes[id] = entry to computed
            }
        }
        return computed
    }

    private fun evictThreads(hostId: String, notes: Map<String, CachedThreadNote>): List<String> {
        val directory = threadsFolder(hostId)
        if (!directory.isDirectory) return emptyList()
        val files = directory.listFiles() ?: return emptyList()
        val openedLimit = limits.threadsPerHost.coerceAtLeast(0)
        val aheadLimit = limits.threadsAheadPerHost.coerceAtLeast(0)
        val threads = files.filter { it.isFile && it.extension == "json" }
        if (threads.size <= minOf(openedLimit, aheadLimit)) return emptyList()
        val known = threads.filter { it.canRead() && it.nameWithoutExtension in notes }
        val opened = known.filter { notes[it.nameWithoutExtension]?.isReadAhead == false }
            .sortedByDescending { it.lastModified() }
        val expected = synchronized(lock) { expectedThreads[hostId].orEmpty() }
        val deleted = mutableListOf<String>()
        val aheadCandidates = mutableListOf<File>()
        for (file in opened.drop(openedLimit)) {
            if (file.nameWithoutExtension in expected) {
                aheadCandidates += file
            } else if (file.delete()) {
                deleted += file.nameWithoutExtension
            }
        }
        aheadCandidates += known.filter { notes[it.nameWithoutExtension]?.isReadAhead == true }
        val sortedAhead = aheadCandidates.sortedWith(
            compareByDescending<File> { it.nameWithoutExtension in expected }
                .thenByDescending { notes[it.nameWithoutExtension]?.updatedAt ?: Double.NEGATIVE_INFINITY }
                .thenByDescending { it.lastModified() },
        )
        for (file in sortedAhead.drop(aheadLimit)) {
            if (file.delete()) deleted += file.nameWithoutExtension
        }
        return deleted
    }

    private fun hostFolder(hostId: String): File = File(folder, hashId(hostId))
    private fun listsFile(hostId: String): File = File(hostFolder(hostId), "lists.json")
    private fun threadFile(sessionId: String, hostId: String): File =
        File(File(hostFolder(hostId), "threads"), "${hashId(sessionId)}.json")
    private fun avatarFolder(botId: String, hostId: String): File =
        File(File(hostFolder(hostId), "avatars"), hashId(botId))
    private fun avatarFile(file: String, botId: String, hostId: String): File =
        File(avatarFolder(botId, hostId), hashId(file))

    private fun notesFile(hostId: String): File = File(hostFolder(hostId), "threads.json")
    private fun threadsFolder(hostId: String): File = File(hostFolder(hostId), "threads")

    internal fun threadFileForTest(sessionId: String, hostId: String): File = threadFile(sessionId, hostId)
    internal fun notesFileForTest(hostId: String): File = notesFile(hostId)
    internal fun forgetNotesForTest(hostId: String) { synchronized(lock) { notesCache.remove(hostId) } }
    internal fun hostGenerationForTest(hostId: String): Int = synchronized(lock) { generations[hostId] ?: 0 }

    companion object {
        private const val MAX_CACHED_ENTRY_SIZES = 2_048
        private const val MAX_AVATAR_FILE_BYTES = 6L * 1024 * 1024

        /** 取 SHA-256 前 16 字节的 32 位十六进制串作为安全文件名。 */
        internal fun hashId(id: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(id.toByteArray(Charsets.UTF_8))
            val sb = StringBuilder(32)
            for (i in 0 until 16) {
                val v = digest[i].toInt() and 0xFF
                sb.append(HEX[v ushr 4])
                sb.append(HEX[v and 0x0F])
            }
            return sb.toString()
        }

        private const val HEX = "0123456789abcdef"
    }
}
