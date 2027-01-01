package com.anzhiyu.yuyucode.kit.model

/** The round shown to the user. A reused session can belong to a different round after a send-back. */
data class WorkflowStepBar(
    val tray: WorkflowStepTrayState,
    val hostId: String,
    val sessionId: String,
    val roundId: String,
    val workflowId: String,
    val createdAt: Double,
) : WorkflowStepPrompt {
    fun sameTarget(other: WorkflowStepBar): Boolean =
        hostId == other.hostId && sessionId == other.sessionId && roundId == other.roundId &&
            workflowId == other.workflowId && createdAt == other.createdAt && tray.taskId == other.tray.taskId &&
            tray.stepId == other.tray.stepId && tray.kind == other.tray.kind

    fun matches(view: TaskView): Boolean {
        val round = view.rounds.singleOrNull { it.id == roundId } ?: return false
        if (round.sessionId != sessionId || round.stepId != tray.stepId ||
            (round.hostId ?: hostId) != hostId || round.heldByUser == null
        ) return false
        val fresh = resolveWorkflowStepBar(
            view.summary, hostId, sessionId, SessionTaskRef(tray.taskId, tray.stepId, roundId), view,
        ) ?: return false
        return sameTarget(fresh)
    }
}

fun resolveWorkflowStepBar(
    summary: TaskSummary,
    hostId: String,
    sessionId: String,
    ref: SessionTaskRef?,
    view: TaskView? = null,
    localeKey: String = "en",
    isTurnRunning: Boolean = false,
): WorkflowStepBar? {
    if ((ref != null && ref.taskId != summary.id) || summary.from?.sessionId == sessionId) return null
    val step = summary.steps.singleOrNull {
        (ref == null || it.id == ref.stepId) &&
            (it.sessionId == sessionId || it.roundSessions.orEmpty().any { r -> r.sessionId == sessionId })
    } ?: return null
    val link = step.roundSessions?.singleOrNull { it.sessionId == sessionId }
    val detail = view?.takeIf { it.id == summary.id && it.summary.updatedAt >= summary.updatedAt }
    val round = detail?.rounds?.lastOrNull { it.sessionId == sessionId && it.stepId == step.id }
    if ((link?.hostId ?: step.hostId ?: hostId) != hostId || (round?.hostId ?: hostId) != hostId) return null
    val roundId = link?.roundId ?: round?.id ?: ref?.roundId ?: return null
    if (roundId.isBlank() || detail?.summary?.archivedAt != null) return null
    if (detail != null && (detail.status != summary.status || detail.summary.createdAt != summary.createdAt ||
            detail.summary.workflowId != summary.workflowId)
    ) return null
    if (summary.status == TaskStatus.RUNNING) {
        if (step.sessionId != sessionId || (step.hostId ?: hostId) != hostId) return null
        if (detail != null && (round == null || round.id != roundId || round.heldByUser == null)) return null
    }
    val tray = resolveWorkflowStepTrayState(
        summary, sessionId, SessionTaskRef(summary.id, step.id, roundId), detail, localeKey, isTurnRunning,
    ) ?: return null
    return WorkflowStepBar(tray, hostId, sessionId, roundId, summary.workflowId, summary.createdAt)
}

/** Keep manual recovery for stopped tasks without a conversation to return to. */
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
    if (taskHostId != sessionHostId || (ref != null && ref.taskId != summary.id)) return null
    val stopped = summary.status == TaskStatus.CANCELLED
    if (stopped && stoppedDismissed) return null
    val bar = resolveWorkflowStepBar(summary, taskHostId, sessionId, ref, view, localeKey, isTurnRunning)
    if (bar != null && (bar.tray.kind != WorkflowStepTrayKind.WORKFLOW_STOPPED || bar.tray.originSessionId != null)) {
        return bar.takeIf { isOnline }
    }
    return resolveWorkflowTaskInterruption(summary, view, hostVersion, localeKey, unsupportedMethods, allowStopped = stopped)
}
