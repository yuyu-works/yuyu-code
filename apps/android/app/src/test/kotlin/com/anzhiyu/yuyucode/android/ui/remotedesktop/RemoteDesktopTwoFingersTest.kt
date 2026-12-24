package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.animation.core.FloatExponentialDecaySpec
import androidx.compose.ui.geometry.Offset
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopTwoFingersTest {
    private val left = Offset(100f, 300f)
    private val right = Offset(160f, 300f)

    @Test
    fun `however long the steps are, what counts is all past the first 10 dp`() {
        for (step in listOf(1f, 3f, 7f, 12f, 100f)) {
            val slide = RemoteDesktopTwoFingers().apply { land(left, right, 0) }
            val pinch = RemoteDesktopTwoFingers().apply { land(left, right, 0) }
            var pan = 0f
            var zoom = 1f
            var gone = 0f
            var time = 0L
            while (gone < 100f) {
                gone = (gone + step).coerceAtMost(100f)
                time += 16
                slide.move(left - Offset(0f, gone), right - Offset(0f, gone), time)?.let {
                    pan += it.pan.y
                    assertEquals(1f, it.zoom)
                }
                pinch.move(left - Offset(gone / 2, 0f), right + Offset(gone / 2, 0f), time)?.let {
                    zoom *= it.zoom
                    assertEquals(0f, it.pan.x, 1e-3f)
                }
            }
            assertEquals(TwoFingerIntent.SLIDE, slide.intent)
            assertEquals(-90f, pan, 1e-2f, "$step dp at a time")
            assertEquals(TwoFingerIntent.PINCH, pinch.intent)
            assertEquals(160f / 70f, zoom, 1e-2f, "$step dp at a time")
        }
    }

    @Test
    fun `fingers let go of a page as fast as they went, unless they rested`() {
        fun speed(after: Long, fastest: Float = 8_000f): Offset {
            val fingers = RemoteDesktopTwoFingers().apply { land(left, right, 0) }
            for (i in 1..10) fingers.move(left + Offset(i * 3f, i * -4f), right + Offset(i * 3f, i * -4f), i * 10L)
            return fingers.lift(100 + after, fastest)
        }
        for (after in listOf(0L, 16L, 40L)) {
            assertEquals(300f, speed(after).x, 5f)
            assertEquals(-400f, speed(after).y, 5f)
        }
        assertEquals(Offset.Zero, speed(after = 41))
        assertEquals(Offset(100f, -100f), speed(after = 0, fastest = 100f))
        // Nor does what they did before one of them made way for another tell how fast they are.
        val fresh = RemoteDesktopTwoFingers().apply {
            land(left, right, 0)
            for (i in 1..10) move(left - Offset(0f, i * 4f), right - Offset(0f, i * 4f), i * 10L)
            land(left, Offset(300f, 300f), 105)
        }
        assertEquals(Offset.Zero, fresh.lift(110, 8_000f))
    }

    @Test
    fun `the page is never a unit away from the fingers, whichever way they turn`() {
        val scroll = RemoteDesktopScroll(FloatExponentialDecaySpec())
        var x = 0.0
        var y = 0.0
        var page = Offset.Zero
        val way = List(300) { Offset(if (it % 7 < 4) 0.13f else -0.11f, if (it / 100 == 1) 0.29f else -0.17f) }
        for (step in way) {
            page += step
            val turn = scroll.turn(step, 4.8, place = null) ?: continue
            x += turn.deltaX
            y += turn.deltaY
            assertTrue(turn.deltaX % 1 == 0.0 && turn.deltaY % 1 == 0.0, "$turn")
            assertEquals(-page.x * 4.8, x, 1.001)
            assertEquals(-page.y * 4.8, y, 1.001)
        }
        assertTrue(y != 0.0 && x != 0.0)

        // The next slide has nothing left over from this one.
        repeat(2) {
            assertNull(scroll.turn(Offset(0f, -0.9f), 1.0, place = null))
            scroll.stop()
        }
        val turn = scroll.turn(Offset(1.5f, -1.5f), 1.0, place = 0.25f to 0.5f)
        assertEquals(listOf(-1.0, 1.0, 0.25, 0.5), turn?.let { listOf(it.deltaX, it.deltaY, it.x, it.y) })
        // More than this and the computer would take none of it.
        assertEquals(-10_000.0, scroll.turn(Offset(0f, 30_000f), 1.0, place = null)?.deltaY)
    }

    @Test
    fun `a page goes on the way it went, and stands when it is stopped or forgotten`() {
        val decay = FloatExponentialDecaySpec()
        fun going() = RemoteDesktopScroll(decay).apply { release(Offset(300f, -400f), 1_000) }
        val page = going()
        // The frame that hears of the lift may have begun before it.
        val steps = List(300) { page.glide(990L + it * 16) }
        val gone = steps.filterNotNull().fold(Offset.Zero, Offset::plus)
        assertEquals(0f, steps.first()?.getDistance())
        assertNull(steps.last())
        val target = decay.getTargetValue(0f, 500f)
        assertEquals(target * 0.6f, gone.x, 0.1f)
        assertEquals(target * -0.8f, gone.y, 0.1f)
        assertFalse(page.stop())

        val stopped = going()
        assertNotNull(stopped.glide(1_016))
        assertTrue(stopped.stop())
        assertNull(stopped.glide(1_032))
        assertNull(going().glide(1_000 + STALE_MS + 1))
        assertNull(RemoteDesktopScroll(decay).apply { release(Offset.Zero, 0) }.glide(16))
    }

    @Test
    fun `a page stays under the fingers on any screen, also on one the computer says nothing sound of`() {
        fun units(width: Int, scale: Double = 1.0, shown: Float = 400f, mac: Boolean = true) = wheelUnitsPerDp(
            RemoteDesktopDisplay(id = 0, index = 0, name = "", width = width, height = 0, scaleFactor = scale), shown, mac,
        )
        assertEquals(4.8, units(1920), 1e-9)
        assertEquals(4.8, units(3840, scale = 2.0), 1e-9)
        assertEquals(2.4, units(1920, shown = 800f), 1e-9, "zoomed to twice the size")
        assertEquals(1.92, units(1920, mac = false), 1e-9)

        val usual = wheelUnitsPerDp(null, 400f, mac = true)
        assertEquals(4.8, usual, 1e-9)
        for (width in listOf(0, -1920, 1, Int.MAX_VALUE)) assertEquals(usual, units(width), "$width")
        for (scale in listOf(0.0, -2.0, Double.NaN, Double.POSITIVE_INFINITY, 1e-300)) {
            assertEquals(usual, units(2560, scale), "$scale")
        }
        // There is no picture yet.
        for (shown in listOf(0f, -1f, Float.NaN)) assertEquals(0.0, units(1920, shown = shown), "$shown")
    }
}
