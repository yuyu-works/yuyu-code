package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.animation.core.FloatDecayAnimationSpec
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.unit.Velocity
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import kotlin.math.abs
import kotlin.math.max

/**
 * Two fingers on the picture, which slide or pinch. They never do only one of the two, so what counts
 * is which they have done more of once that is far enough to tell. From then on they go on doing it.
 *
 * It hears of the fingers in dp and with the times the touches carry in milliseconds.
 */
internal class RemoteDesktopTwoFingers {
    /** How far the middle of the fingers went, and how many times as far apart they are now. */
    class Step(val pan: Offset, val zoom: Float)

    private class Both(val middle: Offset, val span: Float) {
        constructor(a: Offset, b: Offset) : this((a + b) / 2f, (a - b).getDistance().coerceAtLeast(1f))
    }

    var intent: TwoFingerIntent = TwoFingerIntent.UNDECIDED
        private set
    private var landed = Both(Offset.Zero, Offset.Zero)
    private var last = landed
    private var movedAt = 0L
    private val speed = VelocityTracker()

    /** Both are down, or another finger has taken the place of one. What they do stays what it was. */
    fun land(a: Offset, b: Offset, time: Long) {
        landed = Both(a, b)
        speed.resetTracking()
        reach(landed, time)
    }

    /** Where they were on their way to the next step, which tells how fast they go. */
    fun pass(a: Offset, b: Offset, time: Long) = speed.addPosition(time, (a + b) / 2f)

    /**
     * Returns null until it is clear what the fingers do. The first step counts from where that became
     * clear, so that neither the page nor the picture jumps.
     */
    fun move(a: Offset, b: Offset, time: Long): Step? {
        var from = last
        val to = Both(a, b)
        reach(to, time)
        if (intent == TwoFingerIntent.UNDECIDED) {
            intent = twoFingerIntent(travel(to), spanChange(to), CLEAR_DISTANCE)
            if (intent == TwoFingerIntent.UNDECIDED) return null
            val before = max(travel(from), abs(spanChange(from)))
            val now = max(travel(to), abs(spanChange(to)))
            val part = ((CLEAR_DISTANCE - before) / (now - before)).coerceIn(0f, 1f)
            from = Both(lerp(from.middle, to.middle, part), from.span + (to.span - from.span) * part)
        }
        return Step(pan = to.middle - from.middle, zoom = to.span / from.span)
    }

    /** One of the two lifts. Returns how fast they went in dp a second, but no faster than [fastest]. */
    fun lift(time: Long, fastest: Float): Offset {
        // Touches only tell of a finger that moves.
        if (time - movedAt > REST_MS) return Offset.Zero
        val velocity = speed.calculateVelocity(Velocity(fastest, fastest))
        return Offset(velocity.x, velocity.y)
    }

    private fun reach(both: Both, time: Long) {
        last = both
        movedAt = time
        speed.addPosition(time, both.middle)
    }

    private fun travel(both: Both): Float = (both.middle - landed.middle).getDistance()

    private fun spanChange(both: Both): Float = both.span - landed.span

    companion object {
        /** Fingers that have done this much of either are clear about it. */
        const val CLEAR_DISTANCE: Float = 10f

        /** Fingers that were still for longer before they lift let go of a page at rest, as in any list. */
        const val REST_MS: Long = 40L
    }
}

/**
 * The page under two fingers, which goes along with them and then on by itself, slowing down by [decay].
 *
 * It has no clock of its own, and takes the times of touches and frames in milliseconds.
 */
internal class RemoteDesktopScroll(private val decay: FloatDecayAnimationSpec) {
    private class Glide(val direction: Offset, val speed: Float, val start: Long) {
        var time = start
        var distance = 0f
    }

    private var glide: Glide? = null

    /** Less than a unit each way that is still to be sent. Going back takes it back. */
    private var restX = 0.0
    private var restY = 0.0

    /**
     * What the wheel does for a [step] of the page in dp, at [place] or else at the pointer. It is null
     * as long as that is less than a unit, since a Mac rounds each step and would never move the page.
     */
    fun turn(step: Offset, unitsPerDp: Double, place: Pair<Float, Float>?): RemoteDesktopInputEvent.Wheel? {
        // A positive delta shows what is further right or down, so it goes against the fingers.
        restX -= step.x * unitsPerDp
        restY -= step.y * unitsPerDp
        val x = restX.toInt()
        val y = restY.toInt()
        if (x == 0 && y == 0) return null
        restX -= x
        restY -= y
        return RemoteDesktopInputEvent.Wheel(
            deltaX = x.coerceIn(-LONGEST_STEP, LONGEST_STEP).toDouble(),
            deltaY = y.coerceIn(-LONGEST_STEP, LONGEST_STEP).toDouble(),
            x = place?.first?.toDouble(),
            y = place?.second?.toDouble(),
        )
    }

    /** The fingers let go of the page while it goes at [velocity], in dp a second. */
    fun release(velocity: Offset, time: Long) {
        val speed = velocity.getDistance()
        glide = if (speed > 0f) Glide(velocity / speed, speed, time) else null
    }

    /** How far the page went by itself since the last time in dp, or null when it does not any more. */
    fun glide(time: Long): Offset? {
        val page = glide ?: return null
        if (time - page.time > STALE_MS) {
            stop()
            return null
        }
        val played = (time - page.start).coerceAtLeast(0L) * 1_000_000L
        val distance = decay.getValueFromNanos(played, 0f, page.speed)
        val step = page.direction * (distance - page.distance)
        page.time = time
        page.distance = distance
        if (played >= decay.getDurationNanos(0f, page.speed)) glide = null
        return step
    }

    /** Returns whether the page was going by itself. */
    fun stop(): Boolean {
        val going = glide != null
        glide = null
        restX = 0.0
        restY = 0.0
        return going
    }

    private companion object {
        /** A computer takes no longer step than this at once. */
        const val LONGEST_STEP = 10_000
    }
}

/** For a computer that does not say how wide its desktop is. */
private const val USUAL_DESKTOP_WIDTH = 1920.0

/**
 * How many units of the wheel a page goes by for each dp of the fingers, so that it stays under them.
 * [shownWidth] is how wide the picture of the [display] is here in dp, with its zoom.
 *
 * On a Mac a unit is a point of the desktop. Elsewhere 40 units are a notch of the wheel, which is about
 * 100 pixels.
 */
internal fun wheelUnitsPerDp(display: RemoteDesktopDisplay?, shownWidth: Float, mac: Boolean): Double {
    if (!(shownWidth >= 1f)) return 0.0
    val width = display?.let { it.width / it.scaleFactor }?.takeIf { it in 100.0..32_768.0 } ?: USUAL_DESKTOP_WIDTH
    return width / shownWidth * if (mac) 1.0 else 0.4
}
