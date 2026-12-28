package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.coerceAtLeast
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuRaise
import com.anzhiyu.yuyucode.android.ui.common.yuyuRaised
import com.anzhiyu.yuyucode.android.ui.tasks.FLOW_PILL_HEIGHT
import com.anzhiyu.yuyucode.android.ui.tasks.FLOW_START_Y
import com.anzhiyu.yuyucode.android.ui.tasks.FlowGraphLayout
import com.anzhiyu.yuyucode.android.ui.tasks.FlowLayoutEdge
import com.anzhiyu.yuyucode.android.ui.tasks.FlowLayoutEnd
import com.anzhiyu.yuyucode.android.ui.tasks.FlowLayoutNode
import com.anzhiyu.yuyucode.android.ui.tasks.computeFlowGraphLayout
import com.anzhiyu.yuyucode.kit.model.StepLook
import com.anzhiyu.yuyucode.kit.model.TaskEnd
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskView
import java.util.Locale
import kotlin.math.abs

/** What a tap on a step of the chart does; [hint] says it to someone who cannot see the chart. */
internal class StepOpens(val hint: String, val act: () -> Unit)

/**
 * A workflow's steps as a chart on a dotted card, from the conversation that started it down to
 * where its result goes: who does each and how it stands, with the arrows between them, those back
 * dashed at the side with how often they may be taken. As high as it is, since the page scrolls;
 * one wider than the page moves sideways, and a pinch sizes it.
 */
@Composable
internal fun WorkflowChart(
    view: TaskView,
    rows: List<StepRow>,
    source: SourceState,
    nowMs: Double,
    opens: (StepRow) -> StepOpens?,
    openSource: (() -> Unit)?,
    modifier: Modifier = Modifier,
    /** The step what is open over the page's foot is about, shown above it. */
    answering: String? = null,
    covered: Dp = 0.dp,
) {
    val colors = Palette.colors
    val locale = workflowLocale
    val returns = source != SourceState.None
    val layout = remember(view.workflow, view.arrows, locale, returns) { computeFlowGraphLayout(view, locale, returns) }
    val shape = workflowCardShape(20.dp)
    val density = LocalDensity.current
    val sideways = rememberScrollState()
    var zoom by rememberSaveable(view.id) { mutableFloatStateOf(1f) }
    BoxWithConstraints(
        modifier.fillMaxWidth().clip(shape).dottedGround(18.dp, 1.9.dp, colors.card).border(0.5.dp, colors.line, shape)
            .pointerInput(Unit) {
                pinches(
                    by = { zoom = (zoom * it).coerceIn(0.45f, 1.5f) },
                    ended = { if (abs(zoom - 1f) < 0.08f) zoom = 1f },
                )
            },
    ) {
        // Everything on the chart grows with the text, so nothing leaves its place, or a little less
        // where that keeps all of it in view.
        val fit = maxWidth / layout.width.dp
        val grown = fit.coerceIn(0.8f, 1f) * density.fontScale.coerceIn(1f, 1.5f)
        val scale = (if (fit >= 1f && fit > grown * 0.85f) minOf(fit, grown) else grown) * zoom
        // The steps stand in the middle, as far as the arrows beside them leave room.
        val middle = layout.nodes.firstOrNull()?.let { it.x + it.width / 2 } ?: 0f
        val shift = minOf(
            (maxWidth - (layout.width * scale).dp).coerceAtLeast(0.dp), (maxWidth / 2 - (middle * scale).dp).coerceAtLeast(0.dp),
        )
        Box(Modifier.horizontalScroll(sideways).padding(start = shift)) {
            CompositionLocalProvider(LocalDensity provides Density(density.density * scale, fontScale = 1f)) {
                Chart(layout, view, rows, source, nowMs, opens, openSource)
            }
        }
        Reveal(layout.nodes.firstOrNull { it.stepId == answering }, scale, shift, covered, sideways)
    }
}

