package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RunPage
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineRunPagesTest {
    private fun run(id: String) = RoutineRun(
        id = id, routineId = "r", trigger = RunTrigger.Manual, status = RunStatus.Failed, seen = false,
    )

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
        assertEquals(listOf(run("old")), pages.read(2.0, listOf(live)).runs)
        assertEquals(1, reads)
        pages.prefetch(2.0)
        pages.reset()
        pages.read(2.0, emptyList())
        assertEquals(3, reads)
    }
}
