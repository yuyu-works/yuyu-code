package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalWholeButtonLabels
import com.anzhiyu.yuyucode.android.ui.common.YuyuRaise
import com.anzhiyu.yuyucode.android.ui.common.answerPauseAlpha
import com.anzhiyu.yuyucode.android.ui.common.answersPaused
import com.anzhiyu.yuyucode.android.ui.common.rememberAskingPress
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.yuyuRaised

// What the cards of a workflow in its conversation, its page and its questions are made of.

/** Text so large that what shares a line goes on lines of its own. */
@Composable
internal fun largeText(): Boolean = LocalDensity.current.fontScale > 1.3f

/** A card's corners, which a theme may set. */
@Composable
internal fun workflowCardShape(radius: Dp): RoundedCornerShape {
    val radii = Palette.radii
    return RoundedCornerShape(if (radii.hasCustomRadius) radii.card.dp else radius)
}

/** Text of a workflow's card, by its size and line. */
@Composable
internal fun cardText(size: Double, line: Double, weight: FontWeight = FontWeight.Normal): TextStyle =
    YuyuType.body.copy(fontSize = size.sp, lineHeight = line.sp, fontWeight = weight)

private val Gray: ColorFilter = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) })

/** A mark without its colors, for what is not in front or has not begun. */
internal fun Modifier.grayed(alpha: Float): Modifier = drawWithContent {
    val paint = Paint()
    paint.colorFilter = Gray
    paint.alpha = alpha
    drawIntoCanvas { canvas ->
        canvas.saveLayer(size.toRect(), paint)
        drawContent()
        canvas.restore()
    }
}

/** The square a mark stands on: gray on a card, white on the gray page. */
@Composable
internal fun WorkflowTile(
    size: Dp,
    modifier: Modifier = Modifier,
    raised: Boolean = false,
    mark: @Composable () -> Unit,
) {
    val colors = Palette.colors
    val radii = Palette.radii
    val shape = RoundedCornerShape(if (radii.hasCustomRadius) radii.tile.dp else size * 0.28f)
    Box(
        modifier.size(size).background(if (raised) colors.card else colors.subtle, shape)
            .then(if (raised) Modifier.border(0.5.dp, colors.line, shape) else Modifier),
        contentAlignment = Alignment.Center,
    ) { mark() }
}

/** The dotted ground a workflow's steps are drawn on. */
@Composable
internal fun Modifier.dottedGround(step: Dp, dot: Dp, ground: Color): Modifier {
    val color = Palette.colors.lineStrong
    return background(ground).drawBehind {
        val gap = step.toPx()
        val (width, height) = size
        val dots = buildList {
            var y = gap / 2
            while (y < height) {
                var x = gap / 2
                while (x < width) {
                    add(Offset(x, y))
                    x += gap
                }
                y += gap
            }
        }
        drawPoints(dots, PointMode.Points, color, strokeWidth = dot.toPx(), cap = StrokeCap.Round)
    }
}

/**
 * A workflow's card in a conversation: what it is and where it stands, then what there is to do.
 * [end] draws the label at the end of the head, a shorter one when it is asked for that, and
 * [corner] a button in its place.
 */
