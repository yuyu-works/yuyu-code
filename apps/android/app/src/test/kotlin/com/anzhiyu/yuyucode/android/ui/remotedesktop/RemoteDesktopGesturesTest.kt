package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.animation.core.FloatExponentialDecaySpec
import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.HistoricalChange
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntSize
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.DIRECT
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.TRACKPAD
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.startCoroutine
import kotlin.coroutines.suspendCoroutine
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class, ExperimentalComposeUiApi::class)
class RemoteDesktopGesturesTest {

    /** Hands touches to the gestures without a device. They are done with one when [tell] returns. */
    private class Touchscreen(density: Float) : PointerInputScope, Density by Density(density) {
        override val size = IntSize((400 * density).toInt(), (800 * density).toInt())
        override val viewConfiguration = object : ViewConfiguration {
            override val longPressTimeoutMillis = 400L
            override val doubleTapTimeoutMillis = 300L
            override val doubleTapMinTimeMillis = 40L
            override val touchSlop = 8 * density
        }
        private var waiting: Continuation<PointerEvent>? = null
        private var waitsFor = PointerEventPass.Main
        private var current = PointerEvent(emptyList())
        private val events = object : AwaitPointerEventScope, Density by this@Touchscreen {
            override val size get() = this@Touchscreen.size
            override val viewConfiguration get() = this@Touchscreen.viewConfiguration
            override val currentEvent get() = current
            override suspend fun awaitPointerEvent(pass: PointerEventPass): PointerEvent = suspendCoroutine {
                waitsFor = pass
                waiting = it
            }
        }

        override suspend fun <R> awaitPointerEventScope(block: suspend AwaitPointerEventScope.() -> R): R =
            suspendCancellableCoroutine { caller ->
                block.startCoroutine(events, Continuation(EmptyCoroutineContext) { caller.resumeWith(it) })
            }

        fun tell(event: PointerEvent) {
            current = event
            for (pass in PointerEventPass.entries) {
                val next = waiting?.takeIf { waitsFor == pass } ?: continue
                waiting = null
                next.resume(event)
            }
        }
    }

    /** The frames of a 60 Hz screen, of which there are none while the app is in the background. */
    private class Frames(private val test: TestScope) : MonotonicFrameClock {
        var shown = true

        override suspend fun <R> withFrameNanos(onFrame: (Long) -> R): R {
            do delay(16 - test.currentTime % 16) while (!shown)
            return onFrame(test.currentTime * 1_000_000)
        }
    }

