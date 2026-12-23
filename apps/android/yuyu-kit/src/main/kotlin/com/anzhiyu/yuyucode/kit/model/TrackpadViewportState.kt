package com.anzhiyu.yuyucode.kit.model

import kotlin.math.hypot
import kotlin.math.max

/** Sticky toggle mode for on-screen modifier keys. */
enum class StickyModifierMode {
    OFF,
    ONE_SHOT,
    LOCKED,
}

/**
 * Immutable state machine for sticky modifier keys (`Meta`, `Ctrl`, `Alt`, `Shift`).
 *
 * - Single tap on `OFF` arms the modifier in `ONE_SHOT` mode (auto-cleared after the next click/key).
 * - Double tap (or second tap within [DEFAULT_DOUBLE_TAP_WINDOW_MS]) promotes it to `LOCKED`.
 * - Single tap on an active (`ONE_SHOT` or `LOCKED`) modifier turns it `OFF`.
 */
data class StickyModifierState(
    val modes: Map<RemoteDesktopModifier, StickyModifierMode> = emptyMap(),
) {
    fun modeOf(modifier: RemoteDesktopModifier): StickyModifierMode =
        modes[modifier] ?: StickyModifierMode.OFF

    fun isActive(modifier: RemoteDesktopModifier): Boolean =
        modeOf(modifier) != StickyModifierMode.OFF

    fun isLocked(modifier: RemoteDesktopModifier): Boolean =
        modeOf(modifier) == StickyModifierMode.LOCKED

    /** Returns active modifiers in stable wire order. */
    fun activeModifiers(): List<RemoteDesktopModifier> =
        RemoteDesktopModifier.entries.filter { isActive(it) }

    /** Applies a single tap or explicit double tap to [modifier]. */
    fun onTap(
        modifier: RemoteDesktopModifier,
        isDoubleTap: Boolean = false,
    ): StickyModifierState {
        val current = modeOf(modifier)
        val next = if (isDoubleTap) {
            when (current) {
                StickyModifierMode.LOCKED -> StickyModifierMode.OFF
                StickyModifierMode.OFF, StickyModifierMode.ONE_SHOT -> StickyModifierMode.LOCKED
            }
        } else {
            when (current) {
                StickyModifierMode.OFF -> StickyModifierMode.ONE_SHOT
                StickyModifierMode.ONE_SHOT, StickyModifierMode.LOCKED -> StickyModifierMode.OFF
            }
        }
        return withMode(modifier, next)
    }

    /**
     * Timestamp-aware tap handler for touch buttons that fire on every tap.
     *
     * A second tap on a `ONE_SHOT` modifier within [doubleTapWindowMs] promotes it to `LOCKED`
     * instead of turning it off. Returns the updated state and whether the tap locked the key.
     */
    fun onTimedTap(
        modifier: RemoteDesktopModifier,
        nowMs: Long,
        previousTapMs: Long?,
        doubleTapWindowMs: Long = DEFAULT_DOUBLE_TAP_WINDOW_MS,
    ): Pair<StickyModifierState, Boolean> {
        val current = modeOf(modifier)
        val withinWindow = previousTapMs != null && (nowMs - previousTapMs) in 0L..doubleTapWindowMs
        return if (current == StickyModifierMode.ONE_SHOT && withinWindow) {
            withMode(modifier, StickyModifierMode.LOCKED) to true
        } else {
            onTap(modifier, isDoubleTap = false) to false
        }
    }

    /** Clears all `ONE_SHOT` modifiers after dispatching an input event while keeping `LOCKED` ones. */
    fun consumeOneShot(): StickyModifierState {
        if (modes.values.none { it == StickyModifierMode.ONE_SHOT }) return this
        val remaining = modes.filterValues { it == StickyModifierMode.LOCKED }
        return StickyModifierState(remaining)
    }

    /** Resets all modifiers to `OFF`. */
    fun clearAll(): StickyModifierState = StickyModifierState()

    private fun withMode(
        modifier: RemoteDesktopModifier,
        mode: StickyModifierMode,
    ): StickyModifierState {
        val next = LinkedHashMap(modes)
        if (mode == StickyModifierMode.OFF) {
            next.remove(modifier)
        } else {
            next[modifier] = mode
        }
        return StickyModifierState(next)
    }

    companion object {
        const val DEFAULT_DOUBLE_TAP_WINDOW_MS: Long = 350L
    }
}

/** Result of applying a single trackpad drag delta. */
data class TrackpadMoveResult(
    val state: TrackpadViewportState,
    /** Accelerated relative delta in remote desktop logical points for `mouseMoveRel`. */
    val remoteDx: Double,
    val remoteDy: Double,
)

