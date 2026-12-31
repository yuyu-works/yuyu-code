package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.android.ui.main.ComputerScopeCapsule
import com.anzhiyu.yuyucode.kit.model.*
import kotlin.math.abs

internal fun words(en: String, zh: String) = if (YuyuStrings.isChinese()) zh else en

internal class UsageColors(val dark: Boolean) {
    val page = if (dark) Color(0xff0e0e10) else Color(0xfff6f6f7)
    val card = if (dark) Color(0xff212124) else Color.White
    val blue = if (dark) Color(0xff5b9aff) else Color(0xff0060e2)
    val gray = if (dark) Color(0xff4c4d53) else Color(0xffd5d7dc)
    val track = if (dark) Color.White.copy(alpha = .075f) else Color(0xff141a22).copy(alpha = .05f)
    val tabTrack = if (dark) Color.White.copy(alpha = .09f) else Color(0xff141a22).copy(alpha = .065f)
    val thumb = if (dark) Color(0xff4b4b50) else Color.White
    val tabThumb = if (dark) Color(0xff56565b) else Color.White
    val chart = listOf(Color(0xff5b7bfa), if (dark) Color(0xffd9805a) else Color(0xffe08a63),
        if (dark) Color(0xff12a594) else Color(0xff119fa0), if (dark) Color(0xffc48f2a) else Color(0xffe2a93b))
    val ring = if (dark) Color(0xff3986dc) else Color(0xff3079dc)
    val red = if (dark) Color(0xffe35c55) else Color(0xffe23f36)
    val orange = if (dark) Color(0xffd8a51b) else Color(0xffe99f00)
    val warn = if (dark) Color(0xffffbd42) else Color(0xffa96600)
}

private val usageDay = UsageColors(false)
private val night = UsageColors(true)
internal val usageColors: UsageColors @Composable get() = if (Palette.colors.isDark) night else usageDay

