package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ArtifactCommentTargetsTest {
    private val folder = "/data/bots/writer/workspace"
    private val writer = BotView(
        id = "writer", name = "Writer", mainSessionId = "main", defaultChatId = "main",
        chats = listOf(
            BotChat("main", BotChatKind.MAIN, "main"),
            BotChat("design", BotChatKind.USER, "design"),
            BotChat("old", BotChatKind.USER, "old", archived = true),
            BotChat("group", BotChatKind.CHANNEL, "group"),
        ),
    )

    private fun session(id: String, origin: SessionOrigin, used: Double = 1.0, project: String = folder) =
        SessionSummary(
            id = id, agentId = "agent", projectPath = project, status = SessionStatus.READY,
            origin = origin, updatedAt = used,
        )

    private fun targets(
        sessions: List<SessionSummary>,
        author: String,
        editing: List<String> = emptyList(),
        bots: List<BotView> = listOf(writer),
        project: String = folder,
        fallback: List<SessionSummary> = emptyList(),
    ) = ArtifactComments.sendTargets(sessions, project, editing, author, bots) { fallback }.map { it.id }

    @Test
    fun aBotsArtifactGoesToItsOpenChats() {
        val sessions = listOf(
            session("main", SessionOrigin.BOT_MAIN, 9.0),
            session("design", SessionOrigin.BOT_MAIN, 3.0),
            session("old", SessionOrigin.BOT_MAIN, 8.0),
            session("group", SessionOrigin.BOT_MAIN, 7.0),
            session("left", SessionOrigin.BOT_MAIN, 6.0),
            session("work", SessionOrigin.BOT_WORK, 5.0),
            session("nightly", SessionOrigin.ROUTINE, 4.0),
            session("helper", SessionOrigin.SUBAGENT, 2.0).copy(parentId = "main"),
        )
        assertEquals(listOf("design", "main"), targets(sessions, "design"))
        assertEquals(listOf("main", "design"), targets(sessions, "design", listOf("main")))
        assertEquals(listOf("main", "design"), targets(sessions, "old"))
        assertEquals(emptyList<String>(), targets(sessions, "design", bots = emptyList()))
    }

    @Test
    fun aProjectsArtifactKeepsItsOwnSessions() {
        val sessions = listOf(
            session("plain", SessionOrigin.USER),
            session("newer", SessionOrigin.USER, 9.0),
            session("gone", SessionOrigin.USER).copy(archivedAt = 5.0),
            session("child", SessionOrigin.USER).copy(parentId = "plain"),
            session("elsewhere", SessionOrigin.USER, project = "/repo"),
            session("main", SessionOrigin.BOT_MAIN, 20.0, "/other"),
        )
        assertEquals(listOf("plain", "newer"), targets(sessions, "plain"))
        assertEquals(listOf("plain", "newer"), targets(sessions, "plain", bots = emptyList()))
    }

    @Test
    fun onlyOrdinaryProjectsFallBackToOtherVisibleSessions() {
        val visible = listOf(
            session("older", SessionOrigin.USER, project = "/repo"),
            session("recent", SessionOrigin.USER, 5.0, "/repo"),
        )
        val closed = writer.copy(chats = listOf(BotChat("main", BotChatKind.MAIN, "main", archived = true)))
        val sessions = visible + session("main", SessionOrigin.BOT_MAIN)
        assertEquals(emptyList<String>(), targets(sessions, "main", bots = listOf(closed), fallback = visible))
        assertEquals(emptyList<String>(), targets(visible, "left", fallback = visible))
        val windows = "C:/data/bots/writer/workspace".replace('/', '\\')
        assertEquals(emptyList<String>(), targets(visible, "left", project = windows, fallback = visible))
        val unloaded = "/data/bots/bot-123abc/workspace"
        assertEquals(emptyList<String>(), targets(visible, "left", bots = emptyList(), project = unloaded, fallback = visible))
        val ordinary = visible + session("work", SessionOrigin.BOT_WORK, project = "/empty")
        assertEquals(listOf("recent", "older"), targets(ordinary, "work", project = "/empty", fallback = visible))
    }
}
