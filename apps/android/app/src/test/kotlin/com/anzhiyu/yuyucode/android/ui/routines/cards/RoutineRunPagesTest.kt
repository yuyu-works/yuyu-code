package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RunPage
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineRunPagesTest {
    private fun run(id: String) = RoutineRun(
        id = id, routineId = "r", trigger = RunTrigger.Manual, status = RunStatus.Failed, seen = false,
    )

    private fun rows(newest: Int, oldest: Int) = (newest downTo oldest).map { run(it.toString()) }

    @Test
    fun reconnectWithOnlyANewEventInCommonKeepsTheNewCursorAndInFlightUpdates() {
        val old = rows(80, 31)
        val page = RunPage(rows(140, 91), 91.0)
        val updated = run("140").copy(output = "updated during read")
        val merged = mergeRoutineRunPage(
            RunPage(listOf(run("140")) + old, 31.0), old.map { it.id }, page,
            live = listOf(run("141"), updated), earlier = false,
        )
        assertTrue(merged.reset)
        assertEquals(91.0, merged.older)
        assertEquals(listOf(run("141"), updated) + rows(139, 91), merged.runs)
        assertEquals(page.runs.map { it.id }, merged.pagedIds)
    }

    @Test
    fun evenAnEventAtTheBoundaryDoesNotProveThePagesMeet() {
        val old = rows(20, 1)
        val page = RunPage(rows(80, 31), 31.0)
        val merged = mergeRoutineRunPage(
            RunPage(listOf(run("31")) + old), old.map { it.id }, page, live = emptyList(), earlier = false,
        )
        assertTrue(merged.reset)
        assertEquals(page.older, merged.older)
        assertEquals(page.runs, merged.runs)
    }

    @Test
    fun lastEndedRowJoinsOnlyOlderRowsInPageOrderAndKeepsTheOldCursor() {
        val old = listOf(run("removed")) + rows(80, 31)
        val updated = run("40").copy(output = "moved to front by an event")
        val previous = listOf(updated) + old.filterNot { it.id == "40" }
        val active = run("active").copy(status = RunStatus.Running)
        val page = RunPage(rows(109, 60) + active, 60.0)
        val merged = mergeRoutineRunPage(
            RunPage(previous, 31.0), old.map { it.id }, page, live = emptyList(), earlier = false,
        )
        assertFalse(merged.reset)
        assertEquals(31.0, merged.older)
        assertEquals(page.runs + rows(59, 31).map { if (it.id == "40") updated else it }, merged.runs)
        assertEquals(merged.runs.map { it.id }, merged.pagedIds)
    }

    @Test
    fun anActiveRunAloneCannotConnectPages() {
        val active = run("active").copy(status = RunStatus.Waiting)
        val old = listOf(active) + rows(80, 31)
        val page = RunPage(listOf(active), 140.0)
        val merged = mergeRoutineRunPage(
            RunPage(old, 31.0), old.map { it.id }, page, live = emptyList(), earlier = false,
        )
        assertTrue(merged.reset)
        assertEquals(page.older, merged.older)
        assertEquals(page.runs, merged.runs)
    }

    @Test
    fun matchingTheLastCachedRowKeepsItsCursorEvenWithoutATail() {
        val old = rows(50, 31)
        val merged = mergeRoutineRunPage(
            RunPage(old), old.map { it.id }, RunPage(rows(80, 31), 31.0), live = emptyList(), earlier = false,
        )
        assertFalse(merged.reset)
        assertNull(merged.older)
        assertEquals(rows(80, 31), merged.runs)
    }

    @Test
    fun loadingEarlierKeepsVisibleRunsAndAdvancesToTheNextCursor() {
        val old = rows(140, 91)
        val merged = mergeRoutineRunPage(
            RunPage(listOf(run("141")) + old, 91.0), old.map { it.id }, RunPage(rows(90, 41), 41.0),
            live = listOf(run("142")), earlier = true,
        )
        assertFalse(merged.reset)
        assertEquals(41.0, merged.older)
        assertEquals(rows(140, 41).map { it.id }, merged.pagedIds)
        assertEquals(rows(142, 41), merged.runs.sortedByDescending { it.id.toInt() })
    }

    @Test
    fun unreadScanAndPagingShareEachRequestAndRespectTheEndCursor() = runTest {
        val reads = mutableListOf<Double?>()
        val pages = RoutineRunPages { before ->
            reads += before
            when (before) {
                null -> RunPage(listOf(run("a")), 20.0)
                20.0 -> RunPage(listOf(run("b")), 10.0)
                10.0 -> RunPage(listOf(run("c")))
                else -> error("Unexpected cursor")
            }
        }
        val head = pages.read(null, emptyList())
        val middle = pages.prefetch(requireNotNull(head.older))
        pages.prefetch(requireNotNull(middle.older))
        assertEquals(middle, pages.prefetch(20.0))
        val earlier = pages.read(head.older, head.runs)
        assertEquals(middle, earlier)
        val last = pages.read(earlier.older, head.runs + earlier.runs)
        assertEquals(listOf(run("c")), last.runs)
        assertNull(last.older)
        assertEquals(listOf(null, 20.0, 10.0), reads)
    }

    @Test
    fun prefetchedRowsDoNotOverwriteLiveUpdatesOrSurviveAPaginationRestart() = runTest {
        var reads = 0
        val pages = RoutineRunPages {
            reads++
            RunPage(listOf(run("live"), run("old")), 1.0)
        }
        pages.prefetch(2.0)
        val live = run("live").copy(status = RunStatus.Succeeded)
        assertEquals(listOf(live, run("old")), pages.read(2.0, listOf(live)).runs)
        assertEquals(1, reads)
        pages.prefetch(2.0)
        pages.reset()
        pages.read(2.0, emptyList())
        assertEquals(3, reads)
    }
}
