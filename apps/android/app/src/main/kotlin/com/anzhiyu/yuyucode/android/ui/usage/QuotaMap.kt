package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import kotlin.math.roundToInt

internal fun kindLabel(kind: String) = when (kind) {
    "need" -> words("Action", "要处理")
    "used" -> words("Used up", "用完了")
    "early" -> words("Low", "快用完")
    "ok" -> words("Enough", "够用")
    "blank" -> words("Pending", "暂无读数")
    else -> words("All", "全部")
}

private data class Band(val agent: PageAgent, val y: Int, val height: Int, val cells: List<AccountRow>)

// Reading the held key here keeps pointer motion out of the grid's composition.
@Composable
private fun MapHeading(
    hold: State<String?>, byId: Map<String, AccountRow>, available: Int, summary: String, left: Boolean,
) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        // Reserve the same space for the summary and the reading, even as the finger crosses groups.
        val scale = LocalDensity.current.fontScale
        val lines = when {
            maxWidth.value / scale < 230 -> 3
            maxWidth.value / scale < 320 || !YuyuStrings.isChinese() -> 2
            else -> 1
        }
        Box(Modifier.fillMaxWidth().height(((34 + 20 * lines) * scale).dp)) {
            val held = hold.value?.let(byId::get)
            if (held == null) UsageHeadline(words("$available ready", "$available 个能用"), summary)
            else Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                AccountName(held, Modifier.fillMaxWidth(), 23, 24.dp)
                val reading = held.account.statusWindow?.takeUnless { held.unavailable }?.let {
                    if (it.displayPercent(left) == null) "${it.name} ${it.quotaText(left)}"
                    else YuyuStrings.tf(if (left) "Plan: %@ left %@" else "Plan: %@ used %@", it.name, it.quotaText(left))
                }
                val detail = listOfNotNull(held.card.planTier, reading).joinToString(" · ")
                val status = usageColors.status(held, Palette.colors.ink)
                Text(buildAnnotatedString {
                    append(detail)
                    if (detail.isNotEmpty() && held.message.isNotEmpty()) append(words(", ", "，"))
                    withStyle(SpanStyle(color = status, fontWeight = FontWeight.SemiBold)) { append(held.message) }
                }, color = Palette.colors.ink3, fontSize = 14.sp, lineHeight = 20.sp,
                    maxLines = lines, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
internal fun QuotaMap(rows: List<AccountRow>, filter: String, left: Boolean, open: (AccountRow) -> Unit) {
    val accounts = remember(rows) { rows.map { it.account } }
    val groups = remember(accounts) { pageAgents(accounts) }
    val counts = remember(accounts) { pageCounts(accounts) }
    val byId = remember(rows) { rows.associateBy { it.id } }
    val colors = usageColors
    val blue = listOf(.14f, .29f, .47f, .69f, 1f).map { colors.ring.copy(alpha = it) }
    val ink = Palette.colors.ink
    val hold = remember { mutableStateOf<String?>(null) }
    val selected = rememberUpdatedState(filter)
    val current by rememberUpdatedState(byId)
    val available = counts.getValue("ok") + counts.getValue("early")
    val summary = listOf("used", "need", "blank").mapNotNull { kind ->
        counts[kind]?.takeIf { it > 0 }?.let { words("$it ${kindLabel(kind)}", "$it 个${kindLabel(kind)}") }
    }.joinToString(words(", ", "，"))
    UsageSurface(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
        MapHeading(hold, byId, available, summary, left)
        Spacer(Modifier.height(8.dp))
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val width = maxWidth.value.toInt()
            val heading = (30 * LocalDensity.current.fontScale).roundToInt().coerceAtLeast(30)
            val fit = remember(groups, width) { fitCells(groups.map { it.count }, width) }
            val bands = remember(groups, fit, heading, byId) {
                var y = 0
                groups.map { group ->
                    val height = fit?.height(group.count) ?: 12
                    y += heading
                    Band(group, y, height, group.ids.map(byId::getValue)).also { y += height + 8 }
                }
            }
            for (band in bands) {
                val agent = band.agent
                Row(Modifier.fillMaxWidth().offset(y = (band.y - heading).dp).height(heading.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    agent.agent?.let { AgentMark(it, size = 15.dp) }
                    val name = agent.agent?.let(::usageHarness) ?: words("Other (${agent.kinds})", "其他 ${agent.kinds} 种")
                    Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(name, Modifier.weight(1f, fill = false), fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        UsageValue(agent.count.toString(), 14, color = Palette.colors.ink3)
                    }
                    agent.average?.let { UsageCaption(words("Avg $it% used", "平均用了 $it%"), size = 12) }
                }
            }
            val height = bands.lastOrNull()?.let { it.y + it.height } ?: 0
            Canvas(Modifier.fillMaxWidth().height(height.dp).pointerInput(fit, heading, groups) {
                fun hit(p: Offset): String? {
                    val x = p.x / density
                    val y = p.y / density
                    val band = bands.find { y >= it.y && y < it.y + it.height } ?: return null
                    if (x < 0 || x >= width) return null
                    if (fit == null) return band.agent.ids.getOrNull((x / width * band.agent.count).toInt())
                    val pitch = fit.size + fit.gap
                    val column = (x / pitch).toInt()
                    if (column >= fit.columns) return null
                    return band.agent.ids.getOrNull(((y - band.y) / pitch).toInt() * fit.columns + column)
                }
                awaitEachGesture {
                    val first = awaitFirstDown(false)
                    val start = hit(first.position) ?: return@awaitEachGesture
                    hold.value = start
                    var dragged = false
                    try {
                        while (true) {
                            val change = awaitPointerEvent().changes.firstOrNull { it.id == first.id } ?: break
                            if (change.isConsumed) break
                            if (!change.pressed) {
                                if (!dragged) current[start]?.let(open)
                                break
                            }
                            val shift = change.position - first.position
                            if (!dragged && shift.getDistance() > viewConfiguration.touchSlop) {
                                if (kotlin.math.abs(shift.y) > kotlin.math.abs(shift.x) &&
                                    change.uptimeMillis - first.uptimeMillis < 220) break
                                dragged = true
                            }
                            if (dragged) {
                                change.consume()
                                hit(change.position)?.let { hold.value = it }
                            }
                        }
                    } finally { hold.value = null }
                }
            }) {
                val held = hold.value
                var outline: Rect? = null
                var outlineRadius = CornerRadius.Zero
                val pitch = if (fit == null) 0f else (fit.size + fit.gap).dp.toPx()
                for (band in bands) {
                    val w = fit?.size?.dp?.toPx() ?: size.width / band.agent.count
                    val h = if (fit == null) band.height.dp.toPx() else w
                    val radius = CornerRadius(if (fit == null) 0f else w * .25f)
                    for ((i, row) in band.cells.withIndex()) {
                        val a = row.account
                        val color = when (a.kind) {
                            "need", "used" -> colors.red
                            "early" -> colors.orange
                            "ok" -> blue[a.shade ?: 0]
                            else -> colors.gray
                        }
                        val x = if (fit == null) i * w else i % fit.columns * pitch
                        val y = band.y.dp.toPx() + if (fit == null) 0f else i / fit.columns * pitch
                        if (row.id == held) {
                            outline = Rect(Offset(x, y), Size(w, h)).inflate(3.dp.toPx())
                            outlineRadius = CornerRadius(radius.x + 2.4.dp.toPx())
                        }
                        val alpha = if (selected.value == "all" || selected.value == a.kind) 1f else .15f
                        if (a.kind == "need" && fit != null) {
                            drawRoundRect(color, Offset(x, y), Size(w, h),
                                cornerRadius = radius, alpha = alpha, style = Stroke(1.dp.toPx()))
                        } else {
                            drawRoundRect(color, Offset(x, y), Size(w, h),
                                cornerRadius = radius, alpha = alpha)
                        }
                    }
                }
                outline?.let {
                    drawRoundRect(color = ink, topLeft = it.topLeft, size = it.size,
                        cornerRadius = outlineRadius, style = Stroke(2.dp.toPx()))
                }
            }
        }
        UsageRow(Modifier.fillMaxWidth().padding(top = 14.dp), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically, largeItemsPerRow = 2) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                UsageCaption(words("Less", "用得少"), size = 11)
                blue.forEach { Box(Modifier.size(9.dp).background(it, RoundedCornerShape(2.dp))) }
                UsageCaption(words("More", "多"), size = 11)
            }
            for (kind in listOf("early", "used", "need")) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    val shape = RoundedCornerShape(2.dp)
                    Box(Modifier.size(9.dp).then(if (kind == "need") Modifier.border(1.dp, colors.red, shape)
                        else Modifier.background(if (kind == "early") colors.orange else colors.red, shape)))
                    UsageCaption(kindLabel(kind), size = 11)
                }
            }
        }
    }
}