@Composable
internal fun UsageSurface(
    modifier: Modifier = Modifier, radius: Int = 22, padding: PaddingValues = PaddingValues(18.dp, 15.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = usageColors
    val shape = RoundedCornerShape(radius.dp)
    androidx.compose.material3.Surface(
        modifier = modifier, shape = shape, color = colors.card, contentColor = Palette.colors.ink,
        shadowElevation = if (colors.dark) 0.dp else 0.5.dp,
        border = if (colors.dark) null else BorderStroke(0.5.dp, Color.Black.copy(.055f)),
    ) { Column(Modifier.fillMaxWidth().padding(padding), content = content) }
}

private val springCurve = CubicBezierEasing(.25f, .9f, .3f, 1f)

// The same moving edges drive the tab slider, date selector and two-dimensional metric outline.
@Composable
internal fun Modifier.usageSelector(
    index: Int, count: Int, columns: Int, outline: Boolean, tabs: Boolean = false,
    gap: Int = 0, onSelect: (Int) -> Unit,
): Modifier {
    val rows = (count + columns - 1) / columns
    val context = LocalContext.current
    val motion = remember(context) { isSystemAnimationEnabled(context) }
    val haptics = rememberYuyuHaptics()
    val change by rememberUpdatedState(onSelect)
    val latest by rememberUpdatedState(index)
    var pressing by remember { mutableStateOf(false) }
    val transition = updateTransition(index.coerceAtLeast(0), label = "selection")
    @Composable
    fun edge(horizontal: Boolean, end: Boolean): State<Float> {
        fun coordinate(item: Int) = if (horizontal) item % columns else item / columns
        return transition.animateFloat(transitionSpec = {
            val leads = (coordinate(targetState) > coordinate(initialState)) == end
            tween(if (!motion) 0 else if (leads) 155 else 225, easing = springCurve)
        }, label = "edge") { coordinate(it).toFloat() + if (end) 1f else 0f }
    }
    val left = edge(true, false)
    val right = edge(true, true)
    val top = edge(false, false)
    val bottom = edge(false, true)
    val scale = animateFloatAsState(if (pressing && motion) .965f else 1f, tween(130), label = "press")
    val palette = usageColors
    val paint: androidx.compose.ui.graphics.drawscope.DrawScope.() -> Unit = {
        if (index >= 0) {
            val space = gap.dp.toPx()
            val w = (size.width + space) / columns
            val h = (size.height + space) / rows
            val box = Rect(left.value * w, top.value * h, right.value * w - space, bottom.value * h - space)
            val inset = if (outline) 1.dp.toPx() else 0f
            val width = (box.width * scale.value - 2 * inset).coerceAtLeast(0f)
            val height = (box.height * scale.value - 2 * inset).coerceAtLeast(0f)
            val offset = box.center - Offset(width / 2, height / 2)
            val radius = CornerRadius((if (outline) 17 else if (tabs) 11 else 9).dp.toPx())
            if (outline) drawRoundRect(palette.blue, offset, Size(width, height), radius, style = Stroke(2.dp.toPx()))
            else drawRoundRect(if (tabs) palette.tabThumb else palette.thumb, offset, Size(width, height), radius)
        }
    }
    return selectableGroup().pointerInput(columns, count, rows) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            pressing = true
            var drag = false
            try {
                while (true) {
                    val contact = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                    if (!contact.pressed || contact.isConsumed) break
                    val delta = contact.position - down.position
                    if (!drag && abs(delta.y) > 8.dp.toPx() && abs(delta.y) > abs(delta.x)) break
                    if (!drag && abs(delta.x) < 8.dp.toPx()) continue
                    drag = true
                    contact.consume()
                    val x = (contact.position.x * columns / size.width).toInt().coerceIn(0, columns - 1)
                    val y = (contact.position.y * rows / size.height).toInt().coerceIn(0, rows - 1)
                    val hit = (y * columns + x).coerceAtMost(count - 1)
                    if (hit != latest) {
                        haptics.segmentTick()
                        change(hit)
                    }
                }
            } finally { pressing = false }
        }
    }.then(if (outline) Modifier.drawWithContent { drawContent(); paint() } else Modifier.drawBehind(paint))
}

@Composable
internal fun UsageSegments(
    labels: List<String>, current: Int, modifier: Modifier = Modifier, tabs: Boolean = false,
    badge: Int = 0, compact: Boolean = false, onSelect: (Int) -> Unit,
) {
    val palette = usageColors
    val haptics = rememberYuyuHaptics()
    val size = if (tabs) 15.5f else if (compact) 12f else if (labels.size == 5) 12.5f else 14f
    val height = if (tabs) 42 else if (compact) 30 else 38
    BoxWithConstraints(modifier.clip(RoundedCornerShape(if (tabs) 13.dp else 11.dp))
        .background(if (tabs) palette.tabTrack else palette.track).padding(2.dp)) {
        val scale = LocalDensity.current.fontScale
        val columns = when {
            tabs && maxWidth.value < scale * (if (YuyuStrings.isChinese()) 192 else 282) -> 1
            labels.size >= 5 && scale > 1.3f -> (labels.size + 1) / 2
            else -> labels.size
        }
        Column(Modifier.fillMaxWidth().usageSelector(current, labels.size, columns, false, tabs, onSelect = onSelect)) {
            labels.indices.chunked(columns).forEach { group ->
                Row(Modifier.fillMaxWidth().heightIn(min = (height - 4).dp), verticalAlignment = Alignment.CenterVertically) {
                    group.forEach { i ->
                        val picked = current == i
                        Box(Modifier.weight(1f).selectable(selected = picked, role = Role.Tab) {
                            if (current != i) haptics.segmentTick()
                            onSelect(i)
                        }.heightIn(min = (height - 4).dp), contentAlignment = Alignment.Center) {
                            Text(labels[i], fontSize = size.sp, lineHeight = (size + 3).sp,
                                color = if (picked) Palette.colors.ink else Palette.colors.ink2,
                                fontWeight = if (picked) FontWeight.SemiBold else FontWeight.Medium)
                            if (badge > 0 && i == 1) Text(badge.toString(), color = Color.White,
                                modifier = Modifier.align(Alignment.TopEnd).background(palette.red, CircleShape)
                                    .padding(horizontal = 4.dp), fontSize = 10.sp, lineHeight = 14.sp)
                        }
                    }
                    if (group.size < columns) Spacer(Modifier.weight((columns - group.size).toFloat()))
                }
            }
        }
    }
}

