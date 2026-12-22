package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.geometry.Offset
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.DIRECT
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.TRACKPAD
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopInputPolicyTest {

    @Test
    fun `a finger that stays put holds the left button by the pointer and right clicks by touch`() {
        fun press(mode: RemoteDesktopTouchMode, control: Boolean = true, key: Boolean = false, onPicture: Boolean = true) =
            longPress(mode, canControl = control, keyHeld = key, secondTap = false, onPicture = onPicture)
        assertEquals(LongPress.HOLD_LEFT, press(TRACKPAD))
        assertEquals(LongPress.HOLD_LEFT, press(TRACKPAD, onPicture = false))
        assertEquals(LongPress.RIGHT_CLICK, press(DIRECT))
        assertEquals(LongPress.NONE, press(DIRECT, onPicture = false))
        for (mode in RemoteDesktopTouchMode.entries) {
            assertEquals(LongPress.NONE, press(mode, control = false))
            assertEquals(LongPress.NONE, press(mode, key = true), "it would let go of what the key holds")
        }
    }

    @Test
    fun `one sliding finger`() {
        fun slide(
            mode: RemoteDesktopTouchMode,
            control: Boolean = true,
            key: Boolean = false,
            secondTap: Boolean = false,
            onPicture: Boolean = true,
        ) = oneFingerSlide(mode, control, key, secondTap, onPicture)
        assertEquals(OneFingerSlide.MOVE, slide(TRACKPAD))
        assertEquals(OneFingerSlide.MOVE, slide(TRACKPAD, onPicture = false), "the whole screen is the trackpad")
        assertEquals(OneFingerSlide.PRESS_AND_MOVE, slide(TRACKPAD, secondTap = true))
        assertEquals(OneFingerSlide.DRAG_UNDER_FINGER, slide(DIRECT))
        assertEquals(OneFingerSlide.NONE, slide(DIRECT, onPicture = false))

        // An on-screen key already holds the button: the finger only moves what it holds.
        assertEquals(OneFingerSlide.MOVE, slide(TRACKPAD, key = true, secondTap = true))
        assertEquals(OneFingerSlide.CARRY, slide(DIRECT, key = true))
        assertEquals(OneFingerSlide.CARRY, slide(DIRECT, key = true, onPicture = false))

        for (mode in RemoteDesktopTouchMode.entries) {
            assertEquals(OneFingerSlide.PAN, slide(mode, control = false, key = true, secondTap = true))
        }
    }

    @Test
    fun `a tap clicks unless there is nothing to click or a key is held`() {
        assertTrue(tapClicks(TRACKPAD, canControl = true, keyHeld = false, onPicture = false))
        assertTrue(tapClicks(DIRECT, canControl = true, keyHeld = false, onPicture = true))
        assertFalse(tapClicks(DIRECT, canControl = true, keyHeld = false, onPicture = false))
        for (mode in RemoteDesktopTouchMode.entries) {
            assertFalse(tapClicks(mode, canControl = false, keyHeld = false, onPicture = true))
            assertFalse(tapClicks(mode, canControl = true, keyHeld = true, onPicture = true))
        }
    }

    @Test
    fun `two fingers scroll until they clearly pinch`() {
        fun next(current: TwoFingerIntent, travel: Float = 0f, span: Float = 0f, step: Float = 1f) =
            twoFingerIntent(current, travel, span, step, slop = 18f)
        assertEquals(TwoFingerIntent.UNDECIDED, next(TwoFingerIntent.UNDECIDED, travel = 10f, span = 9f))
        assertEquals(TwoFingerIntent.SLIDE, next(TwoFingerIntent.UNDECIDED, travel = 19f, span = 9f))
        assertEquals(TwoFingerIntent.PINCH, next(TwoFingerIntent.UNDECIDED, travel = 9f, span = -19f))
        assertEquals(TwoFingerIntent.PINCH, next(TwoFingerIntent.UNDECIDED, step = 1.05f))
        // Fingers never keep their distance exactly while they scroll.
        assertEquals(TwoFingerIntent.SLIDE, next(TwoFingerIntent.SLIDE, travel = 200f, span = 60f, step = 1.01f))
        assertEquals(TwoFingerIntent.PINCH, next(TwoFingerIntent.SLIDE, travel = 200f, step = 0.95f))
        assertEquals(TwoFingerIntent.PINCH, next(TwoFingerIntent.PINCH, travel = 200f))
    }

    @Test
    fun `two fingers pan a zoomed picture where no pointer moves it`() {
        assertTrue(twoFingersScroll(TRACKPAD, canControl = true, zoomed = false))
        assertTrue(twoFingersScroll(TRACKPAD, canControl = true, zoomed = true))
        assertTrue(twoFingersScroll(DIRECT, canControl = true, zoomed = false))
        assertFalse(twoFingersScroll(DIRECT, canControl = true, zoomed = true))
        assertFalse(twoFingersScroll(TRACKPAD, canControl = false, zoomed = true))
    }

    @Test
    fun `the page follows two fingers`() {
        // A positive delta shows what is further down, which is where a page goes to when it moves up.
        val up = fingerScroll(dx = 0f, dy = -20f, x = null, y = null)
        assertTrue(up.deltaY > 0.0, "$up")
        val right = fingerScroll(dx = 20f, dy = 0f, x = 0.25, y = 0.5)
        assertTrue(right.deltaX < 0.0, "$right")
        assertEquals(0.25 to 0.5, right.x to right.y)
    }

    @Test
    fun `the wheel scrolls the way its thumb is pushed and faster the further that is`() {
        assertEquals(0f, wheelSpeed(0f))
        assertEquals(0f, wheelSpeed(-3f), "a finger at rest never stays in the exact middle")
        assertTrue(wheelSpeed(-20f) < 0f, "up")
        val speeds = listOf(5f, 10f, 20f, 30f, WHEEL_TRAVEL).map(::wheelSpeed)
        assertEquals(speeds.sorted(), speeds)
        assertTrue(speeds.first() in 1f..100f, "it starts slowly")
        assertEquals(wheelSpeed(WHEEL_TRAVEL), wheelSpeed(500f))
        assertEquals(-wheelSpeed(25f), wheelSpeed(-25f))
    }

    @Test
    fun `the pointer shows wherever something is done at it`() {
        fun drawn(
            mode: RemoteDesktopTouchMode,
            control: Boolean = true,
            keys: Boolean = true,
            host: Boolean = true,
            inPicture: Boolean = false,
            picture: Boolean = true,
        ) = drawsPointer(picture, mode, control, keys, hostShowsPointer = host, pointerInPicture = inPicture)
        assertTrue(drawn(TRACKPAD, keys = false, host = false, inPicture = true))
        assertTrue(drawn(DIRECT, host = false))
        assertFalse(drawn(DIRECT, keys = false))
        assertFalse(drawn(DIRECT, inPicture = true), "the picture shows it already")
        assertTrue(drawn(DIRECT, control = false, keys = false))
        assertFalse(drawn(TRACKPAD, control = false, host = false))
        assertFalse(drawn(TRACKPAD, picture = false))
    }

    @Test
    fun `what a key holds moves by as much as the finger`() {
        val picture = VideoCanvasRect(left = 0f, top = 100f, width = 400f, height = 200f)
        val start = TrackpadViewportState(cursorX = 0.5f, cursorY = 0.5f)
        val moved = start.carried(Offset(40f, -20f), picture)
        assertEquals(0.6f, moved.cursorX, 1e-4f)
        assertEquals(0.4f, moved.cursorY, 1e-4f)
        // Twice as large, the same picture holds half as much under the same finger.
        val zoomed = start.copy(zoom = 2f).carried(Offset(40f, -20f), picture)
        assertEquals(0.55f, zoomed.cursorX, 1e-4f)
        assertEquals(start, start.carried(Offset(40f, 0f), VideoCanvasRect(0f, 0f, 0f, 0f)))
    }
}
