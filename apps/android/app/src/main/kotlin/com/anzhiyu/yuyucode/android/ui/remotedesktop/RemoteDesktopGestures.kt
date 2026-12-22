package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlin.math.hypot

/** Touch interaction mode for the mobile remote desktop surface. */
enum class RemoteDesktopTouchMode {
    /** "Pointer" on screen: fingers move the computer's pointer from wherever they are. */
    TRACKPAD,

    /** "Touch" on screen: fingers act on what is under them. */
    DIRECT,
}

/** Where the whole video fits the viewer canvas, in pixels. */
internal data class VideoCanvasRect(
    val left: Float,
    val top: Float,
    val width: Float,
    val height: Float,
) {
    val bounds: Rect
        get() = Rect(left, top, left + width, top + height)
}

/** Computes the aspect-fit rectangle for a `[videoWidth x videoHeight]` stream inside `[containerWidth x containerHeight]`. */
internal fun computeLetterboxRect(
    containerWidth: Float,
    containerHeight: Float,
    videoWidth: Int,
    videoHeight: Int,
): VideoCanvasRect {
    if (containerWidth <= 0f || containerHeight <= 0f) {
        return VideoCanvasRect(0f, 0f, 0f, 0f)
    }
    val safeW = videoWidth.coerceAtLeast(1).toFloat()
    val safeH = videoHeight.coerceAtLeast(1).toFloat()
    val containerAspect = containerWidth / containerHeight
    val videoAspect = safeW / safeH
    return if (videoAspect > containerAspect) {
        val w = containerWidth
        val h = w / videoAspect
        VideoCanvasRect(left = 0f, top = (containerHeight - h) * 0.5f, width = w, height = h)
    } else {
        val h = containerHeight
        val w = h * videoAspect
        VideoCanvasRect(left = (containerWidth - w) * 0.5f, top = 0f, width = w, height = h)
    }
}

/** Moves the pointer by a finger's motion one to one, and the picture with it at the edges. */
internal fun TrackpadViewportState.carried(delta: Offset, picture: VideoCanvasRect): TrackpadViewportState {
    if (picture.width <= 0f || picture.height <= 0f) return this
    return withRemoteCursor(
        x = cursorX + delta.x / (picture.width * zoom),
        y = cursorY + delta.y / (picture.height * zoom),
    )
}

private const val DOUBLE_TAP_WINDOW_MS = 240L
private const val SINGLE_TAP_COMMIT_MS = 190L
private const val LONG_PRESS_MS = 420L
private const val TWO_FINGER_TAP_MS = 260L

/** A picture zoomed by less than this is taken for one that fits the screen. */
internal const val ZOOMED: Float = 1.02f

/**
 * Turns fingers on the picture into input for the computer.
 *
 * - **Pointer mode** ([RemoteDesktopTouchMode.TRACKPAD]): one finger moves the pointer from wherever
 *   it is, a tap clicks at the pointer, and a finger that stays put holds the left button, so that
 *   sliding on drags. A second tap that slides drags too.
 * - **Touch mode** ([RemoteDesktopTouchMode.DIRECT]): a tap clicks where the finger is, a slide drags
 *   from there, and a finger that stays put clicks the right button.
 * - In both, two fingers scroll when they slide, zoom when they pinch and click the right button when
 *   they tap.
 *
 * The on-screen mouse keys go through the same [input]. While one of them is down, a finger here only
 * moves the pointer, which drags what the key holds.
 */
