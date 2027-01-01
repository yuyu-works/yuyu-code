package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Wheel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse.Kind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.DOUBLE_CLICK
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.DOWN
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction.UP
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.LEFT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.MIDDLE
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton.RIGHT
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopMouseTest {
    private val sent = mutableListOf<RemoteDesktopInputEvent>()
    private val mouse = RemoteDesktopMouse { sent += it }
    private var viewport = TrackpadViewportState()
    private var area = DesktopMouseArea(100f, 50f, 800f, 400f, 0f, 0f, 1000f, 500f)
    private val buttons get() = sent.filterIsInstance<MouseButton>()

    private fun point(
        kind: Kind, mask: Int = 0, x: Float = 300f, y: Float = 350f, time: Long = 0L,
        enabled: Boolean = true, clicks: Boolean = true, wheel: DesktopMouseWheel? = null,
        modifiers: List<RemoteDesktopModifier> = emptyList(),
    ) {
        viewport = mouse.handle(kind, mask, x, y, time, viewport, area, enabled, clicks, modifiers, wheel)
    }

    @Test
    fun hoverTargetsTheZoomedPictureAfterAWindowResize() {
        point(Kind.MOVE)
        assertEquals(listOf(MouseMove(0.25, 0.75)), sent)
        assertTrue(mouse.overPicture)
        viewport = viewport.copy(zoom = 2f, panX = 0.625f, panY = 0.375f)
        point(Kind.MOVE)
        assertEquals(MouseMove(0.5, 0.5), sent.last())
        area = DesktopMouseArea(0f, 0f, 600f, 350f, 0f, 0f, 560f, 350f)
        point(Kind.MOVE, y = 175f)
        assertEquals(MouseMove(0.625, 0.375), sent.last())
        assertEquals(0.625f, viewport.cursorX)
        point(Kind.MOVE, x = 565f, y = 175f)
        assertFalse(mouse.overPicture)
        assertEquals(3, sent.size)
    }

    @Test
    fun blackBarsExitReadOnlyAndUnavailablePictureLeaveTheSystemPointerAlone() {
        point(Kind.MOVE, x = 90f)
        point(Kind.BUTTON, 1, y = 451f)
        point(Kind.MOVE, 1)
        point(Kind.BUTTON)
        assertTrue(buttons.isEmpty())
        point(Kind.EXIT)
        assertFalse(mouse.overPicture)
        sent.clear()
        point(Kind.MOVE, enabled = false)
        point(Kind.BUTTON, 2, enabled = false)
        point(Kind.SCROLL, enabled = false, wheel = DesktopMouseWheel(1f, 1f, 64f, 64f, false))
        assertFalse(mouse.overPicture)
        assertTrue(sent.isEmpty())
    }

    @Test
    fun rightDragMiddleChordAndReleaseOutsideNeverClickLeft() {
        point(Kind.BUTTON, 2)
        point(Kind.MOVE, 2, x = 500f, time = 1500)
        assertEquals(MouseMove(0.5, 0.75), sent.last())
        point(Kind.BUTTON, 6, x = 500f)
        point(Kind.BUTTON, 6, x = 500f)
        point(Kind.BUTTON, 4, x = 500f)
        point(Kind.EXIT, 4)
        assertFalse(mouse.overPicture)
        point(Kind.BUTTON, x = 1200f)
        assertEquals(listOf(RIGHT to DOWN, MIDDLE to DOWN, RIGHT to UP, MIDDLE to UP),
            buttons.map { it.button to it.action })
        assertNull(buttons.last().x)
    }

    @Test
    fun aSecondButtonHasItsOwnEdgesAndDisconnectEndsExactlyWhatRemains() {
        point(Kind.BUTTON, 1)
        point(Kind.BUTTON, 3)
        point(Kind.BUTTON, 2)
        mouse.reset()
        mouse.reset()
        point(Kind.BUTTON)
        assertEquals(listOf(LEFT to DOWN, RIGHT to DOWN, LEFT to UP, RIGHT to UP),
            buttons.map { it.button to it.action })
        assertFalse(mouse.overPicture)
    }

    @Test
    fun synthesizedEnterCannotConsumeTheFirstPress() {
        point(Kind.ENTER, 2)
        point(Kind.BUTTON, 2)
        point(Kind.BUTTON)
        assertEquals(listOf(RIGHT to DOWN, RIGHT to UP), buttons.map { it.button to it.action })
    }

    @Test
    fun modernClicksStayPairedAndOldComputersSeeOnlyExistingFields() {
        repeat(3) {
            point(Kind.EXIT)
            point(Kind.BUTTON, 1, time = it * 200L)
            point(Kind.BUTTON, time = it * 200L + 50)
        }
        assertEquals(listOf(1, 1, 2, 2, 3, 3), buttons.map { it.clicks })
        point(Kind.BUTTON, 1, x = 740f, time = 650)
        assertEquals(1, buttons.last().clicks)
        mouse.reset()
        sent.clear()
        repeat(2) {
            point(Kind.BUTTON, 1, clicks = false)
            point(Kind.BUTTON, clicks = false)
        }
        assertEquals(listOf(DOWN, UP, DOWN, UP, DOUBLE_CLICK), buttons.map { it.action })
        assertTrue(buttons.all { "clicks" !in it.toJson() })
    }

    @Test
    fun endingTheClicksStartsTheNextOneOverButKeepsAPressThatIsStillDown() {
        fun down(time: Long, clicks: Boolean) = point(Kind.BUTTON, 1, time = time, clicks = clicks)
        fun up(time: Long, clicks: Boolean) = point(Kind.BUTTON, time = time, clicks = clicks)
        for (clicks in listOf(true, false)) {
            mouse.reset()
            sent.clear()
            down(0, clicks)
            up(50, clicks)
            mouse.endClicks()
            down(100, clicks)
            mouse.endClicks()
            up(150, clicks)
            if (clicks) assertEquals(listOf(1, 1, 1, 1), buttons.map { it.clicks })
            else assertEquals(listOf(DOWN, UP, DOWN, UP), buttons.map { it.action })
            down(200, clicks)
            up(250, clicks)
            if (clicks) assertEquals(listOf(2, 2), buttons.takeLast(2).map { it.clicks })
            else assertEquals(listOf(DOWN, UP, DOUBLE_CLICK), buttons.takeLast(3).map { it.action })
        }
    }

    @Test
    fun legacyTapToleratesJitterButNeverRejoinsADragOrMovingPicture() {
        fun down() = point(Kind.BUTTON, 1, clicks = false)
        fun up() = point(Kind.BUTTON, clicks = false)
        fun move(dx: Float) = point(Kind.MOVE, 1, x = 300f + dx, clicks = false)
        down()
        move(0.5f)
        up()
        down()
        move(1f)
        up()
        assertEquals(listOf(DOWN, UP, DOWN, UP, DOUBLE_CLICK), buttons.map { it.action })
        sent.clear()
        down()
        up()
        down()
        // Each step is small. The total distance from the press decides if this was a drag.
        for (x in 1..5) move(x.toFloat())
        move(0f)
        up()
        down()
        up()
        down()
        area = area.copy(top = area.top - 1f)
        viewport = mouse.relayout(300f, 350f, viewport, area)
        up()
        assertTrue(buttons.none { it.action == DOUBLE_CLICK })
    }

    @Test
    fun legacyMacAllowsFourDpOnEitherPressButNeverRejoinsADrag() {
        area = area.copy(mac = true)
        fun click(time: Long, dx: Float, duration: Long) {
            point(Kind.BUTTON, 1, time = time, clicks = false)
            point(Kind.MOVE, 1, x = 300f + dx, time = time + 20, clicks = false)
            if (dx > 4f) point(Kind.MOVE, 1, time = time + 40, clicks = false)
            point(Kind.BUTTON, x = if (dx > 4f) 300f else 300f + dx, time = time + duration, clicks = false)
        }
        for (first in listOf(true, false)) {
            for ((dx, duration) in listOf(3f to 420L, 4f to 420L, 5f to 80L, 3f to 421L)) {
                mouse.reset()
                sent.clear()
                if (first) click(0, dx, duration) else click(0, 0f, 80)
                if (first) click(duration + 100, 0f, 80) else click(180, dx, duration)
                val expected = if (dx <= 4f && duration <= 420) listOf(DOUBLE_CLICK) else emptyList()
                assertEquals(listOf(DOWN, UP, DOWN, UP) + expected, buttons.map { it.action })
                assertTrue(buttons.all { it.clicks == null })
                click(1500, 0f, 80)
                click(1680, 0f, 80)
                assertEquals(DOUBLE_CLICK, buttons.last().action)
            }
        }
    }

    @Test
    fun legacyPairsRestartAfterAWheelAnotherButtonOrACancel() {
        fun click(mask: Int = 1) {
            point(Kind.BUTTON, mask, clicks = false)
            point(Kind.BUTTON, clicks = false)
        }
        click()
        point(Kind.SCROLL, clicks = false, wheel = DesktopMouseWheel(0f, 1f, 40f, 40f, false))
        click()
        click(2)
        click(2)
        click()
        point(Kind.BUTTON, 1, clicks = false)
        mouse.cancel()
        assertTrue(buttons.none { it.action == DOUBLE_CLICK })
        sent.clear()
        repeat(4) { click() }
        assertEquals(List(2) { listOf(DOWN, UP, DOWN, UP, DOUBLE_CLICK) }.flatten(), buttons.map { it.action })
    }

    @Test
    fun bothWheelAxesUseNotchesOrContinuousSystemDistanceAtThePointer() {
        val notches = DesktopMouseWheel(1f, -2f, 48f, 64f, false)
        point(Kind.SCROLL, wheel = notches)
        assertEquals(Wheel(40.0, -80.0, 0.25, 0.75), sent.last())
        val display = RemoteDesktopDisplay(1, 0, "Main", 3200, 1600, 2.0)
        area = area.copy(display = display, mac = true)
        point(Kind.SCROLL, wheel = notches)
        assertEquals(Wheel(96.0, -256.0, 0.25, 0.75), sent.last())
        area = area.copy(mac = false)
        viewport = viewport.copy(zoom = 2f)
        repeat(4) { point(Kind.SCROLL, wheel = DesktopMouseWheel(0.125f, -0.25f, 10f, 10f, true)) }
        val steps = sent.filterIsInstance<Wheel>().drop(2)
        assertEquals(2.0, steps.sumOf { it.deltaX })
        assertEquals(-4.0, steps.sumOf { it.deltaY })
        assertEquals(0.375, steps.last().x)
        val count = sent.size
        mouse.step(viewport, area, 0.02f)
        assertEquals(count, sent.size)
    }

    @Test
    fun modifiedScrollEndsBeforeTheNextClick() {
        val modifiers = listOf(RemoteDesktopModifier.CTRL, RemoteDesktopModifier.SHIFT)
        point(Kind.SCROLL, wheel = DesktopMouseWheel(0f, 1f, 60f, 60f, false), modifiers = modifiers)
        assertEquals(listOf(
            Key("ControlLeft", RemoteDesktopKeyAction.DOWN), Key("ShiftLeft", RemoteDesktopKeyAction.DOWN),
            Wheel(0.0, 40.0, 0.25, 0.75),
            Key("ShiftLeft", RemoteDesktopKeyAction.UP), Key("ControlLeft", RemoteDesktopKeyAction.UP),
        ), sent)
        point(Kind.BUTTON, 1, modifiers = listOf(RemoteDesktopModifier.META))
        assertEquals(listOf(RemoteDesktopModifier.META), buttons.single().modifiers)
        assertEquals(1, buttons.single().clicks)
    }

    @Test
    fun stationaryEdgeMovesFasterNearTheEdgeAndStopsAtTheLimit() {
        viewport = viewport.copy(zoom = 2f)
        area = area.copy(left = 0f, top = 0f, clearRight = 800f, clearBottom = 400f)
        fun step(x: Float): Float {
            viewport = viewport.copy(panX = 0.5f)
            point(Kind.MOVE, x = x, y = 200f)
            return mouse.step(viewport, area, 0.016f).panX
        }
        assertEquals(0.5f, step(776f))
        val slow = step(780f)
        assertTrue(slow > 0.5f)
        assertTrue(step(799f) > slow)
        repeat(300) { viewport = mouse.step(viewport, area, 0.016f) }
        assertEquals(0.75f, viewport.panX)
        val count = sent.size
        assertEquals(viewport, mouse.step(viewport, area, 0.016f))
        assertEquals(count, sent.size)
        assertEquals(799f, viewport.desktopToViewportNormalized(viewport.cursorX, viewport.cursorY).first * 800, 0.01f)
    }

    @Test
    fun keyboardBoundsKeepTheStationaryPointerAtBothVisibleEdges() {
        for (zoom in listOf(2f, 1.05f)) {
            viewport = TrackpadViewportState(zoom = zoom)
            area = DesktopMouseArea(0f, 0f, 800f, 450f, 0f, 0f, 800f, 450f)
            point(Kind.MOVE, x = 400f, y = 100f)
            area = area.copy(clearBottom = 250f)
            viewport = mouse.relayout(400f, 100f, viewport, area)
            fun project(y: Float) = area.top + area.height * viewport.desktopToViewportNormalized(0.5f, y).second
            fun pan(pointer: Float, desktop: Float, edge: Float) {
                point(Kind.MOVE, x = 400f, y = pointer)
                repeat(120) {
                    viewport = mouse.step(viewport, area, 0.016f)
                    assertEquals(pointer, project(viewport.cursorY), 0.001f)
                }
                assertEquals(edge, project(desktop), 0.001f)
                val count = sent.size
                repeat(10) { assertEquals(viewport, mouse.step(viewport, area, 0.016f)) }
                assertEquals(count, sent.size)
            }
            pan(245f, 1f, 250f)
            pan(5f, 0f, 0f)
            pan(245f, 1f, 250f)
            area = area.copy(clearBottom = 450f)
            viewport = mouse.relayout(400f, 245f, viewport, area)
            assertEquals(245f, project(viewport.cursorY), 0.001f)
            pan(445f, 1f, 450f)
        }
    }

    @Test
    fun relayoutReaimsThePointerWithoutChangingButtonOwnershipOrWakingAnOldMouse() {
        point(Kind.BUTTON, 2)
        val active = mouse.revision
        area = area.copy(top = 30f, clearBottom = 355f)
        viewport = mouse.relayout(300f, 350f, viewport, area)
        assertEquals(0.8f, viewport.cursorY, 0.0001f)
        assertEquals(MouseMove(0.25, viewport.cursorY.toDouble()), sent.last())
        assertEquals(active, mouse.revision)
        assertTrue(mouse.pressing)
        mouse.cancel()
        viewport = viewport.withRemoteCursor(0.625f, 0.5f, false)
        val count = sent.size
        viewport = mouse.relayout(220f, 300f, viewport, area)
        point(Kind.ENTER, x = 220f, y = 300f)
        assertEquals(count, sent.size)
        assertEquals(0.625f, viewport.cursorX)
        assertFalse(mouse.pointing)
    }

    @Test
    fun relayoutRestoresStationaryPointerWhenPictureReturnsUnlessReallyLeft() {
        // Hover at (700, 250) in [100..900] x [50..450] -> (0.75, 0.5).
        point(Kind.MOVE, x = 700f, y = 250f)
        assertEquals(MouseMove(0.75, 0.5), sent.last())
        assertTrue(mouse.pointing)
        assertTrue(mouse.overPicture)

        // Narrow in two steps so (700, 250) falls outside the picture.
        val narrow = DesktopMouseArea(100f, 50f, 400f, 400f, 0f, 0f, 500f, 500f)
        viewport = mouse.relayout(700f, 250f, viewport, narrow)
        assertFalse(mouse.pointing)
        assertFalse(mouse.overPicture)
        viewport = mouse.relayout(700f, 250f, viewport, narrow.copy(width = 300f, clearRight = 400f))
        assertFalse(mouse.pointing)

        // Stationary wheel while outside does not scroll and does not cancel layout recovery.
        val beforeWheel = sent.size
        area = narrow
        point(Kind.SCROLL, x = 700f, y = 250f, wheel = DesktopMouseWheel(0f, 1f, 40f, 40f, false))
        assertEquals(beforeWheel, sent.size)

        // Widen to [100..1100] so (700, 250) lands at (0.6, 0.5) and recovers with one move.
        val wide = DesktopMouseArea(100f, 50f, 1000f, 400f, 0f, 0f, 1100f, 500f)
        area = wide
        viewport = mouse.relayout(700f, 250f, viewport, wide)
        assertTrue(mouse.pointing)
        assertTrue(mouse.overPicture)
        assertEquals(0.6f, viewport.cursorX, 0.0001f)
        val move = sent.last() as MouseMove
        assertEquals(0.6, move.x, 0.0001)
        assertEquals(0.5, move.y, 0.0001)
        assertEquals(beforeWheel + 1, sent.size)

        // Synthesized stationary ENTER or MOVE without buttons after relayout keeps layout recovery.
        val original = DesktopMouseArea(100f, 50f, 800f, 400f, 0f, 0f, 1000f, 500f)
        for (synthKind in listOf(Kind.ENTER, Kind.MOVE)) {
            area = original
            point(Kind.MOVE, x = 700f, y = 250f)
            assertEquals(MouseMove(0.75, 0.5), sent.last())
            assertTrue(mouse.pointing)

            area = narrow
            viewport = mouse.relayout(700f, 250f, viewport, narrow)
            assertFalse(mouse.pointing)

            val beforeSynth = sent.size
            point(synthKind, x = 700f, y = 250f)
            assertFalse(mouse.pointing)
            assertEquals(beforeSynth, sent.size)

            area = wide
            viewport = mouse.relayout(700f, 250f, viewport, wide)
            assertTrue(mouse.pointing)
            assertTrue(mouse.overPicture)
            assertEquals(0.6f, viewport.cursorX, 0.0001f)
            val synthMove = sent.last() as MouseMove
            assertEquals(0.6, synthMove.x, 0.0001)
            assertEquals(0.5, synthMove.y, 0.0001)
            assertEquals(beforeSynth + 1, sent.size)
        }

        // A real exit, moving outside, stationary move with a button pressed, touch(), cancel(), or reset() clears recovery permanently.
        for ((index, realLeave) in listOf<(Float) -> Unit>(
            { px -> point(Kind.EXIT, x = px, y = 250f) },
            { px -> point(Kind.MOVE, x = px + 20f, y = 250f) },
            { px -> point(Kind.MOVE, mask = RemoteDesktopMouse.LEFT, x = px, y = 250f) },
            { mouse.touch() },
            { mouse.cancel() },
            { mouse.reset() },
        ).withIndex()) {
            val px = 660f + index * 20f
            area = wide
            point(Kind.MOVE, x = px, y = 250f)
            assertTrue(mouse.pointing)
            area = narrow
            viewport = mouse.relayout(px, 250f, viewport, narrow)
            assertFalse(mouse.pointing)
            realLeave(px)
            val afterLeave = sent.size
            area = wide
            viewport = mouse.relayout(px, 250f, viewport, wide)
            assertFalse(mouse.pointing)
            assertFalse(mouse.overPicture)
            assertEquals(afterLeave, sent.size)
        }
    }

    @Test
    fun fingerWinsOverMouseReleaseEvenAtAPanningEdge() {
        viewport = viewport.copy(zoom = 2f)
        point(Kind.BUTTON, 2, x = 1f)
        mouse.touch()
        viewport = viewport.withRemoteCursor(0.625f, 0.5f, false)
        val before = viewport
        point(Kind.BUTTON, x = 1f)
        point(Kind.ENTER, x = 1f)
        assertEquals(before, mouse.step(viewport, area, 0.02f))
        point(Kind.SCROLL, x = 1f, wheel = DesktopMouseWheel(0f, 1f, 40f, 40f, false))
        assertEquals(Wheel(0.0, 40.0, 0.625, 0.5), sent.last())
        assertEquals(before, mouse.step(viewport, area, 0.02f))
        assertEquals(listOf(RIGHT to DOWN, RIGHT to UP), buttons.map { it.button to it.action })
        assertNull(buttons.last().x)
        assertNull(buttons.last().y)
        assertTrue(sent.none { it is MouseMove })
    }

    @Test
    fun cancelledButtonSnapshotsCannotMoveThePointerButAFreshDownCan() {
        point(Kind.BUTTON, 2)
        mouse.cancel()
        mouse.touch()
        viewport = viewport.withRemoteCursor(0.625f, 0.5f, false)
        point(Kind.ENTER, 2)
        point(Kind.MOVE, 2)
        point(Kind.BUTTON)
        point(Kind.MOVE)
        assertEquals(0.625f, viewport.cursorX)
        assertFalse(mouse.pointing)
        assertEquals(listOf(RIGHT to DOWN, RIGHT to UP), buttons.map { it.button to it.action })
        assertTrue(sent.none { it is MouseMove })
        point(Kind.BUTTON, 1)
        assertEquals(0.25f, viewport.cursorX)
        assertEquals(LEFT to DOWN, buttons.last().button to buttons.last().action)
    }

    @Test
    fun wheelCannotPullANewerMoveBackWhenTheFrameFlushes() {
        val queue = RemoteDesktopInputCoalescer()
        val scroll = Wheel(0.0, 40.0, 0.1, 0.3)
        val move = MouseMove(0.7, 0.5)
        val up = MouseButton(RIGHT, UP)
        val sent = listOf(scroll, move, up).flatMap { queue.push(it) } + queue.flush()
        assertEquals(listOf(scroll, move, up), sent)
    }
}
