package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.ProjectSessionGroup.Kind
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class SessionListSectionsTest {
    @Test
    fun sectionCountsSessionsInsideWorkBatchesAlongsideStandaloneCards() {
        val cards = listOf("regular", "single", "batch", "another")
        val batchSizes = mapOf("single" to 0, "batch" to 5, "another" to 2)
        assertEquals(9, sessionSectionCount(cards) { batchSizes[it] })
        assertEquals(4, sessionSectionCount(cards))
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
}