@Composable
internal fun SixPeriods(values: List<Int>, due: Boolean) {
    val labels = if (due) listOf(words("Ended", "已停"), words("3 days", "3天内"), words("7 days", "7天内"),
        words("30 days", "30天内"), words("Later", "更晚"), words("Unset", "没填"))
    else listOf(words("1 hr", "1小时内"), words("3 hrs", "3小时内"), YuyuStrings.t("Today"),
        words("Tomorrow", "明天"), words("In 2 days", "后天"), words("Later", "更晚"))
    val peak = maxOf(1, values.maxOrNull() ?: 0)
    val panel = Modifier.fillMaxWidth().padding(horizontal = 16.dp)
    val frame = if (due) panel.padding(vertical = 10.dp).background(usageColors.card, RoundedCornerShape(22.dp))
        else panel.background(usageColors.card, RoundedCornerShape(topStart = 21.dp, topEnd = 21.dp))
    Column(frame.padding(horizontal = 16.dp).padding(top = 15.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            UsageHeading(if (due) words("Subscription dates", "订阅日期") else words("When quota resets", "什么时候恢复"),
                Modifier.weight(1f))
            if (due) UsageCaption(words("Renewals and expiries", "续费和到期"), size = 12)
        }
        Row(Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
            values.forEachIndexed { i, count ->
                val color = when {
                    due && i == 0 -> usageColors.red
                    due && i == 5 -> usageColors.gray
                    else -> usageColors.ring.copy(.65f)
                }
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                    UsageValue(count.toString(), 15, color = if (due && i == 0) color else Palette.colors.ink)
                    Box(Modifier.height(46.dp), contentAlignment = Alignment.BottomCenter) {
                        Box(Modifier.width(24.dp).height(if (count == 0) 0.dp else maxOf(3.dp, (40f * count / peak).dp))
                            .background(color, RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp)))
                    }
                    UsageCaption(labels[i], Modifier.padding(top = 4.dp), 11)
                }
            }
        }
        if (!due) androidx.compose.material3.HorizontalDivider(thickness = .5.dp, color = Palette.colors.lineSubtle)
    }
}
