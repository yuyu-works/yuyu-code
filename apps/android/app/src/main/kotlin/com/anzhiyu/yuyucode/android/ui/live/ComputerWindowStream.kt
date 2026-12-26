package com.anzhiyu.yuyucode.android.ui.live

import android.graphics.BitmapFactory
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopSessionUiState
import com.anzhiyu.yuyucode.android.ui.remotedesktop.routeDiagnosisText
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ComputerLiveDecoder
import com.anzhiyu.yuyucode.kit.model.ComputerLiveException
import com.anzhiyu.yuyucode.kit.model.ComputerLiveFrame
import com.anzhiyu.yuyucode.kit.model.ComputerLiveResult
import com.anzhiyu.yuyucode.kit.model.ComputerLiveStatus
import com.anzhiyu.yuyucode.kit.model.ComputerLiveViewer
import com.anzhiyu.yuyucode.kit.model.windowNodeApproval
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.DataLaneRouteKind
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.computerLiveReason
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.UUID

internal class WindowPicture(val frame: ComputerLiveFrame, val image: ImageBitmap)

// BitmapFactory can finish a synchronous decode after the subscription was cancelled.
private val windowDecodeLock = Mutex()

internal class WindowState(
    val picture: WindowPicture? = null,
    val stage: ClientDataLane.DialStage? = null,
    val route: DataLaneRouteKind? = null,
    val reason: String? = null,
    val diagnosis: String? = null,
    val hasControl: Boolean = false,
    val canTakeOver: Boolean = false,
    val canClick: Boolean = false,
    val canType: Boolean = false,
    val pending: Boolean = false,
    val failed: Boolean = false,
    val retryable: Boolean = reason != "forbidden",
)

