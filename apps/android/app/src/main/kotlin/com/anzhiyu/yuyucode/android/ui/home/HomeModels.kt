package com.anzhiyu.yuyucode.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DashedFolderMark
import com.anzhiyu.yuyucode.android.ui.common.YuyuRaise
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.ProjectIconMark
import com.anzhiyu.yuyucode.android.ui.common.SegmentStepState
import com.anzhiyu.yuyucode.android.ui.common.yuyuRaised
import com.anzhiyu.yuyucode.android.ui.composer.localizedPlanLimitLabel
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.HOME_TREE_ROWS_SHOWN
import com.anzhiyu.yuyucode.kit.model.HomeSortableProject
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.ProjectSessionOrder
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepLook
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.inWorkflowHistory
import com.anzhiyu.yuyucode.kit.model.limitHomeTreeRows
import com.anzhiyu.yuyucode.kit.model.look
import com.anzhiyu.yuyucode.kit.model.pairedWorkflows
import com.anzhiyu.yuyucode.kit.yuyu.shownError
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// ============================================================================
// Pure Home domain models (1:1 with iOS HomeProjects.swift, HomeBotsSection.swift, RunLine.swift)
// ============================================================================

/** Pair of a Bot and its home host for Home's horizontal Bots strip. */
@Immutable
internal data class HomeBotItem(
    val host: HostModel,
    val hostState: HostUiState,
    val bot: BotView,
) {
    val key: String get() = "${host.id}/${bot.id}"
}

/**
 * Ordering logic for Home's horizontal Bots strip (matches iOS `HomeBotOrder`). Each computer keeps
 * the order of its own Bots, which every device follows; how several computers' Bots mix is this
 * device's own, as is the whole order of a computer from before it kept one.
 */
object HomeBotOrder {
    /** [items] as [savedOrder] mixes them, each computer's in the order it keeps, personal ones first. */
    internal fun shown(items: List<HomeBotItem>, savedOrder: List<String>): List<HomeBotItem> {
        val mixed = ordered(items, savedOrder, { it.key }, { it.bot.createdAt }).toMutableList()
        for ((hostId, own) in items.groupBy { it.host.id }) {
            val kept = own.first().hostState.botOrder?.takeIf { it.isNotEmpty() } ?: continue
            val placed = ordered(own, kept, { it.bot.id }, { it.bot.createdAt }).iterator()
            for (slot in mixed.indices) {
                if (mixed[slot].host.id == hostId) mixed[slot] = placed.next()
            }
        }
        return mixed.sortedBy { !it.hostState.isPersonalBot(it.bot.id) }
    }

    /** Tells the computer whose Bots [savedOrder] puts in another order than the one [shown]. */
    internal fun send(savedOrder: List<String>, shown: List<HomeBotItem>) {
        for (own in shown.groupBy { it.host.id }.values) {
            val host = own.first().host
            val ids = host.ownBotOrder(savedOrder)
            if (ids != own.map { it.bot.id }) host.setBotOrder(ids)
        }
    }

    /** Items placed in [savedOrder] come first in that order; the rest follow, oldest-created first. */
    fun <T> ordered(
        items: List<T>,
        savedOrder: List<String>,
        keyOf: (T) -> String,
        createdAtOf: (T) -> Double,
        isPersonalOf: (T) -> Boolean = { false },
    ): List<T> {
        val rank = HashMap<String, Int>()
        savedOrder.forEachIndexed { idx, id -> rank.putIfAbsent(id, idx) }
        return items.sortedWith { a, b ->
            val pa = isPersonalOf(a)
            val pb = isPersonalOf(b)
            if (pa != pb) return@sortedWith if (pa) -1 else 1
            val ka = keyOf(a)
            val kb = keyOf(b)
            val ra = rank[ka]
            val rb = rank[kb]
            when {
                ra != null && rb != null -> ra.compareTo(rb)
                ra != null -> -1
                rb != null -> 1
                else -> {
                    val ca = createdAtOf(a)
                    val cb = createdAtOf(b)
                    if (ca != cb) ca.compareTo(cb) else ka.compareTo(kb)
                }
            }
        }
    }

