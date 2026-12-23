package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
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
 * The left key keeps what it means to itself until that is clear. A quick press is a click once no
 * second one follows. Two are a double click, which macOS does not make out of two presses. One that
 * lasts, or that any other input comes along with, holds the button down.
 */
internal class RemoteDesktopInput(
    private val scope: CoroutineScope,
    private val sink: (RemoteDesktopInputEvent) -> Unit,
) {
    enum class Source { PICTURE, KEY }

    private val held = HashMap<RemoteDesktopMouseButton, MutableSet<Source>>()

    /** The modifiers of a left key press that has not been sent. */
    private var pressing: List<RemoteDesktopModifier>? = null

    /** The modifiers of a quick left key press that is over, and a click unless another follows. */
    private var clicked: List<RemoteDesktopModifier>? = null
    private var wait: Job? = null

    /** Whether an on-screen mouse key is down. */
    val keyHeld: Boolean
        get() = pressing != null || held.values.any { Source.KEY in it }

    fun send(event: RemoteDesktopInputEvent) {
        settle()
        sink(event)
    }

    fun press(
        button: RemoteDesktopMouseButton,
        source: Source,
        modifiers: List<RemoteDesktopModifier> = emptyList(),
        x: Double? = null,
        y: Double? = null,
    ) {
        settle()
        val sources = held.getOrPut(button) { HashSet() }
        if (sources.isEmpty()) {
            sink(RemoteDesktopInputEvent.MouseButton(button, RemoteDesktopMouseAction.DOWN, x, y, modifiers))
        }
        sources.add(source)
    }

    fun release(button: RemoteDesktopMouseButton, source: Source, x: Double? = null, y: Double? = null) {
        val sources = held[button] ?: return
        if (!sources.remove(source) || sources.isNotEmpty()) return
        settle()
        sink(RemoteDesktopInputEvent.MouseButton(button, RemoteDesktopMouseAction.UP, x, y))
    }

    fun keyDown(button: RemoteDesktopMouseButton, modifiers: List<RemoteDesktopModifier>) {
        if (button != RemoteDesktopMouseButton.LEFT || !held[button].isNullOrEmpty()) {
            press(button, Source.KEY, modifiers)
            return
        }
        pressing = modifiers
        settleAfter(HOLD_MS)
    }

    /** [lifted] is false when the system took the finger away, which makes no click. */
    fun keyUp(button: RemoteDesktopMouseButton, lifted: Boolean = true) {
        val modifiers = pressing
        if (button != RemoteDesktopMouseButton.LEFT || modifiers == null) {
            release(button, Source.KEY)
            return
        }
        pressing = null
        val first = clicked
        when {
            !lifted -> settle()
            first == null -> {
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

    /** Sends what the left key has kept to itself so far. */
    private fun settle() {
        wait?.cancel()
        clicked?.let {
            clicked = null
            sink(click(RemoteDesktopMouseAction.CLICK, it))
        }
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

        /** How soon the second press of a double click has to follow the first. */
        const val DOUBLE_PRESS_MS: Long = 250L
    }
}
