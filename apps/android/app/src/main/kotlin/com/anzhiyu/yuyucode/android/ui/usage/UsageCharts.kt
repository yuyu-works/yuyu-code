package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.kit.model.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.delay

@Composable
internal fun OverviewMetricsCard(
    figures: com.anzhiyu.yuyucode.kit.model.UsageFigures,
    scope: UsageScope,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val parts = figures.parts
    val costs = parts.pricedCurrencies.mapNotNull { (currency, figures) ->
        figures.cost?.let { formatUsageCost(it, currency) }
    }
    val savings = parts.currencyParts.mapNotNull { (currency, figures) ->
        figures.cacheSaved.takeIf { it >= 0.01 }?.let { formatUsageCost(it, currency) }
    }.joinToString(" · ")
    val totalTokens = figures.tokens
    val turnsCount = parts.turns
    val reqsCount = parts.requests
    val cachePct = figures.cacheShare
        ?.takeIf { it.isFinite() }
        ?.let { "${(it.coerceIn(0.0, 1.0) * 100.0).roundToInt()}%" }
        ?: "—"

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // 2 x 2 metrics grid
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MetricTile(
                    label = YuyuStrings.t("Cost estimate"),
                    value = when {
                        totalTokens > 0L -> YuyuStrings.t("Unpriced")
                        else -> "—"
                    },
                    amounts = costs,
                    sub = when {
                        costs.isEmpty() -> null
                        savings.isNotEmpty() -> trU(isZh, "Saved $savings", "缓存省 $savings")
                        parts.currencyParts.any { it.parts.unpricedTokens > 0 } ->
                            trU(isZh, "Partly unpriced", "含未定价模型")
                        else -> null
                    },
                    subColor = if (costs.isNotEmpty() && savings.isNotEmpty()) colors.success else colors.ink3,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = trU(isZh, "Total tokens", "Token 总量"),
                    value = formatCompactNumber(totalTokens.toDouble()),
                    sub = trU(
                        isZh,
                        CountForms.english("%lld/%lld active {day|days}", figures.activeDays, max(1, figures.days)),
                        "活跃 ${figures.activeDays}/${max(1, figures.days)} 天",
                    ),
                    modifier = Modifier.weight(1f),
                )
            }
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val activityVal = if (scope == UsageScope.KETTU) turnsCount else max(reqsCount, turnsCount)
                val activityLabel = if (scope == UsageScope.KETTU) {
                    trU(isZh, "Turns", "对话轮次")
                } else {
                    trU(isZh, "Sessions / Turns", "请求 / 轮次")
                }
                val activitySub = if (scope == UsageScope.COMPUTER && turnsCount > 0L && reqsCount > 0L) {
                    trU(
                        isZh,
                        CountForms.english("%lld {turn|turns} · %lld {req|reqs}", turnsCount, reqsCount),
                        "$turnsCount 轮 · $reqsCount 次请求",
                    )
                } else {
                    null
                }
                MetricTile(
                    label = activityLabel,
                    value = formatLongInteger(activityVal),
                    sub = activitySub,
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = trU(isZh, "Cache hit rate", "缓存命中率"),
                    value = cachePct,
                    sub = if (parts.cacheRead > 0L) {
                        trU(isZh, "${formatCompactNumber(parts.cacheRead.toDouble())} read", "命中 ${formatCompactNumber(parts.cacheRead.toDouble())}")
                    } else {
                        null
                    },
                    modifier = Modifier.weight(1f),
                )
            }

            // Five-color token composition bar and legend
            val segments = listOf(
                TokenSegment(YuyuStrings.t("Cache read"), parts.cacheRead, colors.tokenParts[0]),
                TokenSegment(YuyuStrings.t("Cache write"), parts.cacheWrite, colors.tokenParts[1]),
                TokenSegment(YuyuStrings.t("Input"), parts.input, colors.tokenParts[2]),
                TokenSegment(YuyuStrings.t("Output"), parts.output, colors.tokenParts[3]),
                TokenSegment(YuyuStrings.t("Reasoning"), parts.reasoning, colors.tokenParts[4]),
            ).filter { it.tokens > 0L }
            val totalForBar = segments.sumOf { it.tokens }
            if (totalForBar > 0L) {
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = YuyuStrings.t("Token composition"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(colors.subtle),
                        horizontalArrangement = Arrangement.spacedBy(1.5.dp),
                    ) {
                        segments.forEach { seg ->
                            val weight = (seg.tokens.toDouble() / totalForBar.toDouble())
                                .coerceIn(0.0, 1.0)
                                .toFloat()
                                .coerceAtLeast(0.015f)
                            Box(
                                modifier = Modifier
                                    .weight(weight)
                                    .fillMaxHeight()
                                    .background(seg.color),
                            )
                        }
                    }
                    segments.chunked(2).forEach { pair ->
                        UsageRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            pair.forEach { seg ->
                                val pct = ((seg.tokens.toDouble() / totalForBar.toDouble()).coerceIn(0.0, 1.0) * 100.0).roundToInt()
                                UsageRow(
                                    largeItemsPerRow = 2,
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(8.dp)
                                            .clip(CircleShape)
                                            .background(seg.color),
                                    )
                                    Text(
                                        text = seg.label,
                                        style = YuyuType.tag,
                                        color = colors.ink2,
                                        modifier = Modifier.weight(1f),
                                        maxLines = usageLineLimit,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = "${formatCompactNumber(seg.tokens.toDouble())} ($pct%)",
                                        style = YuyuType.tag.merge(usageNumberStyle),
                                        color = colors.ink3,
                                    )
                                }
                            }
                            if (pair.size == 1 && !largeUsageText) Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
}

