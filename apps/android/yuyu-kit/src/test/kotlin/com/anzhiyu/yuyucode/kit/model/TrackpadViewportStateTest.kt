package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import kotlin.math.abs

class TrackpadViewportStateTest {

    @Test
    fun `nonlinear acceleration scales fast swipes higher than slow precision movements`() {
        fun gain(speed: Float, seconds: Float = 0.016f, sensitivity: Float = 1f) =
            TrackpadViewportState.accelerateDelta(0f, speed * seconds, seconds, sensitivity).second / (speed * seconds)
        assertEquals(0.9f, gain(20f), 1e-3f)
        assertEquals(0.9f, gain(80f), 1e-3f)
        assertTrue(gain(500f) in 1.5f..2.5f, "between the two, got ${gain(500f)}")
        assertEquals(3f, gain(900f), 1e-3f)
        assertEquals(3f, gain(4_000f), 1e-3f)

        // It depends on how fast the finger is, not on how often it is told of.
        assertEquals(gain(500f), gain(500f, seconds = 0.1f), 1e-3f)
        assertEquals(gain(500f) * 0.5f, gain(500f, sensitivity = 0.5f), 1e-3f)
        assertEquals(gain(500f) * 2f, gain(500f, sensitivity = 2f), 1e-3f)

        // Non-finite inputs return zero cleanly.
        assertEquals(0f to 0f, TrackpadViewportState.accelerateDelta(Float.NaN, 10f, 0.016f))
        assertEquals(0f to 0f, TrackpadViewportState.accelerateDelta(0f, 0f, 0.016f))
        assertEquals(0.9f, TrackpadViewportState.accelerateDelta(1f, 0f, Float.NaN).first, 1e-3f)
    }

    @Test
    fun `trackpad cursor movement clamps strictly to unit range 0 to 1`() {
        val start = TrackpadViewportState(cursorX = 0.95f, cursorY = 0.05f)

        val moveRightUp = start.applyTrackpadDelta(
            dx = 600f,
            dy = -600f,
            seconds = 0.5f,
            surfaceWidth = 1000f,
            surfaceHeight = 1000f,
            desktopWidth = 1920,
            desktopHeight = 1080,
        )
        assertEquals(1.0f, moveRightUp.state.cursorX, 1e-5f)
        assertEquals(0.0f, moveRightUp.state.cursorY, 1e-5f)
        assertTrue(moveRightUp.remoteDx > 0.0)
        assertTrue(moveRightUp.remoteDy < 0.0)

        val moveLeftDown = moveRightUp.state.applyTrackpadDelta(
            dx = -5000f,
            dy = 5000f,
            seconds = 0.5f,
            surfaceWidth = 1000f,
            surfaceHeight = 1000f,
            desktopWidth = 1920,
            desktopHeight = 1080,
        )
        assertEquals(0.0f, moveLeftDown.state.cursorX, 1e-5f)
        assertEquals(1.0f, moveLeftDown.state.cursorY, 1e-5f)
    }

    @Test
    fun `pinch zoom clamps to 1x through 4x and keeps focal point anchored`() {
        val initial = TrackpadViewportState(cursorX = 0.5f, cursorY = 0.5f, zoom = 1.0f, panX = 0.5f, panY = 0.5f)

        // Zoom in 2x around viewport point (0.75, 0.25) -> desktop (0.75, 0.25) should stay under (0.75, 0.25).
        val zoomed = initial.applyPinchZoom(
            zoomFactor = 2.0f,
            focusViewportX = 0.75f,
            focusViewportY = 0.25f,
        )
        assertEquals(2.0f, zoomed.zoom, 1e-4f)
        val (mappedX, mappedY) = zoomed.screenToDesktopNormalized(
            viewX = 750f,
            viewY = 250f,
            videoLeft = 0f,
            videoTop = 0f,
            videoWidth = 1000f,
            videoHeight = 1000f,
        )
        assertEquals(0.75f, mappedX, 1e-3f)
        assertEquals(0.25f, mappedY, 1e-3f)

        // Clamped upper bound at 4.0x
        val overZoomed = zoomed.applyPinchZoom(zoomFactor = 10.0f)
        assertEquals(TrackpadViewportState.MAX_ZOOM, overZoomed.zoom, 1e-5f)

        // Clamped lower bound at 1.0x resets pan center to (0.5, 0.5)
        val underZoomed = overZoomed.applyPinchZoom(zoomFactor = 0.1f)
        assertEquals(TrackpadViewportState.MIN_ZOOM, underZoomed.zoom, 1e-5f)
        assertEquals(0.5f, underZoomed.panX, 1e-5f)
        assertEquals(0.5f, underZoomed.panY, 1e-5f)
    }