internal suspend fun PointerInputScope.detectRemoteDesktopGestures(
    coroutineScope: CoroutineScope,
    input: RemoteDesktopInput,
    getTouchMode: () -> RemoteDesktopTouchMode,
    getCanControl: () -> Boolean,
    getViewport: () -> TrackpadViewportState,
    setViewport: (TrackpadViewportState) -> Unit,
    getVideoRect: () -> VideoCanvasRect,
    getDesktopSize: () -> Pair<Int, Int>,
    getActiveModifiers: () -> List<RemoteDesktopModifier>,
    onConsumeOneShotModifiers: () -> Unit,
    onSetLocalDragging: (Boolean) -> Unit,
    onHapticTick: () -> Unit,
    onReadOnlyTouchAttempt: () -> Unit,
) {
    val touchSlop = viewConfiguration.touchSlop
    val edgeTolerance = 16.dp.toPx()

    var lastTapTimeMs = 0L
    var lastTapPosition = Offset.Zero
    var pendingSingleTapJob: Job? = null

    /** Whether [at] is on the picture, or close enough to one of its edges to mean it. */
    fun isOnPicture(at: Offset): Boolean =
        getViewport().drawn(getVideoRect().bounds).inflate(edgeTolerance).contains(at)

    fun desktopPoint(at: Offset): Pair<Float, Float> {
        val rect = getVideoRect()
        return getViewport().screenToDesktopNormalized(
            viewX = at.x,
            viewY = at.y,
            videoLeft = rect.left,
            videoTop = rect.top,
            videoWidth = rect.width,
            videoHeight = rect.height,
        )
    }

    /** Puts the pointer under the finger, here and on the computer. */
    fun pointAt(at: Offset): Pair<Double, Double> {
        val (x, y) = desktopPoint(at)
        setViewport(getViewport().withRemoteCursor(x, y, edgeFollow = false))
        input.send(RemoteDesktopInputEvent.MouseMove(x.toDouble(), y.toDouble()))
        return x.toDouble() to y.toDouble()
    }

    /** Clicks under the finger, or at the pointer when [at] is null. */
    fun click(
        button: RemoteDesktopMouseButton,
        action: RemoteDesktopMouseAction,
        at: Offset?,
        modifiers: List<RemoteDesktopModifier> = getActiveModifiers(),
    ) {
        val point = at?.let(::pointAt)
        input.send(
            RemoteDesktopInputEvent.MouseButton(
                button = button,
                action = action,
                x = point?.first,
                y = point?.second,
                modifiers = modifiers,
            ),
        )
        if (modifiers.isNotEmpty()) onConsumeOneShotModifiers()
    }

    awaitEachGesture {
        val firstDown = awaitFirstDown(requireUnconsumed = false)
        val downTimeMs = SystemClock.uptimeMillis()
        val downPosition = firstDown.position
        val mode = getTouchMode()
        val direct = mode == RemoteDesktopTouchMode.DIRECT
        val canControl = getCanControl()
        val onPicture = isOnPicture(downPosition)
        val target = if (direct) downPosition else null

        val timeSinceLastTap = downTimeMs - lastTapTimeMs
        val distFromLastTap = (downPosition - lastTapPosition).getDistance()
        val secondTap = timeSinceLastTap in 1L..DOUBLE_TAP_WINDOW_MS &&
            (!direct || distFromLastTap < touchSlop * 4f)
        // The first tap is a part of whatever this one turns into, so it makes no click of its own.
        if (secondTap) pendingSingleTapJob?.cancel()

        // What this finger does since it left its spot, or null while it stays there.
        var slide: OneFingerSlide? = null
        var longPressTriggered = false
        var multiTouchEntered = false
        var multiTouchStartTimeMs = 0L
        var multiTouchMaxMove = 0f
        var twoFingers = TwoFingerIntent.UNDECIDED

        var prevSinglePos = downPosition
        var firstTwoCentroid = Offset.Zero
        var firstTwoSpan = 0f
        var prevTwoCentroid = Offset.Zero
        var prevTwoSpan = 0f

        fun pressLeft(at: Offset?) {
            val modifiers = getActiveModifiers()
            val point = at?.let(::pointAt)
            input.press(
                button = RemoteDesktopMouseButton.LEFT,
                source = RemoteDesktopInput.Source.PICTURE,
                modifiers = modifiers,
                x = point?.first,
                y = point?.second,
            )
            if (modifiers.isNotEmpty()) onConsumeOneShotModifiers()
        }

        fun releaseLeft() {
            val cursor = getViewport().takeIf { direct }
            input.release(
                button = RemoteDesktopMouseButton.LEFT,
                source = RemoteDesktopInput.Source.PICTURE,
                x = cursor?.cursorX?.toDouble(),
                y = cursor?.cursorY?.toDouble(),
            )
        }

        val longPressJob = if (canControl) {
            coroutineScope.launch {
                delay(LONG_PRESS_MS)
                if (slide != null || multiTouchEntered) return@launch
                when (longPress(mode, getCanControl(), input.keyHeld, secondTap, onPicture)) {
                    LongPress.NONE -> return@launch
                    LongPress.HOLD_LEFT -> {
                        pressLeft(at = null)
                        onSetLocalDragging(true)
                    }
                    LongPress.RIGHT_CLICK ->
                        click(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.CLICK, target)
                }
                longPressTriggered = true
                lastTapTimeMs = 0L
                onHapticTick()
            }
        } else {
            null
        }

        try {
            while (true) {
                val event = awaitPointerEvent()
                val pressed = event.changes.filter { it.pressed }

                if (pressed.isEmpty()) {
                    longPressJob?.cancel()
                    // A gesture the system takes over ends with changes that are consumed already.
                    if (event.changes.any { it.isConsumed }) break

                    val upTimeMs = SystemClock.uptimeMillis()
                    if (multiTouchEntered) {
                        val tapped = upTimeMs - multiTouchStartTimeMs <= TWO_FINGER_TAP_MS &&
                            multiTouchMaxMove < touchSlop * 1.8f && twoFingers == TwoFingerIntent.UNDECIDED
                        if (tapped && !canControl) {
                            onReadOnlyTouchAttempt()
                        } else if (tapped && !input.keyHeld) {
                            onHapticTick()
                            click(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.CLICK, at = null)
                        }
                    } else if (slide == null && !longPressTriggered) {
                        if (!canControl) {
                            onReadOnlyTouchAttempt()
                        } else if (!tapClicks(mode, getCanControl(), input.keyHeld, onPicture)) {
                            Unit
                        } else if (secondTap) {
                            lastTapTimeMs = 0L
                            click(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOUBLE_CLICK, target)
                        } else {
                            lastTapTimeMs = upTimeMs
                            lastTapPosition = downPosition
                            val modifiers = getActiveModifiers()
                            pendingSingleTapJob?.cancel()
                            pendingSingleTapJob = coroutineScope.launch {
                                delay(SINGLE_TAP_COMMIT_MS)
                                if (input.keyHeld) return@launch
                                click(
                                    RemoteDesktopMouseButton.LEFT,
                                    RemoteDesktopMouseAction.CLICK,
                                    target,
                                    modifiers,
                                )
                            }
                        }
                    }
                    break
                }

                if (pressed.size >= 2) {
                    longPressJob?.cancel()
                    pendingSingleTapJob?.cancel()
                    pendingSingleTapJob = null

                    val p0 = pressed[0].position
                    val p1 = pressed[1].position
                    val centroid = Offset((p0.x + p1.x) * 0.5f, (p0.y + p1.y) * 0.5f)
                    val span = hypot((p1.x - p0.x).toDouble(), (p1.y - p0.y).toDouble()).toFloat()

                    if (!multiTouchEntered) {
                        multiTouchEntered = true
                        multiTouchStartTimeMs = SystemClock.uptimeMillis()
                        firstTwoCentroid = centroid
                        firstTwoSpan = span
                        prevTwoCentroid = centroid
                        prevTwoSpan = span.coerceAtLeast(1f)
                        releaseLeft()
                        onSetLocalDragging(false)
                    } else {
                        val panDelta = centroid - prevTwoCentroid
                        multiTouchMaxMove += panDelta.getDistance()
                        val zoomChange = if (prevTwoSpan > 8f && span > 8f) span / prevTwoSpan else 1f
                        val rect = getVideoRect()
                        val safeRectW = rect.width.coerceAtLeast(1f)
                        val safeRectH = rect.height.coerceAtLeast(1f)

                        twoFingers = twoFingerIntent(
                            current = twoFingers,
                            travel = (centroid - firstTwoCentroid).getDistance(),
                            spanChange = span - firstTwoSpan,
                            stepZoom = zoomChange,
                            slop = touchSlop,
                        )
                        val zoomed = getViewport().zoom > ZOOMED
                        when {
                            twoFingers == TwoFingerIntent.UNDECIDED -> Unit

                            panDelta == Offset.Zero && zoomChange == 1f -> Unit

                            twoFingers == TwoFingerIntent.PINCH -> setViewport(
                                getViewport().applyPinchZoom(
                                    zoomFactor = zoomChange,
                                    focusViewportX = (centroid.x - rect.left) / safeRectW,
                                    focusViewportY = (centroid.y - rect.top) / safeRectH,
                                    panDeltaViewportX = panDelta.x / safeRectW,
                                    panDeltaViewportY = panDelta.y / safeRectH,
                                ),
                            )

                            twoFingersScroll(mode, canControl, zoomed) -> {
                                // In touch mode this scrolls what is under the fingers.
                                val at = firstTwoCentroid.takeIf { direct && isOnPicture(it) }?.let(::desktopPoint)
                                if (at != null) {
                                    setViewport(getViewport().withRemoteCursor(at.first, at.second, edgeFollow = false))
                                }
                                input.send(
                                    fingerScroll(panDelta.x, panDelta.y, at?.first?.toDouble(), at?.second?.toDouble()),
                                )
                            }

                            zoomed -> setViewport(
                                getViewport().applyDirectPan(
                                    deltaViewportX = panDelta.x / safeRectW,
                                    deltaViewportY = panDelta.y / safeRectH,
                                ),
                            )
                        }

                        prevTwoCentroid = centroid
                        if (span > 8f) prevTwoSpan = span
                    }
                    event.changes.forEach { if (it.positionChanged()) it.consume() }
                    continue
                }

                // Single pointer active
                if (multiTouchEntered) {
                    // Wait for remaining finger to lift cleanly after a multi-touch gesture.
                    event.changes.forEach { if (it.positionChanged()) it.consume() }
                    continue
                }

                val change = pressed[0]
                val currentPos = change.position
                val delta = currentPos - prevSinglePos
                prevSinglePos = currentPos

                if (direct && longPressTriggered) {
                    change.consume()
                    continue
                }

                if (slide == null && (currentPos - downPosition).getDistance() >= touchSlop) {
                    longPressJob?.cancel()
                    val started = oneFingerSlide(mode, canControl, input.keyHeld, secondTap, onPicture)
                    slide = started
                    when (started) {
                        OneFingerSlide.PRESS_AND_MOVE -> {
                            lastTapTimeMs = 0L
                            if (!longPressTriggered) {
                                pressLeft(at = null)
                                onHapticTick()
                            }
                        }
                        OneFingerSlide.DRAG_UNDER_FINGER -> {
                            pendingSingleTapJob?.cancel()
                            pendingSingleTapJob = null
                            pressLeft(at = downPosition)
                        }
                        else -> Unit
                    }
                    if (started != OneFingerSlide.NONE && started != OneFingerSlide.PAN) onSetLocalDragging(true)
                }

                val active = slide
                if (active != null && active != OneFingerSlide.NONE && (delta.x != 0f || delta.y != 0f)) {
                    val rect = getVideoRect()
                    when (active) {
                        OneFingerSlide.NONE -> Unit

                        OneFingerSlide.PAN ->
                            if (getViewport().zoom > ZOOMED && rect.width > 1f && rect.height > 1f) {
                                setViewport(
                                    getViewport().applyDirectPan(
                                        deltaViewportX = delta.x / rect.width,
                                        deltaViewportY = delta.y / rect.height,
                                    ),
                                )
                            }

                        OneFingerSlide.MOVE, OneFingerSlide.PRESS_AND_MOVE -> {
                            val (desktopW, desktopH) = getDesktopSize()
                            val moveResult = getViewport().applyTrackpadDelta(
                                rawDxPx = delta.x,
                                rawDyPx = delta.y,
                                surfaceWidthPx = rect.width.coerceAtLeast(size.width.toFloat()),
                                surfaceHeightPx = rect.height.coerceAtLeast(size.height.toFloat()),
                                desktopWidth = desktopW,
                                desktopHeight = desktopH,
                            )
                            setViewport(moveResult.state)
                            if (moveResult.remoteDx != 0.0 || moveResult.remoteDy != 0.0) {
                                input.send(
                                    RemoteDesktopInputEvent.MouseMoveRel(
                                        dx = moveResult.remoteDx,
                                        dy = moveResult.remoteDy,
                                    ),
                                )
                            }
                        }

                        OneFingerSlide.CARRY -> {
                            val moved = getViewport().carried(delta, rect)
                            setViewport(moved)
                            input.send(
                                RemoteDesktopInputEvent.MouseMove(moved.cursorX.toDouble(), moved.cursorY.toDouble()),
                            )
                        }

                        OneFingerSlide.DRAG_UNDER_FINGER -> pointAt(currentPos)
                    }
                    change.consume()
                }
            }
        } finally {
            longPressJob?.cancel()
            releaseLeft()
            onSetLocalDragging(false)
        }
    }
}

