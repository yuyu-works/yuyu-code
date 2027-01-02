package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneOffset
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class UsageStatisticsTest {
    @Test
    fun trendFiltersEachDayBeforeCalculatingTheAverageAndPeak() {
        val calendar = UsageCalendar(ZoneOffset.UTC, firstWeekday = 1)
        // The first two days of January 2024 fall in the same week and month.
        val start = Instant.parse("2024-01-01T00:00:00Z").toEpochMilli().toDouble()
        val summary = UsageSummary(days = listOf(
            DayUsage(0, "a", TokenParts(input = 2, turns = 1, cost = 2.0)),
            DayUsage(0, "b", TokenParts(input = 4, turns = 1, cost = 1.0)),
            DayUsage(1, "a", TokenParts(input = 10, turns = 6, cost = 5.0)),
            DayUsage(2, "hidden", TokenParts(input = 500, turns = 100, cost = 99.0)),
        ))
        for ((count, unit) in listOf(7 to TrendUnit.DAY, 100 to TrendUnit.WEEK, 740 to TrendUnit.MONTH)) {
            val range = DayRange(start, calendar.addDays(count, start))
            val days = calendar.dayTotals(summary, calendar.dayStarts(range), null)
            val trend = calendar.trend(days, range)
            assertEquals(unit, trend.unit)
            val agents = UsageCalendar.series(trend.bars, listOf("a", "b", "hidden"))
            fun visible(metric: UsageMetric, hidden: Set<String> = setOf("hidden")) =
                calendar.trendFigures(days, range, metric, UsageScope.KETTU, agents, hidden)
            val tokens = checkNotNull(visible(UsageMetric.TOKENS))
            assertEquals(2, tokens.activeDays)
            assertEquals(8.0, checkNotNull(tokens.average), 0.0)
            assertEquals(UsageFigures.Peak(calendar.addDays(1, start), 10.0), tokens.peak)
            assertEquals(4.0, checkNotNull(visible(UsageMetric.REQUESTS)?.average), 0.0)
            assertEquals(5.0, checkNotNull(visible(UsageMetric.COST)?.peak?.total), 0.0)
            assertNull(visible(UsageMetric.TOKENS, agents.toSet()))
            assertEquals(500.0, checkNotNull(visible(UsageMetric.TOKENS, emptySet())?.peak?.total), 0.0)
        }
    }

    @Test
    fun cacheRateCountsAllInputAndExcludesGeneratedTokens() {
        assertNull(TokenParts(output = 1).cacheRatio())
        val parts = TokenParts(input = 2, cacheRead = 7, cacheWrite = 1, output = 100, reasoning = 13)
        assertEquals(0.7, checkNotNull(parts.cacheRatio()), 1e-10)
        assertEquals(70.0, checkNotNull(parts.measure(UsageMeasure.CACHE, UsageScope.COMPUTER, "USD")), 1e-10)
    }

    @Test
    fun focusedPeriodUsesTheSameAccountsInTotalsBarsAndDetails() {
        val calendar = UsageCalendar(zoneId = ZoneOffset.UTC)
        val today = calendar.day(1_820_000_000_000.0)
        val range = calendar.range(UsageRange.Days(2), today, null)
        val starts = calendar.dayStarts(calendar.range(UsageRange.Days(4), today, null))
        val first = TokenParts(input = 2, cacheRead = 8, cost = 1.0, requests = 3, turns = 2)
        val second = TokenParts(input = 20, cost = 2.0, requests = 4, turns = 1)
        val other = TokenParts(output = 4, cost = 5.0)
        val page = UsagePageSnapshot(calendar, today, starts, range, UsageSummary(
            days = listOf(DayUsage(0, "a", first), DayUsage(2, "a", first),
                DayUsage(3, "b", second), DayUsage(3, "c", other)),
            models = listOf(ModelUsage("a", "one", first), ModelUsage("b", "one", second),
                ModelUsage("c", "two", other)),
        ))
        val report = usageStatistics(page, UsageScope.KETTU, null,
            mapOf("a" to "codex", "b" to "codex", "c" to "gemini"),
            listOf("codex", "gemini"), "codex", ZoneOffset.UTC)
        assertEquals(first + second, report.totals)
        assertEquals(first, report.previous)
        assertEquals(listOf(first, second), report.buckets.map { it.parts })
        assertEquals(other, report.legend["google"])
        assertEquals(listOf(UsageRank("one", first + second)), report.details[UsageDetail.MODEL])
        val all = usageStatistics(page, UsageScope.KETTU, null,
            mapOf("a" to "codex", "b" to "codex", "c" to "gemini"),
            listOf("codex", "gemini"), null, ZoneOffset.UTC)
        val colors = all.details.getValue(UsageDetail.AGENT).associate { it.key to it.seriesColor }
        assertEquals(mapOf("a" to 1, "b" to 1, "c" to 3), colors)
        assertEquals(listOf(1, 1), report.details.getValue(UsageDetail.AGENT).map { it.seriesColor })
        assertEquals(3.0, checkNotNull(report.totals.measure(UsageMeasure.REQUESTS, report.scope, "USD")), 0.0)
        assertEquals(8.0 / 30, checkNotNull(report.totals.cacheRatio()), 1e-10)
    }
}
