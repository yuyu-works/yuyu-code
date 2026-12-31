package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import kotlin.math.*

internal fun UsageMeasure.label(scope: UsageScope): String = when (this) {
    UsageMeasure.TOKENS -> words("Tokens", "Token")
    UsageMeasure.REQUESTS -> if (scope == UsageScope.KETTU) words("Turns", "回合") else YuyuStrings.t("Requests")
    UsageMeasure.COST -> YuyuStrings.t("Cost")
    UsageMeasure.CACHE -> words("Cache rate", "缓存率")
}

internal fun UsageMeasure.render(value: Double?, currency: String): String {
    if (value == null) return "—"
    return when (this) {
        UsageMeasure.COST -> usageCurrency(currency) + compactUsage(value, YuyuStrings.isChinese(), true)
        UsageMeasure.CACHE -> "${value.roundToInt()}%"
        else -> compactUsage(value, YuyuStrings.isChinese())
    }
}

internal fun TokenParts.figure(metric: UsageMeasure, scope: UsageScope, currency: String): String =
    if (metric == UsageMeasure.COST) usageAmounts(YuyuStrings.isChinese()).joinToString(" + ").ifEmpty { "—" }
    else metric.render(measure(metric, scope, currency), currency)

@Composable
internal fun UsageValue(
    value: String, size: Int, modifier: Modifier = Modifier, color: Color = Palette.colors.ink,
    separateUnit: Boolean = false, tick: Boolean = false,
) {
    val split = if (!separateUnit) value.length else value.indexOfFirst { it in "万亿%KMBT " }
        .takeIf { it >= 0 } ?: value.length
    BasicText(text = buildAnnotatedString {
        append(value.take(split))
        if (split < value.length) withStyle(SpanStyle(fontSize = .56.em)) { append(value.drop(split)) }
    }, modifier = modifier, style = usageNumber(size, tick).copy(color = color), maxLines = 1,
        softWrap = false, autoSize = TextAutoSize.StepBased(minFontSize = minOf(10, size - 1).sp, maxFontSize = size.sp))
}

@Composable
internal fun UsageHeading(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, color = Palette.colors.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)

@Composable
internal fun UsageCaption(text: String, modifier: Modifier = Modifier, size: Int = 13, color: Color = Palette.colors.ink3) =
    Text(text, modifier, fontSize = size.sp, lineHeight = (size + 4).sp, color = color)

internal fun seriesName(row: UsageSeries) = when (row.key) {
    "google" -> "Google"
    "claude" -> "Claude"
    "other" -> words("Other", "其他")
    else -> usageHarness(row.key).takeUnless { it == words("Agent", "智能体") } ?: row.key.substringBefore('~')
}

