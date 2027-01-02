package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.hardware.input.InputManager
import android.os.Build
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.ViewTreeObserver
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.isAltPressed
import androidx.compose.ui.input.pointer.isCtrlPressed
import androidx.compose.ui.input.pointer.isMetaPressed
import androidx.compose.ui.input.pointer.isPrimaryPressed
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.isShiftPressed
import androidx.compose.ui.input.pointer.isTertiaryPressed
import androidx.compose.ui.input.pointer.motionEventSpy
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.kit.model.DesktopMouseArea
import com.anzhiyu.yuyucode.kit.model.DesktopMouseWheel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse.Kind
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal fun isDesktopMouseBack(event: KeyEvent): Boolean =
    event.keyCode == KeyEvent.KEYCODE_BACK &&
        (event.isFromSource(InputDevice.SOURCE_MOUSE) || event.isFromSource(InputDevice.SOURCE_TOUCHPAD))

/** Lives with the picture, independently of its size, density and the current touch mode. */
internal class DesktopMouseSurface(
    private val scope: CoroutineScope,
    private val input: RemoteDesktopInput,
    private val scroll: RemoteDesktopScroll,
    private val allowed: () -> Boolean,
    private val viewport: () -> TrackpadViewportState,
    private val show: (TrackpadViewportState) -> Unit,
    private val sticky: () -> StickyModifierState,
    private val consume: () -> Unit,
    private val wake: (MouseMove) -> Unit,
) {
    private val mouse get() = input.mouse
    private var pan: Job? = null
    private var deviceId: Int? = null
    private var devices = emptySet<Int>()
    private var unplugged: Int? = null
    var connected by mutableStateOf(false)
        private set
    var overPicture by mutableStateOf(false)
        private set
    private var windowPoint: Offset? = null
    var origin = Offset.Zero
        set(value) {
            if (field == value) return
            field = value
            reproject()
        }
    private var density = 1f
    private var horizontalDp = 0f
    private var verticalDp = 0f
    private var area = DesktopMouseArea(0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f)
    private var nativeDevice = 0
    private var nativeHoverExit = false
    private var hoverPosition: Offset? = null
    private var hoverMoved = false
    private var pad = false
    private var indirectFinger = false
    private var pinch: Float? = null
    private var pinchOffset = Offset.Zero
    private var swipe: DesktopMouseWheel? = null
    private var swipeStart: Offset? = null

    fun layout(next: DesktopMouseArea, scale: Float, config: ViewConfiguration) {
        val changed = area != next || density != scale
        area = next
        density = scale
        horizontalDp = config.scaledHorizontalScrollFactor / scale
        verticalDp = config.scaledVerticalScrollFactor / scale
        if (changed) reproject()
    }

    private fun reproject() {
        val point = windowPoint ?: return
        if (!allowed()) return stop()
        val at = (point - origin) / density
        val view = viewport()
        val next = mouse.relayout(at.x, at.y, view, area)
        overPicture = mouse.overPicture
        if (!mouse.pointing) {
            pan?.cancel()
            return
        }
        if (next != view) show(next)
        startPan(next)
    }

    fun devices(ids: Set<Int>) {
        val active = deviceId
        if (active != null && active in devices && active !in ids) removed(active)
        if (unplugged?.let { it in ids } == true) unplugged = null
        devices = ids
        connected = devices.isNotEmpty() || deviceId != null
    }

    fun removed(id: Int) {
        if (id == deviceId) {
            unplugged = id
            stop()
            deviceId = null
        }
        devices = devices - id
        connected = devices.isNotEmpty() || deviceId != null
    }

    fun stop(keepPosition: Boolean = false) {
        pan?.cancel()
        swipeStart = null
        if (!keepPosition) windowPoint = null
        if (keepPosition) mouse.cancel() else mouse.reset()
        overPicture = false
    }

    // Compose 1.8 exposes buttons and keyboard state but not the underlying device or gesture axes.
    // Read the batch here, never retain a pooled MotionEvent.
    fun observe(event: MotionEvent) {
        // Compose can replay a stationary hover on relayout and synthesize enters before clicks.
        val position = Offset(event.rawX, event.rawY)
        nativeHoverExit = event.actionMasked == MotionEvent.ACTION_HOVER_EXIT
        hoverMoved = event.actionMasked == MotionEvent.ACTION_HOVER_MOVE && event.buttonState == 0 &&
            event.getToolType(0) == MotionEvent.TOOL_TYPE_MOUSE && (event.deviceId != nativeDevice || position != hoverPosition)
        hoverPosition = position
        nativeDevice = event.deviceId
        pinch = null
        pinchOffset = Offset.Zero
        swipe = null
        indirectFinger = event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER &&
            (event.isFromSource(InputDevice.SOURCE_MOUSE) || event.isFromSource(InputDevice.SOURCE_TOUCHPAD))
        pad = indirectFinger || event.isFromSource(InputDevice.SOURCE_TOUCHPAD) ||
            (event.actionMasked == MotionEvent.ACTION_SCROLL && event.device?.supportsSource(InputDevice.SOURCE_TOUCHPAD) == true)
        if (Build.VERSION.SDK_INT < 34) return
        when {
            event.classification == MotionEvent.CLASSIFICATION_PINCH ||
                (pad && event.getAxisValue(MotionEvent.AXIS_GESTURE_PINCH_SCALE_FACTOR) > 0f) -> {
                val axis = MotionEvent.AXIS_GESTURE_PINCH_SCALE_FACTOR
                var factor = 1f
                for (i in 0 until event.historySize) {
                    factor *= event.getHistoricalAxisValue(axis, i).takeIf { it > 0f } ?: 1f
                }
                pinch = factor * (event.getAxisValue(axis).takeIf { it > 0f } ?: 1f)
                // Use the native span even if Compose only hit-tests the first virtual contact.
                if (event.pointerCount >= 2) {
                    pinchOffset = Offset(event.getX(1) - event.x, event.getY(1) - event.y) / 2f
                }
            }
            event.classification == MotionEvent.CLASSIFICATION_TWO_FINGER_SWIPE -> {
                fun sum(axis: Int): Float {
                    var distance = event.getAxisValue(axis)
                    for (i in 0 until event.historySize) distance += event.getHistoricalAxisValue(axis, i)
                    return distance
                }
                swipe = DesktopMouseWheel(
                    sum(MotionEvent.AXIS_GESTURE_SCROLL_X_DISTANCE), sum(MotionEvent.AXIS_GESTURE_SCROLL_Y_DISTANCE),
                    1f / density, 1f / density, true,
                )
            }
        }
        if (swipe == null || event.actionMasked == MotionEvent.ACTION_DOWN) swipeStart = null
    }

    fun pointer(event: PointerEvent) {
        input.touchpadSample = indirectFinger && (event.changes.size == 1 || pinch != null || swipe != null)
        val change = event.changes.firstOrNull {
            it.type == PointerType.Mouse || it.type == PointerType.Touch && input.touchpadSample
        } ?: return
        val cancelled = change.isConsumed && !change.pressed && change.previousPressed
        if (input.touchpadSample) event.changes.filter { it.type == PointerType.Touch }.forEach { it.consume() }
        else change.consume()
        if (nativeDevice == unplugged) return
        if (cancelled) return stop(keepPosition = true)
        // After CANCEL clears the hit path, Compose can report the old mouse's synthetic
        // HOVER_EXIT as Enter on the first finger down. Its coordinates are not a new aim.
        val type = if (nativeHoverExit) PointerEventType.Exit else event.type
        if (deviceId != nativeDevice && (type == PointerEventType.Release || type == PointerEventType.Exit)) return
        if (deviceId != null && deviceId != nativeDevice) stop()
        deviceId = nativeDevice
        connected = true
        val kind = when (type) {
            PointerEventType.Exit -> Kind.EXIT
            PointerEventType.Enter -> Kind.ENTER
            PointerEventType.Press, PointerEventType.Release -> Kind.BUTTON
            PointerEventType.Scroll -> Kind.SCROLL
            PointerEventType.Move -> Kind.MOVE
            else -> return
        }
        // Android adds scroll distance to a virtual finger. The pointer stays where it started.
        val position = if (swipe != null && kind != Kind.EXIT) {
            val start = swipeStart ?: (origin + change.position)
            swipeStart = start.takeIf { change.pressed }
            start - origin
        } else {
            swipeStart = null
            change.position + pinchOffset
        }
        val x = position.x / density
        val y = position.y / density
        if (hoverMoved && (kind == Kind.MOVE || kind == Kind.ENTER) && !allowed() && pinch == null && swipe == null) {
            hoverMoved = false
            val view = viewport()
            if (area.contains(x, y, view)) {
                val at = area.aim(x, y, view)
                wake(MouseMove(at.cursorX.toDouble(), at.cursorY.toDouble()))
            }
            return stop()
        }
        if (kind != Kind.EXIT) pinch?.let { factor ->
            val view = viewport()
            if (area.contains(x, y, view)) {
                scroll.stop()
                mouse.pinch()
                if (factor != 1f) {
                    val zoomed = view.applyPinchZoom(factor, (x - area.left) / area.width, (y - area.top) / area.height)
                    show(zoomed)
                    if (mouse.pointing) startPan(zoomed)
                }
            }
            return
        }
        val buttons = event.buttons
        var mask = 0
        if (buttons.isPrimaryPressed) mask = mask or RemoteDesktopMouse.LEFT
        if (buttons.isSecondaryPressed) mask = mask or RemoteDesktopMouse.RIGHT
        if (buttons.isTertiaryPressed) mask = mask or RemoteDesktopMouse.MIDDLE
        val mods = event.keyboardModifiers
        val modifiers = externalKeyModifiers(mods.isCtrlPressed, mods.isAltPressed, mods.isShiftPressed, mods.isMetaPressed, area.mac)
        val wheel = swipe ?: if (kind == Kind.SCROLL) {
            val delta = change.scrollDelta
            // Compose already converts the Android vertical axis to positive-down.
            DesktopMouseWheel(delta.x, delta.y, horizontalDp, verticalDp, pad || delta.x % 1f != 0f || delta.y % 1f != 0f)
        } else null
        point(if (wheel != null && kind != Kind.EXIT) Kind.SCROLL else kind, mask, x, y, change.uptimeMillis, modifiers, wheel)
    }

    // A second button can change without a touch down/up or even a pixel of pointer movement.
    fun buttonEvent(event: MotionEvent): Boolean {
        if (!mouse.pressing || event.deviceId != deviceId) return false
        if (event.getToolType(0) != MotionEvent.TOOL_TYPE_MOUSE &&
            !(indirectFinger && event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER)) return false
        val mask = when (event.actionMasked) {
            MotionEvent.ACTION_BUTTON_PRESS -> event.buttonState or event.actionButton
            MotionEvent.ACTION_BUTTON_RELEASE -> event.buttonState and event.actionButton.inv()
            else -> return false
        }
        val state = event.metaState
        val modifiers = externalKeyModifiers(
            state and KeyEvent.META_CTRL_ON != 0, state and KeyEvent.META_ALT_ON != 0,
            state and KeyEvent.META_SHIFT_ON != 0, state and KeyEvent.META_META_ON != 0, area.mac,
        )
        point(Kind.BUTTON, mask, (event.x - origin.x) / density, (event.y - origin.y) / density, event.eventTime, modifiers)
        return true
    }

    fun point(
        kind: Kind, buttons: Int, x: Float, y: Float, time: Long,
        modifiers: List<RemoteDesktopModifier> = emptyList(), wheel: DesktopMouseWheel? = null,
    ) {
        val before = mouse.revision
        val view = viewport()
        if (!allowed()) return stop()
        val keys = sticky()
        val active = keys.activeModifiers()
        val next = mouse.handle(
            kind, buttons, x, y, time, view, area, true, input.takesClicks(),
            (modifiers + active).distinct(), wheel,
            doubleClickModifiers = { (modifiers + active.filter(keys::isLocked)).distinct() },
            beforeTakeover = input.finishPictureTap, onWheel = consume,
        )
        overPicture = mouse.overPicture
        // Keep the last window point across exits so a relayout can still recognize a stationary mouse.
        if (!overPicture) pan?.cancel()
        if (before == mouse.revision) return
        windowPoint = origin + Offset(x, y) * density
        scroll.stop()
        if (kind == Kind.BUTTON) consume()
        if (next != view) show(next)
        startPan(next)
    }

    private fun startPan(next: TrackpadViewportState) {
        if (next.zoom <= 1f || pan?.isActive == true) return
        pan = scope.launch {
            var previous = withFrameNanos { it }
            while (mouse.pointing && allowed()) {
                val now = withFrameNanos { it }
                if (!mouse.pointing || !allowed()) break
                val current = viewport()
                val moved = mouse.step(current, area, (now - previous) / 1_000_000_000f)
                if (moved == current) break
                show(moved)
                previous = now
            }
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
internal fun Modifier.desktopMouse(surface: DesktopMouseSurface): Modifier =
    onGloballyPositioned { surface.origin = it.positionInWindow() }
        .pointerHoverIcon(if (surface.overPicture) PointerIcon(android.view.PointerIcon.TYPE_NULL) else PointerIcon.Default)
        .motionEventSpy(surface::observe)
        .pointerInput(surface) {
            try {
                awaitPointerEventScope {
                    while (true) surface.pointer(awaitPointerEvent(PointerEventPass.Initial))
                }
            } finally {
                surface.stop()
            }
        }

@Composable
internal fun rememberDesktopMouse(
    input: RemoteDesktopInput, scroll: RemoteDesktopScroll, area: DesktopMouseArea,
    enabled: Boolean, viewerId: String?, display: Int, canControl: () -> Boolean,
    viewport: () -> TrackpadViewportState, show: (TrackpadViewportState) -> Unit,
    sticky: () -> StickyModifierState, consume: () -> Unit,
    wake: ((MouseMove) -> Unit)? = null,
): DesktopMouseSurface {
    val activity = LocalActivity.current as? MainActivity
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val view = LocalView.current
    val context = LocalContext.current
    val scale = LocalDensity.current.density
    val scope = rememberCoroutineScope()
    val permitted = rememberUpdatedState(canControl)
    val current = rememberUpdatedState(enabled)
    val wakeNow = rememberUpdatedState(wake)
    val surface = remember(input, lifecycle) {
        DesktopMouseSurface(scope, input, scroll, {
            current.value && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && permitted.value()
        }, viewport, show, sticky, consume) { move ->
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && view.hasWindowFocus()) {
                wakeNow.value?.invoke(move)
            }
        }
    }
    SideEffect { surface.layout(area, scale, ViewConfiguration.get(context)) }
    DisposableEffect(surface, enabled, viewerId, display, area.display?.id) {
        onDispose { surface.stop() }
    }
    DisposableEffect(surface, activity, view) {
        val devices = context.getSystemService(InputManager::class.java)
        fun scan() {
            surface.devices((devices?.inputDeviceIds ?: intArrayOf()).filterTo(mutableSetOf()) { id ->
                val device = devices?.getInputDevice(id)
                device != null && !device.isVirtual &&
                    (device.supportsSource(InputDevice.SOURCE_MOUSE) || device.supportsSource(InputDevice.SOURCE_TOUCHPAD))
            })
        }
        val listener = object : InputManager.InputDeviceListener {
            override fun onInputDeviceAdded(deviceId: Int) = scan()
            override fun onInputDeviceChanged(deviceId: Int) = scan()
            override fun onInputDeviceRemoved(deviceId: Int) {
                surface.removed(deviceId)
                scan()
            }
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> surface.stop()
                Lifecycle.Event.ON_RESUME -> scan()
                else -> Unit
            }
        }
        val focus = ViewTreeObserver.OnWindowFocusChangeListener { if (!it) surface.stop() }
        activity?.desktopMouse = surface
        view.viewTreeObserver.addOnWindowFocusChangeListener(focus)
        devices?.registerInputDeviceListener(listener, null)
        lifecycle.addObserver(observer)
        scan()
        onDispose {
            if (activity != null && activity.desktopMouse === surface) activity.desktopMouse = null
            view.viewTreeObserver.removeOnWindowFocusChangeListener(focus)
            lifecycle.removeObserver(observer)
            devices?.unregisterInputDeviceListener(listener)
            surface.stop()
        }
    }
    return surface
}