    @Test
    fun `edge-follow auto-pan shifts zoomed viewport to keep cursor visible`() {
        // At zoom 2.0x centered at 0.5, visible X span is [0.25, 0.75].
        val zoomed = TrackpadViewportState(cursorX = 0.5f, cursorY = 0.5f, zoom = 2.0f, panX = 0.5f, panY = 0.5f)

        // Move cursor near right edge (0.74) -> viewport should pan right so cursor stays inside margin.
        val panned = zoomed.withRemoteCursor(x = 0.74f, y = 0.5f, edgeFollow = true)
        assertTrue(panned.panX > 0.5f, "Expected panX to shift right, got ${panned.panX}")
        assertTrue(panned.panX <= 0.75f, "Expected panX clamped to <= 0.75 at 2x zoom, got ${panned.panX}")

        val (vx, _) = panned.desktopToViewportNormalized(panned.cursorX, panned.cursorY)
        assertTrue(vx in 0f..1f, "Cursor must remain inside visible viewport [0..1], got $vx")
    }

    @Test
    fun `a zoomed picture brings its edges into the clear area beside its place`() {
        // Half its height is free above it, and the lowest tenth of it is covered.
        val area = TrackpadViewportArea(top = -0.5f, bottom = 0.9f)
        fun at(zoom: Float, pan: Float) = TrackpadViewportState(zoom = zoom, panY = pan, area = area).normalized()

        assertEquals(0.5f, at(1f, 1f).panY, 1e-5f, "the whole picture stays in its place")
        // Smaller than the area, it moves just out from under what covers it.
        assertEquals(0.9f, at(1.2f, 0f).desktopToViewportNormalized(0f, 1f).second, 1e-4f)
        // Larger, it covers the area, with any part of it in view.
        assertEquals(-0.5f, at(3f, 0f).desktopToViewportNormalized(0f, 0f).second, 1e-4f)
        assertEquals(0.9f, at(3f, 1f).desktopToViewportNormalized(0f, 1f).second, 1e-4f)

        val low = at(3f, 0f).withRemoteCursor(x = 0.5f, y = 0.95f)
        assertTrue(low.desktopToViewportNormalized(0.5f, 0.95f).second <= 0.9f, "the cursor stays in the clear")
        assertEquals(low, low.normalized())
    }

    @Test
    fun `touches beside where the picture fits land on a zoomed one`() {
        val zoomed = TrackpadViewportState(zoom = 2f, area = TrackpadViewportArea(top = -1f, bottom = 2f))
        fun desktopY(viewY: Float) =
            zoomed.screenToDesktopNormalized(0f, viewY, videoLeft = 0f, videoTop = 100f, videoWidth = 100f, videoHeight = 100f).second
        assertEquals(0f, desktopY(50f), 1e-4f)
        assertEquals(0.05f, desktopY(60f), 1e-4f)
        assertEquals(1f, desktopY(250f), 1e-4f)
        // Fingers beside the picture zoom around its closest edge.
        val closer = TrackpadViewportState(zoom = 2f).applyPinchZoom(1.9f, focusViewportX = 0.5f, focusViewportY = -3f)
        assertEquals(-0.5f, closer.desktopToViewportNormalized(0f, 0f).second, 1e-4f)
    }

