package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl.Input
import com.anzhiyu.yuyucode.kit.remote.MuxStream

/** Only a loss of control, pause or session/display switch retires the current queue. */
internal class RemoteDesktopQueuedInput {
    @Volatile private var interval = 0L
    private class Press(val interval: Long, val delivery: MuxStream.Frame)
    private val keys = mutableMapOf<String, Press>()
    private val buttons = mutableMapOf<RemoteDesktopMouseButton, Press>()

    fun invalidate() {
        interval++
    }

    fun message(event: RemoteDesktopInputEvent): Input {
        val message = Input(event)
        if (message.delivery != null) return message
        val issued = interval
        val down = when {
            event is Key && event.action == RemoteDesktopKeyAction.UP -> keys.remove(event.code)
            event is MouseButton && event.action == RemoteDesktopMouseAction.UP -> buttons.remove(event.button)
            else -> null
        }
        // The writer is FIFO. By the time a release starts, its press was either written or
        // withdrawn. A reset must still let a written press come up, even if both were queued.
        var started = false
        val delivery = MuxStream.Frame {
            if (!started) {
                val press = down?.delivery?.written
                started = if (press == null) issued == interval else press.isCompleted && !press.isCancelled
            }
            started
        }
        when {
            // A repeat cannot replace the first press, which may already have reached the host.
            event is Key && event.action == RemoteDesktopKeyAction.DOWN && keys[event.code]?.interval != issued ->
                keys[event.code] = Press(issued, delivery)
            event is MouseButton && event.action == RemoteDesktopMouseAction.DOWN && buttons[event.button]?.interval != issued ->
                buttons[event.button] = Press(issued, delivery)
        }
        message.delivery = delivery
        return message
    }
}
