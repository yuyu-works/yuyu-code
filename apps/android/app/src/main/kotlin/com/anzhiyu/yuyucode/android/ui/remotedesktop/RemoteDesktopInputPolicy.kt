package com.anzhiyu.yuyucode.android.ui.remotedesktop

import kotlin.math.abs
import kotlin.math.sign

/** How many times further than usual a finger can take the pointer in pointer mode. */
internal val PointerSpeeds: List<Float> = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)

/** What one finger does once it slides, but for steering the pointer in pointer mode. */
internal enum class OneFingerSlide {
    NONE,

    /** Shows another part of a zoomed picture. */
    PAN,

    /** Presses where the finger went down and keeps the pointer under it. */
    DRAG_UNDER_FINGER,

    /** Moves what an on-screen mouse key holds, wherever the finger is. */
    CARRY,
}

internal fun oneFingerSlide(canControl: Boolean, keyHeld: Boolean, onPicture: Boolean): OneFingerSlide = when {
    !canControl -> OneFingerSlide.PAN
    keyHeld -> OneFingerSlide.CARRY
    onPicture -> OneFingerSlide.DRAG_UNDER_FINGER
    else -> OneFingerSlide.NONE
}

/**
 * Whether a tap clicks, and in touch mode a finger that stays put. There is nothing to click beside
 * the picture then. [keyHeld] says that an on-screen mouse key is down: a click would let go of what
 * it holds.
 */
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
 * Whichever is first to get further than that, and is more than the other one, is what they do.
 *
 * It is no ratio: fingers that are close to each other change theirs by several percent with every
 * step of a slide.
 */
internal fun twoFingerIntent(travel: Float, spanChange: Float, slop: Float): TwoFingerIntent = when {
    travel > slop && travel > abs(spanChange) -> TwoFingerIntent.SLIDE
    abs(spanChange) > slop && abs(spanChange) > travel -> TwoFingerIntent.PINCH
    else -> TwoFingerIntent.UNDECIDED
}

/** Whether this device draws the computer's pointer on the picture. */
internal fun drawsPointer(
    hasPicture: Boolean,
    mode: RemoteDesktopTouchMode,
    canControl: Boolean,
    mouseKeysShown: Boolean,
    hostShowsPointer: Boolean,
    pointerInPicture: Boolean,
    mouseOver: Boolean = false,
    cursorImages: Boolean = false,
): Boolean = when {
    !hasPicture -> false
    cursorImages && (!hostShowsPointer || pointerInPicture) -> false
    // Never draw a second pointer when the frame already contains a visible one.
    pointerInPicture && hostShowsPointer -> false
    canControl && mouseOver -> true
    // The finger is not on the pointer, so losing sight of it means losing track of it.
    canControl && mode == RemoteDesktopTouchMode.TRACKPAD -> true
    pointerInPicture -> false
    canControl -> mouseKeysShown
    else -> hostShowsPointer
}

internal fun mouseKeysVisible(preferred: Boolean, connected: Boolean): Boolean = preferred && !connected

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
