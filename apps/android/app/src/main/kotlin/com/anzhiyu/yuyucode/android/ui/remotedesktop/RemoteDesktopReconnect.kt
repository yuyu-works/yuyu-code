package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioPath
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipPath
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputCoalescer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts.Relay
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import com.anzhiyu.yuyucode.kit.remote.RdNodeRef
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel.DesktopReadiness
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield

/** Minimal binary viewer session boundary so [RemoteDesktopSessionController] can be unit-tested on JVM. */
internal interface RemoteDesktopBinarySessionHandle {
    val viewerId: String
    val viewerToReplace: String? get() = viewerId
    val pendingMode: RemoteDesktopMode? get() = null
    val closeReason: String? get() = null
    val replacing: Boolean get() = false
    val node: RdNodeRef? get() = null
    val routeKind: RemoteDesktopRouteKind? get() = null
    val events: ReceiveChannel<RemoteDesktopBinaryInbound>
    val isClosed: Boolean
    val audioPath: RemoteDesktopAudioPath?
    val clipPath: RemoteDesktopClipPath?
    val supportsMedia: Boolean get() = false
    val canSwitchNode: Boolean get() = !isClosed
    fun send(message: RemoteDesktopViewerToHostControl)
    fun pictureShown() {}
    fun networkChanged() {}
    fun sendInput(queue: RemoteDesktopInputCoalescer, event: RemoteDesktopInputEvent) =
        send(RemoteDesktopViewerToHostControl.Input(event))
    fun close()
}

internal class RealRemoteDesktopBinarySessionHandle(
    private val delegate: RemoteDesktopBinarySession,
) : RemoteDesktopBinarySessionHandle {
    override val viewerToReplace get() = delegate.viewerToReplace
    override val pendingMode get() = delegate.pendingMode
    override val closeReason get() = delegate.closeReason
    override val replacing get() = delegate.replacing
    override val node get() = delegate.node
    override val viewerId: String get() = delegate.viewerId
    override val routeKind: RemoteDesktopRouteKind? get() = delegate.routeKind
    override val events: ReceiveChannel<RemoteDesktopBinaryInbound> get() = delegate.events
    override val isClosed: Boolean get() = delegate.isClosed
    override val audioPath get() = delegate.audioPath
    override val clipPath get() = delegate.clipPath
    override val supportsMedia get() = delegate.supportsMedia
    override val canSwitchNode: Boolean get() = delegate.canSwitchNode
    override fun send(message: RemoteDesktopViewerToHostControl) = delegate.send(message)
    override fun pictureShown() = delegate.pictureShown()
    override fun networkChanged() = delegate.networkChanged()
    override fun sendInput(queue: RemoteDesktopInputCoalescer, event: RemoteDesktopInputEvent) =
        delegate.send(queue.message(event))
    override fun close() = delegate.close()
}

/** Minimal remote transport boundary used by [RemoteDesktopSessionController] for Data Lane & P2P hooks. */
internal interface RemoteDesktopRemoteTransport {
    fun allowed(route: RemoteDesktopRouteKind?): Boolean = true
    suspend fun readiness(): RemoteChannel.DesktopReadiness = RemoteChannel.DesktopReadiness.READY
    val connectionState: Flow<ConnectionState> get() = flowOf(ConnectionState.Online)
    val networks: Flow<Long> get() = emptyFlow()
    val sessions: StateFlow<Int?>
    val reachState: Flow<HostReach?>
    fun isOnBlockedRdRelay(): Boolean
    fun closeP2pConnections()
    fun openBinarySession(params: RemoteDesktopBinaryOpenParams): RemoteDesktopBinarySessionHandle
}

internal class RealRemoteDesktopRemoteTransport(
    private val remote: RemoteChannel,
) : RemoteDesktopRemoteTransport {
    private val permission = remote.desktopPermission()
    override fun allowed(route: RemoteDesktopRouteKind?) = permission(route)
    override suspend fun readiness() = remote.desktopReadiness()
    override val connectionState get() = remote.connectionState
    override val networks get() = remote.desktopNetwork
    override val sessions get() = remote.computerLiveConnection
    override val reachState: Flow<HostReach?> get() = remote.reachState
    override fun isOnBlockedRdRelay(): Boolean = remote.isOnBlockedRdRelay()
    override fun closeP2pConnections() = remote.closeP2pConnections()
    override fun openBinarySession(params: RemoteDesktopBinaryOpenParams): RemoteDesktopBinarySessionHandle =
        RealRemoteDesktopBinarySessionHandle(RemoteDesktopBinarySession.open(via = remote, params = params))
}

/** Keep the pending dial through a transient pause. Recheck if the answer arrived while paused. */
internal suspend fun <T> StateFlow<Boolean>.whenResumed(check: suspend () -> T): T {
    while (true) {
        first { it }
        val answer = check()
        if (value) return answer
    }
}

