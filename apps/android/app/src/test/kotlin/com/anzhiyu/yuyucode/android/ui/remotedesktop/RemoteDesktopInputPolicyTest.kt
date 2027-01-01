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
    fun `one sliding finger`() {
        fun slide(control: Boolean = true, key: Boolean = false, onPicture: Boolean = true) =
            oneFingerSlide(control, key, onPicture)
        assertEquals(OneFingerSlide.DRAG_UNDER_FINGER, slide())
        assertEquals(OneFingerSlide.NONE, slide(onPicture = false))

        // An on-screen key already holds the button: the finger only moves what it holds.
        assertEquals(OneFingerSlide.CARRY, slide(key = true))
        assertEquals(OneFingerSlide.CARRY, slide(key = true, onPicture = false))

        assertEquals(OneFingerSlide.PAN, slide(control = false, key = true))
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
    fun `two fingers do what they have done more of, once that is far enough`() {
        assertEquals(TwoFingerIntent.UNDECIDED, twoFingerIntent(travel = 10f, spanChange = -9f, slop = 10f))
        assertEquals(TwoFingerIntent.SLIDE, twoFingerIntent(travel = 11f, spanChange = 10f, slop = 10f))
        assertEquals(TwoFingerIntent.PINCH, twoFingerIntent(travel = 10f, spanChange = -11f, slop = 10f))
        assertEquals(TwoFingerIntent.PINCH, twoFingerIntent(travel = 11f, spanChange = 12f, slop = 10f))
        assertEquals(TwoFingerIntent.UNDECIDED, twoFingerIntent(travel = 12f, spanChange = 12f, slop = 10f))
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
        assertFalse(drawn(TRACKPAD, keys = false, host = true, inPicture = true), "the picture already shows a visible pointer")
        assertFalse(drawn(TRACKPAD, keys = true, host = true, inPicture = true), "mouse keys do not overlay a visible host pointer")
        assertTrue(drawn(TRACKPAD, keys = false, host = true, inPicture = false))
        assertTrue(drawn(DIRECT, host = false))
        assertFalse(drawn(DIRECT, keys = false))
        assertFalse(drawn(DIRECT, inPicture = true), "the picture shows it already")
        assertTrue(drawn(DIRECT, control = false, keys = false))
        assertFalse(drawn(TRACKPAD, control = false, host = false))
        assertFalse(drawn(TRACKPAD, picture = false))
    }

    @Test
    fun `cursor image capable hosts hide the overlay when host hides cursor or embeds it in video`() {
        for (mode in RemoteDesktopTouchMode.entries) {
            for (control in listOf(true, false)) {
                for (mouseOver in listOf(false, true)) {
                    assertFalse(
                        drawsPointer(
                            hasPicture = true,
                            mode = mode,
                            canControl = control,
                            mouseKeysShown = true,
                            hostShowsPointer = false,
                            pointerInPicture = false,
                            mouseOver = mouseOver,
                            cursorImages = true,
                        ),
                    )
                    assertFalse(
                        drawsPointer(
                            hasPicture = true,
                            mode = mode,
                            canControl = control,
                            mouseKeysShown = true,
                            hostShowsPointer = true,
                            pointerInPicture = true,
                            mouseOver = mouseOver,
                            cursorImages = true,
                        ),
                    )
                    assertFalse(
                        drawsPointer(
                            hasPicture = false,
                            mode = mode,
                            canControl = control,
                            mouseKeysShown = true,
                            hostShowsPointer = true,
                            pointerInPicture = false,
                            mouseOver = mouseOver,
                            cursorImages = true,
                        ),
                    )
                }
            }
        }
        assertTrue(
            drawsPointer(
                hasPicture = true,
                mode = TRACKPAD,
                canControl = true,
                mouseKeysShown = false,
                hostShowsPointer = true,
                pointerInPicture = false,
                cursorImages = true,
            ),
        )
        assertTrue(
            drawsPointer(
                hasPicture = true,
                mode = DIRECT,
                canControl = false,
                mouseKeysShown = false,
                hostShowsPointer = true,
                pointerInPicture = false,
                cursorImages = true,
            ),
        )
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
