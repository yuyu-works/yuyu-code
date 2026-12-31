package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.kit.model.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal class QuotaSummaryData(accounts: List<PageAccount>, left: Boolean) {
    val blockedBudget = accounts.firstNotNullOfOrNull { it.blockedBudget }
    val counts = pageCounts(accounts)
    val title = pageTitle(accounts, left)
    val early = accounts.count { it.kind == "early" && it.outAt != null }
}

@Composable
internal fun UsageSummaryCards(
    days: List<DayTotal>, today: Long?, loading: Boolean, title: QuotaSummaryData, preview: List<AccountRow>,
    count: Int, providers: UsageProviders, home: QuotaHome, left: Boolean,
    now: Double, quota: Boolean, onSelect: (Boolean) -> Unit,
) {
    val haptics = rememberYuyuHaptics()
    val scale = LocalDensity.current.fontScale
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 16.dp)
        .padding(bottom = if (quota) 14.dp else 0.dp).selectableGroup()) {
        val stack = largeUsageText || maxWidth < 240.dp * scale
        val width = if (stack) maxWidth else (maxWidth - 8.dp) / 2
        val icons = stack || maxWidth >= 300.dp * scale
        val slots = listOf(8, 6, 4, 3, 2).firstOrNull {
            (40.dp * it - 6.dp) * maxOf(1f, scale) <= width - 28.dp
        } ?: 2
        val visible = minOf(preview.size, if (count > slots) slots - 1 else slots)
        val cards: @Composable (Modifier) -> Unit = { modifier ->
            SummaryCard(modifier, !quota, YuyuIcon.ChartLine.takeIf { icons },
                words("Usage statistics", "用量统计"), days.size, null,
                { if (quota) { haptics.segmentTick(); onSelect(false) } }) { selected ->
                StatisticsSummary(days, today, loading, selected, width - 28.dp)
            }
            SummaryCard(modifier, quota, YuyuIcon.Usage.takeIf { icons },
                if (home == QuotaHome.BALANCE) words("Balance", "余额") else words("Plan quota", "套餐额度"),
                if (home == QuotaHome.PLANS) visible else 0, 40.dp,
                { if (!quota) { haptics.segmentTick(); onSelect(true) } }) { selected ->
                when (home) {
                    QuotaHome.BALANCE, QuotaHome.KEYS -> BalanceSummary(providers, width - 28.dp)
                    QuotaHome.READING -> UsageHeading(words("Reading…", "正在读取"))
                    QuotaHome.UNREAD -> UsageHeading(words("Couldn’t read plan limits", "没读到套餐额度"))
                    QuotaHome.PLANS -> QuotaSummary(title, preview.take(visible), count, selected, now, left, width - 28.dp)
                }
            }
        }
        if (stack) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { cards(Modifier.fillMaxWidth()) }
        } else {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                cards(Modifier.weight(1f).fillMaxHeight())
            }
        }
    }
}

