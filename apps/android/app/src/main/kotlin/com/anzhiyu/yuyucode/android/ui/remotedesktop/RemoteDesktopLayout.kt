package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlin.math.max
import kotlin.math.min

/** Something that stays on screen while a computer is open. */
internal enum class RemoteDesktopControl {
    ALL_WINDOWS,
    DESKTOP,
    KEYBOARD,
    CONTROLS,
    LEFT,
    RIGHT,
    MIDDLE,
    WHEEL,
}

/** Sizes in dp, shared by the layout, the parts it places and the test that checks them. */
internal object RemoteDesktopMetrics {
    const val MIN_TARGET = 48f

    const val TOOLBAR_HEIGHT = 64f
    const val TOOLBAR_WIDTH = 76f
    const val TOOLBAR_MIN_WIDTH = 64f
    const val TOOLBAR_MAX_LENGTH = 480f

    const val MOUSE_KEY = 52f
    const val MOUSE_KEY_TARGET = 64f
    const val WHEEL_WIDTH = 28f
    const val WHEEL_HEIGHT = 112f
    const val WHEEL_TARGET_WIDTH = 48f
    const val WHEEL_THUMB_WIDTH = 24f
    const val WHEEL_THUMB_HEIGHT = 32f

    const val PANEL_WIDTH = 330f
    const val PANEL_WIDTH_TABLET = 360f
    const val PANEL_MAX_HEIGHT_FRACTION = 0.45f
    const val PANEL_PADDING = 16f
    const val PANEL_GAP = 8f
    const val PANEL_TILE = 80f
    const val PANEL_TILE_GAP = 10f
    const val PANEL_ROW = 52f
    const val PANEL_BUTTON = 48f

    const val KEY_WIDTH = 48f
    const val KEY_HEIGHT = 44f
    const val KEY_GAP = 6f
    const val KEY_ROW_HEIGHT = 56f

    /** Larger text wraps instead of pushing its neighbors away. */
    const val MAX_FONT_SCALE = 1.3f
}

internal data class RemoteDesktopLayoutInput(
    val width: Float,
    val height: Float,
    /** The computer's picture in the middle of the whole screen. */
    val picture: Rect,
    val insetLeft: Float = 0f,
    val insetTop: Float = 0f,
    val insetRight: Float = 0f,
    val insetBottom: Float = 0f,
    val tablet: Boolean = false,
    val fontScale: Float = 1f,
)

/** Where everything that stays on screen goes, in dp from its top left corner. */
internal data class RemoteDesktopLayout(
    val landscape: Boolean,
    /** The whole picture, as it is while nobody has zoomed it. */
    val picture: Rect,
    val toolbar: Rect,
    /** The toolbar and what is left between it and the edges of the screen. */
    val strip: Rect,
    /** What neither the toolbar nor a cutout covers. */
    val clear: Rect,
    /** The whole area that reacts to a finger, not only the part that is drawn. */
    val targets: Map<RemoteDesktopControl, Rect>,
    /** What a cutout takes off the right of every toolbar button, whose icon and label avoid it. */
    val toolbarInset: Float,
    /** The largest the Controls panel gets. */
    val panel: Rect,
) {
    /** [clear] in the terms of a zoomed picture, which can bring each of its edges there. */
    val viewportArea: TrackpadViewportArea
        get() = if (picture.isEmpty) {
            TrackpadViewportArea()
        } else {
            TrackpadViewportArea(
                left = (clear.left - picture.left) / picture.width,
                top = (clear.top - picture.top) / picture.height,
                right = (clear.right - picture.left) / picture.width,
                bottom = (clear.bottom - picture.top) / picture.height,
            )
        }

    /** Whether the picture at [drawn] reaches under the toolbar, which then needs a backing. */
    fun toolbarCovers(drawn: Rect): Boolean = drawn.overlaps(strip.deflate(ROUNDING))

    /** The mouse keys over the picture at [drawn], which has to show through them. */
    fun floating(drawn: Rect): Set<RemoteDesktopControl> = MouseControls.filterTo(LinkedHashSet()) { control ->
        targets[control]?.let { drawn.overlaps(drawnMouseKey(control, it)) } == true
    }
}

