package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RequestDockLayoutTest {
    @Test
    fun onlyNarrowOrEnlargedPortraitPhonesCanPin() {
        assertFalse(canAdaptRequestDock(412, 892, 412, 1f))
        assertFalse(canAdaptRequestDock(800, 1280, 800, 2f))
        assertFalse(canAdaptRequestDock(892, 412, 412, 2f))
        assertFalse(canAdaptRequestDock(720, 675, 675, 2f))
        assertFalse(canAdaptRequestDock(412, 892, 720, 2f))
        assertTrue(canAdaptRequestDock(320, 640, 320, 1f))
        assertTrue(canAdaptRequestDock(412, 892, 412, 1.5f))
    }

    @Test
    fun pinOnlyOverflowingActionsThatLeaveRoomForAnOptionAndTheHint() {
        fun pin(details: Int, actions: Int) = shouldPinRequestActions(
            available = 500, details = details, actions = actions,
            gap = 8, hint = 40, minimumDetails = 140,
        )
        assertFalse(pin(0, 200))
        assertFalse(pin(800, 0))
        assertFalse(pin(292, 200))
        assertTrue(pin(293, 200))
        assertTrue(pin(900, 304))
        assertFalse(pin(900, 305))
        assertFalse(pin(900, 378))
    }

    @Test
    fun unfoldingDoesNotSkipUnreadPagesOrAllowDoubleTaps() {
        var now = 0L
        val folds = RequestFolds(clockMs = { now })
        var pages = 0
        folds.onScrollDown = { pages++ }
        folds.update("diff", folded = true) {}
        assertTrue(folds.interceptAllow(true))
        assertEquals(0, pages)
        assertFalse(folds.sectionsFolded)
        assertTrue(folds.any)
        assertFalse(folds.interceptAllow(false))
        repeat(2) {
            now += ANSWER_PAUSE_MS
            assertTrue(folds.interceptAllow(true))
        }
        assertEquals(2, pages)
        folds.onScrollDown = null
        assertFalse(folds.any)
        assertTrue(folds.interceptAllow(true))
        now += ANSWER_PAUSE_MS
        assertFalse(folds.interceptAllow(true))

        folds.onScrollDown = { pages++ }
        assertTrue(folds.interceptAllow(true))
        assertEquals(3, pages)
    }
}
