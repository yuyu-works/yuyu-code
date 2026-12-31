package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import androidx.activity.compose.setContent
import androidx.compose.animation.core.FloatExponentialDecaySpec
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.fragment.app.FragmentActivity
import com.anzhiyu.yuyucode.kit.model.DesktopMouseArea
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Wheel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse.Kind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.DOWN
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.UP
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.MIDDLE
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.RIGHT
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w600dp-h900dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopMouseSurfaceTest {
    private val sent = mutableListOf<RemoteDesktopInputEvent>()
    private var view = TrackpadViewportState()
    private var origin = Offset.Zero
    private val allowed = mutableStateOf(true)
    private lateinit var surface: DesktopMouseSurface
    private lateinit var activity: FragmentActivity
    private fun idle(ms: Long = 64) = shadowOf(Looper.getMainLooper()).idleFor(ms, TimeUnit.MILLISECONDS)

    private fun scene(mode: RemoteDesktopTouchMode = RemoteDesktopTouchMode.DIRECT, check: () -> Unit) {
        val owner = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        activity = owner.get()
        try {
            activity.setContent {
                val scope = rememberCoroutineScope()
                val input = remember { RemoteDesktopInput(scope, { true }) { sent += it } }
                val scroll = remember { RemoteDesktopScroll(FloatExponentialDecaySpec()) }
                surface = rememberDesktopMouse(
                    input, scroll, DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f),
                    allowed.value, "viewer", 0, { allowed.value }, { view }, { view = it }, { emptyList() }, {},
                )
                Box(Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInWindow() }
                    .desktopMouse(surface)
                    .pointerInput(input) {
                        detectRemoteDesktopGestures(
                            scope, input, scroll, { mode }, { allowed.value }, { 2f },
                            { view }, { view = it }, { VideoCanvasRect(0f, 0f, 400f, 400f) },
                            { null }, { false }, { emptyList() }, {}, {}, {}, {},
                        )
                    })
            }
            idle(200)
            check()
        } finally {
            owner.close()
        }
    }

    private fun dispatch(
        action: Int, x: Float, mask: Int = 0, meta: Int = 0,
        tool: Int = MotionEvent.TOOL_TYPE_MOUSE, generic: Boolean = false,
        touchpad: Boolean = false, pinch: Float = 0f, device: Int = 2,
    ) {
        val now = SystemClock.uptimeMillis()
        val props = MotionEvent.PointerProperties().apply { id = 0; toolType = tool }
        val coords = MotionEvent.PointerCoords().apply {
            this.x = x + origin.x
            y = 200f + origin.y
            if (pinch > 0f) setAxisValue(MotionEvent.AXIS_GESTURE_PINCH_SCALE_FACTOR, pinch)
            if (action == MotionEvent.ACTION_SCROLL) {
                setAxisValue(MotionEvent.AXIS_VSCROLL, 1f)
                setAxisValue(MotionEvent.AXIS_HSCROLL, -1f)
            }
        }
        val source = when {
            tool == MotionEvent.TOOL_TYPE_MOUSE || touchpad -> InputDevice.SOURCE_MOUSE
            tool == MotionEvent.TOOL_TYPE_STYLUS -> InputDevice.SOURCE_STYLUS
            else -> InputDevice.SOURCE_TOUCHSCREEN
        }
        val event = MotionEvent.obtain(now, now, action, 1, arrayOf(props), arrayOf(coords), meta, mask,
            1f, 1f, device, 0, source, 0)
        try {
            when {
                generic -> assertTrue(surface.buttonEvent(event))
                action == MotionEvent.ACTION_SCROLL || action == MotionEvent.ACTION_HOVER_MOVE ||
                    action == MotionEvent.ACTION_HOVER_ENTER -> activity.dispatchGenericMotionEvent(event)
                else -> activity.dispatchTouchEvent(event)
            }
        } finally {
            event.recycle()
        }
        idle()
    }

    @Test
    fun composeHoverWheelAndSecondaryDragBypassFingerSpeedAndLongPress() = scene(RemoteDesktopTouchMode.TRACKPAD) {
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 100f)
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 300f)
        assertTrue(surface.overPicture)
        assertEquals(MouseMove(0.75, 0.5), sent.last())
        dispatch(MotionEvent.ACTION_SCROLL, 300f)
        assertEquals(Wheel(-40.0, -40.0, 0.75, 0.5), sent.filterIsInstance<Wheel>().single())
        dispatch(MotionEvent.ACTION_DOWN, 300f, MotionEvent.BUTTON_SECONDARY, KeyEvent.META_SHIFT_ON)
        idle(600)
        dispatch(MotionEvent.ACTION_BUTTON_PRESS, 300f, 6, generic = true)
        dispatch(MotionEvent.ACTION_BUTTON_RELEASE, 300f, 2, generic = true)
        dispatch(MotionEvent.ACTION_MOVE, 100f, 2)
        dispatch(MotionEvent.ACTION_UP, 500f)
        idle(300)
        val edges = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(RIGHT to DOWN, MIDDLE to DOWN, MIDDLE to UP, RIGHT to UP), edges.map { it.button to it.action })
        assertEquals(listOf(RemoteDesktopModifier.SHIFT), edges.first().modifiers)
        assertEquals(0.25f, view.cursorX, 0.0001f)
        assertFalse(surface.overPicture)
    }

    @Test
    fun switchingToTouchReleasesTheMouseWithoutRestoringItsOldPosition() = mouseToTouch(false)

    @Test
    fun explicitCancellationAlsoIgnoresStationaryMouseReentry() = mouseToTouch(true)

    private fun mouseToTouch(cancel: Boolean) = scene {
        dispatch(MotionEvent.ACTION_DOWN, 100f, MotionEvent.BUTTON_SECONDARY)
        if (cancel) dispatch(MotionEvent.ACTION_CANCEL, 100f)
        dispatch(MotionEvent.ACTION_DOWN, 300f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
        assertEquals(listOf(DOWN, UP), sent.filterIsInstance<MouseButton>().map { it.action })
        dispatch(MotionEvent.ACTION_UP, 300f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
        assertEquals(0.75f, view.cursorX, 0.0001f)
        val afterTouch = sent.size
        dispatch(MotionEvent.ACTION_UP, 100f)
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 100f)
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 100f)
        assertEquals(afterTouch, sent.size)
        assertEquals(0.75f, view.cursorX, 0.0001f)
        assertEquals(listOf(DOWN, UP), sent.filterIsInstance<MouseButton>().filter { it.button == RIGHT }.map { it.action })
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 200f)
        assertEquals(MouseMove(0.5, 0.5), sent.last())
    }

    @Test
    fun aDifferentMouseMayEnterAtTheCancelledPosition() = scene {
        dispatch(MotionEvent.ACTION_DOWN, 100f, MotionEvent.BUTTON_SECONDARY)
        dispatch(MotionEvent.ACTION_CANCEL, 100f)
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 100f, device = 4)
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 100f, device = 4)
        assertEquals(MouseMove(0.25, 0.5), sent.last())
    }

    @Test
    fun aWaitingFingerCannotClickOrLongPressAtItsOldPosition() = scene {
        for ((duration, target, x) in listOf(
            Triple(10L, 300f, 100f), Triple(500L, 320f, 100f),
            Triple(10L, 300f, 101f), Triple(500L, 320f, 101f),
        )) {
            dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_FINGER)
            surface.point(Kind.MOVE, 0, target, 200f, SystemClock.uptimeMillis())
            if (x != 100f) dispatch(MotionEvent.ACTION_MOVE, x, tool = MotionEvent.TOOL_TYPE_FINGER)
            idle(duration)
            dispatch(MotionEvent.ACTION_UP, x, tool = MotionEvent.TOOL_TYPE_FINGER)
            idle(300)
            assertEquals(target / 400f, view.cursorX, 0.0001f)
            assertTrue(sent.none { it is MouseButton })
        }
    }

    @Test
    fun aDragThatLostToTheMouseStillReleasesExactlyOnce() = scene {
        dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_FINGER)
        dispatch(MotionEvent.ACTION_MOVE, 160f, tool = MotionEvent.TOOL_TYPE_FINGER)
        idle(120)
        surface.point(Kind.MOVE, 0, 300f, 200f, SystemClock.uptimeMillis())
        dispatch(MotionEvent.ACTION_MOVE, 161f, tool = MotionEvent.TOOL_TYPE_FINGER)
        dispatch(MotionEvent.ACTION_UP, 161f, tool = MotionEvent.TOOL_TYPE_FINGER)
        val edges = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP), edges.map { it.action })
        assertTrue(edges.last().x == null && edges.last().y == null)
        assertEquals(0.75f, view.cursorX, 0.0001f)
    }

    @Test
    fun losingControlAndUnpluggingWhileHeldStopInput() = scene {
        dispatch(MotionEvent.ACTION_DOWN, 100f, MotionEvent.BUTTON_SECONDARY)
        assertTrue(surface.connected)
        surface.removed(2)
        assertFalse(surface.overPicture)
        assertEquals(UP, (sent.last() as MouseButton).action)
        dispatch(MotionEvent.ACTION_UP, 100f)
        surface.devices(emptySet())
        assertFalse(surface.connected)
        surface.devices(setOf(2))
        dispatch(MotionEvent.ACTION_DOWN, 100f, MotionEvent.BUTTON_SECONDARY)
        allowed.value = false
        idle()
        dispatch(MotionEvent.ACTION_UP, 100f)
        dispatch(MotionEvent.ACTION_SCROLL, 100f)
        assertFalse(surface.overPicture)
        assertEquals(listOf(DOWN, UP, DOWN, UP), sent.filterIsInstance<MouseButton>().map { it.action })
        assertTrue(sent.none { it is Wheel })
    }

    @Test
    fun trackpadPinchIsLocalAndPenStillUsesTouchMode() = scene {
        dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_STYLUS)
        dispatch(MotionEvent.ACTION_UP, 100f, tool = MotionEvent.TOOL_TYPE_STYLUS)
        assertFalse(surface.connected)
        assertEquals(0.25f, view.cursorX, 0.0001f)
        val clicks = sent.filterIsInstance<MouseButton>().size
        assertEquals(1, clicks)
        fun pad(action: Int, x: Float, scale: Float) =
            dispatch(action, x, tool = MotionEvent.TOOL_TYPE_FINGER, touchpad = true, pinch = scale)
        pad(MotionEvent.ACTION_DOWN, 100f, 1f)
        pad(MotionEvent.ACTION_MOVE, 101f, 2f)
        pad(MotionEvent.ACTION_UP, 101f, 1f)
        assertTrue(surface.connected)
        assertEquals(2f, view.zoom, 0.001f)
        assertEquals(clicks, sent.filterIsInstance<MouseButton>().size)
        assertTrue(sent.none { it is Wheel })
    }

    @Test
    fun onlyBackFromAPointingDeviceBelongsToTheMouse() {
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            fun back(source: Int, code: Int = KeyEvent.KEYCODE_BACK) =
                isDesktopMouseBack(KeyEvent(0, 0, action, code, 0, 0, 0, 0, 0, source))
            assertTrue(back(InputDevice.SOURCE_MOUSE))
            assertTrue(back(InputDevice.SOURCE_TOUCHPAD))
            assertFalse(back(InputDevice.SOURCE_KEYBOARD))
            assertFalse(back(InputDevice.SOURCE_MOUSE, KeyEvent.KEYCODE_A))
        }
    }
}