    @Test
    fun `direct touch coordinate transform maps letterboxed canvas accurately`() {
        val state = TrackpadViewportState(zoom = 2.0f, panX = 0.5f, panY = 0.5f)
        // Video letterboxed horizontally: left=100, width=800, top=0, height=600.
        val (cx, cy) = state.screenToDesktopNormalized(
            viewX = 500f,
            viewY = 300f,
            videoLeft = 100f,
            videoTop = 0f,
            videoWidth = 800f,
            videoHeight = 600f,
        )
        assertEquals(0.5f, cx, 1e-4f)
        assertEquals(0.5f, cy, 1e-4f)

        // Left edge of letterboxed video at 2x zoom centered at 0.5 maps to desktop X = 0.25.
        val (lx, ty) = state.screenToDesktopNormalized(
            viewX = 100f,
            viewY = 0f,
            videoLeft = 100f,
            videoTop = 0f,
            videoWidth = 800f,
            videoHeight = 600f,
        )
        assertEquals(0.25f, lx, 1e-4f)
        assertEquals(0.25f, ty, 1e-4f)

        // Round-trip back to viewport space
        val (vx, vy) = state.desktopToViewportNormalized(lx, ty)
        assertTrue(abs(vx - 0f) < 1e-4f && abs(vy - 0f) < 1e-4f)
    }

    @Test
    fun `sticky modifier state machine supports single-tap one-shot, double-tap lock, and consumeOneShot`() {
        var state = StickyModifierState()
        assertEquals(StickyModifierMode.OFF, state.modeOf(RemoteDesktopModifier.META))
        assertTrue(state.activeModifiers().isEmpty())

        // Single tap -> ONE_SHOT
        state = state.onTap(RemoteDesktopModifier.META)
        assertEquals(StickyModifierMode.ONE_SHOT, state.modeOf(RemoteDesktopModifier.META))
        assertTrue(state.isActive(RemoteDesktopModifier.META))
        assertFalse(state.isLocked(RemoteDesktopModifier.META))

        // Timed second tap within double-tap window -> LOCKED
        val (lockedState, wasLocked) = state.onTimedTap(
            modifier = RemoteDesktopModifier.META,
            nowMs = 1200L,
            previousTapMs = 1000L,
        )
        assertTrue(wasLocked)
        state = lockedState
        assertEquals(StickyModifierMode.LOCKED, state.modeOf(RemoteDesktopModifier.META))
        assertTrue(state.isLocked(RemoteDesktopModifier.META))

        // Arm SHIFT as ONE_SHOT alongside locked META
        state = state.onTap(RemoteDesktopModifier.SHIFT)
        assertEquals(listOf(RemoteDesktopModifier.META, RemoteDesktopModifier.SHIFT), state.activeModifiers())

        // Consuming one-shot clears SHIFT while keeping META locked
        state = state.consumeOneShot()
        assertEquals(listOf(RemoteDesktopModifier.META), state.activeModifiers())
        assertEquals(StickyModifierMode.LOCKED, state.modeOf(RemoteDesktopModifier.META))
        assertEquals(StickyModifierMode.OFF, state.modeOf(RemoteDesktopModifier.SHIFT))

        // Tapping a LOCKED modifier turns it OFF
        state = state.onTap(RemoteDesktopModifier.META)
        assertEquals(StickyModifierMode.OFF, state.modeOf(RemoteDesktopModifier.META))
        assertTrue(state.activeModifiers().isEmpty())

        // Explicit double-tap on OFF locks directly; explicit double-tap on LOCKED unlocks
        state = state.onTap(RemoteDesktopModifier.CTRL, isDoubleTap = true)
        assertEquals(StickyModifierMode.LOCKED, state.modeOf(RemoteDesktopModifier.CTRL))
        state = state.onTap(RemoteDesktopModifier.CTRL, isDoubleTap = true)
        assertEquals(StickyModifierMode.OFF, state.modeOf(RemoteDesktopModifier.CTRL))
    }
}
