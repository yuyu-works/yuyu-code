package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class SessionBoardWorkTest {
    private fun agent(id: String, parent: String = "p") = SessionSummary(
        id, "a", "/p", status = SessionStatus.RUNNING, origin = SessionOrigin.SUBAGENT, parentId = parent,
    )
    private val task = BackgroundTask("t", "shell", "Build")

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
        assertEquals(2, sessionBoardWork("p", emptyList(), tasks, true).runningCount)
    }
}
