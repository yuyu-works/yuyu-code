package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.remote.ClosingReason as HostClosingReason
import kotlinx.serialization.json.JsonPrimitive

// Match only the final report, since the command itself may mention an exit code.
private val trailingExitCode = Regex(
    """(?:\(exit code (-?\d+)\)|(?:^|\s)(?:exit code|exited with code) (-?\d+))\.?\s*$""",
)

val BackgroundTask.reportedExitCode: Long?
    get() {
        val match = trailingExitCode.find(summary ?: return null) ?: return null
        return (match.groups[1] ?: match.groups[2])?.value?.toLongOrNull()
    }

val BackgroundTask.hostFailureReason: String?
    get() = summary?.takeIf { status == BackgroundTask.Status.FAILED && it.isNotBlank() && reportedExitCode == null }

enum class BoardStatus { LIVE, UPDATING, CONNECTING, LOST }

data class SessionBoardWork(
    val runningAgents: List<SessionSummary>,
    val waitingAgents: List<SessionSummary>,
    val endedAgents: List<SessionSummary>,
    /** All open tasks, including passive services that can still be inspected and stopped. */
    val boardTasks: List<BackgroundTask>,
    val runningTasks: List<BackgroundTask>,
    val finishedTasks: List<BackgroundTask>,
    val taskCount: Int,
    val agentCount: Int,
    val unnamed: Boolean,
    val status: BoardStatus,
) {
    val live get() = status == BoardStatus.LIVE
    val hasWork get() = lastCount > 0 || unnamed
    val lastCount get() = agentCount + taskCount
    val runningCount get() = if (live) lastCount else 0
}

/** Use only the current host's tree and the current thread. The parent can already be idle. */
fun sessionBoardWork(
    id: String,
    sessions: List<SessionSummary>,
    tasks: List<BackgroundTask>,
    online: Boolean,
    hasSwarm: Boolean = false,
    swarmMembers: List<SwarmMember> = emptyList(),
    connecting: Boolean = false,
    awaitingRound: Boolean? = null,
    restarting: Boolean = false,
    closing: HostClosingReason? = null,
    sessionsPending: Boolean = false,
    sessionMatches: Boolean = true,
    threadLive: Boolean = true,
): SessionBoardWork {
    val status = when {
        online -> if (sessionsPending || !sessionMatches || !threadLive) BoardStatus.UPDATING else BoardStatus.LIVE
        closing?.reconnects == false -> BoardStatus.LOST
        restarting || (closing == null && (awaitingRound ?: connecting)) -> BoardStatus.CONNECTING
        else -> BoardStatus.LOST
    }
    val summaries = sessions.associateBy { it.id }
    val children = summaries.values
        .filter { it.origin == SessionOrigin.SUBAGENT && it.archivedAt == null && it.prepared == null }
        .groupBy { it.parentId }
    val seen = mutableSetOf(id)
    val parents = ArrayDeque(listOf(id))
    val active = mutableListOf<SessionSummary>()
    val waiting = mutableListOf<SessionSummary>()
    val ended = mutableListOf<SessionSummary>()
    val approvals = mutableSetOf<String>()
    while (parents.isNotEmpty()) {
        val parent = parents.removeFirst()
        for (child in children[parent].orEmpty()) {
            if (!seen.add(child.id)) continue
            parents.add(child.id)
            // Only the direct parent's board offers approval actions and history.
            when {
                child.status == SessionStatus.AWAITING_PERMISSION ||
                    child.attention == SessionAttention.PERMISSION || child.permissionCount > 0 -> {
                    approvals.add(child.id)
                    if (parent == id) waiting.add(child)
                }
                child.status == SessionStatus.RUNNING || child.status == SessionStatus.STARTING -> active.add(child)
                parent == id -> ended.add(child)
            }
        }
    }
    val latest = tasks.associateBy { it.id }.values
    // The host reports the larger of two counts. Only the tree includes waiting agents.
    val root = summaries[id]
    val still = root?.stillRunning ?: StillRunning()
    val workers = swarmMembers.count {
        it.role != SwarmMemberRole.COORDINATOR && it.state == SwarmMemberState.WORKING && it.sessionId !in approvals
    }
    // Older hosts omit the field. Sub-agent roots never report their own totals.
    val agents = if (root?.stillRunning == null || root.origin == SessionOrigin.SUBAGENT) {
        active.size
    } else {
        maxOf(still.subagents - approvals.size, minOf(still.subagents, workers))
    }
    val boardTasks = latest.filter { it.status == BackgroundTask.Status.RUNNING }.sortedByDescending { it.startedAt }
    var scheduled = 0
    var monitors = 0
    val running = boardTasks.filter { task ->
        val mode = (task.schedule?.get("mode") as? JsonPrimitive)?.content
        when {
            mode == "timer" || mode == "cron" -> scheduled++
            task.kind == "monitor" -> monitors++
            task.schedule == null && (task.daemon == true || (hasSwarm && agents == 0 && task.kind == "shell")) ->
                return@filter false
        }
        true
    }
    // Older hosts count workflows as commands. Never make up rows or actions for summary-only work.
    val commands = running.size - scheduled - monitors
    val taskCount = maxOf(commands, still.commands + still.workflows) +
        maxOf(monitors, still.monitors) + maxOf(scheduled, still.scheduled)
    return SessionBoardWork(
        // If the host counts fewer workers, the flags cannot tell which rows are stale.
        runningAgents = if (active.size <= agents) active else emptyList(),
        waitingAgents = waiting,
        endedAgents = ended.sortedByDescending { it.updatedAt },
        boardTasks = boardTasks,
        runningTasks = running,
        finishedTasks = latest.filter { it.status != BackgroundTask.Status.RUNNING }
            .sortedByDescending { it.endedAt ?: it.startedAt },
        taskCount = taskCount,
        agentCount = agents,
        unnamed = taskCount == 0 && agents == 0 && still.unnamed,
        status = status,
    )
}
