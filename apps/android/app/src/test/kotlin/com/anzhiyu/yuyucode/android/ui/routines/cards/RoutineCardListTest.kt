package com.anzhiyu.yuyucode.android.ui.routines

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.RoutineListHost
import com.anzhiyu.yuyucode.kit.model.RoutineListPlan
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

    @Test
    fun waitingRoutineShowsRunningFirstAndPlacesIdleOwedInToday() {
        val runningOverlap = routine.copy(
            id = "run-ov",
            name = "A running",
            enabled = true,
            state = Routine.State.On,
            nextRunAt = null,
            waiting = Routine.Wait.OVERLAP,
            activeRun = RoutineRun("a1", "run-ov", RunTrigger.ScheduleTrigger, status = RunStatus.Running),
        )
        val idleOverlap = routine.copy(
            id = "idle-ov",
            name = "B overlap",
            enabled = true,
            state = Routine.State.On,
            nextRunAt = null,
            waiting = Routine.Wait.OVERLAP,
        )
        val idleLimit = routine.copy(
            id = "idle-pl",
            name = "C plan",
            enabled = true,
            state = Routine.State.Paused,
            nextRunAt = null,
            waiting = Routine.Wait.PLAN_LIMIT,
        )
        val disabledOwed = routine.copy(
            id = "off-ov",
            name = "D off",
            enabled = false,
            state = Routine.State.Off,
            nextRunAt = null,
            waiting = Routine.Wait.OVERLAP,
        )
        val plan = routineListPlan(
            now = 0L,
            zone = ZoneOffset.UTC,
            hosts = listOf(RoutineListHost("host", true)),
            routines = listOf(idleLimit, disabledOwed, idleOverlap, runningOverlap)
                .map { it.toRoutineListItem("host", null, emptyList()) },
        )
        val today = plan.sections.first { it.group == RoutineListPlan.Group.TODAY }
        assertEquals(listOf("run-ov", "idle-ov", "idle-pl"), today.rows.map { it.id })
        assertEquals(RoutineListPlan.Line.DOING, today.rows[0].line)
        assertEquals(RoutineListPlan.Side.WORKING, today.rows[0].side)
        assertEquals(RoutineListPlan.Line.OWED, today.rows[1].line)
        assertEquals(RoutineListPlan.Side.ONCE, today.rows[1].side)
        assertEquals(RoutineListPlan.Line.OWED, today.rows[2].line)
        assertEquals(RoutineListPlan.Side.ONCE, today.rows[2].side)

        val off = plan.sections.first { it.group == RoutineListPlan.Group.OFF }
        assertEquals(listOf("off-ov"), off.rows.map { it.id })
    }

    @Test
    fun owedListLineMatchesWaitReasonInBothLanguages() {
        val savedLocale = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "en"
            assertEquals("Waiting for plan limits", routineOwedListLine(routine.copy(waiting = Routine.Wait.PLAN_LIMIT), zh = false))
            assertEquals("Waiting for last run", routineOwedListLine(routine.copy(waiting = Routine.Wait.OVERLAP), zh = false))
            assertEquals("Waiting for its Bot", routineOwedListLine(routine.copy(waiting = Routine.Wait.BOT_SLOTS), zh = false))
            assertEquals("Waiting for the Bot’s daily limit to reset", routineOwedListLine(routine.copy(waiting = Routine.Wait.BOT_DAILY), zh = false))

            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("等待套餐额度", routineOwedListLine(routine.copy(waiting = Routine.Wait.PLAN_LIMIT), zh = true))
            assertEquals("等待上次运行结束", routineOwedListLine(routine.copy(waiting = Routine.Wait.OVERLAP), zh = true))
            assertEquals("等待 Bot 名额", routineOwedListLine(routine.copy(waiting = Routine.Wait.BOT_SLOTS), zh = true))
            assertEquals("等待 Bot 每日额度重置", routineOwedListLine(routine.copy(waiting = Routine.Wait.BOT_DAILY), zh = true))
        } finally {
            YuyuStrings.currentLocale = savedLocale
        }
    }

    @Test
    fun fixRouteUsesBotAgentOnlyWhenFollowingBot() {
        val bot = BotView(id = "bot-ops", name = "Ops", handle = "ops", agentId = "claude-code")
        val state = HostUiState(id = "host-1", name = "Mac", bots = listOf(bot))
        val failed = RoutineRun("run-1", "r", RunTrigger.ScheduleTrigger, status = RunStatus.Failed)
        val following = routine.copy(botId = "bot-ops", inheritBotAgent = true)
        val fixed = routine.copy(botId = "bot-ops", inheritBotAgent = false)

        val followingRoute = fixRoute("host-1", state, following, failed, zh = false) as AppRoute.NewSession
        val fixedRoute = fixRoute("host-1", state, fixed, failed, zh = false) as AppRoute.NewSession

        assertEquals("claude-code", followingRoute.target.agentId)
        assertEquals("codex", fixedRoute.target.agentId)
    }
}
