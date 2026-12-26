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

    @Test fun explicitProjectSortKeepsTheHostOrderInEveryGroup() {
        for (sort in SessionSort.entries - SessionSort.ACTIVITY) {
            assertEquals(
                listOf("ask2", "ask1", "run2", "run1", "new2", "new1", "main", "recent", "older"),
                orderHomeCards(rows, null, previous, projectSort = sort).map { it.id },
            )
        }
    }
}
