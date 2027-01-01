package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_MAX_CLICKS
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhysicalKeys
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import kotlin.math.hypot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Everything this device sends to the computer, in order.
 *
 * A finger on the picture and an on-screen mouse key can hold the same button, while the computer
 * only knows up and down, so it hears of the first press and the last release.
 *
 * A computer that [takesClicks] hears of the left key as soon as it goes down or up, and which press
 * in a row that is, as a real mouse would tell it.
 *
 * For any other computer the left key keeps what it means to itself until that is clear. A quick
 * press is a click once no second one follows. Two are a double click, which macOS does not make out
 * of two presses. One that lasts, or that any other input comes along with, holds the button down.
 */
internal class RemoteDesktopInput(
    private val scope: CoroutineScope,
    /** Whether the computer takes which click in a row one is, which may change with every connection. */
    val takesClicks: () -> Boolean,
    private val sink: (RemoteDesktopInputEvent) -> Unit,
) {
    enum class Source { PICTURE, KEY, MOUSE }

    // Some touchpads use a finger tool with a mouse source. Set during the initial event pass.
    var touchpadSample = false
    val physicalKeys = RemoteDesktopPhysicalKeys()
    var onReset: () -> Unit = {}

    var pictureTaps: RemoteDesktopTaps? = null

    /** Send the lifted tap if still waiting, or end the sequence if it was already counted. */
    var finishPictureTap: (() -> Unit)? = null

    /** A tap can change the paste target even while waiting for the second tap. */
    var onDeferredClick: () -> Unit = {}

    /** Presses of the left key in a row, which all go with the modifiers of the first one. */
    private class Presses(
        val count: Int,
        val modifiers: List<RemoteDesktopModifier>,
        val startedAt: Long,
        private val startX: Double?,
        private val startY: Double?,
    ) {
        var endedAt = startedAt
        private var dx = 0.0
        private var dy = 0.0

        /** Whether another one can still follow after [event]. */
        fun outlast(event: RemoteDesktopInputEvent): Boolean = when (event) {
            is RemoteDesktopInputEvent.MouseMoveRel -> {
                dx += event.dx
                dy += event.dy
                hypot(dx, dy) <= DOUBLE_PRESS_DISTANCE
            }
            is RemoteDesktopInputEvent.MouseMove -> {
                val ox = startX
                val oy = startY
                ox != null && oy != null && hypot(event.x - ox, event.y - oy) <= DOUBLE_PRESS_NORM_DISTANCE
            }
            else -> false
        }
    }

    private val held = HashMap<RemoteDesktopMouseButton, MutableSet<Source>>()

    private val heldClicks = mutableMapOf<RemoteDesktopMouseButton, Int>()

    var mousePointing by mutableStateOf(false)
        private set

    // The first physical owner presses, the last one releases. A disconnect only retires the mouse.
    val mouse = RemoteDesktopMouse(onPointing = { mousePointing = it }) { event ->
        when {
            event !is RemoteDesktopInputEvent.MouseButton -> ordered(event)
            event.action == RemoteDesktopMouseAction.DOWN ->
                press(event.button, Source.MOUSE, event.modifiers, event.x, event.y, event.clicks ?: 1)
            event.action == RemoteDesktopMouseAction.UP -> release(event.button, Source.MOUSE)
            else -> send(event)
        }
    }

    /** Last known normalized pointer coordinates, for gauging absolute-move tremble between presses. */
    private var lastX: Double? = null
    private var lastY: Double? = null

    /** The last ones that a computer which takes clicks was told of, while another one can follow. */
    private var presses: Presses? = null

    /** The modifiers of a left key press that has not been sent. */
    private var pressing: List<RemoteDesktopModifier>? = null

    /** The modifiers of a quick left key press that is over, and a click unless another follows. */
    private var clicked: List<RemoteDesktopModifier>? = null
    private var wait: Job? = null

    /** Whether an on-screen mouse key is down. */
    val keyHeld: Boolean
        get() = pressing != null || held.values.any { Source.KEY in it }

    fun send(event: RemoteDesktopInputEvent) {
        if (event is RemoteDesktopInputEvent.MouseButton && !held[event.button].isNullOrEmpty()) return
        if (event is RemoteDesktopInputEvent.MouseMove || event is RemoteDesktopInputEvent.Wheel) mouse.touch()
        ordered(event)
    }

    private fun ordered(event: RemoteDesktopInputEvent) {
        settle()
        presses = presses?.takeIf { it.outlast(event) }
        if (event is RemoteDesktopInputEvent.MouseMove) {
            lastX = event.x
            lastY = event.y
        }
        sink(event)
    }

    /** [clicks] is which click in a row this is, for a computer that takes that of the left button. */
    fun press(
        button: RemoteDesktopMouseButton,
        source: Source,
        modifiers: List<RemoteDesktopModifier> = emptyList(),
        x: Double? = null,
        y: Double? = null,
        clicks: Int = 1,
    ) {
        settle()
        presses = null
        if (x != null && y != null) {
            lastX = x
            lastY = y
        }
        val sources = held.getOrPut(button) { HashSet() }
        if (sources.isEmpty()) {
            if (button == RemoteDesktopMouseButton.LEFT || source == Source.MOUSE) heldClicks[button] = clicks
            sink(
                RemoteDesktopInputEvent.MouseButton(
                    button, RemoteDesktopMouseAction.DOWN, x, y, modifiers, clicksOf(button),
                ),
            )
        } else if (source == Source.MOUSE && x != null && y != null) {
            // The button is held, but its new location still belongs to this press.
            ordered(RemoteDesktopInputEvent.MouseMove(x, y))
        }
        sources.add(source)
    }

    fun release(button: RemoteDesktopMouseButton, source: Source, x: Double? = null, y: Double? = null) {
        val sources = held[button] ?: return
        if (!sources.remove(source) || sources.isNotEmpty()) return
        if (source != Source.MOUSE) settle()
        val movedByMouse = source == Source.PICTURE && mouse.pointing
        if (!movedByMouse && x != null && y != null) {
            lastX = x
            lastY = y
        }
        sink(RemoteDesktopInputEvent.MouseButton(
            button, RemoteDesktopMouseAction.UP, x.takeUnless { movedByMouse }, y.takeUnless { movedByMouse },
            clicks = clicksOf(button),
        ))
        heldClicks.remove(button)
    }

    private fun clicksOf(button: RemoteDesktopMouseButton): Int? =
        heldClicks[button]?.takeIf { takesClicks() }

    /** [time] is when the finger came down, in milliseconds. */
    fun keyDown(button: RemoteDesktopMouseButton, modifiers: List<RemoteDesktopModifier>, time: Long) {
        if (button != RemoteDesktopMouseButton.LEFT || !held[button].isNullOrEmpty()) {
            press(button, Source.KEY, modifiers)
            return
        }
        if (takesClicks()) {
            val before = presses?.takeIf { time - it.endedAt < RemoteDesktopTaps.COUNT_MS }
            val count = ((before?.count ?: 0) + 1).coerceAtMost(REMOTE_DESKTOP_MAX_CLICKS)
            // The first one has used up what was armed for a single click.
            val shared = before?.modifiers ?: modifiers
            press(button, Source.KEY, shared, clicks = count)
            presses = Presses(count, shared, startedAt = time, startX = lastX, startY = lastY)
            return
        }
        pressing = modifiers
        settleAfter(HOLD_MS)
    }

    /** [liftedAt] is null when the system took the finger away. A press not sent yet makes no click then. */
    fun keyUp(button: RemoteDesktopMouseButton, liftedAt: Long?) {
        val modifiers = pressing
        if (button != RemoteDesktopMouseButton.LEFT || modifiers == null) {
            release(button, Source.KEY)
            val last = presses ?: return
            if (liftedAt == null || liftedAt - last.startedAt > LONGEST_CLICK_MS) presses = null else last.endedAt = liftedAt
            return
        }
        pressing = null
        val first = clicked
        when {
            liftedAt == null -> settle()
            first == null -> {
                onDeferredClick()
                clicked = modifiers
                settleAfter(DOUBLE_PRESS_MS)
            }
            else -> {
                wait?.cancel()
                clicked = null
                sink(click(RemoteDesktopMouseAction.DOUBLE_CLICK, first))
            }
        }
    }

    /** The controller releases the wire state separately. Do not settle a click during a reset. */
    fun reset(keepPasteRepeat: Boolean = false) {
        physicalKeys.reset(keepPasteRepeat)
        onReset()
        wait?.cancel()
        pictureTaps?.forget()
        pictureTaps = null
        finishPictureTap = null
        clicked = null
        pressing = null
        presses = null
        lastX = null
        lastY = null
        held.clear()
        heldClicks.clear()
        mouse.interrupt()
    }

    fun beforeModifier(current: () -> StickyModifierState): StickyModifierState {
        finishPictureTap?.invoke()
        return current()
    }

    /** A paste may bypass send(), but still follows earlier input and breaks a click sequence. */
    fun beforePaste() {
        finishPictureTap?.invoke()
        settle()
        presses = null
        mouse.endClicks()
    }

    fun openKeyboard(releaseKeys: () -> Unit, show: () -> Unit) {
        finishPictureTap?.invoke()
        // Only settle a lifted on-screen mouse key. A key still held is not a click.
        if (pressing == null) wait?.cancel()
        finishKeyClick()
        releaseKeys()
        show()
    }

    private fun finishKeyClick() {
        clicked?.let {
            clicked = null
            sink(click(RemoteDesktopMouseAction.CLICK, it))
        }
    }

    /** Sends what the left key has kept to itself so far. */
    private fun settle() {
        wait?.cancel()
        finishKeyClick()
        pressing?.let {
            pressing = null
            press(RemoteDesktopMouseButton.LEFT, Source.KEY, it)
        }
    }

    private fun settleAfter(delayMs: Long) {
        wait?.cancel()
        wait = scope.launch {
            delay(delayMs)
            settle()
        }
    }

    private fun click(action: RemoteDesktopMouseAction, modifiers: List<RemoteDesktopModifier>) =
        RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, action, modifiers = modifiers)

    companion object {
        /** A left key press that lasts longer holds the button. */
        const val HOLD_MS: Long = 180L

        /** How soon the second press of a double click has to follow a first one that waits for it. */
        const val DOUBLE_PRESS_MS: Long = 250L

        /** A press that lasts longer was no click, so that the next one is the first again. */
        const val LONGEST_CLICK_MS: Long = 420L

        /**
         * How far the pointer may go between the two, in the computer's points. Another finger that
         * rests on the picture meanwhile trembles.
         */
        const val DOUBLE_PRESS_DISTANCE: Double = 16.0

        /** Equivalent normalized displacement bound for absolute [RemoteDesktopInputEvent.MouseMove] events. */
        const val DOUBLE_PRESS_NORM_DISTANCE: Double = 0.01
    }
}

