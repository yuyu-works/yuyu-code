package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.*

@Composable
internal fun TokenComposition(parts: TokenParts) {
    val values = listOf(
        Triple(words("Cache read", "缓存读取"), parts.cacheRead, Color(0xff3079dc)),
        Triple(words("Cache write", "缓存写入"), parts.cacheWrite, Color(0xff81aaf0)),
        Triple(words("Input", "输入"), parts.input, Color(0xff13af79)),
        Triple(words("Output", "输出"), parts.output, Color(0xffed6731)),
        Triple(words("Reasoning", "推理"), parts.reasoning, Color(0xff7b37ef)),
    ).filter { it.second > 0 }
    if (values.isEmpty()) return
    val zh = YuyuStrings.isChinese()
    val saved = parts.usageAmounts(zh, savings = true).joinToString(" + ")
    UsageSurface {
        UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            UsageHeading(words("Token mix", "Token 构成"), Modifier.weight(1f))
            if (saved.isNotBlank()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    UsageCaption(words("Cache saved", "缓存省了"))
                    UsageValue(saved, 14, color = Palette.colors.success)
                }
            }
        }
        Spacer(Modifier.height(14.dp))
        Row(Modifier.fillMaxWidth().height(10.dp).clip(RoundedCornerShape(5.dp)),
            horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            for ((_, n, color) in values) {
                Box(Modifier.weight(n.toFloat()).fillMaxHeight().background(color, RoundedCornerShape(2.dp)))
            }
        }
        Spacer(Modifier.height(9.dp))
        val count = if (largeUsageText) 1 else 2
        values.chunked(count).forEach { line ->
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp), modifier = Modifier.fillMaxWidth()) {
                for ((name, n, color) in line) {
                    Row(Modifier.weight(1f).heightIn(min = 26.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(8.dp).background(color, RoundedCornerShape(2.dp)))
                        UsageCaption(name, Modifier.weight(1f).padding(start = 6.dp), color = Palette.colors.ink2)
                        UsageValue(compactUsage(n.toDouble(), zh), 14)
                    }
                }
                if (line.size < count) Spacer(Modifier.weight(1f))
            }
        }
    }
}

internal fun rankName(type: UsageDetail, key: String, names: Map<String, String>) = when (type) {
    UsageDetail.MODEL -> key.ifBlank { YuyuStrings.t("Unknown model") }
    UsageDetail.PROJECT -> key.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        .ifBlank { YuyuStrings.t("No project") }
    UsageDetail.AGENT -> names[key] ?: usageHarness(key)
}

