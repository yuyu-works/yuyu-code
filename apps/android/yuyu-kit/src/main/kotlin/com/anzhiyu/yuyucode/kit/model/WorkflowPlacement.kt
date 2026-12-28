package com.anzhiyu.yuyucode.kit.model

// Where a workflow goes in Home. It belongs to the conversation its record names, never to one with
// the same title, and it is worked out again from what the host says each time.

/** It ended while the conversation it came from was in the archive, out of its reach. */
fun TaskSummary.waitsToReturn(sourceArchivedAt: Double?): Boolean =
    status == TaskStatus.DONE && sourceArchivedAt != null && (endedAt ?: 0.0) > sourceArchivedAt

/** Whether its row has moved into the project's record: it was stopped, or its result went back. */
fun TaskSummary.inWorkflowHistory(sessions: Map<String, SessionSummary>): Boolean = when (status) {
    TaskStatus.CANCELLED, TaskStatus.DROPPED -> true
    TaskStatus.DONE -> {
        val source = from?.sessionId
        endedAt != null && source != null && source in sessions && !waitsToReturn(sessionArchivedAt(sessions, source))
    }
    else -> false
}

/** Whether a workflow's end is still the last thing that happened in the conversation it came from. */
fun TaskSummary.endedLastIn(source: SessionSummary): Boolean = when (status) {
    TaskStatus.DONE, TaskStatus.CANCELLED, TaskStatus.DROPPED ->
        // The host writes the end into the conversation a moment later.
        source.updatedAt <= (endedAt ?: updatedAt) + 5_000
    else -> false
}

/** Nothing was made yet, so a tap by mistake stops without a question. Unknown outputs ask. */
val TaskView.canStopImmediately: Boolean
    get() = summary.isActiveWorkflowTask && (summary.at ?: 1) <= 1 && deliverables?.isEmpty() == true &&
        summary.steps.none { it.state == StepState.DONE || it.rounds > 1 } &&
        needs.none { it is TaskNeed.Review }

/** It began and never finished: its workflow, or an earlier step begun again, cut it. */
val TaskStepSummary.wasCut: Boolean get() = state != StepState.DONE && startedAt != null

/**
 * The step at work or waiting for someone, else the one about to start. For a workflow that stopped,
 * the step cut last: a review may have sent it back to an earlier one than it reached.
 */
val TaskSummary.workflowStep: TaskStepSummary?
    get() {
        val now = steps.firstOrNull { it.state == StepState.RUNNING || it.state == StepState.NEEDS_YOU || it.state == StepState.ERROR }
        val here = now ?: when (status) {
            TaskStatus.RUNNING -> steps.firstOrNull { it.state == StepState.WAITING }
            TaskStatus.CANCELLED, TaskStatus.DROPPED -> steps.filter { it.wasCut }.maxByOrNull { it.endedAt ?: 0.0 }
            else -> null
        }
        return here ?: steps.getOrNull((at ?: 1) - 1)
    }

/** The place of that step, from 1. */
val TaskSummary.workflowStepAt: Int
    get() = steps.indexOf(workflowStep).takeIf { it >= 0 }?.plus(1) ?: at ?: 1

/**
 * The latest workflow that goes with a conversation: one at work, or, with the conversation
 * archived, one whose result waits until it is taken out.
 */
fun latestWorkflow(tasks: Collection<TaskSummary>, source: String, archivedAt: Double? = null): TaskSummary? =
    tasks.filter {
        it.from?.sessionId == source && it.archivedAt == null &&
            (it.status == TaskStatus.RUNNING || it.waitsToReturn(archivedAt))
    }.maxWithOrNull(compareBy<TaskSummary> { it.status == TaskStatus.RUNNING }.thenBy { it.createdAt })

/** Keeps the order of the conversations, each with its running workflows right below it. */
fun <T> pairedWorkflows(rows: List<T>, id: (T) -> String, task: (T) -> TaskSummary?): List<T> {
    val visible = rows.mapTo(hashSetOf(), id)
    val after = mutableMapOf<String, MutableList<T>>()
    val moved = hashSetOf<String>()
    for (row in rows) {
        val run = task(row) ?: continue
        val source = run.from?.sessionId ?: continue
        if (source == run.id || source !in visible || !run.isActiveWorkflowTask) continue
        after.getOrPut(source) { mutableListOf() }.add(row)
        moved.add(id(row))
    }
    if (after.isEmpty()) return rows
    return buildList {
        for (row in rows) {
            if (id(row) in moved) continue
            add(row)
            after[id(row)]?.let { addAll(it) }
        }
    }
}
