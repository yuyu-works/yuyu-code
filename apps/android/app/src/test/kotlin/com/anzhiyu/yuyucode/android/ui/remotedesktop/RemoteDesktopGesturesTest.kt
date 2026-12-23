package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.MonotonicFrameClock
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntSize
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.DIRECT
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.TRACKPAD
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
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopGesturesTest {

    /** Hands touches to the gestures without a device. They are done with one when [tell] returns. */
    private class Touchscreen : PointerInputScope, Density by Density(DENSITY) {
        override val size = IntSize((400 * DENSITY).toInt(), (800 * DENSITY).toInt())
        override val viewConfiguration = object : ViewConfiguration {
            override val longPressTimeoutMillis = 400L
            override val doubleTapTimeoutMillis = 300L
            override val doubleTapMinTimeMillis = 40L
            override val touchSlop = 8 * DENSITY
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
        mode: RemoteDesktopTouchMode,
        var takesClicks: Boolean,
        canControl: Boolean = true,
    ) {
        /** One word for each event, but only one for moves in a row. */
        val sent = ArrayList<String>()

        /** Goes with a single click. */
        var armed = emptyList<RemoteDesktopModifier>()
        val frames = Frames(test)
        val input = RemoteDesktopInput(test.backgroundScope, { takesClicks }) { event ->
            val word = when (event) {
                is RemoteDesktopInputEvent.MouseButton -> listOfNotNull(
                    event.button.rawValue,
                    event.action.rawValue,
                    event.clicks,
                    *event.modifiers.map { it.rawValue }.toTypedArray(),
                    event.x?.let { "at ${(it * 400).roundToInt()}" },
                ).joinToString(" ")
                is RemoteDesktopInputEvent.Wheel -> "scroll"
                else -> "move"
            }
            if (word !in listOf("move", "scroll") || word != sent.lastOrNull()) sent += word
        }
        private val screen = Touchscreen()
        private var viewport = TrackpadViewportState()
        private var fingers = emptyMap<Long, Offset>()
        private var told = 0L

        init {
            test.backgroundScope.launch(UnconfinedTestDispatcher(test.testScheduler)) {
                screen.detectRemoteDesktopGestures(
                    coroutineScope = CoroutineScope(test.backgroundScope.coroutineContext + frames),
                    input = input,
                    getTouchMode = { mode },
                    getCanControl = { canControl },
                    getPointerSpeed = { 1f },
                    getViewport = { viewport },
                    setViewport = { viewport = it },
                    getVideoRect = { VideoCanvasRect(0f, 200 * DENSITY, 400 * DENSITY, 250 * DENSITY) },
                    getDesktopSize = { 1920 to 1200 },
                    getActiveModifiers = { armed },
                    onConsumeOneShotModifiers = { armed = emptyList() },
                    onSetLocalDragging = {},
                    onHapticTick = {},
                    onReadOnlyTouchAttempt = {},
                )
            }
        }

        private fun tell(now: Map<Long, Offset>, taken: Boolean = false) {
            val time = test.currentTime
            screen.tell(
                PointerEvent(
                    (fingers + now).map { (id, at) ->
                        PointerInputChange(
                            id = PointerId(id),
                            uptimeMillis = time,
                            position = at * DENSITY,
                            pressed = id in now,
                            previousUptimeMillis = told,
                            previousPosition = (fingers[id] ?: at) * DENSITY,
                            previousPressed = id in fingers,
                            isInitiallyConsumed = taken,
                        )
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

        fun down(x: Float = 100f, finger: Long = 1) = tell(fingers + (finger to Offset(x, 300f)))

        fun up(finger: Long = 1) = tell(fingers - finger)

        fun slide(dx: Float, ms: Long = 160) = repeat((ms / 16).toInt()) {
            rest(16)
            tell(fingers.mapValues { it.value + Offset(dx * 16 / ms, 0f) })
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
            new = listOf("move", "left click 1 at 100", "right click"),
            old = listOf("move", "left click at 100", "right click"),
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

    private companion object {
        const val DENSITY = 3f
    }
}
