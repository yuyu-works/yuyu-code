package com.anzhiyu.yuyucode.kit.model

fun TaskSummary.inWorkflowHistory(visibleSources: Set<String>): Boolean = when (status) {
    TaskStatus.CANCELLED, TaskStatus.DROPPED -> true
    TaskStatus.DONE -> endedAt != null && from?.sessionId?.let { it in visibleSources } == true
    else -> false
}

fun TaskSummary.canStopImmediately(outputs: List<TaskDeliveryEntry.Deliverable>?): Boolean =
    isActiveWorkflowTask && (at ?: 1) == 1 && outputs?.isEmpty() == true &&
        steps.none { it.state == StepState.DONE || it.rounds > 1 }

val TaskSummary.workflowStep: TaskStepSummary?
    get() = steps.firstOrNull { it.state == StepState.RUNNING || it.state == StepState.NEEDS_YOU || it.state == StepState.ERROR }
        ?: steps.getOrNull((at ?: 1) - 1)

fun latestWorkflow(tasks: List<TaskSummary>, source: String): TaskSummary? =
    tasks.filter { it.from?.sessionId == source && it.isActiveWorkflowTask }.maxByOrNull { it.createdAt }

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