private data class TokenSegment(
    val label: String,
    val tokens: Long,
    val color: Color,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MetricTile(
    label: String,
    value: String,
    amounts: List<String> = emptyList(),
    sub: String? = null,
    subColor: Color = Palette.colors.ink3,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
            maxLines = usageLineLimit,
            overflow = TextOverflow.Ellipsis,
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (amount in amounts.ifEmpty { listOf(value) }) {
                Text(
                    text = usageFigures(amount),
                    style = YuyuType.navTitle.copy(fontSize = 19.sp, fontWeight = FontWeight.SemiBold).tabular,
                    color = colors.ink,
                    maxLines = usageLineLimit,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (!sub.isNullOrBlank()) {
            Text(
                text = sub,
                style = YuyuType.tag.tabular,
                color = subColor,
                maxLines = usageLineLimit,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}


@Composable
internal fun InteractiveTrendChartCard(
    loadingHours: Boolean,
    bars: List<TrendBar>,
    unit: TrendUnit,
    seriesAgents: List<String>,
    agentNameMap: Map<String, String>,
    hiddenAgents: Set<String>,
    onToggleAgent: (String) -> Unit,
    metric: UsageMetric,
    currency: String,
    onSelectMetric: (UsageMetric) -> Unit,
    currencies: List<String>,
    onSelectCurrency: (String) -> Unit,
    scope: UsageScope,
    selectedIndex: Int?,
    onSelectIndex: (Int?) -> Unit,
    figures: UsageFigures?,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val visibleAgents = remember(seriesAgents, hiddenAgents) {
        seriesAgents.filterNot { it in hiddenAgents }
    }
    val agentColorMap = remember(seriesAgents, colors) {
        seriesAgents.mapIndexed { idx, id ->
            id to colors.chartSeries[idx % colors.chartSeries.size]
        }.toMap()
    }

    val barTotals = remember(bars, visibleAgents, seriesAgents) {
        bars.map { bar ->
            if (visibleAgents.isEmpty() && seriesAgents.isEmpty()) {
                bar.total
            } else {
                visibleAgents.sumOf { bar.byAgent[it] ?: 0.0 }
            }
        }
    }
    val maxVal = remember(barTotals) { (barTotals.maxOrNull() ?: 0.0).coerceAtLeast(1e-6) }
    var chartWidthPx by remember { mutableIntStateOf(1) }

    fun indexFromX(x: Float): Int? {
        if (bars.isEmpty() || chartWidthPx <= 0) return null
        val frac = (x / chartWidthPx.toFloat()).coerceIn(0f, 0.9999f)
        return (frac * bars.size).toInt().coerceIn(0, bars.lastIndex)
    }

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                text = trU(isZh, "Daily trend", "用量趋势"),
                style = YuyuType.rowTitle,
                color = colors.ink,
            )
            YuyuSegmentedControl(
                options = trendMetrics(scope, isZh),
                selected = metric,
                onSelect = onSelectMetric,
                modifier = Modifier.fillMaxWidth(),
            )

            if (metric == UsageMetric.COST && currencies.size > 1) {
                var choosingCurrency by remember { mutableStateOf(false) }
                Box {
                    TextButton(onClick = { choosingCurrency = true }) {
                        Text("${YuyuStrings.t("Cost")} · $currency")
                    }
                    DropdownMenu(expanded = choosingCurrency, onDismissRequest = { choosingCurrency = false }) {
                        for (code in currencies) {
                            DropdownMenuItem(
                                text = { Text(code) },
                                onClick = {
                                    onSelectCurrency(code)
                                    choosingCurrency = false
                                },
                            )
                        }
                    }
                }
            }

            val activeBar = if (loadingHours) null else selectedIndex?.let { bars.getOrNull(it) }
            val activeSum = selectedIndex?.let { barTotals.getOrNull(it) }
            if (activeBar != null && activeSum != null) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.primaryBg)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = formatTrendBarDate(activeBar, unit, isZh),
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                            color = colors.primaryInk,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = formatMetricValue(activeSum, metric, scope, currency),
                                style = YuyuType.buttonSmall.merge(usageNumberStyle),
                                color = colors.ink,
                            )
                            Text(
                                text = "×",
                                style = YuyuType.buttonSmall,
                                color = colors.ink3,
                                modifier = Modifier.clickable { onSelectIndex(null) },
                            )
                        }
                    }
                    val breakdown = visibleAgents
                        .mapNotNull { id ->
                            val v = activeBar.byAgent[id] ?: 0.0
                            if (v > 0.0) id to v else null
                        }
                        .sortedByDescending { it.second }
                    if (breakdown.isNotEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            breakdown.forEach { (id, v) ->
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(7.dp)
                                            .clip(CircleShape)
                                            .background(agentColorMap[id] ?: colors.chart),
                                    )
                                    Text(
                                        text = buildAnnotatedString {
                                            append("${agentNameMap[id] ?: id}: ")
                                            append(usageFigures(formatMetricValue(v, metric, scope, currency)))
                                        },
                                        style = YuyuType.tag.tabular,
                                        color = colors.ink2,
                                    )
                                }
                            }
                        }
                    }
                }
            } else if (figures != null) {
                val showCostMetrics = metric != UsageMetric.COST || figures.priced
                UsageRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val avgText = if (showCostMetrics && figures.average != null) {
                        trU(
                            isZh,
                            "Avg ${formatMetricValue(figures.average!!, metric, scope, currency)}/day",
                            "日均 ${formatMetricValue(figures.average!!, metric, scope, currency)}",
                        )
                    } else if (metric == UsageMetric.COST && figures.tokens > 0 && !figures.priced) {
                        YuyuStrings.t("No cost in this range.")
                    } else {
                        trU(isZh, "Touch or drag bars to inspect", "点击或滑动柱条查看每日明细")
                    }
                    Text(text = usageFigures(avgText), style = YuyuType.facts.tabular, color = colors.ink3)
                    if (showCostMetrics) {
                        figures.peak?.let { pk ->
                            Text(
                                text = usageFigures(trU(
                                    isZh,
                                    "Peak ${formatMetricValue(pk.total, metric, scope, currency)}",
                                    "峰值 ${formatMetricValue(pk.total, metric, scope, currency)}",
                                )),
                                style = YuyuType.facts.tabular,
                                color = colors.ink2,
                            )
                        }
                    }
                }
            }

            val empty = bars.isEmpty() || barTotals.all { it <= 0.0 }
            val plotHeight = if (empty) 140.dp else 168.dp
            if (loadingHours || empty) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(plotHeight),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (loadingHours) {
                            YuyuStrings.t("Loading…")
                        } else if (seriesAgents.isNotEmpty() && visibleAgents.isEmpty()) {
                            trU(isZh, "Select an agent below to show its usage.", "点下方的智能体，就能重新看到用量。")
                        } else if (metric == UsageMetric.COST && figures != null && figures.tokens > 0) {
                            YuyuStrings.t("No cost in this range.")
                        } else {
                            trU(isZh, "No activity in this range", "所选时间范围内暂无用量记录")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
                // Reserve the axis line at the current font scale.
                if (!empty) Text("", style = YuyuType.tag.copy(fontSize = 10.sp).tabular)
            } else {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(plotHeight),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxHeight()
                            .padding(vertical = 4.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                        horizontalAlignment = Alignment.End,
                    ) {
                        Text(
                            text = formatMetricValue(maxVal, metric, scope, currency),
                            style = YuyuType.tag.copy(fontSize = 10.sp).merge(usageNumberStyle),
                            color = colors.faint,
                        )
                        Text(
                            text = formatMetricValue(maxVal / 2.0, metric, scope, currency),
                            style = YuyuType.tag.copy(fontSize = 10.sp).merge(usageNumberStyle),
                            color = colors.faint,
                        )
                        Text(
                            text = "0",
                            style = YuyuType.tag.copy(fontSize = 10.sp).merge(usageNumberStyle),
                            color = colors.faint,
                        )
                    }

                    Canvas(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                            .onSizeChanged { chartWidthPx = max(1, it.width) }
                            .pointerInput(bars.size) {
                                detectTapGestures { offset ->
                                    val idx = indexFromX(offset.x)
                                    haptics.segmentTick()
                                    onSelectIndex(if (idx == selectedIndex) null else idx)
                                }
                            }
                            .pointerInput(bars.size) {
                                var lastDragIdx: Int? = null
                                detectHorizontalDragGestures(
                                    onDragStart = { offset ->
                                        val idx = indexFromX(offset.x)
                                        lastDragIdx = idx
                                        if (idx != null) haptics.segmentFrequentTick()
                                        onSelectIndex(idx)
                                    },
                                    onHorizontalDrag = { change, _ ->
                                        change.consume()
                                        val idx = indexFromX(change.position.x)
                                        if (idx != lastDragIdx) {
                                            lastDragIdx = idx
                                            if (idx != null) haptics.segmentFrequentTick()
                                            onSelectIndex(idx)
                                        }
                                    },
                                )
                            },
                    ) {
                        val w = size.width
                        val h = size.height
                        val topPad = 8.dp.toPx()
                        val bottomPad = 4.dp.toPx()
                        val plotH = (h - topPad - bottomPad).coerceAtLeast(10f)

                        val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f))
                        for (i in 0..2) {
                            val y = topPad + plotH * (i / 2f)
                            drawLine(
                                color = colors.lineSubtle,
                                start = Offset(0f, y),
                                end = Offset(w, y),
                                strokeWidth = 1.dp.toPx(),
                                pathEffect = if (i < 2) dash else null,
                            )
                        }

                        val slotW = w / bars.size.toFloat()
                        val barW = min(slotW * 0.72f, 26.dp.toPx()).coerceAtLeast(1.dp.toPx())
                        val radius = CornerRadius(min(4.dp.toPx(), barW / 2f))

                        if (selectedIndex != null && selectedIndex in bars.indices) {
                            val cx = slotW * selectedIndex + slotW / 2f
                            drawLine(
                                color = colors.control.copy(alpha = 0.35f),
                                start = Offset(cx, topPad),
                                end = Offset(cx, topPad + plotH),
                                strokeWidth = 1.5.dp.toPx(),
                            )
                        }

                        bars.forEachIndexed { idx, bar ->
                            val x = slotW * idx + (slotW - barW) / 2f
                            val dimmed = selectedIndex != null && selectedIndex != idx
                            val alpha = if (dimmed) 0.35f else 1f
                            var accY = topPad + plotH

                            if (visibleAgents.isEmpty()) {
                                val v = bar.total
                                if (v > 0.0) {
                                    val bh = ((v / maxVal) * plotH).toFloat().coerceAtLeast(2.dp.toPx())
                                    drawRoundRect(
                                        color = colors.chart.copy(alpha = alpha),
                                        topLeft = Offset(x, accY - bh),
                                        size = Size(barW, bh),
                                        cornerRadius = radius,
                                    )
                                }
                            } else {
                                val nonZero = visibleAgents.mapNotNull { aid ->
                                    val v = bar.byAgent[aid] ?: 0.0
                                    if (v > 0.0) aid to v else null
                                }
                                nonZero.forEachIndexed { sIdx, (aid, v) ->
                                    val bh = ((v / maxVal) * plotH).toFloat().coerceAtLeast(1.5.dp.toPx())
                                    val top = (accY - bh).coerceAtLeast(topPad)
                                    val segColor = (agentColorMap[aid] ?: colors.chart).copy(alpha = alpha)
                                    if (sIdx == nonZero.lastIndex) {
                                        drawRoundRect(
                                            color = segColor,
                                            topLeft = Offset(x, top),
                                            size = Size(barW, (accY - top).coerceAtLeast(1f)),
                                            cornerRadius = radius,
                                        )
                                    } else {
                                        drawRect(
                                            color = segColor,
                                            topLeft = Offset(x, top),
                                            size = Size(barW, (accY - top).coerceAtLeast(1f)),
                                        )
                                    }
                                    accY = top
                                }
                            }
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 34.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = formatAxisTick(bars.first().from, unit, isZh),
                        style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                        color = colors.faint,
                    )
                    if (bars.size >= 3) {
                        Text(
                            text = formatAxisTick(bars[bars.size / 2].from, unit, isZh),
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }
                    if (bars.size >= 2) {
                        Text(
                            text = formatAxisTick(bars.last().from, unit, isZh),
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }
                }
            }

            if (showTrendLegend(seriesAgents, hiddenAgents)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    seriesAgents.forEach { aid ->
                        val isHidden = aid in hiddenAgents
                        val dotColor = agentColorMap[aid] ?: colors.chart
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (isHidden) Color.Transparent else colors.subtle)
                                .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                                .clickable { onToggleAgent(aid) }
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(if (isHidden) colors.disabled else dotColor),
                            )
                            Text(
                                text = agentNameMap[aid] ?: aid,
                                style = YuyuType.tag,
                                color = if (isHidden) colors.disabled else colors.ink2,
                            )
                        }
                    }
                }
            }
        }
    }
}


