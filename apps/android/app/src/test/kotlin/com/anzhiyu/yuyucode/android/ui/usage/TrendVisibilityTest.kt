package com.anzhiyu.yuyucode.android.ui.usage

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class TrendVisibilityTest {
    @Test
    fun hiddenAgentsCanAlwaysBeRestored() {
        val agents = listOf("a", "b")
        assertEquals(true, showTrendLegend(agents, agents.toSet()))
        assertEquals(true, showTrendLegend(listOf("a"), agents.toSet()))
        assertEquals(false, showTrendLegend(emptyList(), agents.toSet()))
    }
}
