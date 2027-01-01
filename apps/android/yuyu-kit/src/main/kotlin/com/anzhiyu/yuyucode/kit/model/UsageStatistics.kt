package com.anzhiyu.yuyucode.kit.model

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.floor
import kotlin.math.roundToInt

enum class UsageMeasure { TOKENS, REQUESTS, COST, CACHE }
enum class UsageDetail { MODEL, PROJECT, AGENT }

/** Keep the trend's active days and peak independent of the chart's hour, week or month buckets. */
fun UsageCalendar.trendFigures(
    days: List<DayTotal>,
    range: DayRange,
    metric: UsageMetric,
    scope: UsageScope,
    seriesAgents: List<String>,
    hiddenAgents: Set<String>,
): UsageFigures? {
    val visible = seriesAgents.toSet() - hiddenAgents
    if (visible.size == seriesAgents.size) return figures(days, range, metric, scope)
    if (visible.isEmpty()) return null
    val filtered = days.map { day ->
        var parts = TokenParts()
        for ((id, value) in day.agentParts) if (id in visible) parts += value
        DayTotal(day.day, parts.total, parts)
    }
    return figures(filtered, range, metric, scope)
}

fun TokenParts.cacheRatio(): Double? {
    val read = cacheRead.coerceAtLeast(0L).toDouble()
    val denominator = input.coerceAtLeast(0L) + read + cacheWrite.coerceAtLeast(0L)
    return if (denominator > 0) read / denominator else null
}

fun TokenParts.measure(metric: UsageMeasure, scope: UsageScope, currency: String): Double? = when (metric) {
    UsageMeasure.TOKENS -> total.toDouble()
    UsageMeasure.REQUESTS -> (if (scope == UsageScope.KETTU) turns else requests).toDouble()
    UsageMeasure.COST -> currencyParts.firstOrNull { it.currency == currency }?.parts?.cost
    UsageMeasure.CACHE -> cacheRatio()?.times(100)
}

fun usageCurrency(code: String) = when (code) {
    "CNY", "RMB" -> "¥"
    "USD" -> "$"
    "EUR" -> "€"
    "GBP" -> "£"
    else -> "$code "
}

fun compactUsage(value: Double, chinese: Boolean, money: Boolean = false): String {
    val units = if (chinese) listOf(1e8 to "亿", 1e4 to "万")
        else listOf(1e12 to "T", 1e9 to "B", 1e6 to "M", 1e4 to "K")
    if (money && value > 0 && value < 100) return "%.2f".format(Locale.US, value)
    val unit = units.firstOrNull { value >= it.first }
    if (unit == null) return "%,d".format(Locale.US, floor(value + .5).toLong())
    val v = value / if (unit.second == "K") 1e3 else unit.first
    val rounded = if (v < 100 || money) floor(v * 10 + .5) / 10 else floor(v + .5)
    return (if (rounded % 1 == 0.0) "%,d".format(Locale.US, rounded.toLong())
        else "%.1f".format(Locale.US, rounded)) + unit.second
}

fun TokenParts.usageAmounts(chinese: Boolean, savings: Boolean = false): List<String> =
    currencyParts.sortedBy { currencyRank(it.currency) }.mapNotNull { part ->
        val amount = if (savings) part.parts.cacheSaved.takeIf { it > 0 } else part.parts.cost
        amount?.let { usageCurrency(part.currency) + compactUsage(it, chinese, money = true) }
    }

data class UsageBucket(
    val period: TrendBar, val parts: TokenParts, val byAgent: Map<String, TokenParts>,
)

data class UsageRank(val key: String, val parts: TokenParts, val seriesColor: Int? = null)

data class UsageStatistics(
    val totals: TokenParts, val previous: TokenParts?, val days: List<DayTotal>,
    val series: List<UsageSeries>, val unit: TrendUnit, val buckets: List<UsageBucket>,
    val legend: Map<String, TokenParts>, val details: Map<UsageDetail, List<UsageRank>>,
    val activity: List<DayTotal>, val streaks: Streaks, val hours: List<TokenParts>,
    val scope: UsageScope, val today: Double,
) {
    val currencies = totals.pricedCurrencies.map { it.currency }.sortedBy(::currencyRank)
    fun delta(metric: UsageMeasure, currency: String): Int? {
        if (metric == UsageMeasure.COST && currencies.size > 1) return null
        val prior = previous?.measure(metric, scope, currency) ?: return null
        val value = totals.measure(metric, scope, currency) ?: return null
        if (metric == UsageMeasure.CACHE) return (value - prior).roundToInt()
        return if (prior > 0) ((value / prior - 1) * 100).roundToInt() else null
    }
    fun average(metric: UsageMeasure, currency: String): Double? {
        val value = totals.measure(metric, scope, currency) ?: return null
        return if (metric == UsageMeasure.CACHE) value else value / maxOf(1, buckets.size)
    }
    fun busiest(metric: UsageMeasure, currency: String, zone: ZoneId): Int? {
        val weekdays = Array(7) { TokenParts() }
        for (day in activity) {
            val index = Instant.ofEpochMilli(day.day.toLong()).atZone(zone).dayOfWeek.value % 7
            weekdays[index] += day.parts
        }
        return weekdays.indices.filter { weekdays[it].total > 0 }.maxByOrNull {
            weekdays[it].measure(metric, scope, currency) ?: 0.0
        }
    }
}

