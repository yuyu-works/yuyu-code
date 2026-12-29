package com.anzhiyu.yuyucode.android.ui.routines

import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.RoutineListHost
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.RunPage
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.routineListPlan
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineCardListTest {
    private val routine = Routine(
        id = "r", name = "Daily", prompt = "Check", agentId = "codex",
        trigger = RoutineTrigger(schedule = Schedule.STANDARD),
    )

    @Test
    fun failureStreakSkipsMissedTicksAndOverlapsAcrossPagesAndCachesOnlyTheCount() = runBlocking {
        val latest = RoutineRun("latest", "r", RunTrigger.Manual, status = RunStatus.Failed)
        val skipped = latest.copy(id = "skip", status = RunStatus.Skipped, count = 4)
        val older = latest.copy(id = "older", status = RunStatus.TimedOut)
        val success = latest.copy(id = "ok", status = RunStatus.Succeeded)
        val streak = RoutineFailureStreak(latest.id)
        val reads = mutableListOf<Double?>()
        streak.load { before ->
            reads.add(before)
            when (before) {
                null -> RunPage(listOf(latest, skipped), older = 3.0)
                3.0 -> RunPage(listOf(skipped, older, older, success, latest.copy(id = "old")), older = 1.0)
                else -> error("Read past a successful run")
            }
        }
        assertEquals(2, streak.count)
        assertEquals(listOf(null, 3.0), reads)
        streak.load { error("Scrolling back must reuse the count") }
    }

    @Test
    fun staleOrIncompleteHistoryIsNotCached() = runBlocking {
        val latest = RoutineRun("new", "r", RunTrigger.Manual, status = RunStatus.Failed)
        val streak = RoutineFailureStreak(latest.id)
        streak.load { RunPage(listOf(latest.copy(id = "old"))) }
        assertEquals(0, streak.count)
        streak.load { if (it == null) RunPage(listOf(latest), older = 3.0) else null }
        assertEquals(0, streak.count)
        streak.load { RunPage(listOf(latest, latest.copy(id = "cancel", status = RunStatus.Cancelled))) }
        assertEquals(1, streak.count)
    }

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

    @Test
    fun computerPickerStaysReachableWhenFilteredToAnEmptyComputer() {
        assertFalse(showRoutineComputerPicker(showHost = false, fixed = false, computers = 2, computersWithRoutines = 2, hasSelection = true))
        assertFalse(showRoutineComputerPicker(showHost = true, fixed = true, computers = 2, computersWithRoutines = 2, hasSelection = true))
        assertFalse(showRoutineComputerPicker(showHost = true, fixed = false, computers = 2, computersWithRoutines = 1, hasSelection = false))
        assertFalse(showRoutineComputerPicker(showHost = true, fixed = false, computers = 1, computersWithRoutines = 0, hasSelection = true))
        assertTrue(showRoutineComputerPicker(showHost = true, fixed = false, computers = 2, computersWithRoutines = 2, hasSelection = false))
        assertTrue(showRoutineComputerPicker(showHost = true, fixed = false, computers = 2, computersWithRoutines = 1, hasSelection = true))
    }

    @Test
    fun allOfflineUncachedListDoesNotClaimReadFailure() {
        assertEquals(
            null,
            routineListEmptySummary(zh = true, hasHosts = true, anyReading = false, hasReadyOnline = false, anyOnline = false),
        )
        assertEquals(
            null,
            routineListEmptySummary(zh = false, hasHosts = true, anyReading = false, hasReadyOnline = false, anyOnline = false),
        )
        assertEquals(
            "没读到",
            routineListEmptySummary(zh = true, hasHosts = true, anyReading = false, hasReadyOnline = false, anyOnline = true),
        )
        assertEquals(
            "Couldn’t read routines",
            routineListEmptySummary(zh = false, hasHosts = true, anyReading = false, hasReadyOnline = false, anyOnline = true),
        )
        assertEquals(
            "正在读…",
            routineListEmptySummary(zh = true, hasHosts = true, anyReading = true, hasReadyOnline = false, anyOnline = false),
        )
    }
}
