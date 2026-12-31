package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Surface
import androidx.compose.runtime.Immutable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import com.anzhiyu.yuyucode.kit.remote.RdNodeRef
import com.anzhiyu.yuyucode.kit.remote.RdNodeSwitch
import com.anzhiyu.yuyucode.kit.remote.RD_APPROVAL_TIMEOUT_MS
import com.anzhiyu.yuyucode.kit.remote.RD_RELAY_FEATURE
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RdDesktopTrace
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopReconnect.Ending
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_CLICKS_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAckCoalescer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAgentOperator
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardShare
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostStatus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputCoalescer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopLatency
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPrivacy
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopOpenEventBuffer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopReceiveAckScheduler
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSessionStats
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.UNKNOWN_REMOTE_DESKTOP_NOTICE_MS
import com.anzhiyu.yuyucode.kit.model.remoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.remoteDesktopNoticeEndsWithPicture
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel

/**
 * UI snapshot of a live or connecting Remote Desktop session, covering binary Data Lane streams,
 * WebRTC P2P negotiation/reconnection, route diagnostics, local cursor state,
 * and rolling + host-reported stream diagnostics.
 */
@Immutable
internal data class RemoteDesktopSessionUiState(
    val phase: Phase = Phase.Connecting,
    val viewerId: String? = null,
    val mode: RemoteDesktopMode = RemoteDesktopMode.CONTROL,
    val displays: List<RemoteDesktopDisplay> = emptyList(),
    val activeDisplayIndex: Int = 0,
    val quality: RemoteDesktopQuality = RemoteDesktopQuality.AUTO,
    val activeCodec: RemoteDesktopCodec = RemoteDesktopCodec.H264,
    val usingJpegFallback: Boolean = false,
    val videoWidth: Int = 1920,
    val videoHeight: Int = 1080,
    val reconnecting: Boolean = false,
    val hasRenderedVideo: Boolean = false,
    val fallbackBitmap: Bitmap? = null,
    val activeController: RemoteDesktopControllerInfo? = null,
    val agentOperator: RemoteDesktopAgentOperator? = null,
    val noticeCode: String? = null,
    val noticeMessage: String? = null,
    val cursorShape: String = "arrow",
    val cursorVisible: Boolean = true,
    val cursorIncluded: Boolean = true,
    val localCursorPreferred: Boolean = true,
    val routeKind: RemoteDesktopRouteKind? = null,
    val rdNodeName: String? = null,
    val previousNode: RdNodeRef? = null,
    val isBinaryDataLane: Boolean = false,
    val hardwareEncoded: Boolean = false,
    val poorNetwork: Boolean = false,
    val e2eRttMs: Double? = null,
    val overlayLatencyMs: Double? = null,
    val decodeMs: Double? = null,
    val localFps: Double? = null,
    val localBitrateBps: Double? = null,
    val localIdrPerMin: Int = 0,
    val localDroppedFrames: Int = 0,
    val sessionStats: RemoteDesktopSessionStats? = null,
    val takingOver: Boolean = false,
    /** What the computer said it takes for this connection, beyond what every version does. */
    val capabilities: List<String> = emptyList(),
    val privacy: RemoteDesktopPrivacy = RemoteDesktopPrivacy(),
    val sharesClipboard: Boolean = false,
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object ConnectingP2p : Phase
        data object Reconnecting : Phase
        data object Live : Phase
        data object Paused : Phase
        data class Restricted(
            val openedRoute: RemoteDesktopRouteKind? = null,
            val attempts: DataLaneAttempts? = null,
            val hostDisabled: Boolean = false,
            val p2pReason: P2pFailureReason? = null,
            val retryAfterMs: Int? = null,
            val message: String = "",
        ) : Phase
        data class Closed(val reason: String) : Phase
        data class Failed(val failure: RemoteDesktopFailure) : Phase {
            constructor(message: String) : this(RemoteDesktopFailure.Raw(message))

            val message: String
                get() = failure.localizedMessage()
        }

        fun isActiveOrConnecting(): Boolean = when (this) {
            is Connecting,
            is ConnectingP2p,
            is Reconnecting,
            is Live,
            is Paused,
            -> true
            is Restricted,
            is Closed,
            is Failed,
            -> false
        }
    }

    /** With a picture on screen, which ends a notice whose own end may never come. */
    fun withPicture(jpeg: Bitmap? = null): RemoteDesktopSessionUiState {
        val ends = remoteDesktopNoticeEndsWithPicture(noticeCode)
        if (hasRenderedVideo && fallbackBitmap === jpeg && !ends) return this
        return copy(
            hasRenderedVideo = true,
            fallbackBitmap = jpeg,
            noticeCode = noticeCode.takeUnless { ends },
            noticeMessage = noticeMessage.takeUnless { ends },
        )
    }

    /** With what the computer says now, or without what it says is over. */
    fun withNotice(code: String, effect: RemoteDesktopNoticeEffect, hostName: String): RemoteDesktopSessionUiState =
        when (effect) {
            RemoteDesktopNoticeEffect.SHOW, RemoteDesktopNoticeEffect.SHOW_BRIEFLY ->
                copy(noticeCode = code, noticeMessage = localizedNoticeMessage(code, hostName))
            RemoteDesktopNoticeEffect.CLEAR -> copy(noticeCode = null, noticeMessage = null)
            RemoteDesktopNoticeEffect.KEEP -> this
        }

    val displayRttMs: Double?
        get() = e2eRttMs ?: sessionStats?.rttMs?.takeIf { it.isFinite() && it > 0.0 }

    val displayFps: Double?
        get() = sessionStats?.fps?.takeIf { it.isFinite() && it > 0.0 }
            ?: localFps?.takeIf { it.isFinite() && it > 0.0 }

    val displayBitrateBps: Double?
        get() = sessionStats?.bitrateBps?.takeIf { it.isFinite() && it > 0.0 }
            ?: localBitrateBps?.takeIf { it.isFinite() && it > 0.0 }

    val displayEstimatedBandwidthBps: Double?
        get() = sessionStats?.estimatedBandwidthBps?.takeIf { it.isFinite() && it > 0.0 }

    val displayDecodeMs: Double?
        get() = decodeMs ?: sessionStats?.decodeMs?.takeIf { it.isFinite() && it > 0.0 }

    val displayEncodeMs: Double?
        get() = sessionStats?.timing?.encodeMs?.takeIf { it.isFinite() && it > 0.0 }

    val displayHardwareEncoded: Boolean
        get() = sessionStats?.hardware ?: hardwareEncoded

    val displayIdrPerMin: Int
        get() = sessionStats?.keyframesLastMinute?.takeIf { it > 0 } ?: localIdrPerMin

    val displayDroppedFrames: Int
        get() = sessionStats?.droppedFrames ?: localDroppedFrames

    val isActiveSession: Boolean
        get() = viewerId != null && (phase is Phase.Live || phase is Phase.Paused)

    /** Whether a picture from this connection (and selected display) is on screen. */
    val hasCurrentPicture: Boolean
        get() = hasRenderedVideo && !reconnecting

    /** Shared gate for screen controls and [RemoteDesktopSessionController.sendInput]. */
    val canControl: Boolean
        get() = viewerId != null &&
            phase is Phase.Live &&
            mode == RemoteDesktopMode.CONTROL &&
            (hasCurrentPicture || noticeCode == "display_asleep")

    val takesClicks: Boolean
        get() = REMOTE_DESKTOP_CLICKS_CAPABILITY in capabilities

    /** The one that is in the picture, or null when the computer has not told of it. */
    val activeDisplay: RemoteDesktopDisplay?
        get() = displays.firstOrNull { it.index == activeDisplayIndex }
}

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
    val canSwitchNode: Boolean get() = !isClosed
    fun send(message: RemoteDesktopViewerToHostControl)
    fun close()
}

