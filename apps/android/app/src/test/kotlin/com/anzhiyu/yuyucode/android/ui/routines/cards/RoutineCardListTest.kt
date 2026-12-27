package com.anzhiyu.yuyucode.android.ui.routines

import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineList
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
    fun toggleReceiptUpdatesTheCurrentListBeforeARefreshCanFail() {
        val lists = RoutineCardLists()
        val cached = listOf(routine)
        val other = routine.copy(id = "other")
        lists.snapshots["a"] = HostRoutinesSnapshot(RoutineList(cached + other), loaded = true)
        val updated = routine.copy(enabled = false, state = Routine.State.Off, nextRunAt = null)
        lists.applyReceipt("a", cached, routine.id, updated)
        val expected = listOf(updated, other)
        assertEquals(expected, lists.rows("a", cached))
        lists.snapshots["a"] = lists.snapshots.getValue("a").copy(error = "offline")
        assertEquals(expected, lists.rows("a", cached))
        assertEquals(cached, lists.rows("b", cached))
    }

    @Test
    fun deletingTheLastCachedRoutineSurvivesAFailedRefresh() {
        val lists = RoutineCardLists()
        val cached = listOf(routine)
        lists.snapshots["a"] = HostRoutinesSnapshot(loaded = true, error = "timeout")
        assertEquals(cached, lists.rows("a", cached))
        lists.applyReceipt("a", cached, routine.id, updated = null)
        assertEquals(emptyList<Routine>(), lists.rows("a", cached))
        lists.snapshots["a"] = lists.snapshots.getValue("a").copy(error = "offline")
        assertEquals(emptyList<Routine>(), lists.rows("a", cached))
        lists.snapshots["a"] = HostRoutinesSnapshot(RoutineList(cached), loaded = true)
        assertEquals(cached, lists.rows("a", cached))
    }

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