@Composable
internal fun AgentBreakdownCard(
    rows: List<BreakdownRow>,
    agentNameMap: Map<String, String>,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    hasUnpricedTokens: Boolean,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val metrics = remember(rows, metric, scope, hasUnpricedTokens) {
        computeBreakdownMetrics(
            rows = rows,
            metric = metric,
            scope = scope,
            hasUnpricedTokensInScope = hasUnpricedTokens,
        )
    }
    val donutSlices = remember(metrics) { computeDonutSlices(metrics) }

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "By agent", "按智能体分布"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                YuyuTag(
                    text = formatMetricBadgeLabel(metric, scope),
                    color = colors.ink2,
                    background = colors.subtle,
                    borderColor = colors.line,
                )
            }

            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                // Donut chart drawn strictly from priced, positive-value slices.
                Canvas(modifier = Modifier.size(88.dp)) {
                    val strokeW = 13.dp.toPx()
                    val inset = strokeW / 2f
                    val arcSize = Size(size.width - strokeW, size.height - strokeW)
                    drawArc(
                        color = colors.subtle,
                        startAngle = 0f,
                        sweepAngle = 360f,
                        useCenter = false,
                        topLeft = Offset(inset, inset),
                        size = arcSize,
                        style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                    )
                    var startAngle = -90f
                    val singleSlice = donutSlices.size == 1
                    donutSlices.forEach { slice ->
                        val sweep = slice.sweepDegrees
                        if (sweep > 0.5f) {
                            drawArc(
                                color = colors.chartSeries[slice.rowIndex % colors.chartSeries.size],
                                startAngle = startAngle,
                                sweepAngle = if (singleSlice) 360f else (sweep - 2f).coerceAtLeast(1f),
                                useCenter = false,
                                topLeft = Offset(inset, inset),
                                size = arcSize,
                                style = Stroke(width = strokeW, cap = StrokeCap.Butt),
                            )
                        }
                        startAngle += sweep
                    }
                }

                // Breakdown rows ranked by the active metric.
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    metrics.entries.forEachIndexed { idx, entry ->
                        val row = entry.row
                        val barColor = colors.chartSeries[idx % colors.chartSeries.size]
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            UsageRow(
                                largeItemsPerRow = 2,
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                AgentMark(agentId = row.key, size = 16.dp)
                                Text(
                                    text = agentNameMap[row.key] ?: row.key,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = usageLineLimit,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = usageFigures(formatBreakdownPrimaryValue(entry, metric, scope, currency)),
                                    style = YuyuType.facts.copy(
                                        fontWeight = if (entry.isUnpriced) FontWeight.Medium else FontWeight.SemiBold,
                                    ).tabular,
                                    color = if (entry.isUnpriced) colors.ink3 else colors.ink,
                                )
                            }
                            UsageRow(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(5.dp)
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(colors.subtle),
                                ) {
                                    if (!entry.isUnpriced && entry.barRelativeToTotal > 0f) {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth(entry.barRelativeToTotal.coerceAtLeast(0.02f))
                                                .fillMaxHeight()
                                                .clip(RoundedCornerShape(999.dp))
                                                .background(barColor),
                                        )
                                    }
                                }
                                Text(
                                    text = usageFigures(formatBreakdownAgentMeta(entry, metrics.kind)),
                                    style = YuyuType.tag.tabular,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                }
            }

            BreakdownCoverageNotice(metrics = metrics)
        }
    }
}

