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
    fun unfinishedTailRestartsAtTheNewCursorAndReadsTheFinishedRunOnce() = runTest {
        val skipped = run("2").copy(status = RunStatus.Skipped)
        val old = listOf(skipped, run("1").copy(status = RunStatus.Running))
        val head = RunPage(rows(51, 3) + skipped, 2.0)
        val finished = run("1").copy(status = RunStatus.Succeeded)
        val pages = RoutineRunPages { before ->
            assertEquals(2.0, before)
            RunPage(listOf(finished))
        }
        val merged = mergeRoutineRunPage(RunPage(old), listOf("2", "1"), head, emptyList(), earlier = false)
        assertTrue(merged.reset)
        assertEquals(2.0, merged.older)
        assertEquals(head.runs, merged.runs)
        assertEquals(head.runs.map { it.id }, merged.pagedIds)

        val more = pages.read(merged.older, merged.runs)
        val all = mergeRoutineRunPage(
            RunPage(merged.runs, merged.older), merged.pagedIds, more, emptyList(), earlier = true,
        )
        assertEquals(finished, all.runs.single { it.id == "1" })
        assertEquals(51, all.runs.size)
        assertNull(all.older)
    }

    @Test
    fun finishedOrRefreshedTailKeepsItsPositionAndOldCursor() {
        val skipped = run("2").copy(status = RunStatus.Skipped)
        val running = run("1").copy(status = RunStatus.Running)
        val finished = running.copy(status = RunStatus.Succeeded)
        val head = RunPage(rows(51, 3) + skipped, 2.0)
        for ((old, live) in listOf(finished to emptyList<RoutineRun>(), running to listOf(finished))) {
            val merged = mergeRoutineRunPage(
                RunPage(listOf(skipped, old)), listOf("2", "1"), head, live, earlier = false,
            )
            assertFalse(merged.reset)
            assertNull(merged.older)
            assertEquals(finished, merged.runs.single { it.id == "1" })
            assertEquals(rows(51, 1).map { it.id }, merged.pagedIds)
        }
    }

    @Test
    fun activeTailCoveredByThePageNeedsNoRestart() {
        val skipped = run("2").copy(status = RunStatus.Skipped)
        val running = run("1").copy(status = RunStatus.Running)
        val waiting = running.copy(status = RunStatus.Waiting)
        val page = RunPage(listOf(skipped, waiting))
        val merged = mergeRoutineRunPage(
            RunPage(listOf(skipped, running)), listOf("2", "1"), page, emptyList(), earlier = false,
        )
        assertFalse(merged.reset)
        assertEquals(page.runs, merged.runs)
        assertEquals(listOf("2", "1"), merged.pagedIds)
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
    fun liveResultBeforeTheFirstReplyCannotReplaceTheLastUnreadPage() = runTest {
        val order = mutableListOf<String>()
        val blue = mutableSetOf<String>()
        val live = mutableListOf<RoutineRun>()
        val pages = RoutineRunPages { before ->
            when (before) {
                null -> {
                    val event = run("52")
                    live += event
                    blue += event.id
                    RunPage(rows(51, 2), 2.0)
                }
                2.0 -> {
                    order += "read 1"
                    RunPage(listOf(run("1")))
                }
                else -> error("Unexpected cursor")
            }
        }
        val first = pages.read(null, emptyList())
        val shown = mergeRoutineRunPage(RunPage(), emptyList(), first, live, earlier = false)
        blue += shown.runs.map { it.id }
        assertEquals(51, blue.size)
        val marked = pages.scanAndMarkSeen("r", first, expected = 51, onPrefetched = { blue += it }) {
            order += "mark"
        }
        assertTrue(marked)
        assertEquals(listOf("read 1", "mark"), order)
        assertEquals(rows(52, 1).map { it.id }.toSet(), blue)
        assertEquals(listOf(run("1")), pages.read(shown.older, shown.runs).runs)
        assertEquals(listOf("read 1", "mark"), order)
    }

    @Test
    fun partialScanCannotMarkDuplicatesOrUnrelatedRowsAsUnreadResults() = runTest {
        val first = RunPage(listOf(run("3")), 3.0)
        for (end in listOf(null, 3.0)) {
            val pages = RoutineRunPages {
                RunPage(listOf(
                    run("3"), run("2").copy(seen = true), run("1").copy(routineId = "other"),
                ), end)
            }
            val marked = pages.scanAndMarkSeen("r", first, expected = 2, onPrefetched = {}) {
                error("Incomplete read must not mark the routine")
            }
            assertFalse(marked)
        }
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
    fun refreshAfterSessionRemovalDoesNotRestoreThePrefetchedSession() = runTest {
        val head = RunPage(rows(51, 2), 2.0)
        val original = run("1").copy(sessionId = "removed")
        val updated = original.copy(sessionId = null)
        val reads = mutableListOf<Double?>()
        val pages = RoutineRunPages { before ->
            reads += before
            if (before == null) head else RunPage(listOf(original))
        }
        pages.prefetch(2.0)
        pages.accept(updated)
        val visible = listOf(updated) + head.runs
        val refreshed = mergeRoutineRunPage(
            RunPage(visible, head.older), head.runs.map { it.id }, pages.read(null, visible),
            live = emptyList(), earlier = false,
        )
        assertFalse(refreshed.reset)
        assertEquals(head.runs, refreshed.runs)

        val more = pages.read(refreshed.older, refreshed.runs)
        val all = mergeRoutineRunPage(
            RunPage(refreshed.runs, refreshed.older), refreshed.pagedIds, more, emptyList(), earlier = true,
        )
        assertEquals(updated, all.runs.single { it.id == "1" })
        assertEquals(listOf(2.0, null), reads)
    }

    @Test
    fun eventsOnlyReplaceMatchingPrefetchedRowsInPlace() = runTest {
        val pages = RoutineRunPages { RunPage(rows(4, 2), 2.0) }
        pages.prefetch(5.0)
        val updated = run("3").copy(output = "new")
        pages.accept(updated)
        pages.accept(run("6"))
        assertEquals(RunPage(listOf(run("4"), updated, run("2")), 2.0), pages.read(5.0, emptyList()))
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
