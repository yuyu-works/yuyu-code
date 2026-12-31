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
import androidx.compose.ui.geometry.*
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

@Immutable
internal class UsageColors(colors: YuyuColors) {
    val dark = colors.isDark
    val page = colors.app
    val card = if (dark) colors.card else colors.subtle
    val blue = colors.control
    val gray = colors.lineStrong
    val track = colors.hover
    val tabTrack = colors.selected
    val thumb = colors.raised
    val ring = colors.limitOk
    val red = colors.limitBad
    val orange = colors.limitWarn
    val warn = colors.warning
}

internal val usageColors: UsageColors
    @Composable get() {
        val colors = Palette.colors
        return remember(colors) { UsageColors(colors) }
    }

@Composable
internal fun UsageSurface(
    modifier: Modifier = Modifier, radius: Int = 20, padding: PaddingValues = PaddingValues(18.dp, 15.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    androidx.compose.material3.Surface(
        modifier = modifier, shape = RoundedCornerShape(radius.dp),
        color = usageColors.card, contentColor = Palette.colors.ink,
    ) { Column(Modifier.fillMaxWidth().padding(padding), content = content) }
}

private val springCurve = CubicBezierEasing(.25f, .9f, .3f, 1f)

@Composable
private fun Modifier.usageSelector(
    index: Int, count: Int, columns: Int, onSelect: (Int) -> Unit,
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
            val w = size.width / columns
            val h = size.height / rows
            val box = Rect(left.value * w, top.value * h, right.value * w, bottom.value * h)
            val width = box.width * scale.value
            val height = box.height * scale.value
            val offset = box.center - Offset(width / 2, height / 2)
            drawRoundRect(palette.thumb, offset, Size(width, height), CornerRadius(9.dp.toPx()))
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
    }.drawBehind(paint)
}

@Composable
internal fun UsageSegments(
    labels: List<String>, current: Int, modifier: Modifier = Modifier, onSelect: (Int) -> Unit,
) {
    val palette = usageColors
    val haptics = rememberYuyuHaptics()
    val size = 12.5f
    val height = 38
    BoxWithConstraints(modifier.clip(RoundedCornerShape(11.dp)).background(palette.track).padding(2.dp)) {
        val columns = if (LocalDensity.current.fontScale > 1.3f) (labels.size + 1) / 2 else labels.size
        Column(Modifier.fillMaxWidth().usageSelector(current, labels.size, columns, onSelect)) {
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
                        }
                    }
                    if (group.size < columns) Spacer(Modifier.weight((columns - group.size).toFloat()))
                }
            }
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
    hidden: Boolean, toggle: () -> Unit, enabled: Boolean, busy: Boolean, refresh: () -> Unit,
) {
    Row(Modifier.yuyuGlass(CircleShape, shadowElevation = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        val name = if (hidden) words("Show account names", "显示账号名") else words("Hide account names", "隐藏账号名")
        Box(Modifier.size(44.dp).clickable(onClick = toggle)
            .semantics { contentDescription = name }, contentAlignment = Alignment.Center) {
            YuyuIconView(if (hidden) YuyuIcon.EyeOff else YuyuIcon.Eye, size = 19.dp, tint = Palette.colors.ink)
        }
        Box(Modifier.size(44.dp).clickable(enabled = enabled, onClick = refresh)
            .semantics { contentDescription = YuyuStrings.t("Refresh") }, contentAlignment = Alignment.Center) {
            if (busy) DotMatrix(size = 15.dp, color = Palette.colors.ink3, animated = true)
            else YuyuIconView(YuyuIcon.Refresh, size = 19.dp, tint = Palette.colors.ink)
        }
    }
}