    /** Fingers on the picture of a computer, and what that computer is sent for them. */
    private class Phone(
        private val test: TestScope,
        var mode: RemoteDesktopTouchMode,
        var takesClicks: Boolean = true,
        var canControl: Boolean = true,
        zoom: Float = 1f,
        private val density: Float = 3f,
        private val type: PointerType = PointerType.Touch,
        private val video: VideoCanvasRect = VideoCanvasRect(0f, 200 * density, 400 * density, 250 * density),
    ) {
        /** One word for each event, but only one for moves in a row. */
        val sent = ArrayList<String>()

        /** The same events in full. */
        val events = ArrayList<RemoteDesktopInputEvent>()
        val wheels get() = events.filterIsInstance<RemoteDesktopInputEvent.Wheel>()

        /** The picture is 400 dp wide, so at its smallest a dp is 5 points of this screen. */
        var display: RemoteDesktopDisplay? = screen(width = 4000, scale = 2.0)
        var mac = true

        /** Goes with a single click. */
        var armed = emptyList<RemoteDesktopModifier>()
        val frames = Frames(test)
        val input = RemoteDesktopInput(test.backgroundScope, { takesClicks }) { event ->
            events += event
            val word = when (event) {
                is RemoteDesktopInputEvent.MouseButton -> listOfNotNull(
                    event.button.rawValue,
                    event.action.rawValue,
                    event.clicks,
                    *event.modifiers.map { it.rawValue }.toTypedArray(),
                    event.x?.takeIf { mode == DIRECT }?.let { "at ${(it * 400).roundToInt()}" },
                ).joinToString(" ")
                is RemoteDesktopInputEvent.Wheel -> "scroll"
                else -> "move"
            }
            if (word !in listOf("move", "scroll") || word != sent.lastOrNull()) sent += word
        }
        val scroll = RemoteDesktopScroll(FloatExponentialDecaySpec())
        var viewport = TrackpadViewportState(zoom = zoom)
            private set
        private val screen = Touchscreen(density)
        private val page = CoroutineScope(test.backgroundScope.coroutineContext + Job(test.backgroundScope.coroutineContext[Job]) + frames)
        private var fingers = emptyMap<Long, Offset>()
        private var told = 0L

        init {
            test.backgroundScope.launch(UnconfinedTestDispatcher(test.testScheduler)) {
                screen.detectRemoteDesktopGestures(
                    coroutineScope = page,
                    input = input,
                    scroll = scroll,
                    getTouchMode = { mode },
                    getCanControl = { canControl },
                    getPointerSpeed = { 1f },
                    getViewport = { viewport },
                    setViewport = { viewport = it },
                    getVideoRect = { video },
                    getDisplay = { display },
                    isMac = { mac },
                    getActiveModifiers = { armed },
                    onConsumeOneShotModifiers = { armed = emptyList() },
                    onSetLocalDragging = {},
                    onHapticTick = {},
                    onReadOnlyTouchAttempt = {},
                )
            }
        }

        /** Of the places [before] the app hears only now. */
        private fun tell(now: Map<Long, Offset>, taken: Boolean = false, before: List<Pair<Long, Map<Long, Offset>>> = emptyList()) {
            val time = test.currentTime
            screen.tell(
                PointerEvent(
                    (fingers + now).map { (id, at) ->
                        PointerInputChange(
                            id = PointerId(id),
                            uptimeMillis = time,
                            position = at * density,
                            pressed = id in now,
                            previousUptimeMillis = told,
                            previousPosition = (fingers[id] ?: at) * density,
                            previousPressed = id in fingers,
                            isInitiallyConsumed = taken,
                            type = type,
                        ).copy(historical = before.map { (then, places) -> HistoricalChange(then, places.getValue(id) * density) })
                    },
                ),
            )
            fingers = now
            told = time
        }

        fun rest(ms: Long) {
            test.advanceTimeBy(ms)
            test.runCurrent()
        }

        fun down(x: Float = 100f, y: Float = 300f, finger: Long = 1) = tell(fingers + (finger to Offset(x, y)))

        fun up(finger: Long = 1) = tell(fingers - finger)

        /** Every finger that is down goes its [way]. The app hears of it with each frame, or [every] so many ms if it is busy. */
        fun move(ms: Long, every: Long = 16, way: (finger: Long) -> Offset) = repeat((ms / every).toInt()) {
            fun after(time: Long) = fingers.mapValues { (finger, at) -> at + way(finger) * (time.toFloat() / ms) }
            val before = (16 until every step 16).map { time ->
                rest(16)
                test.currentTime to after(time)
            }
            rest(16)
            tell(after(every), before = before)
        }

        fun slide(dx: Float, dy: Float = 0f, ms: Long = 160, every: Long = 16) = move(ms, every) { Offset(dx, dy) }

        /** Two fingers 60 dp apart, with their middle at 130 across and 400 down. */
        fun twoDown() {
            down(x = 100f, y = 400f)
            rest(20)
            down(x = 160f, y = 400f, finger = 2)
        }

        /** They lift like any two fingers, one a moment before the other. */
        fun twoUp() {
            up(finger = 2)
            rest(10)
            up()
        }

        fun tap(x: Float = 100f) {
            down(x)
            rest(60)
            up()
        }

        fun twoFingerTap() {
            down()
            rest(20)
            down(x = 160f, finger = 2)
            rest(60)
            up(finger = 2)
            up()
        }

        fun takeAway() = tell(emptyMap(), taken = true)

        fun leave() = page.cancel()
    }

    private fun TestScope.check(
        mode: RemoteDesktopTouchMode,
        what: String,
        new: List<String>,
        old: List<String>,
        hand: Phone.() -> Unit,
    ) {
        for ((takesClicks, expected) in listOf(true to new, false to old)) {
            val phone = Phone(this, mode, takesClicks)
            phone.hand()
            phone.rest(1_000)
            assertEquals(expected, phone.sent, "$what, for a computer that ${if (takesClicks) "takes" else "takes no"} clicks")
        }
    }

    @Test
    fun directTapNearTopLeftOfPictureMissesLatencyAndClicksComputer() = runTest {
        val layout = remoteDesktopLayout(
            RemoteDesktopLayoutInput(
                874f, 402f, computeLetterboxRect(874f, 402f, 1728, 1117).bounds,
                showShortcuts = true, showMouseKeys = false, latencyHeight = 88f,
            ),
        )
        val picture = layout.picture
        val tap = Offset(picture.left + 10f, picture.top + 16f)
        assertTrue(!checkNotNull(layout.latency).contains(tap))
        assertTrue(!checkNotNull(layout.shortcuts).contains(tap))
        val phone = Phone(
            this, DIRECT, density = 1f,
            video = VideoCanvasRect(picture.left, picture.top, picture.width, picture.height),
        )
        phone.down(tap.x, tap.y)
        phone.rest(60)
        phone.up()
        phone.rest(500)
        val click = phone.events.filterIsInstance<RemoteDesktopInputEvent.MouseButton>().single()
        assertEquals(RemoteDesktopMouseButton.LEFT, click.button)
        assertEquals(10.0 / picture.width, click.x!!, 0.001)
        assertEquals(16.0 / picture.height, click.y!!, 0.001)
        phone.leave()
    }