/** Brings a step above what is open over the page's foot, once for each step. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Reveal(node: FlowLayoutNode?, scale: Float, shift: Dp, covered: Dp, sideways: ScrollState) {
    val asks = remember { BringIntoViewRequester() }
    val density = LocalDensity.current
    Box(Modifier.bringIntoViewRequester(asks))
    LaunchedEffect(node?.stepId, covered > 0.dp) {
        if (node == null || covered <= 0.dp) return@LaunchedEffect
        with(density) {
            val top = (node.y * scale).dp.toPx() - 16.dp.toPx()
            val bottom = ((node.y + node.height) * scale).dp.toPx() + 16.dp.toPx() + covered.toPx()
            asks.bringIntoView(Rect(0f, top, 1f, bottom))
            val left = shift.toPx() + (node.x * scale).dp.toPx()
            val room = sideways.viewportSize
            if (left < sideways.value || left + (node.width * scale).dp.toPx() > sideways.value + room) {
                sideways.animateScrollTo((left - 16.dp.toPx()).toInt().coerceAtLeast(0))
            }
        }
    }
}

/** Two fingers size the chart; one alone is left to the page and the chart's own scrolling. */
private suspend fun PointerInputScope.pinches(by: (Float) -> Unit, ended: () -> Unit) = awaitEachGesture {
    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
    var pinched = false
    do {
        val event = awaitPointerEvent(PointerEventPass.Initial)
        if (event.changes.count { it.pressed } > 1) {
            pinched = true
            by(event.calculateZoom())
            event.changes.forEach { it.consume() }
        }
    } while (event.changes.any { it.pressed })
    if (pinched) ended()
}

/** The chart at its own size: arrows, their words, the steps and the two ends. */
@Composable
private fun Chart(
    layout: FlowGraphLayout,
    view: TaskView,
    rows: List<StepRow>,
    source: SourceState,
    nowMs: Double,
    opens: (StepRow) -> StepOpens?,
    openSource: (() -> Unit)?,
) {
    val returns = source != SourceState.None
    val first = layout.nodes.firstOrNull()
    val line = Palette.colors.faint.copy(alpha = 0.62f)
    Box(Modifier.size(layout.width.dp, layout.height.dp)) {
        Canvas(Modifier.fillMaxSize()) {
            if (returns && first != null) {
                val x = first.x + first.width / 2
                arrow(listOf(Offset(x, FLOW_START_Y + FLOW_PILL_HEIGHT / 2), Offset(x, first.y)), line)
            }
            for (edge in layout.edges) arrow(edge.points, line, back = edge.back)
        }
        for (edge in layout.edges) if (edge.back) BackWords(edge)
        // Ways that lead to the same step share its words.
        layout.edges.filter { !it.back && it.label.isNotEmpty() }.groupBy { it.labelPos }.forEach { (at, edges) ->
            WayWords(edges.map { it.label }.distinct().joinToString(" / "), at)
        }
        for (node in layout.nodes) {
            val row = rows.firstOrNull { it.id == node.stepId } ?: continue
            Node(row, nowMs, opens(row), Modifier.offset(node.x.dp, node.y.dp).size(node.width.dp, node.height.dp))
        }
        if (returns && first != null) {
            Centered(first.x + first.width / 2, FLOW_START_Y, 262f) {
                if (source == SourceState.Missing) Pill(YuyuStrings.t("No source recorded"), null, openSource) { SourceMark(source) }
                else Pill(source.name, YuyuStrings.t("starts it"), openSource) { SourceMark(source) }
            }
        }
        for (end in layout.ends) {
            if (!returns) Ring(end, reached = view.summary.end == end.end)
            else Centered(end.cx, end.cy, if (layout.ends.size > 1) 164f else 262f) { Goal(end.end, view, source, openSource) }
        }
    }
}

/** What has [Chart]'s place for it in its middle and is as wide as its words, up to [most]. */
@Composable
private fun Centered(x: Float, y: Float, most: Float, content: @Composable () -> Unit) {
    Box(
        Modifier.offset((x - most / 2).dp, (y - FLOW_PILL_HEIGHT / 2).dp).size(most.dp, FLOW_PILL_HEIGHT.dp),
        contentAlignment = Alignment.Center,
    ) { content() }
}

