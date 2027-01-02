package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.BroadcastFrameClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CardHomeMotionTest {
    @Test fun followingRowMovesUpOnlyOnceWhenShorteningOrCollapsing() = runTest {
        val clock = BroadcastFrameClock()
        val scope = CoroutineScope(coroutineContext + clock)
        val motion = CardHomeMotion(LazyListState(), scope, headingSpace = 0, enabled = true)
        var time = 0L
        fun frame() {
            time += 16_000_000L
            clock.sendFrame(time)
            runCurrent()
        }

        // The JVM test host has no layout applier. Use the same clipped row heights as the list.
        for (shorten in listOf(true, false)) {
            val movingRows = if (shorten) 3 else 5
            val fixedHeight = if (shorten) 200 else 60
            val animKeys = (1..movingRows).map { "r$it" }
            motion.change(
                key = "group",
                opening = false,
                visibleCount = if (shorten) 5 else null,
                animatedKeys = animKeys,
                animateTail = !shorten,
            ) {}
            runCurrent()
            assertNotNull(motion.reveal)
            var previous = fixedHeight + movingRows * 70
            var settledFrames = 0
            repeat(55) {
                val reveal = motion.reveal
                val top = fixedHeight + if (reveal == null) 0 else (0 until movingRows).sumOf { index ->
                    reveal.rowHeight(70, index, movingRows)
                }
                assertTrue(top in 0..previous && top < 640, "Frame $it moved from $previous to $top")
                previous = top
                assertEquals(reveal == null && settledFrames >= 2, motion.placementEnabled, "Frame $it")
                if (reveal == null) settledFrames++
                frame()
            }
            assertEquals(fixedHeight, previous)
            assertTrue(motion.placementEnabled)
        }

        // A new tap during the first cleanup frame must own the next placement restart.
        motion.change("group", opening = false, animatedKeys = listOf("r1", "r2")) {}
        runCurrent()
        repeat(30) { if (motion.reveal != null) frame() }
        assertNull(motion.reveal)
        frame()
        assertFalse(motion.placementEnabled)
        motion.change("group", opening = true, animatedKeys = listOf("r1", "r2")) {}
        runCurrent()
        frame()
        assertFalse(motion.placementEnabled)
        repeat(30) { frame() }
        assertTrue(motion.placementEnabled)

        val disabled = CardHomeMotion(LazyListState(), scope, headingSpace = 0, enabled = false)
        disabled.change("group", opening = false, animatedKeys = listOf("r1")) {}
        runCurrent()
        assertNull(disabled.reveal)
        assertFalse(disabled.placementEnabled)
    }

    @Test fun expandingAndCollapsingFortySixRowsCapsAnimatedWindow() = runTest {
        val clock = BroadcastFrameClock()
        val scope = CoroutineScope(coroutineContext + clock)
        val motion = CardHomeMotion(LazyListState(), scope, headingSpace = 0, enabled = true)
        val all = (1..46).map { "c$it" }
        val fixed = all.take(5).toSet()
        val extra = all.drop(5)

        // Expanding 41 extra rows must animate only the viewport-sized cap, not all 41 rows at once.
        motion.change(
            key = "bot",
            opening = true,
            visibleCount = 5,
            fixedKeys = fixed,
            animatedKeys = extra,
            animateTail = false,
        ) {}
        runCurrent()
        val openReveal = checkNotNull(motion.reveal)
        assertEquals(16, openReveal.animatedCount)
        assertEquals(extra.take(16), openReveal.animatedKeys)
        assertNull(openReveal.indexOf("c46"))
        assertFalse(openReveal.animateTail)

        // Collapsing 46 -> 5 keeps only fixed rows plus the capped exiting window mounted during motion.
        motion.change(
            key = "bot",
            opening = false,
            visibleCount = 46,
            fixedKeys = fixed,
            animatedKeys = extra,
            animateTail = false,
            exitingRows = all,
        ) {}
        runCurrent()
        val closeReveal = checkNotNull(motion.reveal)
        assertEquals(16, closeReveal.animatedCount)
        assertEquals(5 + 16, closeReveal.exitingRows?.size)
        assertTrue("c46" !in closeReveal.exitingRows.orEmpty())
        assertEquals(16, maxAnimatedHomeRows(0, 74))
        assertEquals(20, maxAnimatedHomeRows(740, 74))
        assertEquals(8, maxAnimatedHomeRows(200, 74))
        assertEquals(24, maxAnimatedHomeRows(2000, 74))

        var time = 0L
        repeat(40) {
            time += 16_000_000L
            clock.sendFrame(time)
            runCurrent()
        }
        assertNull(motion.reveal)
        assertTrue(motion.placementEnabled)
    }
}
