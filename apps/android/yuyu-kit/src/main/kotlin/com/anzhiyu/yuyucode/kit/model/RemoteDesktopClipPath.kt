package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.LaneTarget
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** One optional stream per viewer. It never participates in the fate of the control/video pair. */
class RemoteDesktopClipPath internal constructor(
    scope: CoroutineScope,
    private val lane: ClientDataLane,
    val viewerId: String,
    private val control: MuxStream,
    private val video: MuxStream,
    private val aim: (RemoteDesktopViewerToHostControl.ClipboardTarget) -> Boolean,
) {
    private class Write(val bytes: ByteArray, val done: CompletableDeferred<Unit>?)
    private val writes = Channel<Write>(32)
    private val received = Channel<ClipFrame>(2)
    internal val frames: ReceiveChannel<ClipFrame> get() = received
    internal val pace = ClipPace()
    internal val ready = CompletableDeferred<Boolean>()
    @Volatile private var stream: MuxStream? = null
    @Volatile private var retired = false
    val isClosed: Boolean get() = retired
    internal val connected: Boolean
        get() = !retired && !lane.isClosed && !control.isClosed && !control.isRemoteEnded && !video.isClosed &&
            stream?.let { !it.isClosed && !it.isRemoteEnded } == true

    private val job = scope.launch {
        try {
            val clip = lane.openStream(
                LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, RemoteDesktopBinaryConstants.CLIP_CHANNEL),
                initWindow = CLIP_WINDOW, meta = jsonObj("viewerId" to viewerId, "v" to 1),
            )
            stream = clip
            ready.complete(connected)
            if (!retired) run(clip)
        } catch (_: Exception) {
            // Unsupported, declined, interrupted and malformed streams all leave text available.
        } finally {
            finish()
        }
    }

    internal fun retire() {
        job.cancel()
        finish()
    }

    private fun finish() {
        retired = true
        ready.complete(false)
        received.cancel()
        writes.cancel()
        stream?.cancel()
        stream = null
    }

    internal suspend fun target(id: Long): Boolean {
        val marker = RemoteDesktopViewerToHostControl.ClipboardTarget(id)
        if (!connected || !aim(marker)) return false
        marker.written.await()
        return connected
    }

    internal fun send(frame: ClipFrame, done: CompletableDeferred<Unit>? = null): Boolean {
        if (!connected) return false
        if (writes.trySend(Write(frame.encode(), done)).isSuccess) return true
        retire()
        return false
    }

    private suspend fun run(clip: MuxStream) = coroutineScope {
        // Once a header is sent, finish the frame even if a paste is cancelled while awaiting credit.
        val writer = launch {
            for (write in writes) {
                clip.write(write.bytes)
                write.done?.complete(Unit)
            }
        }
        try {
            val decoder = ClipDecoder()
            for (event in clip.events) {
                when (event) {
                    is MuxStreamEvent.Data -> {
                        for (frame in decoder.push(event.data)) received.send(frame)
                        clip.consume(event.data.size)
                    }
                    else -> break
                }
            }
        } finally {
            writer.cancel()
        }
    }
}
