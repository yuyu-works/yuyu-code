package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.DesktopMouseArea
import com.anzhiyu.yuyucode.kit.model.DesktopMouseWheel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse.Kind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.CLICK
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.DOWN
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.UP
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.LEFT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.RIGHT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopMouseInputTest {
    private val area = DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f)
    private val view = TrackpadViewportState()
    private val sent = mutableListOf<RemoteDesktopInputEvent>()
    private val picture = RemoteDesktopInput.Source.PICTURE

    private fun RemoteDesktopInput.mouseAt(x: Float, mask: Int, kind: Kind = Kind.BUTTON) =
        mouse.handle(kind, mask, x, 200f, 10, view, area, true, takesClicks())

    @Test
    fun keyboardFinishesTheReleasedClickBeforeReleasingKeysInReverseOrder() = runTest {
        val h = createHarness()
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            renderVideo(session)
            val input = RemoteDesktopInput(this, { false }, controller::sendScreenInput)
            val ctrl = Key("ControlLeft", RemoteDesktopKeyAction.DOWN)
            val shift = Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
            input.send(ctrl)
            input.send(shift)
            input.keyDown(LEFT, emptyList(), 0)
            input.keyUp(LEFT, 10)
            val expected = listOf(
                ctrl, shift, MouseButton(LEFT, CLICK),
                shift.copy(action = RemoteDesktopKeyAction.UP), ctrl.copy(action = RemoteDesktopKeyAction.UP),
            )
            repeat(2) {
                input.openKeyboard(controller::releasePhysicalKeys) {
                    val inputs = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
                    assertEquals(expected, inputs.map { it.event })
                }
            }
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun fingerDownMouseMovesFingerUpOnlyReleasesItsButton() = runTest {
        val input = RemoteDesktopInput(this, { true }) { sent += it }
        input.press(LEFT, picture, x = 0.25, y = 0.5)
        input.mouseAt(300f, 0, Kind.MOVE)
        input.release(LEFT, picture, x = 0.25, y = 0.5)
        assertEquals(listOf(
            MouseButton(LEFT, DOWN, 0.25, 0.5, clicks = 1),
            MouseMove(0.75, 0.5), MouseButton(LEFT, UP, clicks = 1),
        ), sent)
    }

    @Test
    fun mouseDownFingerMovesMouseUpOnlyReleasesItsButton() = runTest {
        val input = RemoteDesktopInput(this, { true }) { sent += it }
        input.mouseAt(100f, 2)
        input.send(MouseMove(0.75, 0.5))
        input.mouseAt(100f, 0)
        assertEquals(listOf(
            MouseButton(RIGHT, DOWN, 0.25, 0.5, clicks = 1),
            MouseMove(0.75, 0.5), MouseButton(RIGHT, UP, clicks = 1),
        ), sent)
    }

    @Test
    fun unplugDoesNotReleaseTheFingersButtonOrChangeItsMode() = runTest {
        val input = RemoteDesktopInput(this, { false }) { sent += it }
        input.press(LEFT, picture, x = 0.75, y = 0.25)
        input.mouseAt(100f, 1)
        assertEquals(MouseMove(0.25, 0.5), sent.last())
        input.mouseAt(100f, 3)
        input.mouse.reset()
        assertEquals(listOf(LEFT to DOWN, RIGHT to DOWN, RIGHT to UP),
            sent.filterIsInstance<MouseButton>().map { it.button to it.action })
        input.release(LEFT, picture)
        assertEquals(MouseButton(LEFT, UP), sent.last())
        assertFalse(input.keyHeld)
    }

    @Test
    fun noMouseUntilRenderedAndRevocationWinsBeforePageConsumption() = runTest {
        val h = createHarness()
        val controller = h.controller
        val input = RemoteDesktopInput(this, { false }, controller::sendInput)
        try {
            controller.start()
            runCurrent()
            val first = requireNotNull(h.transport).openedSessions.single()
            fun events() = first.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            fun act() {
                for (kind in listOf(Kind.MOVE, Kind.SCROLL, Kind.BUTTON)) {
                    input.mouse.handle(kind, if (kind == Kind.BUTTON) 2 else 0, 100f, 200f, 0, view, area,
                        controller.acceptsPointer, false, wheel = DesktopMouseWheel(1f, 0f, 1f, 1f, false))
                }
            }
            bringToLive(first, RemoteDesktopRouteKind.DIRECT)
            act()
            assertTrue(events().isEmpty())
            assertFalse(input.mouse.overPicture)
            renderVideo(first)
            act()
            assertEquals(DOWN, (events().last() as MouseButton).action)
            first.sentMessages.clear()
            first.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(first.viewerId, RemoteDesktopMode.VIEW, null),
            ))
            assertFalse(controller.acceptsPointer)
            act()
            runCurrent()
            input.mouse.reset()
            assertEquals(listOf(MouseButton(RIGHT, UP)), events())
            assertFalse(input.mouse.overPicture)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun controllerPauseAndLateMouseReleaseCannotReleaseTwice() = runTest {
        val h = createHarness()
        val controller = h.controller
        val input = RemoteDesktopInput(this, { false }, controller::sendScreenInput)
        try {
            controller.start()
            runCurrent()
            val first = requireNotNull(h.transport).openedSessions.single()
            bringToLive(first, RemoteDesktopRouteKind.DIRECT)
            renderVideo(first)
            input.mouseAt(100f, 2)
            controller.setLifecyclePaused(true)
            input.mouse.reset()
            controller.setLifecyclePaused(false)
            runCurrent()
            input.mouseAt(100f, 0)
            val events = first.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
            assertEquals(listOf(RIGHT to DOWN, RIGHT to UP),
                events.map { it.event }.filterIsInstance<MouseButton>().map { it.button to it.action })
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun cursorAndKeysRespectThePictureAndTheUsersChoice() {
        for (mode in RemoteDesktopTouchMode.entries) {
            for (included in listOf(false, true)) {
                for (visible in listOf(false, true)) {
                    fun show(live: Boolean = true, control: Boolean = true, over: Boolean = true) =
                        drawsPointer(live, mode, control, false, visible, included, mouseOver = over)
                    assertEquals(!(included && visible), show(), "$mode included=$included visible=$visible")
                    assertFalse(show(live = false))
                    assertEquals(visible && !included, show(control = false))
                    assertEquals(mode == RemoteDesktopTouchMode.TRACKPAD && !(included && visible), show(over = false))
                }
            }
        }
        assertFalse(mouseKeysVisible(preferred = true, connected = true))
        assertTrue(mouseKeysVisible(preferred = true, connected = false))
        assertFalse(mouseKeysVisible(preferred = false, connected = false))
    }
}
