package com.anzhiyu.yuyucode.kit.model

data class SessionBoardWork(
    val runningAgents: List<SessionSummary>,
    val waitingAgents: List<SessionSummary>,
    val endedAgents: List<SessionSummary>,
    val runningTasks: List<BackgroundTask>,
    val finishedTasks: List<BackgroundTask>,
    val live: Boolean,
) {
    val lastCount get() = runningAgents.size + runningTasks.size
    val runningCount get() = if (live) lastCount else 0
}

/** Use only the current host's tree and the current thread. The parent can already be idle. */
fun sessionBoardWork(
    id: String,
    sessions: List<SessionSummary>,
    tasks: List<BackgroundTask>,
    live: Boolean,
    hasSwarm: Boolean = false,
): SessionBoardWork {
    val children = sessions.associateBy { it.id }.values
        .filter { it.origin == SessionOrigin.SUBAGENT && it.archivedAt == null && it.prepared == null }
        .groupBy { it.parentId }
    val seen = mutableSetOf(id)
    val parents = ArrayDeque(listOf(id))
    val active = mutableListOf<SessionSummary>()
    val waiting = mutableListOf<SessionSummary>()
    val ended = mutableListOf<SessionSummary>()
    while (parents.isNotEmpty()) {
        val parent = parents.removeFirst()
        for (child in children[parent].orEmpty()) {
            if (!seen.add(child.id)) continue
            parents.add(child.id)
            // Only the direct parent's board offers approval actions and history.
            when {
                child.status == SessionStatus.AWAITING_PERMISSION ||
                    child.attention == SessionAttention.PERMISSION || child.permissionCount > 0 ->
                    if (parent == id) waiting.add(child)
                child.status == SessionStatus.RUNNING || child.status == SessionStatus.STARTING -> active.add(child)
                parent == id -> ended.add(child)
            }
        }
    }
    val latest = tasks.associateBy { it.id }.values
    val running = latest.filter {
        it.status == BackgroundTask.Status.RUNNING && (it.schedule != null ||
            ((it.daemon != true || it.kind == "monitor") && !(hasSwarm && active.isEmpty() && it.kind == "shell")))
    }
    return SessionBoardWork(
        active, waiting, ended.sortedByDescending { it.updatedAt }, running.sortedByDescending { it.startedAt },
        latest.filter { it.status != BackgroundTask.Status.RUNNING }.sortedByDescending { it.endedAt ?: it.startedAt },
        live,
    )
}
