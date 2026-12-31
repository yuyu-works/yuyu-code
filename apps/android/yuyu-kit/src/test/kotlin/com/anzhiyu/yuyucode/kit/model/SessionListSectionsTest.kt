package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.ProjectSessionGroup.Kind
import java.time.YearMonth
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class SessionListSectionsTest {
    @Test
    fun sectionCountsSessionsInsideWorkBatchesAlongsideStandaloneCards() {
        val cards = listOf("regular", "single", "batch", "another")
        val batches = mapOf(
            "single" to emptyList(),
            "batch" to List(5) { HomeListState.READ },
            "another" to listOf(HomeListState.READ, HomeListState.NEW),
        )
        for (kind in listOf(Kind.Today, Kind.Yesterday, Kind.ThisWeek, Kind.Month(java.time.YearMonth.of(2026, 1)))) {
            val section = SessionListSection.Group(kind)
            assertEquals(9, sessionSectionCount(section, cards) { batches[it].orEmpty() })
            assertEquals(4, sessionSectionCount(section, cards))
        }
    }

    @Test
    fun activeSectionsOnlyCountMatchingSessionsWithinEachBatch() {
        val running = List(5) { HomeListState.RUN } + listOf(HomeListState.READ, HomeListState.NEW)
        val waiting = listOf(HomeListState.WAIT, HomeListState.RUN, HomeListState.READ, HomeListState.WAIT)
        val single = emptyList<HomeListState>()
        assertEquals(6, sessionSectionCount(SessionListSection.Running, listOf(single, running)) { it })
        assertEquals(2, sessionSectionCount(SessionListSection.Waiting, listOf(waiting)) { it })
    }

    @Test
    fun mainAndWaitingTakePrecedenceWithoutDuplicatingItems() {
        val groups = sessionListSections(
            listOf(
                SessionListEntry("old", Kind.ThisWeek, false, false),
                SessionListEntry("running", Kind.Yesterday, false, true),
                SessionListEntry("new", Kind.Today, false, false),
                SessionListEntry("wait", Kind.Today, true, true),
                SessionListEntry("main", Kind.Today, true, true, main = true),
                SessionListEntry("wait2", Kind.Today, true, false),
            ),
        )
        assertEquals(listOf("main", "wait", "wait2", "running", "new", "old"), groups.values.flatten())
        assertEquals(listOf("wait", "wait2"), groups[SessionListSection.Waiting])
    }

    @Test
    fun onlyOlderIdleWorkFoldsIntoItsProject() {
        val groups = sessionListSections(
            listOf(
                SessionListEntry("a", Kind.Yesterday, false, false, project = "one"),
                SessionListEntry("b", Kind.ThisWeek, false, true, project = "one"),
                SessionListEntry("c", Kind.Today, false, false, project = "one"),
                SessionListEntry("d", Kind.Yesterday, false, false, project = "two"),
                SessionListEntry("e", Kind.ThisWeek, false, false, project = "one"),
            ),
        )
        assertEquals(listOf("b", "c", "a", "e", "d"), groups.values.flatten())
        assertEquals(listOf("a", "e"), groups[SessionListSection.Project("one")])
    }

    @Test
    fun defaultExpandedSectionMatchesTable() {
        val thisWeek = SessionListSection.Group(Kind.ThisWeek)
        val dec = SessionListSection.Group(Kind.Month(YearMonth.of(2026, 12)))
        val nov = SessionListSection.Group(Kind.Month(YearMonth.of(2026, 11)))
        val today = SessionListSection.Group(Kind.Today)
        val yesterday = SessionListSection.Group(Kind.Yesterday)
        val pinned = SessionListSection.Group(Kind.Pinned)
        val all = SessionListSection.Group(Kind.All)
        val projOne = SessionListSection.Project("one")
        val projTwo = SessionListSection.Project("two")

        assertEquals(thisWeek, defaultExpandedSection(listOf(thisWeek)))
        assertEquals(thisWeek, defaultExpandedSection(listOf(thisWeek, dec)))
        assertEquals(dec, defaultExpandedSection(listOf(dec, nov)))
        assertNull(defaultExpandedSection(listOf(today, thisWeek)))
        assertNull(defaultExpandedSection(listOf(yesterday, dec)))
        assertNull(defaultExpandedSection(listOf(pinned, thisWeek)))
        assertNull(defaultExpandedSection(listOf(all, thisWeek)))
        assertNull(defaultExpandedSection(listOf(SessionListSection.Running, thisWeek)))
        assertNull(defaultExpandedSection(listOf(SessionListSection.Waiting, dec)))
        assertNull(defaultExpandedSection(listOf(SessionListSection.Running, projOne)))
        assertNull(defaultExpandedSection(listOf(SessionListSection.Main, thisWeek)))
        assertEquals(projOne, defaultExpandedSection(listOf(projOne)))
        assertNull(defaultExpandedSection(listOf(projOne, projTwo)))
        assertNull(defaultExpandedSection(emptyList()))
    }
}