    /** Moves [movingKey] to [targetKey]'s slot within [shownKeys] while keeping hidden-host Bots in place. */
    fun move(
        movingKey: String,
        targetKey: String,
        shownKeys: List<String>,
        savedOrder: List<String>,
    ): List<String>? {
        val order = shownKeys.toMutableList()
        val from = order.indexOf(movingKey)
        val to = order.indexOf(targetKey)
        if (from < 0 || to < 0 || from == to) return null
        order.removeAt(from)
        order.add(to, movingKey)

        val all = savedOrder.toMutableList()
        for (id in shownKeys) {
            if (id !in all) all.add(id)
        }
        val shownSet = order.toSet()
        val next = order.iterator()
        for (i in all.indices) {
            if (all[i] in shownSet && next.hasNext()) {
                all[i] = next.next()
            }
        }
        return all
    }
}

/** Live plan-step progress for a single running session on a Home project row. */
@Immutable
internal data class HomeRunPlan(
    val done: Int,
    val total: Int,
    val number: Int,
)

internal fun SessionSummary.activeRunPlan(): HomeRunPlan? {
    val p = plan ?: return null
    if (p.total <= 0 || p.done >= p.total) return null
    val num = (p.current?.index ?: (p.total - 1)) + 1
    return HomeRunPlan(done = p.done, total = p.total, number = num.coerceIn(1, p.total))
}

/**
 * One stable project row on Home: either a non-archived [Project] on a computer, or that
 * computer's `No project` scratch group (`project == null`).
 */