    @Test
    fun `pointer mode sends the tracked cursor coordinates with clicks and drags`() = runTest {
        val phone = Phone(this, TRACKPAD, takesClicks = true)
        phone.tap()
        val tapEvent = phone.events.filterIsInstance<RemoteDesktopInputEvent.MouseButton>().single()
        assertEquals(0.5, tapEvent.x!!, 0.001)
        assertEquals(0.5, tapEvent.y!!, 0.001)

        phone.rest(500)
        phone.down()
        phone.slide(80f)
        phone.up()
        val movedX = phone.viewport.cursorX.toDouble()
        val movedY = phone.viewport.cursorY.toDouble()
        assertTrue(movedX > 0.5, "cursor should move right: $movedX")
        val afterMove = phone.events.last() as RemoteDesktopInputEvent.MouseMove
        assertEquals(movedX, afterMove.x, 0.001)
        assertEquals(movedY, afterMove.y, 0.001)

        phone.rest(500)
        phone.twoFingerTap()
        val rightClick = phone.events.last() as RemoteDesktopInputEvent.MouseButton
        assertEquals(RemoteDesktopMouseButton.RIGHT, rightClick.button)
        assertEquals(movedX, rightClick.x!!, 0.001)
        assertEquals(movedY, rightClick.y!!, 0.001)
    }

    @Test
    fun `what fingers do in pointer mode`() = runTest {
        check(TRACKPAD, "a tap", listOf("left click 1"), listOf("left click")) { tap() }
        check(TRACKPAD, "two taps", listOf("left click 1", "left click 2"), listOf("left doubleClick")) {
            tap()
            rest(120)
            tap()
        }
        check(
            TRACKPAD, "three taps",
            new = listOf("left click 1", "left click 2", "left click 3"),
            old = listOf("left doubleClick", "left click"),
        ) {
            repeat(3) {
                tap()
                rest(120)
            }
        }
        check(
            TRACKPAD, "a tap, then a drag",
            new = listOf("left click 1", "left down 1", "move", "left up 1"),
            old = listOf("left down", "move", "left up"),
        ) {
            tap()
            rest(100)
            down()
            rest(200)
            slide(80f)
            up()
        }
        check(TRACKPAD, "a tap, then a slide at once", listOf("left click 1", "move"), listOf("left click", "move")) {
            tap()
            rest(100)
            down()
            slide(80f)
            up()
        }
        check(TRACKPAD, "a slide after a rest", listOf("move"), listOf("move")) {
            down()
            rest(2_000)
            slide(80f)
            rest(2_000)
            slide(-20f)
            up()
        }
        check(TRACKPAD, "a slow slide", listOf("move"), listOf("move")) {
            down()
            slide(20f, ms = 1_600)
            up()
        }
        check(TRACKPAD, "a finger that only rests", emptyList(), emptyList()) {
            down()
            rest(2_000)
            up()
        }
        check(TRACKPAD, "two fingers", listOf("right click"), listOf("right click")) { twoFingerTap() }
        check(TRACKPAD, "a tap, then two fingers", listOf("left click 1", "right click"), listOf("left click", "right click")) {
            tap()
            rest(100)
            twoFingerTap()
        }
        check(
            TRACKPAD, "a second finger while the first one drags",
            new = listOf("left click 1", "left down 1", "move", "left up 1", "scroll"),
            old = listOf("left down", "move", "left up", "scroll"),
        ) {
            tap()
            rest(100)
            down()
            rest(200)
            slide(80f)
            down(x = 240f, finger = 2)
            slide(80f)
            up(finger = 2)
            up()
        }
    }

    @Test
    fun `what fingers do in touch mode`() = runTest {
        check(DIRECT, "a tap", listOf("move", "left click 1 at 100"), listOf("move", "left click at 100")) { tap() }
        check(
            DIRECT, "three taps, which click where the first one did as far as the computer counts them",
            new = listOf("move", "left click 1 at 100", "move", "left click 2 at 100", "move", "left click 3 at 100"),
            old = listOf("move", "left doubleClick at 110", "move", "left click at 120"),
        ) {
            for (x in listOf(100f, 110f, 120f)) {
                tap(x)
                rest(120)
            }
        }
        check(
            DIRECT, "two taps in different places",
            new = listOf("move", "left click 1 at 100", "move", "left click 1 at 200"),
            old = listOf("move", "left click at 100", "move", "left click at 200"),
        ) {
            tap()
            rest(100)
            tap(200f)
        }
        for (rest in listOf(0L, 200L, 600L)) {
            check(
                DIRECT, "a tap, then a drag after $rest ms",
                new = listOf("move", "left click 1 at 100", "move", "left down 1 at 110", "move", "left up 1 at 190"),
                old = listOf("move", "left down at 110", "move", "left up at 190"),
            ) {
                tap()
                rest(100)
                down(110f)
                rest(rest)
                slide(80f)
                up()
            }
        }
        check(
            DIRECT, "a drag",
            new = listOf("move", "left down 1 at 100", "move", "left up 1 at 180"),
            old = listOf("move", "left down at 100", "move", "left up at 180"),
        ) {
            down()
            slide(80f)
            up()
        }
        check(DIRECT, "a hold", listOf("move", "right click at 100"), listOf("move", "right click at 100")) {
            down()
            rest(500)
            slide(80f)
            up()
        }
        check(
            DIRECT, "a tap, and later a hold",
            new = listOf("move", "left click 1 at 100", "move", "right click at 100"),
            old = listOf("move", "left click at 100", "move", "right click at 100"),
        ) {
            tap()
            rest(RemoteDesktopTaps.WAIT_MS)
            down()
            rest(500)
            up()
        }
        check(
            DIRECT, "a tap, then two fingers",
            new = listOf("move", "left click 1 at 100", "move", "right click at 130"),
            old = listOf("move", "left click at 100", "move", "right click at 130"),
        ) {
            tap()
            rest(100)
            twoFingerTap()
        }
    }

