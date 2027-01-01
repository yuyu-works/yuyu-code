package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState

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

private const val LONG_PRESS_MS = 420L
private const val TWO_FINGER_TAP_MS = 260L

/** Two fingers never come down at once, so one that goes its way waits this long for a second one. */
private const val JOIN_MS = 100L

/** What is this late waited while the app was in the background, where no frames come. */
internal const val STALE_MS: Long = 1_000L

/** A picture zoomed by less than this is taken for one that fits the screen. */
internal const val ZOOMED: Float = 1.02f

/** Where a tap clicks, which is at the pointer when [at] is null, and the modifiers that go with it. */
private class TapAim(val at: Offset?, val modifiers: List<RemoteDesktopModifier>)

/**
 * Turns fingers on the picture into input for the computer.
 *
 * - **Pointer mode** ([RemoteDesktopTouchMode.TRACKPAD]): one finger moves the pointer from wherever
 *   it is, and a tap clicks at the pointer. A second tap that stays put holds the left button, so that
 *   sliding on drags. [RemoteDesktopTrackpadTouch] tells these apart.
 * - **Touch mode** ([RemoteDesktopTouchMode.DIRECT]): a tap clicks where the finger is, a slide drags
 *   from there, and a finger that stays put clicks the right button.
 * - In both, two fingers scroll when they slide, zoom when they pinch and click the right button when
 *   they tap. In touch mode they do so where they came down, else at the pointer. A page they let go of
 *   in a slide goes on by itself until the next touch. [RemoteDesktopTaps] tells when a tap of one
 *   finger clicks.
 *
 * The on-screen mouse keys go through the same [input]. While one of them is down, a finger here only
 * moves the pointer, which drags what the key holds.
 */