@Immutable
internal data class HomeProject(
    val host: HostModel,
    val hostState: HostUiState,
    /** Null for No project (scratch sessions). */
    val project: Project?,
    /** Top-level sessions & tasks ordered latest activity first. */
    val nodes: List<HomeNode>,
    /** Whether this project had any live nodes before pinned items were lifted into Pinned. */
    val hasUnliftedNodes: Boolean = nodes.isNotEmpty(),
    /** Its workflows that were stopped, or whose result went back, the latest first. */
    val history: List<TaskSummary> = emptyList(),
) {
    val id: String = "${host.id}/${project?.path ?: ":none"}"

    val displayName: String get() = project?.name ?: YuyuStrings.t("No project")

    /** 用于排序比较的纯文本名称（无项目返回空串，由 `isNoProject` 决定归位）。 */
    val sortName: String get() = project?.name.orEmpty()

    /** Pin timestamp (ms) for this project or No project; null when unpinned. */
    val pinnedAt: Double? get() = if (project != null) project.pinnedAt else hostState.noProject?.pinnedAt

    /** Pin scope (`"sidebar"` for global; absent/other means on its computer). */
    val pinScope: PinScope? get() = if (project != null) project.pinScope else hostState.noProject?.pinScope

    /** Whether this project (or No project) is pinned at any place. */
    val isPinned: Boolean get() = pinnedAt != null

    /** Whether this project (or No project) is pinned globally in Pinned. */
    val isPinnedGlobally: Boolean get() = pinnedAt != null && pinScope == PinScope.SIDEBAR

    /** Whether this project (or No project) is pinned on its computer. */
    val isPinnedOnComputer: Boolean get() = pinnedAt != null && pinScope != PinScope.SIDEBAR

    /** Returns a copy excluding sessions/tasks already lifted into Pinned or computer-pinned. */
    fun withoutNodes(liftedNodeKeys: Set<String>): HomeProject {
        if (liftedNodeKeys.isEmpty() || nodes.none { it.stableListKey in liftedNodeKeys }) return this
        return copy(
            nodes = nodes.filterNot { it.stableListKey in liftedNodeKeys },
            hasUnliftedNodes = hasUnliftedNodes,
        )
    }

    /** Archived session count for this project (or No project). */
    val archivedCount: Int by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val currentProject = project
        if (currentProject == null) {
            hostState.archivedSessions.count { it.scratch }
        } else {
            val ownedKeys = projectOwnedNormalizedPathKeys(currentProject)
            hostState.archivedSessions.count { s ->
                !s.scratch && (
                    normalizeProjectPathKey(s.projectPath) in ownedKeys ||
                        (s.projectOwner?.let { normalizeProjectPathKey(it) in ownedKeys } == true)
                    )
            }
        }
    }

    /** Per-project (or No project) session sort saved on the host. */
    val currentSessionSort: SessionSort
        get() = (if (project == null) hostState.noProject?.sessionSort else project.sessionSort)
            ?: SessionSort.ACTIVITY

    /** Whether this project has no active sessions or tasks (used by Show/Hide empty projects). */
    val isEmptyProject: Boolean get() = project != null && !hasUnliftedNodes && history.isEmpty()

    /** 构造供 `HomeProjectSorter` 使用的轻量排序描述符（按需惰性缓存）。 */
    val sortable: HomeSortableProject by lazy(LazyThreadSafetyMode.PUBLICATION) {
        HomeSortableProject(
            id = id,
            isNoProject = project == null,
            name = sortName,
            updatedAt = updatedAt,
            isPinned = isPinned,
        )
    }

    /** 当前项目下等待用户响应的请求数量（供折叠后的主机分组头聚合摘要）。 */
    val waitingCount: Int by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val waiting = line as? Line.Waiting ?: return@lazy 0
        var total = 0
        for (node in waiting.nodes) {
            total += maxOf(1, node.requestsCount)
        }
        total
    }

    /** 当前项目下正在运行的会话/任务数量（供折叠后的主机分组头聚合摘要）。 */
    val runningCount: Int by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val running = line as? Line.Running ?: return@lazy 0
        running.nodes.size
    }

    val updatedAt: Double by lazy(LazyThreadSafetyMode.PUBLICATION) {
        nodes.firstOrNull()?.updatedAt ?: project?.lastOpenedAt ?: 0.0
    }

    /** Priority second line for [HomeProjectRow] (matches iOS `HomeProject.Line` 1:1). */
    @Immutable
    sealed class Line {
        @Immutable
        data class Waiting(val nodes: List<HomeNode>) : Line()
        @Immutable
        data class Running(val nodes: List<HomeNode>) : Line()
        @Immutable
        data class Stopped(val node: HomeNode, val summary: SessionSummary) : Line()
        @Immutable
        data class Unread(val node: HomeNode) : Line()
        @Immutable
        data class Latest(val node: HomeNode) : Line()
        data object Empty : Line()
    }

    val line: Line by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val waiting = nodes.filter { it.needsYou }
        if (waiting.isNotEmpty()) return@lazy Line.Waiting(waiting)
        val running = nodes.filter { it.group == HomeGroup.Running }
        if (running.isNotEmpty()) return@lazy Line.Running(running)
        stoppedEntry()?.let { (n, s) -> return@lazy Line.Stopped(n, s) }
        nodes.firstOrNull { it.isUnread }?.let { return@lazy Line.Unread(it) }
        nodes.firstOrNull()?.let { Line.Latest(it) } ?: Line.Empty
    }

    private fun stoppedEntry(): Pair<HomeNode, SessionSummary>? {
        nodes.forEachIndexed { idx, node ->
            val summary = node.session ?: return@forEachIndexed
            val reason = summary.lastTurn?.reason
            if (reason == LastTurn.Reason.LIMIT || reason == LastTurn.Reason.FAILED) {
                if (idx == 0 || summary.attention != SessionAttention.NONE) {
                    return node to summary
                }
            }
        }
        return null
    }

    val unreadSessions: List<SessionSummary>
        get() = buildList {
            for (node in nodes) {
                val main = node.session
                if (main != null && main.attention == SessionAttention.UNREAD) add(main)
                for (child in node.children) {
                    val childSession = child.session
                    if (childSession != null && childSession.attention == SessionAttention.UNREAD) add(childSession)
                }
            }
        }

    val unreadTasks: List<TaskSummary>
        get() = buildList {
            for (node in nodes) {
                val task = node.task
                if (task != null && task.unread) add(task)
            }
        }

    /** 零分配短路判断该项目是否存在未读会话或任务，避免触发临时列表分配。 */
    val hasUnread: Boolean by lazy(LazyThreadSafetyMode.PUBLICATION) {
        for (node in nodes) {
            if (node.isUnread) return@lazy true
        }
        false
    }

    /** Latest session working in the project's primary folder (for opening Files/Changes/Artifacts). */
    val panelSession: SessionSummary? by lazy(LazyThreadSafetyMode.PUBLICATION) {
        var firstSession: SessionSummary? = null
        for (node in nodes) {
            val s = node.session ?: continue
            if (s.worktree == null) return@lazy s
            if (firstSession == null) firstSession = s
        }
        firstSession
    }

    /** 展开树模式按桌面端 `ProjectSessionOrder` 排好的完整根会话列表（惰性缓存，零重复排序）。 */
    val orderedTreeNodes: List<HomeNode> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        if (nodes.isEmpty()) return@lazy emptyList()
        val sort = (if (project == null) hostState.noProject?.sessionSort else project.sessionSort)
            ?: SessionSort.ACTIVITY
        val order = if (project == null) hostState.noProject?.sessionOrder else project.sessionOrder
        val pinnedSort = hostState.noProject?.pinnedSessionSort ?: SessionSort.PIN
        val pinnedOrder = hostState.noProject?.pinnedSessionOrder
        val groups = ProjectSessionOrder.groups(
            items = nodes,
            sort = sort,
            order = order,
            pinnedSort = pinnedSort,
            pinnedOrder = pinnedOrder,
        )
        val ordered = groups.flatMap { it.items }
        if (sort == SessionSort.CUSTOM) ordered
        else pairedWorkflows(ordered, { it.parentId }, { it.task?.takeIf { task -> task.pinnedAt == null } })
    }

    /** 展开树模式按 5 条截断 + waiting/running 保活规则筛出的可见子会话列表（惰性缓存）。 */
    val visibleTreeNodes: List<HomeNode> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        if (orderedTreeNodes.isEmpty()) return@lazy emptyList()
        limitHomeTreeRows(orderedTreeNodes, maxShown = HOME_TREE_ROWS_SHOWN) { node ->
            node.needsYou || node.running
        }
    }

    companion object {
        internal fun orderPinnedProjects(projects: List<Project>, pinnedOrder: List<String>): List<Project> {
            val pinnedRaw = projects.filter { it.pinnedAt != null }
            val pinnedRank = HashMap<String, Int>(pinnedOrder.size * 2)
            pinnedOrder.forEachIndexed { idx, p -> pinnedRank.putIfAbsent(p, idx) }
            return pinnedRaw.sortedWith { a, b ->
                val ra = pinnedRank[a.path]
                val rb = pinnedRank[b.path]
                when {
                    ra != null && rb != null -> if (ra != rb) ra.compareTo(rb) else a.path.compareTo(b.path)
                    ra != null -> -1
                    rb != null -> 1
                    else -> {
                        val ax = a.pinnedAt ?: 0.0
                        val bx = b.pinnedAt ?: 0.0
                        if (ax != bx) ax.compareTo(bx) else a.path.compareTo(b.path)
                    }
                }
            }
        }

        /**
         * 生成单台主机的项目行（共享 [HostHomeDerivedCache]，同一状态快照下零重复建树与排序）。
         */
        fun rowsForHost(host: HostModel, state: HostUiState): List<HomeProject> =
            hostHomeDerivedCache(host, state).projects

        internal fun computeRowsForHost(
            host: HostModel,
            state: HostUiState,
            tree: List<HomeNode>,
        ): List<HomeProject> {
            val activeProjects = LazyListKeyUtils.deduplicateByKey(
                state.projects.filter { it.archivedAt == null },
            ) { normalizeProjectPathKey(it.path).ifEmpty { it.path } }

            // Map every normalized folder path to its owning active project's primary path:
            // primary paths take precedence, followed by explicit extra folders, then discovered repos.
            val ownerByNormPath = HashMap<String, String>(activeProjects.size * 2)
            for (project in activeProjects) {
                val key = normalizeProjectPathKey(project.path)
                if (key.isNotEmpty()) ownerByNormPath[key] = project.path
            }
            for (project in activeProjects) {
                for (folder in project.folders.orEmpty()) {
                    val key = normalizeProjectPathKey(folder)
                    if (key.isNotEmpty()) ownerByNormPath.putIfAbsent(key, project.path)
                }
            }
            for (project in activeProjects) {
                for (repo in project.repositories.orEmpty()) {
                    val key = normalizeProjectPathKey(repo.path)
                    if (key.isNotEmpty()) ownerByNormPath.putIfAbsent(key, project.path)
                }
            }

            // Retain metadata for archived projects so live unarchived sessions still resolve their name/icon.
            val archivedByNormPath = HashMap<String, Project>()
            for (project in state.projects) {
                if (project.archivedAt == null) continue
                val key = normalizeProjectPathKey(project.path)
                if (key.isNotEmpty()) archivedByNormPath.putIfAbsent(key, project)
                for (folder in project.folders.orEmpty()) {
                    val fKey = normalizeProjectPathKey(folder)
                    if (fKey.isNotEmpty()) archivedByNormPath.putIfAbsent(fKey, project)
                }
            }

            val byPath = HashMap<String, MutableList<HomeNode>>()
            val unmatchedByNormKey = LinkedHashMap<String, Pair<String, MutableList<HomeNode>>>()
            val scratch = mutableListOf<HomeNode>()
            val sessions = state.sessions.associateBy { it.id }
            for (node in tree) {
                if (node.scratch) {
                    scratch.add(node)
                    continue
                }
                val source = sessions[node.task?.from?.sessionId]
                val path = source?.projectPath ?: node.projectPath
                val projectOwner = source?.projectOwner ?: node.projectOwner
                val normPath = normalizeProjectPathKey(path)
                val normOwner = projectOwner?.let { normalizeProjectPathKey(it) }.orEmpty()
                val ownerPrimaryPath = ownerByNormPath[normPath] ?: ownerByNormPath[normOwner]
                if (ownerPrimaryPath != null) {
                    byPath.getOrPut(ownerPrimaryPath) { mutableListOf() }.add(node)
                } else {
                    val preferredRaw = projectOwner?.takeIf { it.isNotBlank() }
                        ?: path.takeIf { it.isNotBlank() }
                    val fallbackNormKey = normOwner.ifEmpty { normPath }
                    if (preferredRaw != null && fallbackNormKey.isNotEmpty()) {
                        val bucket = unmatchedByNormKey.getOrPut(fallbackNormKey) {
                            preferredRaw to mutableListOf()
                        }
                        bucket.second.add(node)
                    } else {
                        scratch.add(node)
                    }
                }
            }

            // While projects.list is loading, keep the record with its conversation's fallback row. That of an
            // archived project stays with the project, out of sight, also while no row stands for it.
            val history = state.tasks.filter { it.archivedAt == null && it.inWorkflowHistory(sessions) }
                .sortedByDescending { it.endedAt ?: it.updatedAt }.groupBy { task ->
                    val source = sessions[task.from?.sessionId]
                    if (source?.scratch == true) return@groupBy null
                    val path = normalizeProjectPathKey(source?.projectPath ?: task.projectPath)
                    val owner = source?.projectOwner?.let(::normalizeProjectPathKey).orEmpty()
                    ownerByNormPath[path] ?: ownerByNormPath[owner] ?: unmatchedByNormKey[owner.ifEmpty { path }]?.first
                        ?: (archivedByNormPath[path] ?: archivedByNormPath[owner])?.path
                }
            fun ordered(nodes: List<HomeNode>) = pairedWorkflows(
                nodes.sortedWith(latestFirst), { it.parentId }, { it.task?.takeIf { task -> task.pinnedAt == null } },
            )
            val out = ArrayList<HomeProject>(activeProjects.size + unmatchedByNormKey.size + 1)
            if (scratch.isNotEmpty() || history.containsKey(null) || state.noProject?.pinnedAt != null) {
                out.add(
                    HomeProject(
                        host = host,
                        hostState = state,
                        project = null,
                        nodes = ordered(scratch),
                        history = history[null].orEmpty(),
                    ),
                )
            }
            val pinned = orderPinnedProjects(activeProjects, state.noProject?.pinnedProjectOrder.orEmpty())
            val unpinned = activeProjects.filter { it.pinnedAt == null }
            for (project in pinned + unpinned) {
                val list = ordered(byPath[project.path].orEmpty())
                out.add(HomeProject(host = host, hostState = state, project = project, nodes = list, history = history[project.path].orEmpty()))
            }

            // Include fallback rows for live non-scratch sessions whose project is not yet in
            // active projects (e.g. sessions arrived before projects.list, or unregistered folder),
            // keeping Home consistent with the computer's All sessions list.
            if (unmatchedByNormKey.isNotEmpty()) {
                val fallbacks = unmatchedByNormKey.entries.map { (normKey, entry) ->
                    val (rawPath, nodes) = entry
                    val sortedNodes = ordered(nodes)
                    val archivedMatch = archivedByNormPath[normKey]
                    val fallbackProject = if (archivedMatch != null) {
                        archivedMatch.copy(archivedAt = null)
                    } else {
                        Project(
                            path = rawPath,
                            name = state.projectName(rawPath),
                            lastOpenedAt = sortedNodes.firstOrNull()?.updatedAt ?: 0.0,
                        )
                    }
                    HomeProject(
                        host = host,
                        hostState = state,
                        project = fallbackProject,
                        nodes = sortedNodes,
                        history = history[rawPath].orEmpty(),
                    )
                }.sortedWith(
                    compareByDescending<HomeProject> { it.updatedAt }
                        .thenBy { it.project?.path.orEmpty() },
                )
                out.addAll(fallbacks)
            }
            return out
        }

        /**
         * 生成全部主机的平展项目行：`No project` 行在前，随后按主机顺序拼接各主机未归档项目。
         */
        fun rows(hostPairs: List<Pair<HostModel, HostUiState>>): List<HomeProject> {
            val loose = mutableListOf<HomeProject>()
            val placed = mutableListOf<HomeProject>()
            for ((host, state) in hostPairs) {
                for (item in rowsForHost(host, state)) {
                    if (item.project == null) loose.add(item) else placed.add(item)
                }
            }
            return loose + placed
        }

        private val latestFirst = Comparator<HomeNode> { a, b ->
            if (a.updatedAt != b.updatedAt) b.updatedAt.compareTo(a.updatedAt) else a.id.compareTo(b.id)
        }
    }
}

