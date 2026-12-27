package com.anzhiyu.yuyucode.android.ui.routines

import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineListHost
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.routineListPlan
import java.time.ZoneOffset
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RoutineCardListTest {
    private val routine = Routine(
        id = "r", name = "Daily", prompt = "Check", agentId = "codex",
        trigger = RoutineTrigger(schedule = Schedule.STANDARD),
    )

    @Test
    fun draftAndTargetComputerReachTheFormOnlyOnce() {
        val draft = RoutineDraft(name = "Copy", prompt = "Check")
        RoutineDraftTransfer.stage(draft, "host")
        assertEquals(draft to "host", RoutineDraftTransfer.consume())
        assertEquals(null to null, RoutineDraftTransfer.consume())
    }

    @Test
    fun endedAlreadyIncludesUnseenFailures() {
        val item = routine.copy(
            lastRun = RoutineRun("last", routine.id, RunTrigger.Manual, status = RunStatus.Succeeded),
            unseen = Routine.Unseen(failed = 2, ended = 3),
        ).toRoutineListItem("host", null, emptyList())
        val plan = routineListPlan(0L, ZoneOffset.UTC, listOf(RoutineListHost("host", true)), listOf(item))
        assertEquals(3, plan.sections.single().rows.single().fresh)
    }
}
