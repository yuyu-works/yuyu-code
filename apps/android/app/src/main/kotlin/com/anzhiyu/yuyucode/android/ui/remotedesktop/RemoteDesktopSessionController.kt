package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Surface
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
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
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAckCoalescer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaFactory
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardShare
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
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
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModeResult
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopOpenEventBuffer
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.UNKNOWN_REMOTE_DESKTOP_NOTICE_MS
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel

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
    codecFactory: VideoCodecFactory = AndroidMediaCodecFactory,
    private val sound: RemoteDesktopSound? = null,
    private val media: RemoteDesktopMediaFactory? = null,
    private val metered: () -> Boolean = { false },
    private val mediaCostChanges: Flow<Unit> = emptyFlow(),
    private var pausedByLifecycle: Boolean = false,
    val place: RemoteDesktopReturn = RemoteDesktopReturn(),
    private val qualityChoice: DesktopQualityChoice? = null,
    private val newTrace: (Boolean) -> RdDesktopTrace? = { null },
) {
    private val postToMain: (() -> Unit) -> Unit = mainExecutor ?: run {
        val handler = Handler(Looper.getMainLooper())
        val runner: (() -> Unit) -> Unit = { block -> handler.post(block) }
        runner
    }
    private val _uiState = MutableStateFlow(RemoteDesktopSessionUiState(quality = qualityChoice?.read()))
    val uiState: StateFlow<RemoteDesktopSessionUiState> = _uiState.asStateFlow()

    private var preferredCodec: RemoteDesktopCodec = RemoteDesktopCodec.H264
    private var generation: Int = 0
    private val resumed = MutableStateFlow(!pausedByLifecycle)
    private var covered: () -> Boolean = { false }
    private val watching get() = !stopped && !pausedByLifecycle && place.sameAccount
    private val canView get() = watching && !covered()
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
    private var displayGeneration = 0
    private var backgroundGeneration = 0
    private val captures = RemoteDesktopCaptureClock(elapsedRealtimeNanos)
    private val held = RemoteDesktopHeldInputs()
    private val claim = RemoteDesktopControlClaim()
    private var nodeDeclined = false
    private var changes: Job? = null
    private val retry: RemoteDesktopReconnect = RemoteDesktopReconnect(
        scope, elapsedRealtimeMs,
        readiness = { resumed.whenResumed { remoteTransport?.readiness() ?: RemoteChannel.DesktopReadiness.READY } },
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
    private var wakeJob: Job? = null
    private var privacyJob: Job? = null
    private var latency = RemoteDesktopLatency()
    private var nextPingId: Int = 1

    private val receipts = RemoteDesktopVideoReceipts(_uiState)
    private val legacyAckCoalescer = RemoteDesktopAckCoalescer()
    private val inputCoalescer = RemoteDesktopInputCoalescer()
    private val clipboard = phoneClipboard?.let { phone ->
        RemoteDesktopClipboardShare(
            phone = phone,
            send = { binarySession?.send(RemoteDesktopViewerToHostControl.Clipboard(it)) },
            input = ::sendInput,
            scope = scope,
            active = ::canShareClipboard,
            progress = { percent -> _uiState.update { it.copy(imageProgress = percent) } },
            say = { notice ->
                onToast(
                    when (notice) {
                        RemoteDesktopClipboardShare.Notice.TOO_LONG -> longClipboardText()
                        RemoteDesktopClipboardShare.Notice.IMAGE_STORED ->
                            YuyuStrings.t("The image is on the other computer’s clipboard.")
                        RemoteDesktopClipboardShare.Notice.IMAGE_FAILED ->
                            YuyuStrings.t("Couldn’t paste the image.")
                        RemoteDesktopClipboardShare.Notice.IMAGE_LARGE ->
                            YuyuStrings.t("This image is too large to transfer.")
                        RemoteDesktopClipboardShare.Notice.NOT_TAKEN ->
                            YuyuStrings.t("The text you copied there is too long for this phone’s clipboard.")
                        RemoteDesktopClipboardShare.Notice.DROPPED ->
                            YuyuStrings.t("Couldn’t copy to this phone")
                    },
                )
            },
        )
    }

    val clipboardAccess = RemoteDesktopClipboardAccess(::releaseHeldInputs, { clipboard?.loseFocus() }) { clipboard?.interrupt() }
    val screenInput = RemoteDesktopInput(scope, { uiState.value.takesClicks }, ::sendScreenInput).apply {
        onDeferredClick = { clipboard?.cancelImagePaste() }
    }

    private val keyframes = DesktopKeyframes(scope, elapsedRealtimeMs, resumed)
    private var pictureGeneration: Long = 0L
    private var lastVideoSeq: UInt? = null
    private val recentFrameTimesMs = ArrayDeque<Long>()
    private val recentByteSamples = ArrayDeque<Pair<Long, Int>>()
    private val recentIdrTimesMs = ArrayDeque<Long>()
    private var localDroppedFrames: Int = 0

    @Volatile private var surfaceEpoch = 0
    val decoder: RemoteDesktopVideoDecoder = createDecoder(decoderExecutor, codecFactory)

    private fun createDecoder(decoderExecutor: DecoderExecutor?, codecFactory: VideoCodecFactory): RemoteDesktopVideoDecoder {
        val onVideoSizeChanged: (Int, Int, Long) -> Unit = { w, h, resetGen ->
            postToMain {
                if (stopped || decoder.currentResetGeneration != resetGen) return@postToMain
                _uiState.update { it.copy(videoWidth = w, videoHeight = h) }
            }
        }
        val onPicture: (DecodedPicture) -> Unit = { picture ->
            val epoch = surfaceEpoch
            postToMain {
                if (stopped || !picture.valid || decoder.currentResetGeneration != picture.generation) return@postToMain
                if (picture.jpeg == null && epoch != surfaceEpoch) return@postToMain
                pictureCame(picture)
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
            val resetGen = decoder.currentResetGeneration
            postToMain {
                if (!stopped && decoder.hasSurface && decoder.currentResetGeneration == resetGen) {
                    requestFreshKeyframe(fromDecoder = true)
                }
            }
        }
        return if (decoderExecutor != null) {
            RemoteDesktopVideoDecoder(
                codecFactory = codecFactory,
                onVideoSizeChanged = onVideoSizeChanged,
                onPicture = onPicture,
                onHardwareDecoderUnavailable = onHardwareDecoderUnavailable,
                onKeyframeNeeded = onKeyframeNeeded,
                executor = decoderExecutor,
            )
        } else {
            RemoteDesktopVideoDecoder(
                codecFactory = codecFactory,
                onVideoSizeChanged = onVideoSizeChanged,
                onPicture = onPicture,
                onHardwareDecoderUnavailable = onHardwareDecoderUnavailable,
                onKeyframeNeeded = onKeyframeNeeded,
            )
        }
    }

    private fun pictureCame(frame: DecodedPicture) {
        if (stopped || _uiState.value.phase !is RemoteDesktopSessionUiState.Phase.Live) return
        if (watching) binarySession?.pictureShown()
        pictureGeneration++
        val before = _uiState.value
        val first = !before.hasCurrentPicture
        if (first) {
            // A new surface alone goes on with the same screen, and its zoom stays.
            if (!before.hasRenderedVideo || before.reconnecting) place.displayed(before)
            nodeChange?.let { change ->
                nodeChange = null
                if (change.target.sameRoute(lastNode) && allowsNodes()) change.save()
            }
            trace?.finish(RdDesktopTrace.Result.PICTURE)
            retry.pictureCame()
            cancelFirstFrameWatchdog()
        }
        val fresh = captures.answers(frame.seq.toUInt(), frame.capturedUs)
        _uiState.update { current ->
            val picture = current.withPicture(frame.jpeg, frame.cursorIncluded, fresh)
            if (frame.width == null && frame.height == null && !picture.reconnecting) picture
            else picture.copy(
                reconnecting = false,
                videoWidth = frame.width ?: picture.videoWidth,
                videoHeight = frame.height ?: picture.videoHeight,
            )
        }
        if (first && _uiState.value.checkingPermission) startFirstFrameWatchdog(generation, immediate = true)
    }

    fun visibilityChanged(blocked: Boolean, hidden: Boolean = blocked, current: () -> Boolean) {
        covered = current
        resumed.value = !blocked
        // A visible but unfocused activity keeps its existing viewer and any open in flight.
        if (blocked && !hidden) return
        setLifecyclePaused(hidden)
        if (generation == 0 && canView) start()
    }

    fun start() {
        if (!canView) return
        if (changes == null && remoteTransport != null) {
            changes = scope.launch {
                launch {
                    remoteTransport.networks.drop(1).collect {
                        if (watching) {
                            binarySession?.networkChanged()
                            retry.networkChanged()
                        }
                    }
                }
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
        surfaceEpoch++
        val shown = _uiState.value.hasCurrentPicture
        _uiState.update { it.withoutSurface() }
        if (stopped || !shown || _uiState.value.hasCurrentPicture) return
        releaseHeldInputs()
        startFirstFrameWatchdog(generation, immediate = false)
    }

    /** Keep the old picture until consent. A preference alone never authorizes a video route. */
    fun selectNode(regions: RelayRegionService, target: RdNodeRef, save: () -> Unit) {
        if (!allowsNodes() || nodePrompt?.job?.isActive == true || nodeChange != null) return
        val state = _uiState.value
        val returning = !state.phase.isActiveOrConnecting() && target.sameRoute(state.previousNode)
        if (!returning) {
            if (state.phase !is RemoteDesktopSessionUiState.Phase.Live || !state.hasCurrentPicture) return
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
                return viewer != null && viewer === binarySession && viewer.canSwitchNode && _uiState.value.hasCurrentPicture &&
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
        if (!canView) return
        retry.stop()
        nodeDeclined = false
        nodeChange = null
        lastRoute = null
        lastNode = null
        openSession(bypassBackoff = bypassBackoff)
    }

    /** Release pending dials, P2P connections and dedicated video slots while the page is covered. */
    fun setLifecyclePaused(paused: Boolean) {
        if (stopped || pausedByLifecycle == paused || (!paused && (covered() || !place.sameAccount))) return
        pausedByLifecycle = paused
        if (paused) clipboard?.interrupt()
        sound?.setActive(!paused)
        if (paused) {
            backgroundGeneration++
            place.follow = false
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
                        if (!canView || vid != _uiState.value.viewerId) return@launch
                        runCatching { host.remoteDesktop.pause(vid, false) }.onFailure { err ->
                            if (err is HostRpcException && err.isOfficialRelayRestricted) {
                                enterRestricted(err)
                            }
                        }
                    }
                    startFirstFrameWatchdog(generation, immediate = true)
                }
            } else {
                val bin = binarySession
                if (currentPhase is RemoteDesktopSessionUiState.Phase.Paused && bin != null && !bin.isClosed) {
                    _uiState.update { it.copy(phase = RemoteDesktopSessionUiState.Phase.Live) }
                    bin.networkChanged()
                    bin.send(RemoteDesktopViewerToHostControl.VideoPause(false))
                    requestFreshKeyframe(force = true)
                    startFirstFrameWatchdog(generation, immediate = false)
                }
            }
        }
    }

    val acceptsPointer: Boolean
        get() = !stopped && !pausedByLifecycle && clipboardAccess.acceptsInput && _uiState.value.canControl &&
            (binarySession?.let { !it.isClosed && it.pendingMode != RemoteDesktopMode.VIEW } ?: usingLegacyRpc)

    /** A pause or handoff may already have released the screen's button. */
    fun sendScreenInput(event: RemoteDesktopInputEvent) {
        if (event.isRelease() && !held.contains(event)) return
        sendInput(event)
    }

    /** Enqueues a pointer, scroll, key, or text event with per-frame coalescing and zero-drop discrete edges. */
    fun sendInput(event: RemoteDesktopInputEvent) {
        if (stopped) return
        val state = _uiState.value
        if (!state.canControl || !clipboardAccess.acceptsInput || binarySession?.pendingMode == RemoteDesktopMode.VIEW) {
            if (event.isRelease() && canSendRelease(state, event)) {
                dispatchSingleInput(event)
            }
            return
        }
        if (!event.isRelease()) place.follow = true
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

    fun wakeDisplay(localTouchLocked: Boolean, movement: RemoteDesktopInputEvent.MouseMove? = null) {
        if (stopped || pausedByLifecycle || !clipboardAccess.acceptsInput || binarySession?.pendingMode == RemoteDesktopMode.VIEW) return
        if (!_uiState.value.canWake(localTouchLocked)) return
        // The line may already belong to the next viewer while the sleep shown here is the last one's.
        if (binarySession?.let { it.viewerId != _uiState.value.viewerId } == true) return
        val again = _uiState.value.wake == DisplayWake.TIMED_OUT
        _uiState.update { it.copy(wake = if (again) DisplayWake.REQUESTED_AGAIN else DisplayWake.REQUESTED) }
        dispatchSingleInput(movement ?: RemoteDesktopInputEvent.Key("ShiftLeft"))
        wakeJob?.cancel()
        wakeJob = scope.launch {
            delay(5_000L)
            _uiState.update {
                if (it.wake.pending) it.copy(wake = DisplayWake.TIMED_OUT) else it
            }
        }
    }

    /** The user pasted. Gives false when the computer is to paste what its own clipboard holds. */
    fun pasteFromPhone(physical: Boolean = false, fallback: () -> Unit = {}): Boolean {
        screenInput.beforePaste()
        return clipboard?.paste(physical, fallback) == true
    }

    val canPasteImages get() = clipboard?.canPasteImages == true

    fun cancelImage() { clipboard?.cancelImage() }

    private fun canShareClipboard(): Boolean {
        val state = _uiState.value
        val session = binarySession ?: return false
        return !stopped && !pausedByLifecycle && !session.isClosed && state.viewerId == session.viewerId &&
            clipboardAccess.allowed && state.sharesClipboard && state.canControl &&
            (state.activeController == null || state.activeController.viewerId == state.viewerId)
    }

    /** Only lost control forgets what both sides have. A pause or a lock here just interrupts. */
    private fun checkClipboard() {
        val state = _uiState.value
        // Until a new viewer is ready, a status can name it before this phone knows it as its own.
        val other = state.activeController?.takeIf { it.viewerId != state.viewerId && binarySession?.viewerId == state.viewerId }
        if (state.mode != RemoteDesktopMode.CONTROL || other != null) {
            clipboard?.forgetCopies()
        } else if (!canShareClipboard()) {
            clipboard?.interrupt()
        }
    }

    private fun longClipboardText(): String =
        YuyuStrings.t("The text you copied is too long to carry over. The limit is a million characters.")

    private val qualityOwnerIsCurrent get() = qualityChoice?.current != false

    fun setQuality(quality: RemoteDesktopQuality) {
        val state = _uiState.value
        if (!canView || !state.canSelectQuality || !qualityOwnerIsCurrent || state.quality == quality) return
        val vid = state.viewerId ?: return
        val bin = binarySession
        if (bin == null && !usingLegacyRpc) return
        if (bin != null && (bin.isClosed || bin.viewerId != vid)) return
        _uiState.update { it.copy(quality = quality) }
        qualityChoice?.save(quality)
        if (bin != null) {
            bin.send(RemoteDesktopViewerToHostControl.SessionSetQuality(quality))
            return
        }
        val gen = generation
        scope.launch {
            if (!canView || !qualityOwnerIsCurrent || generation != gen || _uiState.value.viewerId != vid) return@launch
            // A late host reply must never replace a newer local choice.
            runCatching { host.remoteDesktop.setQuality(vid, quality) }
        }
    }

    private fun updateDisplays(displays: List<RemoteDesktopDisplay>, reported: Int, known: Boolean = true) {
        val before = _uiState.value
        val mediaHost = binarySession?.supportsMedia == true
        if (!known && mediaHost && before.viewerId != null && before.activeDisplayIndex < 0) return
        val playing = before.hasRenderedVideo && !before.reconnecting && before.activeDisplayIndex == reported
        val (activeIndex, correct) = place.resolve(displays, reported, known, playing, mediaHost)
        val lost = RemoteDesktopDisplay.lostIdentity(before.displays, before.activeDisplayIndex, displays) ||
            (activeIndex < 0 && before.activeDisplay != null)
        val unclocked = known && lost && !captures.interrupted()
        if (unclocked && activeIndex == before.activeDisplayIndex && activeIndex >= 0) {
            // An undated packet from the old display can only be isolated by changing viewers.
            beginDisplaySwitch(-1, displays)
            if (!follow(Ending.LOST)) enterClosed("host_disconnected")
            return
        }
        val changed = lost || activeIndex != before.activeDisplayIndex ||
            (activeIndex < 0 && before.displays.isEmpty() != displays.isEmpty()) ||
            (before.activeDisplay == null && before.hasCurrentPicture && displays.any { it.index == activeIndex })
        if (correct || (before.viewerId != null || activeIndex < 0) && changed) {
            beginDisplaySwitch(activeIndex, displays, immediate = true)
        } else {
            _uiState.update { it.copy(displays = displays, activeDisplayIndex = activeIndex) }
        }
        if (correct) requestDisplay(activeIndex, reported)
        // Some hosts only send the restored list, with no display_ready notice.
        if (displays.isNotEmpty() && before.hostWait.display == "no_active_display") {
            takeNotice("display_ready", "")
        }
        // A static screen that woke with the list may only be sent again when asked for.
        if (before.activeDisplayIndex < 0 && activeIndex >= 0 && before.hostWait.display == "display_asleep") {
            requestFreshKeyframe(force = true, recovery = true)
        }
    }

    private fun beginDisplaySwitch(
        displayIndex: Int,
        displays: List<RemoteDesktopDisplay> = _uiState.value.displays,
        immediate: Boolean = false,
    ) {
        if (place.manual == null) place.follow = false
        clipboard?.interrupt()
        releaseHeldInputs()
        displayGeneration++
        lastVideoSeq = null
        decoder.reset()
        val target = displays.firstOrNull { it.index == displayIndex }
        _uiState.update { cur ->
            cur.copy(
                displays = displays,
                activeDisplayIndex = displayIndex,
                wake = if (displayIndex == cur.activeDisplayIndex) cur.wake else DisplayWake.IDLE,
                noticeCode = cur.noticeCode.takeUnless { it == "permission_lost" },
                noticeMessage = cur.noticeMessage.takeUnless { cur.noticeCode == "permission_lost" },
                hasRenderedVideo = false,
                fallbackBitmap = null,
                videoWidth = target?.width?.takeIf { it > 0 } ?: cur.videoWidth,
                videoHeight = target?.height?.takeIf { it > 0 } ?: cur.videoHeight,
            )
        }
        startFirstFrameWatchdog(generation, immediate)
    }

    fun selectDisplay(displayIndex: Int) {
        val state = _uiState.value
        if (!canView || !state.canSelectDisplay || state.displays.none { it.index == displayIndex } ||
            (!usingLegacyRpc && binarySession?.isClosed != false)) return
        val previousDisplayIndex = state.activeDisplayIndex
        if (displayIndex == previousDisplayIndex) return
        place.manual = displayIndex
        beginDisplaySwitch(displayIndex)
        requestDisplay(displayIndex, previousDisplayIndex)
    }

    private fun requestDisplay(displayIndex: Int, previousDisplayIndex: Int) {
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            bin.send(RemoteDesktopViewerToHostControl.SessionSelectDisplay(displayIndex))
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            val gen = generation
            val switchGen = displayGeneration
            scope.launch {
                runCatching { host.remoteDesktop.selectDisplay(vid, displayIndex) }
                    .onSuccess { res ->
                        if (stopped || generation != gen || displayGeneration != switchGen) return@onSuccess
                        val displays = _uiState.value.displays
                        val selected = res.display
                        if (selected != null) {
                            val updated = if (displays.none { it.index == selected.index }) displays + selected
                            else displays.map { if (it.index == selected.index) selected else it }
                            updateDisplays(updated, res.activeDisplayIndex)
                        } else if (res.activeDisplayIndex != _uiState.value.activeDisplayIndex) {
                            beginDisplaySwitch(res.activeDisplayIndex, immediate = true)
                        }
                        _uiState.update { cur ->
                            cur.copy(
                                videoWidth = selected?.width?.takeIf { it > 0 } ?: cur.videoWidth,
                                videoHeight = selected?.height?.takeIf { it > 0 } ?: cur.videoHeight,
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

    fun takeOver() = claimControl(
        RemoteDesktopViewerToHostControl.SessionTakeOver, YuyuStrings.t("Couldn't take over control"),
    ) { host.remoteDesktop.takeOver(it) }

    fun requestControl() = claimControl(
        RemoteDesktopViewerToHostControl.SessionSetMode(RemoteDesktopMode.CONTROL),
        YuyuStrings.t("Couldn't switch to control mode"),
    ) { host.remoteDesktop.setMode(it, RemoteDesktopMode.CONTROL) }

    private fun claimControl(
        message: RemoteDesktopViewerToHostControl,
        failure: String,
        ask: suspend (String) -> RemoteDesktopModeResult,
    ) {
        if (stopped || _uiState.value.takingOver) return
        claim.asked()
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            _uiState.update { it.copy(takingOver = true) }
            bin.send(message)
            scope.launch {
                delay(1_500L)
                _uiState.update { it.copy(takingOver = false) }
            }
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (!usingLegacyRpc) return
        val gen = generation
        _uiState.update { it.copy(takingOver = true) }
        scope.launch {
            val result = runCatching { ask(vid) }
            // The answer is for the viewer that asked. A newer one has its own mode and controller.
            if (stopped || generation != gen || _uiState.value.viewerId != vid) return@launch
            result.onSuccess { res ->
                claim.granted(res.mode, null, false)
                _uiState.update {
                    it.copy(mode = res.mode, activeController = res.activeController, takingOver = false)
                }
            }.onFailure { err ->
                _uiState.update { it.copy(takingOver = false) }
                onToast(err.message ?: failure)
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

    private fun takeNotice(code: String, message: String, afterSeq: Long? = null) {
        val before = _uiState.value
        if (code == "display_asleep" && before.hostWait.display == code) return
        if (code == "permission_lost" && !before.permissionLost) {
            captures.check(lastVideoSeq)
            clipboard?.interrupt()
        }
        if (code == "capture_failed" || code == "permission_lost") releaseHeldInputs()
        val effect = before.noticeEffect(code, message)
        _uiState.update { it.withNotice(code, effect, host.state.value.name, afterSeq) }
        val after = _uiState.value
        if (code == "screen_locked") {
            captures.locked(afterSeq)
            releaseHeldInputs()
            decoder.reset(preserveConfig = afterSeq == null)
            startFirstFrameWatchdog(generation, immediate = true)
        } else if (captures.interrupted(code)) {
            beginDisplaySwitch(before.activeDisplayIndex)
        } else if ((!before.checkingPermission && after.checkingPermission) ||
            before.pictureHasDeadline != after.pictureHasDeadline ||
            before.waitingForLockPicture != after.waitingForLockPicture
        ) {
            startFirstFrameWatchdog(generation, immediate = true)
        }
        if (effect == RemoteDesktopNoticeEffect.KEEP) return
        briefNoticeJob?.cancel()
        if (effect == RemoteDesktopNoticeEffect.SHOW_BRIEFLY) {
            briefNoticeJob = scope.launch {
                delay(UNKNOWN_REMOTE_DESKTOP_NOTICE_MS)
                dismissNotice()
            }
        }
    }

    fun dismissNotice() {
        briefNoticeJob?.cancel()
        _uiState.update { it.copy(noticeCode = null, noticeMessage = null) }
    }

    fun checkOwner(owner: DesktopOwner) {
        if (stopped || owner == place.owner) return
        place.discard()
        closeAndRelease()
        _uiState.value = RemoteDesktopSessionUiState(phase = accountChanged)
    }

    /** Stops the session permanently, closes remote viewer/Data Lane, and releases the MediaCodec decoder. */
    fun closeAndRelease() {
        if (stopped) return
        place.leave()
        stopped = true
        changes?.cancel()
        clearLifecycleAndReconnectState()
        tearDownSession(closeRemoteViewer = true, resetPhase = false)
        decoder.release()
    }

    // ==================== Session Opening & Protocol Loops ====================

    private fun openSession(bypassBackoff: Boolean, automatic: Boolean = false) {
        if (!canView) return
        val gen = ++generation
        val returning = automatic && lastRoute != null
        if (!tearDownSession(closeRemoteViewer = true, resetPhase = false)) return
        if (!automatic) claim.openedByUser()
        val hint = place.open(scope) { host.remoteDesktop.status().displays }
        trace = newTrace(automatic)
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
            cur.withoutViewer().copy(
                phase = initialPhase,
                previousNode = null,
                reconnecting = returning || keepPicture,
                hasRenderedVideo = keepPicture,
                fallbackBitmap = cur.fallbackBitmap.takeIf { keepPicture },
                mediaActive = false,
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
                cursorIncluded = keepPicture && cur.cursorIncluded,
            )
        }

        if (remote == null) {
            // Fixture/demo channel without RemoteChannel -> direct legacy RPC path.
            startLegacyRpcSession(gen = gen, routeKind = RemoteDesktopRouteKind.LOCAL)
            return
        }

        val current = _uiState.value
        val openParams = RemoteDesktopBinaryOpenParams(
            media = media,
            mediaNow = elapsedRealtimeMs,
            metered = metered,
            mediaCostChanges = mediaCostChanges,
            mediaChanged = { active ->
                postToMain {
                    if (!stopped && generation == gen) _uiState.update { it.copy(mediaActive = active) }
                }
            },
            mode = claim.mode,
            replaces = claim.replaces.takeIf { automatic },
            lastNode = lastNode,
            switchTo = nodeChange?.target,
            lastRoute = lastRoute,
            trace = trace,
            takeOver = false,
            quality = current.quality.takeIf { qualityOwnerIsCurrent },
            codec = preferredCodec,
            displayHint = hint::value,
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
            // Control can report a lock or sleep before video opens. If this attempt fails,
            // the next candidate shares the dial but has its own capture sequence and timers.
            var candidate: String? = null
            fun enterViewer(id: String?) {
                if (candidate != null && candidate != id) {
                    if (id != null) clipboard?.reset()
                    resetViewerWait()
                    _uiState.update { it.withoutViewer() }
                }
                candidate = id
            }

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
                                enterViewer(session.viewerId)
                                sound?.attach(session.audioPath)
                                clipboard?.attach(session.clipPath)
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
                                    _uiState.update { cur ->
                                        cur.copy(
                                            phase = RemoteDesktopSessionUiState.Phase.Live,
                                            viewerId = cur.viewerId ?: session.viewerId,
                                            routeKind = liveRoute,
                                            rdNodeName = event.rdNodeName,
                                            isBinaryDataLane = true,
                                        )
                                    }
                                    startFirstFrameWatchdog(gen)
                                }
                            }
                        }
                    }

                    is RemoteDesktopBinaryInbound.Control -> {
                        val source = event.sourceViewerId ?: session.viewerId
                        if (source != session.viewerId) continue
                        enterViewer(source)
                        handleBinaryControl(event.message, gen)
                    }

                    is RemoteDesktopBinaryInbound.Video -> handleBinaryVideo(event, session, gen)
                    RemoteDesktopBinaryInbound.ResetDecoder -> {
                        receipts.reset()
                        decoder.reset()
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
                        enterViewer(null)
                        startLegacyRpcSession(gen = gen, routeKind = event.routeKind, replaces = event.replaces)
                        return@launch
                    }

                    RemoteDesktopBinaryInbound.Asking -> {
                        sound?.attach(null)
                        clipboard?.reset()
                        releaseHeldInputs()
                        decoder.reset()
                        pausePrivacy()
                        nodePrompt?.job?.cancel()
                        pingJob?.cancel()
                        cancelFirstFrameWatchdog()
                        _uiState.update {
                            it.copy(phase = RemoteDesktopSessionUiState.Phase.Reconnecting, reconnecting = true, displays = emptyList())
                        }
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
                            enterFailed(event.error)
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
        place.noteDisplays(status.displays)
        _uiState.update { cur ->
            cur.copy(
                activeController = status.activeController?.takeIf { it.viewerId != cur.viewerId },
                agentOperator = status.agentOperator,
            )
        }
        checkClipboard()
    }

    private fun handleBinaryControl(message: RemoteDesktopHostToViewerControl, gen: Int) {
        if (stopped || generation != gen) return
        when (message) {
            is RemoteDesktopHostToViewerControl.SessionReady -> {
                if (message.viewerId != binarySession?.viewerId) return
                sound?.attach(binarySession?.audioPath)
                privacyJob?.cancel()
                trace?.step(RdDesktopTrace.Stage.READY)
                if (claim.granted(message.mode ?: claim.mode, message.activeController?.viewerId, binarySession?.replacing == true)) {
                    binarySession?.send(RemoteDesktopViewerToHostControl.SessionTakeOver)
                }
                updateDisplays(message.displays, message.activeDisplayIndex, message.displaysKnown)
                if (message.viewerId != binarySession?.viewerId) return
                if (message.width > 0 && message.height > 0) {
                    decoder.updateDimensionsHint(message.width, message.height)
                }
                _uiState.update { cur ->
                    cur.copy(
                        viewerId = message.viewerId,
                        mode = message.mode ?: cur.mode,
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
                clipboard?.attach(binarySession?.clipPath)
                checkClipboard()
            }

            is RemoteDesktopHostToViewerControl.DisplaysChanged -> {
                updateDisplays(message.displays, message.activeDisplayIndex)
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
                    releaseHeldInputs()
                }
                claim.granted(message.mode, null, false)
                _uiState.update { cur ->
                    cur.copy(
                        mode = message.mode,
                        activeController = message.activeController,
                        takingOver = false,
                    )
                }
                checkClipboard()
            }

            is RemoteDesktopHostToViewerControl.PrivacyChanged -> {
                privacyJob?.cancel()
                _uiState.update { it.copy(privacy = it.privacy.changed(message.state, message.removable)) }
            }

            is RemoteDesktopHostToViewerControl.Notice -> {
                clipboard?.notice(message.code)
                takeNotice(message.code, message.message, message.afterSeq)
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
            is RemoteDesktopHostToViewerControl.ClipboardImage -> clipboard?.imageStatus(message)

            is RemoteDesktopHostToViewerControl.Unknown -> Unit
        }
    }

    private fun acceptsCapture(kind: RemoteDesktopFrameKind, seq: UInt, timestampUs: Long): Boolean {
        if (captures.retired(seq)) return false
        if (captures.accepts(kind, timestampUs)) return true
        if (_uiState.value.waitingForPicture) requestFreshKeyframe(recovery = true)
        return false
    }

    private fun handleBinaryVideo(
        video: RemoteDesktopBinaryInbound.Video,
        session: RemoteDesktopBinarySessionHandle,
        gen: Int,
    ) {
        if (stopped || generation != gen) return

        val packet = video.packet ?: return
        val current = video.current
        val recvAtUs = elapsedRealtimeNanos() / 1_000L
        val nowMs = recvAtUs / 1_000L
        val wireBytes = packet.wireByteCount

        if (current == null) receipts.received(session, packet, recvAtUs, decoder.pendingDecodeCount)

        if (current?.invoke() == false ||
            (place.probe != null && packet.kind != RemoteDesktopFrameKind.CONFIG) ||
            !_uiState.value.acceptsFrame(packet.displayIndex) ||
            !acceptsCapture(packet.kind, packet.seq, packet.timestampUs.toLong())
        ) {
            video.processed()
            return
        }

        // Track sequence gaps and rolling local FPS / bitrate / IDR/min telemetry.
        recordLocalPacketMetrics(packet.kind, packet.seq, wireBytes, nowMs)

        if (_uiState.value.hardwareEncoded != packet.hardwareEncoded) {
            _uiState.update { it.copy(hardwareEncoded = packet.hardwareEncoded) }
        }

        val activeViewerId = _uiState.value.viewerId ?: session.viewerId
        // A media key and its config share one reporting interval. Only the picture opens host input.
        val mediaConfig = current != null && packet.kind == RemoteDesktopFrameKind.CONFIG
        decoder.submitFrame(packet.asFrame(activeViewerId), current) { seq, decodeMs, _ ->
            video.processed()
            postToMain {
                if (stopped || generation != gen || current?.invoke() == false) return@postToMain
                val activeBin = binarySession ?: return@postToMain
                receipts.processed(activeBin, seq, decodeMs.takeUnless { mediaConfig }, decoder.pendingDecodeCount)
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
            resumed.whenResumed {
                remote?.connectionState?.first { it == ConnectionState.Online || it is ConnectionState.Failed }
            }
            if (!canView) return@launch
            val openBuffer = RemoteDesktopOpenEventBuffer()
            var resolvedViewerId: String? = null

            fun applyEvent(ev: RemoteDesktopEvent) {
                if (stopped || generation != gen) return
                val currentId = resolvedViewerId ?: run {
                    if (ev is RemoteDesktopEvent.Status) place.noteDisplays(ev.status.displays)
                    return
                }
                when (ev) {
                    is RemoteDesktopEvent.Frame -> {
                        val frame = ev.frame
                        if (frame.viewerId != currentId) return
                        if (!_uiState.value.acceptsFrame(frame.displayIndex) ||
                            !acceptsCapture(frame.kind, frame.seq.toUInt(), frame.timestampUs)
                        ) {
                            if (legacyAckCoalescer.record(frame.seq, null)) {
                                postToMain { scheduleLegacyAckDrain(gen) }
                            }
                            return
                        }
                        val nowMs = elapsedRealtimeMs()
                        recordLocalPacketMetrics(frame.kind, frame.seq.toUInt(), frame.data.size, nowMs)
                        if (_uiState.value.hardwareEncoded != frame.hardwareEncoded) {
                            _uiState.update { it.copy(hardwareEncoded = frame.hardwareEncoded) }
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
                        updateDisplays(ev.displays, ev.activeDisplayIndex)
                    }

                    is RemoteDesktopEvent.ModeChanged -> {
                        if (ev.viewerId != currentId) return
                        if (ev.mode != RemoteDesktopMode.CONTROL) {
                            releaseHeldInputs()
                        }
                        claim.granted(ev.mode, null, false)
                        _uiState.update {
                            it.copy(mode = ev.mode, activeController = ev.activeController, takingOver = false)
                        }
                    }

                    is RemoteDesktopEvent.Notice -> {
                        if (ev.viewerId != currentId) return
                        takeNotice(ev.code, ev.message, ev.afterSeq)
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
                        quality = cur.quality.takeIf { qualityOwnerIsCurrent },
                        codec = preferredCodec,
                        displayIndex = place.hint.value,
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
                updateDisplays(opened.displays, opened.activeDisplayIndex, opened.displaysKnown)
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
                    enterFailed(err)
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

    private fun resetViewerWait() {
        wakeJob?.cancel()
        wakeJob = null
        briefNoticeJob?.cancel()
        briefNoticeJob = null
        cancelFirstFrameWatchdog()
        keyframes.reset()
        captures.reset()
    }

    private fun cancelFirstFrameWatchdog() {
        keyframes.cancel()
        watchdogJob?.cancel()
        watchdogJob = null
    }

    private fun startFirstFrameWatchdog(gen: Int, immediate: Boolean = _uiState.value.waitingForLockPicture) {
        cancelFirstFrameWatchdog()
        if (!awaitingFirstFrame(gen)) return
        watchdogJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            if (immediate) {
                resumed.first { it }
                if (!awaitingFirstFrame(gen)) return@launch
                requestFreshKeyframe(force = true)
            }
            delay(1_500L)
            resumed.first { it }
            if (!awaitingFirstFrame(gen)) return@launch
            requestFreshKeyframe()
            delay(2_500L)
            resumed.first { it }
            if (!awaitingFirstFrame(gen)) return@launch
            requestFreshKeyframe()
            // A locked computer gets the two follow-ups but no terminal first-picture timeout.
            if (!_uiState.value.pictureHasDeadline) return@launch
            delay(FIRST_FRAME_TIMEOUT_MS - 4_000L)
            resumed.first { it }
            if (!awaitingFirstFrame(gen) || !_uiState.value.pictureHasDeadline) return@launch
            // The keyframe requests brought no picture: end with a reason rather than wait on.
            watchdogJob = null
            trace?.finish(RdDesktopTrace.Result.TIMEOUT)
            val denied = _uiState.value.permissionLost
            if (!denied && _uiState.value.activeDisplayIndex >= 0 && follow(Ending.MISSED)) return@launch
            generation++
            clearLifecycleAndReconnectState()
            if (!tearDownSession(closeRemoteViewer = true, resetPhase = false)) return@launch
            _uiState.update {
                it.copy(
                    phase = RemoteDesktopSessionUiState.Phase.Failed(
                        if (denied) RemoteDesktopFailure.PermissionsMissing else RemoteDesktopFailure.FirstFrameTimeout,
                    ),
                    viewerId = null,
                    takingOver = false,
                    rdNodeName = null,
                )
            }
        }
    }

    private fun awaitingFirstFrame(gen: Int): Boolean =
        !stopped && generation == gen && !pausedByLifecycle &&
            _uiState.value.let { it.pictureHasDeadline || it.waitingForLockPicture || it.checkingPermission }

    private fun requestFreshKeyframe(force: Boolean = false, fromDecoder: Boolean = false, recovery: Boolean = false) {
        val state = _uiState.value
        val allowed = if (fromDecoder || recovery) state.canRecoverVideo else state.canRequestPicture
        if (stopped || pausedByLifecycle || !allowed || state.activeDisplayIndex < 0) return
        val wake = recovery || fromDecoder && state.waitingForPicture && state.hostWait.display == "display_asleep"
        val waitForResume = fromDecoder && state.waitingForPicture && !resumed.value
        val retryAt = if (wake) captures.retryAtMs else if (waitForResume) elapsedRealtimeMs() else null
        val decoderReset = decoder.currentResetGeneration
        val screen = displayGeneration
        val viewer = state.viewerId
        val permitted = keyframes.permit(force, retryAt) {
            if (fromDecoder && (!decoder.hasSurface || decoder.currentResetGeneration != decoderReset)) return@permit
            val current = _uiState.value
            if (screen == displayGeneration && viewer == current.viewerId && current.waitingForPicture) {
                requestFreshKeyframe(fromDecoder = fromDecoder, recovery = recovery)
            }
        }
        if (!permitted || !canView) return
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            bin.send(RemoteDesktopViewerToHostControl.VideoRequestKeyframe)
            return
        }
        val vid = state.viewerId ?: return
        if (usingLegacyRpc) {
            val gen = generation
            val display = displayGeneration
            val pictures = pictureGeneration
            val waiting = state.waitingForPicture
            val first = !fromDecoder && waiting
            fun currentViewer() = !stopped && usingLegacyRpc && generation == gen && _uiState.value.viewerId == vid
            fun stillNeeded(): Boolean {
                if (!currentViewer() || pausedByLifecycle || displayGeneration != display) return false
                val current = _uiState.value
                return when {
                    recovery -> current.waitingForPicture && canView
                    first -> decoder.currentResetGeneration == decoderReset && awaitingFirstFrame(gen)
                    fromDecoder && waiting ->
                        decoder.hasSurface && decoder.currentResetGeneration == decoderReset && current.waitingForPicture
                    fromDecoder ->
                        decoder.hasSurface && decoder.currentResetGeneration == decoderReset &&
                            current.hasCurrentPicture && pictureGeneration == pictures
                    else -> current.canRequestPicture
                }
            }
            scope.launch {
                if (!stillNeeded()) return@launch
                val failure = runCatching { host.remoteDesktop.requestKeyframe(vid) }.exceptionOrNull() ?: return@launch
                if (failure is HostRpcException && failure.isOfficialRelayRestricted) {
                    if (currentViewer()) enterRestricted(failure)
                    return@launch
                }
                // A late error from an older host must not pause a new display or a recovered stream.
                if (!stillNeeded()) return@launch
                runCatching {
                    val background = backgroundGeneration
                    host.remoteDesktop.pause(vid, true)
                    // A real background transition owns the resume, even if this reply arrives after it.
                    if (currentViewer() && background == backgroundGeneration) host.remoteDesktop.pause(vid, false)
                }.onFailure { err ->
                    if (currentViewer() && err is HostRpcException && err.isOfficialRelayRestricted) {
                        enterRestricted(err)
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
        return state.mode == RemoteDesktopMode.CONTROL || held.contains(event)
    }

    private fun releaseHeldInputs(keepPasteRepeat: Boolean = false) {
        inputFlushJob?.cancel()
        inputFlushJob = null
        inputCoalescer.reset()
        screenInput.reset(keepPasteRepeat)
        held.releaseButtons(::dispatchSingleInput)
        releasePhysicalKeys()
    }

    fun releasePhysicalKeys() {
        screenInput.physicalKeys.withdraw()
        held.releaseKeys(inputCoalescer.withdrawUnsentKeys(), ::dispatchSingleInput)
    }

    private fun dispatchSingleInput(event: RemoteDesktopInputEvent) {
        val bin = binarySession
        if (bin != null && !bin.isClosed) {
            if (bin.pendingMode == RemoteDesktopMode.VIEW && !event.isRelease()) return
            held.track(event)
            clipboard?.noteInput(event)
            bin.sendInput(inputCoalescer, event)
            return
        }
        val vid = _uiState.value.viewerId ?: return
        if (usingLegacyRpc) {
            held.track(event)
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

    private fun enterFailed(error: Throwable) {
        val failure = if (error is HostRpcException && error.reason in setOf("rd_permissions_missing", "permissions_missing")) {
            RemoteDesktopFailure.PermissionsMissing
        } else {
            error.message?.takeIf { it.isNotBlank() }?.let { RemoteDesktopFailure.Raw(it) }
                ?: RemoteDesktopFailure.StartFailed
        }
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
        sound?.attach(null)
        clipboard?.reset()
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
        place.probe?.cancel()
        statusJob?.cancel()
        statusJob = null
        reachGuardJob?.cancel()
        reachGuardJob = null
        pingJob?.cancel()
        pingJob = null
        resetViewerWait()
        ackDrainJob?.cancel()
        ackDrainJob = null
        inputFlushJob?.cancel()
        inputFlushJob = null

        val wasLegacy = usingLegacyRpc
        usingLegacyRpc = false
        val closingViewerId = _uiState.value.viewerId
        if (wasLegacy) claim.left(closingViewerId)

        receipts.reset()
        legacyAckCoalescer.reset()
        inputCoalescer.reset()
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

        /**
         * The modifier keys on screen are the computer's own, so the host must not swap Ctrl and
         * Command again. [externalKeyModifiers] does it for an external keyboard only.
         */
        private const val MAP_PRIMARY_MODIFIER: Boolean = false

        internal fun isRetryableTransientError(error: HostRpcException) = RemoteDesktopReconnect.isRetryableTransientError(error)
    }
}

private fun RemoteDesktopInputEvent.isRelease(): Boolean = when (this) {
    is RemoteDesktopInputEvent.MouseButton -> action == RemoteDesktopMouseAction.UP
    is RemoteDesktopInputEvent.Key -> action == RemoteDesktopKeyAction.UP
    else -> false
}
