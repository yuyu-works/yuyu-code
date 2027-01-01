package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.LaneTarget
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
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
    @Volatile private var video: MuxStream?,
    private val aim: (RemoteDesktopViewerToHostControl.ClipboardTarget) -> Boolean,
) {
    internal class Inbound(val source: MuxStream, val frame: ClipFrame)
    private class Write(val source: MuxStream?, val bytes: ByteArray?, val frame: MuxStream.Frame)
    private val writes = Channel<Write>(32, onUndeliveredElement = { it.frame.written.cancel() })
    private val received = Channel<Inbound>(2)
    internal val frames: ReceiveChannel<Inbound> get() = received
    internal val pace = ClipPace()
    @Volatile private var stream: MuxStream? = null
    @Volatile private var retired = false
    val isClosed: Boolean get() = retired
    internal fun bindVideo(stream: MuxStream?) { video = stream }
    internal val connected: Boolean
        get() = !retired && !lane.isClosed && !control.isClosed && !control.isRemoteEnded && video?.isClosed != true &&
            stream?.let { !it.isClosed && !it.isRemoteEnded } == true

    private val job = scope.launch {
        try {
            do {
                val clip = lane.openStream(
                    LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, RemoteDesktopBinaryConstants.CLIP_CHANNEL),
                    initWindow = CLIP_WINDOW, meta = jsonObj("viewerId" to viewerId, "v" to 1),
                )
                stream = clip
                if (!connected || !run(clip)) break
            } while (!retired)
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
        received.cancel()
        writes.cancel()
        stream?.cancel()
        stream = null
    }

    /** A new paste waits behind the preceding cancellation, including any stream replacement. */
    internal suspend fun awaitReady(): Boolean {
        val wait = MuxStream.Frame { true }
        if (!enqueue(Write(null, null, wait))) return false
        wait.written.await()
        return connected
    }

    internal suspend fun target(id: Long, current: suspend () -> Boolean): Boolean {
        var started = false
        val delivery = MuxStream.Frame { started || current().also { started = it } }
        if (!connected || !aim(RemoteDesktopViewerToHostControl.ClipboardTarget(id, delivery))) return false
        delivery.written.await()
        return connected
    }

    internal fun send(frame: ClipFrame, delivery: MuxStream.Frame = MuxStream.Frame { true }): Boolean =
        connected && enqueue(Write(stream, frame.encode(), delivery))

    private fun enqueue(write: Write): Boolean {
        if (writes.trySend(write).isSuccess) return true
        retire()
        return false
    }

    private suspend fun run(clip: MuxStream): Boolean = coroutineScope {
        var restart = false
        val writer = launch {
            for (write in writes) {
                val delivery = write.frame
                if (write.bytes == null) {
                    delivery.written.complete(Unit)
                    continue
                }
                if (write.source !== clip) {
                    delivery.written.cancel()
                    continue
                }
                val sending = launch(start = CoroutineStart.LAZY) { clip.write(write.bytes, delivery) }
                delivery.written.invokeOnCompletion { if (it != null) sending.cancel() }
                sending.start()
                sending.join()
                if (delivery.partial) {
                    // A CANCEL here would be decoded as the missing image bytes.
                    restart = true
                    clip.cancel()
                    break
                }
            }
        }
        try {
            val decoder = ClipDecoder()
            for (event in clip.events) {
                when (event) {
                    is MuxStreamEvent.Data -> {
                        for (frame in decoder.push(event.data)) received.send(Inbound(clip, frame))
                        clip.consume(event.data.size)
                    }
                    else -> break
                }
            }
        } finally {
            writer.cancel()
            writer.join()
        }
        restart
    }
}
