package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.geometry.Offset

/**
 * What a finger on the picture comes down to while it works as a trackpad. A slide only ever moves
 * the pointer, however long the finger rested first, however slow it is and however soon it follows a
 * tap. The left button is held for a drag only when the second tap of two stays in place.
 *
 * It hears of one finger at a time, in dp and with the times the touches carry in milliseconds, and
 * has no clock of its own: when [deadline] passes without a touch, call [tick].
 */
internal class RemoteDesktopTrackpadTouch(private val taps: RemoteDesktopTaps) {
    private class Spot(val at: Offset, val time: Long)

    private enum class Phase { UP, RESTING, SLIDING, DRAGGING }

    private var phase = Phase.UP
    private var landing = Spot(Offset.Zero, 0L)

    /** Where the finger last came to rest. */
    private var still = landing

    /** The finger's way over the last [SPEED_MS], or since it last rested. */
    private val way = ArrayDeque<Spot>()

    /** How far along that way the pointer is. */
    private var followed = Offset.Zero

    /** Whether the finger moves the pointer, so that it can no longer turn out to be a tap or one of two. */
    val isFollowing: Boolean
        get() = phase == Phase.SLIDING || phase == Phase.DRAGGING

    /** When to call [tick], if there is anything to wait for. */
    val deadline: Long?
        get() = when {
            phase != Phase.RESTING -> taps.deadline
            !taps.follows -> null
            else -> (if (hasLeftPlace) landing.time else still.time) + HOLD_MS
        }

    fun down(at: Offset, time: Long): List<RemoteDesktopTouchAction> {
        phase = Phase.RESTING
        landing = Spot(at, time)
        still = landing
        way.clear()
        way.addLast(landing)
        return taps.down(at, time, DOUBLE_TAP_DISTANCE)
    }

    fun move(to: Offset, time: Long): List<RemoteDesktopTouchAction> {
        if (phase == Phase.UP) return emptyList()
        val actions = tick(time)
        pass(to, time)
        if (phase != Phase.RESTING) return actions + follow()
        val distance = (to - landing.at).getDistance()
        val age = time - landing.time
        val slides = when {
            distance >= SLIDE_DISTANCE -> true
            taps.follows && distance > HOLD_DISTANCE -> age > HOLD_MS
            else -> age > TAP_MS && distance > STILL_DISTANCE
        }
        if (slides) return actions + slide()
        if ((to - still.at).getDistance() > STILL_DISTANCE) still = Spot(to, time)
        return actions
    }

    fun up(at: Offset, time: Long): List<RemoteDesktopTouchAction> {
        if (phase == Phase.UP) return emptyList()
        pass(at, time)
        val actions = when {
            phase == Phase.DRAGGING -> follow() + RemoteDesktopTouchAction.Release
            phase == Phase.SLIDING -> follow()
            (at - landing.at).getDistance() >= SLIDE_DISTANCE -> slide()
            // A finger that only rested asks for nothing, but the tap before it still does.
            time - landing.time > TAP_MS -> taps.settle()
            else -> taps.tap(landing.at, time)
        }
        phase = Phase.UP
        return actions
    }

    /** Another finger joins this one, or something else takes it away. */
    fun cancel(): List<RemoteDesktopTouchAction> {
        val was = phase
        phase = Phase.UP
        return when (was) {
            Phase.UP -> emptyList()
            Phase.DRAGGING -> listOf(RemoteDesktopTouchAction.Release)
            else -> taps.settle()
        }
    }

    /** Tells that [time] came without another touch. */
    fun tick(time: Long): List<RemoteDesktopTouchAction> {
        val due = deadline
        if (due == null || time < due) return emptyList()
        if (phase != Phase.RESTING) return taps.settle()
        if (hasLeftPlace) return slide()
        taps.forget()
        phase = Phase.DRAGGING
        followed = way.last().at
        return listOf(RemoteDesktopTouchAction.Press)
    }

    private val hasLeftPlace: Boolean
        get() = (way.last().at - landing.at).getDistance() > HOLD_DISTANCE

    /** The pointer follows from where the finger came down, not from where it was found to slide. */
    private fun slide(): List<RemoteDesktopTouchAction> {
        phase = Phase.SLIDING
        followed = landing.at
        return taps.settle() + follow()
    }

    private fun follow(): List<RemoteDesktopTouchAction> {
        val step = way.last().at - followed
        val distance = step.getDistance()
        if (distance == 0f) return emptyList()
        followed = way.last().at
        return listOf(RemoteDesktopTouchAction.Move(step.x, step.y, (distance / speed).coerceAtMost(1f)))
    }

    private fun pass(at: Offset, time: Long) {
        way.addLast(Spot(at, time))
        while (way.size > 2 && (time - way[1].time >= SPEED_MS || way[1].time - way[0].time > REST_MS)) {
            way.removeFirst()
        }
    }

    /** In dp a second. */
    private val speed: Float
        get() {
            val ms = way.last().time - way.first().time
            if (ms <= 0L) return 0f
            var length = 0f
            for (i in 1 until way.size) length += (way[i].at - way[i - 1].at).getDistance()
            return length * 1_000f / ms
        }

    companion object {
        /** A finger that is down for longer is no tap. */
        const val TAP_MS: Long = 420L

        /** A finger that has come this far slides. */
        const val SLIDE_DISTANCE: Float = 10f

        /** How close to a tap the next one has to be to go with it. */
        const val DOUBLE_TAP_DISTANCE: Float = 50f

        /**
         * How long the second tap stays in place to press the button, and how far from where it came
         * down that place may be, since a finger settles.
         */
        const val HOLD_MS: Long = 150L
        const val HOLD_DISTANCE: Float = 6f

        /**
         * A finger that comes no further is still, but for the way it settles and trembles. One that
         * comes further within [HOLD_MS] slides slowly.
         */
        const val STILL_DISTANCE: Float = 1.5f

        /** The finger's speed is its average over this long. */
        const val SPEED_MS: Long = 60L

        /** Touches are only told of a finger that moves, so one that is silent for longer rested. */
        const val REST_MS: Long = 100L
    }
}