@Composable
internal fun UsageTiles(
    data: UsageStatistics, metric: UsageMeasure, currency: String, held: Int?, focus: String?,
    choose: (UsageMeasure) -> Unit,
) {
    val bucket = data.buckets.getOrNull(held ?: -1)
    val heldDay = held.takeIf { data.unit == TrendUnit.DAY }
    val today = data.days.indexOfFirst { it.day == data.today }
    val haptic = rememberYuyuHaptics()
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (largeUsageText) 1 else if (maxWidth >= 680.dp) 4 else 2
        val small = maxWidth < 360.dp
        Column(Modifier.fillMaxWidth().usageSelector(metric.ordinal, 4, columns, true, gap = 10) {
            choose(UsageMeasure.entries[it])
        }, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            UsageMeasure.entries.chunked(columns).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    row.forEach { item ->
                        val picked = item == metric
                        val name = item.label(data.scope)
                        val value = (bucket?.parts ?: data.totals).figure(item, data.scope, currency)
                        val diff = data.delta(item, currency)
                        val side = when {
                            held != null -> if (!picked || bucket == null) "" else
                                formatTrendBarDate(bucket.period, data.unit, YuyuStrings.isChinese())
                            focus != null -> if (picked) data.series.find { it.key == focus }?.let(::seriesName).orEmpty() else ""
                            diff == null -> ""
                            else -> (if (diff > 0) "+" else "") + diff +
                                if (item == UsageMeasure.CACHE) words(" pt", " 点") else "%"
                        }
                        val description = listOf(name, value, if (held == null && focus == null && side.isNotEmpty())
                            words(CountForms.english("versus previous %lld {day|days} %@", data.days.size, side),
                                "比前 ${data.days.size} 天 $side") else side)
                            .joinToString(", ")
                        UsageSurface(Modifier.weight(1f).clip(RoundedCornerShape(18.dp))
                            .semantics(mergeDescendants = true) { contentDescription = description; this.selected = picked }
                            .clickable(role = Role.Button) { haptic.segmentTick(); choose(item) },
                            18, PaddingValues(start = if (small) 12.dp else 14.dp, top = 12.dp,
                                end = if (small) 12.dp else 14.dp, bottom = 9.dp)) {
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                val icon = when (item) {
                                    UsageMeasure.TOKENS -> YuyuIcon.ChartLine
                                    UsageMeasure.REQUESTS -> YuyuIcon.ArrowUp
                                    UsageMeasure.COST -> YuyuIcon.Money
                                    UsageMeasure.CACHE -> YuyuIcon.Database
                                }
                                YuyuIconView(icon, size = 16.dp, tint = Palette.colors.ink2)
                                Spacer(Modifier.width(5.dp))
                                UsageCaption(name, Modifier.weight(1f), 14, if (picked) Palette.colors.ink else Palette.colors.ink2)
                                if (side.isNotEmpty()) UsageCaption(side, size = if (small) 11 else 13)
                            }
                            Spacer(Modifier.height(9.dp))
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                                UsageValue(value, if (small) 25 else 28, separateUnit = true)
                                val spark = remember(data, item, currency) {
                                    data.days.map { it.parts.measure(item, data.scope, currency) }
                                }
                                BoxWithConstraints(Modifier.weight(1f).height(28.dp), contentAlignment = Alignment.CenterEnd) {
                                    if (maxWidth >= 34.dp) {
                                        val cache = item == UsageMeasure.CACHE
                                        val mark = when {
                                            held != null -> heldDay
                                            cache -> spark.indexOfLast { it != null }
                                            else -> today
                                        }
                                        MiniTrend(spark, cache, picked, mark)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun DrawScope.rateLine(values: List<Double?>, low: Double, color: Color, dot: Color, at: Int?, mini: Boolean) {
    if (values.isEmpty()) return
    val step = size.width / values.size
    fun point(i: Int) = Offset((i + .5f) * step,
        (size.height - 6.dp.toPx()) * ((100 - values[i]!!) / (100 - low)).toFloat() + 3.dp.toPx())
    val mark = if (mini) at else at ?: values.indexOfLast { it != null }
    for (i in values.indices) {
        if (values[i] == null) continue
        val p = point(i)
        if (i > 0 && values[i - 1] != null) {
            drawLine(color, point(i - 1), p, (if (mini) 1.5f else 2f).dp.toPx(), StrokeCap.Round)
        } else drawCircle(color, 1.dp.toPx(), p)
        if (i == mark) drawCircle(dot, (if (mini) 2.5f else 4f).dp.toPx(), p)
    }
}

@Composable
internal fun MiniTrend(values: List<Double?>, cache: Boolean, picked: Boolean, mark: Int?, width: Int = 76) {
    val colors = usageColors
    val ink = if (picked) colors.blue.copy(.46f) else colors.gray
    Canvas(Modifier.padding(start = 4.dp).widthIn(max = width.dp).fillMaxSize()) {
        if (values.isEmpty()) return@Canvas
        if (cache) {
            rateLine(values, minOf(80.0, values.filterNotNull().minOrNull() ?: 80.0), ink, colors.blue, mark, true)
        } else {
            val max = values.filterNotNull().maxOrNull()?.coerceAtLeast(.0001) ?: 1.0
            val w = size.width / values.size
            values.forEachIndexed { i, value ->
                val h = size.height * ((value ?: 0.0) / max).toFloat()
                drawRect(if (i == mark) colors.blue else ink,
                    Offset(i * w, size.height - h), Size(w * .68f, h))
            }
        }
    }
}

private fun Modifier.inspectTrend(count: Int, select: (Int?) -> Unit): Modifier = pointerInput(count) {
    if (count == 0) return@pointerInput
    awaitEachGesture {
        val first = awaitFirstDown(requireUnconsumed = false)
        fun index(x: Float) = (x * count / size.width).toInt().coerceIn(0, count - 1)
        select(index(first.position.x))
        try {
            while (true) {
                val change = awaitPointerEvent().changes.firstOrNull { it.id == first.id } ?: break
                if (!change.pressed || change.isConsumed) break
                val shift = change.position - first.position
                if (abs(shift.y) > viewConfiguration.touchSlop && abs(shift.y) > abs(shift.x)) break
                if (abs(shift.x) > viewConfiguration.touchSlop) change.consume()
                select(index(change.position.x))
            }
        } finally { select(null) }
    }
}

@Composable
internal fun UsageTrend(
    data: UsageStatistics, metric: UsageMeasure, currency: String, focus: String?, held: Int?,
    chooseCurrency: (String) -> Unit, select: (Int?) -> Unit, solo: (UsageSeries) -> Unit,
) {
    val colors = usageColors
    val name = metric.label(data.scope)
    val chineseName = if (metric == UsageMeasure.TOKENS) " $name" else name
    val title = when (data.unit) {
        TrendUnit.HOUR -> words("Hourly $name", "每小时的$chineseName")
        TrendUnit.DAY -> words("Daily $name", "每天的$chineseName")
        TrendUnit.WEEK -> words("Weekly $name", "每周的$chineseName")
        TrendUnit.MONTH -> words("Monthly $name", "每月的$chineseName")
    }
    val cache = metric == UsageMeasure.CACHE
    val values = remember(data, metric, currency) { data.buckets.map { it.parts.measure(metric, data.scope, currency) } }
    val high = values.filterNotNull().maxOrNull()?.coerceAtLeast(.01) ?: 1.0
    val e = 10.0.pow(floor(log10(high)))
    val top = if (cache) 100.0 else listOf(1, 2, 4, 6, 10).first { it * e >= high || it == 10 } * e
    val bottom = if (cache) minOf(80.0, floor((values.filterNotNull().minOrNull() ?: 80.0) / 10) * 10) else 0.0
    val average = data.average(metric, currency)
    val heldBucket = data.buckets.getOrNull(held ?: -1)
    val motion = isSystemAnimationEnabled(LocalContext.current)
    val rows = data.series
    val transition = remember { Animatable(1f) }
    var previous by remember { mutableStateOf<List<List<Float>>>(emptyList()) }
    val bars = remember(data, metric, currency, focus, top) {
        data.buckets.map { bucket ->
            rows.map { row ->
                val v = if (focus == null || focus == row.key)
                    bucket.byAgent[row.key]?.measure(metric, data.scope, currency) else null
                ((v ?: 0.0) / top).toFloat()
            }
        }
    }
    val curve = CubicBezierEasing(.22f, 1f, .36f, 1f)
    LaunchedEffect(bars, motion) {
        if (motion && previous.isNotEmpty()) {
            transition.snapTo(0f)
            transition.animateTo(1f, tween(420, easing = curve))
        }
        previous = bars
    }
    val mean = animateFloatAsState((((average ?: bottom) - bottom) / (top - bottom)).toFloat(),
        tween(if (motion) 420 else 0, easing = curve), label = "mean")
    UsageSurface {
        UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            UsageHeading(title, Modifier.weight(1f))
            if (metric == UsageMeasure.COST && data.currencies.size > 1) {
                UsageSegments(data.currencies.map(::usageCurrency), data.currencies.indexOf(currency),
                    Modifier.width((32 * data.currencies.size).dp), compact = true) { chooseCurrency(data.currencies[it]) }
            }
            if (average != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    UsageCaption(if (cache || data.unit != TrendUnit.DAY) words("Avg", "平均") else words("Daily avg", "日均"))
                    UsageValue(metric.render(average, currency), 14)
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        val lines = Palette.colors.line
        val avgColor = Palette.colors.ink3
        Row(Modifier.fillMaxWidth()) {
            Column(Modifier.weight(1f)) {
                Canvas(Modifier.height(150.dp).fillMaxWidth().inspectTrend(values.size, select)) {
                    for (i in 0..2) {
                        val y = size.height * i / 2
                        drawLine(lines, Offset(0f, y), Offset(size.width, y), .5.dp.toPx())
                    }
                    if (cache) rateLine(values, bottom, colors.chart[0], colors.chart[0], held, false)
                    else if (values.isNotEmpty()) {
                        val width = size.width / values.size
                        val space = minOf(3.dp.toPx(), width * .28f)
                        for ((i, stack) in bars.withIndex()) {
                            var y = size.height
                            for ((n, amount) in stack.withIndex()) {
                                val before = previous.getOrNull(i)?.getOrNull(n) ?: 0f
                                val h = size.height * (before + (amount - before) * transition.value)
                                if (h <= 0f) continue
                                val color = colors.chart.getOrNull(rows[n].color - 1) ?: colors.gray
                                drawRoundRect(color, Offset(i * width + space / 2, y - h),
                                    Size(width - space, maxOf(h * .4f, h - 1.5.dp.toPx())),
                                    CornerRadius(1.5.dp.toPx()), alpha = if (held == null || held == i) 1f else .26f)
                                y -= h
                            }
                        }
                    }
                    if (average != null && held == null) {
                        val y = size.height * (1f - mean.value)
                        drawLine(avgColor, Offset(0f, y), Offset(size.width, y), 1.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 3.dp.toPx())))
                    }
                }
                Row(Modifier.fillMaxWidth().padding(top = 7.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    val count = if (largeUsageText) 2 else 5
                    (0 until count).map { it * values.lastIndex / (count - 1) }.distinct().forEach { i ->
                        val from = data.buckets.getOrNull(i)?.period?.from ?: return@forEach
                        val text = if (data.unit == TrendUnit.DAY && from == data.today) YuyuStrings.t("Today")
                            else formatAxisTick(from, data.unit, YuyuStrings.isChinese())
                        UsageCaption(text, size = 11)
                    }
                }
            }
            Column(Modifier.height(164.dp).padding(start = 8.dp), verticalArrangement = Arrangement.SpaceBetween,
                horizontalAlignment = Alignment.End) {
                listOf(top, (top + bottom) / 2, bottom).forEach {
                    UsageValue(if (it == 0.0 && !cache) "0" else metric.render(it, currency),
                        11, color = Palette.colors.ink3, tick = true)
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        BoxWithConstraints {
            val count = when {
                largeUsageText -> 1
                maxWidth < 324.dp -> 2
                else -> maxOf(1, rows.size)
            }
            val compact = count > 3 && maxWidth < (count * 108).dp
            Column {
                rows.chunked(count).forEach { line ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        for (row in line) {
                            val part = if (heldBucket == null) data.legend[row.key] else heldBucket.byAgent[row.key]
                            val amount = metric.render(part?.measure(metric, data.scope, currency), currency)
                            val entry = Modifier.weight(1f).heightIn(min = 26.dp)
                                .alpha(if (focus == null || row.key == focus) 1f else .38f)
                                .clickable { solo(row) }
                            val label: @Composable RowScope.() -> Unit = {
                                if (row.color > 0) AgentMark(row.agents.first(), size = 14.dp)
                                BasicText(seriesName(row), Modifier.weight(1f, fill = false), maxLines = 1,
                                    style = TextStyle(color = Palette.colors.ink2),
                                    autoSize = TextAutoSize.StepBased(minFontSize = 10.sp, maxFontSize = 12.sp))
                            }
                            if (compact) {
                                Column(entry, horizontalAlignment = Alignment.CenterHorizontally) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(3.dp),
                                        verticalAlignment = Alignment.CenterVertically, content = label)
                                    UsageValue(amount, 13)
                                }
                            } else Row(entry, verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                label()
                                UsageValue(amount, 13)
                            }
                        }
                        if (line.size < count) Spacer(Modifier.weight((count - line.size).toFloat()))
                    }
                }
            }
        }
    }
}