/** An arrow through [points], in dp, that turns in round corners; one back is dashed. */
private fun DrawScope.arrow(points: List<Offset>, color: Color, back: Boolean = false) {
    val turns = points.filterIndexed { index, point -> index == 0 || point != points[index - 1] }.map { it * density }
    if (turns.size < 2) return
    val way = (turns.last() - turns[turns.lastIndex - 1]).let { it / it.getDistance() }
    // The head stops just short of the card it points at.
    val tip = turns.last() - way * 1.dp.toPx()
    val path = Path().apply {
        moveTo(turns[0].x, turns[0].y)
        for (index in 1 until turns.lastIndex) {
            val at = turns[index]
            val into = at - turns[index - 1]
            val out = turns[index + 1] - at
            val round = minOf(10.dp.toPx(), into.getDistance() / 2, out.getDistance() / 2)
            val from = at - into / into.getDistance() * round
            val to = at + out / out.getDistance() * round
            lineTo(from.x, from.y)
            // Close to a quarter of a circle.
            val pull = 0.5523f
            cubicTo(
                from.x + (at.x - from.x) * pull, from.y + (at.y - from.y) * pull,
                to.x + (at.x - to.x) * pull, to.y + (at.y - to.y) * pull, to.x, to.y,
            )
        }
        lineTo(tip.x, tip.y)
    }
    val head = Path().apply {
        val behind = tip - way * 5.5.dp.toPx()
        val side = Offset(-way.y, way.x) * 4.5.dp.toPx()
        moveTo(behind.x + side.x, behind.y + side.y)
        lineTo(tip.x, tip.y)
        lineTo(behind.x - side.x, behind.y - side.y)
    }
    val stroke = Stroke(1.4.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
    if (back) {
        val dashes = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 5.dp.toPx()))
        drawPath(path, color, style = Stroke(stroke.width, cap = StrokeCap.Round, join = StrokeJoin.Round, pathEffect = dashes))
        drawPath(head, color, style = stroke)
    } else {
        // Drawn as one, the line and its head do not darken each other.
        path.addPath(head)
        drawPath(path, color, style = stroke)
    }
}

