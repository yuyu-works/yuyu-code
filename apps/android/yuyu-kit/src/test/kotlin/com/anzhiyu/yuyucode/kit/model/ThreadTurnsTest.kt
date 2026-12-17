package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.encodeToString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ThreadTurnsTest {

    @Test
    fun `SessionView derives waitingBackground, isActivelyRunning, and turnRunState accurately`() {
        val running = SessionView(
            id = "s1",
            agentId = "claude-code",
            projectPath = "/tmp",
            status = SessionStatus.RUNNING,
            waitingBackground = null,
        )
        assertFalse(running.isWaitingBackground)
        assertTrue(running.isActivelyRunning)
        assertEquals(TurnRunState.RUNNING, running.turnRunState)

        val waitingBg = running.copy(waitingBackground = true)
        assertTrue(waitingBg.isWaitingBackground)
        assertFalse(waitingBg.isActivelyRunning)
        assertEquals(TurnRunState.WAITING_BACKGROUND, waitingBg.turnRunState)

        val awaitingPerm = running.copy(status = SessionStatus.AWAITING_PERMISSION, waitingBackground = true)
        assertFalse(awaitingPerm.isWaitingBackground)
        assertTrue(awaitingPerm.isActivelyRunning)
        assertEquals(TurnRunState.RUNNING, awaitingPerm.turnRunState)

        val ready = running.copy(status = SessionStatus.READY, waitingBackground = true)
        assertFalse(ready.isWaitingBackground)
        assertFalse(ready.isActivelyRunning)
        assertEquals(TurnRunState.IDLE, ready.turnRunState)

        val decoded = ModelJson.decodeFromString<SessionView>(ModelJson.encodeToString(waitingBg))
        assertEquals(true, decoded.waitingBackground)
        assertEquals(TurnRunState.WAITING_BACKGROUND, decoded.turnRunState)
    }

    @Test
    fun `allowsClosingItems defers while actively running even when intermediate TurnEnd exists`() {
        val entries = listOf<ThreadEntry>(
            ThreadEntry.User(UserEntry(id = "u1", content = listOf(UserContent.Text("Build it")))),
            ThreadEntry.Tool(ToolEntry(id = "t1", title = "Edit", toolKind = ToolEntry.Kind.EDIT, status = ToolEntry.Status.COMPLETED)),
            ThreadEntry.Agent(AgentEntry(id = "a1", markdown = "First pass done")),
            ThreadEntry.TurnEnd(TurnEndEntry(id = "te1", stopReason = StopReason.END_TURN, durationMs = 2000.0)),
        )
        assertFalse(TurnSettlement.allowsClosingItems(entries, TurnRunState.RUNNING))
        assertTrue(TurnSettlement.allowsClosingItems(entries, TurnRunState.WAITING_BACKGROUND))
        assertTrue(TurnSettlement.allowsClosingItems(entries, TurnRunState.IDLE))
    }

    @Test
    fun `allowsClosingItems returns false without any TurnEnd`() {
        val entries = listOf<ThreadEntry>(
            ThreadEntry.User(UserEntry(id = "u1", content = listOf(UserContent.Text("Hi")))),
            ThreadEntry.Agent(AgentEntry(id = "a1", markdown = "Hello")),
        )
        assertFalse(TurnSettlement.allowsClosingItems(entries, TurnRunState.IDLE))
        assertFalse(TurnSettlement.allowsClosingItems(entries, TurnRunState.WAITING_BACKGROUND))
    }

    @Test
    fun `allowsClosingItems defers when ongoing activity follows last TurnEnd`() {
        val streamingAfterEnd = listOf<ThreadEntry>(
            ThreadEntry.User(UserEntry(id = "u1", content = listOf(UserContent.Text("Fix")))),
            ThreadEntry.TurnEnd(TurnEndEntry(id = "te1", stopReason = StopReason.END_TURN, durationMs = 1500.0)),
            ThreadEntry.Agent(AgentEntry(id = "a2", markdown = "Continuing…", streaming = true)),
        )
        assertFalse(TurnSettlement.allowsClosingItems(streamingAfterEnd, TurnRunState.IDLE))

        val pendingToolAfterEnd = listOf<ThreadEntry>(
            ThreadEntry.User(UserEntry(id = "u1", content = listOf(UserContent.Text("Fix")))),
            ThreadEntry.TurnEnd(TurnEndEntry(id = "te1", stopReason = StopReason.END_TURN, durationMs = 1500.0)),
            ThreadEntry.Tool(ToolEntry(id = "t2", title = "Run test", status = ToolEntry.Status.IN_PROGRESS)),
        )
        assertFalse(TurnSettlement.allowsClosingItems(pendingToolAfterEnd, TurnRunState.IDLE))
    }

    @Test
    fun `allowsClosingItems defers in WAITING_BACKGROUND when continuation work follows TurnEnd`() {
        val continuationAfterEnd = listOf<ThreadEntry>(
            ThreadEntry.User(UserEntry(id = "u1", content = listOf(UserContent.Text("Monitor")))),
            ThreadEntry.TurnEnd(TurnEndEntry(id = "te1", stopReason = StopReason.END_TURN, durationMs = 2000.0)),
            ThreadEntry.Tool(ToolEntry(id = "t2", title = "Checked background job", status = ToolEntry.Status.COMPLETED)),
        )
        assertFalse(TurnSettlement.allowsClosingItems(continuationAfterEnd, TurnRunState.WAITING_BACKGROUND))
        assertTrue(TurnSettlement.allowsClosingItems(continuationAfterEnd, TurnRunState.IDLE))
    }
}
