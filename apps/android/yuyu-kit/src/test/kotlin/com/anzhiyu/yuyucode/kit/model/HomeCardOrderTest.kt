package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class HomeCardOrderTest {
    private val rows = listOf(
        HomeListItem("main", HomeListState.READ),
        HomeListItem("recent", HomeListState.READ),
        HomeListItem("older", HomeListState.READ),
        HomeListItem("ask2", HomeListState.WAIT),
        HomeListItem("ask1", HomeListState.WAIT),
        HomeListItem("run2", HomeListState.RUN),
        HomeListItem("run1", HomeListState.RUN),
        HomeListItem("new2", HomeListState.NEW),
        HomeListItem("new1", HomeListState.NEW),
    )
    private val previous = rows.reversed().mapIndexed { i, row -> row.id to i }.toMap()

    @Test fun activeTiesStayPutWhileReadRowsFollowRecency() {
        assertEquals(
            listOf("main", "ask1", "ask2", "run1", "run2", "new1", "new2", "recent", "older"),
            orderHomeCards(rows, "main", previous, projectSort = null).map { it.id },
        )
    }

    @Test fun activitySortKeepsActiveTiesAndRefreshesReadRows() {
        assertEquals(
            listOf("ask1", "ask2", "run1", "run2", "new1", "new2", "main", "recent", "older"),
            orderHomeCards(rows, null, previous, projectSort = SessionSort.ACTIVITY).map { it.id },
        )
    }

    @Test fun explicitNonCustomProjectSortKeepsTheHostOrderInEveryGroup() {
        for (sort in SessionSort.entries - SessionSort.ACTIVITY - SessionSort.CUSTOM) {
            assertEquals(
                listOf("ask2", "ask1", "run2", "run1", "new2", "new1", "main", "recent", "older"),
                orderHomeCards(rows, null, previous, projectSort = sort).map { it.id },
            )
        }
    }

    @Test fun customProjectSortKeepsInputOrderWithoutRegroupingByState() {
        assertEquals(
            rows.map { it.id },
            orderHomeCards(rows, null, previous, projectSort = SessionSort.CUSTOM).map { it.id },
        )
    }

    @Test fun manualBotOrderKeepsInputOrderWithoutRegroupingByState() {
        assertEquals(
            rows.map { it.id },
            orderHomeCards(rows, "main", previous, projectSort = null, manualOrder = true).map { it.id },
        )
    }

    @Test fun aRunningWorkflowStaysRightBelowItsConversation() {
        val rows = listOf(
            HomeListItem("chat", HomeListState.READ),
            HomeListItem("source", HomeListState.READ),
            HomeListItem("workflow", HomeListState.RUN),
            HomeListItem("fresh", HomeListState.NEW),
        )
        assertEquals(
            listOf("source", "workflow", "fresh", "chat"),
            orderHomeCards(rows, null, emptyMap(), SessionSort.ACTIVITY, mapOf("workflow" to "source")).map { it.id },
        )
        // Without its conversation in the list it is placed by its own state.
        assertEquals(
            listOf("workflow", "fresh", "chat"),
            orderHomeCards(rows.filter { it.id != "source" }, null, emptyMap(), SessionSort.ACTIVITY, mapOf("workflow" to "source")).map { it.id },
        )
    }
}