/** The host sees one button even while it has several owners on the phone. */
internal class RemoteDesktopHeldInputs {
    private val buttons = LinkedHashSet<RemoteDesktopMouseButton>()
    private val keys = LinkedHashSet<String>()

    fun contains(event: RemoteDesktopInputEvent): Boolean = when (event) {
        is RemoteDesktopInputEvent.MouseButton -> event.button in buttons
        is RemoteDesktopInputEvent.Key -> event.code in keys
        else -> false
    }

    fun track(event: RemoteDesktopInputEvent) {
        when (event) {
            is RemoteDesktopInputEvent.MouseButton -> when (event.action) {
                RemoteDesktopMouseAction.DOWN -> buttons.add(event.button)
                RemoteDesktopMouseAction.UP -> buttons.remove(event.button)
                else -> Unit
            }
            is RemoteDesktopInputEvent.Key -> when (event.action) {
                RemoteDesktopKeyAction.DOWN -> keys.add(event.code)
                RemoteDesktopKeyAction.UP -> keys.remove(event.code)
                else -> Unit
            }
            else -> Unit
        }
    }

    fun releaseButtons(send: (RemoteDesktopInputEvent) -> Unit) {
        val held = buttons.toList()
        buttons.clear()
        for (button in held) send(RemoteDesktopInputEvent.MouseButton(button, RemoteDesktopMouseAction.UP))
    }

    fun releaseKeys(unsent: Set<String>, send: (RemoteDesktopInputEvent) -> Unit) {
        val held = keys.filterNot { it in unsent }
        keys.clear()
        for (code in held.asReversed()) send(RemoteDesktopInputEvent.Key(code, RemoteDesktopKeyAction.UP))
    }
}