    @Test
    fun `two taps are never three clicks, however far apart they are`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            for (takesClicks in listOf(true, false)) {
                for (gap in 20L..400L step 5) {
                    val phone = Phone(this, mode, takesClicks)
                    phone.tap()
                    phone.rest(gap)
                    phone.tap()
                    phone.rest(1_000)
                    val clicks = phone.sent.filter { it != "move" }.map { it.substringBefore(" at") }
                    val together = gap < if (takesClicks) RemoteDesktopTaps.COUNT_MS else RemoteDesktopTaps.WAIT_MS
                    val expected = when {
                        takesClicks -> listOf("left click 1", if (together) "left click 2" else "left click 1")
                        together -> listOf("left doubleClick")
                        else -> listOf("left click", "left click")
                    }
                    assertEquals(expected, clicks, "$mode, $gap ms apart")
                }
            }
        }
    }

    @Test
    fun `a click goes out as the finger lifts, unless the computer cannot count it`() = runTest {
        val new = Phone(this, TRACKPAD, takesClicks = true)
        new.tap()
        assertEquals(listOf("left click 1"), new.sent)
        val old = Phone(this, TRACKPAD, takesClicks = false)
        old.tap()
        old.rest(200)
        assertEquals(emptyList<String>(), old.sent)

        // The next connection may be to another version of the computer's side.
        old.rest(1_000)
        old.takesClicks = true
        old.tap()
        assertEquals(listOf("left click", "left click 1"), old.sent)
        new.rest(1_000)
        new.takesClicks = false
        new.tap()
        assertEquals(listOf("left click 1"), new.sent)
        new.rest(1_000)
        assertEquals(listOf("left click 1", "left click"), new.sent)
    }

    @Test
    fun `modifiers for a single click go with every one in a row`() = runTest {
        for ((takesClicks, expected) in listOf(
            true to listOf("left click 1 shift", "left click 2 shift", "left down 1 shift", "left up 1", "left click 1"),
            false to listOf("left doubleClick shift", "left click"),
        )) {
            val phone = Phone(this, TRACKPAD, takesClicks)
            phone.armed = listOf(RemoteDesktopModifier.SHIFT)
            phone.tap()
            phone.rest(100)
            phone.tap()
            phone.rest(100)
            if (takesClicks) {
                phone.down()
                phone.rest(200)
                phone.up()
            }
            phone.rest(1_000)
            phone.tap()
            phone.rest(1_000)
            assertEquals(expected, phone.sent)
        }
    }

    @Test
    fun `one who only watches sends nothing`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            for (takesClicks in listOf(true, false)) {
                val phone = Phone(this, mode, takesClicks, canControl = false)
                phone.tap()
                phone.rest(100)
                phone.tap()
                phone.rest(100)
                phone.down()
                phone.rest(1_000)
                phone.slide(80f)
                phone.up()
                phone.twoFingerTap()
                phone.rest(1_000)
                assertEquals(emptyList<String>(), phone.sent, "$mode")
            }
        }
    }

    @Test
    fun `a finger moves what an on-screen key holds and does not click`() = runTest {
        for ((takesClicks, down) in listOf(true to "left down 1", false to "left down")) {
            val phone = Phone(this, TRACKPAD, takesClicks)
            phone.input.keyDown(RemoteDesktopMouseButton.LEFT, emptyList(), currentTime)
            phone.rest(300)
            phone.tap()
            phone.rest(100)
            phone.down()
            phone.rest(200)
            phone.slide(80f)
            phone.up()
            assertEquals(listOf(down, "move"), phone.sent)
            phone.tap()
            phone.input.keyUp(RemoteDesktopMouseButton.LEFT, currentTime)
            phone.rest(1_000)
            assertEquals(listOf(down, "move", down.replace("down", "up")), phone.sent, "the tap was none")
        }

        // Nor does a tap whose click still waits when the key goes down.
        val phone = Phone(this, TRACKPAD, takesClicks = false)
        phone.tap()
        phone.rest(100)
        phone.input.keyDown(RemoteDesktopMouseButton.LEFT, emptyList(), currentTime)
        phone.rest(1_000)
        assertEquals(listOf("left down"), phone.sent)
    }

    @Test
    fun `a touch the system takes away lets go, and leaves the tap before it`() = runTest {
        for ((takesClicks, click) in listOf(true to "left click 1", false to "left click")) {
            val phone = Phone(this, TRACKPAD, takesClicks)
            phone.tap()
            phone.rest(100)
            phone.down()
            phone.takeAway()
            assertEquals(listOf(click), phone.sent)
        }
        check(
            TRACKPAD, "a drag that is taken away",
            new = listOf("left click 1", "left down 1", "move", "left up 1"),
            old = listOf("left down", "move", "left up"),
        ) {
            tap()
            rest(100)
            down()
            rest(200)
            slide(80f)
            takeAway()
        }
    }

    @Test
    fun `a click that still waits when the app leaves the screen is not made up for later`() = runTest {
        val phone = Phone(this, TRACKPAD, takesClicks = false)
        phone.tap()
        phone.frames.shown = false
        phone.rest(60_000)
        phone.frames.shown = true
        phone.rest(1_000)
        assertEquals(emptyList<String>(), phone.sent)
        phone.tap()
        phone.rest(1_000)
        assertEquals(listOf("left click"), phone.sent)
    }

    @Test
    fun `two fingers scroll to the end of their slide, however their distance changes`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            for (zoom in listOf(2f, 1f)) {
                val phone = Phone(this, mode, zoom = zoom)
                phone.down(x = 180f, y = 440f)
                phone.rest(20)
                phone.down(x = 220f, y = 440f, finger = 2)
                // 200 dp in 50 steps, while a gap of 40 dp shrinks by 15 dp: by 4 pixels in one of them.
                repeat(50) { step ->
                    val closer = if (step == 25) 4 / 3f else (15 - 4 / 3f) / 49
                    phone.move(16) { finger -> Offset(if (finger == 1L) closer / 2 else -closer / 2, -4f) }
                }
                val what = "$mode, $zoom times as large"
                assertEquals(zoom, phone.viewport.zoom, what)
                assertEquals(listOf("scroll"), phone.sent, what)
                // The first 10 dp only told what the fingers do.
                assertEquals(190 * 5 / zoom, phone.wheels.sumOf { it.deltaY }.toFloat(), 1f, what)
                assertEquals(0.0, phone.wheels.sumOf { it.deltaX }, what)
                // Nor do they zoom once they part by more than they have slid.
                phone.move(320) { finger -> Offset(if (finger == 1L) -140f else 140f, 0f) }
                assertEquals(zoom, phone.viewport.zoom, what)
            }
        }
    }

    @Test
    fun `in touch mode two fingers scroll a zoomed picture where they came down`() = runTest {
        val phone = Phone(this, DIRECT, zoom = 2f)
        val before = phone.viewport
        phone.twoDown()
        phone.slide(dx = 60f, dy = -180f, ms = 480)
        phone.rest(100)
        phone.twoUp()
        phone.rest(1_000)
        assertEquals(listOf("scroll"), phone.sent)
        // 130 of 400 dp across and 200 of 250 dp down, in the middle half of the desktop.
        assertEquals(setOf(4125 to 6500), phone.wheels.map { place(it.x, it.y) }.toSet())
        // The picture stays as it is, and the computer's pointer is where it scrolls.
        val after = phone.viewport
        assertEquals(before, after.copy(cursorX = before.cursorX, cursorY = before.cursorY))
        assertEquals(4125 to 6500, place(after.cursorX.toDouble(), after.cursorY.toDouble()))
    }

    @Test
    fun `a second finger may come a moment after the first one has gone its way`() = runTest {
        for (mode in listOf(DIRECT, TRACKPAD)) {
            fun slide(late: Long, expected: List<String>) {
                val phone = Phone(this, mode)
                phone.down(y = 440f)
                phone.slide(dx = 0f, dy = -30f, ms = 80)
                phone.rest(late - 80)
                phone.down(x = 160f, y = 410f, finger = 2)
                phone.slide(dx = 0f, dy = -110f, ms = 320)
                phone.rest(100)
                phone.twoUp()
                phone.rest(1_000)
                assertEquals(expected, phone.sent, "$mode, $late ms later")
                assertEquals(500f, phone.wheels.sumOf { it.deltaY }.toFloat(), 1f, "$mode, $late ms later")
            }
            for (late in listOf(80L, 100L)) slide(late, listOf("scroll"))
            // By then the first one is on its own.
            val alone = if (mode == DIRECT) listOf("move", "left down 1 at 100", "move", "left up 1 at 100") else listOf("move")
            for (late in listOf(104L, 200L)) slide(late, alone + "scroll")
        }
    }

    @Test
    fun `a finger that stays alone has gone all of its way by a tenth of a second`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            fun drag(type: PointerType) = Phone(this, mode, type = type).apply {
                down()
                slide(60f, ms = 64)
                rest(32)
                assertEquals(type == PointerType.Mouse, sent.isNotEmpty(), "$mode, $type")
                rest(32)
                assertTrue(sent.isNotEmpty(), "$mode, $type")
                slide(-30f, ms = 64)
                up()
            }
            // A mouse never waits for a second finger, and both come down to the same.
            assertEquals(drag(PointerType.Mouse).events, drag(PointerType.Touch).events, "$mode")

            // Nor does a finger that lifts sooner.
            val flick = Phone(this, mode)
            flick.down()
            flick.slide(60f, ms = 64)
            flick.up()
            val expected = if (mode == DIRECT) listOf("move", "left down 1 at 100", "move", "left up 1 at 160") else listOf("move")
            assertEquals(expected, flick.sent, "$mode")

            // Nor does one that moves what an on-screen key holds, since that may be up by then.
            val key = Phone(this, mode)
            key.input.keyDown(RemoteDesktopMouseButton.LEFT, emptyList(), currentTime)
            key.down()
            key.slide(60f, ms = 64)
            key.input.keyUp(RemoteDesktopMouseButton.LEFT, currentTime)
            key.up()
            assertEquals(listOf("left down 1", "move", "left up 1"), key.sent, "$mode")
        }
    }

    @Test
    fun `a finger that waits for a second one is not taken for a still one`() = runTest {
        // The app is too busy to draw a frame, and hears of its delays before it does.
        fun Phone.slideUnseen() {
            down()
            frames.shown = false
            slide(80f, ms = 64)
            rest(500)
            frames.shown = true
            rest(50)
            up()
        }
        // A still one would hold the left button right after a tap, and click the right one in touch mode.
        val steering = Phone(this, TRACKPAD)
        steering.tap()
        steering.rest(100)
        steering.slideUnseen()
        assertEquals(listOf("left click 1", "move"), steering.sent)
        val touching = Phone(this, DIRECT)
        touching.slideUnseen()
        assertEquals(listOf("move", "left down 1 at 100", "move", "left up 1 at 180"), touching.sent)
    }

    @Test
    fun `a slow slide scrolls in whole units that add up to it, on any phone`() = runTest {
        for ((mac, expected) in listOf(true to 100f, false to 40f)) {
            for (density in listOf(3f, 1f, 1.5f, 2.625f, 4f)) {
                val phone = Phone(this, TRACKPAD, density = density)
                phone.mac = mac
                phone.twoDown()
                phone.slide(dx = 0f, dy = -30f, ms = 3_008)
                val what = "${if (mac) "Mac" else "Windows"}, $density pixels to a dp"
                assertEquals(expected, phone.wheels.sumOf { it.deltaY }.toFloat(), 1f, what)
                assertEquals(emptyList<Double>(), phone.wheels.map { it.deltaY }.filter { it % 1 != 0.0 || it < 1 }, what)
            }
        }
    }

    @Test
    fun `two fingers that part only zoom, and the picture goes along with them`() = runTest {
        for (canControl in listOf(true, false)) {
            for (mode in RemoteDesktopTouchMode.entries) {
                val phone = Phone(this, mode, canControl = canControl)
                phone.twoDown()
                // From 60 to 140 dp apart, of which the first 10 dp only told what they do.
                phone.move(320) { finger -> Offset(if (finger == 1L) -40f else 40f, 0f) }
                assertEquals(2f, phone.viewport.zoom, 0.01f, "$mode")
                val before = phone.viewport
                // Further than they parted, which still makes it no slide.
                phone.slide(dx = -100f, dy = -40f, ms = 320)
                assertEquals(before.panX + 0.125f, phone.viewport.panX, 0.001f, "$mode")
                assertEquals(before.panY + 0.08f, phone.viewport.panY, 0.001f, "$mode")
                assertEquals(before.zoom, phone.viewport.zoom, "$mode")
                phone.twoUp()
                phone.rest(1_000)
                assertEquals(emptyList<String>(), phone.sent, "$mode")
            }
        }
    }

    @Test
    fun `one who only watches looks around in a zoomed picture`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            val phone = Phone(this, mode, canControl = false, zoom = 2f)
            phone.twoDown()
            phone.slide(dx = 0f, dy = -60f, ms = 320)
            val shown = phone.viewport
            assertEquals(0.6f, shown.panY, 0.001f, "$mode")
            phone.twoUp()
            phone.rest(1_000)
            assertEquals(shown, phone.viewport, "$mode")
            assertEquals(emptyList<String>(), phone.sent, "$mode")
        }
    }

    @Test
    fun `two fingers that tap click between them in touch mode, if the picture is there`() = runTest {
        val phone = Phone(this, DIRECT, zoom = 2f)
        phone.twoDown()
        phone.rest(60)
        phone.twoUp()
        val click = phone.events.last() as RemoteDesktopInputEvent.MouseButton
        assertEquals(RemoteDesktopMouseButton.RIGHT, click.button)
        assertEquals(4125 to 6500, place(click.x, click.y))

        // Below the picture, where pointer mode still clicks at the pointer.
        for ((mode, expected) in listOf(DIRECT to emptyList(), TRACKPAD to listOf("right click"))) {
            val beside = Phone(this, mode)
            beside.down(y = 600f)
            beside.down(x = 160f, y = 600f, finger = 2)
            beside.rest(60)
            beside.twoUp()
            assertEquals(expected, beside.sent, "$mode")
        }
    }

    /** Two fingers let go of the page on their way up. */
    private fun Phone.fling(every: Long = 16) {
        twoDown()
        slide(dx = 0f, dy = -80f, every = every)
        twoUp()
    }

    @Test
    fun `a page that fingers let go of in a slide goes on, ever more slowly`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            val phone = Phone(this, mode)
            phone.fling()
            val slid = phone.wheels.size
            phone.rest(5_000)
            // The first frame may come right after the lift.
            val gone = phone.wheels.drop(slid + 1).map { it.deltaY }
            // The fingers went by 8 dp, which is 40 units, with each frame.
            assertEquals(40.0, gone.first(), 6.0, "$mode")
            assertTrue(gone.zipWithNext().all { (one, next) -> next in 1.0..one + 1 }, "$mode: $gone")
            assertTrue(gone.sum() > 300, "$mode: $gone")
            assertEquals(1, phone.wheels.map { place(it.x, it.y) }.toSet().size, "$mode")
            assertEquals(listOf("scroll"), phone.sent, "$mode")

            // It goes as far when the app is busy and hears of the fingers only now and then.
            val busy = Phone(this, mode)
            busy.fling(every = 80)
            busy.rest(5_000)
            assertEquals(phone.wheels.sumOf { it.deltaY }.toFloat(), busy.wheels.sumOf { it.deltaY }.toFloat(), 2f, "$mode")

            // Fingers that rest before they lift let go of a page at rest.
            val still = Phone(this, mode)
            still.twoDown()
            still.slide(dx = 0f, dy = -80f)
            still.rest(60)
            val sofar = still.wheels.size
            still.twoUp()
            still.rest(5_000)
            assertEquals(sofar, still.wheels.size, "$mode")
        }
    }

    @Test
    fun `a touch stops the page and is no tap`() = runTest {
        for (mode in RemoteDesktopTouchMode.entries) {
            val touches = listOf<Pair<String, Phone.() -> Unit>>(
                "a tap" to { tap() },
                "a hold" to {
                    down()
                    rest(1_000)
                    up()
                },
                "a tap of two fingers" to { twoFingerTap() },
            )
            for ((what, touch) in touches) {
                val phone = Phone(this, mode)
                phone.fling()
                phone.rest(100)
                val wheels = phone.wheels.size
                phone.touch()
                phone.rest(2_000)
                assertEquals(wheels, phone.wheels.size, "$mode, $what")
                assertEquals(listOf("scroll"), phone.sent, "$mode, $what")
                // The next one is a tap again, and the first in its row.
                phone.tap()
                assertEquals(if (mode == DIRECT) "left click 1 at 100" else "left click 1", phone.sent.last(), "$mode, $what")
            }

            // So does one that joins the finger which is still down.
            val joined = Phone(this, mode)
            joined.twoDown()
            joined.slide(dx = 0f, dy = -80f)
            joined.up(finger = 2)
            joined.rest(100)
            val wheels = joined.wheels.size
            joined.down(x = 160f, finger = 3)
            joined.rest(2_000)
            assertEquals(wheels, joined.wheels.size, "$mode")

            // It may still go somewhere.
            val slid = Phone(this, mode)
            slid.fling()
            slid.down()
            slid.slide(80f)
            slid.up()
            slid.rest(2_000)
            val expected = if (mode == DIRECT) listOf("move", "left down 1 at 100", "move", "left up 1 at 180") else listOf("move")
            assertEquals(listOf("scroll") + expected, slid.sent, "$mode")

            // A mouse points at what it clicks, whether that moves or not.
            val mouse = Phone(this, mode, type = PointerType.Mouse)
            mouse.fling()
            mouse.tap()
            mouse.rest(2_000)
            assertEquals(if (mode == DIRECT) "left click 1 at 100" else "left click 1", mouse.sent.last(), "$mode")
        }
    }

    @Test
    fun `a page stops for good with what it was scrolled through`() = runTest {
        val ends = listOf<Pair<String, Phone.() -> Unit>>(
            "control is lost" to {
                canControl = false
                rest(100)
                canControl = true
            },
            "the mode changes" to {
                val before = mode
                mode = if (mode == DIRECT) TRACKPAD else DIRECT
                rest(100)
                mode = before
            },
            "another display comes up" to {
                val before = display
                display = screen(width = 1920, scale = 1.0, index = 1)
                rest(100)
                display = before
            },
            "a key is touched" to { scroll.stop() },
            "the page is left" to { leave() },
            "the app is out of sight" to {
                frames.shown = false
                rest(10_000)
                frames.shown = true
            },
            "the system takes the fingers away" to {
                down()
                takeAway()
            },
        )
        for (mode in RemoteDesktopTouchMode.entries) {
            for ((what, end) in ends) {
                val phone = Phone(this, mode)
                phone.fling()
                phone.rest(100)
                val wheels = phone.wheels.size
                phone.end()
                phone.rest(5_000)
                assertEquals(wheels, phone.wheels.size, "$mode, $what")
            }

            // Nor does it go with fingers that are still on it.
            val phone = Phone(this, mode)
            phone.twoDown()
            phone.slide(dx = 0f, dy = -40f)
            val wheels = phone.wheels.size
            phone.canControl = false
            phone.slide(dx = 0f, dy = -40f)
            phone.twoUp()
            phone.rest(5_000)
            assertEquals(wheels, phone.wheels.size, "$mode")
        }
    }

    @Test
    fun `fingers that the system takes away do not let the page go on`() = runTest {
        val phone = Phone(this, TRACKPAD)
        phone.twoDown()
        phone.slide(dx = 0f, dy = -80f)
        val wheels = phone.wheels.size
        phone.takeAway()
        phone.rest(5_000)
        assertEquals(wheels, phone.wheels.size)
    }

    @Test
    fun `a page goes by the display that is in the picture`() = runTest {
        val phone = Phone(this, TRACKPAD)
        fun scrolled(): Float {
            val before = phone.wheels.size
            phone.twoDown()
            phone.slide(dx = 0f, dy = -50f)
            phone.rest(100)
            phone.twoUp()
            return phone.wheels.drop(before).sumOf { it.deltaY }.toFloat()
        }
        assertEquals(40 * 5f, scrolled(), 1f)
        phone.display = screen(width = 2560, scale = 1.0, index = 1)
        assertEquals(40 * 6.4f, scrolled(), 1f)
        // The same one, once its resolution has changed.
        phone.display = screen(width = 1280, scale = 1.0, index = 1)
        assertEquals(40 * 3.2f, scrolled(), 1f)
        phone.display = null
        assertEquals(40 * 4.8f, scrolled(), 1f)
    }

    @Test
    fun `one finger may make way for another without the page jumping`() = runTest {
        val ways = listOf<Phone.() -> Unit>(
            {
                up(finger = 1)
                rest(200)
                down(x = 300f, y = 250f, finger = 3)
            },
            {
                down(x = 300f, y = 250f, finger = 3)
                rest(200)
                up(finger = 1)
            },
        )
        for (change in ways) {
            val phone = Phone(this, TRACKPAD)
            phone.twoDown()
            phone.slide(dx = 0f, dy = -50f)
            phone.rest(100)
            phone.change()
            phone.slide(dx = 0f, dy = -40f)
            assertEquals((40 + 40) * 5f, phone.wheels.sumOf { it.deltaY }.toFloat(), 2f)
            assertEquals(0f, phone.wheels.sumOf { it.deltaX }.toFloat(), 1f)
            assertEquals(1f, phone.viewport.zoom)
            assertEquals(listOf("scroll"), phone.sent)
        }
    }


    @Test
    fun `a second finger after a long press or drag does not send an extra right click`() = runTest {
        check(
            DIRECT, "long press, then a brief second finger, then lift",
            new = listOf("move", "right click at 100"),
            old = listOf("move", "right click at 100"),
        ) {
            down()
            rest(500)
            down(x = 160f, finger = 2)
            rest(60)
            twoUp()
        }
        check(
            DIRECT, "long press, then a second finger taps twice before the first lifts, then a clean two-finger tap",
            new = listOf("move", "right click at 100", "move", "right click at 130"),
            old = listOf("move", "right click at 100", "move", "right click at 130"),
        ) {
            down()
            rest(500)
            down(x = 160f, finger = 2)
            rest(40)
            up(finger = 2)
            rest(40)
            down(x = 160f, finger = 3)
            rest(40)
            up(finger = 3)
            up()
            rest(100)
            twoFingerTap()
        }
        check(
            DIRECT, "one-finger drag, then a brief second finger, then lift",
            new = listOf("move", "left down 1 at 100", "move", "left up 1 at 180"),
            old = listOf("move", "left down at 100", "move", "left up at 180"),
        ) {
            down()
            slide(80f)
            down(x = 240f, finger = 2)
            rest(60)
            twoUp()
        }
        check(
            TRACKPAD, "pointer slide, then a brief second finger, then lift",
            new = listOf("move"),
            old = listOf("move"),
        ) {
            down()
            slide(80f)
            down(x = 240f, finger = 2)
            rest(60)
            twoUp()
        }
        check(
            TRACKPAD, "pointer double-tap drag, then a brief second finger, then lift",
            new = listOf("left click 1", "left down 1", "move", "left up 1"),
            old = listOf("left down", "move", "left up"),
        ) {
            tap()
            rest(100)
            down()
            rest(200)
            slide(80f)
            down(x = 240f, finger = 2)
            rest(60)
            twoUp()
        }
        check(
            TRACKPAD, "clean two-finger tap still sends one right click",
            new = listOf("right click"),
            old = listOf("right click"),
        ) {
            twoFingerTap()
        }
        check(
            DIRECT, "clean two-finger tap still sends one right click",
            new = listOf("move", "right click at 130"),
            old = listOf("move", "right click at 130"),
        ) {
            twoFingerTap()
        }
    }

    private companion object {
        fun screen(width: Int, scale: Double, index: Int = 0) =
            RemoteDesktopDisplay(id = index.toLong(), index = index, name = "", width = width, height = 2500, scaleFactor = scale)

        /** In ten-thousandths of the desktop, or null for the pointer's own. */
        fun place(x: Double?, y: Double?) = x?.let { (it * 10_000).roundToInt() } to y?.let { (it * 10_000).roundToInt() }
    }
}
