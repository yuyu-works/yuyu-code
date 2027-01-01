package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import com.anzhiyu.yuyucode.kit.model.DesktopMouseArea
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlin.math.abs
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
    const val TOOLBAR_MIN_LENGTH = 320f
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
    const val KEY_ROW_PADDING = 8f
    const val SIDE_SHORTCUT_WIDTH = 58f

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
    /** Saved for this orientation, independent of the current frame and overlays. */
    val showShortcuts: Boolean = false,
    val showMouseKeys: Boolean = true,
    /** Height of the wrapped reading in a landscape shortcut column, or zero when hidden. */
    val latencyHeight: Float = 0f,
)

/** Where everything that stays on screen goes, in dp from its top left corner. */
internal data class RemoteDesktopLayout(
    /** The toolbar is at the right instead of the bottom, as on a phone that lies on its side. */
    val sideways: Boolean,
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
    val shortcuts: Rect? = null,
    val latency: Rect? = null,
    val fixedToolbar: Boolean = false,
) {
    fun showsShortcuts(drawn: Rect): Boolean = shortcuts != null && (!sideways || !drawn.overlaps(shortcuts))

    fun fitsLatency(hit: Rect, drawn: Rect, mouseKeysShown: Boolean): Boolean =
        !hit.overlaps(drawn) && !hit.overlaps(toolbar) && shortcuts?.overlaps(hit) != true &&
            (!mouseKeysShown || MouseControls.none { targets[it]?.overlaps(hit) == true })

    /** Only the visible toolbar or keyboard row obscures the desktop under the mouse. */
    fun mouseArea(
        window: RemoteDesktopLayoutInput, toolbarVisible: Boolean, covered: Float, video: Rect,
        display: RemoteDesktopDisplay? = null, mac: Boolean = false,
    ): DesktopMouseArea {
        val right = if (toolbarVisible && sideways) clear.right else window.width - window.insetRight
        val bottom = window.height - max(covered, window.insetBottom)
        val bar = if (toolbarVisible && !sideways) DesktopMouseArea.Toolbar(toolbar.left, toolbar.right, toolbar.top) else null
        return DesktopMouseArea(
            video.left, video.top, video.width, video.height, clear.left, clear.top, right, bottom, display, mac, bar,
        )
    }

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

    /**
     * The mouse keys that are wholly on the picture at [drawn], which has to show through them. The
     * wheel is often half on a black bar, where it would become hard to see. On the [strip] the
     * toolbar's backing hides the picture.
     */
    fun floating(drawn: Rect): Set<RemoteDesktopControl> = MouseControls.filterTo(LinkedHashSet()) { control ->
        val key = targets[control]?.let { drawnMouseKey(control, it) }
        key != null && drawn.holds(key) && !strip.holds(key)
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
private const val WHEEL_FROM_EDGE = 32f

/** From the toolbar up to the center of the left and the right mouse key. */
private const val MOUSE_KEYS_ABOVE = 60f

/** Between the centers of the mouse keys beside the toolbar, and what they and the wheel take there. */
private const val MOUSE_KEY_STEP = 72f
private const val MOUSE_KEYS_WIDTH =
    MIDDLE_FROM_EDGE + 2f * MOUSE_KEY_STEP + RemoteDesktopMetrics.MOUSE_KEY_TARGET / 2f

/**
 * Places the picture, the toolbar, the mouse keys and the panel. The controls use the black bars
 * beside the picture and float over it only where the bars are too small. The picture makes room for
 * the toolbar by moving into the opposite bar. On a tablet or with shortcuts visible, the picture
 * can also move or get smaller to avoid the mouse keys.
 */
internal fun remoteDesktopLayout(input: RemoteDesktopLayoutInput, stripAvailable: Boolean = true): RemoteDesktopLayout {
    val sideways = input.width > input.height && !input.tablet
    val toolbar = if (sideways) sideToolbar(input) else bottomToolbar(input)
    val showStrip = input.showShortcuts && stripAvailable
    val clear = if (sideways) {
        Rect(input.insetLeft, input.insetTop, toolbar.left, input.height)
    } else {
        Rect(input.insetLeft, input.insetTop, input.width - input.insetRight, toolbar.top)
    }
    val beside = !sideways && fitBeside(input, toolbar)
    val fitted = outOfTheWay(input, clear, sideways, if (beside) toolbar.top else mouseKeysTop(toolbar))
    // Decide from the original black bar. Never shrink a picture just to make a strip appear.
    val sideTop = input.insetTop + 8f
    val sideBottom = input.height - input.insetBottom - 8f
    val rightEdge = input.width - input.insetRight - RemoteDesktopMetrics.TOOLBAR_MIN_WIDTH
    val bar = min(input.picture.left, rightEdge - input.picture.width)
    val sideStrip = showStrip && sideways && bar - clear.left >= 66f &&
        sideBottom - sideTop >= RemoteDesktopMetrics.MIN_TARGET
    // A wrapped reading can use the first slot on the left without moving the toolbar.
    val hasReading = sideStrip && input.latencyHeight > 0f
    val readingBottom = min(sideBottom, sideTop + max(RemoteDesktopMetrics.MIN_TARGET, input.latencyHeight))
    val belowReading = readingBottom + RemoteDesktopMetrics.KEY_GAP
    val aboveToolbar = belowReading <= toolbar.top

    val targets = LinkedHashMap<RemoteDesktopControl, Rect>()
    if (sideways) {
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

    val uprightStrip = showStrip && !input.tablet && !sideways &&
        toolbar.top - input.insetTop >= 62f && toolbar.width >= 64f
    val mouseKeys = when {
        sideStrip && input.showMouseKeys -> mouseKeysOppositeShortcuts(input, toolbar)
        sideways -> sideMouseKeys(input, toolbar)
        beside -> mouseKeysBeside(input, toolbar)
        else -> bottomMouseKeys(input, toolbar, fitted, uprightStrip)
    }
    // A small split-screen window has no room for them. The gestures on the picture still work.
    val screen = Rect(input.insetLeft, input.insetTop, input.width - input.insetRight, input.height)
    if (mouseKeys.values.all { screen.holds(it) } && !anyOverlap(mouseKeys.values + toolbar)) targets += mouseKeys

    val avoidMouse = input.showMouseKeys && RemoteDesktopControl.LEFT in targets
    val tabletStrip = showStrip && input.tablet && toolbar.left - input.insetLeft >= 64f
    val free = when {
        sideStrip -> clear.copy(
            left = clear.left + 66f,
            right = if (avoidMouse) mouseKeys.values.minOf { it.left } else clear.right,
        )
        uprightStrip -> clear.copy(bottom = toolbar.top - 54f)
        else -> clear
    }
    val picture = when {
        fitted.isEmpty -> fitted
        sideStrip -> fitWithin(fitted, free)
        uprightStrip || tabletStrip -> {
            val bottom = if (avoidMouse) min(free.bottom, mouseKeys.values.minOf { it.top }) else free.bottom
            fitWithin(fitted, free.copy(bottom = bottom))
        }
        else -> fitted
    }
    val columnLeft = picture.left - 4f - RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH
    val columnTop = if (hasReading && !aboveToolbar) belowReading else sideTop
    val latency = if (hasReading) {
        val width = RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH
        val left = if (aboveToolbar) (toolbar.left + input.width - input.insetRight - width) / 2f else columnLeft
        Rect(left, sideTop, left + width, readingBottom)
    } else null
    val shortcuts = when {
        sideStrip -> Rect(columnLeft, columnTop, picture.left - 4f, sideBottom)
            .takeIf { it.height >= RemoteDesktopMetrics.MIN_TARGET }
        tabletStrip -> Rect(input.insetLeft, toolbar.center.y - 22f, toolbar.left, toolbar.center.y + 22f)
        uprightStrip -> Rect(toolbar.left, toolbar.top - 54f, toolbar.right, toolbar.top - 10f)
        else -> null
    }

    return RemoteDesktopLayout(
        sideways = sideways,
        picture = picture,
        toolbar = toolbar,
        strip = if (sideways) {
            Rect(toolbar.left, if (toolbar.top > input.insetTop) toolbar.top else 0f, input.width, input.height)
        } else {
            Rect(0f, toolbar.top, input.width, input.height)
        },
        clear = free,
        shortcuts = shortcuts,
        latency = latency,
        fixedToolbar = input.showShortcuts,
        targets = targets,
        toolbarInset = if (sideways) input.insetRight else 0f,
        panel = panelBounds(input, toolbar, sideways),
    )
}

private fun fitWithin(picture: Rect, clear: Rect): Rect {
    if (clear.isEmpty) return picture
    val scale = min(1f, min(clear.height / picture.height, clear.width / picture.width))
    val size = picture.size * scale
    val x = (picture.center.x - size.width / 2f).coerceIn(clear.left, max(clear.left, clear.right - size.width))
    val y = (picture.center.y - size.height / 2f).coerceIn(clear.top, max(clear.top, clear.bottom - size.height))
    return Rect(Offset(x, y), size)
}

/** The shared column of notices, before the top inset and latency label are applied. */
internal fun bannerBounds(input: RemoteDesktopLayoutInput, layout: RemoteDesktopLayout, panelOpen: Boolean): Rect {
    val aside = panelOpen && (layout.sideways || input.tablet)
    // Without a side panel the existing 480 dp column includes its two 12 dp margins.
    val gutter = if (layout.sideways) input.width - layout.toolbar.left else 0f
    val left = if (aside) layout.clear.left else gutter
    val right = if (aside) layout.panel.left else input.width - gutter
    val room = (right - left).coerceAtLeast(0f)
    val width = min(if (aside) 480f else 456f, (room - 24f).coerceAtLeast(0f))
    val x = left + (room - width) / 2
    return Rect(x, layout.clear.top, x + width, layout.clear.bottom)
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

private fun originalToolbarHeight(input: RemoteDesktopLayoutInput) =
    max(RemoteDesktopMetrics.TOOLBAR_HEIGHT, 34f + 30f * input.fontScale)

private fun bottomToolbar(input: RemoteDesktopLayoutInput): Rect {
    val room = input.width - input.insetLeft - input.insetRight
    // On a small tablet it gives up some of its length to have the mouse keys beside it.
    val withMouseKeys = room - 2f * MOUSE_KEYS_WIDTH
    val width = when {
        !input.tablet -> room
        input.width > input.height && withMouseKeys >= RemoteDesktopMetrics.TOOLBAR_MIN_LENGTH ->
            min(withMouseKeys, RemoteDesktopMetrics.TOOLBAR_MAX_LENGTH)
        input.showShortcuts && room >= RemoteDesktopMetrics.TOOLBAR_MIN_LENGTH + 64f ->
            (room / 2f).coerceIn(RemoteDesktopMetrics.TOOLBAR_MIN_LENGTH, RemoteDesktopMetrics.TOOLBAR_MAX_LENGTH)
        else -> min(room, RemoteDesktopMetrics.TOOLBAR_MAX_LENGTH)
    }
    val reserveRight = input.width > input.height && withMouseKeys >= RemoteDesktopMetrics.TOOLBAR_MIN_LENGTH
    val left = input.insetLeft + if (input.showShortcuts && input.tablet && !reserveRight) {
        room - width
    } else (room - width) / 2f
    val height = if (input.showShortcuts) RemoteDesktopMetrics.TOOLBAR_HEIGHT else originalToolbarHeight(input)
    val bottom = input.height - input.insetBottom
    return Rect(left, bottom - height, left + width, bottom)
}

private fun sideToolbar(input: RemoteDesktopLayoutInput): Rect {
    val right = input.width - input.insetRight
    if (input.showShortcuts) {
        // Reserve one reading even when Controls, a missing frame or a narrow margin hides it.
        val slot = 8f + RemoteDesktopMetrics.MIN_TARGET + RemoteDesktopMetrics.KEY_GAP
        val room = input.height - input.insetTop - ToolbarControls.size * RemoteDesktopMetrics.MIN_TARGET
        val top = input.insetTop + slot.coerceAtMost(room.coerceAtLeast(0f))
        return Rect(right - RemoteDesktopMetrics.TOOLBAR_WIDTH, top, input.width, input.height)
    }
    // With shortcuts off the original toolbar still narrows to fit the picture.
    val width = (right - input.picture.right)
        .coerceIn(RemoteDesktopMetrics.TOOLBAR_MIN_WIDTH, RemoteDesktopMetrics.TOOLBAR_WIDTH)
    return Rect(right - width, input.insetTop, input.width, input.height)
}

/**
 * Moves the picture from under the toolbar, as far as the black bar on its other side allows. Where
 * that is not enough, a phone leaves it there, since it has no size to spare. A tablet makes it fit in
 * [clear], or a tap on the computer's Dock or taskbar would hit the toolbar. For the same reason it
 * moves the picture up to [keysTop], as far as there is room.
 */
private fun outOfTheWay(
    input: RemoteDesktopLayoutInput,
    clear: Rect,
    sideways: Boolean,
    keysTop: Float,
): Rect {
    val picture = input.picture
    val covered = if (sideways) picture.right - clear.right else picture.bottom - clear.bottom
    val room = max(0f, if (sideways) picture.left else picture.top)
    val step = covered.coerceIn(0f, room)
    if (sideways) return picture.translate(-step, 0f)
    if (!input.tablet) return picture.translate(0f, -step)
    val whole = if (covered > room) {
        val size = picture.size * min(clear.width / picture.width, clear.height / picture.height)
        // It fills one side of [clear], so rounding can leave less than no room and coerceIn would throw.
        Rect(
            Offset(
                max(clear.left, min((input.width - size.width) / 2f, clear.right - size.width)),
                max(clear.top, min((input.height - size.height) / 2f, clear.bottom - size.height)),
            ),
            size,
        )
    } else {
        picture.translate(0f, -step)
    }
    return whole.translate(0f, -max(0f, min(whole.bottom - keysTop, whole.top - clear.top)))
}

/** Where the left and the right mouse key begin when they are above the toolbar. */
private fun mouseKeysTop(toolbar: Rect): Float =
    toolbar.top - MOUSE_KEYS_ABOVE - RemoteDesktopMetrics.MOUSE_KEY_TARGET / 2f

/** Only a tablet on its side is wide enough for the mouse keys at the right of the toolbar. */
private fun fitBeside(input: RemoteDesktopLayoutInput, toolbar: Rect): Boolean =
    input.width > input.height &&
        input.width - input.insetRight - toolbar.right >= MOUSE_KEYS_WIDTH - ROUNDING

/** In one row with the toolbar they leave the Dock or the taskbar free, which is right above it. */
private fun mouseKeysBeside(input: RemoteDesktopLayoutInput, toolbar: Rect): Map<RemoteDesktopControl, Rect> {
    val edge = input.width - input.insetRight
    val middleX = edge - MIDDLE_FROM_EDGE
    val keyY = toolbar.center.y
    return mapOf(
        RemoteDesktopControl.LEFT to mouseKey(middleX - 2f * MOUSE_KEY_STEP, keyY),
        RemoteDesktopControl.RIGHT to mouseKey(middleX - MOUSE_KEY_STEP, keyY),
        RemoteDesktopControl.MIDDLE to mouseKey(middleX, keyY),
        RemoteDesktopControl.WHEEL to
            wheel(edge - WHEEL_FROM_EDGE, toolbar.bottom - RemoteDesktopMetrics.WHEEL_HEIGHT / 2f),
    )
}

private fun bottomMouseKeys(
    input: RemoteDesktopLayoutInput,
    toolbar: Rect,
    picture: Rect,
    shortcuts: Boolean,
): Map<RemoteDesktopControl, Rect> {
    val middleX = input.width / 2f
    // Keep the 52 dp shift relative to the original mouse position, including at larger text sizes.
    val originalY = toolbar.bottom - originalToolbarHeight(input) - MOUSE_KEYS_ABOVE
    val keyY = if (shortcuts) originalY - 52f else originalY
    val left = mouseKey(middleX - MOUSE_KEY_SPREAD, keyY)
    val right = mouseKey(middleX + MOUSE_KEY_SPREAD, keyY)
    val edge = input.width - input.insetRight
    val halfWheel = RemoteDesktopMetrics.WHEEL_HEIGHT / 2f
    val halfKey = RemoteDesktopMetrics.MOUSE_KEY_TARGET / 2f
    // The wheel and the middle key share a line below the picture, as far down as the rest allows.
    // Leave the wheel and middle button in place unless the new row or right button reaches them.
    var lowest = if (shortcuts) toolbar.top - 54f - halfWheel else originalY
    if (edge - MIDDLE_FROM_EDGE - halfKey < right.right) lowest = min(lowest, right.top - halfKey)
    val lineY = min(picture.bottom + 12f + halfWheel, lowest)
    return mapOf(
        RemoteDesktopControl.LEFT to left,
        RemoteDesktopControl.RIGHT to right,
        RemoteDesktopControl.MIDDLE to mouseKey(edge - MIDDLE_FROM_EDGE, lineY),
        RemoteDesktopControl.WHEEL to wheel(edge - WHEEL_FROM_EDGE, lineY),
    )
}

/** One column in the right bar, or two short rows above a tall navigation inset. */
private fun mouseKeysOppositeShortcuts(input: RemoteDesktopLayoutInput, toolbar: Rect): Map<RemoteDesktopControl, Rect> {
    val key = RemoteDesktopMetrics.MOUSE_KEY_TARGET
    val wheelHeight = RemoteDesktopMetrics.WHEEL_HEIGHT
    val height = input.height - input.insetTop - input.insetBottom
    val paired = height < wheelHeight + 3 * key
    val top = input.insetTop + (height - wheelHeight - (if (paired) key else 3 * key)) / 2f
    val x = toolbar.left - key / 2f
    val y = top + wheelHeight / 2f
    val last = top + wheelHeight + if (paired) key / 2f else 2.5f * key
    return mapOf(
        RemoteDesktopControl.WHEEL to wheel(x, y),
        RemoteDesktopControl.MIDDLE to if (paired) mouseKey(x - key, y) else mouseKey(x, top + wheelHeight + key / 2f),
        RemoteDesktopControl.LEFT to if (paired) mouseKey(x - key, last) else mouseKey(x, last - key),
        RemoteDesktopControl.RIGHT to mouseKey(x, last),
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

private fun panelBounds(input: RemoteDesktopLayoutInput, toolbar: Rect, sideways: Boolean): Rect {
    if (!sideways && !input.tablet) {
        val height = input.height * RemoteDesktopMetrics.PANEL_MAX_HEIGHT_FRACTION
        return Rect(0f, max(0f, toolbar.top - height), input.width, toolbar.top)
    }
    val right = if (sideways) toolbar.left else input.width
    val bottom = if (sideways) input.height else toolbar.top
    val width = if (input.tablet) RemoteDesktopMetrics.PANEL_WIDTH_TABLET else RemoteDesktopMetrics.PANEL_WIDTH
    return Rect(max(0f, right - width), 0f, right, bottom)
}

/**
 * The width of [count] cells in a row that scrolls sideways through [room], with [padding] at its
 * ends. Cells that do not all fit leave a good part of the last one showing, which says that there
 * is more. Their width is the closest to [base] that does so, within [change] of it.
 */
internal fun scrollingCellWidth(
    room: Float,
    count: Int,
    base: Float,
    gap: Float,
    padding: Float,
    change: IntRange,
): Float {
    if (padding * 2 + count * base + (count - 1) * gap <= room) return base
    return change.sortedBy { abs(it) }.map { base + it }.firstOrNull { width ->
        (room - padding) % (width + gap) / width in 0.3f..0.7f
    } ?: base
}

/** Widen the gaps inside the buttons just enough to reveal part of the next label. */
internal fun shortcutWidths(room: Float, natural: List<Float>): List<Float> {
    val padding = RemoteDesktopMetrics.KEY_ROW_PADDING
    val gap = RemoteDesktopMetrics.KEY_GAP
    if (natural.sum() + gap * (natural.size - 1) + 2 * padding <= room) return natural
    for (extra in 0..32) {
        var x = padding
        for (width in natural) {
            if ((room - x) / (width + extra) in 0.3f..0.7f) return natural.map { it + extra }
            x += width + extra + gap
            if (x >= room) break
        }
    }
    return natural
}

/** The width of each of [count] keys in the row above the keyboard, which has [room] to scroll in. */
internal fun keyWidth(room: Float, count: Int): Float = scrollingCellWidth(
    room = room,
    count = count,
    base = RemoteDesktopMetrics.KEY_WIDTH,
    gap = RemoteDesktopMetrics.KEY_GAP,
    padding = RemoteDesktopMetrics.KEY_ROW_PADDING,
    change = 0..10,
)

/** The width of each of [count] tiles in the panel. [fontScale] widens them for the longest word. */
internal fun panelTileWidth(panelWidth: Float, count: Int, fontScale: Float): Float = scrollingCellWidth(
    room = panelWidth,
    count = count,
    base = RemoteDesktopMetrics.PANEL_TILE + 16f * ((fontScale - 1f) / 0.3f).coerceIn(0f, 1f),
    gap = RemoteDesktopMetrics.PANEL_TILE_GAP,
    padding = RemoteDesktopMetrics.PANEL_PADDING,
    change = -4..30,
)

internal class DesktopKeyboardPlacement(val shift: Float, private val mouse: Boolean, private val usedMouse: Boolean) {
    fun applyBounds(
        view: TrackpadViewportState, touchArea: TrackpadViewportArea, edgeFollow: Boolean,
    ): TrackpadViewportState {
        if ((mouse && view.zoom > 1f) || view.area == touchArea) return view
        val touch = view.copy(area = touchArea).withRemoteCursor(view.cursorX, view.cursorY, edgeFollow)
        // Changing input devices must not pan the picture, even between two fingers' taps.
        // Retry as the user pans. A different geometry starts with the ordinary touch bounds.
        if (usedMouse && (touch.panX != view.panX || touch.panY != view.panY)) return view
        return touch
    }
}

private class MouseHandoff {
    var used = false
    var cursor = Offset.Unspecified
}

@Composable
internal fun rememberDesktopKeyboardShift(
    mouse: Boolean,
    view: TrackpadViewportState,
    fitted: Rect,
    container: Size,
    visibleTop: Float,
    visibleBottom: Float,
    margin: Float,
): DesktopKeyboardPlacement {
    val last = remember { floatArrayOf(0f) }
    val handoff = remember(view.zoom, container, fitted, visibleTop, visibleBottom, margin) { MouseHandoff() }
    val cursor = Offset(view.cursorX, view.cursorY)
    // The keyboard margin resumes on cursor movement, independently of the pan limits.
    val keepLift = mouse || (visibleBottom < container.height && handoff.cursor == cursor)
    val shift = when {
        visibleBottom >= container.height -> 0f
        // Panning changes the unshifted bottom every frame. Only sample it on takeover or resize.
        keepLift -> remember(handoff) {
            last[0].coerceIn(0f, max(0f, view.drawn(fitted).bottom - visibleBottom))
        }
        else -> keyboardShift(
            previous = last[0],
            picture = view.drawn(fitted),
            pointerY = fitted.top + fitted.height * view.desktopToViewportNormalized(view.cursorX, view.cursorY).second,
            visibleTop = visibleTop,
            visibleBottom = visibleBottom,
            margin = margin,
        )
    }
    SideEffect {
        last[0] = shift
        if (mouse) handoff.used = true
        handoff.cursor = if (keepLift) cursor else Offset.Unspecified
    }
    return DesktopKeyboardPlacement(shift, mouse, handoff.used)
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
