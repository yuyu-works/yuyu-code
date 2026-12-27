package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineRunActionsTest {
    private val running = RoutineRun("a", "routine", RunTrigger.Manual, status = RunStatus.Running)

    @Test
    fun waitingCardOnlyOffersRepliesAndStopIsInPageMenu() {
        val actions = RoutineRunActions(running.copy(status = RunStatus.Waiting))
        assertEquals(RoutineRunActions.Card.REPLY_ONLY, actions.card)
        assertEquals("a", actions.menuStopId)
    }

    @Test
    fun runningCanBeStoppedFromCardAndPageMenu() {
        val actions = RoutineRunActions(running)
        assertEquals(RoutineRunActions.Card.RUN_CONTROLS, actions.card)
        assertEquals("a", actions.menuStopId)
        assertTrue(actions.canStop("a", online = true, stopping = null))
        assertFalse(actions.canStop("a", online = false, stopping = null))
        assertFalse(actions.canStop("a", online = true, stopping = "a"))
    }

    @Test
    fun noStopWithoutAnActiveRun() {
        for (run in listOf(null, running.copy(status = RunStatus.Succeeded))) {
            val actions = RoutineRunActions(run)
            assertNull(actions.menuStopId)
            assertNull(actions.card)
            assertFalse(actions.canStop("a", online = true, stopping = null))
        }
    }

    @Test
    fun openMenuCannotStopAReplacementRun() {
        val target = requireNotNull(RoutineRunActions(running).menuStopId)
        val waiting = running.copy(status = RunStatus.Waiting)
        assertTrue(RoutineRunActions(waiting).canStop(target, online = true, stopping = null))
        val replacement = RoutineRunActions(waiting.copy(id = "b"))
        assertFalse(replacement.canStop(target, online = true, stopping = null))
    }
}