/**
 * Normalizes a POSIX or Windows project path for cross-field matching (`project.path`,
 * `project.folders`, `project.repositories`, `session.projectPath`, and `session.projectOwner`).
 */
internal fun normalizeProjectPathKey(path: String): String {
    val trimmed = path.trim()
    if (trimmed.isEmpty()) return ""
    val isWindows = (trimmed.length >= 2 && trimmed[1] == ':' && trimmed[0].isLetter()) ||
        trimmed.startsWith("\\\\") ||
        ('\\' in trimmed && !trimmed.startsWith("/"))
    if (isWindows) {
        val unified = trimmed.replace('\\', '/')
        val collapsed = unified.trimEnd('/')
        val base = when {
            collapsed.length == 2 && collapsed[1] == ':' -> "$collapsed/"
            collapsed.isEmpty() -> "/"
            else -> collapsed
        }
        return base.lowercase(Locale.ROOT)
    }
    val collapsed = trimmed.trimEnd('/')
    return collapsed.ifEmpty { "/" }
}

private fun projectOwnedNormalizedPathKeys(project: Project): Set<String> {
    val keys = HashSet<String>()
    normalizeProjectPathKey(project.path).takeIf { it.isNotEmpty() }?.let(keys::add)
    for (folder in project.folders.orEmpty()) {
        normalizeProjectPathKey(folder).takeIf { it.isNotEmpty() }?.let(keys::add)
    }
    for (repo in project.repositories.orEmpty()) {
        normalizeProjectPathKey(repo.path).takeIf { it.isNotEmpty() }?.let(keys::add)
    }
    return keys
}

