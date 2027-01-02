package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class HomeReorderTest {
    @Serializable
    private data class Input(
        val shown: List<String>,
        val follows: Map<String, String> = emptyMap(),
        val saved: List<String>? = null,
        val moved: String,
        val prev: String? = null,
        val next: String? = null,
    )

    @Serializable
    private data class Case(
        val name: String,
        val input: Input,
        val want: List<String>?,
    )

    @TestFactory
    fun sharedCases(): List<DynamicTest> {
        val data = checkNotNull(javaClass.getResource("/home-reorder-cases.json")).readText()
        val cases = Json.decodeFromString<List<Case>>(data)
        assertEquals(14, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest(case.name) {
                val actual = reorderHome(
                    shown = case.input.shown,
                    moved = case.input.moved,
                    prev = case.input.prev,
                    next = case.input.next,
                    follows = case.input.follows,
                    saved = case.input.saved,
                )
                assertEquals(case.want, actual)
            }
        }
    }

    @Test
    fun botWorkGroupKeyMatchesDesktopFormat() {
        assertEquals("bot-work:B1:/p", botWorkGroupKey("B1", "/p"))
    }
}
