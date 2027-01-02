package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.neverEqualPolicy
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.home.hasOpenTurn
import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import com.anzhiyu.yuyucode.android.ui.home.isWorking
import com.anzhiyu.yuyucode.android.ui.workflow.conversationRoute
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.OverviewAwayTracker
import com.anzhiyu.yuyucode.kit.model.OverviewBucket as Bucket
import com.anzhiyu.yuyucode.kit.model.OverviewKind
import com.anzhiyu.yuyucode.kit.model.OverviewWaitingKey
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary

private const val BACKGROUNDED_AT = "overview.backgroundedAt"
private const val DISMISSED_BATCH = "overview.dismissedBatchKey"

// Track absence at the app root. Switching between tabs is not an absence.
internal var overviewAway by mutableStateOf(OverviewAwayTracker(), neverEqualPolicy())
    private set

@Composable
internal fun TrackOverviewAbsence(app: AppModel) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val prefs = app.overviewPreferences
    DisposableEffect(lifecycle, prefs, app) {
        val tracker = OverviewAwayTracker()
        tracker.dismissedBatchKey = prefs.getString(DISMISSED_BATCH, null)
        prefs.getLong(BACKGROUNDED_AT, 0L).takeIf { it > 0 }?.let(tracker::didLeaveForeground)
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> {
                    app.overviewWorkflowAnswers.didEnterBackground()
                    tracker.didLeaveForeground(System.currentTimeMillis())
                    prefs.edit().putLong(BACKGROUNDED_AT, tracker.backgroundedAt ?: 0L).apply()
                }
                Lifecycle.Event.ON_START -> {
                    app.overviewWorkflowAnswers.didBecomeActive()
                    tracker.didBecomeActive(System.currentTimeMillis())
                    prefs.edit().remove(BACKGROUNDED_AT).apply()
                    overviewAway = tracker
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
}

internal fun dismissOverviewAway(app: AppModel, key: String) {
    val tracker = overviewAway
    tracker.dismiss(key)
    app.overviewPreferences
        .edit().putString(DISMISSED_BATCH, key).apply()
    overviewAway = tracker
}

internal data class OverviewWorkItem(
    val id: String,
    val host: HostModel,
    val state: HostUiState,
    val projectPath: String?,
    val kind: OverviewKind,
    val bucket: Bucket,
    val title: String,
    val activity: String,
    val updatedAt: Double,
    val task: TaskSummary? = null,
    val session: SessionSummary? = null,
    val routine: Routine? = null,
    val children: List<SessionSummary> = emptyList(),
    val job: OverviewLiveJob? = null,
    val waiting: AppRoute.OverviewDetail? = null,
    val unread: Boolean = false,
) {
    val projectName: String get() = state.projectName(projectPath)
    val canStop: Boolean get() = when {
        task != null -> task.isActiveWorkflowTask
        routine != null -> routine.activeRun?.status in listOf(RunStatus.Running, RunStatus.Starting)
        session != null -> session.status.isRunning || session.status == SessionStatus.STARTING
        else -> job?.canStop == true
    }
    val canArchive: Boolean get() = when {
        task != null -> task.status in listOf(TaskStatus.DONE, TaskStatus.DROPPED, TaskStatus.CANCELLED)
        session != null -> !canStop && bucket != Bucket.WAITING && bucket != Bucket.RUNNING && !session.isBotMain &&
            children.none { it.hasOpenTurn || it.isWaitingUser }
        else -> false
    }
    /** Cascading archive closes every descendant, including work started while the batch waited. */
    fun canArchiveSession(live: SessionSummary, current: HostUiState): Boolean {
        if (!canArchive || session == null || live.id != session.id || live.status != session.status ||
            live.lastTurn != session.lastTurn || live.hasOpenTurn || live.isWaitingUser
        ) return false
        for (child in current.sessions) {
            if (child.parentId == null || !(child.hasOpenTurn || child.isWaitingUser) ||
                current.isSessionArchived(child.id)
            ) continue
            val seen = hashSetOf<String>()
            var parent = child.parentId
            while (parent != null && seen.add(parent)) {
                if (parent == live.id) return false
                parent = current.session(parent)?.parentId
            }
        }
        return true
    }
    val canResume: Boolean get() = !canStop && session != null && !session.isBotMain && !session.isBotWork &&
        bucket == Bucket.STOPPED && (session.isInterrupted || session.endedReason == LastTurn.Reason.CANCELLED)
    fun destination(conversationRoute: (HostModel, SessionSummary) -> AppRoute): AppRoute? = when {
        task != null -> AppRoute.Task(TaskRef(host.id, task.id))
        routine != null -> AppRoute.RoutineDetail(host.id, routine.id)
        session != null -> conversationRoute(host, session)
        job?.sessionId != null -> AppRoute.Session(SessionRef(host.id, job.sessionId))
        job?.botId != null && job.botHost != null -> AppRoute.BotPage(job.botHost.id, job.botId)
        else -> waiting
    }

    fun destination(app: AppModel): AppRoute? = destination { h, s -> app.conversationRoute(h, s) }
}

internal data class OverviewProjectGroup(
    val id: String,
    val name: String,
    val items: List<OverviewWorkItem>,
) {
    val waiting = items.count { it.bucket == Bucket.WAITING }
    val running = items.count { it.bucket == Bucket.RUNNING }
}

internal data class OverviewProjection(
    val items: List<OverviewWorkItem>,
    val quietProjects: Int,
    val reports: List<InboxSenderThread>,
) {
    val active = items.filter { it.bucket != Bucket.IDLE }
    val counts = active.groupingBy { it.kind }.eachCount() + (OverviewKind.ALL to active.size)
    val waiting = active.filter { it.bucket == Bucket.WAITING }

    fun groups(kind: OverviewKind): List<OverviewProjectGroup> {
        val ordered = compareBy<OverviewWorkItem> { it.bucket.ordinal }
            .thenByDescending { it.updatedAt }.thenBy { it.id }
        val groups = active.filter { kind == OverviewKind.ALL || it.kind == kind }
            .groupBy { if (it.projectPath == null) "" else it.projectName }
            .map { (key, work) ->
                OverviewProjectGroup("project:$key", work.first().projectName, work.sortedWith(ordered))
            }
            .sortedWith(
                compareBy<OverviewProjectGroup> { it.items.first().projectPath == null }
                    .thenBy { it.waiting == 0 }
                    .thenByDescending { it.items.first().updatedAt },
            )
        if (kind != OverviewKind.SESSION) return groups
        val quiet = items.filter { it.bucket == Bucket.IDLE && it.kind == OverviewKind.SESSION }
            .sortedByDescending { it.updatedAt }
        return if (quiet.isEmpty()) groups else groups +
            OverviewProjectGroup("quiet", YuyuStrings.t("Quiet sessions"), quiet)
    }
}

private fun WaitingRequestEntry.workId(): String {
    val node = needItem.node
    val hid = host.id
    return when (val kind = needItem.kind) {
        is NeedItem.Kind.Run -> "routine:$hid/${kind.routine.id}"
        is NeedItem.Kind.Task -> "task:$hid/${kind.task.id}"
        is NeedItem.Kind.BotMain -> kind.sessionId?.let { "session:$hid/$it" } ?: "bot:$hid/${kind.bot.id}"
        is NeedItem.Kind.Session -> when {
            node?.task != null -> "task:$hid/${node.task.id}"
            node?.session != null -> "session:$hid/${node.session.id}"
            else -> "session:$hid/${kind.summary.id}"
        }
    }
}

private fun TaskSummary.bucket(node: HomeNode): Bucket = when {
    status == TaskStatus.CANCELLED -> Bucket.STOPPED
    status == TaskStatus.DONE || status == TaskStatus.DROPPED -> if (unread) Bucket.DONE_UNREAD else Bucket.IDLE
    node.needsYou -> Bucket.WAITING
    error -> Bucket.STOPPED
    running || status == TaskStatus.RUNNING -> Bucket.RUNNING
    unread -> Bucket.DONE_UNREAD
    else -> Bucket.IDLE
}

private fun SessionSummary.bucket(node: HomeNode?): Bucket = when {
    node?.needsYou == true || (!isBotWork && isWaitingUser) -> Bucket.WAITING
    isInterrupted || attention == SessionAttention.ERROR || status == SessionStatus.FAILED -> Bucket.STOPPED
    node?.running == true || node?.waitsOnBackground == true || isWorking || isBotWork && isWaitingUser -> Bucket.RUNNING
    endedReason == LastTurn.Reason.FAILED || endedReason == LastTurn.Reason.LIMIT ||
        endedReason == LastTurn.Reason.CANCELLED -> Bucket.STOPPED
    node?.isUnread == true || isUnread -> Bucket.DONE_UNREAD
    else -> Bucket.IDLE
}

/** Project the shared Home tree, live Bot dispatches and Inbox senders without per-row network calls. */
internal fun projectOverview(
    hosts: List<Pair<HostModel, HostUiState>>,
    requests: RequestStore.Snapshot,
    entries: List<WaitingRequestEntry>,
    threads: List<InboxSenderThread>,
    hostFilter: String? = null,
): OverviewProjection {
    val (scopedHosts, filter) = resolveScopedHosts(hosts, hostFilter) { it.first.id }
    val routines = requests.routinesByHost
    val hostById = scopedHosts.associateBy { it.first.id }
    val scopedThreads = threads.filter { it.hostId in hostById }
    val rows = linkedMapOf<String, OverviewWorkItem>()
    val waiting = linkedMapOf<String, AppRoute.OverviewDetail>()
    val firstEntry = linkedMapOf<String, WaitingRequestEntry>()
    for (entry in scopeWaitingEntries(entries, filter).filter(::isOverviewBlockingWaitingEntry)) {
        firstEntry.putIfAbsent(entry.workId(), entry)
        waiting.putIfAbsent(entry.workId(), AppRoute.OverviewDetail(entry.host.id, "blocking:${entry.id}"))
    }
    val handoffs = linkedMapOf<String, AgentInboxItem>()
    for (thread in scopedThreads) {
        if (thread.isMuted) continue
        val open = thread.allItems.firstOrNull {
            it.kind == AgentInboxKind.HAND_OFF && it.status == AgentInboxStatus.OPEN
        } ?: continue
        val key = OverviewWaitingKey.fromInboxSender(
            thread.hostId, thread.sender, open.taskId, open.routineId, open.sessionId,
        )
        val id = "${key.kind.rawValue}:${key.hostId}/${key.id}"
        handoffs.putIfAbsent(id, open)
        waiting.putIfAbsent(id, AppRoute.OverviewDetail(thread.hostId, "inbox:${open.id}"))
    }
    // A selected computer can run a Bot job dispatched from another paired computer.
    val live = buildOverviewLiveJobs(scopedHosts, routines, hosts, filter)
    val botJobs = live.filter { it.kind == OverviewLiveJobKind.Bot }
    val botBySession = botJobs.associateBy { "session:${it.host.id}/${it.sessionId}" }
    val liveById = live.associateBy { it.id }
    val represented = hashSetOf<String>()
    fun addSession(host: HostModel, state: HostUiState, session: SessionSummary, node: HomeNode?) {
        val id = "session:${host.id}/${session.id}"
        if (!represented.add(id)) return
        val children = node?.children.orEmpty().mapNotNull { it.session }
        val job = botBySession[id] ?: liveById[id]
        val bot = session.isBotMain || session.isBotWork || job?.kind == OverviewLiveJobKind.Bot
        val bucket = if (id in waiting) Bucket.WAITING else session.bucket(node)
        val activity = listOfNotNull(
            session.activity?.detail?.takeIf { bucket == Bucket.RUNNING },
            session.plan?.current?.text,
            session.lastTurn?.error?.takeIf { bucket == Bucket.STOPPED },
            job?.statusLine,
        ).firstOrNull { it.isNotBlank() }.orEmpty()
        rows[id] = OverviewWorkItem(
            id, host, state, session.projectPath.takeUnless { session.scratch || it.isBlank() },
            if (bot) OverviewKind.BOT else OverviewKind.SESSION, bucket, job?.title ?: session.displayTitle,
            activity, state.phoneTime(maxOf(session.updatedAt, children.maxOfOrNull { it.updatedAt } ?: 0.0)),
            session = session, children = children, job = job, waiting = waiting[id],
            unread = node?.isUnread ?: session.isUnread,
        )
    }

    val nodes = buildOverviewNodes(scopedHosts)
    val workflows = mutableMapOf<String, HomeNode>()
    for (node in nodes) {
        val hid = node.host.id
        node.children.mapNotNullTo(represented) { child ->
            child.session?.let { "session:${child.hostId?.takeIf(String::isNotBlank) ?: hid}/${it.id}" }
        }
        node.task?.let { workflows["task:$hid/${it.id}"] = node }
    }
    // Home moves stopped and returned workflows into history. Overview keeps unarchived work for
    // its stopped and unread groups, including workflows that were stopped from another device.
    for ((host, state) in scopedHosts) {
        for (task in state.tasks) {
            if (task.archivedAt != null) continue
            val id = "task:${host.id}/${task.id}"
            workflows.getOrPut(id) {
                val source = task.from?.sessionId?.let(state::session)
                HomeNode(host, state, task = task, taskScratch = source?.scratch == true)
            }
        }
    }
    for ((id, node) in workflows) {
        val task = node.task ?: continue
        val activeStep = task.steps.firstOrNull { it.state == StepState.NEEDS_YOU }
            ?: task.steps.firstOrNull { it.state == StepState.RUNNING }
        val bucket = if (id in handoffs) Bucket.WAITING else task.bucket(node)
        val stepName = activeStep?.shownName ?: task.shownWorkflowName
        val activity = if (bucket == Bucket.WAITING) {
            firstEntry[id]?.takeIf { it.request != null }?.let { resolveInboxRowTitle(it, requests).first }
                ?: activeStep?.question?.takeIf(String::isNotBlank)
                ?: YuyuStrings.tf("%@ is waiting for you", stepName)
        } else when (task.status) {
            TaskStatus.CANCELLED -> YuyuStrings.t("Stopped")
            TaskStatus.DROPPED -> YuyuStrings.t("Dropped")
            TaskStatus.DONE -> YuyuStrings.t("Done")
            else -> stepName
        }
        rows[id] = OverviewWorkItem(
            id, node.host, node.hostState, task.projectPath.takeUnless { node.scratch || it.isBlank() },
            OverviewKind.WORKFLOW, bucket, node.title, activity,
            node.hostState.phoneTime(task.updatedAt), task = task, job = liveById[id],
            waiting = waiting[id]?.takeIf { bucket == Bucket.WAITING }, unread = task.unread,
        )
    }
    for (node in nodes) {
        node.session?.let { addSession(node.host, node.hostState, it, node) }
    }
    for ((host, state) in scopedHosts) {
        for (session in state.sessions) {
            if (session.prepared != null || state.isSessionArchived(session.id)) continue
            if (session.isBotWork || session.isBotMain && session.isWaitingUser) addSession(host, state, session, null)
        }
        for (routine in routines[host.id].orEmpty()) {
            val id = "routine:${host.id}/${routine.id}"
            val run = routine.activeRun
            val failed = scopedThreads.firstOrNull {
                it.hostId == host.id && it.latest.routineId == routine.id && it.latest.kind == AgentInboxKind.FAILED
            }?.latest
            val waits = routine.rowStatus is Routine.RowStatus.Waiting ||
                run?.sessionId?.let(state::session)?.isWaitingUser == true
            val bucket = when {
                id in waiting || waits -> Bucket.WAITING
                run?.status?.isActive == true -> Bucket.RUNNING
                failed != null || routine.lastRun?.status?.isFailed == true || routine.unseen.failed > 0 -> Bucket.STOPPED
                routine.unseen.ended > 0 -> Bucket.DONE_UNREAD
                else -> continue
            }
            rows[id] = OverviewWorkItem(
                id, host, state, routine.projectPath?.takeIf { it.isNotBlank() }, OverviewKind.ROUTINE, bucket,
                routine.name.ifBlank { YuyuStrings.t("Routine") },
                failed?.title ?: routine.lastRun?.error?.message?.takeIf { bucket == Bucket.STOPPED }.orEmpty(),
                state.phoneTime(maxOf(routine.updatedAt, run?.startedAt ?: 0.0, routine.lastRun?.endedAt ?: 0.0)),
                routine = routine, waiting = waiting[id], unread = routine.unseen.ended + routine.unseen.failed > 0,
            )
        }
    }
    for (job in botJobs) {
        if (job.sessionId != null && "session:${job.host.id}/${job.sessionId}" in represented) continue
        val id = job.sessionId?.let { "session:${job.host.id}/$it" } ?: job.id
        rows[id] = OverviewWorkItem(
            id, job.host, job.hostState, job.projectPath.takeIf { it.isNotBlank() }, OverviewKind.BOT,
            if (id in waiting || job.state == OverviewLiveJobState.NeedsYou) Bucket.WAITING else Bucket.RUNNING,
            job.title, job.statusLine, job.startedAtMs.toDouble(), job = job, waiting = waiting[id],
        )
    }
    for ((id, target) in waiting) {
        if (id in rows) continue
        val (host, state) = hostById[target.hostId] ?: continue
        val entry = firstEntry[id]
        val msg = handoffs[id]
        val kind = when (id.substringBefore(':')) {
            "task" -> OverviewKind.WORKFLOW
            "routine" -> OverviewKind.ROUTINE
            "bot" -> OverviewKind.BOT
            else -> OverviewKind.SESSION
        }
        rows[id] = OverviewWorkItem(
            id, host, state, entry?.needItem?.folder ?: msg?.projectPath, kind, Bucket.WAITING,
            entry?.needItem?.title ?: msg?.title.orEmpty(), msg?.context.orEmpty(),
            state.phoneTime(entry?.askedAt ?: msg?.createdAt ?: 0.0), waiting = target,
        )
    }
    val projects = scopedHosts.flatMap { (host, state) ->
        state.projects.filter { it.archivedAt == null }.map { host.id to it.path }
    }.toSet()
    val active = rows.values.filter { it.bucket != Bucket.IDLE }.map { it.host.id to it.projectPath }.toSet()
    val since = overviewAway.awaySinceMs ?: Long.MAX_VALUE
    val reports = scopedThreads.filter { thread ->
        val created = hostById[thread.hostId]?.second?.phoneTime(thread.latest.createdAt) ?: 0.0
        thread.hasUnread && (created >= since || thread.latest.autoArchiveSummary == true)
    }
    return OverviewProjection(rows.values.toList(), projects.count { it !in active }, reports)
}
