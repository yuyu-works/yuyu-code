package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl.Input
import com.anzhiyu.yuyucode.kit.remote.MuxStream

/** Android sends an atomic press for each native down or repeat. A native up seals that group. */
class RemoteDesktopPhysicalKeys {
    // Repeats follow the first down, even after it consumes a one-shot modifier.
    class Stroke internal constructor(val paste: Boolean) {
        @Volatile internal var withdrawn = false

        fun press(code: String, modifiers: List<RemoteDesktopModifier>) =
            Key(code, modifiers = modifiers).also { it.stroke = this }
    }

    private val held = mutableMapOf<Pair<Int, Int>, Stroke>()

    fun down(device: Int, code: Int, repeat: Boolean, paste: Boolean): Stroke? {
        val id = device to code
        // Android can continue to repeat the same physical key after the local IME takes focus.
        val previous = held[id]
        if (repeat && previous != null) return previous.takeUnless { it.withdrawn }
        return Stroke(paste).also { held[id] = it }
    }

    fun up(device: Int, code: Int) {
        held.remove(device to code)
    }

    fun withdraw() {
        held.values.forEach { it.withdrawn = true }
    }

    fun reset(keepPasteRepeat: Boolean = false) {
        withdraw()
        // A held V may repeat without the one-shot modifier consumed before the overlay.
        if (keepPasteRepeat) held.entries.removeAll { !it.value.paste } else held.clear()
    }
}

/** Only a loss of control, focus, pause or session/display switch retires the current queue. */
internal class RemoteDesktopQueuedInput {
    @Volatile private var interval = 0L
    private class Press(val interval: Long) {
        var first: MuxStream.Frame? = null
        var started = false
        var withdrawn = false
    }
    private val keys = mutableMapOf<String, Press>()
    private val buttons = mutableMapOf<RemoteDesktopMouseButton, Press>()

    fun invalidate() {
        interval++
    }

    // An UP has already removed its DOWN from keys. Keep those pairs in FIFO order.
    // The writer claims an unpaired DOWN under the transport's send lock. Once claimed,
    // finish its frame and release it, even if the keyboard opens during the write.
    fun withdrawUnsentKeys(): Set<String> = synchronized(this) {
        val dropped = mutableSetOf<String>()
        for ((code, press) in keys) {
            press.withdrawn = true
            if (!press.started) dropped += code
        }
        for (code in dropped) keys.remove(code)
        dropped
    }

    fun message(event: RemoteDesktopInputEvent): Input {
        val message = Input(event)
        val stroke = (event as? Key)?.stroke
        val paste = message.delivery?.permitted
        if (paste != null && stroke == null) return message
        val issued = interval
        val down = when {
            event is Key && event.action == RemoteDesktopKeyAction.UP -> keys.remove(event.code)
            event is MouseButton && event.action == RemoteDesktopMouseAction.UP -> buttons.remove(event.button)
            else -> null
        }
        val held = when {
            event is Key && event.action == RemoteDesktopKeyAction.DOWN ->
                keys[event.code]?.takeIf { it.interval == issued } ?: Press(issued).also { keys[event.code] = it }
            event is MouseButton && event.action == RemoteDesktopMouseAction.DOWN ->
                buttons[event.button]?.takeIf { it.interval == issued } ?: Press(issued).also { buttons[event.button] = it }
            else -> null
        }
        var started = false
        val delivery = MuxStream.Frame(claim = {
            synchronized(this) {
                if (!started) {
                    val press = down?.first?.written
                    started = if (press == null) {
                        issued == interval && held?.withdrawn != true && stroke?.withdrawn != true
                    } else {
                        press.isCompleted && !press.isCancelled
                    }
                    if (started && held != null) held.started = true
                }
                started
            }
        }) { paste?.invoke() ?: true }
        // Repeats share the withdrawal flag, but UP depends on the original DOWN.
        if (held != null && held.first == null) held.first = delivery
        message.delivery = delivery
        return message
    }
}