private class RealRemoteDesktopBinarySessionHandle(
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
    override val canSwitchNode: Boolean get() = delegate.canSwitchNode
    override fun send(message: RemoteDesktopViewerToHostControl) = delegate.send(message)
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

private class RealRemoteDesktopRemoteTransport(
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
/**
 * Owns the Remote Desktop binary Data Lane (`rd/control` + `rd/video`), non-official-only legacy
 * RPC fallback, immediate monotonic receive-ack backpressure, frame-coalesced fire-and-forget
 * input, E2E RTT pinging, desktop auto-reconnection, lifecycle pause/resume, and MediaCodec decoder.
 */
internal class RemoteDesktopSessionController(
    private val host: HostModel,
    private val scope: CoroutineScope,
    private val onRemoteCursorUpdate: (RemoteDesktopCursorState) -> Unit,
    private val onToast: (String) -> Unit,
    private val confirmRdRelay: suspend (String) -> Boolean = { false },
    phoneClipboard: RemoteDesktopPhoneClipboard? = null,
    private val remoteTransport: RemoteDesktopRemoteTransport? = host.remote?.let(::RealRemoteDesktopRemoteTransport),
    mainExecutor: ((() -> Unit) -> Unit)? = null,
    private val elapsedRealtimeMs: () -> Long = { SystemClock.elapsedRealtime() },
    private val elapsedRealtimeNanos: () -> Long = { SystemClock.elapsedRealtimeNanos() },
    decoderExecutor: DecoderExecutor? = null,
    private val newTrace: (Boolean) -> RdDesktopTrace? = { null },
) {
    private val postToMain: (() -> Unit) -> Unit = mainExecutor ?: run {
        val handler = Handler(Looper.getMainLooper())
        val runner: (() -> Unit) -> Unit = { block -> handler.post(block) }
        runner
    }
    private val _uiState = MutableStateFlow(RemoteDesktopSessionUiState())
    val uiState: StateFlow<RemoteDesktopSessionUiState> = _uiState.asStateFlow()

    private var preferredCodec: RemoteDesktopCodec = RemoteDesktopCodec.H264
    private var generation: Int = 0
    private var pausedByLifecycle: Boolean = false
    private var wasActiveOrConnectingBeforePause: Boolean = false
    private var lastRoute: RemoteDesktopRouteKind? = null
    private var lastNode: RdNodeRef? = null
    private class NodeChange(val target: RdNodeRef, val previous: RdNodeRef?, val save: () -> Unit)
    private var nodeChange: NodeChange? = null
    private class NodePrompt(val choice: RdNodeSwitch, val job: Job)
    private var nodePrompt: NodePrompt? = null

    val currentNodeId: String? get() = binarySession?.node?.id
    fun allowsNodes(): Boolean = !stopped && !pausedByLifecycle && host.channel.hasFeature(RD_RELAY_FEATURE) &&
        remoteTransport?.allowed(RemoteDesktopRouteKind.RD_RELAY) == true

    private var stopped: Boolean = false
    private var trace: RdDesktopTrace? = null
    private var currentPicture = false
    private var switchingDisplay = false
    private var displayGeneration = 0
    private val heldButtons = LinkedHashSet<RemoteDesktopMouseButton>()
    private val heldKeys = LinkedHashSet<String>()
    private val claim = RemoteDesktopControlClaim()
    private var nodeDeclined = false
    private var changes: Job? = null
    private val retry: RemoteDesktopReconnect = RemoteDesktopReconnect(
        scope, elapsedRealtimeMs,
        readiness = { remoteTransport?.readiness() ?: RemoteChannel.DesktopReadiness.READY },
        allowed = { !stopped && !pausedByLifecycle && remoteTransport?.allowed(lastRoute) != false },
        open = { openSession(bypassBackoff = true, automatic = true) },
        giveUp = { enterClosed("host_disconnected") },
    )

    private var binarySession: RemoteDesktopBinarySessionHandle? = null
    private var usingLegacyRpc: Boolean = false
    private var sessionJob: Job? = null
    private var statusJob: Job? = null
    private var reachGuardJob: Job? = null
    private var pingJob: Job? = null
    private var watchdogJob: Job? = null

    internal val isFirstFrameWatchdogActive: Boolean
        get() = watchdogJob?.isActive == true
    private var ackDrainJob: Job? = null
    private var inputFlushJob: Job? = null
    private var briefNoticeJob: Job? = null
    private var privacyJob: Job? = null
    private var latency = RemoteDesktopLatency()
    private var nextPingId: Int = 1

    private val ackScheduler = RemoteDesktopReceiveAckScheduler()
    private val legacyAckCoalescer = RemoteDesktopAckCoalescer()
    private val inputCoalescer = RemoteDesktopInputCoalescer()
    private val clipboard = phoneClipboard?.let { phone ->
        RemoteDesktopClipboardShare(
            phone = phone,
            send = { binarySession?.send(RemoteDesktopViewerToHostControl.Clipboard(it)) },
            input = ::sendInput,
            say = { notice ->
                onToast(
                    when (notice) {
                        RemoteDesktopClipboardShare.Notice.TOO_LONG -> longClipboardText()
                        RemoteDesktopClipboardShare.Notice.NOT_TAKEN ->
                            YuyuStrings.t("The text you copied there is too long for this phone’s clipboard.")
                    },
                )
            },
        )
    }

    private var lastKeyframeReqAtMs: Long = 0L
    private var lastVideoSeq: UInt? = null
    private val recentFrameTimesMs = ArrayDeque<Long>()
    private val recentByteSamples = ArrayDeque<Pair<Long, Int>>()
    private val recentIdrTimesMs = ArrayDeque<Long>()
    private var localDroppedFrames: Int = 0

    val decoder: RemoteDesktopVideoDecoder = createDecoder(decoderExecutor)

    private fun createDecoder(decoderExecutor: DecoderExecutor?): RemoteDesktopVideoDecoder {
        val onVideoSizeChanged: (Int, Int) -> Unit = { w, h ->
            val resetGen = decoder.currentResetGeneration
            postToMain {
                if (stopped || decoder.currentResetGeneration != resetGen) return@postToMain
                _uiState.update { it.copy(videoWidth = w, videoHeight = h) }
            }
        }
        val onHardwareFrameRendered: () -> Unit = {
            val resetGen = decoder.currentResetGeneration
            postToMain {
                if (stopped || decoder.currentResetGeneration != resetGen) return@postToMain
                pictureCame()
            }
        }
        val onJpegFrameDecoded: (Bitmap, Int, Int) -> Unit = { bitmap, w, h ->
            val resetGen = decoder.currentResetGeneration
            postToMain {
                if (stopped || decoder.currentResetGeneration != resetGen) return@postToMain
                pictureCame(bitmap, w, h)
            }
        }
        val onHardwareDecoderUnavailable: () -> Unit = {
            postToMain {
                if (stopped) return@postToMain
                if (preferredCodec == RemoteDesktopCodec.H264 && _uiState.value.viewerId != null) {
                    preferredCodec = RemoteDesktopCodec.JPEG
                    _uiState.update { it.copy(usingJpegFallback = true) }
                    retry.resume()
                }
            }
        }
        val onKeyframeNeeded: () -> Unit = {
            postToMain {
                if (!stopped) requestFreshKeyframe()
            }
        }
        return if (decoderExecutor != null) {
            RemoteDesktopVideoDecoder(
                onVideoSizeChanged = onVideoSizeChanged,
                onHardwareFrameRendered = onHardwareFrameRendered,
                onJpegFrameDecoded = onJpegFrameDecoded,
                onHardwareDecoderUnavailable = onHardwareDecoderUnavailable,
                onKeyframeNeeded = onKeyframeNeeded,
                executor = decoderExecutor,
            )
        } else {
            RemoteDesktopVideoDecoder(
                onVideoSizeChanged = onVideoSizeChanged,
                onHardwareFrameRendered = onHardwareFrameRendered,
                onJpegFrameDecoded = onJpegFrameDecoded,
                onHardwareDecoderUnavailable = onHardwareDecoderUnavailable,
                onKeyframeNeeded = onKeyframeNeeded,
            )
        }
    }

    internal fun pictureCame(bitmap: Bitmap? = null, width: Int? = null, height: Int? = null) {
        if (stopped || _uiState.value.phase !is RemoteDesktopSessionUiState.Phase.Live) return
        switchingDisplay = false
        if (!currentPicture) {
            currentPicture = true
            nodeChange?.let { change ->
                nodeChange = null
                if (change.target.sameRoute(lastNode) && allowsNodes()) change.save()
            }
            trace?.finish(RdDesktopTrace.Result.PICTURE)
            retry.pictureCame()
            cancelFirstFrameWatchdog()
        }
        _uiState.update { current ->
            val picture = current.withPicture(bitmap)
            if (width == null && height == null && !picture.reconnecting) picture
            else picture.copy(
                reconnecting = false,
                videoWidth = width ?: picture.videoWidth,
                videoHeight = height ?: picture.videoHeight,
            )
        }
    }

    fun start() {
        if (stopped) return
        if (changes == null && remoteTransport != null) {
            changes = scope.launch {
                launch { remoteTransport.networks.drop(1).collect { if (!pausedByLifecycle) retry.networkChanged() } }
                remoteTransport.sessions.drop(1).collect {
                    val prompt = nodePrompt
                    if (prompt != null && !prompt.choice.isCurrent()) prompt.job.cancel()
                    if (it != null && !pausedByLifecycle) retry.sessionConnected()
                }
            }
        }
        if (!retry.active && sessionJob == null && binarySession == null && !usingLegacyRpc) {
            openSession(bypassBackoff = false)
        }
    }

    fun attachSurface(surface: Surface, width: Int, height: Int) {
        decoder.attachSurface(surface, width, height)
    }

    fun detachSurfaceBlocking() {
        decoder.detachSurfaceBlocking()
    }

    /** Keep the old picture until consent. A preference alone never authorizes a video route. */
    fun selectNode(regions: RelayRegionService, target: RdNodeRef, save: () -> Unit) {
        if (!allowsNodes() || nodePrompt?.job?.isActive == true || nodeChange != null) return
        val state = _uiState.value
        val returning = !state.phase.isActiveOrConnecting() && target.sameRoute(state.previousNode)
        if (!returning) {
            if (state.phase !is RemoteDesktopSessionUiState.Phase.Live || !currentPicture) return
            if (state.routeKind != RemoteDesktopRouteKind.RD_RELAY || target.sameRoute(lastNode)) {
                save()
                if (state.routeKind == RemoteDesktopRouteKind.LAN_DIRECT ||
                    state.routeKind == RemoteDesktopRouteKind.DIRECT || state.routeKind == RemoteDesktopRouteKind.P2P
                ) onToast(YuyuStrings.t("Connected directly. No node is needed."))
                return
            }
        }
        val previous = if (returning) null else lastNode ?: return
        requestNodeSwitch(returning, confirm = { current, ask ->
            regions.confirmDesktopSwitch(target, RelayDisplay.activeRegionLanguageTag(), current, ask)
        }) {
            nodeChange = NodeChange(target, previous, save)
            retry.stop()
            nodeDeclined = false
            openSession(bypassBackoff = true, automatic = true)
        }
    }

    /** Keep both checks synchronous so a queued connection or viewer event cannot revive a choice. */
    internal fun requestNodeSwitch(
        returning: Boolean,
        confirm: suspend (current: () -> Boolean, ask: suspend (String) -> Boolean) -> Boolean,
        proceed: () -> Unit,
    ) {
        val choice = RdNodeSwitch(remoteTransport?.sessions ?: return)
        val gen = generation
        val viewer = binarySession
        val job = scope.launch(start = CoroutineStart.LAZY) {
            fun current(): Boolean {
                if (!isActive || gen != generation || !choice.isCurrent() || !allowsNodes()) return false
                val phase = _uiState.value.phase
                if (returning) return !phase.isActiveOrConnecting() && binarySession == null
                return viewer != null && viewer === binarySession && viewer.canSwitchNode && currentPicture &&
                    phase is RemoteDesktopSessionUiState.Phase.Live
            }
            if (!current()) return@launch
            var declined = false
            val accepted = withTimeoutOrNull(RD_APPROVAL_TIMEOUT_MS) {
                confirm({ isActive && current() }) { name -> confirmRdRelay(name).also { declined = !it } }
            }
            if (!current()) return@launch
            if (accepted != true) {
                if (!declined) onToast(YuyuStrings.t("Couldn’t switch nodes."))
                return@launch
            }
            nodePrompt = null
            proceed()
        }
        nodePrompt = NodePrompt(choice, job)
        job.start()
    }

    fun reconnect(bypassBackoff: Boolean = true) {
        if (stopped) return
        retry.stop()
        nodeDeclined = false
        nodeChange = null
        lastRoute = null
        lastNode = null
        openSession(bypassBackoff = bypassBackoff)
    }

    /** Lifecycle transition (`ON_STOP` / `ON_START`). Release pending dials, P2P connections and dedicated video slots when leaving. */
    fun setLifecyclePaused(paused: Boolean) {
        if (stopped || pausedByLifecycle == paused) return
        pausedByLifecycle = paused
        if (paused) {
            nodePrompt?.job?.cancel()
            cancelFirstFrameWatchdog()
            latency = RemoteDesktopLatency()
            publishLatency()
            val currentState = _uiState.value
            val currentPhase = currentState.phase
            val isActiveOrConnecting = generation > 0 && currentPhase.isActiveOrConnecting()
            wasActiveOrConnectingBeforePause = isActiveOrConnecting
            val live = currentPhase is RemoteDesktopSessionUiState.Phase.Live
            val releaseP2p = live && currentState.routeKind == RemoteDesktopRouteKind.P2P
            val releaseRdRelay = live && currentState.routeKind == RemoteDesktopRouteKind.RD_RELAY
            if (!live || releaseP2p || releaseRdRelay || retry.active) retry.stop()
            if (isActiveOrConnecting && !live) {
                // Stop the whole dial, including any pending node prompt or delayed candidate.
                generation++
                tearDownSession(closeRemoteViewer = true, resetPhase = true)
                remoteTransport?.closeP2pConnections()
                return
            }

            if (isActiveOrConnecting) {
                if (usingLegacyRpc) {
                    val vid = currentState.viewerId
                    if (vid != null && currentPhase is RemoteDesktopSessionUiState.Phase.Live) {
                        releaseHeldInputs()
                        scope.launch { runCatching { host.remoteDesktop.pause(vid, true) } }
                    }
                } else {
                    if (currentPhase is RemoteDesktopSessionUiState.Phase.Live) {
                        releaseHeldInputs()
                        binarySession?.send(RemoteDesktopViewerToHostControl.VideoPause(true))
                    }
                    if (releaseP2p || releaseRdRelay) {
                        val pausedSession = tearDownSession(closeRemoteViewer = false, resetPhase = false)
                        if (releaseP2p) remoteTransport?.closeP2pConnections()
                        if (!pausedSession) return
                    }
                }
                if (currentPhase is RemoteDesktopSessionUiState.Phase.Live) {
                    _uiState.update {
                        if (releaseRdRelay) {
                            it.copy(
                                phase = RemoteDesktopSessionUiState.Phase.Paused,
                                viewerId = null,
                                routeKind = null,
                                rdNodeName = null,
                            )
                        } else {
                            it.copy(phase = RemoteDesktopSessionUiState.Phase.Paused)
                        }
                    }
                }
            }
        } else {
            val wasActiveOrConnecting = wasActiveOrConnectingBeforePause
            wasActiveOrConnectingBeforePause = false
            val currentState = _uiState.value
            val currentPhase = currentState.phase
            if (!wasActiveOrConnecting || !currentPhase.isActiveOrConnecting()) {
                return
            }

            val missingLiveTransport = if (usingLegacyRpc) {
                currentState.viewerId == null && sessionJob?.isActive != true
            } else {
                val bin = binarySession
                bin == null || (bin.isClosed && sessionJob?.isActive != true)
            }

            if (missingLiveTransport) {
                if (currentState.hasRenderedVideo) retry.resume()
                else openSession(bypassBackoff = true, automatic = true)
            } else if (usingLegacyRpc) {
                val vid = currentState.viewerId
                if (vid != null && currentPhase is RemoteDesktopSessionUiState.Phase.Paused) {
                    _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Live) }
                    scope.launch {
                        runCatching { host.remoteDesktop.pause(vid, false) }.onFailure { err ->
                            if (err is HostRpcException && err.isOfficialRelayRestricted) {
                                enterRestricted(err)
                            }
                        }
                    }
                    if (!currentPicture) {
                        startFirstFrameWatchdog(generation)
                    }
                }
            } else {
                val bin = binarySession
                if (currentPhase is RemoteDesktopSessionUiState.Phase.Paused && bin != null && !bin.isClosed) {
                    _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Live) }
                    bin.send(RemoteDesktopViewerToHostControl.VideoPause(false))
                    requestFreshKeyframe(force = true)
                    if (!currentPicture) {
                        startFirstFrameWatchdog(generation)
                    }
                }
            }
        }
    }

    /** Enqueues a pointer, scroll, key, or text event with per-frame coalescing and zero-drop discrete edges. */
    fun sendInput(event: RemoteDesktopInputEvent) {
        if (stopped) return
        val state = _uiState.value
        if (!state.canControl) {
            if (event.isRelease() && canSendRelease(state, event)) {
                dispatchSingleInput(event)
            }
            return
        }
        val immediate = inputCoalescer.push(event)
        for (ev in immediate) {
            dispatchSingleInput(ev)
        }
        if (inputCoalescer.hasPending && inputFlushJob?.isActive != true) {
            inputFlushJob = scope.launch {
                delay(INPUT_COALESCE_INTERVAL_MS)
                val batched = inputCoalescer.flush()
                for (ev in batched) {
                    dispatchSingleInput(ev)
                }
            }
        }
    }

    /** The user pasted. Gives false when the computer is to paste what its own clipboard holds. */
    fun pasteFromPhone(): Boolean {
        val state = _uiState.value
        if (stopped || !state.sharesClipboard || !state.canControl || !state.hasCurrentPicture) return false
        return clipboard?.paste() == true
    }

    private fun longClipboardText(): String =
        YuyuStrings.t("The text you copied is too long to carry over. The limit is a million characters.")

    fun setQuality(quality: RemoteDesktopQuality) {
        if (stopped) return
        _uiState.update { it.copy(quality = quality) }
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            bin.send(RemoteDesktopViewerToHostControl.SessionSetQuality(quality))
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            scope.launch {
                runCatching { host.remoteDesktop.setQuality(vid, quality) }
                    .onSuccess { applied -> _uiState.update { it.copy(quality = applied) } }
            }
        }
    }

    private fun beginDisplaySwitch(displayIndex: Int) {
        releaseHeldInputs()
        switchingDisplay = true
        displayGeneration++
        currentPicture = false
        lastVideoSeq = null
        decoder.reset()
        val target = _uiState.value.displays.firstOrNull { it.index == displayIndex }
        _uiState.update { cur ->
            cur.copy(
                activeDisplayIndex = displayIndex,
                hasRenderedVideo = false,
                fallbackBitmap = null,
                videoWidth = target?.width?.takeIf { it > 0 } ?: cur.videoWidth,
                videoHeight = target?.height?.takeIf { it > 0 } ?: cur.videoHeight,
            )
        }
        if (!pausedByLifecycle && _uiState.value.phase is RemoteDesktopSessionUiState.Phase.Live) {
            startFirstFrameWatchdog(generation)
        }
    }

    fun selectDisplay(displayIndex: Int) {
        if (stopped) return
        val previousDisplayIndex = _uiState.value.activeDisplayIndex
        if (displayIndex == previousDisplayIndex) return
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            beginDisplaySwitch(displayIndex)
            bin.send(RemoteDesktopViewerToHostControl.SessionSelectDisplay(displayIndex))
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            val gen = generation
            beginDisplaySwitch(displayIndex)
            val switchGen = displayGeneration
            scope.launch {
                runCatching { host.remoteDesktop.selectDisplay(vid, displayIndex) }
                    .onSuccess { res ->
                        if (stopped || generation != gen || displayGeneration != switchGen) return@onSuccess
                        if (res.activeDisplayIndex != _uiState.value.activeDisplayIndex) {
                            beginDisplaySwitch(res.activeDisplayIndex)
                        }
                        _uiState.update { cur ->
                            cur.copy(
                                activeDisplayIndex = res.activeDisplayIndex,
                                videoWidth = res.display?.width?.takeIf { it > 0 } ?: cur.videoWidth,
                                videoHeight = res.display?.height?.takeIf { it > 0 } ?: cur.videoHeight,
                            )
                        }
                    }
                    .onFailure { err ->
                        if (stopped || generation != gen || displayGeneration != switchGen) return@onFailure
                        beginDisplaySwitch(previousDisplayIndex)
                        requestFreshKeyframe(force = true)
                        onToast(err.message ?: YuyuStrings.t("Couldn't switch display"))
                    }
            }
        }
    }

    fun setLocalCursor(enabled: Boolean) {
        if (stopped) return
        _uiState.update { it.copy(localCursorPreferred = enabled) }
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            bin.send(RemoteDesktopViewerToHostControl.SessionSetLocalCursor(enabled))
        }
    }

    fun takeOver() {
        if (stopped || _uiState.value.takingOver) return
        claim.asked()
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            _uiState.update { it.copy(takingOver = true) }
            bin.send(RemoteDesktopViewerToHostControl.SessionTakeOver)
            scope.launch {
                delay(1_500L)
                _uiState.update { it.copy(takingOver = false) }
            }
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            _uiState.update { it.copy(takingOver = true) }
            scope.launch {
                runCatching { host.remoteDesktop.takeOver(vid) }
                    .onSuccess { res ->
                        claim.granted(res.mode, null, false)
                        _uiState.update {
                            it.copy(
                                mode = res.mode,
                                activeController = res.activeController,
                                takingOver = false,
                            )
                        }
                    }
                    .onFailure { err ->
                        _uiState.update { it.copy(takingOver = false) }
                        onToast(err.message ?: YuyuStrings.t("Couldn't take over control"))
                    }
            }
        }
    }

    fun requestControl() {
        if (stopped || _uiState.value.takingOver) return
        claim.asked()
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            _uiState.update { it.copy(takingOver = true) }
            bin.send(RemoteDesktopViewerToHostControl.SessionSetMode(RemoteDesktopMode.CONTROL))
            scope.launch {
                delay(1_500L)
                _uiState.update { it.copy(takingOver = false) }
            }
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            _uiState.update { it.copy(takingOver = true) }
            scope.launch {
                runCatching { host.remoteDesktop.setMode(vid, RemoteDesktopMode.CONTROL) }
                    .onSuccess { res ->
                        claim.granted(res.mode, null, false)
                        _uiState.update {
                            it.copy(
                                mode = res.mode,
                                activeController = res.activeController,
                                takingOver = false,
                            )
                        }
                    }
                    .onFailure { err ->
                        _uiState.update { it.copy(takingOver = false) }
                        onToast(err.message ?: YuyuStrings.t("Couldn't switch to control mode"))
                    }
            }
        }
    }

    fun togglePrivacy() {
        val session = binarySession ?: return
        if (stopped || pausedByLifecycle || session.isClosed) return
        val next = _uiState.value.privacy.press() ?: return
        _uiState.update { it.copy(privacy = next) }
        privacyJob = scope.launch {
            delay(5_000L)
            _uiState.update { it.copy(privacy = it.privacy.timeout()) }
        }
        session.send(RemoteDesktopViewerToHostControl.SessionSetPrivacy(next.selected))
    }

    private fun pausePrivacy() {
        privacyJob?.cancel()
        _uiState.update { it.copy(privacy = it.privacy.reconnecting()) }
    }

    private fun takeNotice(code: String, message: String) {
        val effect = remoteDesktopNoticeEffect(shown = _uiState.value.noticeCode, code = code, message = message)
        if (effect == RemoteDesktopNoticeEffect.KEEP) return
        briefNoticeJob?.cancel()
        _uiState.update { it.withNotice(code, effect, host.state.value.name) }
        if (effect == RemoteDesktopNoticeEffect.SHOW_BRIEFLY) {
            briefNoticeJob = scope.launch {
                delay(UNKNOWN_REMOTE_DESKTOP_NOTICE_MS)
                dismissNotice()
            }
        } else if (effect == RemoteDesktopNoticeEffect.CLEAR && awaitingFirstFrame(generation) && !isFirstFrameWatchdogActive) {
            startFirstFrameWatchdog(generation)
        }
    }

    fun dismissNotice() {
        briefNoticeJob?.cancel()
        _uiState.update { it.copy(noticeCode = null, noticeMessage = null) }
    }

    /** Stops the session permanently, closes remote viewer/Data Lane, and releases the MediaCodec decoder. */
    fun closeAndRelease() {
        if (stopped) return
        stopped = true
        changes?.cancel()
        clearLifecycleAndReconnectState()
        tearDownSession(closeRemoteViewer = true, resetPhase = false)
        decoder.release()
    }

    // ==================== Session Opening & Protocol Loops ====================

    private fun openSession(bypassBackoff: Boolean, automatic: Boolean = false) {
        val gen = ++generation
        val returning = automatic && lastRoute != null
        if (!tearDownSession(closeRemoteViewer = true, resetPhase = false)) return
        if (!automatic) claim.openedByUser()
        trace = newTrace(automatic)
        currentPicture = false
        switchingDisplay = false
        displayGeneration++
        wasActiveOrConnectingBeforePause = pausedByLifecycle

        val remote = remoteTransport
        val initialPhase = when {
            returning -> RemoteDesktopSessionUiState.Phase.Reconnecting
            remote?.isOnBlockedRdRelay() == true -> RemoteDesktopSessionUiState.Phase.ConnectingP2p
            else -> RemoteDesktopSessionUiState.Phase.Connecting
        }

        _uiState.update { cur ->
            val keepPicture = automatic && cur.hasRenderedVideo
            cur.copy(
                phase = initialPhase,
                previousNode = null,
                viewerId = null,
                reconnecting = returning || keepPicture,
                hasRenderedVideo = keepPicture,
                fallbackBitmap = cur.fallbackBitmap.takeIf { keepPicture },
                noticeCode = null,
                noticeMessage = null,
                routeKind = lastRoute.takeIf { automatic },
                rdNodeName = cur.rdNodeName.takeIf { automatic },
                isBinaryDataLane = false,
                poorNetwork = false,
                e2eRttMs = null,
                overlayLatencyMs = null,
                decodeMs = null,
                localFps = null,
                localBitrateBps = null,
                localIdrPerMin = 0,
                localDroppedFrames = 0,
                sessionStats = null,
                takingOver = false,
                capabilities = emptyList(),
                privacy = if (automatic) cur.privacy else cur.privacy.end(),
                sharesClipboard = false,
                cursorVisible = true,
                cursorIncluded = true,
            )
        }

        if (remote == null) {
            // Fixture/demo channel without RemoteChannel -> direct legacy RPC path.
            startLegacyRpcSession(gen = gen, routeKind = RemoteDesktopRouteKind.LOCAL)
            return
        }

        val current = _uiState.value
        val openParams = RemoteDesktopBinaryOpenParams(
            mode = claim.mode,
            replaces = claim.replaces.takeIf { automatic },
            lastNode = lastNode,
            switchTo = nodeChange?.target,
            lastRoute = lastRoute,
            trace = trace,
            takeOver = false,
            quality = current.quality,
            codec = preferredCodec,
            displayIndex = current.activeDisplayIndex.takeIf { current.displays.isNotEmpty() },
            mapPrimaryModifier = MAP_PRIMARY_MODIFIER,
            localCursor = current.localCursorPreferred,
            clipboard = clipboard != null,
            bypassP2pBackoff = bypassBackoff,
            languageTag = RelayDisplay.activeRegionLanguageTag(),
            confirmRdRelay = if (nodeDeclined) null else { name ->
                withContext(Dispatchers.Main.immediate) {
                    if (stopped || pausedByLifecycle || generation != gen || nodeDeclined) return@withContext false
                    val approved = confirmRdRelay(name)
                    if (!approved && generation == gen && !pausedByLifecycle) nodeDeclined = true
                    approved
                }
            },
        )

        val session = remote.openBinarySession(openParams)
        binarySession = session
        usingLegacyRpc = false
        clipboard?.reset()

        // The lane reports this viewer's own mode. Only a status says that another controller left.
        statusJob = scope.launch {
            host.remoteDesktop.events.collect { ev ->
                if (ev is RemoteDesktopEvent.Status && !stopped && generation == gen) applyStatus(ev.status)
            }
        }

        sessionJob = scope.launch {
            for (event in session.events) {
                if (stopped || generation != gen || binarySession !== session) return@launch
                when (event) {
                    is RemoteDesktopBinaryInbound.PhaseChanged -> {
                        when (event.phase) {
                            RemoteDesktopBinaryInbound.Phase.CONNECTING -> {
                                val nextPhase = if (returning) {
                                    RemoteDesktopSessionUiState.Phase.Reconnecting
                                } else {
                                    RemoteDesktopSessionUiState.Phase.Connecting
                                }
                                _uiState.update { cur ->
                                    cur.copy(
                                        phase = nextPhase,
                                        routeKind = event.routeKind ?: cur.routeKind,
                                        isBinaryDataLane = true,
                                    )
                                }
                            }
                            RemoteDesktopBinaryInbound.Phase.P2P -> {
                                val nextPhase = if (returning) {
                                    RemoteDesktopSessionUiState.Phase.Reconnecting
                                } else {
                                    RemoteDesktopSessionUiState.Phase.ConnectingP2p
                                }
                                _uiState.update { cur ->
                                    cur.copy(
                                        phase = nextPhase,
                                        routeKind = event.routeKind ?: cur.routeKind,
                                        isBinaryDataLane = true,
                                    )
                                }
                            }
                            RemoteDesktopBinaryInbound.Phase.LIVE -> {
                                val liveRoute = event.routeKind ?: _uiState.value.routeKind
                                trace?.route(liveRoute)
                                lastRoute = liveRoute
                                lastNode = session.node
                                if (pausedByLifecycle) {
                                    session.send(RemoteDesktopViewerToHostControl.VideoPause(true))
                                    if (liveRoute == RemoteDesktopRouteKind.P2P || liveRoute == RemoteDesktopRouteKind.RD_RELAY) {
                                        retry.stop()
                                        _uiState.update { cur ->
                                            cur.copy(
                                                phase = RemoteDesktopSessionUiState.Phase.Paused,
                                                viewerId = null,
                                                routeKind = if (liveRoute == RemoteDesktopRouteKind.RD_RELAY) null else liveRoute,
                                                rdNodeName = null,
                                                isBinaryDataLane = true,
                                            )
                                        }
                                        tearDownSession(closeRemoteViewer = false, resetPhase = false)
                                        if (liveRoute == RemoteDesktopRouteKind.P2P) remote.closeP2pConnections()
                                        return@launch
                                    }
                                    startPingLoop(gen, session)
                                    _uiState.update { cur ->
                                        cur.copy(
                                            phase = RemoteDesktopSessionUiState.Phase.Paused,
                                            viewerId = cur.viewerId ?: session.viewerId,
                                            routeKind = liveRoute,
                                            rdNodeName = event.rdNodeName,
                                            isBinaryDataLane = true,
                                        )
                                    }
                                } else {
                                    startPingLoop(gen, session)
                                    startFirstFrameWatchdog(gen)
                                    _uiState.update { cur ->
                                        cur.copy(
                                            phase = RemoteDesktopSessionUiState.Phase.Live,
                                            viewerId = cur.viewerId ?: session.viewerId,
                                            routeKind = liveRoute,
                                            rdNodeName = event.rdNodeName,
                                            isBinaryDataLane = true,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    is RemoteDesktopBinaryInbound.Control -> {
                        handleBinaryControl(event.message, gen)
                    }

                    is RemoteDesktopBinaryInbound.Video -> {
                        handleBinaryVideo(event.packet, session, gen)
                    }

                    is RemoteDesktopBinaryInbound.FallbackRpc -> {
                        // Strict fail-closed: NEVER allow legacy RPC fallback over blocked RD relay tiers (community / main).
                        if (remote.isOnBlockedRdRelay()) {
                            enterRestricted(
                                ClientDataLane.officialRelayRestrictedError(),
                            )
                            return@launch
                        }
                        releaseBinarySession()?.let {
                            enterClosed(it)
                            return@launch
                        }
                        startLegacyRpcSession(gen = gen, routeKind = event.routeKind, replaces = event.replaces)
                        return@launch
                    }

                    RemoteDesktopBinaryInbound.Asking -> {
                        releaseHeldInputs()
                        pausePrivacy()
                        nodePrompt?.job?.cancel()
                        pingJob?.cancel()
                        cancelFirstFrameWatchdog()
                        _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Reconnecting, reconnecting = true) }
                    }

                    is RemoteDesktopBinaryInbound.Error -> {
                        trace?.finish(RdDesktopTrace.Result.FAILED, event.error)
                        if (event.error.reason == "rd_owner_disconnected") {
                            enterClosed("rd_owner_disconnected")
                            return@launch
                        }
                        if (follow(RemoteDesktopReconnect.failure(event.error))) return@launch
                        if (event.error.isOfficialRelayRestricted) {
                            enterRestricted(event.error, openedRoute = session.routeKind)
                        } else {
                            enterFailed(
                                event.error.message.takeIf { msg -> msg.isNotBlank() }
                                    ?.let { msg -> RemoteDesktopFailure.Raw(msg) }
                                    ?: RemoteDesktopFailure.StartFailed,
                            )
                        }
                        return@launch
                    }

                    is RemoteDesktopBinaryInbound.Closed -> {
                        trace?.finish(if (event.transportDropped) RdDesktopTrace.Result.DISCONNECTED else RdDesktopTrace.Result.REFUSED)
                        val why = RemoteDesktopReconnect.closed(event.reason, event.transportDropped, event.routeKind != null)
                        if (!follow(why)) enterClosed(event.reason ?: "host_disconnected")
                        return@launch
                    }
                }
            }
        }
    }

    private fun applyStatus(status: RemoteDesktopHostStatus) {
        _uiState.update { cur ->
            cur.copy(
                activeController = status.activeController?.takeIf { it.viewerId != cur.viewerId },
                agentOperator = status.agentOperator,
            )
        }
    }

    private fun handleBinaryControl(message: RemoteDesktopHostToViewerControl, gen: Int) {
        if (stopped || generation != gen) return
        when (message) {
            is RemoteDesktopHostToViewerControl.SessionReady -> {
                privacyJob?.cancel()
                trace?.step(RdDesktopTrace.Stage.READY)
                if (claim.granted(message.mode ?: claim.mode, message.activeController?.viewerId, binarySession?.replacing == true)) {
                    binarySession?.send(RemoteDesktopViewerToHostControl.SessionTakeOver)
                }
                if (message.width > 0 && message.height > 0) {
                    decoder.updateDimensionsHint(message.width, message.height)
                }
                _uiState.update { cur ->
                    cur.copy(
                        viewerId = message.viewerId,
                        mode = message.mode ?: cur.mode,
                        displays = message.displays,
                        activeDisplayIndex = message.activeDisplayIndex,
                        activeCodec = message.codec,
                        usingJpegFallback = message.codec == RemoteDesktopCodec.JPEG,
                        hardwareEncoded = message.hardware,
                        videoWidth = message.width.takeIf { it > 0 } ?: cur.videoWidth,
                        videoHeight = message.height.takeIf { it > 0 } ?: cur.videoHeight,
                        activeController = message.activeController,
                        agentOperator = message.agentOperator,
                        capabilities = message.capabilities,
                        privacy = cur.privacy.ready(message.capabilities),
                        sharesClipboard = message.clipboard,
                    )
                }
            }

            is RemoteDesktopHostToViewerControl.DisplaysChanged -> {
                val switched = message.activeDisplayIndex != _uiState.value.activeDisplayIndex
                _uiState.update { cur ->
                    cur.copy(
                        displays = message.displays,
                        activeDisplayIndex = message.activeDisplayIndex,
                    )
                }
                if (switched && _uiState.value.phase is RemoteDesktopSessionUiState.Phase.Live) {
                    beginDisplaySwitch(message.activeDisplayIndex)
                }
            }

            is RemoteDesktopHostToViewerControl.CursorState -> {
                _uiState.update { cur ->
                    cur.copy(
                        cursorShape = message.cursor.shape,
                        cursorVisible = message.cursor.visible,
                    )
                }
                onRemoteCursorUpdate(message.cursor)
            }

            is RemoteDesktopHostToViewerControl.ModeChanged -> {
                if (message.mode != RemoteDesktopMode.CONTROL) {
                    clearPendingAndHeldInputs()
                }
                claim.granted(message.mode, null, false)
                _uiState.update { cur ->
                    cur.copy(
                        mode = message.mode,
                        activeController = message.activeController,
                        takingOver = false,
                    )
                }
            }

            is RemoteDesktopHostToViewerControl.PrivacyChanged -> {
                privacyJob?.cancel()
                _uiState.update { it.copy(privacy = it.privacy.changed(message.state, message.removable)) }
            }

            is RemoteDesktopHostToViewerControl.Notice -> {
                clipboard?.notice(message.code)
                takeNotice(message.code, message.message)
            }

            is RemoteDesktopHostToViewerControl.SessionStats -> {
                _uiState.update { cur ->
                    cur.copy(
                        sessionStats = message.stats,
                        hardwareEncoded = message.stats.hardware,
                    )
                }
            }

            is RemoteDesktopHostToViewerControl.SessionClosed -> {
                trace?.finish(RdDesktopTrace.Result.REFUSED)
                if (!follow(RemoteDesktopReconnect.closed(message.reason, false, true))) enterClosed(message.reason)
            }

            is RemoteDesktopHostToViewerControl.SessionPong -> {
                latency.answered(message.id, elapsedRealtimeMs())
                publishLatency()
            }

            is RemoteDesktopHostToViewerControl.Clipboard -> clipboard?.receive(message.part)

            is RemoteDesktopHostToViewerControl.ClipboardLong -> onToast(longClipboardText())

            is RemoteDesktopHostToViewerControl.Unknown -> Unit
        }
    }

    private fun handleBinaryVideo(
        packet: RemoteDesktopVideoPacket,
        session: RemoteDesktopBinarySessionHandle,
        gen: Int,
    ) {
        if (stopped || generation != gen) return

        val recvAtUs = elapsedRealtimeNanos() / 1_000L
        val nowMs = recvAtUs / 1_000L
        val wireBytes = packet.wireByteCount

        // Immediate monotonic receive-ack; defer ONLY when decoder queue backlog > 2 frames.
        val queueDepth = decoder.pendingDecodeCount
        val immediateAcks = ackScheduler.onPacketReceived(
            seq = packet.seq.toInt(),
            recvAtUs = recvAtUs,
            bytes = wireBytes,
            decoderQueueDepth = queueDepth,
        )
        for (ack in immediateAcks) {
            session.send(
                RemoteDesktopViewerToHostControl.VideoAck(
                    seq = ack.seq,
                    recvAtUs = ack.recvAtUs,
                    bytes = ack.bytes,
                ),
            )
        }

        if (switchingDisplay && packet.displayIndex != _uiState.value.activeDisplayIndex) {
            return
        }

        // Track sequence gaps and rolling local FPS / bitrate / IDR/min telemetry.
        recordLocalPacketMetrics(packet.kind, packet.seq, wireBytes, nowMs)

        // Update cursorIncluded & hardwareEncoded immediately from the 24-byte header flags.
        val curState = _uiState.value
        if (curState.cursorIncluded != packet.cursorIncluded || curState.hardwareEncoded != packet.hardwareEncoded) {
            _uiState.update {
                it.copy(
                    cursorIncluded = packet.cursorIncluded,
                    hardwareEncoded = packet.hardwareEncoded,
                )
            }
        }

        val activeViewerId = _uiState.value.viewerId ?: session.viewerId
        decoder.submitFrame(packet.asFrame(activeViewerId)) { seq, decodeMs, _ ->
            postToMain {
                if (stopped || generation != gen) return@postToMain
                val activeBin = binarySession ?: return@postToMain
                // Flush any deferred receive-acks once decoder backlog drops to <= 2.
                val drained = ackScheduler.onDecoderQueueDrained(decoder.pendingDecodeCount)
                for (ack in drained) {
                    activeBin.send(
                        RemoteDesktopViewerToHostControl.VideoAck(
                            seq = ack.seq,
                            recvAtUs = ack.recvAtUs,
                            bytes = ack.bytes,
                        ),
                    )
                }
                if (decodeMs != null && decodeMs.isFinite() && decodeMs >= 0.0) {
                    _uiState.update { cur ->
                        val prev = cur.decodeMs
                        val smoothed = if (prev == null) decodeMs else prev * 0.75 + decodeMs * 0.25
                        cur.copy(decodeMs = smoothed)
                    }
                    activeBin.send(RemoteDesktopViewerToHostControl.VideoAck(seq = seq, decodeMs = decodeMs))
                }
            }
        }
    }

    private fun startLegacyRpcSession(gen: Int, routeKind: RemoteDesktopRouteKind, replaces: String? = null) {
        val remote = remoteTransport
        if (remote?.isOnBlockedRdRelay() == true) {
            enterRestricted(
                ClientDataLane.officialRelayRestrictedError(),
            )
            return
        }

        privacyJob?.cancel()
        usingLegacyRpc = true
        trace?.step(RdDesktopTrace.Stage.RPC)
        trace?.route(routeKind)
        _uiState.update {
            it.copy(
                privacy = it.privacy.end(),
                phase = if (it.reconnecting) RemoteDesktopSessionUiState.Phase.Reconnecting else RemoteDesktopSessionUiState.Phase.Connecting,
                routeKind = routeKind,
                viewerId = null,
                isBinaryDataLane = false,
            )
        }

        // Guard: if the legacy Control Lane roams onto a blocked RD relay tier (community/main) mid-session, tear down immediately.
        if (remote != null) {
            reachGuardJob?.cancel()
            reachGuardJob = scope.launch {
                remote.reachState.collect { reach ->
                    if (stopped || generation != gen || !usingLegacyRpc) return@collect
                    if (reach is HostReach.Relay && remote.isOnBlockedRdRelay()) {
                        tearDownSession(closeRemoteViewer = true, resetPhase = false)
                        enterRestricted(
                            ClientDataLane.officialRelayRestrictedError(),
                        )
                    }
                }
            }
        }

        sessionJob = scope.launch {
            // Stay cancellable until the channel can send open or reject it immediately.
            remote?.connectionState?.first { it == ConnectionState.Online || it is ConnectionState.Failed }
            val openBuffer = RemoteDesktopOpenEventBuffer()
            var resolvedViewerId: String? = null

            fun applyEvent(ev: RemoteDesktopEvent) {
                if (stopped || generation != gen) return
                val currentId = resolvedViewerId ?: return
                when (ev) {
                    is RemoteDesktopEvent.Frame -> {
                        val frame = ev.frame
                        if (frame.viewerId != currentId) return
                        if (switchingDisplay && frame.displayIndex != _uiState.value.activeDisplayIndex) {
                            if (legacyAckCoalescer.record(frame.seq, null)) {
                                postToMain { scheduleLegacyAckDrain(gen) }
                            }
                            return
                        }
                        val nowMs = elapsedRealtimeMs()
                        recordLocalPacketMetrics(frame.kind, frame.seq.toUInt(), frame.data.size, nowMs)
                        _uiState.update {
                            it.copy(
                                cursorIncluded = frame.cursorIncluded,
                                hardwareEncoded = frame.hardwareEncoded,
                            )
                        }
                        decoder.submitFrame(frame) { seq, decodeMs, _ ->
                            if (decodeMs != null && decodeMs.isFinite() && decodeMs >= 0.0) {
                                postToMain {
                                    if (stopped || generation != gen) return@postToMain
                                    _uiState.update { cur ->
                                        val prev = cur.decodeMs
                                        val smoothed = if (prev == null) decodeMs else prev * 0.75 + decodeMs * 0.25
                                        cur.copy(decodeMs = smoothed)
                                    }
                                }
                            }
                            if (legacyAckCoalescer.record(seq, decodeMs)) {
                                postToMain { scheduleLegacyAckDrain(gen) }
                            }
                        }
                    }

                    is RemoteDesktopEvent.Cursor -> {
                        if (ev.viewerId != currentId) return
                        _uiState.update {
                            it.copy(cursorShape = ev.cursor.shape, cursorVisible = ev.cursor.visible)
                        }
                        onRemoteCursorUpdate(ev.cursor)
                    }

                    is RemoteDesktopEvent.Displays -> {
                        if (ev.viewerId != currentId) return
                        val switched = ev.activeDisplayIndex != _uiState.value.activeDisplayIndex
                        _uiState.update {
                            it.copy(displays = ev.displays, activeDisplayIndex = ev.activeDisplayIndex)
                        }
                        if (switched && _uiState.value.phase is RemoteDesktopSessionUiState.Phase.Live) {
                            beginDisplaySwitch(ev.activeDisplayIndex)
                        }
                    }

                    is RemoteDesktopEvent.ModeChanged -> {
                        if (ev.viewerId != currentId) return
                        if (ev.mode != RemoteDesktopMode.CONTROL) {
                            clearPendingAndHeldInputs()
                        }
                        claim.granted(ev.mode, null, false)
                        _uiState.update {
                            it.copy(mode = ev.mode, activeController = ev.activeController, takingOver = false)
                        }
                    }

                    is RemoteDesktopEvent.Notice -> {
                        if (ev.viewerId != currentId) return
                        takeNotice(ev.code, ev.message)
                    }

                    is RemoteDesktopEvent.Stats -> {
                        if (ev.viewerId != currentId) return
                        _uiState.update {
                            it.copy(sessionStats = ev.stats, hardwareEncoded = ev.stats.hardware)
                        }
                    }

                    is RemoteDesktopEvent.Closed -> {
                        if (ev.viewerId != currentId) return
                        cancelFirstFrameWatchdog()
                        openBuffer.clear()
                        resolvedViewerId = null
                        legacyAckCoalescer.reset()
                        if (!follow(RemoteDesktopReconnect.closed(ev.reason, false, true))) enterClosed(ev.reason)
                    }

                    is RemoteDesktopEvent.Status -> applyStatus(ev.status)
                }
            }

            val eventJob = launch(start = CoroutineStart.UNDISPATCHED) {
                host.remoteDesktop.events.collect { ev ->
                    openBuffer.push(ev, ::applyEvent)
                }
            }

            val cur = _uiState.value
            val result = runCatching {
                // Once sent, the reply is the only way to learn which viewer to release.
                withContext(NonCancellable) {
                    host.remoteDesktop.open(
                        mode = claim.mode,
                        replaces = replaces,
                        takeOver = false,
                        quality = cur.quality,
                        codec = preferredCodec,
                        displayIndex = cur.activeDisplayIndex.takeIf { cur.displays.isNotEmpty() },
                        mapPrimaryModifier = MAP_PRIMARY_MODIFIER,
                        localCursor = cur.localCursorPreferred,
                    )
                }
            }

            result.onSuccess { opened ->
                if (!isActive || stopped || generation != gen) {
                    eventJob.cancel()
                    withContext(NonCancellable) { runCatching { host.remoteDesktop.close(opened.viewerId) } }
                    return@onSuccess
                }
                trace?.step(RdDesktopTrace.Stage.READY)
                lastRoute = routeKind
                claim.granted(opened.mode, null, false)
                resolvedViewerId = opened.viewerId
                if (opened.width > 0 && opened.height > 0) {
                    decoder.updateDimensionsHint(opened.width, opened.height)
                }
                val nextPhase = if (pausedByLifecycle) {
                    RemoteDesktopSessionUiState.Phase.Paused
                } else {
                    RemoteDesktopSessionUiState.Phase.Live
                }
                _uiState.update { state ->
                    state.copy(
                        phase = nextPhase,
                        viewerId = opened.viewerId,
                        mode = opened.mode,
                        displays = opened.displays,
                        activeDisplayIndex = opened.activeDisplayIndex,
                        activeCodec = opened.codec,
                        usingJpegFallback = opened.codec == RemoteDesktopCodec.JPEG,
                        hardwareEncoded = opened.hardwareEncoder,
                        videoWidth = opened.width.takeIf { it > 0 } ?: state.videoWidth,
                        videoHeight = opened.height.takeIf { it > 0 } ?: state.videoHeight,
                        activeController = opened.activeController,
                        capabilities = opened.capabilities,
                    )
                }
                if (pausedByLifecycle) {
                    scope.launch { runCatching { host.remoteDesktop.pause(opened.viewerId, true) } }
                } else {
                    startFirstFrameWatchdog(gen)
                }
                openBuffer.resolve(opened.viewerId, ::applyEvent)
                eventJob.join()
            }.onFailure { err ->
                openBuffer.clear()
                resolvedViewerId = null
                eventJob.cancel()
                if (!isActive || stopped || generation != gen || err is CancellationException) return@onFailure
                trace?.finish(RdDesktopTrace.Result.FAILED, err as? HostRpcException)
                if (err is HostRpcException && err.reason == "rd_owner_disconnected") {
                    enterClosed("rd_owner_disconnected")
                    return@onFailure
                }
                val retryable = err !is HostRpcException || isRetryableTransientError(err)
                if (retryable && follow(Ending.MISSED)) return@onFailure
                if (err is HostRpcException && err.isOfficialRelayRestricted) {
                    enterRestricted(err)
                } else {
                    enterFailed(
                        err.message?.takeIf { msg -> msg.isNotBlank() }
                            ?.let { msg -> RemoteDesktopFailure.Raw(msg) }
                            ?: RemoteDesktopFailure.StartFailed,
                    )
                }
            }
        }
    }

    private fun follow(ending: Ending): Boolean {
        if (nodeChange != null || ending == Ending.OVER) return false
        if (pausedByLifecycle) {
            if (remoteTransport?.allowed(lastRoute) == false) return false
            retry.stop()
        } else if (!retry.ended(ending)) return false
        if (!tearDownSession(closeRemoteViewer = true, resetPhase = false)) return true
        if (!pausedByLifecycle) {
            _uiState.update {
                it.copy(phase = RemoteDesktopSessionUiState.Phase.Reconnecting, reconnecting = true, viewerId = null)
            }
        }
        return true
    }

    private fun publishLatency() {
        val rtt = latency.smoothedMs
        val shown = latency.shownMs
        val poor = latency.isPoor
        _uiState.update {
            if (it.e2eRttMs == rtt && it.overlayLatencyMs == shown && it.poorNetwork == poor) it
            else it.copy(e2eRttMs = rtt, overlayLatencyMs = shown, poorNetwork = poor)
        }
    }

    private fun startPingLoop(gen: Int, session: RemoteDesktopBinarySessionHandle) {
        pingJob?.cancel()
        latency = RemoteDesktopLatency()
        pingJob = scope.launch {
            var send = true
            while (!stopped && generation == gen && !session.isClosed) {
                if (!pausedByLifecycle) {
                    val now = elapsedRealtimeMs()
                    if (send) {
                        val id = nextPingId++
                        latency.sent(id, now)
                        session.send(RemoteDesktopViewerToHostControl.SessionPing(id = id, sentAtMs = now))
                    } else {
                        latency.look(now)
                    }
                    publishLatency()
                    send = !send
                }
                delay(PING_INTERVAL_MS / 2)
            }
        }
    }

    private fun cancelFirstFrameWatchdog() {
        watchdogJob?.cancel()
        watchdogJob = null
    }

    private fun startFirstFrameWatchdog(gen: Int) {
        cancelFirstFrameWatchdog()
        watchdogJob = scope.launch {
            delay(1_500L)
            if (!awaitingFirstFrame(gen)) return@launch
            requestFreshKeyframe()
            delay(2_500L)
            if (!awaitingFirstFrame(gen)) return@launch
            requestFreshKeyframe()
            delay(FIRST_FRAME_TIMEOUT_MS - 4_000L)
            if (!awaitingFirstFrame(gen)) return@launch
            // The keyframe requests brought no picture: end with a reason rather than wait on.
            watchdogJob = null
            trace?.finish(RdDesktopTrace.Result.TIMEOUT)
            if (follow(Ending.MISSED)) return@launch
            generation++
            clearLifecycleAndReconnectState()
            if (!tearDownSession(closeRemoteViewer = true, resetPhase = false)) return@launch
            _uiState.update {
                it.copy(
                    phase = RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout),
                    viewerId = null,
                    takingOver = false,
                    rdNodeName = null,
                )
            }
        }
    }

    private fun awaitingFirstFrame(gen: Int): Boolean =
        !stopped &&
            generation == gen &&
            !pausedByLifecycle &&
            _uiState.value.phase is RemoteDesktopSessionUiState.Phase.Live &&
            !currentPicture &&
            _uiState.value.noticeCode !in FIRST_FRAME_WAIT_NOTICES

    private fun requestFreshKeyframe(force: Boolean = false) {
        if (stopped || pausedByLifecycle) return
        val now = elapsedRealtimeMs()
        if (!force && (now - lastKeyframeReqAtMs) < RemoteDesktopBinaryConstants.KEYFRAME_RECOVERY_MIN_GAP_MS) {
            return
        }
        lastKeyframeReqAtMs = now
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            bin.send(RemoteDesktopViewerToHostControl.VideoRequestKeyframe)
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            scope.launch {
                runCatching { host.remoteDesktop.requestKeyframe(vid) }.onFailure { err ->
                    if (err is HostRpcException && err.isOfficialRelayRestricted) {
                        enterRestricted(err)
                        return@onFailure
                    }
                    runCatching {
                        host.remoteDesktop.pause(vid, true)
                        if (_uiState.value.viewerId == vid) {
                            host.remoteDesktop.pause(vid, false)
                        }
                    }.onFailure { fallbackErr ->
                        if (fallbackErr is HostRpcException && fallbackErr.isOfficialRelayRestricted) {
                            enterRestricted(fallbackErr)
                        }
                    }
                }
            }
        }
    }

    private fun scheduleLegacyAckDrain(gen: Int) {
        if (ackDrainJob?.isActive == true) return
        ackDrainJob = scope.launch {
            while (!stopped && generation == gen && usingLegacyRpc) {
                val payload = legacyAckCoalescer.take() ?: break
                val vid = _uiState.value.viewerId ?: break
                runCatching {
                    host.remoteDesktop.ack(vid, payload.seq, payload.decodeMs)
                }.onFailure { err ->
                    if (generation == gen && err is HostRpcException && err.isOfficialRelayRestricted) {
                        enterRestricted(err)
                        return@launch
                    }
                }
            }
        }
    }

    private fun canSendRelease(state: RemoteDesktopSessionUiState, event: RemoteDesktopInputEvent): Boolean {
        val bin = binarySession
        val hasTransport = (bin != null && !bin.isClosed) ||
            (usingLegacyRpc && state.viewerId != null)
        if (!hasTransport) return false
        if (state.mode == RemoteDesktopMode.CONTROL) return true
        return when (event) {
            is RemoteDesktopInputEvent.MouseButton -> event.button in heldButtons
            is RemoteDesktopInputEvent.Key -> event.code in heldKeys
            else -> false
        }
    }

    private fun trackHeldInput(event: RemoteDesktopInputEvent) {
        when (event) {
            is RemoteDesktopInputEvent.MouseButton -> when (event.action) {
                RemoteDesktopMouseAction.DOWN -> heldButtons.add(event.button)
                RemoteDesktopMouseAction.UP -> heldButtons.remove(event.button)
                else -> Unit
            }
            is RemoteDesktopInputEvent.Key -> when (event.action) {
                RemoteDesktopKeyAction.DOWN -> heldKeys.add(event.code)
                RemoteDesktopKeyAction.UP -> heldKeys.remove(event.code)
                else -> Unit
            }
            else -> Unit
        }
    }

    private fun clearPendingAndHeldInputs() {
        inputFlushJob?.cancel()
        inputFlushJob = null
        inputCoalescer.reset()
        heldButtons.clear()
        heldKeys.clear()
    }

    private fun releaseHeldInputs() {
        val buttons = heldButtons.toList()
        val keys = heldKeys.toList()
        clearPendingAndHeldInputs()
        if (buttons.isEmpty() && keys.isEmpty()) return
        for (button in buttons) {
            dispatchSingleInput(RemoteDesktopInputEvent.MouseButton(button, RemoteDesktopMouseAction.UP))
        }
        for (code in keys.asReversed()) {
            dispatchSingleInput(RemoteDesktopInputEvent.Key(code, RemoteDesktopKeyAction.UP))
        }
    }

    private fun dispatchSingleInput(event: RemoteDesktopInputEvent) {
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            trackHeldInput(event)
            bin.send(RemoteDesktopViewerToHostControl.Input(event))
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            trackHeldInput(event)
            scope.launch {
                runCatching { host.remoteDesktop.input(vid, event) }
            }
        }
    }

    private fun recordLocalPacketMetrics(
        kind: RemoteDesktopFrameKind,
        seq: UInt,
        wireBytes: Int,
        nowMs: Long,
    ) {
        if (kind != RemoteDesktopFrameKind.CONFIG) {
            val prev = lastVideoSeq
            if (prev != null && seq > prev + 1u) {
                val gap = (seq - prev - 1u).toInt().coerceIn(0, 1000)
                localDroppedFrames += gap
            }
            lastVideoSeq = seq

            recentFrameTimesMs.addLast(nowMs)
            val fpsCutoff = nowMs - 2_000L
            while (recentFrameTimesMs.isNotEmpty() && recentFrameTimesMs.first() < fpsCutoff) {
                recentFrameTimesMs.removeFirst()
            }
        }
        if (kind == RemoteDesktopFrameKind.KEY) {
            recentIdrTimesMs.addLast(nowMs)
        }
        val idrCutoff = nowMs - 60_000L
        while (recentIdrTimesMs.isNotEmpty() && recentIdrTimesMs.first() < idrCutoff) {
            recentIdrTimesMs.removeFirst()
        }

        recentByteSamples.addLast(nowMs to wireBytes)
        val brCutoff = nowMs - 2_000L
        while (recentByteSamples.isNotEmpty() && recentByteSamples.first().first < brCutoff) {
            recentByteSamples.removeFirst()
        }

        val fpsSpanSec = if (recentFrameTimesMs.size >= 2) {
            maxOf(0.5, (nowMs - recentFrameTimesMs.first()) / 1_000.0)
        } else {
            1.0
        }
        val localFps = if (recentFrameTimesMs.isNotEmpty()) recentFrameTimesMs.size / fpsSpanSec else null
        val totalBytes = recentByteSamples.sumOf { it.second }
        val brSpanSec = if (recentByteSamples.size >= 2) {
            maxOf(0.5, (nowMs - recentByteSamples.first().first) / 1_000.0)
        } else {
            1.0
        }
        val localBitrateBps = if (totalBytes > 0) (totalBytes * 8.0) / brSpanSec else null

        _uiState.update { cur ->
            cur.copy(
                localFps = localFps,
                localBitrateBps = localBitrateBps,
                localIdrPerMin = recentIdrTimesMs.size,
                localDroppedFrames = localDroppedFrames,
            )
        }
    }

    private fun clearLifecycleAndReconnectState() {
        retry.stop()
        wasActiveOrConnectingBeforePause = false
        val previous = nodeChange?.previous
        nodeChange = null
        _uiState.update {
            it.copy(reconnecting = false, previousNode = previous ?: it.previousNode, privacy = it.privacy.end())
        }
    }

    private fun enterRestricted(err: HostRpcException, openedRoute: RemoteDesktopRouteKind? = null) {
        clearLifecycleAndReconnectState()
        if (!tearDownSession(closeRemoteViewer = false, resetPhase = false)) return
        val gen = generation
        val restriction = RemoteDesktopSessionUiState.Phase.Restricted(
            openedRoute = openedRoute,
            attempts = err.dataLaneAttempts,
            p2pReason = err.p2pReason,
            retryAfterMs = err.retryAfterMs,
            message = err.message,
        )
        // A dedicated relay result is definitive. Do not replace it with a later status check.
        val checkHost = when (err.dataLaneAttempts?.relay) {
            null, DataLaneAttempts.Relay.NO_ROUTE, DataLaneAttempts.Relay.FAILED -> true
            else -> false
        }
        _uiState.update {
            it.copy(
                phase = if (checkHost) RemoteDesktopSessionUiState.Phase.Connecting else restriction,
                viewerId = null,
                takingOver = false,
                routeKind = null,
                rdNodeName = null,
            )
        }
        if (!checkHost) return
        sessionJob = scope.launch {
            // A previously ready host may have turned Remote Desktop off during a reconnect.
            // Status is allowed over the control lane even when video is blocked.
            val enabled = try {
                withTimeoutOrNull(2_000L) { host.remoteDesktop.enabledOnHost() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (stopped || generation != gen) return@launch
            val phase = if (enabled == false && restriction.attempts == null) {
                RemoteDesktopSessionUiState.Phase.Failed(
                    RemoteDesktopFailure.HostDisabled(host.state.value.name),
                )
            } else {
                restriction.copy(hostDisabled = enabled == false)
            }
            _uiState.update { it.copy(phase = phase) }
        }
    }

    private fun enterFailed(failure: RemoteDesktopFailure) {
        clearLifecycleAndReconnectState()
        if (!tearDownSession(closeRemoteViewer = false, resetPhase = false)) return
        _uiState.update {
            it.copy(
                phase = RemoteDesktopSessionUiState.Phase.Failed(failure),
                viewerId = null,
                takingOver = false,
                rdNodeName = null,
            )
        }
    }

    private fun enterClosed(reason: String) {
        if (tearDownSession(closeRemoteViewer = false, resetPhase = false)) showClosed(reason)
    }

    private fun showClosed(reason: String) {
        clearLifecycleAndReconnectState()
        _uiState.update {
            it.copy(
                phase = RemoteDesktopSessionUiState.Phase.Closed(reason),
                viewerId = null,
                takingOver = false,
                rdNodeName = null,
            )
        }
    }

    /** Seal the reader before sampling its decisions, even when switching to RPC. */
    private fun releaseBinarySession(): String? {
        val session = binarySession ?: return null
        session.close()
        claim.left(session.viewerToReplace)
        if (session.pendingMode == RemoteDesktopMode.VIEW) claim.granted(RemoteDesktopMode.VIEW, null, false)
        binarySession = null
        return session.closeReason?.takeIf { RemoteDesktopReconnect.closed(it, false, true) == Ending.OVER }
    }

    /** False means a host decision has already set the final phase and stopped all retries. */
    private fun tearDownSession(closeRemoteViewer: Boolean, resetPhase: Boolean): Boolean {
        nodePrompt?.job?.cancel()
        nodePrompt = null
        releaseHeldInputs()
        pausePrivacy()
        val ended = releaseBinarySession()
        trace?.finish(RdDesktopTrace.Result.CANCELLED)
        trace = null
        sessionJob?.cancel()
        sessionJob = null
        statusJob?.cancel()
        statusJob = null
        reachGuardJob?.cancel()
        reachGuardJob = null
        pingJob?.cancel()
        pingJob = null
        cancelFirstFrameWatchdog()
        ackDrainJob?.cancel()
        ackDrainJob = null
        inputFlushJob?.cancel()
        inputFlushJob = null

        val wasLegacy = usingLegacyRpc
        usingLegacyRpc = false
        val closingViewerId = _uiState.value.viewerId
        if (wasLegacy) claim.left(closingViewerId)

        ackScheduler.reset()
        legacyAckCoalescer.reset()
        inputCoalescer.reset()
        lastKeyframeReqAtMs = 0L
        lastVideoSeq = null
        recentFrameTimesMs.clear()
        recentByteSamples.clear()
        recentIdrTimesMs.clear()
        localDroppedFrames = 0
        decoder.reset()

        if (closeRemoteViewer && wasLegacy && closingViewerId != null) {
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                withContext(NonCancellable) {
                    runCatching { host.remoteDesktop.close(closingViewerId) }
                }
            }
        }
        if (ended != null) {
            showClosed(ended)
            return false
        }
        if (resetPhase) {
            _uiState.update { it.copy(viewerId = null) }
        }
        return true
    }

    internal companion object {
        private const val INPUT_COALESCE_INTERVAL_MS: Long = 16L
        private const val PING_INTERVAL_MS: Long = 2_000L
        private const val FIRST_FRAME_TIMEOUT_MS: Long = 15_000L
        private val FIRST_FRAME_WAIT_NOTICES: Set<String> = setOf(
            "display_waiting",
            "display_asleep",
            "no_active_display",
            "screen_locked",
            "screen_saver_view_only",
            "screen_saver_protected",
            "screen_saver_active",
        )

        /**
         * The modifier keys on screen are the computer's own, so the host must not swap Ctrl and
         * Command again. [externalKeyModifiers] does it for an external keyboard only.
         */
        private const val MAP_PRIMARY_MODIFIER: Boolean = false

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
                if (error.dataLaneAttempts?.relay == DataLaneAttempts.Relay.APPROVAL_TIMEOUT ||
                    error.dataLaneAttempts?.relay == DataLaneAttempts.Relay.DECLINED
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
    }
}

private fun RemoteDesktopInputEvent.isRelease(): Boolean = when (this) {
    is RemoteDesktopInputEvent.MouseButton -> action == RemoteDesktopMouseAction.UP
    is RemoteDesktopInputEvent.Key -> action == RemoteDesktopKeyAction.UP
    else -> false
}