/** Page lifetime only. The UI thread owns the viewer, including its input grant. */
internal open class ComputerWindowStream(
    private val host: HostModel,
    private val sessionId: String,
    private val scope: CoroutineScope,
    private val approve: suspend (String) -> Boolean,
) {
    var state by mutableStateOf(WindowState())
        private set
    private var current: Subscription? = null
    private var nodeApproval = windowNodeApproval(approve)

    fun reconnect() {
        nodeApproval = windowNodeApproval(approve)
        start()
    }

    fun start() {
        stop()
        subscribe(nodeApproval())
    }

    protected open fun subscribe(approveNode: (suspend (String) -> Boolean)?) {
        val remote = host.remote ?: return stop("update_host")
        if (!host.isOnline || remote.computerLiveConnection.value == null) return stop("host_offline")
        val next = Subscription(remote, approveNode)
        current = next
        next.start()
    }

    fun stop(reason: String? = null, diagnosis: String? = null, retryable: Boolean = reason != "forbidden") {
        val old = current
        current = null
        state = WindowState(reason = reason, diagnosis = diagnosis, failed = reason != null, retryable = retryable)
        old?.close()
    }

    fun displayed(picture: WindowPicture) = current?.displayed(picture)
    fun refresh() = current?.refresh()

    /** Discard queued input before the RPC. A late failure must not close a new viewer. */
    fun beginRelease(): () -> Unit {
        val owner = current
        owner?.revoke()
        return { if (owner != null && current === owner) stop("not_controller") }
    }

    fun takeOver(picture: WindowPicture) = current?.input(picture) { takeOver() }
    fun click(picture: WindowPicture, u: Double, v: Double) = current?.input(picture) { click(u, v) }
    fun type(picture: WindowPicture, text: String) = current?.input(picture) { type(text) } == true

    private inner class Subscription(
        val remote: RemoteChannel,
        val approveNode: (suspend (String) -> Boolean)?,
    ) {
        val generation = remote.computerLiveConnection.value
        val viewer = ComputerLiveViewer(UUID.randomUUID().toString())
        val jobs = CoroutineScope(scope.coroutineContext + Job(scope.coroutineContext[Job]))
        val writes = Mutex()
        var deadline: Job? = null
        var lane: ClientDataLane? = null
        var stream: MuxStream? = null
        var dialing = false
        var closing = false
        var stage: ClientDataLane.DialStage? = null
        var picture: WindowPicture? = null
        var decoding = false
        var lastStatus = 0L
        var receivedAt = 0L
        var stale = false

        fun close() {
            jobs.cancel()
            viewer.revoke()
            remote.unsubscribeComputerLive(viewer.requestId)
            stream?.cancel()
            lane?.close()
        }

        fun start() {
            timeout("host_timeout")
            jobs.launch {
                try {
                    val confirmed = host.confirmShowing(sessionId)
                    if (current !== this@Subscription) return@launch
                    if (!confirmed) return@launch stop("host_offline")
                    val statuses = remote.subscribeComputerLive(viewer.requestId, sessionId)
                    for (status in statuses) {
                        if (current !== this@Subscription) return@launch
                        if (closing && !status.terminal) continue
                        val previous = viewer.status
                        if (!viewer.receive(status)) continue
                        lastStatus = SystemClock.elapsedRealtime()
                        if (status == previous) continue
                        if (previous == null) {
                            deadline?.cancel()
                            renew()
                        }
                        picture = null
                        stale = false
                        when (status.state) {
                            ComputerLiveStatus.State.UNAVAILABLE, ComputerLiveStatus.State.ENDED ->
                                return@launch stop(status.reason ?: "unknown", retryable = status.retryable)
                            ComputerLiveStatus.State.WAITING -> deadline?.cancel()
                            ComputerLiveStatus.State.READY -> {
                                if (!dialing) open(status.viewerId ?: return@launch stop("forbidden"))
                                else if (lane != null) timeout("frame_timeout")
                            }
                            ComputerLiveStatus.State.STREAMING -> {
                                // Never acknowledge an outstanding image from a different permission set.
                                if (previous?.state == ComputerLiveStatus.State.STREAMING &&
                                    previous.actions != status.actions
                                ) return@launch this@ComputerWindowStream.start()
                                present()
                            }
                        }
                        publish()
                    }
                    if (current === this@Subscription) stop("host_offline")
                } catch (error: Exception) {
                    failed(error)
                }
            }
        }

        fun renew() = jobs.launch {
            while (isActive) {
                delay(5_000)
                if (SystemClock.elapsedRealtime() - lastStatus >= 12_000) return@launch stop("host_timeout")
                if (!remote.renewComputerLive(viewer.requestId)) return@launch stop("host_offline")
            }
        }

        fun timeout(reason: String) {
            deadline?.cancel()
            deadline = jobs.launch {
                delay(5_000)
                stop(reason)
            }
        }

        fun open(viewerId: String) {
            dialing = true
            jobs.launch {
                try {
                    val (connection, reader) = ClientDataLane.openComputerLive(
                        via = remote, viewerId = viewerId,
                        approveNode = approveNode,
                        onStage = { step -> jobs.launch { stage = step; publish() } },
                        onClose = { error -> jobs.launch { closed(error) } },
                    )
                    if (!isActive || closing) {
                        connection.close()
                        return@launch
                    }
                    lane = connection
                    stream = reader
                    publish()
                    if (viewer.status?.state != ComputerLiveStatus.State.WAITING) timeout("frame_timeout")
                    val decoder = ComputerLiveDecoder()
                    for (event in reader.events) {
                        if (!isActive || closing) return@launch
                        when (event) {
                            is MuxStreamEvent.Data -> {
                                for (packet in decoder.push(event.data)) {
                                    if (!viewer.receive(packet)) continue
                                    when (packet) {
                                        is ComputerLiveFrame -> present()
                                        is ComputerLiveResult -> {
                                            deadline?.cancel()
                                            if (packet.ok && !(viewer.canClick || viewer.canType)) timeout("frame_timeout")
                                            if (viewer.reason == "stale_frame") refresh()
                                        }
                                    }
                                    publish()
                                }
                                reader.consume(event.data.size)
                            }
                            MuxStreamEvent.End -> return@launch closed(null)
                            is MuxStreamEvent.Closed -> return@launch closed(event.error)
                        }
                    }
                    closed(null)
                } catch (error: Exception) {
                    failed(error)
                }
            }
        }

        fun failed(error: Exception) {
            if (error is CancellationException && !jobs.isActive || current !== this || closing) return
            val failure = error as? HostRpcException
            val reason = failure?.computerLiveReason ?: if (error is ComputerLiveException) "capture_failed" else "host_offline"
            val diagnosis = failure?.dataLaneAttempts?.let {
                routeDiagnosisText(
                    RemoteDesktopSessionUiState.Phase.Restricted(attempts = it, p2pReason = failure.p2pReason),
                    includeRelay = reason != "relay_restricted",
                )
            }
            stop(reason, diagnosis)
        }

        fun closed(error: HostRpcException?) {
            if (closing || current !== this) return
            closing = true
            viewer.revoke()
            picture = null
            deadline?.cancel()
            val reason = error?.computerLiveReason ?: "host_offline"
            state = WindowState(reason = reason, failed = true)
            // The precise terminal status can arrive slightly later on the control connection.
            jobs.launch {
                delay(300)
                stop(reason)
            }
        }

        fun publish() {
            if (current !== this || closing) return
            if (viewer.frame == null) picture = null
            state = WindowState(
                picture = picture,
                stage = stage, route = lane?.routeKind, reason = if (stale) "stale_frame" else viewer.reason,
                hasControl = viewer.hasControl, canTakeOver = viewer.canTakeOver,
                canClick = viewer.canClick, canType = viewer.canType, pending = viewer.pending,
            )
        }

        fun present() {
            val frame = viewer.frame
            if (frame == null) {
                picture = null
                return timeout("frame_timeout")
            }
            if (frame.epoch != picture?.frame?.epoch || frame.rev != picture?.frame?.rev) picture = null
            receivedAt = SystemClock.elapsedRealtime()
            // A target change can invalidate the in-flight decode. The worker will pick up the
            // current frame directly from the viewer, without queuing another job or image.
            if (decoding) return
            decoding = true
            jobs.launch {
                try {
                    while (active()) {
                        val pending = viewer.frame ?: return@launch
                        val decoded = withContext(Dispatchers.Default) {
                            windowDecodeLock.withLock {
                                try {
                                    decodeWindow(pending)
                                } catch (_: RuntimeException) {
                                    null
                                }
                            }
                        }
                        if (!active()) return@launch
                        if (pending !== viewer.frame) continue
                        if (decoded == null) return@launch stop("capture_failed")
                        picture = WindowPicture(pending, decoded)
                        stale = false
                        publish()
                        return@launch
                    }
                } finally {
                    decoding = false
                }
            }
        }

        fun displayed(shown: WindowPicture) {
            if (shown !== picture || !active()) return
            val ack = viewer.ack(shown.frame) ?: return
            if (!viewer.pending) deadline?.cancel()
            send(ack)
            publish()
        }

        fun refresh() {
            if (closing) return
            val command = viewer.refresh() ?: return
            timeout("frame_timeout")
            send(command)
            publish()
        }

        fun revoke() {
            if (viewer.pending) deadline?.cancel()
            viewer.revoke()
            publish()
        }

        fun input(shown: WindowPicture, command: ComputerLiveViewer.() -> ByteArray?): Boolean {
            if (shown !== picture || shown.frame !== viewer.frame || !active()) return false
            if (SystemClock.elapsedRealtime() - receivedAt >= 10_000) {
                stale = true
                refresh()
                return false
            }
            val data = command(viewer) ?: return false
            timeout("host_timeout")
            send(data, viewer.pendingId)
            publish()
            return true
        }

        private fun active() = current === this && !closing &&
            host.app?.lock?.locked?.value != true && host.app?.lock?.obscured?.value != true &&
            remote.computerLiveConnection.value == generation

        fun send(bytes: ByteArray, intent: Long? = null) {
            val writer = stream ?: return
            jobs.launch {
                try {
                    writes.withLock {
                        if (!active() || (intent != null && viewer.pendingId != intent)) return@launch
                        writer.write(bytes)
                    }
                } catch (error: Exception) {
                    failed(error)
                }
            }
        }
    }
}

private fun decodeWindow(frame: ComputerLiveFrame): ImageBitmap? {
    val bytes = frame.jpeg
    val info = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, info)
    if (info.outMimeType != "image/jpeg" || info.outWidth != frame.width || info.outHeight != frame.height) return null
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
    return bitmap.takeIf { it.width == frame.width && it.height == frame.height }?.asImageBitmap()
}