@Composable
internal fun RankedBreakdownCard(
    title: String,
    rows: List<BreakdownRow>,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    hasUnpricedTokens: Boolean,
    isZh: Boolean,
    emptyName: String,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val folded = remember(rows) { UsageCalendar.fold(rows) }
    val metrics = remember(rows, metric, scope, hasUnpricedTokens) {
        computeBreakdownMetrics(
            rows = rows,
            metric = metric,
            scope = scope,
            hasUnpricedTokensInScope = hasUnpricedTokens,
        )
    }
    val displayEntries = if (expanded) metrics.entries else metrics.entries.take(folded.rows.size)

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(text = title, style = YuyuType.rowTitle, color = colors.ink)
                Text(
                    text = usageFigures("${formatMetricBadgeLabel(metric, scope)} · ${rows.size}"),
                    style = YuyuType.facts.tabular,
                    color = colors.ink3,
                )
            }

            displayEntries.forEachIndexed { idx, entry ->
                val row = entry.row
                val barColor = colors.share[idx % colors.share.size]
                val displayLabel = row.name?.takeIf { it.isNotBlank() } ?: emptyName

                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = displayLabel,
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = usageLineLimit,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = usageFigures(formatBreakdownPrimaryValue(entry, metric, scope, currency)),
                            style = YuyuType.facts.copy(
                                fontWeight = if (entry.isUnpriced) FontWeight.Medium else FontWeight.SemiBold,
                            ).tabular,
                            color = if (entry.isUnpriced) colors.ink3 else colors.ink,
                        )
                        if (metrics.kind != UsageMetric.Kind.TOKENS) {
                            Text(
                                text = usageFigures(YuyuStrings.tf("%@ tokens", formatCompactNumber(row.total.toDouble()))),
                                style = YuyuType.tag.tabular,
                                color = colors.ink3,
                            )
                        }
                    }

                    UsageRow(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(6.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(colors.subtle),
                        ) {
                            if (!entry.isUnpriced && entry.barRelativeToMax > 0f) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth(entry.barRelativeToMax.coerceAtLeast(0.02f))
                                        .fillMaxHeight()
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(barColor),
                                )
                            }
                        }
                        Text(
                            text = usageFigures(formatBreakdownShare(entry.share)),
                            style = YuyuType.tag.tabular,
                            color = colors.ink3,
                            modifier = Modifier.widthIn(min = 40.dp),
                            textAlign = TextAlign.End,
                        )
                    }
                }
            }

            // Folded remainder row and expand/collapse toggle.
            val rest = folded.rest
            if (rest != null) {
                UsageRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(onClick = onToggleExpand)
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = if (expanded) {
                            trU(isZh, "Show less", "收起")
                        } else {
                            trU(isZh, "Show ${rest.count} more", "展开其余 ${rest.count} 项")
                        },
                        style = YuyuType.buttonSmall.tabular,
                        color = colors.control,
                    )
                    if (!expanded) {
                        Text(
                            text = usageFigures(formatBreakdownRestValue(rest, metric, scope, currency)),
                            style = YuyuType.facts.tabular,
                            color = colors.ink3,
                        )
                    }
                }
            }

            BreakdownCoverageNotice(metrics = metrics)
        }
    }
}

