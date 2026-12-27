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
            motion.change("group", opening = false, visibleCount = if (shorten) 5 else null) {}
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
        motion.change("group", opening = false) {}
        runCurrent()
        repeat(30) { if (motion.reveal != null) frame() }
        assertNull(motion.reveal)
        frame()
        assertFalse(motion.placementEnabled)
        motion.change("group", opening = true) {}
        runCurrent()
        frame()
        assertFalse(motion.placementEnabled)
        repeat(30) { frame() }
        assertTrue(motion.placementEnabled)

        val disabled = CardHomeMotion(LazyListState(), scope, headingSpace = 0, enabled = false)
        disabled.change("group", opening = false) {}
        runCurrent()
        assertNull(disabled.reveal)
        assertFalse(disabled.placementEnabled)
    }
}