@Composable
internal fun UsageDetails(
    data: UsageStatistics, metric: UsageMeasure, currency: String, names: Map<String, String>,
    select: (UsageDetail, String) -> Unit,
) {
    val groups = UsageDetail.entries.filter { !data.details[it].isNullOrEmpty() }
    if (groups.isEmpty()) return
    var choice by remember { mutableStateOf(UsageDetail.MODEL) }
    val type = choice.takeIf { it in groups } ?: groups.first()
    var expanded by remember(type, data) { mutableStateOf(false) }
    val rows = remember(data, type, metric, currency) {
        data.details.getValue(type).sortedByDescending { it.parts.measure(metric, data.scope, currency) }
    }
    val total = rows.sumOf { it.parts.measure(metric, data.scope, currency) ?: 0.0 }
    val labels = groups.map { when (it) {
        UsageDetail.AGENT -> words("Agent", "智能体")
        UsageDetail.PROJECT -> words("Project", "项目")
        UsageDetail.MODEL -> words("Model", "模型")
    } }
    val colors = Palette.colors
    UsageSurface {
        UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            UsageHeading(words("Details", "明细"), Modifier.weight(1f))
            val selector = if (largeUsageText) Modifier.fillMaxWidth() else Modifier.width((groups.size * 58).dp)
            UsageSegments(labels, groups.indexOf(type), selector, compact = true) {
                choice = groups[it]
            }
        }
        val shown = if (expanded) rows else rows.take(5)
        shown.forEachIndexed { i, row ->
            val value = row.parts.measure(metric, data.scope, currency)
            val share = if (total > 0) ((value ?: 0.0) / total).toFloat() else 0f
            val secondary = if (metric == UsageMeasure.COST) UsageMeasure.TOKENS else UsageMeasure.COST
            Column(Modifier.fillMaxWidth().clickable { select(type, row.key) }.padding(vertical = 10.dp)) {
                UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(rankName(type, row.key, names), Modifier.weight(1f), fontSize = 14.sp,
                        maxLines = usageLineLimit, overflow = TextOverflow.Ellipsis, color = colors.ink)
                    val other = row.parts.figure(secondary, data.scope, currency)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (other != "—") UsageValue(other, 13, color = colors.ink3)
                        if (value == null && metric == UsageMeasure.COST) UsageCaption(words("Unpriced", "无价格"))
                        else UsageValue(row.parts.figure(metric, data.scope, currency), 15)
                    }
                }
                Spacer(Modifier.height(8.dp))
                Box(Modifier.fillMaxWidth().height(5.dp).clip(RoundedCornerShape(3.dp)).background(usageColors.track)) {
                    val palette = usageColors
                    val bar = row.seriesColor?.let { palette.chart.getOrNull(it - 1) ?: palette.gray }
                        ?: Color(0xffff5b12).copy(alpha = (.28f + sqrt(share)).coerceAtMost(1f))
                    if (share > 0f) Box(Modifier.fillMaxWidth(share.coerceIn(0f, 1f)).fillMaxHeight()
                        .background(bar, RoundedCornerShape(3.dp)))
                }
            }
            if (i < shown.lastIndex) HorizontalDivider(thickness = .5.dp, color = colors.lineSubtle)
        }
        if (rows.size > 5) {
            val n = rows.size - 5
            val noun = labels[groups.indexOf(type)]
            val more = if (n == 1) "1 more ${noun.lowercase()}" else "$n more ${noun.lowercase()}s"
            Row(Modifier.fillMaxWidth().clickable { expanded = !expanded }.padding(top = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically) {
                UsageCaption(if (expanded) words("Show less", "收起") else words(more, "另外 $n 个$noun"))
                if (!expanded) YuyuIconView(YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
            }
        }
    }
}

