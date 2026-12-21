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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAckCoalescer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAgentOperator
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCursorState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputCoalescer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopOpenEventBuffer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopReceiveAckScheduler
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSessionStats
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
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
    val hasRenderedVideo: Boolean = false,
    val fallbackBitmap: Bitmap? = null,
    val activeController: RemoteDesktopControllerInfo? = null,
    val agentOperator: RemoteDesktopAgentOperator? = null,
    val noticeCode: String? = null,
    val noticeRawMessage: String? = null,
    val cursorShape: String = "arrow",
    val cursorVisible: Boolean = true,
    val cursorIncluded: Boolean = true,
    val localCursorPreferred: Boolean = true,
    val routeKind: RemoteDesktopRouteKind? = null,
    val rdNodeName: String? = null,
    val isBinaryDataLane: Boolean = false,
    val hardwareEncoded: Boolean = false,
    val e2eRttMs: Double? = null,
    val decodeMs: Double? = null,
    val localFps: Double? = null,
    val localBitrateBps: Double? = null,
    val localIdrPerMin: Int = 0,
    val localDroppedFrames: Int = 0,
    val sessionStats: RemoteDesktopSessionStats? = null,
    val takingOver: Boolean = false,
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object ConnectingP2p : Phase
        data object ReconnectingP2p : Phase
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
    }

    val noticeMessage: String?
        get() = noticeCode?.let { localizedNoticeMessage(it, noticeRawMessage.orEmpty()) }
            ?: noticeRawMessage?.takeIf { it.isNotBlank() }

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

    fun shouldRenderLocalCursor(touchMode: RemoteDesktopTouchMode): Boolean =
        hasRenderedVideo &&
            phase is Phase.Live &&
            (touchMode == RemoteDesktopTouchMode.TRACKPAD || !cursorIncluded)
}

internal interface RemoteDesktopBinaryPort {
    val viewerId: String
    val routeKind: RemoteDesktopRouteKind?
    val isClosed: Boolean
    val events: ReceiveChannel<RemoteDesktopBinaryInbound>
    fun send(message: RemoteDesktopViewerToHostControl)
    fun close()
}

private class LiveRemoteDesktopBinaryPort(
    private val delegate: RemoteDesktopBinarySession,
) : RemoteDesktopBinaryPort {
    override val viewerId: String get() = delegate.viewerId
    override val routeKind: RemoteDesktopRouteKind? get() = delegate.routeKind
    override val isClosed: Boolean get() = delegate.isClosed
    override val events: ReceiveChannel<RemoteDesktopBinaryInbound> get() = delegate.events
    override fun send(message: RemoteDesktopViewerToHostControl) = delegate.send(message)
    override fun close() = delegate.close()
}

/**
 * Owns the Remote Desktop binary Data Lane (`rd/control` + `rd/video`), non-official-only legacy
 * RPC fallback, immediate monotonic receive-ack backpressure, frame-coalesced fire-and-forget
 * input, E2E RTT pinging, P2P auto-reconnection, lifecycle pause/resume, and MediaCodec decoder.
 */