/** Confined to the controller's main scope. Only a real picture resets the first-frame rule. */
internal class RemoteDesktopReconnect(
    private val scope: CoroutineScope,
    private val now: () -> Long,
    private val readiness: suspend () -> DesktopReadiness,
    private val allowed: () -> Boolean,
    private val open: () -> Unit,
    private val giveUp: () -> Unit,
) {
    enum class Ending { LOST, CUT, FULL, MISSED, STOPPED, OVER }

    var active = false
        private set
    private var hadPicture = false
    private var shownAt: Long? = null
    private var tries = 0
    private var fullUntil = 0L
    private var waiting: Job? = null

    fun pictureCame() {
        if (shownAt != null) return
        waiting?.cancel()
        waiting = null
        active = false
        hadPicture = true
        shownAt = now()
        fullUntil = 0
    }

    fun ended(ending: Ending): Boolean {
        val time = now()
        val shown = shownAt
        shownAt = null
        if (shown != null && time - shown >= 30_000) tries = 0
        val follows = when (ending) {
            Ending.LOST, Ending.CUT -> true
            Ending.STOPPED -> hadPicture
            Ending.FULL, Ending.MISSED -> hadPicture && shown == null
            Ending.OVER -> false
        }
        if (!follows || !allowed()) {
            stop()
            return false
        }
        active = true
        when (ending) {
            Ending.CUT -> look(1500)
            Ending.FULL -> {
                fullUntil = time + 5000
                look(5000)
            }
            else -> tryAgain()
        }
        return true
    }

    fun resume() {
        stop()
        active = true
        hadPicture = true
        tryAgain()
    }

    fun stop() {
        waiting?.cancel()
        waiting = null
        active = false
        hadPicture = false
        shownAt = null
        tries = 0
        fullUntil = 0
    }

    fun sessionConnected() {
        if (waiting != null && now() >= fullUntil) look(0)
    }

    fun networkChanged() {
        if (!active) return
        tries = 0
        fullUntil = 0
        tryAgain()
    }

    private fun tryAgain() {
        val wait = waits[tries]
        tries = minOf(tries + 1, waits.lastIndex)
        look(wait)
    }

    private fun look(wait: Long) {
        waiting?.cancel()
        val job = scope.launch(start = CoroutineStart.LAZY) {
            if (wait == 0L) yield() else delay(wait)
            while (active) {
                ensureActive()
                val state = if (allowed()) readiness() else DesktopReadiness.OVER
                ensureActive()
                if (state == DesktopReadiness.OVER || !allowed()) {
                    waiting = null
                    stop()
                    giveUp()
                    return@launch
                }
                if (state == DesktopReadiness.READY) {
                    waiting = null
                    open()
                    return@launch
                }
                delay(1500)
            }
        }
        waiting = job
        job.start()
    }

    companion object {
        private val waits = longArrayOf(0, 1000, 2000, 4000, 8000, 10_000)

        private val NON_RETRYABLE_ERROR_CODES = setOf(
            "forbidden",
            "permission_denied",
            "unauthorized",
            "restricted",
            "unsupported",
            "disabled",
            "not_installed",
            "invalid_params",
            "invalid_request",
        )

        private val NON_RETRYABLE_ERROR_REASONS = setOf(
            "forbidden",
            "permission_denied",
            "permission_lost",
            "permissions_missing",
            "unauthorized",
            "restricted",
            "unsupported",
            "disabled",
            "not_installed",
            "kicked_by_owner",
            "removed",
            "other_account",
            "remote_off",
            "rd_owner_disconnected",
            "official_relay_restricted",
            "main_relay_restricted",
        )

        /**
         * Returns true when [error] represents a transient transport/dial failure eligible for
         * desktop auto-reconnect backoff or foreground resume retry, strictly excluding explicit
         * permission denials, disabled/unsupported errors, and terminal official-relay restrictions.
         */
        internal fun isRetryableTransientError(error: HostRpcException): Boolean {
            if (error.isOfficialRelayRestricted) {
                if (error.dataLaneAttempts?.relay == Relay.APPROVAL_TIMEOUT ||
                    error.dataLaneAttempts?.relay == Relay.DECLINED
                ) {
                    return false
                }
                return when (error.p2pReason) {
                    P2pFailureReason.ICE_FAILED,
                    P2pFailureReason.TIMEOUT,
                    P2pFailureReason.CLOSED,
                    -> true
                    P2pFailureReason.SYMMETRIC_NAT,
                    P2pFailureReason.UDP_BLOCKED,
                    P2pFailureReason.NO_STUN,
                    P2pFailureReason.RATE_LIMITED,
                    P2pFailureReason.UNSUPPORTED,
                    null,
                    -> false
                }
            }
            val code = error.code.lowercase()
            val reason = error.reason?.lowercase()
            return code !in NON_RETRYABLE_ERROR_CODES && (reason == null || reason !in NON_RETRYABLE_ERROR_REASONS)
        }

        fun failure(error: HostRpcException): Ending = when (error.dataLaneAttempts?.relay) {
            Relay.ACCOUNT_LIMIT -> Ending.FULL
            Relay.BUSY, Relay.APPROVAL_TIMEOUT, Relay.HOST_SIGNED_OUT, Relay.FORBIDDEN,
            Relay.HOST_DISABLED, Relay.UNSUPPORTED -> Ending.OVER
            Relay.DECLINED, Relay.NODE_FAILED, Relay.NO_ROUTE, Relay.FAILED -> Ending.MISSED
            null -> if (isRetryableTransientError(error)) Ending.MISSED else Ending.OVER
        }

        fun closed(reason: String?, dropped: Boolean, hadRoute: Boolean): Ending = when {
            reason == "plugin_stopped" -> Ending.STOPPED
            reason != null || !dropped -> Ending.OVER
            !hadRoute -> Ending.CUT
            else -> Ending.LOST
        }
    }
}

internal class RemoteDesktopControlClaim {
    var mode = RemoteDesktopMode.CONTROL
        private set
    var replaces: String? = null
        private set
    private val own = mutableSetOf<String>()

    fun asked() { mode = RemoteDesktopMode.CONTROL }
    fun openedByUser() { replaces = null }

    fun left(viewer: String?) {
        if (viewer == null) return
        replaces = viewer
        own.add(viewer)
    }

    fun granted(mode: RemoteDesktopMode, controller: String?, replacing: Boolean): Boolean {
        if (this.mode == RemoteDesktopMode.CONTROL && mode == RemoteDesktopMode.VIEW &&
            !replacing && controller != null && controller in own
        ) return true
        this.mode = mode
        return false
    }
}