/** Where the whole picture is with the current zoom, when unzoomed it is at [fitted]. */
internal fun TrackpadViewportState.drawn(fitted: Rect): Rect {
    val (left, top) = desktopToViewportNormalized(0f, 0f)
    val (right, bottom) = desktopToViewportNormalized(1f, 1f)
    return Rect(
        left = fitted.left + left * fitted.width,
        top = fitted.top + top * fitted.height,
        right = fitted.left + right * fitted.width,
        bottom = fitted.top + bottom * fitted.height,
    )
}

private val ToolbarControls = listOf(
    RemoteDesktopControl.ALL_WINDOWS,
    RemoteDesktopControl.DESKTOP,
    RemoteDesktopControl.KEYBOARD,
    RemoteDesktopControl.CONTROLS,
)

private val MouseControls = listOf(
    RemoteDesktopControl.LEFT,
    RemoteDesktopControl.RIGHT,
    RemoteDesktopControl.MIDDLE,
    RemoteDesktopControl.WHEEL,
)

/** Half the distance between the left and the right mouse key. */
private const val MOUSE_KEY_SPREAD = 48f
private const val MIDDLE_FROM_EDGE = 88f

/**
 * Places the picture, the toolbar, the mouse keys and the panel. The controls use the black bars
 * beside the picture and float over it only where the bars are too small. The picture makes room for
 * the toolbar alone, by moving into the opposite bar and on a tablet also by getting smaller.
 */
internal fun remoteDesktopLayout(input: RemoteDesktopLayoutInput): RemoteDesktopLayout {
    val landscape = input.width > input.height
    val toolbar = if (landscape) sideToolbar(input) else bottomToolbar(input)
    val clear = if (landscape) {
        Rect(input.insetLeft, input.insetTop, toolbar.left, input.height)
    } else {
        Rect(input.insetLeft, input.insetTop, input.width - input.insetRight, toolbar.top)
    }
    val picture = outOfTheWay(input, clear, landscape)
    val targets = LinkedHashMap<RemoteDesktopControl, Rect>()
    if (landscape) {
        // Turning the phone brings the rightmost item to the top.
        val cell = toolbar.height / ToolbarControls.size
        ToolbarControls.reversed().forEachIndexed { index, control ->
            targets[control] = Rect(Offset(toolbar.left, toolbar.top + cell * index), Size(toolbar.width, cell))
        }
    } else {
        val cell = toolbar.width / ToolbarControls.size
        ToolbarControls.forEachIndexed { index, control ->
            targets[control] = Rect(Offset(toolbar.left + cell * index, toolbar.top), Size(cell, toolbar.height))
        }
    }

    val mouseKeys = if (landscape) sideMouseKeys(input, toolbar) else bottomMouseKeys(input, toolbar, picture)
    // A small split-screen window has no room for them. The gestures on the picture still work.
    if (mouseKeys.values.all { clear.holds(it) } && !anyOverlap(mouseKeys.values.toList())) targets += mouseKeys

    return RemoteDesktopLayout(
        landscape = landscape,
        picture = picture,
        toolbar = toolbar,
        strip = if (landscape) {
            Rect(toolbar.left, 0f, input.width, input.height)
        } else {
            Rect(0f, toolbar.top, input.width, input.height)
        },
        clear = clear,
        targets = targets,
        toolbarInset = if (landscape) input.insetRight else 0f,
        panel = panelBounds(input, toolbar, landscape),
    )
}

/** The part of a mouse key's [target] that is drawn. */
internal fun drawnMouseKey(control: RemoteDesktopControl, target: Rect): Rect {
    val size = if (control == RemoteDesktopControl.WHEEL) {
        Size(RemoteDesktopMetrics.WHEEL_WIDTH, RemoteDesktopMetrics.WHEEL_HEIGHT)
    } else {
        Size(RemoteDesktopMetrics.MOUSE_KEY, RemoteDesktopMetrics.MOUSE_KEY)
    }
    return centered(target.center, size)
}

