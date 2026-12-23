package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.geometry.Offset
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_MAX_CLICKS

/** What the fingers on the picture ask of the computer. */
internal sealed interface RemoteDesktopTouchAction {
    /** [clicks] is which click in a row this is, or null for a computer that does not take that. */
    data class Click(val clicks: Int?) : RemoteDesktopTouchAction

    data object DoubleClick : RemoteDesktopTouchAction

    /** The left button goes down where the pointer is, and stays down until [Release]. */
    data object Press : RemoteDesktopTouchAction

    data object Release : RemoteDesktopTouchAction

    /**
     * The pointer moves by a step of the finger, in dp. [seconds] is how long the step takes at the
     * speed the finger has had of late. The time since the touch before says little about that, since
     * touches do not come evenly.
     */
    data class Move(val dx: Float, val dy: Float, val seconds: Float) : RemoteDesktopTouchAction
}

/**
 * Taps on the picture, each of which may be followed by another one that makes them a double click.
 *
 * A computer that [takesClicks] is told which click in a row each of them is, so a tap clicks as soon
 * as the finger lifts. To any other computer two clicks are never a double click, and a double click
 * after a click makes three. There a click waits until no second tap can follow.
 *
 * It has no clock of its own: when [deadline] passes without a touch, call [settle].
 */
internal class RemoteDesktopTaps(private val takesClicks: () -> Boolean) {
    class Tap(val at: Offset, val time: Long)

    /** The last tap, while another one may follow it. It is taken to be where the first of them was. */
    var last: Tap? = null
        private set

    /** How many clicks in a row the computer has been sent. With none, the click of [last] waits. */
    private var clicks = 0
    private var touching = false

    /** Whether the finger that is down came soon enough after a tap to be a part of it. */
    val follows: Boolean
        get() = last != null

    /** When a click that waits is due. */
    val deadline: Long?
        get() = last?.takeIf { clicks == 0 && !touching }?.let { it.time + WAIT_MS }

    /** A finger comes down, which follows the last tap unless it is late or more than [reach] away. */
    fun down(at: Offset, time: Long, reach: Float): List<RemoteDesktopTouchAction> {
        touching = true
        val tap = last ?: return emptyList()
        val window = if (takesClicks()) COUNT_MS else WAIT_MS
        val follows = time - tap.time < window && (at - tap.at).getDistance() <= reach
        return if (follows) emptyList() else settle()
    }

    /** The finger that came down lifts, and was a tap. */
    fun tap(at: Offset, time: Long): List<RemoteDesktopTouchAction> {
        touching = false
        if (last != null && clicks == 0) {
            last = null
            return listOf(RemoteDesktopTouchAction.DoubleClick)
        }
        last = Tap(last?.at ?: at, time)
        clicks = if (takesClicks()) (clicks + 1).coerceAtMost(REMOTE_DESKTOP_MAX_CLICKS) else 0
        return if (clicks == 0) emptyList() else listOf(RemoteDesktopTouchAction.Click(clicks))
    }

    /** Nothing follows the last tap, so a click that waited is sent. */
    fun settle(): List<RemoteDesktopTouchAction> {
        val waited = last != null && clicks == 0
        forget()
        return if (waited) listOf(RemoteDesktopTouchAction.Click(null)) else emptyList()
    }

    /** The finger that came down is no tap, or something took it away. Does nothing after [tap]. */
    fun cancel(): List<RemoteDesktopTouchAction> {
        if (!touching) return emptyList()
        touching = false
        return settle()
    }

    /** The last tap was the beginning of what the finger does now, so a click that waited is not sent. */
    fun forget() {
        last = null
        clicks = 0
    }

    companion object {
        /** How soon after a tap the next one has to come when the computer is told of each at once. */
        const val COUNT_MS: Long = 350L

        /** The same for any other computer, and so how long a click waits there. */
        const val WAIT_MS: Long = 240L
    }
}