@Composable
private fun SummaryCard(
    modifier: Modifier, selected: Boolean, icon: YuyuIcon?, label: String, items: Int,
    step: Dp?, select: () -> Unit, content: @Composable ColumnScope.(Int?) -> Unit,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(20.dp)
    var held by remember(items) { mutableStateOf<Int?>(null) }
    val haptics = rememberYuyuHaptics()
    val inspect = if (items == 0) Modifier else Modifier.pointerInput(items, step) {
        val inset = 14.dp.toPx()
        val stride = step?.toPx() ?: ((size.width - 2 * inset) / items).coerceAtLeast(1f)
        fun read(x: Float) {
            val index = ((x - inset) / stride).toInt().coerceIn(0, items - 1)
            if (index != held) haptics.segmentTick()
            held = index
        }
        try {
            detectDragGesturesAfterLongPress(
                onDragStart = { read(it.x) },
                onDragCancel = { held = null },
                onDragEnd = { held = null },
                onDrag = { change, _ -> change.consume(); read(change.position.x) },
            )
        } finally {
            held = null
        }
    }
    Column(modifier.heightIn(min = 157.dp).clip(shape)
        .then(if (selected) Modifier.background(colors.subtle) else Modifier.border(1.dp, colors.line, shape))
        .selectable(selected, role = Role.Tab, onClick = select)
        .then(inspect).padding(horizontal = 14.dp, vertical = 10.dp)) {
        val tint = if (selected) colors.ink else colors.ink3
        Row(Modifier.heightIn(min = 18.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (icon != null) YuyuIconView(icon, size = 16.dp, tint = tint)
            Text(label, fontSize = 13.5.sp, lineHeight = 18.sp, color = tint)
        }
        Spacer(Modifier.height(8.dp))
        content(held)
    }
}

@Composable
private fun SummaryFigure(
    value: String, label: String, color: Color = Palette.colors.ink, maxValueWidth: Dp = 94.dp,
) {
    Row(Modifier.fillMaxWidth().heightIn(min = 34.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        val unit = value.takeLast(1).takeIf { it in listOf("万", "亿", "K", "M", "B", "T") }.orEmpty()
        BasicText(buildAnnotatedString {
            append(value.dropLast(unit.length))
            withStyle(SpanStyle(fontSize = .55.em)) { append(unit) }
        }, modifier = Modifier.widthIn(max = maxValueWidth), style = usageNumber(29, value).copy(color = color),
            maxLines = 1, softWrap = false, autoSize = TextAutoSize.StepBased(minFontSize = 14.sp, maxFontSize = 29.sp))
        Text(label, Modifier.weight(1f), fontSize = 12.5.sp, lineHeight = 15.sp, color = Palette.colors.ink3)
    }
}

@Composable
private fun ColumnScope.StatisticsSummary(
    days: List<DayTotal>, today: Long?, loading: Boolean, selected: Int?, contentWidth: Dp,
) {
    val colors = Palette.colors
    val zh = YuyuStrings.isChinese()
    val month = remember(days) { days.fold(TokenParts()) { total, day -> total + day.parts } }
    val day = selected?.let { days.getOrNull(it) }
    val total = day?.total ?: today
    if (total == null || (month.total == 0L && total == 0L && day == null)) {
        Text(if (loading) words("Reading the logs…", "正在读取日志") else words("No usage yet", "暂无用量"),
            color = colors.ink2, fontSize = 15.5.sp)
        return
    }
    val label = if (day == null) words("today’s\ntokens", "今天的\ntoken") else {
        val date = Instant.ofEpochMilli(day.day.toLong()).atZone(ZoneId.systemDefault())
        date.format(DateTimeFormatter.ofPattern(if (zh) "M月d日" else "MMM d", if (zh) Locale.CHINESE else Locale.ENGLISH))
    }
    val labelWidth = with(LocalDensity.current) { 40.sp.toDp() }
    SummaryFigure(compactUsage(total.toDouble(), zh), label,
        maxValueWidth = (contentWidth - 7.dp - labelWidth).coerceIn(60.dp, 94.dp))
    if (days.isEmpty()) return
    val amounts = (day?.parts ?: month).usageAmounts(zh)
    val summary = buildAnnotatedString {
        if (day == null) {
            append(words("30d ", "近 30 天 "))
            append(usageFigures(compactUsage(month.total.toDouble(), zh)))
            if (amounts.isNotEmpty()) append(" · ")
        }
        if (day?.total == 0L) append(words("No usage", "没有用量"))
        else append(usageFigures(amounts.joinToString(" + ")))
    }
    UsageCaption(summary, Modifier.padding(top = 4.dp))
    Spacer(Modifier.weight(1f))
    val peak = remember(days) { days.maxOfOrNull { it.total }?.coerceAtLeast(1L) ?: 1L }
    Canvas(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 5.dp).height(34.dp)) {
        val step = size.width / days.size
        days.forEachIndexed { i, item ->
            val h = (size.height * item.total.toFloat() / peak.toFloat()).coerceAtLeast(3.dp.toPx())
            drawRoundRect(if (i == (selected ?: days.lastIndex)) colors.limitOk else colors.lineStrong,
                Offset(step * i, size.height - h), Size(step * .78f, h), CornerRadius(1.5.dp.toPx()))
        }
    }
}

@Composable
private fun BalanceSummary(providers: UsageProviders, width: Dp) {
    val text = providers.headline()
    val ink = Palette.colors.ink
    val amount = buildAnnotatedString {
        append(usageFigures(text.substringBefore(" + ")))
        if (" + " in text) withStyle(SpanStyle(fontSize = .68.em)) {
            append(usageFigures(" + " + text.substringAfter(" + ")))
        }
    }
    val measurer = rememberTextMeasurer()
    val available = with(LocalDensity.current) { width.roundToPx() }
    val lines = if (measurer.measure(amount, usageLabel(13), softWrap = false).size.width <= available) 1 else 2
    BasicText(amount, modifier = Modifier.fillMaxWidth().heightIn(min = 34.dp),
        style = usageLabel(23).copy(color = ink), maxLines = lines,
        autoSize = TextAutoSize.StepBased(minFontSize = 13.sp, maxFontSize = 23.sp))
    val key = providers.keyTile
    val sums = providers.page.title.sums
    when {
        providers.walletCount == 0 && (key?.left != null || sums.isNotEmpty()) -> {
            UsageCaption(words("Available key quota", "密钥可用额度"))
            if (key?.percent != null) {
                Spacer(Modifier.height(8.dp))
                KeyQuotaRing(key, 34.dp)
            }
        }
        providers.previous != null -> {
            UsageCaption(words("Read failed", "这次没读到"), color = usageColors.warn)
            PreviousReading(providers.previous.at)
        }
        providers.page.title.failed > 0 && sums.isNotEmpty() ->
            UsageCaption(words("Some balances couldn’t be refreshed", "有些余额没刷到"), color = usageColors.warn)
        providers.hasSeparateBalances && sums.isNotEmpty() ->
            UsageCaption(words("Some balances are shown separately", "部分余额分开显示"))
    }
    UsageCaption(usageFigures(providers.subtitle()), Modifier.padding(top = 4.dp))
}

private fun AccountRow.ringLabel(left: Boolean): String {
    when (account.attention) {
        "stopped" -> return words("Ended", "停了")
        "login" -> return words("Sign in", "登录")
    }
    val percent = previewRing?.percent ?: return if (account.state == "reading") "…" else "–"
    return "${if (left) 100 - percent else percent}%"
}

// Measure whole labels with the displayed digits. Keep separators inside each line.
@Composable
private fun quotaNote(width: Dp, style: TextStyle, items: List<AnnotatedString>): AnnotatedString {
    val measurer = rememberTextMeasurer()
    val available = with(LocalDensity.current) { width.toPx().toInt() }
    return remember(measurer, available, style, items) {
        buildAnnotatedString {
            var line = AnnotatedString("")
            for (item in items) {
                val next = if (line.isEmpty()) item else line + AnnotatedString(" · ") + item
                if (line.isNotEmpty() && measurer.measure(next, style, softWrap = false).size.width >= available) {
                    append(line)
                    append("\n")
                    line = item
                } else line = next
            }
            append(line)
        }
    }
}

@Composable
private fun ColumnScope.QuotaSummary(
    data: QuotaSummaryData, visible: List<AccountRow>, total: Int,
    selected: Int?, now: Double, left: Boolean, contentWidth: Dp,
) {
    val colors = usageColors
    val held = selected?.let { visible.getOrNull(it) }
    val counts = data.counts
    val title = data.title
    val need = counts.getValue("need")
    val used = counts.getValue("used")
    val detail = title.small
    val noteStyle = LocalTextStyle.current.copy(fontSize = 12.5.sp, lineHeight = 16.sp)
    val note = when {
        held != null -> {
            SummaryFigure(held.ringLabel(left), held.name, colors.status(held, Palette.colors.ink))
            val window = held.previewRing?.source?.takeUnless { held.unavailable }
            AnnotatedString(listOfNotNull(window?.name, held.message.takeIf { it.isNotBlank() }).joinToString(" · "))
        }
        data.blockedBudget != null -> {
            val budget = data.blockedBudget
            val label = budget.name
            Text(words("$label used up", "${label}已用完"), Modifier.heightIn(min = 34.dp),
                style = usageLabel(22), color = colors.red)
            AnnotatedString(budget.resetText(now) ?: words("Requests blocked", "暂时无法发送请求"))
        }
        need > 0 && detail != null -> {
            SummaryFigure(need.toString(), words(if (need == 1) "account needs attention" else "accounts need attention",
                "个账号要你处理"), colors.warn)
            quotaNote(contentWidth, noteStyle, listOfNotNull(
                if (detail.stopped > 0) usageFigures(words("Ended ${detail.stopped}", "已停 ${detail.stopped}")) else null,
                if (detail.login > 0) usageFigures(words("Sign in ${detail.login}", "要登录 ${detail.login}")) else null,
                if (detail.soon > 0) usageFigures(words("Soon ${detail.soon}", "快到期 ${detail.soon}")) else null,
            ))
        }
        used > 0 -> {
            SummaryFigure(used.toString(), words(if (used == 1) "account used up" else "accounts used up",
                "个账号用完了"), colors.red)
            quotaNote(contentWidth, noteStyle, listOfNotNull(
                if (data.early > 0) usageFigures(words("${data.early} early", "${data.early} 个会提前用完")) else null,
                detail?.at?.let { remaining(it, now) }?.let { AnnotatedString(words("One back in $it", "${it}后恢复一个")) },
            ))
        }
        data.early > 0 -> {
            SummaryFigure(data.early.toString(), words(if (data.early == 1) "account running low" else "accounts running low",
                "个账号会提前用完"), colors.warn)
            val time = detail?.at?.let { remaining(it, now) }
            AnnotatedString(time?.let { words("First in $it", "最早${it}后") }.orEmpty())
        }
        else -> {
            val headline = title.big.headline(now, left)
            Text(usageFigures(headline), Modifier.heightIn(min = 34.dp), style = usageLabel(22),
                color = Palette.colors.ink)
            usageFigures(when {
                total == 0 -> words("Sign in with a plan", "登录套餐账号")
                detail?.kind == "tightest" -> words("Tightest window ${detail.percent}%", "最紧的窗口 ${detail.percent}%")
                else -> detail?.headline(now, left).orEmpty()
            })
        }
    }
    if (note.isNotEmpty()) {
        Text(note, Modifier.padding(top = 4.dp), color = Palette.colors.ink3, style = noteStyle)
    }
    Spacer(Modifier.weight(1f))
    Row(Modifier.fillMaxWidth().padding(top = 7.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        visible.forEachIndexed { i, row ->
            Column(Modifier.width(34.dp).alpha(if (selected != null && selected != i) .32f else 1f),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Box(contentAlignment = Alignment.Center) {
                    QuotaRings(row, left, 34, 3f, single = true)
                    AgentMark(row.card.harness, size = 14.dp, mono = row.unavailable,
                        color = row.card.color.takeUnless { row.unavailable },
                        modifier = Modifier.alpha(if (row.unavailable) .4f else 1f))
                }
                UsageValue(row.ringLabel(left), 11, Modifier.padding(top = 2.dp), Palette.colors.ink3)
            }
        }
        if (visible.isNotEmpty() && total > visible.size) Box(Modifier.height(34.dp), contentAlignment = Alignment.Center) {
            UsageValue("+${total - visible.size}", 12, color = Palette.colors.ink3)
        }
    }
}
