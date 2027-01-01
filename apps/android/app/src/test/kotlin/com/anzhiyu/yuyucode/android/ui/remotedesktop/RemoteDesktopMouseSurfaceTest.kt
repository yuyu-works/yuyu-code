package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import androidx.compose.animation.core.FloatExponentialDecaySpec
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.fragment.app.FragmentActivity
import com.anzhiyu.yuyucode.android.testing.ActivityFrames
import com.anzhiyu.yuyucode.kit.model.DesktopMouseArea
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Wheel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse.Kind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.DOUBLE_CLICK
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.DOWN
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.UP
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.MIDDLE
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.RIGHT
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowMotionEvent

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w600dp-h900dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [RemoteDesktopMouseSurfaceTest.ClassifiedMotion::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopMouseSurfaceTest {
    @Implements(MotionEvent::class)
    class ClassifiedMotion : ShadowMotionEvent() {
        @RealObject lateinit var event: MotionEvent

        // Android hit-tests SOURCE_MOUSE at the pointer centroid. Robolectric's native
        // cursor accessors return zero, so the Activity would dispatch into the window decor.
        @Implementation
        protected fun getXCursorPosition(): Float =
            (0 until event.pointerCount).map { event.getX(it) }.average().toFloat()

        @Implementation
        protected fun getYCursorPosition(): Float =
            (0 until event.pointerCount).map { event.getY(it) }.average().toFloat()

        // Robolectric drops classification in nativeInitialize. Carry it with the event instead.
        @Implementation
        protected fun getClassification(): Int = event.getAxisValue(MotionEvent.AXIS_GENERIC_1).toInt()
    }

    private val sent = mutableListOf<RemoteDesktopInputEvent>()
    private var sticky = StickyModifierState()
    private val armed get() = sticky.activeModifiers()
    private var takesClicks = true
    private var onClick: () -> Unit = {}
    private var view by mutableStateOf(TrackpadViewportState())
    private var lift = 0f
    private var origin = Offset.Zero
    private val allowed = mutableStateOf(true)
    private val wakes = mutableListOf<MouseMove>()
    private val area = mutableStateOf(DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f))
    private val display = mutableStateOf(0)
    private lateinit var screenInput: RemoteDesktopInput
    private lateinit var surface: DesktopMouseSurface
    private lateinit var activity: FragmentActivity
    private lateinit var frames: ActivityFrames
    private fun idle(ms: Long = 64) = frames.advance(ms)

    private fun scene(
        mode: RemoteDesktopTouchMode = RemoteDesktopTouchMode.DIRECT,
        keyboard: Boolean = false,
        touchArea: TrackpadViewportArea = TrackpadViewportArea(),
        canvas: Size = Size(400f, 400f),
        check: () -> Unit,
    ) {
        val owner = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        activity = owner.get()
        try {
            frames = ActivityFrames(activity) {
                val scope = rememberCoroutineScope()
                val input = remember {
                    RemoteDesktopInput(scope, { takesClicks }) {
                        sent += it
                        if (it is MouseButton && it.action == RemoteDesktopMouseAction.CLICK) onClick()
                    }
                }
                screenInput = input
                val scroll = remember { RemoteDesktopScroll(FloatExponentialDecaySpec()) }
                val bottom = if (keyboard) 300f else canvas.height
                val placement = rememberDesktopKeyboardShift(
                    input.mousePointing, view, Rect(Offset.Zero, canvas), canvas, 0f, bottom, 28f,
                )
                SideEffect {
                    lift = placement.shift
                    view = placement.applyBounds(view, touchArea, mode == RemoteDesktopTouchMode.TRACKPAD)
                }
                val bounds = if (keyboard) area.value.copy(top = -placement.shift, clearBottom = bottom) else area.value
                surface = rememberDesktopMouse(
                    input, scroll, bounds, allowed.value, "viewer", display.value,
                    { allowed.value }, { view }, { view = it }, { sticky }, { sticky = sticky.consumeOneShot() },
                    wake = { wakes += it },
                )
                Box(Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInWindow() }
                    .desktopMouse(surface)
                    .pointerInput(input) {
                        detectRemoteDesktopGestures(
                            scope, input, scroll, { mode }, { allowed.value }, { 2f },
                            { view }, { view = it }, { VideoCanvasRect(0f, -lift, canvas.width, canvas.height) },
                            { null }, { false }, { armed }, { sticky = sticky.consumeOneShot(it) }, {}, {}, {},
                        )
                    })
            }
            idle(200)
            owner.windowFocusChanged(true)
            check()
        } finally {
            owner.close()
        }
    }

    private fun dispatch(
        action: Int, x: Float, mask: Int = 0, meta: Int = 0,
        tool: Int = MotionEvent.TOOL_TYPE_MOUSE, generic: Boolean = false,
        touchpad: Boolean = false, pinch: Float = 0f, device: Int = 2,
        y: Float = 200f, classification: Int = MotionEvent.CLASSIFICATION_NONE,
        distance: Offset = Offset.Zero, second: Offset? = null, frame: Boolean = true,
    ) {
        val now = SystemClock.uptimeMillis()
        val points = listOfNotNull(Offset(x, y), second)
        val props = Array(points.size) { index ->
            MotionEvent.PointerProperties().apply { id = index; toolType = tool }
        }
        val coords = Array(points.size) { index ->
            MotionEvent.PointerCoords().apply {
                this.x = points[index].x + origin.x
                this.y = points[index].y + origin.y
                if (classification != MotionEvent.CLASSIFICATION_NONE) {
                    setAxisValue(MotionEvent.AXIS_GENERIC_1, classification.toFloat())
                    setAxisValue(MotionEvent.AXIS_GESTURE_SCROLL_X_DISTANCE, distance.x)
                    setAxisValue(MotionEvent.AXIS_GESTURE_SCROLL_Y_DISTANCE, distance.y)
                }
                if (pinch > 0f) setAxisValue(MotionEvent.AXIS_GESTURE_PINCH_SCALE_FACTOR, pinch)
                if (action == MotionEvent.ACTION_SCROLL) {
                    setAxisValue(MotionEvent.AXIS_VSCROLL, 1f)
                    setAxisValue(MotionEvent.AXIS_HSCROLL, -1f)
                }
            }
        }
        val source = when {
            tool == MotionEvent.TOOL_TYPE_MOUSE || touchpad -> InputDevice.SOURCE_MOUSE
            tool == MotionEvent.TOOL_TYPE_STYLUS -> InputDevice.SOURCE_STYLUS
            else -> InputDevice.SOURCE_TOUCHSCREEN
        }
        val event = MotionEvent.obtain(now, now, action, points.size, props, coords, meta, mask,
            1f, 1f, device, 0, source, 0)
        try {
            if (classification != MotionEvent.CLASSIFICATION_NONE) assertEquals(classification, event.classification)
            when {
                generic -> assertTrue(surface.buttonEvent(event))
                action == MotionEvent.ACTION_SCROLL || action == MotionEvent.ACTION_HOVER_MOVE ||
                    action == MotionEvent.ACTION_HOVER_ENTER || action == MotionEvent.ACTION_HOVER_EXIT ->
                    activity.dispatchGenericMotionEvent(event)
                else -> activity.dispatchTouchEvent(event)
            }
        } finally {
            event.recycle()
        }
        if (frame) idle()
    }

    @Test
    fun onlyRealHoverMovementCanAskToWakeWithoutPanning() = scene {
        allowed.value = false
        view = view.copy(zoom = 2f)
        val start = view
        idle()
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 100f)
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_UP, 200f)
        dispatch(MotionEvent.ACTION_SCROLL, 300f)
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 500f)
        assertTrue(wakes.isEmpty())
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 399f)
        idle(400)
        val aim = area.value.aim(399f, 200f, start)
        assertEquals(listOf(MouseMove(aim.cursorX.toDouble(), aim.cursorY.toDouble())), wakes)
        assertTrue(sent.isEmpty())
        assertEquals(start, view)
        assertFalse(surface.overPicture)
    }

    private fun leftClick() {
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_UP, 200f)
    }

    @Test
    fun legacyMacKeepsBothPressPairsAndGetsADoubleClickAfterTheSecondUp() = scene {
        takesClicks = false
        area.value = area.value.copy(mac = true)
        idle()
        repeat(2) { leftClick() }
        val buttons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP, DOWN, UP, DOUBLE_CLICK), buttons.map { it.action })
        assertTrue(buttons.all { "clicks" !in it.toJson() })
        assertEquals(0.5, requireNotNull(buttons.last().x), 0.0001)
        assertEquals(0.5, requireNotNull(buttons.last().y), 0.0001)
    }

    @Test
    fun legacyDoubleClickUsesLockedAndPhysicalModifiersFromTheSecondDownOnly() = scene {
        takesClicks = false
        area.value = area.value.copy(mac = true)
        idle()
        leftClick()
        sticky = sticky.onTap(RemoteDesktopModifier.META, isDoubleTap = true)
            .onTap(RemoteDesktopModifier.ALT, isDoubleTap = true)
            .onTap(RemoteDesktopModifier.CTRL)
        // On a Mac, physical Ctrl maps to Meta, which is also locked on screen.
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_PRIMARY, KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON)
        assertFalse(RemoteDesktopModifier.CTRL in armed)
        sticky = StickyModifierState().onTap(RemoteDesktopModifier.SHIFT)
        dispatch(MotionEvent.ACTION_UP, 200f)
        val buttons = sent.filterIsInstance<MouseButton>()
        val paired = buttons.single { it.action == DOUBLE_CLICK }
        assertEquals(listOf(RemoteDesktopModifier.META, RemoteDesktopModifier.SHIFT, RemoteDesktopModifier.ALT), paired.modifiers)
        assertTrue(RemoteDesktopModifier.CTRL in buttons.last { it.action == DOWN }.modifiers)
        assertNull(paired.clicks)
        assertEquals(listOf(RemoteDesktopModifier.SHIFT), armed)
    }

    @Test
    fun legacyClickThenDragDoesNotBecomeADoubleClick() = scene {
        takesClicks = false
        area.value = area.value.copy(mac = true)
        idle()
        leftClick()
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_MOVE, 240f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_MOVE, 200f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_UP, 200f)
        val buttons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP, DOWN, UP), buttons.map { it.action })
        assertTrue(buttons.all { "clicks" !in it.toJson() })
    }

    @Test
    fun aClickCountingComputerGetsNoExtraDoubleClick() = scene {
        repeat(2) { leftClick() }
        val buttons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP, DOWN, UP), buttons.map { it.action })
        assertEquals(listOf(1, 1, 2, 2), buttons.map { it.clicks })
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

    @Test
    fun aStationaryWheelScrollsAtTheFingerUntilTheMouseMoves() = mouseToTouch(cancel = true) {
        dispatch(MotionEvent.ACTION_SCROLL, 100f)
        assertEquals(Wheel(-40.0, -40.0, 0.75, 0.5), sent.filterIsInstance<Wheel>().single())
    }

    @Test
    fun aFractionalSwipeKeepsTheFingerCursorBeforeAndAfterTheFirstWheelUnit() = mouseToTouch(cancel = false) {
        val revision = screenInput.mouse.revision
        fractionalSwipe {
            assertTrue(sent.none { it is Wheel })
            assertFalse(screenInput.mousePointing)
            assertEquals(revision, screenInput.mouse.revision)
            assertEquals(0.75f, view.cursorX, 0.0001f)
        }
        assertEquals(Wheel(0.0, -1.0, 0.75, 0.5), sent.filterIsInstance<Wheel>().single())
    }

    private fun mouseToTouch(cancel: Boolean, whileStationary: () -> Unit = {}) = scene {
        dispatch(MotionEvent.ACTION_DOWN, 100f, MotionEvent.BUTTON_SECONDARY)
        val revision = screenInput.mouse.revision
        if (cancel) {
            dispatch(MotionEvent.ACTION_CANCEL, 100f)
            assertFalse(screenInput.mouse.pressing)
            assertFalse(screenInput.mousePointing)
        }
        dispatch(MotionEvent.ACTION_DOWN, 300f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
        assertEquals(revision, screenInput.mouse.revision)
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
        whileStationary()
        assertEquals(revision, screenInput.mouse.revision)
        assertFalse(screenInput.mousePointing)
        assertEquals(0.75f, view.cursorX, 0.0001f)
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
    fun releasedLegacyTapPrecedesTheFirstMouseMoveAtItsOriginalPoint() = scene {
        takesClicks = false
        dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_FINGER)
        dispatch(MotionEvent.ACTION_UP, 100f, tool = MotionEvent.TOOL_TYPE_FINGER)
        assertTrue(sent.isEmpty())
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 300f)
        idle(400)
        val tap = sent.filterIsInstance<MouseButton>().single()
        assertEquals(RemoteDesktopMouseAction.CLICK, tap.action)
        assertNull(tap.clicks)
        assertEquals(0.25, requireNotNull(tap.x), 0.0001)
        assertEquals(0.5, requireNotNull(tap.y), 0.0001)
        assertTrue(sent.indexOf(tap) < sent.indexOf(MouseMove(0.75, 0.5)))
        assertEquals(0.75f, view.cursorX, 0.0001f)
    }

    @Test
    fun takeoverUsesTheLiftAndHoverPicturesEvenIfTheClickShiftsTheDesktop() = scene {
        takesClicks = false
        view = view.copy(zoom = 2f)
        dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_FINGER)
        dispatch(MotionEvent.ACTION_UP, 100f, tool = MotionEvent.TOOL_TYPE_FINGER)
        assertTrue(sent.isEmpty())
        view = view.copy(panX = 0.625f)
        onClick = { view = view.copy(panX = 0.375f) }
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 300f)
        idle(400)
        val tap = sent.filterIsInstance<MouseButton>().single()
        assertEquals(0.375, requireNotNull(tap.x), 0.0001)
        assertEquals(0.5, requireNotNull(tap.y), 0.0001)
        assertTrue(sent.indexOf(tap) < sent.indexOf(MouseMove(0.75, 0.5)))
        assertEquals(0.75f, view.cursorX, 0.0001f)
    }

    @Test
    fun openingTheKeyboardWithoutAMouseFinishesTheLiftedTapOnce() = scene {
        takesClicks = false
        dispatch(MotionEvent.ACTION_DOWN, 120f, tool = MotionEvent.TOOL_TYPE_FINGER)
        dispatch(MotionEvent.ACTION_UP, 120f, tool = MotionEvent.TOOL_TYPE_FINGER)
        assertTrue(sent.isEmpty())
        var released = false
        screenInput.openKeyboard({
            val tap = sent.filterIsInstance<MouseButton>().single()
            assertEquals(RemoteDesktopMouseAction.CLICK, tap.action)
            assertEquals(0.3, requireNotNull(tap.x), 0.0001)
            released = true
        }) { assertTrue(released) }
        idle(400)
        assertEquals(1, sent.filterIsInstance<MouseButton>().size)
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
    fun openingTheKeyboardPreservesTheSecondMouseDownAndDrag() = scene {
        leftClick()
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_MOVE, 250f, MotionEvent.BUTTON_PRIMARY)
        screenInput.openKeyboard({}) { area.value = area.value.copy(clearBottom = 300f) }
        idle()
        assertTrue(screenInput.mouse.pressing)
        dispatch(MotionEvent.ACTION_MOVE, 300f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_UP, 300f)
        val buttons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP, DOWN, UP), buttons.map { it.action })
        assertEquals(listOf(1, 1, 2, 2), buttons.map { it.clicks })
        assertEquals(MouseMove(0.75, 0.5), sent.filterIsInstance<MouseMove>().last())
    }

    @Test
    fun holdingShiftAcrossMouseExitKeepsTheNextClickModified() = scene {
        val shift = KeyEvent.META_SHIFT_ON
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 100f, meta = shift)
        dispatch(MotionEvent.ACTION_HOVER_EXIT, 100f, meta = shift)
        assertFalse(surface.overPicture)
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 300f, meta = shift)
        dispatch(MotionEvent.ACTION_DOWN, 300f, MotionEvent.BUTTON_PRIMARY, shift)
        dispatch(MotionEvent.ACTION_UP, 300f, meta = shift)
        val buttons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP), buttons.map { it.action })
        assertEquals(listOf(RemoteDesktopModifier.SHIFT), buttons.first().modifiers)
        assertTrue(sent.none { it is Key })
    }

    @Test
    fun physicalModifiersAreReleasedBeforeTheKeyboardCanCoverThePicture() = scene {
        val mods = KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON
        for (code in listOf(KeyEvent.KEYCODE_CTRL_LEFT, KeyEvent.KEYCODE_SHIFT_LEFT)) {
            val down = KeyEvent(1L, 2L, KeyEvent.ACTION_DOWN, code, 0, mods, 3, 0, 0, InputDevice.SOURCE_KEYBOARD)
            assertNull(externalKey(down, mac = false))
        }
        dispatch(MotionEvent.ACTION_SCROLL, 200f, meta = mods)
        assertEquals(listOf(
            Key("ControlLeft", RemoteDesktopKeyAction.DOWN), Key("ShiftLeft", RemoteDesktopKeyAction.DOWN),
            Wheel(-40.0, -40.0, 0.5, 0.5),
            Key("ShiftLeft", RemoteDesktopKeyAction.UP), Key("ControlLeft", RemoteDesktopKeyAction.UP),
        ), sent.filter { it is Key || it is Wheel })
        sent.clear()
        area.value = area.value.copy(clearBottom = 250f)
        idle()
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_UP, 200f)
        dispatch(MotionEvent.ACTION_SCROLL, 200f)
        assertTrue(sent.none { it is Key })
        assertTrue(sent.filterIsInstance<MouseButton>().first().modifiers.isEmpty())
        assertEquals(1, sent.filterIsInstance<Wheel>().size)
    }

    @Test
    fun replacingTheToolbarReleasesItsFormerStripButNotTheKeyboardRow() = scene {
        val window = RemoteDesktopLayoutInput(400f, 300f, Rect(0f, 0f, 400f, 300f), insetRight = 8f)
        val layout = remoteDesktopLayout(window)
        assertTrue(layout.sideways)
        fun place(toolbar: Boolean) {
            area.value = layout.mouseArea(window, toolbar, if (toolbar) 0f else 100f, window.picture)
            idle()
        }
        fun click(x: Float, y: Float) {
            dispatch(MotionEvent.ACTION_DOWN, x, MotionEvent.BUTTON_PRIMARY, y = y)
            dispatch(MotionEvent.ACTION_UP, x, y = y)
        }
        place(true)
        click(380f, 150f)
        assertTrue(sent.filterIsInstance<MouseButton>().isEmpty())
        place(false)
        click(380f, 150f)
        click(394f, 150f)
        click(380f, 202f)
        place(true)
        click(380f, 150f)
        val buttons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP), buttons.map { it.action })
        assertEquals(0.95, requireNotNull(buttons.first().x), 0.0001)
        assertEquals(0.5, requireNotNull(buttons.first().y), 0.0001)
    }

    @Test
    fun mouseLiftOnlyClampsOnTakeoverZoomAndResizingThenRestoresFingerMargin() {
        val owner = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        val state = mutableStateOf(TrackpadViewportState(zoom = 2f, cursorY = 0.75f))
        val window = mutableStateOf(Size(400f, 400f))
        val pointing = mutableStateOf(false)
        var lift = -1f
        try {
            frames = ActivityFrames(owner.get()) {
                val size = window.value
                lift = rememberDesktopKeyboardShift(
                    pointing.value, state.value, Rect(Offset.Zero, size), size, 0f, 300f, 28f,
                ).shift
            }
            idle(200)
            assertEquals(128f, lift, 0.001f)
            pointing.value = true
            idle()
            assertEquals(128f, lift, 0.001f)
            state.value = state.value.copy(panY = 0.75f)
            idle()
            // Ordinary edge panning must not change the lift on each frame.
            assertEquals(128f, lift, 0.001f)
            state.value = state.value.copy(zoom = 1f, cursorY = 1f)
            idle()
            assertEquals(100f, lift, 0.001f)
            window.value = Size(540f, 340f)
            idle()
            assertEquals(40f, lift, 0.001f)
            window.value = Size(400f, 400f)
            idle()
            assertEquals(40f, lift, 0.001f)
            pointing.value = false
            idle()
            assertEquals(40f, lift, 0.001f)
            state.value = state.value.copy(cursorY = 0.9f)
            idle()
            assertEquals(88f, lift, 0.001f)
        } finally {
            owner.close()
        }
    }

    @Test
    fun fingerTapKeepsThePictureUnderItsDownAfterMouseHover() = scene(keyboard = true) {
        view = view.copy(cursorY = 0.85f)
        idle()
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 200f, y = 295f)
        assertTrue(screenInput.mousePointing)
        assertEquals(68f, lift, 0.001f)
        dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 100f)
        assertFalse(screenInput.mousePointing)
        assertEquals(68f, lift, 0.001f)
        dispatch(MotionEvent.ACTION_UP, 100f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 100f)
        val tap = sent.filterIsInstance<MouseButton>().single()
        assertEquals(RemoteDesktopMouseAction.CLICK, tap.action)
        assertEquals(0.25, requireNotNull(tap.x), 0.0001)
        assertEquals(0.42, requireNotNull(tap.y), 0.0001)
    }

    @Test
    fun landscapeTapAfterMousePanKeepsItsRowAcrossRecomposition() = landscapeTap(frame = true)

    @Test
    fun landscapeTapAfterMousePanCanLiftBeforeRecomposition() = landscapeTap(frame = false)

    @Test
    fun twoFingerTapsAfterMousePanClickTheSameDesktopPoint() = landscapeTap(frame = true, twice = true)

    private fun landscapeTap(frame: Boolean, twice: Boolean = false) = scene(
        canvas = Size(800f, 450f), touchArea = TrackpadViewportArea(right = 0.91f),
    ) {
        area.value = DesktopMouseArea(0f, 0f, 800f, 450f, 0f, 0f, 728f, 436f)
        view = view.copy(zoom = 2f)
        idle()
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 400f, y = 431f)
        idle(1500)
        val row = 1f - (436f / 450f - 0.5f) / 2f
        assertEquals(row, view.panY, 0.0001f)
        repeat(if (twice) 2 else 1) {
            dispatch(MotionEvent.ACTION_DOWN, 400f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 225f, frame = frame)
            assertEquals(row, view.panY, 0.0001f)
            dispatch(MotionEvent.ACTION_UP, 400f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 225f)
            assertEquals(row, view.panY, 0.0001f)
        }
        val clicks = sent.filterIsInstance<MouseButton>()
        assertEquals(if (twice) listOf(1, 2) else listOf(1), clicks.map { it.clicks })
        for (tap in clicks) {
            assertEquals(RemoteDesktopMouseAction.CLICK, tap.action)
            assertEquals(0.5, requireNotNull(tap.x), 0.0001)
            assertEquals(row.toDouble(), requireNotNull(tap.y), 0.0001)
        }
        view = view.applyDirectPan(0f, 0.1f)
        idle()
        assertFalse(view.area.exactVerticalBounds)
        assertEquals(row - 0.05f, view.panY, 0.0001f)
    }

    @Test
    fun fingerDragStartsWhereItLandedAfterMousePanningToTheTaskbar() = taskbarDrag(frame = true)

    @Test
    fun taskbarDragCanLiftBeforeRecomposition() = taskbarDrag(frame = false)

    private fun taskbarDrag(frame: Boolean) = scene(keyboard = true) {
        view = view.copy(zoom = 2f, cursorY = 0.675f)
        idle()
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 200f, y = 295f)
        idle(1500)
        assertEquals(68f, lift, 0.001f)
        assertEquals(0.79f, view.panY, 0.0001f)
        sent.clear()
        fun finger(action: Int, x: Float) = dispatch(
            action, x, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 100f,
            frame = frame || action == MotionEvent.ACTION_UP,
        )
        finger(MotionEvent.ACTION_DOWN, 100f)
        assertEquals(68f, lift, 0.001f)
        assertEquals(0.79f, view.panY, 0.0001f)
        finger(MotionEvent.ACTION_MOVE, 160f)
        if (frame) idle(120)
        finger(MotionEvent.ACTION_MOVE, 180f)
        finger(MotionEvent.ACTION_UP, 180f)
        val edges = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP), edges.map { it.action })
        assertEquals(0.375, requireNotNull(edges.first().x), 0.0001)
        assertEquals(0.475, requireNotNull(edges.last().x), 0.0001)
        for (edge in edges) assertEquals(0.75, requireNotNull(edge.y), 0.0001)
        val moves = sent.filterIsInstance<MouseMove>()
        assertEquals(3, moves.size)
        for ((move, x) in moves.zip(listOf(0.375, 0.45, 0.475))) {
            assertEquals(x, move.x, 0.0001)
            assertEquals(0.75, move.y, 0.0001)
        }
        finger(MotionEvent.ACTION_DOWN, 240f)
        finger(MotionEvent.ACTION_UP, 240f)
        val tap = sent.filterIsInstance<MouseButton>().last()
        assertEquals(RemoteDesktopMouseAction.CLICK, tap.action)
        assertEquals(0.55, requireNotNull(tap.x), 0.0001)
        assertEquals(0.75, requireNotNull(tap.y), 0.0001)
    }

    @Test
    fun firstMousePressAfterTouchKeepsTheLiftAndReleasesAtTheSamePoint() = scene(
        keyboard = true, touchArea = TrackpadViewportArea(right = 0.8f),
    ) {
        // Touch can pan up to the side toolbar. A mouse can also use the strip it vacated.
        view = view.copy(zoom = 2f, panX = 0.8f)
        idle()
        dispatch(MotionEvent.ACTION_DOWN, 200f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 295f)
        dispatch(MotionEvent.ACTION_UP, 200f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3, y = 295f)
        assertEquals(23f, lift, 0.001f)
        sent.clear()
        dispatch(MotionEvent.ACTION_DOWN, 100f, MotionEvent.BUTTON_PRIMARY, y = 150f)
        assertTrue(screenInput.mousePointing)
        assertEquals(23f, lift, 0.001f)
        assertEquals(0.8f, view.panX, 0.0001f)
        assertEquals(0.5f, view.panY, 0.0001f)
        val atPress = view
        dispatch(MotionEvent.ACTION_UP, 100f, y = 150f)
        val edges = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP), edges.map { it.action })
        assertEquals(0.675, requireNotNull(edges.first().x), 0.0001)
        assertEquals(0.46625, requireNotNull(edges.first().y), 0.0001)
        // UP uses the current position. Nothing may move the pointer between the two edges.
        assertEquals(sent.indexOf(edges.first()) + 1, sent.indexOf(edges.last()))
        assertEquals(atPress, view)
        assertEquals(23f, lift, 0.001f)
    }

    @Test
    fun theKeyboardMayShiftThePictureWhileTheStationaryMouseKeepsPanning() = scene {
        view = view.copy(zoom = 2f)
        area.value = area.value.copy(clearBottom = 300f)
        idle()
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 200f, y = 295f)
        val before = view.panY
        area.value = area.value.copy(top = -23f)
        fun atLimit(pointerY: Float, desktopY: Float, edgeY: Float) {
            idle(1500)
            assertTrue(surface.overPicture)
            fun project(y: Float) = area.value.top + area.value.height *
                view.desktopToViewportNormalized(view.cursorX, y).second
            assertEquals(edgeY, project(desktopY), 0.001f)
            assertEquals(pointerY, project(view.cursorY), 0.001f)
            assertEquals(view.cursorY.toDouble(), sent.filterIsInstance<MouseMove>().last().y, 0.0001)
            val count = sent.size
            idle(200)
            assertEquals(count, sent.size)
        }
        atLimit(295f, 1f, 300f)
        assertTrue(view.panY > before)
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 200f, y = 5f)
        atLimit(5f, 0f, 0f)

        area.value = area.value.copy(top = 0f, clearBottom = 400f)
        atLimit(5f, 0f, 0f)
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 200f, y = 395f)
        atLimit(395f, 1f, 400f)
    }

    @Test
    fun edgeDragAndOneWheelNotchKeepPanningAtTheLatestPoint() = scene {
        view = view.copy(zoom = 3f)
        dispatch(MotionEvent.ACTION_DOWN, 384f, MotionEvent.BUTTON_SECONDARY, y = 120f)
        dispatch(MotionEvent.ACTION_MOVE, 384f, MotionEvent.BUTTON_SECONDARY, y = 170f)
        val drag = view.panX
        idle(160)
        assertTrue(view.panX > drag)
        dispatch(MotionEvent.ACTION_MOVE, 387f, MotionEvent.BUTTON_SECONDARY, y = 230f)
        val next = view.panX
        idle(160)
        assertTrue(view.panX > next)
        assertEquals(230f, view.desktopToViewportNormalized(view.cursorX, view.cursorY).second * 400f, 0.001f)
        dispatch(MotionEvent.ACTION_UP, 387f, y = 230f)
        dispatch(MotionEvent.ACTION_SCROLL, 387f, y = 250f)
        assertEquals(1, sent.filterIsInstance<Wheel>().size)
        val wheel = view.panX
        val count = sent.size
        idle(160)
        assertTrue(view.panX > wheel)
        assertTrue(sent.drop(count).all { it is MouseMove })
        assertEquals(250f, view.desktopToViewportNormalized(view.cursorX, view.cursorY).second * 400f, 0.001f)
        assertEquals(listOf(DOWN, UP), sent.filterIsInstance<MouseButton>().map { it.action })
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 200f)
        val stopped = sent.size
        idle(300)
        assertEquals(stopped, sent.size)
    }

    @Test
    fun resizingUnderAStationaryDragCanStartAndStopPanningWithoutReleasingIt() = scene {
        view = view.copy(zoom = 2f)
        dispatch(MotionEvent.ACTION_DOWN, 295f, MotionEvent.BUTTON_SECONDARY)
        area.value = area.value.copy(width = 300f, clearRight = 300f)
        idle(100)
        assertTrue(view.panX > 0.5f)
        area.value = area.value.copy(width = 400f, clearRight = 400f)
        idle()
        val stopped = view.panX
        idle(250)
        assertEquals(stopped, view.panX, 0f)
        assertTrue(surface.overPicture)
        area.value = area.value.copy(left = 350f, width = 40f)
        idle()
        assertFalse(surface.overPicture)
        assertEquals(listOf(DOWN), sent.filterIsInstance<MouseButton>().map { it.action })
        dispatch(MotionEvent.ACTION_UP, 295f)
        assertEquals(listOf(DOWN, UP), sent.filterIsInstance<MouseButton>().map { it.action })
    }

    @Test
    fun splitScreenNarrowThenWideRestoresStationaryMouseAndEdgePanUnlessReallyLeft() = scene {
        // Stationary mouse at x=350 in 400px wide picture -> narrow to 300px -> widen to 500px -> click lands at 350/500 = 0.7.
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 350f)
        assertEquals(MouseMove(0.875, 0.5), sent.last())
        area.value = DesktopMouseArea(0f, 0f, 300f, 400f, 0f, 0f, 300f, 400f)
        idle()
        assertFalse(surface.overPicture)
        assertFalse(screenInput.mousePointing)
        val whileOutside = sent.size
        dispatch(MotionEvent.ACTION_SCROLL, 350f)
        assertEquals(whileOutside, sent.size)
        area.value = DesktopMouseArea(0f, 0f, 500f, 400f, 0f, 0f, 500f, 400f)
        idle()
        assertTrue(surface.overPicture)
        assertTrue(screenInput.mousePointing)
        val move = sent.last() as MouseMove
        assertEquals(0.7, move.x, 0.0001)
        assertEquals(0.5, move.y, 0.0001)
        assertEquals(whileOutside + 1, sent.size)
        dispatch(MotionEvent.ACTION_DOWN, 350f, MotionEvent.BUTTON_PRIMARY)
        dispatch(MotionEvent.ACTION_UP, 350f)
        val down = sent.filterIsInstance<MouseButton>().first { it.action == DOWN }
        assertEquals(0.7, requireNotNull(down.x), 0.0001)
        assertEquals(0.5, requireNotNull(down.y), 0.0001)

        // Near a zoomed edge: narrow stops panning, widening back resumes edge panning.
        area.value = DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f)
        view = TrackpadViewportState(zoom = 2f)
        idle()
        dispatch(MotionEvent.ACTION_HOVER_MOVE, 395f)
        assertTrue(view.panX > 0.5f && view.panX < 0.75f)
        area.value = DesktopMouseArea(0f, 0f, 300f, 400f, 0f, 0f, 300f, 400f)
        idle()
        assertFalse(surface.overPicture)
        val stoppedPan = view.panX
        assertTrue(stoppedPan < 0.75f)
        idle(200)
        assertEquals(stoppedPan, view.panX, 0f)
        area.value = DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f)
        idle(160)
        assertTrue(surface.overPicture)
        assertTrue(view.panX > stoppedPan)

        // Dragging while the window narrows past the pointer releases once on the visible point.
        sent.clear()
        area.value = DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f)
        view = TrackpadViewportState()
        idle()
        dispatch(MotionEvent.ACTION_DOWN, 340f, MotionEvent.BUTTON_PRIMARY)
        area.value = DesktopMouseArea(0f, 0f, 300f, 400f, 0f, 0f, 300f, 400f)
        idle()
        assertFalse(surface.overPicture)
        assertEquals(listOf(DOWN), sent.filterIsInstance<MouseButton>().map { it.action })
        dispatch(MotionEvent.ACTION_UP, 340f)
        val dragButtons = sent.filterIsInstance<MouseButton>()
        assertEquals(listOf(DOWN, UP), dragButtons.map { it.action })
        assertNull(dragButtons.last().x)
        assertNull(dragButtons.last().y)

        // Hover exit, finger touch, or unplugging while outside prevents layout recovery.
        for ((index, reason) in listOf("exit", "touch", "unplug").withIndex()) {
            val px = 350f + index * 10f
            area.value = DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f)
            view = TrackpadViewportState()
            idle()
            surface.devices(setOf(2))
            dispatch(MotionEvent.ACTION_HOVER_MOVE, px)
            assertTrue(reason, surface.overPicture)
            assertTrue(reason, screenInput.mousePointing)
            area.value = DesktopMouseArea(0f, 0f, 300f, 400f, 0f, 0f, 300f, 400f)
            idle()
            assertFalse(reason, surface.overPicture)
            when (reason) {
                "exit" -> dispatch(MotionEvent.ACTION_HOVER_EXIT, px)
                "touch" -> {
                    dispatch(MotionEvent.ACTION_DOWN, 100f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
                    dispatch(MotionEvent.ACTION_UP, 100f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
                }
                "unplug" -> surface.removed(2)
            }
            val afterLeave = sent.size
            area.value = DesktopMouseArea(0f, 0f, 500f, 400f, 0f, 0f, 500f, 400f)
            idle()
            assertFalse(reason, surface.overPicture)
            assertFalse(reason, screenInput.mousePointing)
            assertEquals(reason, afterLeave, sent.size)
        }
    }

    @Test
    fun changingDisplaysDropsTheStationaryMouseAndItsPan() = scene {
        view = view.copy(zoom = 2f)
        dispatch(MotionEvent.ACTION_DOWN, 395f, MotionEvent.BUTTON_SECONDARY)
        display.value = 1
        idle()
        assertFalse(surface.overPicture)
        assertEquals(listOf(DOWN, UP), sent.filterIsInstance<MouseButton>().map { it.action })
        val after = sent.size
        area.value = area.value.copy(top = -10f)
        idle(300)
        assertEquals(after, sent.size)
    }

    @Test
    fun aMovingCanvasReprojectsTheWindowPointButCannotTakeItBackFromTouch() = scene {
        dispatch(MotionEvent.ACTION_HOVER_ENTER, 200f)
        surface.origin = origin + Offset(40f, 0f)
        assertEquals(0.4f, view.cursorX, 0.0001f)
        surface.origin = origin
        dispatch(MotionEvent.ACTION_DOWN, 200f, MotionEvent.BUTTON_SECONDARY)
        dispatch(MotionEvent.ACTION_CANCEL, 200f)
        dispatch(MotionEvent.ACTION_DOWN, 300f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
        dispatch(MotionEvent.ACTION_UP, 300f, tool = MotionEvent.TOOL_TYPE_FINGER, device = 3)
        surface.origin = origin + Offset(40f, 0f)
        surface.point(Kind.ENTER, 0, 160f, 200f, SystemClock.uptimeMillis())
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
    fun classifiedSwipeStaysInTheOriginalPaneEvenWhenTheContactLeavesThePicture() = scene {
        fun swipe(action: Int, x: Float, y: Float, dx: Float = 0f, dy: Float = 0f) =
            dispatch(action, x, tool = MotionEvent.TOOL_TYPE_FINGER, touchpad = true, y = y,
                classification = MotionEvent.CLASSIFICATION_TWO_FINGER_SWIPE, distance = Offset(dx, dy))
        swipe(MotionEvent.ACTION_DOWN, 100f, 195f)
        swipe(MotionEvent.ACTION_MOVE, 75f, 225f, 25f, -30f)
        swipe(MotionEvent.ACTION_MOVE, 50f, 425f, 25f, -200f)
        swipe(MotionEvent.ACTION_UP, 50f, 425f)
        val wheels = sent.filterIsInstance<Wheel>()
        assertEquals(2, wheels.size)
        assertEquals(96.0, wheels.sumOf { it.deltaX }, 0.0)
        assertEquals(-441.0, wheels.sumOf { it.deltaY }, 0.0)
        for (wheel in wheels) {
            assertEquals(0.25, requireNotNull(wheel.x), 0.0001)
            assertEquals(0.4875, requireNotNull(wheel.y), 0.0001)
        }
        assertTrue(surface.overPicture)
        dispatch(MotionEvent.ACTION_SCROLL, 300f)
        assertEquals(Wheel(-40.0, -40.0, 0.75, 0.5), sent.filterIsInstance<Wheel>().last())
        swipe(MotionEvent.ACTION_DOWN, 200f, 300f)
        swipe(MotionEvent.ACTION_MOVE, 200f, 320f, dy = -20f)
        swipe(MotionEvent.ACTION_CANCEL, 200f, 320f)
        assertEquals(0.75, requireNotNull(sent.filterIsInstance<Wheel>().last().y), 0.0001)
    }

    private fun fractionalSwipe(afterFraction: () -> Unit) {
        fun swipe(action: Int, y: Float, dy: Float) =
            dispatch(action, 100f, tool = MotionEvent.TOOL_TYPE_FINGER, touchpad = true, y = y,
                classification = MotionEvent.CLASSIFICATION_TWO_FINGER_SWIPE, distance = Offset(0f, dy))
        swipe(MotionEvent.ACTION_DOWN, 200f, 0f)
        swipe(MotionEvent.ACTION_MOVE, 200.25f, -0.25f)
        afterFraction()
        swipe(MotionEvent.ACTION_MOVE, 201f, -0.75f)
        swipe(MotionEvent.ACTION_UP, 201f, 0f)
    }

    @Test
    fun aOneShotModifierWaitsForTheFirstWholeWheelUnit() = scene {
        sticky = sticky.onTap(RemoteDesktopModifier.SHIFT)
        fractionalSwipe {
            assertTrue(sent.none { it is Key || it is Wheel })
            assertEquals(listOf(RemoteDesktopModifier.SHIFT), armed)
        }
        assertEquals(listOf(
            Key("ShiftLeft", RemoteDesktopKeyAction.DOWN), Wheel(0.0, -1.0, 0.25, 0.5),
            Key("ShiftLeft", RemoteDesktopKeyAction.UP),
        ), sent.filter { it is Key || it is Wheel })
        assertTrue(armed.isEmpty())
    }

    @Test
    fun classifiedPinchKeepsTheDesktopPointUnderTheTwoFingerCenter() = scene {
        fun pinch(action: Int, spread: Float, scale: Float = 1f, two: Boolean = true) =
            dispatch(action, 150f - spread, tool = MotionEvent.TOOL_TYPE_FINGER, touchpad = true, pinch = scale,
                y = 250f - spread, classification = MotionEvent.CLASSIFICATION_PINCH,
                second = if (two) Offset(150f + spread, 250f + spread) else null)
        val second = 1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT
        pinch(MotionEvent.ACTION_DOWN, 20f, two = false)
        pinch(MotionEvent.ACTION_POINTER_DOWN or second, 20f)
        pinch(MotionEvent.ACTION_MOVE, 40f, 2f)
        pinch(MotionEvent.ACTION_POINTER_UP or second, 40f)
        pinch(MotionEvent.ACTION_UP, 40f, two = false)
        assertEquals(2f, view.zoom, 0.0001f)
        val focus = view.desktopToViewportNormalized(150f / 400f, 250f / 400f)
        assertEquals(150f, focus.first * 400f, 0.001f)
        assertEquals(250f, focus.second * 400f, 0.001f)
        assertTrue(sent.none { it is MouseButton || it is Wheel })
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
