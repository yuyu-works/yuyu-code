package com.anzhiyu.yuyucode.kit.model

/** The round shown to the user. A reused session can belong to a different round after a send-back. */
data class WorkflowStepBar(
    val tray: WorkflowStepTrayState,
    val hostId: String,
    val sessionId: String,
    val roundId: String,
    val workflowId: String,
    val createdAt: Double,
    val taskHostId: String = hostId,
) : WorkflowStepPrompt {
    fun sameTarget(other: WorkflowStepBar): Boolean =
        taskHostId == other.taskHostId && hostId == other.hostId && sessionId == other.sessionId &&
            roundId == other.roundId && workflowId == other.workflowId && createdAt == other.createdAt &&
            tray.taskId == other.tray.taskId && tray.stepId == other.tray.stepId && tray.kind == other.tray.kind

    fun matches(view: TaskView): Boolean {
        val round = view.rounds.singleOrNull { it.id == roundId } ?: return false
        if (round.sessionId != sessionId || round.stepId != tray.stepId ||
            (round.hostId ?: taskHostId) != hostId || round.heldByUser == null
        ) return false
        val fresh = resolveWorkflowStepBar(
            view.summary, taskHostId, hostId, sessionId, SessionTaskRef(tray.taskId, tray.stepId, roundId), view,
        ) ?: return false
        return sameTarget(fresh)
    }
}

fun resolveWorkflowStepBar(
    summary: TaskSummary,
    taskHostId: String,
    sessionHostId: String,
    sessionId: String,
    ref: SessionTaskRef?,
    view: TaskView? = null,
    localeKey: String = "en",
    isTurnRunning: Boolean = false,
): WorkflowStepBar? {
    if (summary.status != TaskStatus.RUNNING) return null
    if ((ref != null && ref.taskId != summary.id) || (taskHostId == sessionHostId && summary.from?.sessionId == sessionId)) return null
    val step = summary.steps.singleOrNull {
        (ref == null || it.id == ref.stepId) &&
            (it.sessionId == sessionId || it.roundSessions.orEmpty().any { r -> r.sessionId == sessionId })
    } ?: return null
    val link = step.roundSessions?.singleOrNull { it.sessionId == sessionId }
    val detail = view?.takeIf { it.id == summary.id && it.summary.updatedAt >= summary.updatedAt }
    val round = detail?.rounds?.lastOrNull { it.sessionId == sessionId && it.stepId == step.id }
    if ((link?.hostId ?: step.hostId ?: taskHostId) != sessionHostId ||
        (round != null && (round.hostId ?: taskHostId) != sessionHostId)
    ) return null
    val roundId = link?.roundId ?: round?.id ?: ref?.roundId ?: return null
    if (roundId.isBlank() || detail?.summary?.archivedAt != null) return null
    if (detail != null && (detail.status != summary.status || detail.summary.createdAt != summary.createdAt ||
            detail.summary.workflowId != summary.workflowId)
    ) return null
    if (step.sessionId != sessionId || (step.hostId ?: taskHostId) != sessionHostId) return null
    if (detail != null && (round == null || round.id != roundId || round.heldByUser == null)) return null
    val tray = resolveWorkflowStepTrayState(
        summary, sessionId, SessionTaskRef(summary.id, step.id, roundId), detail, localeKey, isTurnRunning,
    ) ?: return null
    return WorkflowStepBar(tray, sessionHostId, sessionId, roundId, summary.workflowId, summary.createdAt, taskHostId)
}

/** The workflow of another computer that runs its latest round of a step in this session. */
fun remoteStepTask(tasks: List<TaskSummary>, sessionHostId: String, sessionId: String): TaskSummary? {
    if (sessionHostId.isBlank() || sessionId.isBlank()) return null
    var best: TaskSummary? = null
    for (task in tasks) {
        if (task.archivedAt != null) continue
        if (task.status != TaskStatus.RUNNING && task.status != TaskStatus.CANCELLED) continue
        val matches = task.steps.any { step ->
            if (step.hostId != sessionHostId || step.sessionId != sessionId) return@any false
            val rounds = step.roundSessions
            if (rounds.isNullOrEmpty()) return@any true
            var latest: StepRoundSessionRef? = null
            for (r in rounds) {
                if (latest == null || r.n >= latest.n) latest = r
            }
            latest != null && latest.n == step.rounds && latest.sessionId == sessionId &&
                (latest.hostId ?: step.hostId) == sessionHostId
        }
        if (!matches) continue
        if (best == null || isBetterRemoteStepTask(task, best)) best = task
    }
    return best
}

private fun isBetterRemoteStepTask(candidate: TaskSummary, current: TaskSummary): Boolean {
    val candidateRunning = candidate.status == TaskStatus.RUNNING
    val currentRunning = current.status == TaskStatus.RUNNING
    if (candidateRunning != currentRunning) return candidateRunning
    return candidate.updatedAt > current.updatedAt
}

/** Stopped workflows keep the recovery card regardless of where they started. */
fun resolveWorkflowStepPrompt(
    summary: TaskSummary,
    view: TaskView?,
    taskHostId: String,
    sessionHostId: String,
    sessionId: String,
    ref: SessionTaskRef?,
    isOnline: Boolean,
    isTurnRunning: Boolean,
    stoppedDismissed: Boolean = false,
    hostVersion: String? = null,
    localeKey: String = "en",
    unsupportedMethods: Set<String> = emptySet(),
): WorkflowStepPrompt? {
    if (ref != null && ref.taskId != summary.id) return null
    val stopped = summary.status == TaskStatus.CANCELLED
    if (stopped && (!isOnline || stoppedDismissed)) return null
    if (!stopped) {
        val bar = resolveWorkflowStepBar(summary, taskHostId, sessionHostId, sessionId, ref, view, localeKey, isTurnRunning)
        if (bar != null) return bar.takeIf { isOnline }
    }
    return resolveWorkflowTaskInterruption(summary, view, hostVersion, localeKey, unsupportedMethods, allowStopped = stopped)
}
