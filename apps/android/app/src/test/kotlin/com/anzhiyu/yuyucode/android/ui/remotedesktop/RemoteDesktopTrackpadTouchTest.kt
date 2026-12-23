package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.geometry.Offset
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchAction.Click
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchAction.DoubleClick
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchAction.Move
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchAction.Press
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchAction.Release
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopTrackpadTouchTest {

    /**
     * Does what a hand does, one finger at a time, and tells it as Android would, 60 times a second and
     * not at all while a finger is still. The time in between passes as it does for the app.
     */
    private class Hand(takesClicks: Boolean) {
        val actions = ArrayList<RemoteDesktopTouchAction>()
        private val trackpad = RemoteDesktopTrackpadTouch(RemoteDesktopTaps { takesClicks })
        private var x = 200f
        private var clock = 100_000.0
        private val time get() = clock.roundToLong()

        fun down() {
            actions += trackpad.down(Offset(x, 300f), time)
        }

        fun up() {
            actions += trackpad.up(Offset(x, 300f), time)
        }

        fun cancel() {
            actions += trackpad.cancel()
        }

        fun rest(ms: Double) {
            clock += ms
            while (true) {
                val due = trackpad.deadline?.takeIf { it < time } ?: break
                actions += trackpad.tick(due)
            }
        }

        fun rest(ms: Int) = rest(ms.toDouble())

        fun tap() {
            down()
            rest(60)
            up()
        }

        /** By [distance] dp, at [speed] dp a second. */
        fun slide(distance: Float, speed: Int) {
            val count = (abs(distance) / speed * 60).roundToInt()
            repeat(count) {
                rest(1_000.0 / 60)
                x += distance / count
                actions += trackpad.move(Offset(x, 300f), time)
            }
        }
    }

    private fun play(takesClicks: Boolean = false, hand: Hand.() -> Unit): List<RemoteDesktopTouchAction> =
        Hand(takesClicks).apply(hand).actions

    private fun buttons(actions: List<RemoteDesktopTouchAction>) = actions.filter { it !is Move }

    /** How far the finger took the pointer, before anything speeds that up. */
    private fun way(actions: List<RemoteDesktopTouchAction>) =
        actions.sumOf { if (it is Move) it.dx.toDouble() else 0.0 }

    private val click = Click(null)

    // MARK: Moving the pointer

    @Test
    fun `a slide only moves the pointer, however long the finger rested`() {
        for (rest in listOf(0, 100, 500, 2_000)) {
            for (speed in listOf(20, 60, 300, 1_200)) {
                val actions = play {
                    down()
                    rest(rest)
                    slide(40f, speed)
                    rest(1_000)
                    slide(-10f, speed)
                    up()
                }
                assertEquals(emptyList<Any>(), buttons(actions), "$rest ms, then $speed dp/s")
                // From where the finger came down, not from where it was found to slide.
                assertEquals(30.0, way(actions), 0.01, "$rest ms, then $speed dp/s")
            }
        }
    }

    @Test
    fun `a slide soon after a tap only moves the pointer`() {
        for ((takesClicks, first) in listOf(true to Click(1), false to click)) {
            for (gap in listOf(50, 100, 200, 300)) {
                for (speed in listOf(15, 20, 60, 300, 1_200)) {
                    val actions = play(takesClicks) {
                        tap()
                        rest(gap)
                        down()
                        slide(40f, speed)
                        up()
                    }
                    // The tap clicks where the pointer was, so before it moves.
                    assertEquals(first, actions.first(), "$gap ms, then $speed dp/s")
                    assertEquals(listOf(first), buttons(actions), "$gap ms, then $speed dp/s")
                    assertEquals(40.0, way(actions), 0.01, "$gap ms, then $speed dp/s")
                }
            }
        }
    }

    // MARK: Dragging

    @Test
    fun `the second tap stays to hold the button until it lifts`() {
        for ((takesClicks, before) in listOf(true to listOf(Click(1)), false to emptyList())) {
            val actions = play(takesClicks) {
                tap()
                rest(100)
                down()
                rest(200)
                slide(60f, speed = 200)
                rest(3_000)
                slide(9f, speed = 20)
                up()
            }
            assertEquals(before + Press + Release, buttons(actions))
            assertEquals(Release, actions.last())
            assertEquals(69.0, way(actions), 0.01)
        }

        // It settles a little as it comes down.
        val settling = play {
            tap()
            rest(100)
            down()
            slide(4f, speed = 60)
            rest(200)
            slide(60f, speed = 200)
            up()
        }
        assertEquals(listOf(Press, Release), buttons(settling))
        assertEquals(60.0, way(settling), 0.01)

        val short = play {
            tap()
            rest(100)
            down()
            rest(100)
            slide(60f, speed = 200)
            up()
        }
        assertEquals(listOf(click), buttons(short), "not long enough")
        val away = play {
            tap()
            rest(100)
            down()
            slide(8f, speed = 200)
            rest(400)
            slide(60f, speed = 200)
            up()
        }
        assertEquals(listOf(click), buttons(away), "not in place")
    }

    @Test
    fun `a drag that is taken away lets go once`() {
        val actions = play {
            tap()
            rest(100)
            down()
            rest(200)
            slide(30f, speed = 200)
            cancel()
            slide(30f, speed = 200)
            up()
            rest(1_000)
        }
        assertEquals(listOf(Press, Release), buttons(actions))
        assertEquals(Release, actions.last())
    }

    // MARK: Tapping

    @Test
    fun `a click waits for a second tap as long as one may come`() {
        fun taps(vararg gaps: Int, takesClicks: Boolean = false) = play(takesClicks) {
            for (gap in gaps) {
                tap()
                rest(gap)
            }
        }
        assertEquals(emptyList<Any>(), taps(230))
        assertEquals(listOf(click), taps(250))
        assertEquals(listOf(DoubleClick), taps(230, 1_000))
        assertEquals(listOf(click, click), taps(250, 1_000))
        assertEquals(listOf(DoubleClick, click), taps(100, 100, 1_000))

        assertEquals(listOf(Click(1)), taps(0, takesClicks = true))
        assertEquals(listOf(Click(1), Click(2), Click(3), Click(1)), taps(100, 340, 360, 0, takesClicks = true))
        val many = taps(*IntArray(11) { 100 }, takesClicks = true)
        assertEquals((1..9).map(::Click) + Click(9) + Click(9), many, "the protocol counts no further")
    }

    @Test
    fun `fingers slip, tremble and rest`() {
        val slips = play {
            repeat(2) {
                down()
                slide(8f, speed = 100)
                up()
                rest(100)
            }
        }
        assertEquals(listOf(DoubleClick), slips)
        val rests = play {
            down()
            rest(500)
            slide(1f, speed = 60)
            slide(-1f, speed = 60)
            up()
            rest(1_000)
        }
        assertEquals(emptyList<Any>(), rests)
    }

    @Test
    fun `a second finger takes no click away`() {
        assertEquals(
            emptyList<Any>(),
            play {
                down()
                rest(50)
                cancel()
                up()
                rest(1_000)
            },
        )
        for ((takesClicks, first) in listOf(true to Click(1), false to click)) {
            val actions = play(takesClicks) {
                tap()
                rest(100)
                down()
                cancel()
            }
            assertEquals(listOf(first), actions, "before what the two fingers do")
        }
    }

    // MARK: Speed

    /**
     * How far the pointer goes when a finger that rested slides 240 dp evenly, and its touches come
     * after these times in milliseconds. Each tells where the finger is by then, or [asDue] where it was
     * when that touch was due.
     */
    private fun reach(speed: Int, vararg times: Double, asDue: Boolean = false, rest: Double = 0.0): Float {
        val trackpad = RemoteDesktopTrackpadTouch(RemoteDesktopTaps { false })
        val actions = ArrayList(trackpad.down(Offset.Zero, 0))
        val step = speed * times.average() / 1_000
        var time = rest
        for (index in 0 until (240 / step).roundToInt()) {
            time += times[index % times.size]
            val x = if (asDue) (index + 1) * step else (time - rest) * speed / 1_000
            actions += trackpad.move(Offset(x.toFloat(), 0f), time.roundToLong())
        }
        return actions.filterIsInstance<Move>()
            .map { TrackpadViewportState.accelerateDelta(it.dx, it.dy, it.seconds).first }
            .sum()
    }

    @Test
    fun `uneven touches take the pointer as far as even ones`() {
        for (speed in listOf(100, 200, 400, 600, 800)) {
            val even = reach(speed, 1_000.0 / 60)
            fun assertAsFar(way: Float, touches: String) =
                assertTrue(abs(way / even - 1) < 0.1f, "$speed dp/s, touches $touches: $way for $even")
            for (times in listOf(
                doubleArrayOf(4.0, 29.3),
                doubleArrayOf(2.0, 2.0, 46.0),
                doubleArrayOf(8.3),
                doubleArrayOf(8.3, 25.0),
                doubleArrayOf(12.0, 21.4, 16.6),
            )) {
                assertAsFar(reach(speed, *times), times.contentToString())
                assertAsFar(reach(speed, *times, asDue = true), "${times.contentToString()} told as due")
            }
            assertAsFar(reach(speed, 1_000.0 / 60, rest = 2_000.0), "after a rest")
        }
    }
}
