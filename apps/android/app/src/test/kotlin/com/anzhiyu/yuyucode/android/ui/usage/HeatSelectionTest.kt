package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.kit.model.*
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class HeatSelectionTest {
    @Test
    fun changingCurrencyResolvesTheSameDateInTheNewData() {
        val usd = DayTotal(1.0, parts = TokenParts(cost = 3.0))
        val cny = usd.copy(parts = TokenParts(cost = 21.0))
        val selected = HeatSelection(usd)
        assertEquals(cny, selected.resolve(listOf(usd.copy(day = 2.0), cny)))
        assertEquals(null, selected.resolve(emptyList()))
    }
}
