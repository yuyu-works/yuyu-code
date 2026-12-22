package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import kotlin.math.abs

/** What the wheel scrolls for each use of the screen reader's action, about a third of a screen. */
private const val ACCESSIBLE_SCROLL = 240f

private val MouseKeyButtons = listOf(
    RemoteDesktopControl.LEFT to RemoteDesktopMouseButton.LEFT,
    RemoteDesktopControl.RIGHT to RemoteDesktopMouseButton.RIGHT,
    RemoteDesktopControl.MIDDLE to RemoteDesktopMouseButton.MIDDLE,
)

/**
 * The left, right and middle mouse buttons and the wheel, which act at the computer's pointer. A
 * button is down for as long as the finger is on its key, so another finger on the picture drags.
 * The picture shows through those that are [floating] over it.
 *
 * [onUp] says whether the finger was lifted, or taken away by the system. [onScroll] takes wheel
 * units, negative to scroll up.
 */
@Composable
internal fun RemoteDesktopMouseKeys(
    layout: RemoteDesktopLayout,
    floating: Set<RemoteDesktopControl>,
    onDown: (RemoteDesktopMouseButton) -> Unit,
    onUp: (RemoteDesktopMouseButton, lifted: Boolean) -> Unit,
    onScroll: (Float) -> Unit,
    onScrollStart: () -> Unit,
) {
    for ((control, button) in MouseKeyButtons) {
        val bounds = layout.targets[control] ?: continue
        MouseKey(
            button = button,
            bounds = bounds,
            floating = control in floating,
            onDown = { onDown(button) },
            onUp = { lifted -> onUp(button, lifted) },
        )
    }
    layout.targets[RemoteDesktopControl.WHEEL]?.let { bounds ->
        Wheel(
            bounds = bounds,
            floating = RemoteDesktopControl.WHEEL in floating,
            onScroll = onScroll,
            onScrollStart = onScrollStart,
        )
    }
}

@Composable
private fun MouseKey(
    button: RemoteDesktopMouseButton,
    bounds: Rect,
    floating: Boolean,
    onDown: () -> Unit,
    onUp: (Boolean) -> Unit,
) {
    var pressed by remember { mutableStateOf(false) }
    val currentDown by rememberUpdatedState(onDown)
    val currentUp by rememberUpdatedState(onUp)
    val name = when (button) {
        RemoteDesktopMouseButton.LEFT -> YuyuStrings.t("Left mouse button")
        RemoteDesktopMouseButton.RIGHT -> YuyuStrings.t("Right mouse button")
        RemoteDesktopMouseButton.MIDDLE -> YuyuStrings.t("Middle mouse button")
    }
    Canvas(
        modifier = Modifier
            .placeAt(bounds)
            .semantics {
                role = Role.Button
                contentDescription = name
                onClick {
                    currentDown()
                    currentUp(true)
                    true
                }
            }
            .pointerInput(button) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()
                    pressed = true
                    currentDown()
                    var lifted = false
                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            val change = event.changes.firstOrNull { it.id == down.id }
                            if (change == null || !change.pressed) {
                                // A touch the system takes over ends with changes consumed already.
                                lifted = change?.isConsumed == false
                                break
                            }
                            event.changes.forEach { it.consume() }
                        }
                    } finally {
                        pressed = false
                        currentUp(lifted)
                    }
                }
            }
            .alpha(keyAlpha(pressed, floating)),
    ) {
        val radius = RemoteDesktopMetrics.MOUSE_KEY.dp.toPx() / 2f
        drawCircle(keyFill(pressed, floating), radius)
        drawCircle(KeyEdge, radius - 0.5.dp.toPx(), style = Stroke(1.dp.toPx()))
        drawMouse(button)
    }
}

