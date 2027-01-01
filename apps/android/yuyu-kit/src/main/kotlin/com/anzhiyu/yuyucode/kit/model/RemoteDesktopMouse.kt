package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Wheel
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** The fitted video and the unobscured part of the window, in local dp. */
data class DesktopMouseArea(
    val left: Float, val top: Float, val width: Float, val height: Float,
    val clearLeft: Float, val clearTop: Float, val clearRight: Float, val clearBottom: Float,
    val display: RemoteDesktopDisplay? = null,
    val mac: Boolean = false,
    val toolbar: Toolbar? = null,
) {
    data class Toolbar(val left: Float, val right: Float, val top: Float)

    internal fun bottomAt(x: Float): Float =
        if (toolbar != null && x in toolbar.left..<toolbar.right) min(clearBottom, toolbar.top) else clearBottom

    fun contains(x: Float, y: Float, view: TrackpadViewportState): Boolean {
        if (width <= 0 || height <= 0 || x !in clearLeft..<clearRight || y !in clearTop..<bottomAt(x)) return false
        val start = view.desktopToViewportNormalized(0f, 0f)
        val end = view.desktopToViewportNormalized(1f, 1f)
        return x >= left + width * start.first && x < left + width * end.first &&
            y >= top + height * start.second && y < top + height * end.second
    }

    // The keyboard both shifts the fitted picture and shortens the visible window.
    internal fun bounded(view: TrackpadViewportState): TrackpadViewportState {
        // Only hit testing and edge speed vary across the toolbar. A horizontal drag must
        // keep the same desktop row when it crosses from above the bar to either side.
        val bottom = toolbar?.top ?: clearBottom
        if (view.zoom <= 1f || width <= 0f || height <= 0f || bottom <= clearTop) return view
        val bounds = view.area.copy(
            left = (clearLeft - left) / width,
            right = (clearRight - left) / width,
            top = (clearTop - top) / height,
            bottom = (bottom - top) / height,
            exactVerticalBounds = true,
        )
        return if (bounds == view.area) view else view.copy(area = bounds).normalized()
    }

    fun aim(x: Float, y: Float, view: TrackpadViewportState): TrackpadViewportState {
        // Aim on the picture that was touched. Only a pan or a relayout may move its edges.
        val (cx, cy) = view.screenToDesktopNormalized(x, y, left, top, width, height)
        return view.withRemoteCursor(cx, cy, edgeFollow = false)
    }
}

/** Continuous axes are in system scroll units. The two factors convert them to dp. */
data class DesktopMouseWheel(
    val x: Float, val y: Float, val horizontalDp: Float, val verticalDp: Float, val continuous: Boolean,
)

fun desktopWheelUnitsPerDp(display: RemoteDesktopDisplay?, shownWidth: Float, mac: Boolean): Double {
    if (!(shownWidth >= 1f)) return 0.0
    val width = display?.let { it.width / it.scaleFactor }?.takeIf { it in 100.0..32_768.0 } ?: 1920.0
    return width / shownWidth * if (mac) 1.0 else 0.4
}