private fun List<DayTotal>.summed() = fold(TokenParts()) { sum, day -> sum + day.parts }

fun usageStatistics(
    page: UsagePageSnapshot, scope: UsageScope, agent: String?, harnesses: Map<String, String>,
    seen: List<String>, focus: String?, zone: ZoneId = ZoneId.systemDefault(),
): UsageStatistics {
    val calendar = page.calendar
    val range = page.range
    val series = usageSeries(seen)
    val keys = series.flatMap { row -> row.agents.map { it to row.key } }.toMap()
    fun group(id: String) = keys[harnesses[id] ?: id.substringBefore('~')] ?: "other"
    fun matches(id: String) = (agent == null || id == agent) && (focus == null || group(id) == focus)
    val daily = page.dayTotals(agent)
    fun List<DayTotal>.focused(): List<DayTotal> = if (focus == null) this else map { d ->
        val parts = d.agentParts.filterKeys(::matches)
        val total = parts.values.fold(TokenParts(), TokenParts::plus)
        DayTotal(d.day, total.total, total, agentParts = parts)
    }
    val filtered = daily.focused()
    fun DayTotal.inRange() = day >= range.from && day < range.to
    val days = filtered.filter { it.inRange() }
    val totals = days.summed()
    val prior = calendar.addDays(-days.size, range.from)
    val previous = filtered.filter { it.day >= prior && it.day < range.from }
        .takeIf { days.isNotEmpty() && it.size == days.size }?.summed()
    val hourly = if (calendar.isOneDay(range)) page.hourTotals(agent) else null
    val source = hourly ?: daily.filter { it.inRange() }
    val periods = if (hourly == null) calendar.trend(source, range)
        else TrendSeries(TrendUnit.HOUR, calendar.hourBars(hourly, checkNotNull(page.hourly).starts))
    val legend = linkedMapOf<String, TokenParts>()
    var cursor = 0
    val buckets = periods.bars.map { bar ->
        var sum = TokenParts()
        val byAgent = linkedMapOf<String, TokenParts>()
        while (cursor < source.size && source[cursor].day < bar.to) {
            val day = source[cursor++]
            for ((id, part) in day.agentParts) {
                val key = group(id)
                legend[key] = (legend[key] ?: TokenParts()) + part
                byAgent[key] = (byAgent[key] ?: TokenParts()) + part
                if (matches(id)) sum += part
            }
        }
        UsageBucket(bar.copy(byAgent = emptyMap()), sum, byAgent)
    }
    val summary = page.summary
    val hours = Array(24) { TokenParts() }
    if (hourly != null) {
        for (day in hourly.focused()) {
            val h = Instant.ofEpochMilli(day.day.toLong()).atZone(zone).hour
            hours[h] += day.parts
        }
    } else if (!calendar.isOneDay(range)) {
        for (entry in summary.clock) if (matches(entry.agentId) && entry.hour in hours.indices) {
            hours[entry.hour] += entry.parts
        }
    }
    val ranks = UsageDetail.entries.associateWith { linkedMapOf<String, TokenParts>() }
    fun add(detail: UsageDetail, key: String, parts: TokenParts) {
        val entries = ranks.getValue(detail)
        entries[key] = (entries[key] ?: TokenParts()) + parts
    }
    for (d in days) for ((id, part) in d.agentParts) add(UsageDetail.AGENT, id, part)
    for (row in summary.models) if (matches(row.agentId)) add(UsageDetail.MODEL, row.model, row.parts)
    for (row in summary.projects) if (matches(row.agentId)) {
        add(UsageDetail.PROJECT, if (row.scratch) "" else row.project.orEmpty(), row.parts)
    }
    val heat = calendar.heatmapRange(page.todayMs)
    val activity = filtered.filter { it.day >= heat.from && it.day < heat.to }
    val colors = series.associate { it.key to it.color }
    val details = ranks.mapValues { (type, entries) ->
        entries.map { (id, parts) ->
            val color = if (type == UsageDetail.AGENT) colors[group(id)] else null
            UsageRank(id, parts, color)
        }
    }
    return UsageStatistics(totals, previous, days, series.filter { it.key in legend }, periods.unit,
        buckets, legend, details,
        activity, calendar.streaks(activity, heat, page.todayMs), hours.toList(), scope, page.todayMs)
}