/**
 * The part of the screen that nothing covers, measured by the picture as it fits the screen: 0 to 1
 * is the picture itself, and what is less or more lies beside it.
 */
data class TrackpadViewportArea(
    val left: Float = 0f,
    val top: Float = 0f,
    val right: Float = 1f,
    val bottom: Float = 1f,
)

/**
 * Pure Kotlin viewport and cursor math model for mobile remote desktop interaction.
 *
 * Manages:
 * - Normalized `[0f, 1f]` cursor coordinates with nonlinear trackpad acceleration.
 * - Pinch zoom in `[1.0f, 4.0f]` with anchored focal-point scaling and strict pan clamping.
 * - Automatic edge-follow panning when the trackpad cursor approaches an edge of the clear area.
 * - Screen-to-desktop and desktop-to-screen normalized coordinate transforms.
 *
 * Positions on screen are measured by the picture as it fits the screen, which is 0 to 1. A zoomed
 * picture reaches beyond that.
 */
data class TrackpadViewportState(
    val cursorX: Float = 0.5f,
    val cursorY: Float = 0.5f,
    val zoom: Float = MIN_ZOOM,
    /** Normalized desktop X coordinate in the middle of where the picture fits the screen. */
    val panX: Float = 0.5f,
    /** Normalized desktop Y coordinate in the middle of where the picture fits the screen. */
    val panY: Float = 0.5f,
    /** Where every edge of a zoomed picture can be brought to, and where the cursor is kept. */
    val area: TrackpadViewportArea = TrackpadViewportArea(),
) {
    /** Clamps zoom, cursor, and viewport pan bounds into valid invariants. */
    fun normalized(): TrackpadViewportState {
        val z = sanitize(zoom, MIN_ZOOM).coerceIn(MIN_ZOOM, MAX_ZOOM)
        val cx = sanitize(cursorX, 0.5f).coerceIn(0f, 1f)
        val cy = sanitize(cursorY, 0.5f).coerceIn(0f, 1f)
        val clear = areaAt(z)
        val px = clampPan(sanitize(panX, 0.5f), z, clear.left, clear.right)
        val py = clampPan(sanitize(panY, 0.5f), z, clear.top, clear.bottom)
        return copy(
            cursorX = cx,
            cursorY = cy,
            zoom = z,
            panX = px,
            panY = py,
        )
    }

    /** At its smallest the picture stays in its place, whatever covers it there. */
    private fun areaAt(zoom: Float): TrackpadViewportArea {
        val part = ((zoom - MIN_ZOOM) / FULL_AREA_ZOOM_STEP).coerceIn(0f, 1f)
        return TrackpadViewportArea(
            left = sanitize(area.left, 0f) * part,
            top = sanitize(area.top, 0f) * part,
            right = 1f + (sanitize(area.right, 1f) - 1f) * part,
            bottom = 1f + (sanitize(area.bottom, 1f) - 1f) * part,
        )
    }

    /**
     * Applies a step of the finger with nonlinear acceleration, cursor clamping, and edge-follow pan.
     * The step and the surface are in dp, and [seconds] is how long the finger took for it.
     */
    fun applyTrackpadDelta(
        dx: Float,
        dy: Float,
        seconds: Float,
        surfaceWidth: Float,
        surfaceHeight: Float,
        desktopWidth: Int,
        desktopHeight: Int,
        sensitivity: Float = 1.0f,
    ): TrackpadMoveResult {
        val clean = normalized()
        if (!dx.isFinite() || !dy.isFinite() || (dx == 0f && dy == 0f)) {
            return TrackpadMoveResult(clean, 0.0, 0.0)
        }
        val (accelDx, accelDy) = accelerateDelta(dx, dy, seconds, sensitivity)

        val safeSurfaceW = surfaceWidth.takeIf { it.isFinite() && it > 1f } ?: 360f
        val safeSurfaceH = surfaceHeight.takeIf { it.isFinite() && it > 1f } ?: 640f
        val safeDesktopW = desktopWidth.coerceAtLeast(1)
        val safeDesktopH = desktopHeight.coerceAtLeast(1)

        // Dividing by zoom keeps cursor motion visually consistent when zoomed in for fine targets.
        val normDx = (accelDx / safeSurfaceW) / clean.zoom
        val normDy = (accelDy / safeSurfaceH) / clean.zoom

        val nextCursorX = (clean.cursorX + normDx).coerceIn(0f, 1f)
        val nextCursorY = (clean.cursorY + normDy).coerceIn(0f, 1f)

        val remoteDx = normDx.toDouble() * safeDesktopW.toDouble()
        val remoteDy = normDy.toDouble() * safeDesktopH.toDouble()

        val moved = clean.copy(cursorX = nextCursorX, cursorY = nextCursorY)
        val panned = moved.withEdgeFollowPan()
        return TrackpadMoveResult(
            state = panned,
            remoteDx = remoteDx,
            remoteDy = remoteDy,
        )
    }

    /** Updates cursor from an authoritative host cursor event and optionally edge-follows the viewport. */
    fun withRemoteCursor(
        x: Float,
        y: Float,
        edgeFollow: Boolean = true,
    ): TrackpadViewportState {
        val updated = normalized().copy(
            cursorX = sanitize(x, cursorX).coerceIn(0f, 1f),
            cursorY = sanitize(y, cursorY).coerceIn(0f, 1f),
        )
        return if (edgeFollow) updated.withEdgeFollowPan() else updated.normalized()
    }

    /**
     * Adjusts viewport pan when zoomed so the cursor remains inside a comfortable inner margin of the
     * clear area instead of disappearing under what covers the screen beside it.
     */
    fun withEdgeFollowPan(edgeMarginFraction: Float = EDGE_FOLLOW_MARGIN): TrackpadViewportState {
        val clean = normalized()
        if (clean.zoom <= MIN_ZOOM + 1e-4f) return clean
        val clear = clean.areaAt(clean.zoom)
        val margin = edgeMarginFraction.coerceIn(0f, 0.45f)
        return clean.copy(
            panX = followPan(clean.panX, clean.cursorX, clean.zoom, clear.left, clear.right, margin),
            panY = followPan(clean.panY, clean.cursorY, clean.zoom, clear.top, clear.bottom, margin),
        ).normalized()
    }

    /**
     * Applies a two-finger pinch zoom factor (`> 1` zooms in, `< 1` zooms out) around a normalized
     * viewport focal point plus optional two-finger viewport pan deltas.
     */
    fun applyPinchZoom(
        zoomFactor: Float,
        focusViewportX: Float = 0.5f,
        focusViewportY: Float = 0.5f,
        panDeltaViewportX: Float = 0f,
        panDeltaViewportY: Float = 0f,
    ): TrackpadViewportState {
        val clean = normalized()
        if (!zoomFactor.isFinite() || zoomFactor <= 0f) return clean

        val oldZoom = clean.zoom
        val newZoom = (oldZoom * zoomFactor).coerceIn(MIN_ZOOM, MAX_ZOOM)

        // Desktop point currently beneath the pinch centroid before zooming, or the closest one to
        // fingers that are beside the picture.
        val desktopFocusX = (clean.panX + (sanitize(focusViewportX, 0.5f) - 0.5f) / oldZoom).coerceIn(0f, 1f)
        val desktopFocusY = (clean.panY + (sanitize(focusViewportY, 0.5f) - 0.5f) / oldZoom).coerceIn(0f, 1f)
        val (fx, fy) = clean.desktopToViewportNormalized(desktopFocusX, desktopFocusY)

        // Re-anchor that desktop point beneath the focal point at the new zoom level,
        // then apply viewport pan (dragging fingers right moves viewport center left).
        val panShiftX = sanitize(panDeltaViewportX, 0f) / newZoom
        val panShiftY = sanitize(panDeltaViewportY, 0f) / newZoom
        val nextPanX = desktopFocusX - (fx - 0.5f) / newZoom - panShiftX
        val nextPanY = desktopFocusY - (fy - 0.5f) / newZoom - panShiftY

        return clean.copy(
            zoom = newZoom,
            panX = nextPanX,
            panY = nextPanY,
        ).normalized()
    }

    /** Pans the zoomed viewport directly by normalized screen drag delta. */
    fun applyDirectPan(deltaViewportX: Float, deltaViewportY: Float): TrackpadViewportState {
        val clean = normalized()
        if (clean.zoom <= MIN_ZOOM + 1e-4f) return clean
        val dx = sanitize(deltaViewportX, 0f) / clean.zoom
        val dy = sanitize(deltaViewportY, 0f) / clean.zoom
        return clean.copy(
            panX = clean.panX - dx,
            panY = clean.panY - dy,
        ).normalized()
    }

    /** Resets zoom and pan to the default `1.0x` fit view while preserving cursor position. */
    fun resetZoom(): TrackpadViewportState =
        copy(zoom = MIN_ZOOM, panX = 0.5f, panY = 0.5f).normalized()

    /**
     * Converts a touch coordinate `(viewX, viewY)` into a normalized `[0f, 1f]` host desktop
     * coordinate accounting for current zoom and pan. The rectangle is where the whole picture fits
     * the screen; a zoomed one takes touches beside it too.
     */
    fun screenToDesktopNormalized(
        viewX: Float,
        viewY: Float,
        videoLeft: Float,
        videoTop: Float,
        videoWidth: Float,
        videoHeight: Float,
    ): Pair<Float, Float> {
        val clean = normalized()
        if (!videoWidth.isFinite() || videoWidth <= 0f || !videoHeight.isFinite() || videoHeight <= 0f) {
            return clean.cursorX to clean.cursorY
        }
        val viewportNormX = (viewX - videoLeft) / videoWidth
        val viewportNormY = (viewY - videoTop) / videoHeight
        val desktopX = (clean.panX + (viewportNormX - 0.5f) / clean.zoom).coerceIn(0f, 1f)
        val desktopY = (clean.panY + (viewportNormY - 0.5f) / clean.zoom).coerceIn(0f, 1f)
        return desktopX to desktopY
    }

    /**
     * Converts a normalized `[0f, 1f]` host desktop coordinate (such as the cursor position) into
     * a normalized viewport position, which is outside `[0f, 1f]` beside where the picture fits.
     */
    fun desktopToViewportNormalized(desktopX: Float, desktopY: Float): Pair<Float, Float> {
        val clean = normalized()
        val vx = 0.5f + (sanitize(desktopX, 0.5f) - clean.panX) * clean.zoom
        val vy = 0.5f + (sanitize(desktopY, 0.5f) - clean.panY) * clean.zoom
        return vx to vy
    }

    companion object {
        const val MIN_ZOOM: Float = 1.0f
        const val MAX_ZOOM: Float = 4.0f
        const val EDGE_FOLLOW_MARGIN: Float = 0.14f

        /** Up to the first of these speeds the pointer is slowest, and from the second one fastest. */
        private const val SLOW_FINGER: Float = 80f
        private const val FAST_FINGER: Float = 900f

        /** How far beyond [MIN_ZOOM] the picture's edges reach those of the clear area. */
        private const val FULL_AREA_ZOOM_STEP: Float = 0.1f

        /**
         * Keeps the picture in reach along one axis, where the clear area goes from [start] to [end].
         * A picture larger than the area covers all of it, so that each of its edges can be brought
         * into view. A smaller one stays in its place, as nothing of it is out of view.
         */
        private fun clampPan(pan: Float, zoom: Float, start: Float, end: Float): Float {
            // What is in the middle with the picture's near edge, or its far one, at the area's.
            val atNearEdge = (0.5f - start) / zoom
            val atFarEdge = 1f - (end - 0.5f) / zoom
            return if (atNearEdge <= atFarEdge) {
                pan.coerceIn(atNearEdge, atFarEdge)
            } else {
                0.5f.coerceIn(atFarEdge, atNearEdge)
            }
        }

        private fun followPan(
            pan: Float,
            cursor: Float,
            zoom: Float,
            start: Float,
            end: Float,
            marginFraction: Float,
        ): Float {
            val margin = (end - start) * marginFraction
            val at = 0.5f + (cursor - pan) * zoom
            return pan + (at - at.coerceIn(start + margin, max(start + margin, end - margin))) / zoom
        }

        /**
         * Nonlinear trackpad acceleration curve, by how fast the finger is in dp a second.
         *
         * Slow movements stay at 0.9x for accurate clicking of small UI controls, while fast flicks
         * smoothly accelerate up to 3x so users can traverse a 4K monitor in one swipe.
         */
        fun accelerateDelta(
            dx: Float,
            dy: Float,
            seconds: Float,
            sensitivity: Float = 1.0f,
        ): Pair<Float, Float> {
            if (!dx.isFinite() || !dy.isFinite()) return 0f to 0f
            val distance = hypot(dx, dy)
            if (distance <= 1e-6f) return 0f to 0f
            val safeSens = sensitivity.takeIf { it.isFinite() && it > 0f } ?: 1.0f
            val speed = distance / sanitize(seconds, 1f / 60f).coerceIn(0.004f, 0.25f)
            val t = ((speed - SLOW_FINGER) / (FAST_FINGER - SLOW_FINGER)).coerceIn(0f, 1f)
            val gain = (0.9f + 2.1f * t * t * (3f - 2f * t)) * safeSens
            return (dx * gain) to (dy * gain)
        }

        private fun sanitize(value: Float, fallback: Float): Float =
            if (value.isFinite()) value else fallback
    }
}