/**
 * High-contrast local cursor overlay, so the user always has instant 1:1 visual pointer feedback
 * over both light and dark host windows.
 */
@Composable
internal fun RemoteDesktopCursorOverlay(
    viewport: TrackpadViewportState,
    videoRect: VideoCanvasRect,
    shape: String,
    modifier: Modifier = Modifier,
) {
    if (videoRect.width <= 0f || videoRect.height <= 0f) return
    val (vx, vy) = viewport.desktopToViewportNormalized(viewport.cursorX, viewport.cursorY)
    val px = videoRect.left + vx * videoRect.width
    val py = videoRect.top + vy * videoRect.height

    Canvas(modifier = modifier.fillMaxSize()) {
        val densityScale = density
        when (shape) {
            "ibeam" -> {
                val halfH = 10f * densityScale
                val serif = 3.5f * densityScale
                val outline = Stroke(width = 3.2f * densityScale, cap = StrokeCap.Round)
                val inner = Stroke(width = 1.5f * densityScale, cap = StrokeCap.Round)
                // Dark halo + bright core
                drawLine(Color.Black.copy(alpha = 0.72f), Offset(px, py - halfH), Offset(px, py + halfH), strokeWidth = outline.width, cap = StrokeCap.Round)
                drawLine(Color.Black.copy(alpha = 0.72f), Offset(px - serif, py - halfH), Offset(px + serif, py - halfH), strokeWidth = outline.width, cap = StrokeCap.Round)
                drawLine(Color.Black.copy(alpha = 0.72f), Offset(px - serif, py + halfH), Offset(px + serif, py + halfH), strokeWidth = outline.width, cap = StrokeCap.Round)
                drawLine(Color.White, Offset(px, py - halfH), Offset(px, py + halfH), strokeWidth = inner.width, cap = StrokeCap.Round)
                drawLine(Color.White, Offset(px - serif, py - halfH), Offset(px + serif, py - halfH), strokeWidth = inner.width, cap = StrokeCap.Round)
                drawLine(Color.White, Offset(px - serif, py + halfH), Offset(px + serif, py + halfH), strokeWidth = inner.width, cap = StrokeCap.Round)
            }

            "crosshair" -> {
                val arm = 8.5f * densityScale
                drawLine(Color.Black.copy(alpha = 0.7f), Offset(px - arm, py), Offset(px + arm, py), strokeWidth = 3f * densityScale, cap = StrokeCap.Round)
                drawLine(Color.Black.copy(alpha = 0.7f), Offset(px, py - arm), Offset(px, py + arm), strokeWidth = 3f * densityScale, cap = StrokeCap.Round)
                drawLine(Color.White, Offset(px - arm, py), Offset(px + arm, py), strokeWidth = 1.4f * densityScale, cap = StrokeCap.Round)
                drawLine(Color.White, Offset(px, py - arm), Offset(px, py + arm), strokeWidth = 1.4f * densityScale, cap = StrokeCap.Round)
            }

            "pointingHand", "pointer", "hand" -> {
                val s = densityScale
                val handPath = Path().apply {
                    moveTo(px, py)
                    lineTo(px, py + 11f * s)
                    lineTo(px - 3.2f * s, py + 9.2f * s)
                    lineTo(px - 4.4f * s, py + 11.4f * s)
                    lineTo(px + 1.8f * s, py + 17.5f * s)
                    lineTo(px + 9.6f * s, py + 17.5f * s)
                    lineTo(px + 11f * s, py + 10.2f * s)
                    lineTo(px + 8.5f * s, py + 8.5f * s)
                    lineTo(px + 6.2f * s, py + 9.5f * s)
                    lineTo(px + 6.2f * s, py + 7.2f * s)
                    lineTo(px + 3.4f * s, py + 7.2f * s)
                    lineTo(px + 3.4f * s, py + 0f)
                    close()
                }
                drawPath(handPath, color = Color.White)
                drawPath(
                    path = handPath,
                    color = Color(0xFF111318),
                    style = Stroke(width = 1.5f * s, join = StrokeJoin.Round, cap = StrokeCap.Round),
                )
            }

            "resizeHorizontal", "ew-resize" -> {
                val s = densityScale
                val arm = 9f * s
                val tip = 3.5f * s
                val path = Path().apply {
                    moveTo(px - arm, py)
                    lineTo(px - arm + tip, py - tip)
                    moveTo(px - arm, py)
                    lineTo(px - arm + tip, py + tip)
                    moveTo(px - arm, py)
                    lineTo(px + arm, py)
                    lineTo(px + arm - tip, py - tip)
                    moveTo(px + arm, py)
                    lineTo(px + arm - tip, py + tip)
                }
                drawPath(path, color = Color.Black.copy(alpha = 0.72f), style = Stroke(width = 3.2f * s, cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawPath(path, color = Color.White, style = Stroke(width = 1.5f * s, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }

            "resizeVertical", "ns-resize" -> {
                val s = densityScale
                val arm = 9f * s
                val tip = 3.5f * s
                val path = Path().apply {
                    moveTo(px, py - arm)
                    lineTo(px - tip, py - arm + tip)
                    moveTo(px, py - arm)
                    lineTo(px + tip, py - arm + tip)
                    moveTo(px, py - arm)
                    lineTo(px, py + arm)
                    lineTo(px - tip, py + arm - tip)
                    moveTo(px, py + arm)
                    lineTo(px + tip, py + arm - tip)
                }
                drawPath(path, color = Color.Black.copy(alpha = 0.72f), style = Stroke(width = 3.2f * s, cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawPath(path, color = Color.White, style = Stroke(width = 1.5f * s, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }

            else -> {
                // Crisp desktop arrow cursor anchored at tip (px, py).
                val s = densityScale
                val shadowPath = Path().apply {
                    moveTo(px + 1f * s, py + 1.5f * s)
                    lineTo(px + 1f * s, py + 18.5f * s)
                    lineTo(px + 5.6f * s, py + 14.3f * s)
                    lineTo(px + 8.9f * s, py + 21f * s)
                    lineTo(px + 11.4f * s, py + 19.7f * s)
                    lineTo(px + 8.1f * s, py + 13.1f * s)
                    lineTo(px + 14.1f * s, py + 13.1f * s)
                    close()
                }
                val arrowPath = Path().apply {
                    moveTo(px, py)
                    lineTo(px, py + 17.5f * s)
                    lineTo(px + 4.8f * s, py + 13.2f * s)
                    lineTo(px + 8.1f * s, py + 19.9f * s)
                    lineTo(px + 10.6f * s, py + 18.6f * s)
                    lineTo(px + 7.3f * s, py + 12f * s)
                    lineTo(px + 13.3f * s, py + 12f * s)
                    close()
                }
                drawPath(shadowPath, color = Color.Black.copy(alpha = 0.35f))
                drawPath(arrowPath, color = Color(0xFF111318))
                drawPath(
                    path = arrowPath,
                    color = Color.White,
                    style = Stroke(width = 1.6f * s, join = StrokeJoin.Round, cap = StrokeCap.Round),
                )
            }
        }
    }
}
