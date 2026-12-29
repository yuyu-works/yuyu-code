package com.anzhiyu.yuyucode.android.ui.routines.cards

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineCardsTest {
    @Test
    fun routineCardsDefaultOnInDebugAndReleaseBuilds() {
        assertTrue(ROUTINE_CARDS)
        assertTrue(resolveRoutineCardsEnabled(isDebug = true))
        assertTrue(resolveRoutineCardsEnabled(isDebug = false))
    }

    @Test
    fun releaseBuildAlwaysUsesNewPageEvenWhenDebugOverrideRequestsOldPage() {
        assertTrue(resolveRoutineCardsEnabled(isDebug = false, debugOverride = false))
        assertTrue(resolveRoutineCardsEnabled(isDebug = false, debugOverride = true))
    }

    @Test
    fun debugBuildCanStillFallBackToOldPageWithExplicitFalseExtra() {
        assertFalse(resolveRoutineCardsEnabled(isDebug = true, debugOverride = false))
        assertTrue(resolveRoutineCardsEnabled(isDebug = true, debugOverride = true))
    }
}
