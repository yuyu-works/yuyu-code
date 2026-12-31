package com.anzhiyu.yuyucode.android.ui.live

import com.anzhiyu.yuyucode.kit.model.SurfaceControl
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.model.TerminalTabs
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TerminalInputTest {
    private val term = TerminalInfo("term", "/repo", "zsh", createdAt = 1.0)
    private val tabs = TerminalTabs().apply { upsert(term) }

    private fun canSend(
        input: TerminalInputKind,
        locked: Boolean = false,
        activeId: String? = term.id,
        sameHost: Boolean = true,
    ) = tabs.canSendTerminalInput(term, activeId, locked, sameHost, input, inSession = true)

    @Test
    fun onlyStopCanInterruptAnAgent() {
        for (kind in TerminalInputKind.entries) {
            assertTrue(canSend(kind))
            assertFalse(canSend(kind, locked = true))
        }
        tabs.upsert(term.copy(control = SurfaceControl.Agent(acting = true)))
        assertFalse(canSend(TerminalInputKind.Typing))
        assertFalse(canSend(TerminalInputKind.Raw))
        assertTrue(canSend(TerminalInputKind.Stop))
        for (kind in TerminalInputKind.entries) assertFalse(canSend(kind, locked = true))
    }

    @Test
    fun rechecksTheLiveTerminalAfterReconnect() {
        assertTrue(canSend(TerminalInputKind.Typing))
        assertTrue(canSend(TerminalInputKind.Stop))
        val agent = term.copy(control = SurfaceControl.Agent(acting = false))
        tabs.listed(listOf(agent))
        assertTrue(canSend(TerminalInputKind.Stop))
        assertFalse(canSend(TerminalInputKind.Typing))
        for (kind in TerminalInputKind.entries) {
            assertFalse(canSend(kind, locked = true))
            assertFalse(canSend(kind, activeId = "other"))
            assertFalse(canSend(kind, sameHost = false))
        }
        tabs.upsert(agent.copy(exitCode = 0))
        assertFalse(canSend(TerminalInputKind.Stop))
        tabs.upsert(agent.copy(createdAt = 2.0))
        assertFalse(canSend(TerminalInputKind.Stop))
        tabs.upsert(agent)
        tabs.markStale(term.id)
        assertFalse(canSend(TerminalInputKind.Stop))
        tabs.remove(term.id)
        assertFalse(canSend(TerminalInputKind.Stop))
    }
}
