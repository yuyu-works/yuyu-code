package com.anzhiyu.yuyucode.kit.model

/** Restarting a task can keep both its creation time and the name of the active step. */
fun TaskSummary.matchesWorkflowStop(shown: TaskSummary): Boolean =
    id == shown.id && workflowId == shown.workflowId && createdAt == shown.createdAt &&
        isActiveWorkflowTask && shown.isActiveWorkflowTask && at == shown.at &&
        (steps.isNotEmpty() || updatedAt == shown.updatedAt) &&
        steps.size == shown.steps.size && steps.indices.all { index ->
            val live = steps[index]
            val old = shown.steps[index]
            live.id == old.id && live.state == old.state && live.rounds == old.rounds &&
                live.sessionId == old.sessionId && live.effectiveRoundStartedAt == old.effectiveRoundStartedAt &&
                live.heldByUser == old.heldByUser &&
                live.roundSessions?.lastOrNull()?.roundId == old.roundSessions?.lastOrNull()?.roundId
        }