/** Absolute pointer input. Button snapshots include every pressed button, even on a drag. */
class RemoteDesktopMouse(
    private val onPointing: (Boolean) -> Unit = {},
    private val send: (RemoteDesktopInputEvent) -> Unit,
) {
    enum class Kind { ENTER, MOVE, BUTTON, SCROLL, EXIT }

    private var previous = 0
    private val held = mutableMapOf<RemoteDesktopMouseButton, Int?>()
    val pressing get() = held.isNotEmpty()
    var overPicture = false
        private set
    var pointing = false
        private set(value) {
            if (value != field) {
                field = value
                onPointing(value)
            }
        }
    var revision = 0L
        private set
    private var x = Float.NaN
    private var y = Float.NaN
    private var touchOwnsCursor = false
    /** Pointing paused only because a relayout moved the picture out from under the stationary mouse. */
    private var outsideByLayout = false
    private var restX = 0.0
    private var restY = 0.0
    private var lastModifiers = emptyList<RemoteDesktopModifier>()
    private class Press(
        val button: RemoteDesktopMouseButton, val time: Long, val x: Float, val y: Float, val count: Int,
        val doubleClickModifiers: List<RemoteDesktopModifier>?,
    ) {
        val legacy get() = doubleClickModifiers != null
        var lifted: Long? = null
    }
    private var press: Press? = null

    fun touch() {
        touchOwnsCursor = true
        outsideByLayout = false
        pointing = false
        pinch()
    }

    /** A pinch on an external pad changes zoom without giving the picture back to a finger. */
    fun pinch() {
        press = null
        clearWheel()
    }

    /** Something else came between two clicks. A button still down keeps its press. */
    fun endClicks() {
        if (press?.lifted != null) press = null
    }

    fun leave() {
        // Android may send hover exit immediately before each down in a double click.
        overPicture = false
        pointing = false
        outsideByLayout = false
        clearWheel()
    }

    /** Compose cancels a press on a tool switch, then may replay the old mouse position. */
    fun cancel() {
        leave()
        press = null
        for (button in held.keys.toList()) release(button)
        previous = 0
    }

    /** Invalidate gestures still waiting for a lift or a timeout on this screen. */
    fun interrupt() {
        revision++
        reset()
    }

    fun reset() {
        cancel()
        touchOwnsCursor = false
        x = Float.NaN
        y = Float.NaN
    }

    private fun release(button: RemoteDesktopMouseButton) {
        // A finger may have moved the pointer since this button went down.
        send(MouseButton(button, RemoteDesktopMouseAction.UP, clicks = held.remove(button)))
    }

    fun handle(
        kind: Kind, buttons: Int, atX: Float, atY: Float, time: Long,
        viewport: TrackpadViewportState, area: DesktopMouseArea,
        enabled: Boolean, takesClicks: Boolean,
        modifiers: List<RemoteDesktopModifier> = emptyList(), wheel: DesktopMouseWheel? = null,
        doubleClickModifiers: () -> List<RemoteDesktopModifier> = { modifiers },
        beforeTakeover: (() -> Unit)? = null, onWheel: () -> Unit = {},
    ): TrackpadViewportState {
        if (!enabled) {
            reset()
            return viewport
        }
        val left = RemoteDesktopMouseButton.LEFT
        val candidate = press
        if (candidate != null && candidate.legacy && candidate.button == left) {
            val drag = left in held && (kind == Kind.EXIT || hypot(atX - candidate.x, atY - candidate.y) > DRAG_SLOP_DP)
            if (drag || kind == Kind.SCROLL || buttons and (RIGHT or MIDDLE) != 0) press = null
        }
        if (kind == Kind.EXIT) {
            // A synthesized hover exit before a second click has no held buttons.
            if (pressing) cancel() else leave()
            return viewport
        }
        val added = buttons and previous.inv() and ALL
        // Android can synthesize a hover enter with the next down's button state.
        if (kind == Kind.BUTTON || kind == Kind.MOVE && pressing) previous = buttons
        for (button in RemoteDesktopMouseButton.entries) {
            if (button in held && buttons and bit(button) == 0) {
                release(button)
                press?.takeIf { it.button == button }?.let {
                    if (time - it.time !in 0..420L) {
                        press = null
                    } else if (!takesClicks && it.doubleClickModifiers != null && button == left && it.count % 2 == 0) {
                        // Older hosts need the explicit double click after both ordinary pairs.
                        press = null
                        if (kind == Kind.BUTTON && area.contains(atX, atY, viewport)) {
                            val at = area.aim(atX, atY, viewport)
                            send(MouseButton(left, RemoteDesktopMouseAction.DOUBLE_CLICK,
                                at.cursorX.toDouble(), at.cursorY.toDouble(), it.doubleClickModifiers))
                        }
                    } else {
                        it.lifted = time
                    }
                }
            }
        }
        if (!area.contains(atX, atY, viewport)) {
            if (outsideByLayout && atX == x && atY == y && !pressing && buttons and ALL == 0 &&
                (kind == Kind.SCROLL || kind == Kind.ENTER || kind == Kind.MOVE)
            ) {
                clearWheel()
            } else {
                leave()
            }
            return viewport
        }
        // Android can send a duplicate button snapshot, then a synthetic enter at the old position.
        if (kind == Kind.BUTTON && added == 0) return viewport
        overPicture = true
        if (!pointing && atX == x && atY == y) {
            if (kind == Kind.ENTER || kind == Kind.MOVE && (!pressing || added == 0)) return viewport
            // A wheel can follow a finger tap without moving the physical pointer.
            if (kind == Kind.SCROLL && touchOwnsCursor) {
                beforeTakeover?.invoke()
                if (wheel != null && scroll(wheel, area, viewport, modifiers)) onWheel()
                return viewport
            }
        }
        // Sending the pending tap can shift the picture to avoid the keyboard.
        val view = area.aim(atX, atY, viewport)
        if (!pointing) beforeTakeover?.invoke()
        x = atX
        y = atY
        touchOwnsCursor = false
        outsideByLayout = false
        pointing = true
        revision++
        val cx = view.cursorX.toDouble()
        val cy = view.cursorY.toDouble()
        if (press?.let { hypot(it.x - x, it.y - y) > 16f } == true) press = null
        if (kind == Kind.SCROLL && wheel != null) {
            press = null
            if (scroll(wheel, area, view, modifiers)) onWheel()
        } else if (kind != Kind.BUTTON) {
            send(MouseMove(cx, cy))
        }
        if (kind == Kind.BUTTON || (kind == Kind.MOVE && pressing)) {
            for (button in RemoteDesktopMouseButton.entries) {
                if (added and bit(button) == 0) continue
                clearWheel()
                val last = press?.takeIf { it.button == button && it.lifted?.let { up -> time - up in 0L..<350L } == true }
                val count = ((last?.count ?: 0) + 1).coerceAtMost(REMOTE_DESKTOP_MAX_CLICKS)
                val extra = if (!takesClicks && button == left) doubleClickModifiers() else null
                press = Press(button, time, x, y, count, extra)
                val clicks = count.takeIf { takesClicks }
                held[button] = clicks
                send(MouseButton(button, RemoteDesktopMouseAction.DOWN, cx, cy, modifiers, clicks))
            }
        }
        return view
    }

    /** Reproject the same window point without fabricating a new input or a button snapshot. */
    fun relayout(atX: Float, atY: Float, view: TrackpadViewportState, area: DesktopMouseArea): TrackpadViewportState {
        x = atX
        y = atY
        val tracked = pointing || outsideByLayout
        val visible = if (tracked) area.bounded(view) else view
        if (!area.contains(x, y, visible)) {
            leave()
            outsideByLayout = tracked
            return view
        }
        if (!pointing) {
            if (!outsideByLayout) return view
            outsideByLayout = false
            overPicture = true
            pointing = true
        }
        val aimed = area.aim(x, y, visible)
        if (aimed.cursorX != view.cursorX || aimed.cursorY != view.cursorY) {
            if (press?.legacy == true) press = null
            send(MouseMove(aimed.cursorX.toDouble(), aimed.cursorY.toDouble()))
        }
        return aimed
    }

    /** One animation frame, keeping the desktop point under the stationary mouse as the video pans. */
    fun step(view: TrackpadViewportState, area: DesktopMouseArea, seconds: Float): TrackpadViewportState {
        if (!pointing || view.zoom <= 1f || !area.contains(x, y, view)) return view
        val dt = seconds.coerceIn(0f, 0.05f)
        val dx = edge(x, area.clearLeft, area.clearRight) * dt
        val dy = edge(y, area.clearTop, area.bottomAt(x)) * dt
        if (dx == 0f && dy == 0f) return view
        val moved = area.bounded(view).applyDirectPan(-dx / area.width, -dy / area.height)
        if (moved.panX == view.panX && moved.panY == view.panY) return view
        // Edge panning moves the desktop even if the mouse stays still.
        if (press?.legacy == true) press = null
        val aimed = area.aim(x, y, moved)
        send(MouseMove(aimed.cursorX.toDouble(), aimed.cursorY.toDouble()))
        return aimed
    }

    private fun edge(at: Float, start: Float, end: Float): Float {
        val margin = min(24f, (end - start) / 2f)
        return (max(0f, margin - (end - at)) - max(0f, margin - (at - start))) * 30f
    }

    private fun clearWheel() {
        restX = 0.0
        restY = 0.0
    }

    private fun scroll(
        wheel: DesktopMouseWheel, area: DesktopMouseArea, view: TrackpadViewportState,
        modifiers: List<RemoteDesktopModifier>,
    ): Boolean {
        if (!wheel.x.isFinite() || !wheel.y.isFinite()) return false
        if (lastModifiers != modifiers) clearWheel()
        lastModifiers = modifiers
        val distance = area.mac || wheel.continuous
        val scale = desktopWheelUnitsPerDp(area.display, area.width * view.zoom, area.mac)
        restX += wheel.x * if (distance) wheel.horizontalDp * scale else 40.0
        restY += wheel.y * if (distance) wheel.verticalDp * scale else 40.0
        val dx = restX.toInt()
        val dy = restY.toInt()
        if (dx == 0 && dy == 0) return false
        restX -= dx
        restY -= dy
        // Wheel has no modifier field, including on older computers.
        for (key in modifiers) send(Key(key.code, RemoteDesktopKeyAction.DOWN))
        send(Wheel(dx.coerceIn(-10000, 10000).toDouble(), dy.coerceIn(-10000, 10000).toDouble(),
            view.cursorX.toDouble(), view.cursorY.toDouble()))
        for (key in modifiers.asReversed()) send(Key(key.code, RemoteDesktopKeyAction.UP))
        return true
    }

    private val RemoteDesktopModifier.code get() = when (this) {
        RemoteDesktopModifier.CTRL -> "ControlLeft"
        RemoteDesktopModifier.ALT -> "AltLeft"
        RemoteDesktopModifier.SHIFT -> "ShiftLeft"
        RemoteDesktopModifier.META -> "MetaLeft"
    }

    companion object {
        private const val DRAG_SLOP_DP = 4f
        const val LEFT = 1
        const val RIGHT = 2
        const val MIDDLE = 4
        private const val ALL = LEFT or RIGHT or MIDDLE
        private fun bit(button: RemoteDesktopMouseButton) = when (button) {
            RemoteDesktopMouseButton.LEFT -> LEFT
            RemoteDesktopMouseButton.RIGHT -> RIGHT
            RemoteDesktopMouseButton.MIDDLE -> MIDDLE
        }
    }
}
