package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class WorkflowPlacementTest {
    private val run = TaskSummary("one", "/sample", "Take over export", "flow", "Export",
        status = TaskStatus.RUNNING, from = TaskFrom("source"), at = 1)

    private fun session(id: String, parent: String? = null, archivedAt: Double? = null) = SessionSummary(
        id = id, agentId = "claude-code", projectPath = "/sample", status = SessionStatus.READY,
        parentId = parent, archivedAt = archivedAt,
    )

    private fun sessions(vararg all: SessionSummary) = all.associateBy { it.id }

    @Test fun activeAndHistoricalRuns() {
        val second = run.copy(id = "two", createdAt = 42.0)
        val rows = listOf("two", "other", "one", "source")
        val tasks = listOf(run, second)
        assertEquals("two", latestWorkflow(tasks, "source")?.id)
        assertNull(latestWorkflow(tasks, "Take over export"))
        assertEquals(listOf("other", "source", "two", "one"),
            pairedWorkflows(rows, { it }, { id -> tasks.find { it.id == id } }))
        assertTrue(tasks.map { it.copy(status = TaskStatus.CANCELLED) }.all { it.inWorkflowHistory(emptyMap()) })
        assertTrue(run.copy(status = TaskStatus.DROPPED).inWorkflowHistory(emptyMap()))
    }

    @Test fun requireAKnownSourceAndEndTime() {
        val finished = run.copy(status = TaskStatus.DONE, endedAt = 100.0)
        val known = sessions(session("source"))
        assertTrue(finished.inWorkflowHistory(known))
        assertFalse(finished.inWorkflowHistory(emptyMap()))
        assertFalse(finished.inWorkflowHistory(sessions(session("Take over export"))))
        assertFalse(finished.copy(endedAt = null).inWorkflowHistory(known))
        assertFalse(finished.copy(from = null).inWorkflowHistory(known))
    }

    @Test fun aResultWaitsForAnArchivedSource() {
        val finished = run.copy(status = TaskStatus.DONE, endedAt = 200.0)
        // It ended while its source was in the archive, on its own or with its parent.
        val waiting = listOf(
            sessions(session("source", archivedAt = 100.0)),
            sessions(session("source", parent = "top"), session("top", archivedAt = 100.0)),
        )
        for (all in waiting) {
            val at = sessionArchivedAt(all, "source")
            assertFalse(finished.inWorkflowHistory(all))
            assertEquals("one", latestWorkflow(listOf(finished), "source", at)?.id)
            // One at work comes before a result that waits.
            val atWork = run.copy(id = "two")
            assertEquals("two", latestWorkflow(listOf(finished, atWork), "source", at)?.id)
        }
        // Its result went back before its source was archived: the record keeps it.
        val later = sessions(session("source", archivedAt = 300.0))
        assertTrue(finished.inWorkflowHistory(later))
        assertNull(latestWorkflow(listOf(finished), "source", 300.0))
        assertNull(latestWorkflow(listOf(finished), "source"))
        assertNull(latestWorkflow(listOf(finished.copy(archivedAt = 250.0)), "source", 100.0))
    }

    @Test fun namesTheStepAWorkflowIsAtOrStoppedAt() {
        fun step(id: String, state: StepState, startedAt: Double? = null, endedAt: Double? = null) =
            TaskStepSummary(id, id, state = state, rounds = if (startedAt == null) 0 else 1, startedAt = startedAt, endedAt = endedAt)
        val plan = step("plan", StepState.DONE, 1.0, 2.0)
        val build = step("build", StepState.NOT_REACHED, 3.0, 9.0)
        // A review sent it back to the build, which then was stopped: the review was the furthest step.
        val sentBack = run.copy(
            status = TaskStatus.CANCELLED, at = 3, steps = listOf(plan, build, step("review", StepState.DONE, 5.0, 6.0)),
        )
        assertEquals("build", sentBack.workflowStep?.id)
        assertEquals(2, sentBack.workflowStepAt)
        assertEquals(listOf(false, true, false), sentBack.steps.map { it.wasCut })
        // Of two that were cut, the later one.
        val both = sentBack.copy(steps = listOf(plan, build, step("docs", StepState.NOT_REACHED, 3.0, 8.0)))
        assertEquals("build", both.workflowStep?.id)
        assertEquals(listOf(false, true, true), both.steps.map { it.wasCut })
        // Between two steps, the one about to start.
        val between = run.copy(steps = listOf(plan, step("build", StepState.WAITING), step("review", StepState.NOT_REACHED)))
        assertEquals("build", between.workflowStep?.id)
        assertEquals(2, between.workflowStepAt)
        val done = run.copy(status = TaskStatus.DONE, at = 2, steps = listOf(plan, step("build", StepState.DONE, 3.0, 4.0)))
        assertEquals(2, done.workflowStepAt)
    }

    @Test fun stopWithoutAQuestionOnlyBeforeAnythingWasMade() {
        val step = TaskStepSummary("plan", "Plan", state = StepState.RUNNING, rounds = 1)
        val task = TaskView(
            summary = run.copy(steps = listOf(step)), text = "", pace = Pace.BALANCED,
            workflow = Workflow(name = "Export"), workflowHash = "", deliverables = emptyList(),
        )
        fun with(change: TaskSummary.() -> TaskSummary) = task.copy(summary = task.summary.change()).canStopImmediately
        assertTrue(task.canStopImmediately)
        // A host that does not say what was made says nothing about it.
        assertFalse(task.copy(deliverables = null).canStopImmediately)
        assertFalse(task.copy(deliverables = listOf(TaskDeliveryEntry.Deliverable.PullRequest("https://example.org"))).canStopImmediately)
        assertFalse(with { copy(at = 2) })
        assertFalse(with { copy(status = TaskStatus.DONE) })
        assertFalse(with { copy(steps = listOf(step.copy(state = StepState.DONE))) })
        assertFalse(with { copy(steps = listOf(step.copy(rounds = 2))) })
        // What the step handed in waits for the person.
        assertFalse(task.copy(needs = listOf(TaskNeed.Review("plan", "r1"))).canStopImmediately)
    }
}
