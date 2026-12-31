package com.anzhiyu.yuyucode.android.ui.home

import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.HeldByUser
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepRoundSessionRef
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskFrom
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class WorkflowTaskHomeTreeTest {
    private fun testHost(): HostModel = HostModel(
        knownHost = KnownHost(name = "Test Host", publicKey = ByteArray(32) { 7 }),
        channel = FixtureChannel(),
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )

    @Test
    fun `step row with NEEDS_YOU state marks child as waiting even before step session summary loads`() {
        val host = testHost()
        try {
            val task = TaskSummary(
                id = "task-1",
                projectPath = "/work/app",
                title = "Interrupted workflow",
                workflowId = "wf-1",
                workflowName = "Feature flow",
                status = TaskStatus.RUNNING,
                needsYou = true,
                steps = listOf(
                    TaskStepSummary(
                        id = "design",
                        name = "Design",
                        state = StepState.NEEDS_YOU,
                        rounds = 1,
                        agentId = "claude-code",
                        sessionId = "sess-step-design",
                        startedAt = 1_500.0,
                    ),
                ),
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
            )
            val state = HostUiState(
                id = host.id,
                name = host.knownHost.name,
                linkVisual = HostLinkVisual.Online,
                tasks = listOf(task),
                loaded = true,
            )
            val node = buildHostHomeTree(host, state).single()
            val stepChild = node.children.single()
            assertTrue(stepChild.waits, "Step in NEEDS_YOU state should report waits = true")
            assertEquals(1, node.requestsCount, "Task waiting count must not be double counted")
        } finally {
            host.stop()
        }
    }

    @Test
    fun `stopped workflow goes to history and resumes below its source with a row per round`() {
        val host = testHost()
        try {
            val origin = SessionSummary(
                id = "sess-origin",
                agentId = "claude-code",
                projectPath = "/work/app",
                title = "Ship feature",
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
            )
            val r1Session = SessionSummary(
                id = "sess-api-r1",
                agentId = "codex",
                projectPath = "/work/app",
                title = "Backend API (Round 1)",
                status = SessionStatus.READY,
                origin = SessionOrigin.TASK,
                createdAt = 1_100.0,
                updatedAt = 1_500.0,
            )
            val r2Session = SessionSummary(
                id = "sess-api-r2",
                agentId = "codex",
                projectPath = "/work/app",
                title = "Backend API (Round 2)",
                status = SessionStatus.READY,
                attention = SessionAttention.UNREAD,
                origin = SessionOrigin.TASK,
                createdAt = 1_600.0,
                updatedAt = 1_900.0,
            )
            val task = TaskSummary(
                id = "task-interrupted",
                projectPath = "/work/app",
                title = "Ship feature",
                workflowId = "wf-1",
                workflowName = "Feature flow",
                status = TaskStatus.CANCELLED,
                error = true,
                from = TaskFrom(sessionId = "sess-origin"),
                steps = listOf(
                    TaskStepSummary(
                        id = "api",
                        name = "Backend API",
                        state = StepState.ERROR,
                        rounds = 2,
                        agentId = "codex",
                        sessionId = "sess-api-r2",
                        startedAt = 1_100.0,
                        roundSessions = listOf(
                            StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-api-r1", agentId = "codex"),
                            StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-api-r2", agentId = "codex"),
                        ),
                    ),
                ),
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
            )
            val state = HostUiState(
                id = host.id,
                name = host.knownHost.name,
                linkVisual = HostLinkVisual.Online,
                sessions = listOf(origin),
                tasks = listOf(task),
                taskSessionsById = mapOf(
                    r1Session.id to r1Session,
                    r2Session.id to r2Session,
                ),
                loaded = true,
            )

            val stopped = buildHostHomeTree(host, state).single()
            assertEquals(origin, stopped.session)
            assertEquals(task, stopped.endedRun)
            val fallback = HomeProject.rowsForHost(host, state).single()
            assertEquals(origin.projectPath, fallback.project?.path)
            assertEquals(listOf(task), fallback.history)

            val project = Project(path = "/work", name = "Work", folders = listOf(origin.projectPath))
            val relocated = task.copy(projectPath = "/work/other")
            val grouped = state.copy(projects = listOf(project), tasks = listOf(relocated))
            val record = HomeProject.rowsForHost(host, grouped).single()
            assertEquals(project.path, record.project?.path)
            assertEquals(listOf(relocated), record.history)
            assertFalse(record.withoutNodes(setOf(stopped.stableListKey)).isEmptyProject)

            val resumed = grouped.copy(tasks = listOf(relocated.copy(status = TaskStatus.RUNNING)))
            val nodes = buildHostHomeTree(host, resumed)
            assertEquals(listOf(origin.id, task.id), nodes.map { it.parentId })
            val active = HomeProject.rowsForHost(host, resumed).single()
            assertTrue(active.history.isEmpty())
            assertEquals(listOf(origin.id, task.id), active.nodes.map { it.parentId })
            val node = nodes.last()
            assertTrue(node.isTask)
            assertFalse(node.isInterrupted)
            assertEquals(2, node.children.size)
            val round1 = node.children[0]
            assertEquals("sess-api-r1", round1.sessionId)
            assertEquals(1, round1.roundNumber)
            assertFalse(round1.isLatestRound)
            assertFalse(round1.failed)
            assertEquals(r1Session, round1.session)

            val round2 = node.children[1]
            assertEquals("sess-api-r2", round2.sessionId)
            assertEquals(2, round2.roundNumber)
            assertTrue(round2.isLatestRound)
            assertTrue(round2.failed)
            assertEquals(r2Session, round2.session)
            assertTrue(round2.isUnread)
            assertFalse(round2.showsUnreadDot, "Failed indicator takes priority over unread dot")

            // Stopped (CANCELLED) workflow is calm: not interrupted, not needsYou, no failed step error.
            val stoppedNode = stopped
            assertFalse(stoppedNode.isInterrupted)
            assertFalse(stoppedNode.needsYou)
            assertNull(stoppedNode.stoppedReason)
            assertTrue(stoppedNode.children.isEmpty())
            assertFalse(HomeChild(step = task.steps.single(), taskStopped = true).failed)

            // Held step never shows as waiting or failed in the Home tree.
            val heldTask = task.copy(
                status = TaskStatus.RUNNING,
                error = true,
                needsYou = false,
                steps = listOf(task.steps.single().copy(heldByUser = HeldByUser.STOPPED)),
            )
            val heldNode = buildHostHomeTree(host, state.copy(tasks = listOf(heldTask))).single { it.isTask }
            assertFalse(heldNode.needsYou)
            assertNull(heldNode.stoppedReason)
            assertFalse(heldNode.children.last().failed)
            assertFalse(heldNode.children.last().waits)

            // Expand/collapse toggle respects defaultOpen and foldedParents
            assertFalse(isHomeNodeExpanded(node, emptySet()))
            assertTrue(isHomeNodeExpanded(node, setOf(node.id)))
            assertTrue(nodes.first().children.isEmpty())
        } finally {
            host.stop()
        }
    }

    @Test
    fun `the record of an archived project stays with it instead of moving to No project`() {
        val host = testHost()
        try {
            val open = Project(path = "/work/app", name = "App")
            val put = Project(path = "/work/old", name = "Old", folders = listOf("/work/old-api"), archivedAt = 3_000.0)
            val stopped = TaskSummary(
                id = "run-1", projectPath = put.path, title = "Ship it", workflowId = "wf-1", workflowName = "Feature flow",
                status = TaskStatus.CANCELLED, createdAt = 1_000.0, updatedAt = 2_000.0,
            )
            val state = HostUiState(
                id = host.id,
                name = host.knownHost.name,
                linkVisual = HostLinkVisual.Online,
                projects = listOf(open, put),
                tasks = listOf(stopped, stopped.copy(id = "run-2", projectPath = "/work/old-api")),
                loaded = true,
            )
            val row = HomeProject.rowsForHost(host, state).single()
            assertEquals(open.path, row.project?.path)
            assertTrue(row.history.isEmpty())
        } finally {
            host.stop()
        }
    }

    @Test
    fun `workflow task started from scratch session appears under No project without double counting`() {
        val host = testHost()
        try {
            val scratchPath = "C:\\Users\\demo\\AppData\\Roaming\\Kettu\\scratch\\scratch-2026-12-25-abcdef"
            val regularProject = Project(path = "C:\\work\\plugin", name = "plugin")
            val origin = SessionSummary(
                id = "sess-scratch-origin",
                agentId = "codex",
                projectPath = scratchPath,
                scratch = true,
                title = "Investigate Pi on Windows",
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                createdAt = 1_000.0,
                updatedAt = 1_500.0,
            )
            val stepSession = SessionSummary(
                id = "sess-scratch-step-1",
                agentId = "codex",
                projectPath = scratchPath,
                scratch = true,
                title = "Analyze requirements",
                status = SessionStatus.RUNNING,
                origin = SessionOrigin.TASK,
                createdAt = 1_600.0,
                updatedAt = 2_000.0,
            )
            val scratchTask = TaskSummary(
                id = "task-scratch",
                projectPath = scratchPath,
                title = "Investigate Pi on Windows",
                workflowId = "wf-1",
                workflowName = "Feature flow",
                status = TaskStatus.RUNNING,
                running = true,
                from = TaskFrom(sessionId = origin.id),
                steps = listOf(
                    TaskStepSummary(
                        id = "analyze",
                        name = "Analyze requirements",
                        state = StepState.RUNNING,
                        rounds = 1,
                        agentId = "codex",
                        sessionId = stepSession.id,
                        startedAt = 1_600.0,
                    ),
                ),
                createdAt = 1_550.0,
                updatedAt = 2_000.0,
            )
            val state = HostUiState(
                id = host.id,
                name = host.knownHost.name,
                linkVisual = HostLinkVisual.Online,
                projects = listOf(regularProject),
                sessions = listOf(origin, stepSession),
                tasks = listOf(scratchTask),
                loaded = true,
            )

            val tree = buildHostHomeTree(host, state)
            assertEquals(listOf(origin.id, scratchTask.id), tree.map { it.parentId })
            val taskNode = tree.last()
            assertTrue(taskNode.isTask)
            assertTrue(taskNode.scratch, "Workflow task started from scratch session must be marked scratch")

            val rows = HomeProject.rowsForHost(host, state)
            val noProjectRow = rows.firstOrNull { it.project == null }
            assertEquals(listOf(origin.id, "task-scratch"), noProjectRow?.nodes?.map { it.parentId })
            assertEquals(
                listOf(null, regularProject.path),
                rows.map { it.project?.path },
                "Scratch workflow task must not create a synthetic fallback project row",
            )

            val groups = buildHomeProjectGroups(state, tree, projectFilter = null)
            assertEquals(
                listOf(origin.id, "task-scratch"),
                groups.firstOrNull { it.scratch }?.nodes?.map { it.parentId },
            )

            val cache = hostHomeDerivedCache(host, state)
            assertEquals(1, cache.runningCount, "Running scratch workflow task must count once")
            assertEquals(0, cache.needsCount)
            assertEquals(1, noProjectRow?.runningCount)
            assertEquals(0, noProjectRow?.waitingCount)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `scratch workflow task falls under No project even when origin is missing and respects registered projects`() {
        val host = testHost()
        try {
            val scratchDir = "/home/demo/.config/Kettu/scratch/scratch-2026-12-25-12ab34"
            val registeredScratchNamed = Project(
                path = "/work/scratch-2026-12-25-99ff00",
                name = "scratch-demo",
            )
            val orphanScratchTask = TaskSummary(
                id = "task-orphan-scratch",
                projectPath = scratchDir,
                title = "Orphan scratch task",
                workflowId = "wf-1",
                workflowName = "Feature flow",
                status = TaskStatus.RUNNING,
                needsYou = true,
                steps = listOf(
                    TaskStepSummary(
                        id = "s1",
                        name = "Review",
                        state = StepState.NEEDS_YOU,
                        rounds = 1,
                        agentId = "claude-code",
                        sessionId = "sess-orphan-step",
                        startedAt = 2_000.0,
                    ),
                ),
                createdAt = 1_900.0,
                updatedAt = 2_500.0,
            )
            val registeredTask = TaskSummary(
                id = "task-registered",
                projectPath = registeredScratchNamed.path,
                title = "Registered project task",
                workflowId = "wf-1",
                workflowName = "Feature flow",
                status = TaskStatus.DONE,
                createdAt = 1_000.0,
                updatedAt = 1_200.0,
            )
            val state = HostUiState(
                id = host.id,
                name = host.knownHost.name,
                linkVisual = HostLinkVisual.Online,
                projects = listOf(registeredScratchNamed),
                tasks = listOf(orphanScratchTask, registeredTask),
                loaded = true,
            )

            val rows = HomeProject.rowsForHost(host, state)
            val noProjectRow = rows.firstOrNull { it.project == null }
            val registeredRow = rows.firstOrNull { it.project?.path == registeredScratchNamed.path }
            assertEquals(listOf("task-orphan-scratch"), noProjectRow?.nodes?.map { it.parentId })
            assertEquals(listOf("task-registered"), registeredRow?.nodes?.map { it.parentId })
            assertEquals(2, rows.size)

            val cache = hostHomeDerivedCache(host, state)
            assertEquals(1, cache.needsCount, "Waiting scratch task must not be double counted")
            assertEquals(0, cache.runningCount)
        } finally {
            host.stop()
        }
    }
}