private fun bottomToolbar(input: RemoteDesktopLayoutInput): Rect {
    val room = input.width - input.insetLeft - input.insetRight
    val width = if (input.tablet) min(room, RemoteDesktopMetrics.TOOLBAR_MAX_LENGTH) else room
    val left = input.insetLeft + (room - width) / 2f
    // Icon, gap and two lines of label.
    val height = max(RemoteDesktopMetrics.TOOLBAR_HEIGHT, 34f + 30f * input.fontScale)
    val bottom = input.height - input.insetBottom
    return Rect(left, bottom - height, left + width, bottom)
}

private fun sideToolbar(input: RemoteDesktopLayoutInput): Rect {
    val room = input.height - input.insetTop
    val height = if (input.tablet) min(room, RemoteDesktopMetrics.TOOLBAR_MAX_LENGTH) else room
    val top = input.insetTop + (room - height) / 2f
    // A narrow black bar narrows the strip first, before it goes over the picture.
    val right = input.width - input.insetRight
    val width = (right - input.picture.right)
        .coerceIn(RemoteDesktopMetrics.TOOLBAR_MIN_WIDTH, RemoteDesktopMetrics.TOOLBAR_WIDTH)
    return Rect(right - width, top, input.width, top + height)
}

/**
 * Moves the picture from under the toolbar, as far as the black bar on its other side allows. Where
 * that is not enough, a phone leaves it there, since it has no size to spare. A tablet makes it fit in
 * [clear], or a tap on the computer's Dock or taskbar would hit the toolbar.
 */
private fun outOfTheWay(input: RemoteDesktopLayoutInput, clear: Rect, landscape: Boolean): Rect {
    val picture = input.picture
    val covered = if (landscape) picture.right - clear.right else picture.bottom - clear.bottom
    val room = max(0f, if (landscape) picture.left else picture.top)
    if (input.tablet && covered > room) {
        val size = picture.size * min(clear.width / picture.width, clear.height / picture.height)
        return Rect(
            Offset(
                max(clear.left, min((input.width - size.width) / 2f, clear.right - size.width)),
                max(clear.top, min((input.height - size.height) / 2f, clear.bottom - size.height)),
            ),
            size,
        )
    }
    val step = covered.coerceIn(0f, room)
    return if (landscape) picture.translate(-step, 0f) else picture.translate(0f, -step)
}

private fun bottomMouseKeys(
    input: RemoteDesktopLayoutInput,
    toolbar: Rect,
    picture: Rect,
): Map<RemoteDesktopControl, Rect> {
    val middleX = input.width / 2f
    val keyY = toolbar.top - 60f
    val left = mouseKey(middleX - MOUSE_KEY_SPREAD, keyY)
    val right = mouseKey(middleX + MOUSE_KEY_SPREAD, keyY)
    val edge = input.width - input.insetRight
    val halfWheel = RemoteDesktopMetrics.WHEEL_HEIGHT / 2f
    val halfKey = RemoteDesktopMetrics.MOUSE_KEY_TARGET / 2f
    // The wheel and the middle key share a line below the picture, as far down as the rest allows.
    var lowest = toolbar.top - 8f - halfWheel
    if (edge - MIDDLE_FROM_EDGE - halfKey < right.right) lowest = min(lowest, right.top - halfKey)
    val lineY = min(picture.bottom + 12f + halfWheel, lowest)
    return mapOf(
        RemoteDesktopControl.LEFT to left,
        RemoteDesktopControl.RIGHT to right,
        RemoteDesktopControl.MIDDLE to mouseKey(edge - MIDDLE_FROM_EDGE, lineY),
        RemoteDesktopControl.WHEEL to wheel(edge - 32f, lineY),
    )
}

