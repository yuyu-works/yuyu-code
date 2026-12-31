package com.anzhiyu.yuyucode.android.ui.tasks

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.kit.model.HandedDocument
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.RoundState
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskEnd
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskNote
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowStep

class TaskScreenStateTest {
    private class FakeBackend(
        var defaultViewMode: String? = null,
        initialTaskModes: Map<String, String> = emptyMap(),
    ) : TaskScreenStateBackend {
        var taskModes: LinkedHashMap<String, String> = LinkedHashMap(initialTaskModes)

        override fun readDefaultViewMode(): String? = defaultViewMode

        override fun writeDefaultViewMode(rawValue: String) {
            defaultViewMode = rawValue
        }

        override fun readTaskViewModes(): Map<String, String> = LinkedHashMap(taskModes)

        override fun writeTaskViewModes(modes: Map<String, String>) {
            taskModes = LinkedHashMap(modes)
        }
    }

    private fun buildTaskView(
        id: String = "task-1",
        status: TaskStatus = TaskStatus.RUNNING,
        end: TaskEnd? = null,
        stepIds: List<String> = listOf("plan", "build", "test", "ship"),
        stepSummaries: List<TaskStepSummary> = emptyList(),
        at: Int? = null,
        rounds: List<RoundView> = emptyList(),
        needs: List<TaskNeed> = emptyList(),
        notes: List<TaskNote> = emptyList(),
        deliverables: List<TaskDeliveryEntry.Deliverable>? = null,
    ): TaskView = TaskView(
        summary = TaskSummary(
            id = id,
            projectPath = "/repo",
            title = "Workflow task",
            workflowId = "wf-1",
            workflowName = "Ship feature",
            status = status,
            end = end,
            steps = stepSummaries,
            at = at,
        ),
        text = "Implement feature",
        pace = Pace.BALANCED,
        workflow = Workflow(
            name = "Ship feature",
            steps = stepIds.map { WorkflowStep(id = it, name = it) },
        ),
        workflowHash = "hash",
        notes = notes,
        rounds = rounds,
        needs = needs,
        deliverables = deliverables,
    )

    // ------------------------------------------------------------------------
    // TaskScreenStateStore persistence & cache tests
    // ------------------------------------------------------------------------

    @Test
    fun `comment delivery stays with the chosen session across updates and requires a new choice after removal`() {
        val store = TaskScreenStateStore(FakeBackend())
        val first = SessionSummary(id = "first", agentId = "agent", projectPath = "/repo", status = SessionStatus.READY)
        val second = first.copy(id = "second")
        val target = store.commentTarget("host", "doc", first.id)
        assertEquals(first, target.resolve(listOf(first, second)))
        target.sessionId = second.id

        val updated = second.copy(title = "New title")
        val reordered = listOf(first.copy(id = "new"), updated, first)
        val reopened = store.commentTarget("host", "doc", reordered.first().id)
        assertEquals(updated, reopened.resolve(reordered))
        assertNull(reopened.resolve(listOf(first, updated.copy(archivedAt = 42.0))))
        assertTrue(reopened.canSend(second, reordered))
        assertFalse(reopened.canSend(second, listOf(first, second.copy(projectPath = "/elsewhere"))))
        assertNull(reopened.resolve(emptyList()))
        assertNull(reopened.resolve(listOf(first)))
        assertNull(store.commentTarget("host", "doc", first.id).resolve(listOf(first)))
        reopened.sessionId = first.id
        assertFalse(reopened.canSend(second, reordered))
        assertEquals(first, reopened.resolve(listOf(first)))
    }

    @Test
    fun `the open comment sheet follows eligible session changes until a manual selection`() {
        val first = SessionSummary(id = "a", agentId = "agent", projectPath = "/repo", status = SessionStatus.READY)
        val next = first.copy(id = "b")
        val target = TaskCommentTarget(first.id)
        assertEquals(first, target.resolve(listOf(first, next)))
        assertEquals(next, target.resolve(listOf(next)))
        assertTrue(target.canSend(next, listOf(first.copy(archivedAt = 1.0), next)))
        assertFalse(target.canSend(first, listOf(next)))
        target.sessionId = next.id
        assertNull(target.resolve(listOf(first)))
    }

    @Test
    fun `reopening comments refreshes a default until the user makes a choice`() {
        val store = TaskScreenStateStore(FakeBackend())
        assertEquals("a", store.commentTarget("host", "doc", "a").sessionId)
        val reopened = store.commentTarget("host", "doc", "b")
        assertEquals("b", reopened.sessionId)
        reopened.sessionId = "b"
        assertEquals("b", store.commentTarget("host", "doc", "c").sessionId)
    }

