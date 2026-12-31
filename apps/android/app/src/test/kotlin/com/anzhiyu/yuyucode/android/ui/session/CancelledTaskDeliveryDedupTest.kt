package com.anzhiyu.yuyucode.android.ui.session

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.AgentEntry
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskFrom
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion

class CancelledTaskDeliveryDedupTest {

    private fun startedSuggestion(taskId: String, id: String = "wfs-started-1"): WorkflowSuggestion =
        WorkflowSuggestion(
            id = id,
            sessionId = "sess-origin",
            workflow = Workflow(name = "Standard Flow"),
            task = "Refactor checkout",
            pace = Pace.BALANCED,
            answer = WorkflowSuggestion.Answer.Started(taskId = taskId, items = emptyList()),
        )

    private fun taskSummary(
        taskId: String,
        status: TaskStatus = TaskStatus.CANCELLED,
    ): TaskSummary = TaskSummary(
        id = taskId,
        projectPath = "/work/app",
        title = "Refactor checkout",
        workflowId = "wf-1",
        from = TaskFrom(sessionId = "sess-origin"),
        workflowName = "Standard Flow",
        status = status,
    )

    private fun deliveryEntry(
        taskId: String = "task-1",
        status: TaskDeliveryEntry.Status = TaskDeliveryEntry.Status.CANCELLED,
        deliverables: List<TaskDeliveryEntry.Deliverable> = emptyList(),
        written: TaskDeliveryEntry.Written? = null,
    ): TaskDeliveryEntry = TaskDeliveryEntry(
        id = "del-$taskId-${status.name.lowercase()}",
        taskId = taskId,
        title = "Refactor checkout",
        status = status,
        steps = 3,
        durationMs = 12_000.0,
        deliverables = deliverables,
        written = written,
    )

    @Test
    fun `omits empty cancelled delivery when matching Started suggestion and task exist`() {
        val delivery = deliveryEntry(taskId = "task-1", status = TaskDeliveryEntry.Status.CANCELLED)
        val suggestions = listOf(startedSuggestion(taskId = "task-1"))
        val tasks = listOf(taskSummary(taskId = "task-1", status = TaskStatus.CANCELLED))

        assertTrue(shouldHideCancelledTaskDelivery(delivery, suggestions, tasks))
        assertFalse(shouldHideCancelledTaskDelivery(delivery, suggestions, listOf(tasks.single().copy(from = null))))
        assertFalse(shouldHideCancelledTaskDelivery(delivery.copy(conclusion = "Notes"), suggestions, tasks))
        assertFalse(shouldHideCancelledTaskDelivery(delivery.copy(heldForUser = true), suggestions, tasks))

        val entries = listOf(
            ThreadEntry.Agent(AgentEntry(id = "a1", markdown = "Started workflow.")),
            ThreadEntry.TaskDelivery(delivery),
        )
        val grouped = groupSessionTimeline(entries = entries, suggestions = suggestions, tasks = tasks)
        assertEquals(2, grouped.size)
        assertTrue(grouped[0] is SessionTimelineItem.Entry)
        assertTrue(grouped[1] is SessionTimelineItem.WorkflowCard)
        assertTrue(grouped.none { (it as? SessionTimelineItem.Entry)?.entry is ThreadEntry.TaskDelivery })

        val incremental = IncrementalTimelineGrouper()
        val incResult = incremental.group(entries = entries, suggestions = suggestions, tasks = tasks)
        assertEquals(grouped.map { it.stableKey }, incResult.items.map { it.stableKey })

        // Removing the task from hostUi.tasks restores the delivery row on the next incremental group.
        val afterTaskRemoved = incremental.group(entries = entries, suggestions = suggestions, tasks = emptyList())
        assertTrue(afterTaskRemoved.items.any { (it as? SessionTimelineItem.Entry)?.entry is ThreadEntry.TaskDelivery })
    }

    @Test
    fun `keeps cancelled delivery when no matching suggestion card or task is present`() {
        val delivery = deliveryEntry(taskId = "task-1", status = TaskDeliveryEntry.Status.CANCELLED)
        val tasks = listOf(taskSummary(taskId = "task-1", status = TaskStatus.CANCELLED))

        // No suggestion card at all.
        assertFalse(shouldHideCancelledTaskDelivery(delivery, emptyList(), tasks))

        // Suggestion card belongs to a different taskId.
        val otherSuggestion = listOf(startedSuggestion(taskId = "task-other"))
        assertFalse(shouldHideCancelledTaskDelivery(delivery, otherSuggestion, tasks))

        // Matching suggestion exists, but task is absent from hostUi.tasks (so suggestion row isn't shown).
        val matchingSuggestion = listOf(startedSuggestion(taskId = "task-1"))
        assertFalse(shouldHideCancelledTaskDelivery(delivery, matchingSuggestion, emptyList()))

        val grouped = groupSessionTimeline(
            entries = listOf(ThreadEntry.TaskDelivery(delivery)),
            suggestions = emptyList(),
            tasks = tasks,
        )
        assertEquals(1, grouped.size)
        assertEquals(delivery, ((grouped.single() as SessionTimelineItem.Entry).entry as ThreadEntry.TaskDelivery).entry)
    }

    @Test
    fun `keeps cancelled delivery with deliverables or written, and never hides DONE or DROPPED`() {
        val suggestions = listOf(startedSuggestion(taskId = "task-1"))
        val tasks = listOf(taskSummary(taskId = "task-1", status = TaskStatus.CANCELLED))

        val withDeliverable = deliveryEntry(
            taskId = "task-1",
            status = TaskDeliveryEntry.Status.CANCELLED,
            deliverables = listOf(TaskDeliveryEntry.Deliverable.PullRequest(url = "https://github.com/example/android/pull/1")),
        )
        assertFalse(shouldHideCancelledTaskDelivery(withDeliverable, suggestions, tasks))

        val withWritten = deliveryEntry(
            taskId = "task-1",
            status = TaskDeliveryEntry.Status.CANCELLED,
            written = TaskDeliveryEntry.Written(agentId = "claude-code"),
        )
        assertFalse(shouldHideCancelledTaskDelivery(withWritten, suggestions, tasks))

        val doneDelivery = deliveryEntry(taskId = "task-1", status = TaskDeliveryEntry.Status.DONE)
        assertFalse(shouldHideCancelledTaskDelivery(doneDelivery, suggestions, tasks))

        val droppedDelivery = deliveryEntry(taskId = "task-1", status = TaskDeliveryEntry.Status.DROPPED)
        assertFalse(shouldHideCancelledTaskDelivery(droppedDelivery, suggestions, tasks))

        val entries = listOf(
            ThreadEntry.TaskDelivery(withDeliverable),
            ThreadEntry.TaskDelivery(withWritten),
            ThreadEntry.TaskDelivery(doneDelivery),
            ThreadEntry.TaskDelivery(droppedDelivery),
        )
        val grouped = groupSessionTimeline(entries = entries, suggestions = suggestions, tasks = tasks)
        assertEquals(
            4,
            grouped.count { (it as? SessionTimelineItem.Entry)?.entry is ThreadEntry.TaskDelivery },
        )
    }
}
