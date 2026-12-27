package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory

class HomeListPlanTest {
    @Serializable
    private data class Row(val id: String, val state: String, val running: Int)

    @Serializable
    private data class Stack(
        val running: Int,
        val waiting: Int,
        val fresh: Int,
        val marks: List<String>,
        val names: List<String>,
    ) {
        fun expected() = HomeListStack(running, waiting, fresh, marks, names)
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
        val want: Expected,
    )

    @TestFactory
    fun sharedCases(): List<DynamicTest> {
        val data = checkNotNull(javaClass.getResource("/home-list-cases.json")).readText()
        val cases = Json.decodeFromString<List<Case>>(data)
        assertEquals(26, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest("${case.kind}: ${case.name}") {
                val plan = homeListPlan(
                    HomeListKind.valueOf(case.kind.uppercase()),
                    case.items.map { HomeListItem(it.id, HomeListState.valueOf(it.state.uppercase()), it.running) },
                    case.max,
                    case.short,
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
}
