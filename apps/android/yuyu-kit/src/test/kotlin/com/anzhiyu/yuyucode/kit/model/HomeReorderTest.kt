package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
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

    @Test
    fun stepHomeRowOrderMovesSessionWithTrailingWorkflowsAsOneBlock() {
        val visible = listOf("a", "run-a", "b", "run-b", "c")
        val follows = mapOf("run-a" to "a", "run-b" to "b")

        assertEquals(listOf("b", "run-b", "a", "run-a", "c"), stepHomeRowOrder(visible, follows, "a", 1))
        assertNull(stepHomeRowOrder(visible, follows, "a", -1))
        assertEquals(listOf("b", "run-b", "a", "run-a", "c"), stepHomeRowOrder(visible, follows, "b", -1))
        assertEquals(listOf("a", "run-a", "c", "b", "run-b"), stepHomeRowOrder(visible, follows, "b", 1))
        assertEquals(listOf("a", "run-a", "c", "b", "run-b"), stepHomeRowOrder(visible, follows, "c", -1))
        assertNull(stepHomeRowOrder(visible, follows, "c", 1))

        // Stepping a workflow itself detaches it above its source or past the next full block.
        assertEquals(listOf("run-a", "a", "b", "run-b", "c"), stepHomeRowOrder(visible, follows, "run-a", -1))
        assertEquals(listOf("a", "b", "run-b", "run-a", "c"), stepHomeRowOrder(visible, follows, "run-a", 1))

        // Single block cannot move down even though its workflow follows at index 1.
        val singleBlock = listOf("a", "run-a")
        assertNull(stepHomeRowOrder(singleBlock, mapOf("run-a" to "a"), "a", 1))

        // Multiple workflows under the same session: every workflow's Move up and Move down responds.
        val multiVisible = listOf("x", "a", "run-1", "run-2", "run-3", "b")
        val multiFollows = mapOf("run-1" to "a", "run-2" to "a", "run-3" to "a")
        for (wf in listOf("run-1", "run-2", "run-3")) {
            val up = stepHomeRowOrder(multiVisible, multiFollows, wf, -1)
            val down = stepHomeRowOrder(multiVisible, multiFollows, wf, 1)
            assertEquals(true, up != null && up != multiVisible, "Move up for $wf")
            assertEquals(true, down != null && down != multiVisible, "Move down for $wf")
        }
    }
}