internal val HomeNode.waitingTitle: String
    get() {
        if (ownWaits) return title
        val askingChild = children.firstOrNull { it.waits }
        return askingChild?.session?.displayTitle ?: title
    }

internal val HomeNode.runningSession: SessionSummary?
    get() {
        if (session != null && session.isWorking) return session
        return children.firstOrNull { it.running }?.session ?: session
    }

// ============================================================================
// Shared UI tiles & formatting helpers (reused across Home, ProjectPage,
// Overview, Search, NewSession, Bots)
// ============================================================================

private val ProjectTileShape = RoundedCornerShape(10.dp)

/** Leading white raised tile for a project (or dashed folder for No project). */
@Composable
internal fun ProjectTile(
    project: Project?,
    size: Dp = 36.dp,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Box(
        modifier = modifier
            .size(size)
            .yuyuRaised(
                raise = YuyuRaise.Card,
                shape = ProjectTileShape,
                fill = colors.card,
                borderColor = colors.line,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (project != null) {
            ProjectIconMark(
                icon = project.icon,
                size = 19.dp,
                imageSize = (size * 0.70f).coerceAtLeast(19.dp),
                isRepository = project.isRepository,
            )
        } else {
            DashedFolderMark(size = 18.dp, color = colors.iconInk)
        }
    }
}

@Composable
internal fun SessionAgentBubble(agentId: String) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(colors.subtle),
        contentAlignment = Alignment.Center,
    ) {
        AgentMark(agentId = agentId, size = 17.dp)
    }
}

