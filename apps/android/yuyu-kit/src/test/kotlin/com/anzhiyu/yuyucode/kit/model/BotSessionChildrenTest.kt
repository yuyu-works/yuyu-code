package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class BotSessionChildrenTest {
    private fun child(id: String, parent: String, origin: SessionOrigin = SessionOrigin.USER) =
        SessionSummary(id = id, agentId = "a", projectPath = "/", status = SessionStatus.READY, parentId = parent, origin = origin)

    @Test
    fun traversalDoesNotDuplicateOrFollowCyclesAndCapsTheIndent() {
        val first = child("a", "root")
        val tree = BotSessionChildren(
            listOf(
                child("d", "root"), first, first, child("b", "a"), child("c", "b"),
                child("root", "c"), child("gone", "root").copy(archivedAt = 1.0),
            ),
        )
        assertEquals(listOf("a", "b", "c", "d"), tree.rows("root").map { it.session.id })
        assertEquals(listOf(1, 2, 2, 1), tree.rows("root").map { it.level })
    }

    @Test
    fun agentBadgesKeepUserDescendantsVisible() {
        val agent = child("agent", "root", SessionOrigin.SUBAGENT)
        val nested = child("other", "user", SessionOrigin.SUBAGENT)
        val tree = BotSessionChildren(listOf(agent, nested, child("user", "agent")))
        assertEquals(listOf(agent), tree.agents("root"))
        val row = tree.rows("root").single()
        assertEquals("user", row.session.id)
        assertEquals(1, row.level)
        assertEquals(listOf(nested), row.agents)
    }
}
