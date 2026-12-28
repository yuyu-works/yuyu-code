package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class SessionBoardWorkTest {
    private fun agent(id: String, parent: String = "p") = SessionSummary(
        id, "a", "/p", status = SessionStatus.RUNNING, origin = SessionOrigin.SUBAGENT, parentId = parent,
    )
    private val task = BackgroundTask("t", "shell", "Build")

    @Test
    fun clearedHostReportOverridesStaleDescendants() {
        val rows = listOf(agent("a"), agent("b", "a").copy(status = SessionStatus.STARTING))
        fun work(fields: String, extra: List<SessionSummary> = emptyList()): SessionBoardWork {
            val root = ModelJson.decodeFromString<SessionSummary>(
                """{"id":"p","agentId":"a","projectPath":"/p","status":"ready","origin":"user"$fields}""",
            )
            return sessionBoardWork("p", rows + root + extra, listOf(task.copy(status = BackgroundTask.Status.STOPPED)), true)
        }
        assertEquals(2, work("").agentCount)
        val cleared = work(""","stillRunning":null""")
        assertEquals(false, cleared.hasWork)
        assertEquals(emptyList<SessionSummary>(), cleared.runningAgents)
        assertEquals(0, work(""","stillRunning":{"commands":1,"subagents":0}""").agentCount)
        val waiting = work(""","stillRunning":{"subagents":1}""", listOf(agent("ask").copy(permissionCount = 1)))
        assertEquals(listOf("ask"), waiting.waitingAgents.map { it.id })
        assertEquals(false, waiting.hasWork)
    }

    @Test
    fun currentThreadAndReconnect() {
        val sessions = listOf(agent("p", "other").copy(status = SessionStatus.READY), agent("a"))
        fun work(id: String, tasks: List<BackgroundTask>, live: Boolean = true) =
            sessionBoardWork(id, sessions, tasks, live)
        assertEquals(1, work("p", emptyList()).runningCount)
        assertEquals(2, work("p", listOf(task, task)).runningCount)
        assertEquals(0, work("next", emptyList()).runningCount)
        assertEquals(1, work("next", listOf(task)).runningCount)
        val cached = work("p", listOf(task), false)
        assertEquals(0, cached.runningCount)
        assertEquals(2, cached.lastCount)
        assertEquals(2, work("p", listOf(task)).runningCount)
        val closed = agent("a").copy(status = SessionStatus.CLOSED)
        assertEquals(0, sessionBoardWork("p", sessions + closed, emptyList(), true).lastCount)
        for (status in listOf(BackgroundTask.Status.COMPLETED, BackgroundTask.Status.FAILED, BackgroundTask.Status.STOPPED)) {
            val end = task.copy(status = status)
            assertEquals(1, work("p", listOf(task, end)).runningCount)
            assertEquals(0, work("next", listOf(end)).runningCount)
        }
    }

    @Test
    fun traversesOnlyUnarchivedAgents() {
        val sessions = listOf(
            agent("a").copy(status = SessionStatus.CLOSED), agent("b", "a"), agent("p", "b"),
            agent("b", "a").copy(status = SessionStatus.STARTING), agent("ask").copy(permissionCount = 1),
            agent("old").copy(archivedAt = 1.0), agent("hidden", "old"),
            agent("user").copy(origin = SessionOrigin.USER), agent("other", "user"),
            agent("failed").copy(status = SessionStatus.FAILED), agent("wait").copy(status = SessionStatus.AWAITING_PERMISSION),
        )
        val board = sessionBoardWork("p", sessions, listOf(task), true)
        assertEquals(listOf("b"), board.runningAgents.map { it.id })
        assertEquals(setOf("ask", "wait"), board.waitingAgents.map { it.id }.toSet())
        assertEquals(2, board.runningCount)
    }

    @Test
    fun ignoresIdleServersButKeepsSchedulesAndMonitors() {
        val tasks = ModelJson.decodeFromString<List<BackgroundTask>>(
            """[{"id":"d","kind":"shell","daemon":true,"title":"","status":"running"},
                {"id":"m","kind":"monitor","daemon":true,"title":"","status":"running"},
                {"id":"s","kind":"shell","schedule":{"mode":"timer"},"title":"","status":"running"}]""",
        )
        val work = sessionBoardWork("p", emptyList(), tasks + task, true, hasSwarm = true)
        assertEquals(setOf("m", "s"), work.runningTasks.map { it.id }.toSet())
        assertEquals(setOf("d", "m", "s", "t"), work.boardTasks.map { it.id }.toSet())
        assertEquals(2, sessionBoardWork("p", emptyList(), tasks, true).runningCount)
    }

    @Test
    fun mergesHostReportsWithoutCountingApprovals() {
        val root = agent("p", "other").copy(status = SessionStatus.READY, origin = SessionOrigin.USER)
        val rows = listOf(agent("a"), agent("ask").copy(permissionCount = 1),
            agent("wait", "a").copy(status = SessionStatus.AWAITING_PERMISSION))
        val timer = ModelJson.decodeFromString<BackgroundTask>(
            """{"id":"timer","kind":"shell","title":"","schedule":{"mode":"timer"}}""",
        )
        fun work(still: StillRunning?, live: Boolean = true) =
            sessionBoardWork("p", rows + root.copy(stillRunning = still), listOf(task, task, timer), live)
        val report = StillRunning(commands = 1, subagents = 4, monitors = 1, workflows = 1, scheduled = 2)
        assertEquals(7, work(report).runningCount)
        assertEquals(7, work(report, false).lastCount)
        assertEquals(0, work(report, false).runningCount)
        assertEquals(3, work(StillRunning(subagents = 3)).runningCount)
        assertEquals(3, work(null).runningCount)
    }

    @Test
    fun summaryOnlyWorkAndUnknownCounts() {
        val root = agent("p", "other").copy(status = SessionStatus.READY, origin = SessionOrigin.USER)
        fun work(still: StillRunning?, id: String = "p") =
            sessionBoardWork(id, listOf(root.copy(stillRunning = still)), emptyList(), true)
        val report = StillRunning(subagents = 3, scheduled = 2)
        assertEquals(2, work(report).taskCount)
        assertEquals(3, work(report).agentCount)
        assertEquals(emptyList<BackgroundTask>(), work(report).boardTasks)
        assertEquals(emptyList<SessionSummary>(), work(report).runningAgents)
        assertEquals(false, work(report, "other").hasWork)
        val unnamed = work(StillRunning(unnamed = true))
        assertEquals(true, unnamed.hasWork)
        assertEquals(0, unnamed.taskCount)
        assertEquals(false, work(null).hasWork)
    }

    @Test
    fun swarmWorkDoesNotLoseUnrelatedAgentsToApprovals() {
        val root = agent("p", "other").copy(
            status = SessionStatus.READY, origin = SessionOrigin.USER,
            stillRunning = StillRunning(subagents = 3, monitors = 1, scheduled = 1),
        )
        val ask = agent("ask").copy(permissionCount = 1)
        val wait = agent("wait", "ask").copy(status = SessionStatus.AWAITING_PERMISSION)
        val monitor = ModelJson.decodeFromString<BackgroundTask>(
            """{"id":"m","kind":"monitor","title":"","schedule":{"mode":"timeout"}}""",
        )
        val work = sessionBoardWork(
            "p", listOf(root, ask, wait), listOf(monitor), true, hasSwarm = true,
            swarmMembers = listOf(
                SwarmMember("lead", role = SwarmMemberRole.COORDINATOR, state = SwarmMemberState.WORKING),
                SwarmMember("ask", sessionId = "ask", state = SwarmMemberState.WORKING),
                SwarmMember("build", state = SwarmMemberState.WORKING),
                SwarmMember("verify", state = SwarmMemberState.WORKING),
            ),
        )
        assertEquals(2, work.agentCount)
        assertEquals(2, work.taskCount)
        assertEquals(4, work.runningCount)
    }
}
