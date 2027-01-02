package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class HomeListPlanTest {
    @Serializable
    private data class Row(val id: String, val state: String, val running: Int)

    @Serializable
    private data class Stack(
        val more: Int,
        val running: Int,
        val waiting: Int,
        val fresh: Int,
        val marks: List<String>,
        val names: List<String>,
    ) {
        fun expected() = HomeListStack(more, running, waiting, fresh, marks, names)
    }

    @Serializable
    private data class Expected(
        val opensByItself: Boolean? = null,
        val full: List<String>,
        val fullStack: Stack?,
        val canShorten: Boolean,
        val short: List<String>?,
        val shortStack: Stack?,
    )

    @Serializable
    private data class Case(
        val name: String,
        val kind: String,
        val max: Int,
        val short: Int,
        val items: List<Row>,
        val total: Int? = null,
        val want: Expected,
    )

    @TestFactory
    fun sharedCases(): List<DynamicTest> {
        val data = checkNotNull(javaClass.getResource("/home-list-cases.json")).readText()
        val cases = Json.decodeFromString<List<Case>>(data)
        assertEquals(32, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest("${case.kind}: ${case.name}") {
                val plan = homeListPlan(
                    kind = HomeListKind.valueOf(case.kind.uppercase()),
                    items = case.items.map { HomeListItem(it.id, HomeListState.valueOf(it.state.uppercase()), it.running) },
                    max = case.max,
                    short = case.short,
                    total = case.total ?: case.items.size,
                )
                with(case.want) {
                    assertEquals(opensByItself, plan.opensByItself)
                    assertEquals(full, plan.full)
                    assertEquals(fullStack?.expected(), plan.fullStack)
                    assertEquals(canShorten, plan.canShorten)
                    assertEquals(short, plan.short)
                    assertEquals(shortStack?.expected(), plan.shortStack)
                }
            }
        }
    }

    @Test
    fun selectedAndWaitingRowsPreserveOriginalOrder() {
        val items = listOf(
            HomeListItem("1", HomeListState.READ),
            HomeListItem("2", HomeListState.READ),
            HomeListItem("3", HomeListState.READ),
            HomeListItem("4", HomeListState.READ),
            HomeListItem("5", HomeListState.WAIT),
            HomeListItem("6", HomeListState.READ),
        )
        val plan = homeListPlan(
            kind = HomeListKind.PROJECT,
            items = items,
            max = 2,
            short = 1,
            selectedId = "3",
        )
        assertEquals(listOf("1", "2", "3", "5"), plan.full)
        assertEquals(listOf("1", "3", "5"), plan.short)
    }
}