    @Test
    fun `comment destinations belong to a computer and document and leave with the pairing`() {
        val store = TaskScreenStateStore(FakeBackend())
        store.commentTarget("a", "doc", "first").sessionId = "other"
        assertEquals("first", store.commentTarget("a", "another-doc", "first").sessionId)
        assertEquals("first", store.commentTarget("b", "doc", "first").sessionId)
        assertEquals("other", store.commentTarget("a", "doc", "first").sessionId)
        store.clearInMemoryForHost("a")
        assertEquals("first", store.commentTarget("a", "doc", "first").sessionId)
        store.commentTarget("a", "doc", "first").sessionId = "other"
        store.removeHost("a")
        assertEquals("first", store.commentTarget("a", "doc", "first").sessionId)
    }

    @Test
    fun `defaults to Timeline and persists both per-task and global view mode across restarts`() {
        val backend = FakeBackend()
        val store = TaskScreenStateStore(backend)
        val taskA = TaskRef("host-1", "task-a")
        val taskB = TaskRef("host-1", "task-b")
        val taskC = TaskRef("host-1", "task-c")

        assertEquals(TaskViewMode.Timeline, store.resolveInitialViewMode(taskA))

        store.setViewMode(taskA, TaskViewMode.Flowchart)
        assertEquals(TaskViewMode.Flowchart, store.resolveInitialViewMode(taskA))
        assertEquals(TaskViewMode.Flowchart, store.resolveInitialViewMode(taskB))

        // Switching taskB back to Timeline updates global default while keeping taskA on Flowchart.
        store.setViewMode(taskB, TaskViewMode.Timeline)
        assertEquals(TaskViewMode.Flowchart, store.resolveInitialViewMode(taskA))
        assertEquals(TaskViewMode.Timeline, store.resolveInitialViewMode(taskB))
        assertEquals(TaskViewMode.Timeline, store.resolveInitialViewMode(taskC))

        // Simulate process restart with the same backend.
        val restarted = TaskScreenStateStore(backend)
        assertEquals(TaskViewMode.Flowchart, restarted.resolveInitialViewMode(taskA))
        assertEquals(TaskViewMode.Timeline, restarted.resolveInitialViewMode(taskB))
        assertEquals(TaskViewMode.Timeline, restarted.resolveInitialViewMode(taskC))
        // Where a page was left is not kept over a restart.
        assertNull(restarted.stateFor(taskA))
    }

    @Test
    fun `ignores invalid raw values read from backend`() {
        val backend = FakeBackend(
            defaultViewMode = "corrupted",
            initialTaskModes = mapOf(
                "host-1/task-bad" to "unknown_mode",
                "host-1/task-good" to "flowchart",
            ),
        )
        val store = TaskScreenStateStore(backend)
        assertEquals(TaskViewMode.Timeline, store.resolveInitialViewMode(TaskRef("host-1", "task-bad")))
        assertEquals(TaskViewMode.Flowchart, store.resolveInitialViewMode(TaskRef("host-1", "task-good")))
    }

    @Test
    fun `keeps where a page was left and its snapshot per task`() {
        val store = TaskScreenStateStore(FakeBackend())
        val ref = TaskRef("host-1", "task-1")
        val view = buildTaskView(id = "task-1")

        store.savePlace(ref, scroll = 128, unfolded = "build")
        store.saveView(ref, view)

        val restored = store.stateFor(ref)!!
        assertEquals(128, restored.scroll)
        assertEquals("build", restored.unfolded)
        assertEquals(view, restored.cachedView)

        store.savePlace(ref, scroll = -3, unfolded = null)
        assertEquals(0, store.stateFor(ref)!!.scroll)
        assertNull(store.stateFor(ref)!!.unfolded)
        assertEquals(view, store.stateFor(ref)!!.cachedView)
    }

    @Test
    fun `enforces LRU bounds on persisted view modes and cached snapshots`() {
        val backend = FakeBackend()
        val store = TaskScreenStateStore(
            backend = backend,
            maxPersistedViewModes = 2,
            maxInMemoryStates = 3,
            maxCachedSnapshots = 1,
        )
        val t1 = TaskRef("h", "1")
        val t2 = TaskRef("h", "2")
        val t3 = TaskRef("h", "3")

        store.setViewMode(t1, TaskViewMode.Flowchart)
        store.setViewMode(t2, TaskViewMode.Timeline)
        store.setViewMode(t3, TaskViewMode.Timeline)

        // Only t2 and t3 remain persisted (LRU cap = 2).
        assertEquals(setOf("h/2", "h/3"), backend.taskModes.keys)

        // Snapshot cap evicts cachedView from older entries while keeping lightweight scroll state.
        store.savePlace(t1, 320, null)
        store.saveView(t1, buildTaskView(id = "1"))
        store.saveView(t2, buildTaskView(id = "2"))

        assertNull(store.stateFor(t1)!!.cachedView)
        assertEquals(320, store.stateFor(t1)!!.scroll)
        assertNotNull(store.stateFor(t2)!!.cachedView)
    }

