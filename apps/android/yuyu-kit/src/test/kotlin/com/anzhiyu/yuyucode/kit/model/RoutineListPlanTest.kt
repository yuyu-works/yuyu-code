package com.anzhiyu.yuyucode.kit.model

import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory

class RoutineListPlanTest {
    @Serializable
    private data class Host(val id: String, val online: Boolean)

    @Serializable
    private data class Item(
        val id: String,
        val host: String,
        val name: String,
        val state: String,
        val active: RunStatus?,
        val last: RunStatus?,
        val next: String?,
        val since: String?,
        val resumes: String?,
        val unseen: Int,
        val asks: List<String>,
    )

    @Serializable
    private data class Section(val key: String, val ids: List<String>)

    @Serializable
    private data class Row(
        val card: String? = null,
        val line: String? = null,
        val side: String? = null,
        val fresh: Int? = null,
    )

    @Serializable
    private data class Expected(val on: Int, val next: String?, val sections: List<Section>, val rows: Map<String, Row>)

    @Serializable
    private data class Case(
        val name: String,
        val now: String,
        val zone: String,
        val hosts: List<Host>,
        val routines: List<Item>,
        val want: Expected,
    )

    @TestFactory
    fun sharedCases(): List<DynamicTest> {
        val data = checkNotNull(javaClass.getResource("/routine-list-cases.json")).readText()
        val cases = Json.decodeFromString<List<Case>>(data)
        assertEquals(26, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest(case.name) {
                val zone = ZoneId.of(case.zone)
                fun ms(time: String) = LocalDateTime.parse(time).atZone(zone).toInstant().toEpochMilli()
                val plan = routineListPlan(
                    ms(case.now), zone, case.hosts.map { RoutineListHost(it.id, it.online) },
                    case.routines.map { item ->
                        RoutineListItem(
                            item.host, item.id, item.name, RoutineListItem.State.valueOf(item.state.uppercase()),
                            item.active, item.last, item.next?.let(::ms), item.since?.let(::ms), item.resumes?.let(::ms),
                            item.unseen, item.asks.map { RoutineListItem.Ask.valueOf(it.uppercase()) },
                        )
                    },
                )
                assertEquals(case.want.on, plan.on)
                assertEquals(case.want.next?.let(::ms), plan.next)
                assertEquals(case.want.sections, plan.sections.map { section ->
                    val key = section.offlineHost?.let { "offline:$it" } ?: section.group.name.lowercase()
                    Section(key, section.rows.map { it.id })
                })
                assertEquals(case.want.rows, plan.sections.flatMap { it.rows }.associate { row ->
                    val line = when (row.line) {
                        RoutineListPlan.Line.LAST_RAN -> "lastRan"
                        RoutineListPlan.Line.NEVER_RAN -> "neverRan"
                        else -> row.line?.name?.lowercase()
                    }
                    row.id to Row(row.card?.name?.lowercase(), line, row.side?.name?.lowercase(), row.fresh.takeIf { row.card == null })
                })
            }
        }
    }
}