@Composable
internal fun UsageRangeBar(range: UsageRange, choose: (UsageRange) -> Unit, calendar: () -> Unit) {
    val items = UsageRange.segments
    val index = items.indexOf(range)
    Row(Modifier.fillMaxWidth().background(usageColors.page).padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        UsageSegments(items.map(::usageRangeShortLabel), index, Modifier.weight(1f)) { choose(items[it]) }
        val shape = RoundedCornerShape(11.dp)
        Box(Modifier.size(38.dp).clip(shape).background(if (index < 0) usageColors.blue else usageColors.card)
            .border(.5.dp, Palette.colors.line, shape).clickable(onClick = calendar)
            .semantics { contentDescription = YuyuStrings.t("Custom") }, contentAlignment = Alignment.Center) {
            YuyuIconView(YuyuIcon.Calendar, size = 17.dp, tint = if (index < 0) Color.White else Palette.colors.ink2)
        }
    }
}

@Composable
internal fun UsageTitle(
    app: AppModel, navigate: (AppRoute) -> Unit, title: String, computer: String, locked: Boolean,
    subtitle: String, scrollTop: () -> Unit,
) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = Palette.colors.ink,
            modifier = Modifier.clickable(onClick = scrollTop), maxLines = 1)
        val label: @Composable () -> Unit = {
            val ink = Palette.colors.ink3
            val separate = largeUsageText || subtitle.length > 12
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(computer, Modifier.weight(1f, fill = false), fontSize = 12.sp, lineHeight = 16.sp,
                        color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (!locked) YuyuIconView(YuyuIcon.ChevronDown, size = 12.dp, tint = ink)
                    if (!separate && subtitle.isNotEmpty()) {
                        Text(" · $subtitle", fontSize = 12.sp, lineHeight = 16.sp, color = ink)
                    }
                }
                if (separate && subtitle.isNotEmpty()) {
                    Text(subtitle, fontSize = 12.sp, lineHeight = 16.sp, color = ink,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
        }
        if (locked) label() else ComputerScopeCapsule(app, navigate, label = label)
    }
}

@Composable
internal fun UsageButtons(
    quota: Boolean, balance: Boolean, hidden: Boolean, filtered: Boolean, toggle: () -> Unit,
    filter: () -> Unit, enabled: Boolean, busy: Boolean, refresh: () -> Unit,
) {
    Row(Modifier.yuyuGlass(CircleShape, shadowElevation = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (!quota || !balance) {
            val name = if (!quota) words("Filter", "筛选") else if (hidden) words("Show account names", "显示账号名")
                else words("Hide account names", "隐藏账号名")
            Box(Modifier.size(44.dp).clickable(onClick = if (quota) toggle else filter)
                .semantics { contentDescription = name }, contentAlignment = Alignment.Center) {
                YuyuIconView(if (!quota) YuyuIcon.Filter else if (hidden) YuyuIcon.EyeOff else YuyuIcon.Eye,
                    size = 19.dp, tint = if (!quota && filtered) usageColors.blue else Palette.colors.ink)
            }
        }
        Box(Modifier.size(44.dp).clickable(enabled = enabled, onClick = refresh)
            .semantics { contentDescription = YuyuStrings.t("Refresh") }, contentAlignment = Alignment.Center) {
            if (busy) DotMatrix(size = 15.dp, color = Palette.colors.ink3, animated = true)
            else YuyuIconView(YuyuIcon.Refresh, size = 19.dp, tint = Palette.colors.ink)
        }
    }
}