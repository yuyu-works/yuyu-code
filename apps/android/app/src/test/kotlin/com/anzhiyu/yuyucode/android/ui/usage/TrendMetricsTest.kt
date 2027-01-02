package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.kit.model.*
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class TrendMetricsTest {
    @Test
    fun everyFilterMetricCanBeSelectedOnTheChart() {
        for (scope in listOf(UsageScope.KETTU, UsageScope.COMPUTER)) {
            assertEquals(UsageMetric.entries.toSet(), trendMetrics(scope, false).map { it.first }.toSet())
        }
    }
}