@Composable
private fun BreakdownCoverageNotice(metrics: BreakdownCardMetrics) {
    val note = when {
        metrics.hasNoCostData ->
            YuyuStrings.t("No pricing data for these items. Switch to Tokens to compare shares.")
        metrics.hasPartialCostCoverage ->
            YuyuStrings.t("Shares reflect known estimated cost only; unpriced usage is excluded.")
        else -> null
    }
    if (note != null) {
        Text(
            text = note,
            style = YuyuType.tag,
            color = Palette.colors.ink3,
        )
    }
}


@Composable
internal fun TimeOfDayChartCard(
    values: List<Double>,
    busiest: Pair<Int, Double>?,
    selectedHour: Int?,
    onSelectHour: (Int?) -> Unit,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    hasUsageTokens: Boolean,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val maxVal = remember(values) { (values.maxOrNull() ?: 0.0).coerceAtLeast(1e-6) }
    val peakSet = remember(busiest) {
        if (busiest == null) emptySet()
        else (0 until 9).map { (busiest.first + it) % 24 }.toSet()
    }
    var canvasW by remember { mutableIntStateOf(1) }

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = trU(isZh, "Time of day", "24 小时活跃时段"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                    )
                    if (selectedHour != null && selectedHour in values.indices) {
                        val hStr = "%02d:00–%02d:00".format(Locale.US, selectedHour, (selectedHour + 1) % 24)
                        Text(
                            text = buildAnnotatedString {
                                append("$hStr · ")
                                append(usageFigures(formatMetricValue(values[selectedHour], metric, scope, currency)))
                            },
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium).tabular,
                            color = colors.primaryInk,
                        )
                    } else if (busiest != null) {
                        val startH = busiest.first
                        val endH = (startH + 9) % 24
                        val pct = (busiest.second * 100.0).roundToInt()
                        Text(
                            text = buildAnnotatedString {
                                append(trU(isZh, "Peak %02d:00–%02d:00 · ", "主力时段 %02d:00–%02d:00 · 占 ")
                                    .format(Locale.US, startH, endH))
                                append(usageFigures("$pct%"))
                            },
                            style = YuyuType.facts.tabular,
                            color = colors.ink3,
                        )
                    }
                }
                if (selectedHour != null) {
                    Text(
                        text = trU(isZh, "Clear", "清除"),
                        style = YuyuType.tag,
                        color = colors.control,
                        modifier = Modifier.clickable { onSelectHour(null) },
                    )
                } else {
                    YuyuTag(
                        text = formatMetricBadgeLabel(metric, scope),
                        color = colors.ink2,
                        background = colors.subtle,
                        borderColor = colors.line,
                    )
                }
            }

            if (values.all { it <= 0.0 }) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(104.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (metric == UsageMetric.COST && hasUsageTokens) {
                            YuyuStrings.t("No cost in this range.")
                        } else {
                            trU(isZh, "No hourly distribution yet", "暂无时段分布数据")
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            } else {
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(112.dp)
                        .onSizeChanged { canvasW = max(1, it.width) }
                        .pointerInput(values.size) {
                            detectTapGestures { offset ->
                                val idx = ((offset.x / canvasW.toFloat()) * 24f).toInt().coerceIn(0, 23)
                                onSelectHour(if (idx == selectedHour) null else idx)
                            }
                        },
                ) {
                    val w = size.width
                    val h = size.height
                    val topPad = 8.dp.toPx()
                    val bottomPad = 4.dp.toPx()
                    val plotH = (h - topPad - bottomPad).coerceAtLeast(10f)
                    val slotW = w / 24f
                    val barW = (slotW * 0.68f).coerceAtLeast(3.dp.toPx())
                    val radius = CornerRadius(3.dp.toPx())

                    drawLine(
                        color = colors.lineSubtle,
                        start = Offset(0f, topPad + plotH),
                        end = Offset(w, topPad + plotH),
                        strokeWidth = 1.dp.toPx(),
                    )

                    for (hour in 0 until 24) {
                        val v = values.getOrElse(hour) { 0.0 }
                        val x = slotW * hour + (slotW - barW) / 2f
                        val isPeak = hour in peakSet
                        val isSelected = selectedHour == hour

                        if (isPeak) {
                            drawRect(
                                color = colors.todPeak.copy(alpha = 0.07f),
                                topLeft = Offset(slotW * hour, topPad),
                                size = Size(slotW, plotH),
                            )
                        }

                        if (v > 0.0) {
                            val bh = ((v / maxVal) * plotH).toFloat().coerceAtLeast(2.dp.toPx())
                            val baseColor = if (isPeak) colors.todPeak else colors.todBar
                            val barAlpha = if (selectedHour != null && !isSelected) 0.35f else 1f
                            drawRoundRect(
                                color = baseColor.copy(alpha = barAlpha),
                                topLeft = Offset(x, topPad + plotH - bh),
                                size = Size(barW, bh),
                                cornerRadius = radius,
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val isZh = YuyuStrings.isChinese()
                    listOf(0, 6, 12, 18, 24).forEach { hour ->
                        Text(
                            text = if (isZh) "${hour}时" else "${hour}h",
                            style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                            color = colors.faint,
                        )
                    }
                }
            }
        }
    }
}