internal suspend fun PointerInputScope.detectRemoteDesktopGestures(
    coroutineScope: CoroutineScope,
    input: RemoteDesktopInput,
    scroll: RemoteDesktopScroll,
    getTouchMode: () -> RemoteDesktopTouchMode,
    getCanControl: () -> Boolean,
    getPointerSpeed: () -> Float,
    getViewport: () -> TrackpadViewportState,
    setViewport: (TrackpadViewportState) -> Unit,
    getVideoRect: () -> VideoCanvasRect,
    getDisplay: () -> RemoteDesktopDisplay?,
    isMac: () -> Boolean,
    getActiveModifiers: () -> List<RemoteDesktopModifier>,
    onConsumeOneShotModifiers: (List<RemoteDesktopModifier>) -> Unit,
    onSetLocalDragging: (Boolean) -> Unit,
    onHapticTick: () -> Unit,
    onReadOnlyTouchAttempt: () -> Unit,
) {
    val touchSlop = viewConfiguration.touchSlop
    val edgeTolerance = 16.dp.toPx()

    val taps = RemoteDesktopTaps(input.takesClicks)
    var revision = input.mouse.revision
    fun mouseMoved() = revision != input.mouse.revision
    fun PointerInputChange.fromMouse() = isConsumed &&
        (type == PointerType.Mouse || type == PointerType.Touch && input.touchpadSample)
    val trackpad = RemoteDesktopTrackpadTouch(taps)
    var aim = TapAim(at = null, modifiers = emptyList())
    var clock: Job? = null
    var gliding: Job? = null

    /** The way of a finger that waits for a second one. */
    val early = ArrayList<PointerInputChange>()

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
        clicks: Int? = null,
    ) {
        val point = at?.let(::pointAt) ?: getViewport().let { it.cursorX.toDouble() to it.cursorY.toDouble() }
        input.send(
            RemoteDesktopInputEvent.MouseButton(
                button = button,
                action = action,
                x = point.first,
                y = point.second,
                modifiers = modifiers,
                clicks = clicks,
            ),
        )
        if (modifiers.isNotEmpty()) onConsumeOneShotModifiers(modifiers)
    }

    fun rememberReleasedTap() {
        val pending = taps.last ?: return
        input.pictureTaps = taps
        if (taps.deadline == null) {
            input.finishPictureTap = {
                input.finishPictureTap = null
                if (taps.last === pending) taps.forget()
            }
            return
        }
        input.onDeferredClick()
        // Keep the desktop coordinates from lift, before any cursor echo or relayout.
        val (x, y) = aim.at?.let(::desktopPoint) ?: getViewport().let { it.cursorX to it.cursorY }
        val modifiers = aim.modifiers
        input.finishPictureTap = finish@{
            input.finishPictureTap = null
            // A second finger-down suspends the timer, but the lifted tap still belongs before the key.
            if (taps.last !== pending || mouseMoved()) return@finish
            taps.forget()
            if (!getCanControl() || input.keyHeld) return@finish
            input.send(RemoteDesktopInputEvent.MouseButton(
                RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK, x.toDouble(), y.toDouble(), modifiers,
            ))
            if (modifiers.isNotEmpty()) onConsumeOneShotModifiers(modifiers)
        }
    }

    fun pressLeft(at: Offset?, modifiers: List<RemoteDesktopModifier>) {
        val point = at?.let(::pointAt) ?: getViewport().let { it.cursorX.toDouble() to it.cursorY.toDouble() }
        input.press(
            button = RemoteDesktopMouseButton.LEFT,
            source = RemoteDesktopInput.Source.PICTURE,
            modifiers = modifiers,
            x = point.first,
            y = point.second,
        )
        if (modifiers.isNotEmpty()) onConsumeOneShotModifiers(modifiers)
    }

    /** Moves the pointer by a step of the finger, further for a quick one. */
    fun movePointer(step: RemoteDesktopTouchAction.Move) {
        val rect = getVideoRect()
        val moved = getViewport().applyTrackpadDelta(
            dx = step.dx,
            dy = step.dy,
            seconds = step.seconds,
            surfaceWidth = rect.width.coerceAtLeast(size.width.toFloat()) / density,
            surfaceHeight = rect.height.coerceAtLeast(size.height.toFloat()) / density,
            sensitivity = getPointerSpeed(),
        )
        setViewport(moved)
        input.send(
            RemoteDesktopInputEvent.MouseMove(moved.cursorX.toDouble(), moved.cursorY.toDouble()),
        )
    }

    fun perform(action: RemoteDesktopTouchAction) {
        if (mouseMoved() && action != RemoteDesktopTouchAction.Release) return
        // An on-screen mouse key that is down drags already, and a click would let go of what it holds.
        val clicksHere = getCanControl() && !input.keyHeld
        val left = RemoteDesktopMouseButton.LEFT
        when (action) {
            is RemoteDesktopTouchAction.Click ->
                if (clicksHere) click(left, RemoteDesktopMouseAction.CLICK, aim.at, aim.modifiers, action.clicks)
            RemoteDesktopTouchAction.DoubleClick ->
                if (clicksHere) click(left, RemoteDesktopMouseAction.DOUBLE_CLICK, aim.at, aim.modifiers)
            RemoteDesktopTouchAction.Press -> if (clicksHere) {
                pressLeft(at = null, aim.modifiers)
                onSetLocalDragging(true)
                onHapticTick()
            }
            RemoteDesktopTouchAction.Release -> {
                val cursor = getViewport()
                input.release(
                    left,
                    RemoteDesktopInput.Source.PICTURE,
                    x = cursor.cursorX.toDouble(),
                    y = cursor.cursorY.toDouble(),
                )
            }
            is RemoteDesktopTouchAction.Move -> {
                onSetLocalDragging(true)
                movePointer(action)
            }
        }
    }

    /** Does what a touch comes down to, and later what it comes down to when no other one follows. */
    fun act(actions: List<RemoteDesktopTouchAction>) {
        actions.forEach(::perform)
        if (trackpad.deadline == null || clock?.isActive == true) return
        clock = coroutineScope.launch {
            while (trackpad.deadline != null) {
                // A frame hears of its touches first, so a finger that moved while the app was busy is
                // not taken for a still one.
                val time = withFrameMillis { it }
                // It has yet to hear that the finger went anywhere.
                if (early.isNotEmpty()) continue
                if (mouseMoved() || time - (trackpad.deadline ?: break) > STALE_MS) taps.forget()
                trackpad.tick(time).forEach(::perform)
            }
            if (taps.last == null) input.finishPictureTap = null
        }
    }

    /** Turns the wheel for a [step] of the page in dp, at [place] or else at the pointer. */
    fun scrollBy(step: Offset, place: Pair<Float, Float>?) {
        val shownWidth = getVideoRect().width * getViewport().zoom / density
        val at = place ?: getViewport().let { it.cursorX to it.cursorY }
        val wheel = scroll.turn(step, wheelUnitsPerDp(getDisplay(), shownWidth, isMac()), at) ?: return
        // The computer moves its pointer there first.
        if (place != null) {
            setViewport(getViewport().withRemoteCursor(place.first, place.second, edgeFollow = false))
        }
        input.send(wheel)
    }

    /** Lets the page go on by itself, unless this device loses control or turns to another mode or display. */
    fun glide(mode: RemoteDesktopTouchMode, place: Pair<Float, Float>?) {
        val display = getDisplay()?.index
        gliding?.cancel()
        gliding = coroutineScope.launch {
            while (true) {
                val time = withFrameMillis { it }
                if (!getCanControl() || getTouchMode() != mode || getDisplay()?.index != display) scroll.stop()
                scrollBy(scroll.glide(time) ?: break, place)
            }
        }
    }

    awaitEachGesture {
        // The mouse modifier handles and consumes physical mouse changes on the initial pass.
        var firstDown = awaitFirstDown(requireUnconsumed = false)
        while (firstDown.fromMouse()) {
            firstDown = awaitFirstDown(requireUnconsumed = false)
        }
        if (mouseMoved()) taps.forget()
        revision = input.mouse.revision
        input.mouse.touch()
        // A touch that stops a page is no tap. A mouse clicks what it points at all the same.
        val caught = scroll.stop() && firstDown.type != PointerType.Mouse
        val downPosition = firstDown.position
        val mode = getTouchMode()
        val direct = mode == RemoteDesktopTouchMode.DIRECT
        val canControl = getCanControl()
        val steers = canControl && !direct
        val onPicture = isOnPicture(downPosition)
        val target = if (direct) downPosition else null

        // What this finger does since it left its spot, or null while it stays there.
        var slide: OneFingerSlide? = null
        var longPressTriggered = false
        // Once this gesture round has acted, adding a second finger cannot become a two-finger tap.
        var acted = false
        var prevSinglePos = downPosition

        // Whether another finger can still make this one half of a slide or a pinch.
        var waits = canControl && firstDown.type == PointerType.Touch && !input.keyHeld
        var join: Job? = null

        val twoFingers = RemoteDesktopTwoFingers()
        var multiTouchEntered = false
        var multiTouchStartTimeMs = 0L
        // Which two fingers these are, since one may lift and another one take its place.
        var pair: Pair<PointerId, PointerId>? = null
        // In touch mode, the middle of where they came down, and what of the desktop is there if anything.
        var twoTarget: Offset? = null
        var twoPlace: Pair<Float, Float>? = null

        /** The next click in a row goes where the first one went, with the modifiers which that used up. */
        fun aimTap() {
            if (!taps.follows || !input.takesClicks()) aim = TapAim(target, getActiveModifiers())
        }

        fun releaseLeft() {
            val cursor = getViewport()
            input.release(
                button = RemoteDesktopMouseButton.LEFT,
                source = RemoteDesktopInput.Source.PICTURE,
                x = cursor.cursorX.toDouble(),
                y = cursor.cursorY.toDouble(),
            )
        }

        fun moveOneFinger(change: PointerInputChange) {
            val currentPos = change.position
            val delta = currentPos - prevSinglePos
            prevSinglePos = currentPos

            if (steers) {
                act(trackpad.move(currentPos / density, change.uptimeMillis))
                if (trackpad.isFollowing) change.consume()
                return
            }

            if (longPressTriggered) {
                change.consume()
                return
            }

            if (slide == null && (currentPos - downPosition).getDistance() >= touchSlop) {
                val started = oneFingerSlide(canControl, input.keyHeld, onPicture)
                slide = started
                if (started == OneFingerSlide.DRAG_UNDER_FINGER) {
                    val modifiers = if (taps.follows) aim.modifiers else getActiveModifiers()
                    taps.forget()
                    pressLeft(at = downPosition, modifiers)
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

        /** No other finger came, so this one does by itself what it has done so far. */
        fun goAhead() {
            waits = false
            if (mouseMoved()) early.clear()
            val way = early.toList()
            early.clear()
            way.forEach(::moveOneFinger)
        }

        fun moveTwoFingers(step: RemoteDesktopTwoFingers.Step, middle: Offset) {
            val rect = getVideoRect()
            val safeRectW = rect.width.coerceAtLeast(1f)
            val safeRectH = rect.height.coerceAtLeast(1f)
            val pan = step.pan * density
            when {
                twoFingers.intent == TwoFingerIntent.PINCH -> setViewport(
                    getViewport().applyPinchZoom(
                        zoomFactor = step.zoom,
                        focusViewportX = (middle.x - rect.left) / safeRectW,
                        focusViewportY = (middle.y - rect.top) / safeRectH,
                        panDeltaViewportX = pan.x / safeRectW,
                        panDeltaViewportY = pan.y / safeRectH,
                    ),
                )

                canControl -> if (getCanControl()) scrollBy(step.pan, twoPlace)

                getViewport().zoom > ZOOMED -> setViewport(
                    getViewport().applyDirectPan(
                        deltaViewportX = pan.x / safeRectW,
                        deltaViewportY = pan.y / safeRectH,
                    ),
                )
            }
        }

        if (steers) {
            act(trackpad.down(downPosition / density, firstDown.uptimeMillis))
        } else if (canControl) {
            act(taps.down(downPosition / density, firstDown.uptimeMillis, reach = touchSlop * 4f / density))
        }

        // Right after a tap, a finger that stays put may be about to drag.
        val rightAfter = taps.last?.let { firstDown.uptimeMillis - it.time < RemoteDesktopTaps.WAIT_MS } == true
        val longPressJob = if (canControl && direct && !rightAfter && !caught) {
            coroutineScope.launch {
                delay(LONG_PRESS_MS)
                goAhead()
                if (acted || slide != null || multiTouchEntered || mouseMoved()) return@launch
                if (!tapClicks(mode, getCanControl(), input.keyHeld, onPicture)) return@launch
                click(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.CLICK, target)
                longPressTriggered = true
                onHapticTick()
            }
        } else {
            null
        }

        try {
            while (true) {
                val event = awaitPointerEvent()
                val fingers = event.changes.filterNot { it.fromMouse() }
                if (fingers.isEmpty()) continue
                val pressed = fingers.filter { it.pressed }
                val time = fingers[0].uptimeMillis
                if (mouseMoved()) {
                    // A resting finger cannot reclaim the pointer with a tap, a hold or a tremor.
                    acted = true
                    longPressJob?.cancel()
                    early.clear()
                    taps.forget()
                    if (pressed.isEmpty()) break
                    val moved = pressed.any {
                        it.positionChanged() && (it.position - prevSinglePos).getDistance() >= touchSlop
                    }
                    if (!moved) continue
                    revision = input.mouse.revision
                    input.mouse.touch()
                }

                // A gesture the system takes over ends with changes that are consumed already.
                if (pressed.isEmpty() && fingers.any { it.isConsumed }) break

                if (pressed.size < 2 && pair != null) {
                    pair = null
                    if (canControl && twoFingers.intent == TwoFingerIntent.SLIDE) {
                        scroll.release(twoFingers.lift(time, viewConfiguration.maximumFlingVelocity / density), time)
                        glide(mode, twoPlace)
                    }
                }

                if (pressed.isEmpty()) {
                    longPressJob?.cancel()
                    goAhead()
                    val lifted = fingers[0]
                    if (multiTouchEntered) {
                        val tapped = !acted &&
                            time - multiTouchStartTimeMs <= TWO_FINGER_TAP_MS &&
                            twoFingers.intent == TwoFingerIntent.UNDECIDED
                        val clicks = tapClicks(mode, getCanControl(), input.keyHeld, onPicture = twoPlace != null)
                        if (tapped && !canControl) {
                            onReadOnlyTouchAttempt()
                        } else if (tapped && !caught && clicks) {
                            onHapticTick()
                            click(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.CLICK, twoTarget)
                        }
                    } else if (steers && trackpad.isFollowing) {
                        act(trackpad.up(lifted.position / density, time))
                    } else if (!acted && slide == null && !longPressTriggered) {
                        if (!canControl) {
                            onReadOnlyTouchAttempt()
                        } else if (caught || !tapClicks(mode, getCanControl(), input.keyHeld, onPicture)) {
                            Unit
                        } else if (steers) {
                            aimTap()
                            act(trackpad.up(lifted.position / density, time))
                        } else {
                            aimTap()
                            act(taps.tap(downPosition / density, time))
                        }
                        rememberReleasedTap()
                    }
                    break
                }

                // Whoever comes later than this is not the second of two that came together.
                if (waits && time - firstDown.uptimeMillis > JOIN_MS) goAhead()

                if (pressed.size >= 2) {
                    longPressJob?.cancel()
                    val (first, second) = pressed
                    val middle = (first.position + second.position) / 2f

                    if (!multiTouchEntered) {
                        if (longPressTriggered || slide != null || (steers && trackpad.isFollowing)) {
                            acted = true
                        }
                        multiTouchEntered = true
                        multiTouchStartTimeMs = time
                        twoTarget = middle.takeIf { direct }
                        twoPlace = twoTarget?.takeIf(::isOnPicture)?.let(::desktopPoint)
                        waits = false
                        early.clear()
                        act(if (steers) trackpad.cancel() else taps.cancel())
                        releaseLeft()
                        onSetLocalDragging(false)
                    }
                    if (pair == first.id to second.id) {
                        // An app that is busy hears of several places at once.
                        for ((a, b) in first.historical.zip(second.historical)) {
                            twoFingers.pass(a.position / density, b.position / density, a.uptimeMillis)
                        }
                        twoFingers.move(first.position / density, second.position / density, time)
                            ?.let { moveTwoFingers(it, middle) }
                    } else {
                        pair = first.id to second.id
                        scroll.stop()
                        twoFingers.land(first.position / density, second.position / density, time)
                    }
                    fingers.forEach { if (it.positionChanged()) it.consume() }
                    continue
                }

                // Single pointer active
                if (multiTouchEntered) {
                    // Wait for remaining finger to lift cleanly after a multi-touch gesture.
                    fingers.forEach { if (it.positionChanged()) it.consume() }
                    continue
                }

                val change = pressed[0]
                if (!waits) {
                    moveOneFinger(change)
                    continue
                }
                early += change
                change.consume()
                if (join == null) {
                    join = coroutineScope.launch {
                        while (waits) if (withFrameMillis { it } - firstDown.uptimeMillis > JOIN_MS) goAhead()
                    }
                }
            }
        } finally {
            longPressJob?.cancel()
            join?.cancel()
            early.clear()
            act(if (steers) trackpad.cancel() else taps.cancel())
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
    viewport: () -> TrackpadViewportState,
    videoRect: VideoCanvasRect,
    shape: String,
    picture: RemoteDesktopCursorPicture? = null,
    modifier: Modifier = Modifier,
) {
    if (videoRect.width <= 0f || videoRect.height <= 0f) return

    Canvas(modifier = modifier.fillMaxSize()) {
        val shown = viewport()
        if (picture != null) {
            val placement = cursorPicturePlacement(
                viewport = shown,
                videoRect = videoRect,
                density = density,
                widthDp = picture.widthDp,
                heightDp = picture.heightDp,
                hotXDp = picture.hotXDp,
                hotYDp = picture.hotYDp,
            )
            drawImage(
                image = picture.bitmap,
                dstOffset = IntOffset(placement.leftPx, placement.topPx),
                dstSize = IntSize(placement.widthPx, placement.heightPx),
                filterQuality = FilterQuality.High,
            )
            return@Canvas
        }
        val (vx, vy) = shown.desktopToViewportNormalized(shown.cursorX, shown.cursorY)
        val px = videoRect.left + vx * videoRect.width
        val py = videoRect.top + vy * videoRect.height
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