internal fun greetingForNow(name: String?): String {
    val hour = LocalTime.now().hour
    val base = when (hour) {
        in 5..11 -> YuyuStrings.t("Good morning")
        in 12..17 -> YuyuStrings.t("Good afternoon")
        in 18..22 -> YuyuStrings.t("Good evening")
        else -> YuyuStrings.t("Up late")
    }
    val clean = name?.trim()?.takeIf { it.isNotEmpty() } ?: return base
    return YuyuStrings.tf("%@, %@", base, clean)
}

/** [away] is a computer out of reach, whose step at work may have moved on. */
internal fun TaskSummary.toSegmentStates(away: Boolean = false): List<SegmentStepState> = steps.map { step ->
    if (step.heldByUser != null) return@map SegmentStepState.Pending
    when (look(step, away)) {
        StepLook.DONE -> SegmentStepState.Done
        StepLook.NOW -> SegmentStepState.Running
        StepLook.WAIT -> SegmentStepState.Waiting
        StepLook.STUCK -> SegmentStepState.Failed
        StepLook.UNSEEN, StepLook.CUT, StepLook.AHEAD -> SegmentStepState.Pending
    }
}

private val RELATIVE_CLOCK_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("HH:mm", Locale.US)
private val RELATIVE_CLOCK_DATE_ZH_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("M月d日", Locale.SIMPLIFIED_CHINESE)
private val RELATIVE_CLOCK_DATE_EN_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d", Locale.US)

