package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class WorkflowPlacementTest {
    private val run = TaskSummary("one", "/sample", "Take over export", "flow", "Export",
        status = TaskStatus.RUNNING, from = TaskFrom("source"), at = 1)

    @Test fun activeAndHistoricalRuns() {
        val second = run.copy(id = "two", createdAt = 42.0)
        val rows = listOf("two", "other", "one", "source")
        val tasks = listOf(run, second)
        assertEquals("two", latestWorkflow(tasks, "source")?.id)
        assertEquals(null, latestWorkflow(tasks, "Take over export"))
        assertEquals(listOf("other", "source", "two", "one"),
            pairedWorkflows(rows, { it }, { id -> tasks.find { it.id == id } }))
        assertTrue(tasks.map { it.copy(status = TaskStatus.CANCELLED) }.all { it.inWorkflowHistory(emptySet()) })
        assertTrue(run.copy(status = TaskStatus.DROPPED).inWorkflowHistory(emptySet()))
    }

    @Test fun requireALiveSourceAndEndTime() {
        val finished = run.copy(status = TaskStatus.DONE, endedAt = 100.0)
        assertTrue(finished.inWorkflowHistory(setOf("source")))
        assertFalse(finished.inWorkflowHistory(emptySet()))
        assertFalse(finished.inWorkflowHistory(setOf("Take over export")))
        assertFalse(finished.copy(endedAt = null).inWorkflowHistory(setOf("source")))
        assertFalse(finished.copy(from = null).inWorkflowHistory(setOf("source")))
    }

    @Test fun directStopRequiresKnownEmptyOutputs() {
        assertTrue(run.canStopImmediately(emptyList()))
        assertFalse(run.canStopImmediately(null))
        assertFalse(run.copy(at = 2).canStopImmediately(emptyList()))
        assertFalse(run.canStopImmediately(listOf(TaskDeliveryEntry.Deliverable.PullRequest("https://example.org"))))
    }
}