@Composable
internal fun YearActivityHeatmapCard(
    days: List<DayTotal>,
    levels: List<Int>,
    streaks: com.anzhiyu.yuyucode.kit.model.Streaks,
    busiestWeekday: Pair<Int, Double>?,
    selectedDay: DayTotal?,
    onSelectDay: (DayTotal?) -> Unit,
    agentNameMap: Map<String, String>,
    metric: UsageMetric,
    currency: String,
    scope: UsageScope,
    isZh: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scrollState = rememberScrollState()
    val zone = remember { ZoneId.systemDefault() }

    LaunchedEffect(days.size) {
        if (days.isNotEmpty()) {
            delay(50)
            scrollState.scrollTo(scrollState.maxValue)
        }
    }

    val columns = remember(days, levels) {
        val totalWeeks = ceil(days.size / 7.0).toInt()
        List(totalWeeks) { col ->
            List(7) { row ->
                val idx = col * 7 + row
                if (idx in days.indices) {
                    HeatCell(day = days[idx], level = levels.getOrElse(idx) { 0 })
                } else {
                    null
                }
            }
        }
    }

    val monthLabels = remember(columns, isZh) {
        var prevMonth = -1
        val fmt = DateTimeFormatter.ofPattern(if (isZh) "M月" else "MMM", if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH)
        columns.map { col ->
            val firstDay = col.firstOrNull { it != null }?.day?.day
            if (firstDay != null) {
                val ld = Instant.ofEpochMilli(firstDay.toLong()).atZone(zone).toLocalDate()
                if (ld.monthValue != prevMonth) {
                    prevMonth = ld.monthValue
                    ld.format(fmt)
                } else {
                    ""
                }
            } else {
                ""
            }
        }
    }

    val cellSize = if (largeUsageText) 20.dp else 12.dp
    val monthHeight = if (largeUsageText) 20.dp else 15.dp
    val cellGap = 3.dp

    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = trU(isZh, "Activity · Past year", "全年活跃热力图"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Text(
                        text = trU(isZh, "Less", "少"),
                        style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                        color = colors.faint,
                    )
                    colors.activity.forEach { swatch ->
                        Box(
                            modifier = Modifier
                                .size(9.dp)
                                .clip(RoundedCornerShape(2.dp))
                                .background(swatch),
                        )
                    }
                    Text(
                        text = trU(isZh, "More", "多"),
                        style = YuyuType.tag.copy(fontSize = 10.sp).tabular,
                        color = colors.faint,
                    )
                }
            }

            if (selectedDay != null) {
                val dateLabel = formatDateFull(selectedDay.day, isZh)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.primaryBg)
                        .border(0.5.dp, colors.control.copy(alpha = 0.28f), RoundedCornerShape(10.dp))
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = dateLabel,
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold).tabular,
                            color = colors.primaryInk,
                        )
                        Text(
                            text = "×",
                            style = YuyuType.buttonSmall,
                            color = colors.ink3,
                            modifier = Modifier.clickable { onSelectDay(null) },
                        )
                    }
                    val costMode = metric.kind(scope) == UsageMetric.Kind.COST
                    val amounts = if (costMode) {
                        selectedDay.parts.cost?.let { listOf(formatUsageCost(it, currency)) }
                            ?: listOf(YuyuStrings.t("Unpriced"))
                    } else {
                        selectedDay.parts.pricedCurrencies.mapNotNull { (code, parts) ->
                            parts.cost?.let { formatUsageCost(it, code) }
                        }
                    }
                    val costPart = if (amounts.isEmpty()) "" else amounts.joinToString(" · ", prefix = " · ")
                    Text(
                        text = usageFigures(if (selectedDay.total > 0) {
                            "${formatCompactNumber(selectedDay.total.toDouble())} tokens$costPart" // not a count: shortened, such as 1.2M
                        } else {
                            trU(isZh, "No recorded usage on this day", "当日无用量记录")
                        }),
                        style = YuyuType.facts.tabular,
                        color = colors.ink,
                    )
                    if (selectedDay.byAgent.isNotEmpty()) {
                        val agentsLine = buildAnnotatedString {
                            selectedDay.byAgent.entries.sortedByDescending { it.value }.forEachIndexed { i, (aid, t) ->
                                if (i > 0) append(" · ")
                                append("${agentNameMap[aid] ?: aid} ")
                                append(usageFigures(formatCompactNumber(t.toDouble())))
                            }
                        }
                        Text(
                            text = agentsLine,
                            style = YuyuType.tag.tabular,
                            color = colors.ink2,
                            maxLines = if (largeUsageText) Int.MAX_VALUE else 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Column(
                    modifier = Modifier.padding(top = monthHeight + cellGap),
                    verticalArrangement = Arrangement.spacedBy(cellGap),
                ) {
                    val weekdayShort = if (isZh) {
                        listOf("日", "一", "二", "三", "四", "五", "六")
                    } else {
                        listOf("S", "M", "T", "W", "T", "F", "S")
                    }
                    val firstDow = remember { UsageCalendar().firstWeekday }
                    for (r in 0 until 7) {
                        val label = if (r % 2 == 1) weekdayShort[(firstDow + r) % 7] else ""
                        Box(modifier = Modifier.height(cellSize), contentAlignment = Alignment.CenterEnd) {
                            Text(
                                text = label,
                                style = YuyuType.tag.copy(fontSize = 9.sp),
                                color = colors.faint,
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .weight(1f)
                        .horizontalScroll(scrollState),
                    horizontalArrangement = Arrangement.spacedBy(cellGap),
                ) {
                    columns.forEachIndexed { colIdx, col ->
                        Column(verticalArrangement = Arrangement.spacedBy(cellGap)) {
                            Box(modifier = Modifier.height(monthHeight), contentAlignment = Alignment.CenterStart) {
                                val m = monthLabels.getOrElse(colIdx) { "" }
                                if (m.isNotEmpty()) {
                                    Text(
                                        text = m,
                                        style = YuyuType.tag.copy(fontSize = 9.sp).tabular,
                                        color = colors.ink3,
                                        maxLines = 1,
                                    )
                                }
                            }
                            col.forEach { cell ->
                                if (cell == null) {
                                    Spacer(Modifier.size(cellSize))
                                } else {
                                    val isSelected = selectedDay?.day == cell.day.day
                                    val swatch = colors.activity[cell.level.coerceIn(0, colors.activity.lastIndex)]
                                    Box(
                                        modifier = Modifier
                                            .size(cellSize)
                                            .clip(RoundedCornerShape(3.dp))
                                            .background(swatch)
                                            .then(
                                                if (isSelected) {
                                                    Modifier.border(1.5.dp, colors.ink, RoundedCornerShape(3.dp))
                                                } else {
                                                    Modifier
                                                },
                                            )
                                            .clickable {
                                                onSelectDay(if (isSelected) null else cell.day)
                                            },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            UsageRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = usageFigures(trU(isZh, "Current streak: ${streaks.current}d", "当前连续 ${streaks.current} 天")),
                    style = YuyuType.tag.tabular,
                    color = colors.ink2,
                )
                streaks.longest?.let { longest ->
                    Text(
                        text = usageFigures(trU(isZh, "Longest: ${longest.days}d", "最长 ${longest.days} 天")),
                        style = YuyuType.tag.tabular,
                        color = colors.ink3,
                    )
                }
                busiestWeekday?.let { (dow, share) ->
                    val wdName = weekdayLabel(dow, isZh)
                    Text(
                        text = usageFigures(trU(
                            isZh,
                            "Peak $wdName (${(share * 100.0).roundToInt()}%)",
                            "最忙$wdName (${(share * 100.0).roundToInt()}%)",
                        )),
                        style = YuyuType.tag.tabular,
                        color = colors.ink3,
                    )
                }
            }
        }
    }
}

private data class HeatCell(
    val day: DayTotal,
    val level: Int,
)
internal fun formatUsd(amount: Double): String = when {
    amount == 0.0 -> "$0.00"
    amount < 0.01 -> "<$0.01"
    amount < 100.0 -> "$%.2f".format(Locale.US, amount)
    amount < 1000.0 -> "$%.1f".format(Locale.US, amount)
    else -> "$%,.0f".format(Locale.US, amount)
}

private fun formatCurrency(amount: Double, currency: String): String {
    val code = currency.uppercase(Locale.ROOT)
    return when (code) {
        "USD", "$" -> formatUsd(amount)
        "CNY", "RMB" -> "¥%.2f".format(Locale.US, amount)
        "EUR" -> "€%.2f".format(Locale.US, amount)
        else -> "%.2f %s".format(Locale.US, amount, code)
    }
}

internal fun formatCompactNumber(n: Double): String {
    if (!n.isFinite()) return "0"
    val sign = if (n < 0.0) "-" else ""
    val absVal = abs(n)
    return when {
        absVal >= 1_000_000_000_000.0 -> "$sign%.2fT".format(Locale.US, absVal / 1_000_000_000_000.0)
        absVal >= 1_000_000_000.0 -> "$sign%.2fB".format(Locale.US, absVal / 1_000_000_000.0)
        absVal >= 1_000_000.0 -> "$sign%.1fM".format(Locale.US, absVal / 1_000_000.0)
        absVal >= 10_000.0 -> "$sign%.1fK".format(Locale.US, absVal / 1_000.0)
        absVal >= 1_000.0 -> "$sign%.2fK".format(Locale.US, absVal / 1_000.0)
        else -> "$sign${absVal.roundToLong()}"
    }
}

internal fun formatInteger(n: Int): String = "%,d".format(Locale.US, n)

internal fun formatLongInteger(n: Long): String = "%,d".format(Locale.US, n)

internal fun formatUsageCost(amount: Double, currency: String): String = when {
    currency == "USD" -> formatUsd(amount)
    amount > 0 && amount < 0.01 -> "<${formatCurrency(0.01, currency)}"
    else -> formatCurrency(amount, currency)
}

internal fun formatMetricValue(value: Double, metric: UsageMetric, scope: UsageScope, currency: String = "USD"): String =
    when (metric.kind(scope)) {
        UsageMetric.Kind.COST -> formatUsageCost(value, currency)
        UsageMetric.Kind.TOKENS -> formatCompactNumber(value)
        UsageMetric.Kind.REQUESTS, UsageMetric.Kind.TURNS -> formatLongInteger(value.roundToLong())
    }

private fun formatDateFull(ms: Double, isZh: Boolean): String {
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(ZoneId.systemDefault())
    val pattern = if (isZh) "yyyy年M月d日 E" else "EEE, MMM d, yyyy"
    return zdt.format(DateTimeFormatter.ofPattern(pattern, if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH))
}

internal fun formatTrendBarDate(bar: TrendBar, unit: TrendUnit, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
    val start = Instant.ofEpochMilli(bar.from.toLong()).atZone(zone)
    val end = Instant.ofEpochMilli((bar.to - 1.0).toLong()).atZone(zone)
    return when (unit) {
        TrendUnit.HOUR -> start.format(DateTimeFormatter.ofPattern("HH:00", locale))
        TrendUnit.DAY -> start.format(DateTimeFormatter.ofPattern(if (isZh) "M月d日 E" else "EEE, MMM d", locale))
        TrendUnit.WEEK -> {
            val fmt = DateTimeFormatter.ofPattern(if (isZh) "M/d" else "MMM d", locale)
            "${start.format(fmt)} – ${end.format(fmt)}"
        }
        TrendUnit.MONTH -> start.format(DateTimeFormatter.ofPattern(if (isZh) "yyyy年M月" else "MMM yyyy", locale))
    }
}

internal fun formatAxisTick(ms: Double, unit: TrendUnit, isZh: Boolean): String {
    val zone = ZoneId.systemDefault()
    val locale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH
    val zdt = Instant.ofEpochMilli(ms.toLong()).atZone(zone)
    return when (unit) {
        TrendUnit.HOUR -> zdt.format(DateTimeFormatter.ofPattern("HH:mm", locale))
        TrendUnit.MONTH -> zdt.format(DateTimeFormatter.ofPattern(if (isZh) "yy/M" else "MMM yy", locale))
        else -> zdt.format(DateTimeFormatter.ofPattern(if (isZh) "M/d" else "MMM d", locale))
    }
}

internal fun weekdayLabel(dow: Int, isZh: Boolean): String {
    val names = if (isZh) {
        listOf("周日", "周一", "周二", "周三", "周四", "周五", "周六")
    } else {
        listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
    }
    return names.getOrElse(dow) { "" }
}

internal fun showTrendLegend(agents: List<String>, hidden: Set<String>) =
    agents.size > 1 || agents.any { it in hidden }

internal fun trendMetrics(scope: UsageScope, isZh: Boolean) = listOf(
    UsageMetric.COST to trU(isZh, "Cost", "费用"),
    UsageMetric.TOKENS to "Tokens",
    UsageMetric.REQUESTS to if (scope == UsageScope.KETTU) trU(isZh, "Turns", "轮次") else trU(isZh, "Requests", "请求"),
)