/** The words of an arrow back: its outcome and how often it may be taken, amber once that is used up. */
@Composable
private fun BackWords(edge: FlowLayoutEdge) {
    val colors = Palette.colors
    val used = edge.limit > 0 && edge.taken >= edge.limit
    val ink = if (used) colors.warning else colors.ink2
    val ground = if (used) colors.warningTint else colors.card
    val place = edge.labelRect()
    if (edge.onLane) {
        Box(
            Modifier.offset(place.left.dp, (edge.labelPos.y - 40).dp).size(place.width.dp, 80.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier.widthIn(min = place.width.dp).background(ground, RoundedCornerShape(7.dp)).padding(vertical = 3.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (edge.compactLabel.isNotBlank()) {
                    Text(
                        edge.compactLabel, style = cardText(12.0, 17.0), color = ink, textAlign = TextAlign.Center,
                        maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    if (edge.taken == 0) YuyuStrings.tf("up to %lld", edge.limit)
                    else YuyuStrings.tf("%lld of %lld used", edge.taken, edge.limit),
                    style = cardText(12.0, 17.0).tabular, color = ink, textAlign = TextAlign.Center, maxLines = 2,
                )
            }
        }
    } else if (edge.label.isNotBlank()) {
        Box(Modifier.offset(place.left.dp, place.top.dp).size(place.width.dp, place.height.dp), contentAlignment = Alignment.CenterStart) {
            Text(
                edge.label, Modifier.background(ground, RoundedCornerShape(5.dp)), style = cardText(12.0, 17.0).tabular,
                color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** The name of one of several ways on, over the step it leads to. */
@Composable
private fun WayWords(text: String, at: Offset) {
    val colors = Palette.colors
    Box(Modifier.offset((at.x - 70).dp, (at.y - 9.5f).dp).size(140.dp, 19.dp), contentAlignment = Alignment.Center) {
        Text(
            text,
            Modifier.heightIn(min = 19.dp).background(colors.card, CircleShape).border(0.5.dp, colors.line, CircleShape)
                .padding(horizontal = 7.dp, vertical = 1.5.dp),
            style = cardText(11.0, 16.0, FontWeight.Medium), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
}

/** A step: who does it and how it stands, in a blue frame while it is the one things are at. */
@Composable
private fun Node(row: StepRow, nowMs: Double, opens: StepOpens?, modifier: Modifier) {
    val colors = Palette.colors
    val radii = Palette.radii
    val radius = if (radii.hasCustomRadius) radii.card.dp else 15.dp
    val shape = RoundedCornerShape(radius)
    val ahead = row.look == StepLook.AHEAD
    val at = !ahead && row.look != StepLook.DONE
    Row(
        modifier
            .drawBehind {
                if (!at) return@drawBehind
                val out = 1.dp.toPx()
                drawRoundRect(
                    colors.control, Offset(-out, -out), Size(size.width + out * 2, size.height + out * 2),
                    CornerRadius(radius.toPx() + out), Stroke(2.dp.toPx()),
                )
            }
            .yuyuRaised(YuyuRaise.Card, shape, borderColor = if (at) Color.Transparent else colors.line)
            .then(
                if (opens != null) Modifier.clickable(onClickLabel = opens.hint, role = Role.Button, onClick = opens.act)
                else Modifier.semantics(mergeDescendants = true) {},
            )
            .padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        Box(Modifier.size(28.dp).background(colors.subtle, RoundedCornerShape(8.dp)), contentAlignment = Alignment.Center) {
            StepRowMark(row, 15.dp)
        }
        Column(Modifier.weight(1f)) {
            Text(
                String.format(Locale.ROOT, "%02d", row.number) + " " + row.name,
                style = cardText(15.0, 24.0, if (ahead) FontWeight.Medium else FontWeight.SemiBold).tabular,
                color = if (ahead) colors.ink3 else colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Text(
                row.under, style = cardText(13.0, 18.0).tabular, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            NodeTag(row, nowMs)
        }
    }
}

@Composable
private fun NodeTag(row: StepRow, nowMs: Double) {
    val colors = Palette.colors
    val (ink, ground) = when (row.look) {
        StepLook.DONE -> colors.success to colors.successTint
        StepLook.WAIT -> colors.att to colors.attTint
        StepLook.STUCK -> colors.danger to colors.dangerTint
        else -> colors.ink2 to colors.subtle
    }
    val ahead = row.look == StepLook.AHEAD
    val words = if (ahead) YuyuStrings.t("Not started (workflow)") else row.standing(nowMs)
    Row(
        Modifier.padding(top = 5.dp).height(22.dp).background(ground, RoundedCornerShape(7.dp)).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (row.look == StepLook.DONE) YuyuIconView(YuyuIcon.Check, size = 13.dp, tint = ink)
        if (row.look == StepLook.NOW) DotMatrix(size = 12.dp)
        if (words != null) {
            Text(
                words, style = cardText(12.0, 16.0, if (ahead) FontWeight.Normal else FontWeight.SemiBold).tabular,
                color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** An end of the chart: the conversation with what it does there, or how the workflow ends. */
@Composable
private fun Pill(name: String, does: String?, open: (() -> Unit)?, mark: @Composable () -> Unit) {
    val colors = Palette.colors
    val hint = YuyuStrings.t("Opens the conversation it started from")
    Row(
        Modifier.height(FLOW_PILL_HEIGHT.dp).yuyuRaised(YuyuRaise.Card, CircleShape, borderColor = colors.line)
            .then(
                if (open != null) Modifier.clickable(onClickLabel = hint, role = Role.Button, onClick = open)
                else Modifier.semantics(mergeDescendants = true) {},
            )
            .padding(start = 13.dp, end = 15.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        mark()
        Text(
            name, Modifier.weight(1f, fill = false), style = cardText(15.0, 20.0, FontWeight.Medium), color = colors.ink,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        if (does != null) Text(does, style = cardText(13.5, 18.0), color = colors.ink3, maxLines = 1)
    }
}

/** Where the result goes: back to the conversation, while there is one to take it. */
@Composable
private fun Goal(end: TaskEnd, view: TaskView, source: SourceState, open: (() -> Unit)?) {
    val tint = Palette.colors.ink2
    when {
        end != TaskEnd.DONE -> Pill(YuyuStrings.t("Ended early"), null, null) { YuyuIconView(YuyuIcon.Minus, size = 16.dp, tint = tint) }
        source.isLost -> Pill(YuyuStrings.t("All done"), null, null) { YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = tint) }
        else -> {
            val back = view.status == TaskStatus.DONE && source is SourceState.Here
            Pill(source.name, YuyuStrings.t(if (back) "got the result" else "gets the result"), open) { SourceMark(source) }
        }
    }
}

/** Where a workflow that came from no conversation ends: a ring with its word under it, filled once it got there. */
@Composable
private fun Ring(end: FlowLayoutEnd, reached: Boolean) {
    val colors = Palette.colors
    val done = end.end == TaskEnd.DONE
    Column(
        Modifier.offset((end.cx - 58).dp, (end.cy - end.radius).dp).size(116.dp, (end.radius * 2 + 24).dp)
            .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(5.dp), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size((end.radius * 2).dp).then(
                if (reached) Modifier.background(if (done) colors.ok else colors.ink3, CircleShape)
                else Modifier.yuyuRaised(YuyuRaise.Card, CircleShape, borderColor = colors.line),
            ),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                if (done) YuyuIcon.Check else YuyuIcon.Minus, size = 14.dp, tint = if (reached) colors.onFill else colors.ink3,
            )
        }
        Text(
            YuyuStrings.t(if (done) "All done" else "Ended early"), style = cardText(12.0, 16.0), color = colors.ink3, maxLines = 1,
        )
    }
}