internal class RemoteDesktopSessionController(
    private val host: HostModel,
    private val scope: CoroutineScope,
    private val onRemoteCursorUpdate: (RemoteDesktopCursorState) -> Unit,
    private val onToast: (String) -> Unit,
    private val confirmRdRelay: suspend (String) -> Boolean,
    private val postMain: ((() -> Unit) -> Unit)? = null,
    private val elapsedRealtimeMs: () -> Long = { SystemClock.elapsedRealtime() },
    private val openBinarySession: (RemoteChannel, RemoteDesktopBinaryOpenParams) -> RemoteDesktopBinaryPort = { remote, params ->
        LiveRemoteDesktopBinaryPort(RemoteDesktopBinarySession.open(via = remote, params = params))
    },
) {
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
    private val _uiState = MutableStateFlow(RemoteDesktopSessionUiState())
    val uiState: StateFlow<RemoteDesktopSessionUiState> = _uiState.asStateFlow()

    private fun onMain(block: () -> Unit) {
        val override = postMain
        if (override != null) override(block) else mainHandler.post(block)
    }

    private var preferredCodec: RemoteDesktopCodec = RemoteDesktopCodec.H264
    private var generation: Int = 0
    private var pausedByLifecycle: Boolean = false
    private var reopenOnResume: Boolean = false
    private var stopped: Boolean = false

    private var binarySession: RemoteDesktopBinaryPort? = null
    private var usingLegacyRpc: Boolean = false
    private var sessionJob: Job? = null
    private var reachGuardJob: Job? = null
    private var pingJob: Job? = null
    private var watchdogJob: Job? = null
    private var ackDrainJob: Job? = null
    private var inputFlushJob: Job? = null
    private var p2pReconnectJob: Job? = null
    private var p2pReconnectAttempt: Int = 0
    private var nextPingId: Int = 1

    private val ackScheduler = RemoteDesktopReceiveAckScheduler()
    private val legacyAckCoalescer = RemoteDesktopAckCoalescer()
    private val inputCoalescer = RemoteDesktopInputCoalescer()

    private var lastKeyframeReqAtMs: Long = 0L
    private var lastVideoSeq: UInt? = null
    private val recentFrameTimesMs = ArrayDeque<Long>()
    private val recentByteSamples = ArrayDeque<Pair<Long, Int>>()
    private val recentIdrTimesMs = ArrayDeque<Long>()
    private var localDroppedFrames: Int = 0

    private val decoderDelegate = lazy {
        RemoteDesktopVideoDecoder(
            onVideoSizeChanged = { w, h ->
                onMain {
                    if (stopped) return@onMain
                    _uiState.update { it.copy(videoWidth = w, videoHeight = h) }
                }
            },
            onHardwareFrameRendered = {
                onMain {
                    if (stopped) return@onMain
                    _uiState.update { cur ->
                        if (cur.hasRenderedVideo && cur.fallbackBitmap == null) {
                            cur
                        } else {
                            cur.copy(hasRenderedVideo = true, fallbackBitmap = null)
                        }
                    }
                }
            },
            onJpegFrameDecoded = { bitmap, w, h ->
                onMain {
                    if (stopped) return@onMain
                    _uiState.update {
                        it.copy(
                            videoWidth = w,
                            videoHeight = h,
                            fallbackBitmap = bitmap,
                            hasRenderedVideo = true,
                        )
                    }
                }
            },
            onHardwareDecoderUnavailable = {
                onMain {
                    if (stopped) return@onMain
                    if (preferredCodec == RemoteDesktopCodec.H264 && _uiState.value.viewerId != null) {
                        preferredCodec = RemoteDesktopCodec.JPEG
                        _uiState.update { it.copy(usingJpegFallback = true) }
                        reconnect(bypassBackoff = true)
                    }
                }
            },
            onKeyframeNeeded = {
                onMain {
                    if (!stopped) requestFreshKeyframe()
                }
            },
        )
    }
    val decoder: RemoteDesktopVideoDecoder by decoderDelegate

    fun start() {
        if (stopped) return
        if (sessionJob == null && binarySession == null && !usingLegacyRpc) {
            openSession(bypassBackoff = false)
        }
    }

    fun attachSurface(surface: Surface, width: Int, height: Int) {
        decoder.attachSurface(surface, width, height)
    }

    fun detachSurfaceBlocking() {
        decoder.detachSurfaceBlocking()
    }

    fun reconnect(bypassBackoff: Boolean = true) {
        if (stopped) return
        p2pReconnectAttempt = 0
        openSession(bypassBackoff = bypassBackoff)
    }

    /** Lifecycle transition (`ON_STOP` / `ON_START`). Release pending dials, P2P connections and dedicated video slots when leaving. */
    fun setLifecyclePaused(paused: Boolean) {
        if (stopped || pausedByLifecycle == paused) return
        pausedByLifecycle = paused
        if (paused) {
            val state = _uiState.value
            val route = state.routeKind
            reopenOnResume = p2pReconnectJob?.isActive == true ||
                (binarySession != null && (state.phase !is RemoteDesktopSessionUiState.Phase.Live ||
                    route == RemoteDesktopRouteKind.P2P || route == RemoteDesktopRouteKind.RD_RELAY))
            p2pReconnectJob?.cancel()
            p2pReconnectJob = null
            if (usingLegacyRpc) {
                val vid = _uiState.value.viewerId
                if (vid != null) {
                    scope.launch { runCatching { host.remoteDesktop.pause(vid, true) } }
                }
            } else {
                binarySession?.send(RemoteDesktopViewerToHostControl.VideoPause(true))
                if (reopenOnResume) {
                    generation++
                    tearDownSession(closeRemoteViewer = false, resetPhase = false)
                    if (route == RemoteDesktopRouteKind.P2P) host.remote?.closeP2pConnections()
                    _uiState.update {
                        it.copy(phase = RemoteDesktopSessionUiState.Phase.Paused, viewerId = null, routeKind = null, rdNodeName = null)
                    }
                }
            }
            if (_uiState.value.phase is RemoteDesktopSessionUiState.Phase.Live) {
                _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Paused) }
            }
        } else {
            val shouldReconnect = reopenOnResume ||
                (_uiState.value.phase is RemoteDesktopSessionUiState.Phase.Paused && binarySession == null && !usingLegacyRpc)
            reopenOnResume = false
            if (shouldReconnect) {
                reconnect(bypassBackoff = true)
            } else if (usingLegacyRpc) {
                val vid = _uiState.value.viewerId
                if (vid != null) {
                    _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Live) }
                    if (!_uiState.value.hasRenderedVideo) startFirstFrameWatchdog(generation)
                    scope.launch {
                        runCatching { host.remoteDesktop.pause(vid, false) }.onFailure { err ->
                            if (err is HostRpcException && err.isOfficialRelayRestricted) {
                                enterRestricted(err)
                            }
                        }
                    }
                }
            } else {
                val bin = binarySession
                if (bin != null && !bin.isClosed) {
                    _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Live) }
                    bin.send(RemoteDesktopViewerToHostControl.VideoPause(false))
                    requestFreshKeyframe(force = true)
                    // A pause stops the first-frame watchdog, so a picture still missing gets it again.
                    if (!_uiState.value.hasRenderedVideo) startFirstFrameWatchdog(generation)
                } else if (_uiState.value.phase is RemoteDesktopSessionUiState.Phase.Paused) {
                    reconnect(bypassBackoff = true)
                }
            }
        }
    }

    /** Enqueues a pointer, scroll, key, or text event with per-frame coalescing and zero-drop discrete edges. */
    fun sendInput(event: RemoteDesktopInputEvent) {
        if (stopped) return
        val state = _uiState.value
        if (state.viewerId == null || state.phase !is RemoteDesktopSessionUiState.Phase.Live || state.mode != RemoteDesktopMode.CONTROL) {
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

    fun selectDisplay(displayIndex: Int) {
        if (stopped) return
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            _uiState.update { it.copy(activeDisplayIndex = displayIndex) }
            bin.send(RemoteDesktopViewerToHostControl.SessionSelectDisplay(displayIndex))
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            scope.launch {
                runCatching { host.remoteDesktop.selectDisplay(vid, displayIndex) }
                    .onSuccess { res ->
                        _uiState.update { cur ->
                            cur.copy(
                                activeDisplayIndex = res.activeDisplayIndex,
                                videoWidth = res.display?.width?.takeIf { it > 0 } ?: cur.videoWidth,
                                videoHeight = res.display?.height?.takeIf { it > 0 } ?: cur.videoHeight,
                            )
                        }
                    }
                    .onFailure { err ->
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

    fun dismissNotice() {
        _uiState.update { it.copy(noticeCode = null, noticeRawMessage = null) }
    }

    /** Stops the session permanently, closes remote viewer/Data Lane, and releases the MediaCodec decoder. */
    fun closeAndRelease() {
        if (stopped) return
        stopped = true
        tearDownSession(closeRemoteViewer = true, resetPhase = false)
        if (decoderDelegate.isInitialized()) decoder.release()
    }

    // ==================== Session Opening & Protocol Loops ====================

    private fun openSession(bypassBackoff: Boolean) {
        val gen = ++generation
        tearDownSession(closeRemoteViewer = true, resetPhase = false)

        val remote = host.remote
        val initialPhase = if (remote?.isOnBlockedRdRelay() == true) {
            RemoteDesktopSessionUiState.Phase.ConnectingP2p
        } else {
            RemoteDesktopSessionUiState.Phase.Connecting
        }

        _uiState.update { cur ->
            cur.copy(
                phase = initialPhase,
                viewerId = null,
                hasRenderedVideo = false,
                fallbackBitmap = null,
                noticeCode = null,
                noticeRawMessage = null,
                routeKind = null,
                rdNodeName = null,
                isBinaryDataLane = false,
                e2eRttMs = null,
                decodeMs = null,
                localFps = null,
                localBitrateBps = null,
                localIdrPerMin = 0,
                localDroppedFrames = 0,
                sessionStats = null,
                takingOver = false,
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
            mode = RemoteDesktopMode.CONTROL,
            takeOver = false,
            quality = current.quality,
            codec = preferredCodec,
            displayIndex = current.activeDisplayIndex.takeIf { current.displays.isNotEmpty() },
            mapPrimaryModifier = true,
            localCursor = current.localCursorPreferred,
            bypassP2pBackoff = bypassBackoff,
            languageTag = RelayDisplay.activeRegionLanguageTag(),
            confirmRdRelay = { name ->
                withContext(Dispatchers.Main.immediate) {
                    !stopped && !pausedByLifecycle && generation == gen && confirmRdRelay(name)
                }
            },
        )

        val session = openBinarySession(remote, openParams)
        binarySession = session
        usingLegacyRpc = false

        sessionJob = scope.launch {
            for (event in session.events) {
                if (stopped || generation != gen) return@launch
                when (event) {
                    is RemoteDesktopBinaryInbound.PhaseChanged -> {
                        val nextPhase = when (event.phase) {
                            RemoteDesktopBinaryInbound.Phase.CONNECTING ->
                                RemoteDesktopSessionUiState.Phase.Connecting
                            RemoteDesktopBinaryInbound.Phase.P2P ->
                                if (p2pReconnectAttempt > 0) {
                                    RemoteDesktopSessionUiState.Phase.ReconnectingP2p
                                } else {
                                    RemoteDesktopSessionUiState.Phase.ConnectingP2p
                                }
                            RemoteDesktopBinaryInbound.Phase.LIVE -> {
                                p2pReconnectAttempt = 0
                                startPingLoop(gen, session)
                                startFirstFrameWatchdog(gen)
                                RemoteDesktopSessionUiState.Phase.Live
                            }
                        }
                        _uiState.update { cur ->
                            cur.copy(
                                phase = nextPhase,
                                viewerId = if (event.phase == RemoteDesktopBinaryInbound.Phase.LIVE) {
                                    cur.viewerId ?: session.viewerId
                                } else {
                                    cur.viewerId
                                },
                                routeKind = event.routeKind ?: cur.routeKind,
                                rdNodeName = event.rdNodeName,
                                isBinaryDataLane = true,
                            )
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
                        if (binarySession === session) binarySession = null
                        session.close()
                        startLegacyRpcSession(gen = gen, routeKind = event.routeKind)
                        return@launch
                    }

                    is RemoteDesktopBinaryInbound.Error -> {
                        if (binarySession === session) binarySession = null
                        session.close()
                        if (event.error.isOfficialRelayRestricted) {
                            enterRestricted(event.error, openedRoute = session.routeKind)
                        } else {
                            cancelFirstFrameWatchdog()
                            _uiState.update {
                                it.copy(
                                    phase = RemoteDesktopSessionUiState.Phase.Failed(
                                        event.error.message.takeIf { msg -> msg.isNotBlank() }
                                            ?.let { msg -> RemoteDesktopFailure.Raw(msg) }
                                            ?: RemoteDesktopFailure.StartFailed,
                                    ),
                                    viewerId = null,
                                )
                            }
                        }
                        return@launch
                    }

                    is RemoteDesktopBinaryInbound.Closed -> {
                        if (binarySession === session) binarySession = null
                        session.close()
                        cancelFirstFrameWatchdog()
                        if (pausedByLifecycle) return@launch
                        if (event.transportDropped && event.routeKind == RemoteDesktopRouteKind.P2P) {
                            scheduleP2pAutoReconnect(gen)
                            return@launch
                        }
                        _uiState.update {
                            it.copy(
                                phase = RemoteDesktopSessionUiState.Phase.Closed(event.reason ?: "host_disconnected"),
                                viewerId = null,
                            )
                        }
                        return@launch
                    }
                }
            }
        }
    }

    private fun handleBinaryControl(message: RemoteDesktopHostToViewerControl, gen: Int) {
        if (stopped || generation != gen) return
        when (message) {
            is RemoteDesktopHostToViewerControl.SessionReady -> {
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
                    )
                }
            }

            is RemoteDesktopHostToViewerControl.DisplaysChanged -> {
                _uiState.update { cur ->
                    cur.copy(
                        displays = message.displays,
                        activeDisplayIndex = message.activeDisplayIndex,
                    )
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
                _uiState.update { cur ->
                    cur.copy(
                        mode = message.mode,
                        activeController = message.activeController,
                        takingOver = false,
                    )
                }
            }

            is RemoteDesktopHostToViewerControl.Notice -> {
                _uiState.update { cur ->
                    cur.copy(
                        noticeCode = message.code,
                        noticeRawMessage = message.message,
                    )
                }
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
                cancelFirstFrameWatchdog()
                binarySession?.close()
                binarySession = null
                _uiState.update { cur ->
                    cur.copy(
                        phase = RemoteDesktopSessionUiState.Phase.Closed(message.reason),
                        viewerId = null,
                    )
                }
            }

            is RemoteDesktopHostToViewerControl.SessionPong -> {
                val nowMs = elapsedRealtimeMs()
                val sampleMs = (nowMs - message.sentAtMs).coerceAtLeast(0L).toDouble()
                _uiState.update { cur ->
                    val prev = cur.e2eRttMs
                    val smoothed = if (prev == null) sampleMs else prev * 0.7 + sampleMs * 0.3
                    cur.copy(e2eRttMs = smoothed)
                }
            }

            is RemoteDesktopHostToViewerControl.Unknown -> Unit
        }
    }

    private fun handleBinaryVideo(
        packet: RemoteDesktopVideoPacket,
        session: RemoteDesktopBinaryPort,
        gen: Int,
    ) {
        if (stopped || generation != gen) return

        val recvAtUs = SystemClock.elapsedRealtimeNanos() / 1_000L
        val nowMs = recvAtUs / 1_000L
        val wireBytes = packet.wireByteCount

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

        val activeViewerId = _uiState.value.viewerId ?: session.viewerId
        decoder.submitFrame(packet.asFrame(activeViewerId)) { seq, decodeMs, _ ->
            onMain {
                if (stopped || generation != gen) return@onMain
                val activeBin = binarySession ?: return@onMain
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

    private fun startLegacyRpcSession(gen: Int, routeKind: RemoteDesktopRouteKind) {
        val remote = host.remote
        if (remote?.isOnBlockedRdRelay() == true) {
            enterRestricted(
                ClientDataLane.officialRelayRestrictedError(),
            )
            return
        }

        usingLegacyRpc = true
        _uiState.update {
            it.copy(
                phase = RemoteDesktopSessionUiState.Phase.Connecting,
                routeKind = routeKind,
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
            val openBuffer = RemoteDesktopOpenEventBuffer()
            var resolvedViewerId: String? = null

            fun applyEvent(ev: RemoteDesktopEvent) {
                if (stopped || generation != gen) return
                val currentId = resolvedViewerId ?: return
                when (ev) {
                    is RemoteDesktopEvent.Frame -> {
                        val frame = ev.frame
                        if (frame.viewerId != currentId) return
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
                                onMain {
                                    if (stopped || generation != gen) return@onMain
                                    _uiState.update { cur ->
                                        val prev = cur.decodeMs
                                        val smoothed = if (prev == null) decodeMs else prev * 0.75 + decodeMs * 0.25
                                        cur.copy(decodeMs = smoothed)
                                    }
                                }
                            }
                            if (legacyAckCoalescer.record(seq, decodeMs)) {
                                onMain { scheduleLegacyAckDrain(gen) }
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
                        _uiState.update {
                            it.copy(displays = ev.displays, activeDisplayIndex = ev.activeDisplayIndex)
                        }
                    }

                    is RemoteDesktopEvent.ModeChanged -> {
                        if (ev.viewerId != currentId) return
                        _uiState.update {
                            it.copy(mode = ev.mode, activeController = ev.activeController, takingOver = false)
                        }
                    }

                    is RemoteDesktopEvent.Notice -> {
                        if (ev.viewerId != currentId) return
                        _uiState.update {
                            it.copy(
                                noticeCode = ev.code,
                                noticeRawMessage = ev.message,
                            )
                        }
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
                        _uiState.update {
                            it.copy(
                                phase = RemoteDesktopSessionUiState.Phase.Closed(ev.reason),
                                viewerId = null,
                            )
                        }
                    }

                    is RemoteDesktopEvent.Status -> {
                        _uiState.update { it.copy(agentOperator = ev.status.agentOperator) }
                    }
                }
            }

            val eventJob = launch(start = CoroutineStart.UNDISPATCHED) {
                host.remoteDesktop.events.collect { ev ->
                    openBuffer.push(ev, ::applyEvent)
                }
            }

            val cur = _uiState.value
            val result = runCatching {
                host.remoteDesktop.open(
                    mode = RemoteDesktopMode.CONTROL,
                    takeOver = false,
                    quality = cur.quality,
                    codec = preferredCodec,
                    displayIndex = cur.activeDisplayIndex.takeIf { cur.displays.isNotEmpty() },
                    mapPrimaryModifier = true,
                    localCursor = cur.localCursorPreferred,
                )
            }

            result.onSuccess { opened ->
                if (stopped || generation != gen) {
                    eventJob.cancel()
                    withContext(NonCancellable) { runCatching { host.remoteDesktop.close(opened.viewerId) } }
                    return@onSuccess
                }
                resolvedViewerId = opened.viewerId
                if (opened.width > 0 && opened.height > 0) {
                    decoder.updateDimensionsHint(opened.width, opened.height)
                }
                _uiState.update { state ->
                    state.copy(
                        phase = RemoteDesktopSessionUiState.Phase.Live,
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
                    )
                }
                startFirstFrameWatchdog(gen)
                openBuffer.resolve(opened.viewerId, ::applyEvent)
                eventJob.join()
            }.onFailure { err ->
                openBuffer.clear()
                resolvedViewerId = null
                eventJob.cancel()
                if (stopped || generation != gen) return@onFailure
                if (err is HostRpcException && err.isOfficialRelayRestricted) {
                    enterRestricted(err)
                } else {
                    _uiState.update {
                        it.copy(
                            phase = RemoteDesktopSessionUiState.Phase.Failed(
                                err.message?.takeIf { msg -> msg.isNotBlank() }
                                    ?.let { msg -> RemoteDesktopFailure.Raw(msg) }
                                    ?: RemoteDesktopFailure.StartFailed,
                            ),
                            viewerId = null,
                        )
                    }
                }
            }
        }
    }

    private fun scheduleP2pAutoReconnect(gen: Int) {
        if (stopped || generation != gen || pausedByLifecycle) return
        cancelFirstFrameWatchdog()
        if (p2pReconnectAttempt >= P2P_RECONNECT_DELAYS_MS.size) {
            enterRestricted(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.CLOSED),
            )
            return
        }
        val delayMs = P2P_RECONNECT_DELAYS_MS[p2pReconnectAttempt]
        p2pReconnectAttempt += 1
        _uiState.update {
            it.copy(
                phase = RemoteDesktopSessionUiState.Phase.ReconnectingP2p,
                viewerId = null,
            )
        }
        p2pReconnectJob?.cancel()
        p2pReconnectJob = scope.launch {
            delay(delayMs)
            if (stopped || generation != gen || pausedByLifecycle) return@launch
            openSession(bypassBackoff = true)
        }
    }

    private fun startPingLoop(gen: Int, session: RemoteDesktopBinaryPort) {
        pingJob?.cancel()
        pingJob = scope.launch {
            while (!stopped && generation == gen && !session.isClosed) {
                if (!pausedByLifecycle) {
                    val id = nextPingId++
                    val sentAtMs = elapsedRealtimeMs()
                    session.send(RemoteDesktopViewerToHostControl.SessionPing(id = id, sentAtMs = sentAtMs))
                }
                delay(PING_INTERVAL_MS)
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
            generation++
            tearDownSession(closeRemoteViewer = true, resetPhase = false)
            _uiState.update {
                it.copy(
                    phase = RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout),
                    viewerId = null,
                )
            }
        }
    }

    private fun awaitingFirstFrame(gen: Int): Boolean =
        !stopped &&
            generation == gen &&
            !pausedByLifecycle &&
            _uiState.value.phase is RemoteDesktopSessionUiState.Phase.Live &&
            !_uiState.value.hasRenderedVideo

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

    private fun dispatchSingleInput(event: RemoteDesktopInputEvent) {
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            bin.send(RemoteDesktopViewerToHostControl.Input(event))
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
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

    private fun enterRestricted(err: HostRpcException, openedRoute: RemoteDesktopRouteKind? = null) {
        tearDownSession(closeRemoteViewer = false, resetPhase = false)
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

    private fun tearDownSession(closeRemoteViewer: Boolean, resetPhase: Boolean) {
        sessionJob?.cancel()
        sessionJob = null
        reachGuardJob?.cancel()
        reachGuardJob = null
        pingJob?.cancel()
        pingJob = null
        cancelFirstFrameWatchdog()
        ackDrainJob?.cancel()
        ackDrainJob = null
        inputFlushJob?.cancel()
        inputFlushJob = null
        p2pReconnectJob?.cancel()
        p2pReconnectJob = null

        val activeBin = binarySession
        binarySession = null
        activeBin?.close()

        val wasLegacy = usingLegacyRpc
        usingLegacyRpc = false
        val closingViewerId = _uiState.value.viewerId

        ackScheduler.reset()
        legacyAckCoalescer.reset()
        inputCoalescer.reset()
        lastKeyframeReqAtMs = 0L
        lastVideoSeq = null
        recentFrameTimesMs.clear()
        recentByteSamples.clear()
        recentIdrTimesMs.clear()
        localDroppedFrames = 0
        if (decoderDelegate.isInitialized()) decoder.reset()

        if (closeRemoteViewer && wasLegacy && closingViewerId != null) {
            scope.launch {
                withContext(NonCancellable) {
                    runCatching { host.remoteDesktop.close(closingViewerId) }
                }
            }
        }
        if (resetPhase) {
            _uiState.update { it.copy(viewerId = null) }
        }
    }

    private companion object {
        private const val INPUT_COALESCE_INTERVAL_MS: Long = 16L
        private const val PING_INTERVAL_MS: Long = 2_000L
        private const val FIRST_FRAME_TIMEOUT_MS: Long = 15_000L
        private val P2P_RECONNECT_DELAYS_MS = longArrayOf(1_500L, 3_000L, 6_000L)
    }
}
