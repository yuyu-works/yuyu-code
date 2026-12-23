package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import kotlin.math.abs
import kotlin.math.sign

/** What a finger that stays put on the picture turns into. */
internal enum class LongPress {
    NONE,

    /** Holds the left button, so that sliding on from here drags. */
    HOLD_LEFT,
    RIGHT_CLICK,
}

/** [keyHeld] says that an on-screen mouse key is down: a click would let go of what it holds. */
internal fun longPress(
    mode: RemoteDesktopTouchMode,
    canControl: Boolean,
    keyHeld: Boolean,
    secondTap: Boolean,
    onPicture: Boolean,
): LongPress = when {
    !canControl || keyHeld -> LongPress.NONE
    mode == RemoteDesktopTouchMode.TRACKPAD -> LongPress.HOLD_LEFT
    secondTap || !onPicture -> LongPress.NONE
    else -> LongPress.RIGHT_CLICK
}

/** What one finger does once it slides. */
internal enum class OneFingerSlide {
    NONE,

    /** Shows another part of a zoomed picture. */
    PAN,

    /** Moves the pointer by as much as the finger, faster for a quick finger. */
    MOVE,

    /** [MOVE] with the left button down. */
    PRESS_AND_MOVE,

    /** Presses where the finger went down and keeps the pointer under it. */
    DRAG_UNDER_FINGER,

    /** Moves what an on-screen mouse key holds, wherever the finger is. */
    CARRY,
}

internal fun oneFingerSlide(
    mode: RemoteDesktopTouchMode,
    canControl: Boolean,
    keyHeld: Boolean,
    secondTap: Boolean,
    onPicture: Boolean,
): OneFingerSlide = when {
    !canControl -> OneFingerSlide.PAN
    mode == RemoteDesktopTouchMode.TRACKPAD ->
        if (secondTap && !keyHeld) OneFingerSlide.PRESS_AND_MOVE else OneFingerSlide.MOVE
    keyHeld -> OneFingerSlide.CARRY
    onPicture -> OneFingerSlide.DRAG_UNDER_FINGER
    else -> OneFingerSlide.NONE
}

/** Whether a tap clicks. In touch mode there is nothing to click beside the picture. */
internal fun tapClicks(
    mode: RemoteDesktopTouchMode,
    canControl: Boolean,
    keyHeld: Boolean,
    onPicture: Boolean,
): Boolean = canControl && !keyHeld && (mode == RemoteDesktopTouchMode.TRACKPAD || onPicture)

internal enum class TwoFingerIntent { UNDECIDED, SLIDE, PINCH }

/**
 * Tells a slide from a pinch. [travel] is how far the middle of the two fingers is from where it
 * started, [spanChange] how much their distance has changed since then, both in the unit of [slop].
 * A slide stays one unless the fingers spread fast within one step, by the ratio [stepZoom].
 */
internal fun twoFingerIntent(
    current: TwoFingerIntent,
    travel: Float,
    spanChange: Float,
    stepZoom: Float,
    slop: Float,
): TwoFingerIntent = when {
    current == TwoFingerIntent.PINCH || abs(stepZoom - 1f) > 0.032f -> TwoFingerIntent.PINCH
    current == TwoFingerIntent.SLIDE -> TwoFingerIntent.SLIDE
    abs(spanChange) > slop && abs(spanChange) > travel -> TwoFingerIntent.PINCH
    travel > slop -> TwoFingerIntent.SLIDE
    else -> TwoFingerIntent.UNDECIDED
}

/**
 * Whether two sliding fingers scroll the computer. Otherwise they show another part of a zoomed
 * picture, which in touch mode nothing else can do, since the picture follows no pointer there.
 */
internal fun twoFingersScroll(
    mode: RemoteDesktopTouchMode,
    canControl: Boolean,
    zoomed: Boolean,
): Boolean = canControl && (mode == RemoteDesktopTouchMode.TRACKPAD || !zoomed)

/**
 * Wheel input that moves the page along with two fingers that slid by [dx] and [dy]. A positive delta
 * shows what is further right or down, so it goes against the fingers.
 */
internal fun fingerScroll(dx: Float, dy: Float, x: Double?, y: Double?): RemoteDesktopInputEvent.Wheel =
    RemoteDesktopInputEvent.Wheel(deltaX = dx * -0.75, deltaY = dy * -0.95, x = x, y = y)

/** Whether this device draws the computer's pointer on the picture. */
internal fun drawsPointer(
    hasPicture: Boolean,
    mode: RemoteDesktopTouchMode,
    canControl: Boolean,
    mouseKeysShown: Boolean,
    hostShowsPointer: Boolean,
    pointerInPicture: Boolean,
): Boolean = when {
    !hasPicture -> false
    // The finger is not on the pointer, so losing sight of it means losing track of it.
    canControl && mode == RemoteDesktopTouchMode.TRACKPAD -> true
    pointerInPicture -> false
    canControl -> mouseKeysShown
    else -> hostShowsPointer
}

private const val WHEEL_DEAD_ZONE = 4f
private const val WHEEL_SLOWEST = 40f
private const val WHEEL_FASTEST = 1600f

/** How far the wheel's thumb goes from the middle, in dp. */
internal const val WHEEL_TRAVEL: Float =
    (RemoteDesktopMetrics.WHEEL_HEIGHT - RemoteDesktopMetrics.WHEEL_THUMB_HEIGHT) / 2f

/** Wheel units per second for a thumb [offset] dp below the middle. Negative scrolls up. */
internal fun wheelSpeed(offset: Float): Float {
    val distance = abs(offset)
    if (distance <= WHEEL_DEAD_ZONE) return 0f
    val push = ((distance - WHEEL_DEAD_ZONE) / (WHEEL_TRAVEL - WHEEL_DEAD_ZONE)).coerceAtMost(1f)
    return sign(offset) * (WHEEL_SLOWEST + (WHEEL_FASTEST - WHEEL_SLOWEST) * push * push)
}