@JvmOverloads
internal fun formatRelativeClock(epochMs: Double, nowMs: Long = System.currentTimeMillis()): String {
    if (epochMs <= 0.0) return ""
    val diffSec = ((nowMs - epochMs.toLong()) / 1000L).coerceAtLeast(0L)
    val isZh = YuyuStrings.isChinese()
    return when {
        diffSec < 60L -> YuyuStrings.t("Now")
        diffSec < 3600L -> YuyuStrings.tf("%lld min", diffSec / 60L)
        diffSec < 86_400L -> Instant.ofEpochMilli(epochMs.toLong())
            .atZone(ZoneId.systemDefault())
            .format(RELATIVE_CLOCK_TIME_FORMATTER)
        diffSec < 7 * 86_400L -> YuyuStrings.tf("%lld d", diffSec / 86_400L)
        else -> Instant.ofEpochMilli(epochMs.toLong())
            .atZone(ZoneId.systemDefault())
            .format(if (isZh) RELATIVE_CLOCK_DATE_ZH_FORMATTER else RELATIVE_CLOCK_DATE_EN_FORMATTER)
    }
}

@JvmOverloads
internal fun formatShortAgo(epochMs: Double, nowMs: Long = System.currentTimeMillis()): String {
    if (epochMs <= 0.0) return ""
    val diffSec = ((nowMs - epochMs.toLong()) / 1000L).coerceAtLeast(0L)
    return when {
        diffSec < 60L -> YuyuStrings.t("Now")
        diffSec < 3600L -> YuyuStrings.tf("%lld min", diffSec / 60L)
        diffSec < 86_400L -> YuyuStrings.tf("%lld h", diffSec / 3600L)
        else -> YuyuStrings.tf("%lld d", diffSec / 86_400L)
    }
}

