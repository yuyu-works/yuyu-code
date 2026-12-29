package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.android.ui.requests.RegisterRequestFold
import com.anzhiyu.yuyucode.android.ui.requests.RequestFolds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MarketTerminalFoldsTest {
    @Test
    fun `one action opens every file and only a later action can apply`() = runTest {
        var now = 0L
        val folds = RequestFolds(clockMs = { now })
        var first by mutableStateOf(false)
        var second by mutableStateOf(false)
        lateinit var intercept: () -> Boolean

        withComposition(content = {
            TerminalPlanReview(folds) { _, interceptApply ->
                intercept = interceptApply
                RegisterRequestFold(!first) { first = true }
                RegisterRequestFold(!second) { second = true }
            }
        }) { pumpFrame ->
            assertTrue(intercept())
            assertTrue(first && second)
            assertTrue(intercept())
            pumpFrame()
            assertEquals(1, folds.openedCount)
            now += ANSWER_PAUSE_MS - 1
            assertTrue(intercept())
            now++
            assertFalse(intercept())
        }
    }

    @Test
    fun `manual expansion pauses apply and a new plan starts folded even for the same diff`() = runTest {
        var now = 0L
        var folds by mutableStateOf(RequestFolds(clockMs = { now }))
        lateinit var intercept: () -> Boolean
        lateinit var toggle: () -> Unit

        withComposition(content = {
            TerminalPlanReview(folds) { _, interceptApply ->
                intercept = interceptApply
                var expanded by remember { mutableStateOf(false) }
                toggle = { expanded = !expanded }
                RegisterRequestFold(!expanded) { expanded = true }
            }
        }) { pumpFrame ->
            assertTrue(folds.any)
            toggle()
            // The preview unregisters first. The button still offers to expand until the next frame.
            pumpFrame()
            assertFalse(folds.any)
            assertTrue(intercept())
            pumpFrame()
            now += ANSWER_PAUSE_MS - 1
            assertTrue(intercept())
            now++
            assertFalse(intercept())

            toggle()
            pumpFrame()
            assertTrue(intercept())
            pumpFrame()
            val old = folds
            folds = RequestFolds(clockMs = { now })
            pumpFrame()
            assertFalse(old.any)
            assertTrue(folds.any)
            assertTrue(intercept())
            assertEquals(1, folds.openedCount)
        }
    }

    @Test
    fun `success blocks a second click before the sheet leaves composition`() = runTest {
        val reply = CompletableDeferred<Unit>()
        var requests = 0
        var completed = 0
        var shown by mutableStateOf(true)
        lateinit var click: () -> Unit

        withComposition(content = {
            if (shown) {
                val applying = remember { mutableStateOf(false) }
                click = rememberCoroutineScope().terminalPlanClick(applying, { false }, {
                    requests++
                    reply.await()
                }) { result ->
                    result.getOrThrow()
                    completed++
                    shown = false
                }
            }
        }) { pumpFrame ->
            click()
            click()
            testScheduler.runCurrent()
            assertEquals(1, requests)
            assertEquals(0, completed)

            reply.complete(Unit)
            testScheduler.runCurrent()
            assertFalse(shown)
            assertEquals(1, completed)
            // The previous button is still mounted until the next frame.
            click()
            testScheduler.runCurrent()
            assertEquals(1, requests)
            assertEquals(1, completed)
            pumpFrame()
        }
    }

    @Test
    fun `only a failed terminal request permits an explicit retry`() = runTest {
        val applying = mutableStateOf(false)
        var requests = 0
        val results = mutableListOf<Result<Unit>>()
        val click = terminalPlanClick(applying, { false }, {
            if (++requests == 1) error("synthetic failure")
        }) { results.add(it) }

        click()
        testScheduler.runCurrent()
        assertEquals("synthetic failure", results.single().exceptionOrNull()?.message)
        assertFalse(applying.value)
        assertEquals(1, requests)

        click()
        testScheduler.runCurrent()
        assertTrue(results.last().isSuccess)
        assertTrue(applying.value)
        click()
        testScheduler.runCurrent()
        assertEquals(2, requests)
        assertEquals(2, results.size)
    }
}