    @Test
    fun `removeTask, clearInMemoryForHost, and removeHost prune entries cleanly`() {
        val backend = FakeBackend()
        val store = TaskScreenStateStore(backend)
        val h1a = TaskRef("host-1", "a")
        val h1b = TaskRef("host-1", "b")
        val h2a = TaskRef("host-2", "a")

        store.setViewMode(h1a, TaskViewMode.Flowchart)
        store.setViewMode(h1b, TaskViewMode.Flowchart)
        store.setViewMode(h2a, TaskViewMode.Flowchart)
        store.savePlace(h1a, 10, null)
        store.savePlace(h1b, 0, "build")
        store.savePlace(h2a, 5, null)

        store.removeTask(h1a)
        assertNull(store.stateFor(h1a))
        assertFalse("host-1/a" in backend.taskModes)
        assertTrue("host-1/b" in backend.taskModes)

        // clearInMemoryForHost clears volatile cache only (keeps persisted mode for account switch).
        store.clearInMemoryForHost("host-1")
        assertNull(store.stateFor(h1b))
        assertTrue("host-1/b" in backend.taskModes)
        assertEquals(TaskViewMode.Flowchart, store.resolveInitialViewMode(h1b))

        // removeHost clears both in-memory and persisted entries for that host only.
        store.removeHost("host-1")
        assertFalse("host-1/b" in backend.taskModes)
        assertTrue("host-2/a" in backend.taskModes)
        assertNotNull(store.stateFor(h2a))
    }

    @Test
    fun `step drafts stay isolated across hosts, tasks, and steps and drop empty values`() {
        val store = TaskScreenStateStore(FakeBackend())
        val h1t1 = TaskRef("host-1", "task-1")
        val h1t2 = TaskRef("host-1", "task-2")
        val h2t1 = TaskRef("host-2", "task-1")
        val review = "review/plan/r-1"
        val person = "person/ship/r-2"

        store.writeStepDraft(h1t1, review, TaskStepDraft(text = "Check section 2"))
        store.writeStepDraft(h1t1, person, TaskStepDraft(text = "Ship it", outcome = "approve"))
        store.writeStepDraft(h1t2, review, TaskStepDraft(text = "Different task"))
        store.writeStepDraft(h2t1, review, TaskStepDraft(text = "Different host"))

        assertEquals(TaskStepDraft(text = "Check section 2"), store.stepDraft(h1t1, review))
        assertEquals(TaskStepDraft(text = "Ship it", outcome = "approve"), store.stepDraft(h1t1, person))
        assertEquals(TaskStepDraft(text = "Different task"), store.stepDraft(h1t2, review))
        assertEquals(TaskStepDraft(text = "Different host"), store.stepDraft(h2t1, review))
        assertEquals(TaskStepDraft(), store.stepDraft(h2t1, person))

        // Writing back an empty draft removes it and reads back as default empty.
        store.writeStepDraft(h1t1, review, TaskStepDraft())
        assertEquals(TaskStepDraft(), store.stepDraft(h1t1, review))
        assertEquals(TaskStepDraft(text = "Ship it", outcome = "approve"), store.stepDraft(h1t1, person))
    }

    @Test
    fun `stepDraftSent clears only an unchanged draft and preserves edits made in flight`() {
        val store = TaskScreenStateStore(FakeBackend())
        val ref = TaskRef("host-1", "task-1")
        val review = "review/plan/r-1"
        val person = "person/ship/r-2"

        val sentReview = TaskStepDraft(text = "Please fix tests")
        store.writeStepDraft(ref, review, sentReview)
        store.stepDraftSent(ref, review, sentReview)
        assertEquals(TaskStepDraft(), store.stepDraft(ref, review))

        // Text edited while the answer was in flight stays.
        val firstText = TaskStepDraft(text = "First note")
        val editedText = TaskStepDraft(text = "Edited while sending")
        store.writeStepDraft(ref, review, firstText)
        store.writeStepDraft(ref, review, editedText)
        store.stepDraftSent(ref, review, firstText)
        assertEquals(editedText, store.stepDraft(ref, review))

        // Chosen outcome changed while the answer was in flight stays.
        val firstPick = TaskStepDraft(text = "Reason", outcome = "ship")
        val secondPick = TaskStepDraft(text = "Reason", outcome = "hold")
        store.writeStepDraft(ref, person, firstPick)
        store.writeStepDraft(ref, person, secondPick)
        store.stepDraftSent(ref, person, firstPick)
        assertEquals(secondPick, store.stepDraft(ref, person))
    }