@Composable
internal fun UsageActivity(data: UsageStatistics, metric: UsageMeasure, currency: String) {
    val days = data.activity
    if (days.isEmpty()) return
    val zh = YuyuStrings.isChinese()
    val colors = usageColors
    val orange = Color(0xffff5b12)
    val shades = listOf(colors.track) + listOf(.20f, .40f, .68f, 1f).map { orange.copy(alpha = it) }
    val zone = ZoneId.systemDefault()
    val scroll = rememberScrollState()
    val values = remember(data, metric, currency) { days.map { it.parts.measure(metric, data.scope, currency) } }
    val high = values.filterNotNull().maxOrNull()?.coerceAtLeast(.001) ?: 1.0
    var selection by remember(data) { mutableStateOf<Int?>(null) }
    val selected = selection?.let { days.getOrNull(it) }
    val total = remember(data) { days.fold(TokenParts()) { acc, d -> acc + d.parts } }
    val busiest = remember(data, metric, currency) { data.busiest(metric, currency, zone) }
    val active = days.count { it.total > 0 }
    val avg = total.measure(metric, data.scope, currency)?.let { if (metric == UsageMeasure.CACHE) it else it / days.size }
    fun date(ms: Double) = Instant.ofEpochMilli(ms.toLong()).atZone(zone).toLocalDate()
    UsageSurface {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            UsageHeading(words("Activity", "活动"), Modifier.weight(1f))
            UsageCaption(words("Less", "少"))
            for (shade in shades) Box(Modifier.padding(start = 3.dp).size(10.dp).background(shade, RoundedCornerShape(3.dp)))
            UsageCaption(words("More", "多"), Modifier.padding(start = 4.dp))
        }
        if (selected != null) {
            val fmt = DateTimeFormatter.ofPattern(if (zh) "M月d日" else "MMM d", Locale.US)
            UsageCaption(date(selected.day).format(fmt) + " · " + selected.parts.figure(metric, data.scope, currency))
        }
        BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
            val weeks = (days.size + 6) / 7
            val stride = maxOf(11.dp, (maxWidth + 2.dp) / 26)
            val width = stride * weeks
            LaunchedEffect(days.size, maxWidth) { scroll.scrollTo(scroll.maxValue) }
            Column(Modifier.horizontalScroll(scroll).width(width)) {
                Box(Modifier.fillMaxWidth().heightIn(min = 18.dp)) {
                    for (i in 0 until weeks) {
                        val d = date(days[i * 7].day)
                        if (d.dayOfMonth <= 7 && i < weeks - 1) {
                            UsageCaption(d.format(DateTimeFormatter.ofPattern(if (zh) "M月" else "MMM", Locale.US)),
                                Modifier.offset(x = stride * i), 11)
                        }
                    }
                }
                Canvas(Modifier.width(width).height(stride * 7).pointerInput(stride, days.size) {
                    detectTapGestures { p ->
                        val day = (p.x / stride.toPx()).toInt() * 7 + (p.y / stride.toPx()).toInt()
                        selection = day.takeIf { it != selection && it in days.indices }
                    }
                }) {
                    val cell = stride.toPx()
                    val side = cell - 2.dp.toPx()
                    values.forEachIndexed { i, v ->
                        val level = if (v == null || v <= 0) 0 else ceil(sqrt(v / high) * 4).toInt().coerceIn(1, 4)
                        drawRoundRect(if (i == selection) colors.blue else shades[level],
                            Offset(i / 7 * cell, i % 7 * cell), Size(side, side), CornerRadius(3.dp.toPx()))
                    }
                }
            }
        }
        val stats = listOf(
            words("Daily average", "日均") to metric.render(avg, currency),
            words("Current streak", "当前连续") to "${data.streaks.current}" + words(" d", " 天"),
            words("Busiest weekday", "最忙的星期") to (busiest?.let { weekdayLabel(it, zh) } ?: "—"),
            words("Active days", "有用量的天数") to "$active / ${days.size}",
            words("Longest streak", "最长连续") to "${data.streaks.longest?.days ?: 0}" + words(" d", " 天"),
        )
        val columns = if (largeUsageText) 2 else 3
        stats.chunked(columns).forEachIndexed { i, line ->
            Row(Modifier.fillMaxWidth().padding(top = if (i == 0) 0.dp else 9.dp)) {
                line.forEach { (label, value) ->
                    Column(Modifier.weight(1f)) {
                        UsageCaption(label, size = 12)
                        if (label == stats[2].first) Text(value, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                        else UsageValue(value, 17)
                    }
                }
                if (line.size < columns) Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
internal fun UsageHours(data: UsageStatistics, metric: UsageMeasure, currency: String) {
    val values = data.hours.map { it.measure(metric, data.scope, currency) ?: 0.0 }
    val max = values.maxOrNull()?.takeIf { it > 0 } ?: return
    val best = values.indexOf(max)
    var held by remember(data, metric) { mutableStateOf<Int?>(null) }
    val hour = held ?: best
    val label = "%02d:00–%02d:00".format(Locale.US, hour, hour + 1)
    val colors = usageColors
    UsageSurface {
        UsageRow(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            UsageHeading(words("Time of day", "一天里什么时候用"), Modifier.weight(1f))
            UsageCaption(if (held == null) words("Peak $label", "最忙 $label")
                else "$label · " + metric.render(values[hour], currency))
        }
        Canvas(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 6.dp).height(64.dp)
            .pointerInput(data) {
                detectTapGestures {
                    val hit = (it.x / size.width * 24).toInt().coerceIn(0, 23)
                    held = hit.takeIf { it != held }
                }
            }) {
            val stride = size.width / 24
            for ((i, v) in values.withIndex()) {
                val h = (size.height * v / max).toFloat()
                drawRoundRect(if (i == hour) colors.chart[0] else colors.gray, Offset(i * stride, size.height - h),
                    Size((stride - 3.dp.toPx()).coerceAtLeast(1f), h), CornerRadius(2.dp.toPx()))
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            for (i in 0..24 step 6) UsageCaption("$i:00", size = 11)
        }
    }
}