@Composable
private fun Wheel(
    bounds: Rect,
    floating: Boolean,
    onScroll: (Float) -> Unit,
    onScrollStart: () -> Unit,
) {
    // How far the finger has pushed the thumb below the middle, in dp.
    var pushed by remember { mutableFloatStateOf(0f) }
    var held by remember { mutableStateOf(false) }
    val currentScroll by rememberUpdatedState(onScroll)
    val currentStart by rememberUpdatedState(onScrollStart)
    val thumb by animateFloatAsState(
        targetValue = if (held) pushed else 0f,
        animationSpec = if (held) snap() else tween(200),
        label = "wheel thumb",
    )
    LaunchedEffect(held) {
        if (!held) return@LaunchedEffect
        var last = withFrameMillis { it }
        while (true) {
            val now = withFrameMillis { it }
            val units = wheelSpeed(pushed) * (now - last) / 1000f
            last = now
            if (units != 0f) currentScroll(units)
        }
    }
    val name = YuyuStrings.t("Scroll wheel")
    val up = YuyuStrings.t("Scroll up")
    val down = YuyuStrings.t("Scroll down")
    Canvas(
        modifier = Modifier
            .placeAt(bounds)
            .semantics {
                contentDescription = name
                customActions = listOf(
                    CustomAccessibilityAction(up) { currentScroll(-ACCESSIBLE_SCROLL); true },
                    CustomAccessibilityAction(down) { currentScroll(ACCESSIBLE_SCROLL); true },
                )
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    val first = awaitFirstDown(requireUnconsumed = false)
                    first.consume()
                    val middle = size.height / 2f
                    // Taking hold of the thumb does not move it. Touching the bar beside it does.
                    val onThumb = abs(first.position.y - middle) <=
                        RemoteDesktopMetrics.WHEEL_THUMB_HEIGHT.dp.toPx() / 2f
                    val from = if (onThumb) first.position.y else middle
                    fun push(y: Float) {
                        pushed = (y - from).toDp().value.coerceIn(-WHEEL_TRAVEL, WHEEL_TRAVEL)
                    }
                    push(first.position.y)
                    held = true
                    currentStart()
                    try {
                        while (true) {
                            val event = awaitPointerEvent()
                            event.changes.forEach { it.consume() }
                            val change = event.changes.firstOrNull { it.id == first.id }
                            if (change == null || !change.pressed) break
                            push(change.position.y)
                        }
                    } finally {
                        held = false
                    }
                }
            }
            .alpha(keyAlpha(held, floating)),
    ) {
        val bar = Size(RemoteDesktopMetrics.WHEEL_WIDTH.dp.toPx(), RemoteDesktopMetrics.WHEEL_HEIGHT.dp.toPx())
        val barAt = Offset(center.x - bar.width / 2f, center.y - bar.height / 2f)
        val barRadius = CornerRadius(bar.width / 2f)
        drawRoundRect(keyFill(pressed = false, floating), barAt, bar, barRadius)
        drawRoundRect(KeyEdge, barAt, bar, barRadius, style = Stroke(1.dp.toPx()))

        val thumbSize = Size(
            RemoteDesktopMetrics.WHEEL_THUMB_WIDTH.dp.toPx(),
            RemoteDesktopMetrics.WHEEL_THUMB_HEIGHT.dp.toPx(),
        )
        val thumbY = center.y + thumb.dp.toPx()
        drawRoundRect(
            color = if (held) Color.White else ThumbFill,
            topLeft = Offset(center.x - thumbSize.width / 2f, thumbY - thumbSize.height / 2f),
            size = thumbSize,
            cornerRadius = CornerRadius(thumbSize.width / 2f),
        )
        val stroke = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        for (direction in listOf(-1f, 1f)) {
            val tip = thumbY + direction * 9.dp.toPx()
            val foot = tip - direction * 4.dp.toPx()
            val chevron = Path().apply {
                moveTo(center.x - 4.5.dp.toPx(), foot)
                lineTo(center.x, tip)
                lineTo(center.x + 4.5.dp.toPx(), foot)
            }
            drawPath(chevron, DarkYuyuColors.switchOn, style = stroke)
        }
    }
}

private val KeyEdge = Color.White.copy(alpha = 0.22f)
private val ThumbFill = Color(0xFFD6D8DC)

/** Black lets the picture through. On the black bars beside it, it would not be seen. */
private fun keyFill(pressed: Boolean, floating: Boolean): Color = when {
    pressed -> DarkYuyuColors.switchOn.copy(alpha = 0.55f)
    floating -> Color.Black.copy(alpha = 0.4f)
    else -> Color.White.copy(alpha = 0.14f)
}

private fun keyAlpha(pressed: Boolean, floating: Boolean): Float = if (pressed || !floating) 1f else 0.75f

/** A mouse seen from above, with [button] filled in. */
private fun DrawScope.drawMouse(button: RemoteDesktopMouseButton) {
    val body = Size(18.dp.toPx(), 26.dp.toPx())
    val at = Offset(center.x - body.width / 2f, center.y - body.height / 2f)
    val outline = Path().apply {
        addRoundRect(RoundRect(Rect(at, body), CornerRadius(body.width / 2f)))
    }
    val split = at.y + body.height * 0.42f
    val line = Stroke(1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
    when (button) {
        RemoteDesktopMouseButton.LEFT -> clipPath(outline) {
            drawRect(DarkYuyuColors.control, at, Size(body.width / 2f, split - at.y))
        }
        RemoteDesktopMouseButton.RIGHT -> clipPath(outline) {
            drawRect(DarkYuyuColors.control, Offset(center.x, at.y), Size(body.width / 2f, split - at.y))
        }
        RemoteDesktopMouseButton.MIDDLE -> Unit
    }
    drawPath(outline, HudInk, style = line)
    if (button == RemoteDesktopMouseButton.MIDDLE) {
        val wheel = Size(6.dp.toPx(), 10.dp.toPx())
        drawRoundRect(
            color = DarkYuyuColors.control,
            topLeft = Offset(center.x - wheel.width / 2f, at.y + 4.dp.toPx()),
            size = wheel,
            cornerRadius = CornerRadius(wheel.width / 2f),
        )
    } else {
        drawLine(HudInk, Offset(at.x, split), Offset(at.x + body.width, split), line.width)
        drawLine(HudInk, Offset(center.x, at.y), Offset(center.x, split), line.width)
    }
}