private fun sideMouseKeys(input: RemoteDesktopLayoutInput, toolbar: Rect): Map<RemoteDesktopControl, Rect> {
    val halfWheel = RemoteDesktopMetrics.WHEEL_HEIGHT / 2f
    val halfKey = RemoteDesktopMetrics.MOUSE_KEY_TARGET / 2f
    // The middle of the picture, or as close to it as a narrow window lets both keys be.
    val middleX = min(input.width / 2f, toolbar.left - MOUSE_KEY_SPREAD - halfKey)
    val keyY = input.height - max(64f, input.insetBottom + halfKey)
    val left = mouseKey(middleX - MOUSE_KEY_SPREAD, keyY)
    val right = mouseKey(middleX + MOUSE_KEY_SPREAD, keyY)
    var lineY = input.height / 2f
    if (toolbar.left - MIDDLE_FROM_EDGE - halfKey < right.right) lineY = min(lineY, right.top - halfWheel)
    return mapOf(
        RemoteDesktopControl.LEFT to left,
        RemoteDesktopControl.RIGHT to right,
        RemoteDesktopControl.MIDDLE to mouseKey(toolbar.left - MIDDLE_FROM_EDGE, lineY),
        RemoteDesktopControl.WHEEL to wheel(toolbar.left - RemoteDesktopMetrics.WHEEL_TARGET_WIDTH / 2f, lineY),
    )
}

private fun panelBounds(input: RemoteDesktopLayoutInput, toolbar: Rect, landscape: Boolean): Rect {
    if (!landscape && !input.tablet) {
        val height = input.height * RemoteDesktopMetrics.PANEL_MAX_HEIGHT_FRACTION
        return Rect(0f, max(0f, toolbar.top - height), input.width, toolbar.top)
    }
    val right = if (landscape) toolbar.left else input.width
    val bottom = if (landscape) input.height else toolbar.top
    val width = if (input.tablet) RemoteDesktopMetrics.PANEL_WIDTH_TABLET else RemoteDesktopMetrics.PANEL_WIDTH
    return Rect(max(0f, right - width), 0f, right, bottom)
}

/**
 * How far the picture moves up, in the unit of its bounds, so that the keyboard does not cover the
 * pointer. A picture that fits above the keyboard sits right on it. A taller one moves only as far
 * as the pointer needs, starting from [previous], so that it does not move with every small motion.
 */
internal fun keyboardShift(
    previous: Float,
    picture: Rect,
    pointerY: Float,
    visibleTop: Float,
    visibleBottom: Float,
    margin: Float,
): Float {
    if (picture.isEmpty || picture.bottom <= visibleBottom) return 0f
    val toBottom = picture.bottom - visibleBottom
    val toTop = max(0f, picture.top - visibleTop)
    if (toTop >= toBottom) return toBottom
    val room = min(margin, (visibleBottom - visibleTop) / 2f)
    var shift = previous.coerceIn(toTop, toBottom)
    shift = max(shift, pointerY - (visibleBottom - room))
    shift = min(shift, pointerY - (visibleTop + room))
    return shift.coerceIn(toTop, toBottom)
}

private fun mouseKey(x: Float, y: Float): Rect =
    centered(Offset(x, y), Size(RemoteDesktopMetrics.MOUSE_KEY_TARGET, RemoteDesktopMetrics.MOUSE_KEY_TARGET))

private fun wheel(x: Float, y: Float): Rect =
    centered(Offset(x, y), Size(RemoteDesktopMetrics.WHEEL_TARGET_WIDTH, RemoteDesktopMetrics.WHEEL_HEIGHT))

private fun centered(center: Offset, size: Size): Rect =
    Rect(Offset(center.x - size.width / 2f, center.y - size.height / 2f), size)

/** Neighbors share an edge, and that is no overlap even when their sums round differently. */
private const val ROUNDING = 0.01f

private fun Rect.holds(other: Rect): Boolean =
    other.left >= left - ROUNDING && other.top >= top - ROUNDING &&
        other.right <= right + ROUNDING && other.bottom <= bottom + ROUNDING

private fun anyOverlap(rects: List<Rect>): Boolean = rects.indices.any { i ->
    (i + 1 until rects.size).any { rects[i].deflate(ROUNDING).overlaps(rects[it]) }
}