    @Test
    fun `removeTask, reconcileHostTasks, clearInMemoryForHost, and removeHost clear only matching step drafts`() {
        val store = TaskScreenStateStore(FakeBackend())
        val h1a = TaskRef("host-1", "a")
        val h1b = TaskRef("host-1", "b")
        val h1c = TaskRef("host-1", "c")
        val h2a = TaskRef("host-2", "a")
        val step1 = "review/plan/r-1"
        val step2 = "blocked/build"

        store.writeStepDraft(h1a, step1, TaskStepDraft(text = "h1a-1"))
        store.writeStepDraft(h1a, step2, TaskStepDraft(text = "h1a-2"))
        store.writeStepDraft(h1b, step1, TaskStepDraft(text = "h1b-1"))
        store.writeStepDraft(h1c, step1, TaskStepDraft(text = "h1c-1"))
        store.writeStepDraft(h2a, step1, TaskStepDraft(text = "h2a-1"))

        store.removeTask(h1a)
        assertEquals(TaskStepDraft(), store.stepDraft(h1a, step1))
        assertEquals(TaskStepDraft(), store.stepDraft(h1a, step2))
        assertEquals(TaskStepDraft(text = "h1b-1"), store.stepDraft(h1b, step1))
        assertEquals(TaskStepDraft(text = "h1c-1"), store.stepDraft(h1c, step1))
        assertEquals(TaskStepDraft(text = "h2a-1"), store.stepDraft(h2a, step1))

        store.reconcileHostTasks("host-1", mapOf("b" to buildTaskView(id = "b").summary))
        assertEquals(TaskStepDraft(), store.stepDraft(h1c, step1))
        assertEquals(TaskStepDraft(text = "h1b-1"), store.stepDraft(h1b, step1))
        assertEquals(TaskStepDraft(text = "h2a-1"), store.stepDraft(h2a, step1))

        store.clearInMemoryForHost("host-1")
        assertEquals(TaskStepDraft(), store.stepDraft(h1b, step1))
        assertEquals(TaskStepDraft(text = "h2a-1"), store.stepDraft(h2a, step1))

        store.writeStepDraft(h1b, step1, TaskStepDraft(text = "h1b-again"))
        store.removeHost("host-1")
        assertEquals(TaskStepDraft(), store.stepDraft(h1b, step1))
        assertEquals(TaskStepDraft(text = "h2a-1"), store.stepDraft(h2a, step1))
    }

    // ------------------------------------------------------------------------
    // Review dock: which waiting step it shows, and whether a document opens
    // ------------------------------------------------------------------------

    @Test
    fun `dock stays on its step while other steps are answered or start waiting`() {
        val build = TaskNeed.Review("build", "r-build-1")
        val guide = TaskNeed.Review("guide", "r-guide-1")
        val ship = TaskNeed.Person("ship", "r-ship-1")

        // Nothing shown yet: the first one that waits.
        assertEquals(build, shownTaskNeed(listOf(build, guide), null))
        // An earlier step answered elsewhere, or a new one ahead of it, does not move the dock.
        assertEquals(guide, shownTaskNeed(listOf(build, guide), taskNeedKey(guide)))
        assertEquals(guide, shownTaskNeed(listOf(guide, ship), taskNeedKey(guide)))
        assertEquals(guide, shownTaskNeed(listOf(build, guide, ship), taskNeedKey(guide)))
        // Once the shown step is answered: the first one that still waits, or none.
        assertEquals(build, shownTaskNeed(listOf(build, ship), taskNeedKey(guide)))
        assertNull(shownTaskNeed(emptyList(), taskNeedKey(guide)))
        // A later round of the same step is a new review, not the one that was shown.
        val guideAgain = TaskNeed.Review("guide", "r-guide-2")
        assertEquals(build, shownTaskNeed(listOf(build, guideAgain), taskNeedKey(guide)))
    }

    @Test
    fun `review offers a document only when its own round handed one in`() {
        val noteOnly = RoundView(id = "r-1", stepId = "plan", n = 1, state = RoundState.REVIEWING, note = "Done")
        val withDocument = RoundView(
            id = "r-2",
            stepId = "plan",
            n = 2,
            state = RoundState.REVIEWING,
            document = HandedDocument(artifactId = "doc-1", version = 1, title = "Plan"),
        )
        val rounds = listOf(noteOnly, withDocument)

        assertFalse(taskReviewHasDocument(TaskNeed.Review("plan", "r-1"), rounds))
        assertTrue(taskReviewHasDocument(TaskNeed.Review("plan", "r-2"), rounds))
        assertFalse(taskReviewHasDocument(TaskNeed.Review("plan", "r-gone"), rounds))
    }
}