@Composable
internal fun WorkflowCard(
    title: String,
    detail: String?,
    modifier: Modifier = Modifier,
    lines: Int = 1,
    mark: @Composable () -> Unit,
    end: (@Composable (short: Boolean) -> Unit)? = null,
    corner: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val colors = Palette.colors
    val large = largeText()
    val most = if (large) maxOf(3, lines) else lines
    val words: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                title, Modifier.semantics { heading() }, style = cardText(16.0, 20.0, FontWeight.SemiBold),
                color = colors.ink, maxLines = maxOf(2, most), overflow = TextOverflow.Ellipsis,
            )
            if (!detail.isNullOrBlank()) {
                Text(
                    detail, style = cardText(13.5, 18.0).tabular, color = colors.ink3,
                    maxLines = most, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
    Column(
        modifier.fillMaxWidth().yuyuRaised(YuyuRaise.Card, workflowCardShape(18.dp), borderColor = colors.line)
            .padding(start = 14.dp, end = 14.dp, top = 13.dp, bottom = 14.dp),
    ) {
        when {
            end == null || large -> {
                Row(
                    Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    WorkflowTile(32.dp) { mark() }
                    Box(Modifier.weight(1f)) { words() }
                    corner?.invoke()
                }
                if (end != null) Box(Modifier.padding(top = 8.dp)) { end(false) }
            }
            else -> CardHead(mark, words, end)
        }
        content()
    }
}

/** The label takes its short form when it would leave the words too little of the line. */
@Composable
private fun CardHead(mark: @Composable () -> Unit, words: @Composable () -> Unit, end: @Composable (Boolean) -> Unit) {
    Layout(
        content = {
            WorkflowTile(32.dp) { mark() }
            Box { words() }
            Box { end(false) }
            Box { end(true) }
        },
        modifier = Modifier.fillMaxWidth(),
    ) { (tile, text, full, short), constraints ->
        val gap = 10.dp.roundToPx()
        val square = tile.measure(Constraints())
        val room = constraints.maxWidth - square.width - gap * 2
        val least = room * 2 / 5
        val fits = room - full.maxIntrinsicWidth(Constraints.Infinity) >= least
        val label = (if (fits) full else short).measure(Constraints(maxWidth = (room - least).coerceAtLeast(0)))
        val said = text.measure(Constraints.fixedWidth((room - label.width).coerceAtLeast(0)))
        val height = maxOf(square.height, said.height, label.height)
        layout(constraints.maxWidth, height) {
            square.placeRelative(0, (height - square.height) / 2)
            said.placeRelative(square.width + gap, (height - said.height) / 2)
            label.placeRelative(constraints.maxWidth - label.width, (height - label.height) / 2)
        }
    }
}

/** The label at the end of a card's head: the step at work with its progress. */
@Composable
internal fun WorkflowPill(text: String, color: Color = Palette.colors.ink2, running: Boolean = false) {
    Row(
        Modifier.heightIn(min = 26.dp).background(Palette.colors.subtle, RoundedCornerShape(9.dp)).padding(horizontal = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (running) DotMatrix(size = 12.dp)
        Text(
            text, style = cardText(13.0, 18.0, FontWeight.Medium).tabular, color = color,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
}

/** What a workflow's card says under its head. */
@Composable
internal fun CardSentence(text: String, modifier: Modifier = Modifier, maxLines: Int = 6) {
    Text(
        text, modifier, style = cardText(15.5, 23.0), color = Palette.colors.ink,
        maxLines = maxLines, overflow = TextOverflow.Ellipsis,
    )
}

/** Small words in the middle under a card's buttons. */
@Composable
internal fun CardFinePrint(text: String, color: Color = Palette.colors.ink3) {
    Text(
        text, Modifier.fillMaxWidth().padding(top = 11.dp), style = cardText(13.0, 18.0), color = color,
        textAlign = TextAlign.Center,
    )
}

internal enum class WorkflowButtonLook { Plain, Main, Quiet, Danger }

/** A button of a workflow's card, page or question, lower than the app's full ones. */
@Composable
internal fun WorkflowButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    look: WorkflowButtonLook = WorkflowButtonLook.Plain,
    height: Dp = 38.dp,
    radius: Dp = 12.dp,
    enabled: Boolean = true,
    busy: Boolean = false,
) {
    val colors = Palette.colors
    val radii = Palette.radii
    val shape = RoundedCornerShape(if (radii.hasCustomRadius && radius == 12.dp) radii.control.dp else radius)
    val press = rememberAskingPress()
    val works = busy || press.shows
    val takes = enabled && !works && !answersPaused()
    val faded = if (enabled || works) answerPauseAlpha() else 0.45f
    val (fill, ink) = when (look) {
        WorkflowButtonLook.Plain -> colors.card to colors.ink
        WorkflowButtonLook.Main -> colors.primaryBg to colors.primaryInk
        WorkflowButtonLook.Quiet -> colors.subtle to colors.ink
        WorkflowButtonLook.Danger -> colors.dangerTint to colors.danger
    }
    val strong = look == WorkflowButtonLook.Main || look == WorkflowButtonLook.Danger
    val whole = LocalWholeButtonLabels.current
    Row(
        modifier.yuyuPressScale(pressedScale = 0.97f, enabled = takes).alpha(faded).heightIn(min = height)
            .then(
                if (look == WorkflowButtonLook.Plain) Modifier.yuyuRaised(YuyuRaise.Card, shape, borderColor = colors.line)
                else Modifier.background(fill, shape),
            )
            .clip(shape).clickable(enabled = takes, role = Role.Button) { press.run(onClick) }
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
    ) {
        if (works) DotMatrix(size = 14.dp, color = ink)
        Text(
            text, style = cardText(15.5, 20.0, if (strong) FontWeight.SemiBold else FontWeight.Medium), color = ink,
            textAlign = TextAlign.Center, maxLines = if (whole) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Words alone as a button; with [goes], the arrow of what opens a page. */
@Composable
internal fun WorkflowTextButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    quiet: Boolean = false,
    goes: Boolean = false,
    enabled: Boolean = true,
    busy: Boolean = false,
    height: Dp = 38.dp,
) {
    val colors = Palette.colors
    val ink = if (quiet) colors.ink2 else colors.primaryInk
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val takes = enabled && !busy && !answersPaused()
    Row(
        modifier.heightIn(min = height)
            .clickable(source, indication = null, enabled = takes, role = Role.Button, onClick = onClick)
            .alpha(if (!enabled && !busy) 0.45f else if (pressed) 0.55f else answerPauseAlpha()),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
    ) {
        if (busy) DotMatrix(Modifier.padding(end = 3.dp), size = 14.dp, color = ink)
        Text(text, Modifier.weight(1f, fill = false), style = cardText(15.5, 20.0, FontWeight.Medium), color = ink)
        if (goes) YuyuIconView(YuyuIcon.ChevronRight, size = 13.dp, tint = ink.copy(alpha = ink.alpha * 0.7f))
    }
}

/** The line under a card's text that ends it, with its buttons at both sides. */
@Composable
internal fun CardFooter(content: @Composable RowScope.() -> Unit) {
    Layout(
        content = {
            Row(
                Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp), content = content,
            )
        },
        modifier = Modifier.padding(top = 10.dp),
    ) { (row), constraints ->
        // The buttons are taller than their words, so the card's own padding under them is less.
        val placed = row.measure(constraints)
        layout(placed.width, placed.height - 8.dp.roundToPx()) { placed.placeRelative(0, 0) }
    }
}

/** A forward arrow between two steps: a short line with its head. */
@Composable
internal fun StepArrow(modifier: Modifier = Modifier) {
    val color = Palette.colors.faint
    Canvas(modifier.size(width = 18.dp, height = 12.dp)) {
        val y = size.height / 2
        val stroke = 1.dp.toPx()
        val tip = size.width - 0.5.dp.toPx()
        val wing = 4.dp.toPx()
        drawLine(color.copy(alpha = color.alpha * 0.5f), Offset(0f, y), Offset(tip, y), stroke)
        drawLine(color, Offset(tip - wing, y - wing), Offset(tip, y), stroke, StrokeCap.Round)
        drawLine(color, Offset(tip - wing, y + wing), Offset(tip, y), stroke, StrokeCap.Round)
    }
}