internal fun formatElapsedSince(startedAtMs: Double): String {
    val diffSec = ((System.currentTimeMillis() - startedAtMs.toLong()) / 1000L).coerceAtLeast(0L)
    val mins = diffSec / 60L
    val secs = diffSec % 60L
    val isZh = YuyuStrings.isChinese()
    return when {
        mins >= 60L -> if (isZh) "${mins / 60L} 小时 ${mins % 60L} 分钟" else "${mins / 60L}h ${mins % 60L}m"
        mins > 0L -> if (isZh) "${mins} 分 ${secs} 秒" else "${mins}m ${secs}s"
        else -> if (isZh) "${secs} 秒" else "${secs}s"
    }
}

private val RESET_SAME_DAY_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("HH:mm", Locale.US)
private val RESET_CROSS_DAY_ZH_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("M月d日 HH:mm", Locale.SIMPLIFIED_CHINESE)
private val RESET_CROSS_DAY_EN_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d, HH:mm", Locale.US)

/**
 * Formats a future plan-limit reset timestamp in [zoneId] and the active app locale.
 * Same-day resets format as `HH:mm`; cross-day resets include the localized date and `HH:mm`.
 * Returns `null` when [resetsAtMs] is invalid or not strictly after [nowMs].
 */
internal fun formatLimitResetTime(
    resetsAtMs: Double,
    nowMs: Long = System.currentTimeMillis(),
    zoneId: ZoneId = ZoneId.systemDefault(),
    isChinese: Boolean = YuyuStrings.isChinese(),
): String? {
    if (
        !resetsAtMs.isFinite() ||
        resetsAtMs <= 0.0 ||
        resetsAtMs <= nowMs.toDouble() ||
        resetsAtMs >= Long.MAX_VALUE.toDouble()
    ) {
        return null
    }
    val resetEpochMs = resetsAtMs.toLong()
    if (resetEpochMs <= nowMs) return null
    return runCatching {
        val nowDate = Instant.ofEpochMilli(nowMs).atZone(zoneId).toLocalDate()
        val target = Instant.ofEpochMilli(resetEpochMs).atZone(zoneId)
        val formatter = when {
            target.toLocalDate() == nowDate -> RESET_SAME_DAY_FORMATTER
            isChinese -> RESET_CROSS_DAY_ZH_FORMATTER
            else -> RESET_CROSS_DAY_EN_FORMATTER
        }
        target.format(formatter).takeIf { it.isNotBlank() }
    }.getOrNull()
}

internal fun formatAbnormalTurnLine(
    lastTurn: LastTurn?,
    nowMs: Long = System.currentTimeMillis(),
    zoneId: ZoneId = ZoneId.systemDefault(),
): Pair<String, Boolean>? {
    if (lastTurn == null) return null
    return when (lastTurn.reason) {
        LastTurn.Reason.LIMIT -> {
            val label = lastTurn.limit?.let { localizedPlanLimitLabel(it.label, it.window) }
                ?.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("Subscription plan")
            val reset = lastTurn.limit?.resetsAt
                ?.let { formatLimitResetTime(it, nowMs = nowMs, zoneId = zoneId) }
                ?.takeIf { it.isNotBlank() }
            val text = if (reset != null) {
                YuyuStrings.tf("%@ full until %@", label, reset)
            } else {
                YuyuStrings.tf("%@ limit reached", label)
            }
            text to true
        }
        LastTurn.Reason.FAILED -> {
            val firstLine = lastTurn.shownError?.lineSequence()?.firstOrNull()?.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("The last turn failed")
            firstLine to true
        }
        LastTurn.Reason.CANCELLED -> YuyuStrings.t("Cancelled") to false
        else -> null
    }
}

internal fun formatLimitResetShort(
    resetsAtMs: Double,
    nowMs: Long = System.currentTimeMillis(),
    zoneId: ZoneId = ZoneId.systemDefault(),
): String {
    val target = Instant.ofEpochMilli(resetsAtMs.toLong()).atZone(zoneId)
    val now = Instant.ofEpochMilli(nowMs).atZone(zoneId)
    val isZh = YuyuStrings.isChinese()
    val fmt = when {
        target.toLocalDate() == now.toLocalDate() -> RESET_SAME_DAY_FORMATTER
        isZh -> RESET_CROSS_DAY_ZH_FORMATTER
        else -> RESET_CROSS_DAY_EN_FORMATTER
    }
    return YuyuStrings.tf("resets %@", fmt.format(target))
}
