@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioPath
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipPath
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.util.ArrayDeque
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

// ==================== Test Doubles ====================

internal class InlineDecoderExecutor : DecoderExecutor {
    private val queue = ArrayDeque<Runnable>()
    private val delayed = ArrayDeque<Pair<Long, Runnable>>()
    private var now = 0L
    private var running = false
    private var quit = false
    var blocked = false
        set(value) {
            field = value
            if (!value) drain()
        }

    override val isCurrentThread: Boolean
        get() = running

    override fun post(task: Runnable): Boolean {
        if (quit) return false
        queue.addLast(task)
        drain()
        return true
    }

    override fun postDelayed(delayMs: Long, task: Runnable): Boolean {
        if (quit) return false
        delayed.addLast((now + delayMs) to task)
        return true
    }

    fun advanceBy(ms: Long) {
        now += ms
        while (delayed.isNotEmpty() && delayed.first.first <= now) post(delayed.removeFirst().second)
    }

    override fun postAtFrontOfQueue(task: Runnable): Boolean {
        if (quit) return false
        queue.addFirst(task)
        drain()
        return true
    }

    override fun removeCallbacks(task: Runnable) {
        queue.remove(task)
    }

    override fun quitSafely() {
        quit = true
        queue.clear()
        delayed.clear()
    }

    private fun drain() {
        if (running || blocked) return
        running = true
        try {
            while (queue.isNotEmpty()) {
                queue.removeFirst().run()
            }
        } finally {
            running = false
        }
    }
}

internal class FakeBinarySession(
    override var viewerId: String,
    val openParams: RemoteDesktopBinaryOpenParams,
) : RemoteDesktopBinarySessionHandle {
    override val audioPath: RemoteDesktopAudioPath? = null
    var shown = 0
    var mediaRefreshes = 0
    override fun pictureShown() { shown++ }
    override fun networkChanged() { mediaRefreshes++ }
    override val clipPath: RemoteDesktopClipPath? = null
    private val eventChannel = Channel<RemoteDesktopBinaryInbound>(Channel.UNLIMITED)
    override val events: ReceiveChannel<RemoteDesktopBinaryInbound> get() = eventChannel

    val sentMessages = CopyOnWriteArrayList<RemoteDesktopViewerToHostControl>()

    @Volatile
    private var closed: Boolean = false
    override val isClosed: Boolean get() = closed
    var deciding = false
    override val canSwitchNode: Boolean get() = !closed && !deciding

    override var pendingMode: RemoteDesktopMode? = null
    override var closeReason: String? = null

    fun emit(event: RemoteDesktopBinaryInbound) {
        if (closed) return
        when (val message = (event as? RemoteDesktopBinaryInbound.Control)?.message) {
            is RemoteDesktopHostToViewerControl.ModeChanged -> pendingMode = message.mode
            is RemoteDesktopHostToViewerControl.SessionClosed -> closeReason = message.reason
            else -> if (event is RemoteDesktopBinaryInbound.Closed) closeReason = event.reason
        }
        eventChannel.trySend(event)
        if (closeReason != null) close()
    }

    override val viewerToReplace: String get() = openParams.replaces ?: viewerId

    override fun send(message: RemoteDesktopViewerToHostControl) {
        if (!closed) {
            sentMessages.add(message)
        }
    }

    override fun close() {
        if (!closed) {
            closed = true
            eventChannel.close()
        }
    }
}

internal class FakeRemoteTransport(
    var blockedRdRelay: Boolean = false,
) : RemoteDesktopRemoteTransport {
    override val connectionState = MutableStateFlow<ConnectionState>(ConnectionState.Online)
    val reachFlow = MutableStateFlow<HostReach?>(null)
    override val reachState: Flow<HostReach?> get() = reachFlow

    override val sessions = MutableStateFlow<Int?>(null)
    override val networks = MutableStateFlow(0L)
    var readiness = RemoteChannel.DesktopReadiness.READY
    override suspend fun readiness() = readiness
    var openSession: ((RemoteDesktopBinaryOpenParams) -> RemoteDesktopBinarySessionHandle)? = null
    val openedSessions = CopyOnWriteArrayList<FakeBinarySession>()
    val closeP2pCount = AtomicInteger(0)
    private val nextSessionIndex = AtomicInteger(1)

    override fun isOnBlockedRdRelay(): Boolean = blockedRdRelay

    override fun closeP2pConnections() {
        closeP2pCount.incrementAndGet()
    }

    override fun openBinarySession(params: RemoteDesktopBinaryOpenParams): RemoteDesktopBinarySessionHandle {
        openSession?.let { return it(params) }
        val idx = nextSessionIndex.getAndIncrement()
        return FakeBinarySession(viewerId = "rd_test_$idx", openParams = params).also {
            openedSessions.add(it)
        }
    }
}

internal class FakeHostChannel : HostChannel {
    private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 64)
    override val events: Flow<HostEvent> = _events

    private val callCounts = ConcurrentHashMap<String, AtomicInteger>()
    private val handlers = ConcurrentHashMap<String, suspend (Int, JsonObject) -> JsonElement?>()
    val pauseCalls = CopyOnWriteArrayList<Pair<String, Boolean>>()

    fun handle(method: String, handler: suspend (Int, JsonObject) -> JsonElement?): FakeHostChannel {
        handlers[method] = handler
        return this
    }

    fun count(method: String): Int = callCounts[method]?.get() ?: 0

    fun emit(payload: JsonObject) {
        _events.tryEmit(HostEvent(name = "event", payload = payload))
    }

    override suspend fun request(method: String, params: JsonObject): JsonElement? {
        val call = callCounts.computeIfAbsent(method) { AtomicInteger(0) }.incrementAndGet()
        if (method == "remoteDesktop.pause") {
            val vid = params["viewerId"]?.toString()?.trim('"') ?: ""
            val paused = params["paused"]?.toString() == "true"
            pauseCalls.add(vid to paused)
            return handlers[method]?.invoke(call, params) ?: buildJsonObject { put("paused", paused) }
        }
        handlers[method]?.let { return it(call, params) }
        return when (method) {
            "sessions.list", "projects.list", "agents.list", "agents.options", "tasks.list", "providers.list" ->
                buildJsonArray {}
            "projects.noProject", "agentProviders.listAll", "sessions.show" -> buildJsonObject {}
            "bots.list" -> buildJsonObject { put("bots", buildJsonArray {}) }
            else -> JsonNull
        }
    }
}

internal class ControllerHarness(
    val host: HostModel,
    val transport: FakeRemoteTransport?,
    val channel: FakeHostChannel,
    val controllerScope: CoroutineScope,
    val controller: RemoteDesktopSessionController,
) {
    fun tearDown() {
        controller.closeAndRelease()
        controllerScope.cancel()
        host.stop()
    }
}

internal fun TestScope.createHarness(
    useBinaryTransport: Boolean = true,
    blockedRdRelay: Boolean = false,
    channel: FakeHostChannel = FakeHostChannel(),
    codecFactory: VideoCodecFactory = VideoCodecFactory { _, config ->
        RemoteDesktopVideoDecoderTest.FakeCodecInstance(config, inputCapacity = 1024)
    },
    phoneClipboard: RemoteDesktopPhoneClipboard? = null,
    onToast: (String) -> Unit = {},
    mainExecutor: (() -> Unit) -> Unit = { it() },
    attachSurface: Boolean = true,
    hostKey: ByteArray = ByteArray(32) { 0x11 },
    decoderExecutor: DecoderExecutor = InlineDecoderExecutor(),
    media: RemoteDesktopMediaFactory? = null,
    metered: () -> Boolean = { false },
    mediaCostChanges: Flow<Unit> = emptyFlow(),
    paused: Boolean = false,
    place: RemoteDesktopReturn = RemoteDesktopReturn(),
    qualityChoice: DesktopQualityChoice? = null,
    muteChoice: DesktopMuteChoice? = null,
    confirm: suspend (String) -> Boolean = { false },
    cursorPicturesFactory: (CoroutineScope, MutableStateFlow<RemoteDesktopSessionUiState>) -> RemoteDesktopCursorPictures =
        { s, u -> RemoteDesktopCursorPictures(s, u) },
): ControllerHarness {
    val dispatcher = StandardTestDispatcher(testScheduler)
    val host = HostModel(
        knownHost = KnownHost(name = "Studio", publicKey = hostKey),
        channel = channel,
        deviceCache = null,
        dispatcher = dispatcher,
    )
    val transport = if (useBinaryTransport) FakeRemoteTransport(blockedRdRelay = blockedRdRelay) else null
    val controllerScope = CoroutineScope(SupervisorJob() + dispatcher)
    val controller = RemoteDesktopSessionController(
        host = host,
        scope = controllerScope,
        onRemoteCursorUpdate = { place.cursor(it, trackpad = true) },
        onToast = onToast,
        pausedByLifecycle = paused,
        place = place,
        qualityChoice = qualityChoice,
        muteChoice = muteChoice,
        confirmRdRelay = confirm,
        remoteTransport = transport,
        mainExecutor = mainExecutor,
        elapsedRealtimeMs = { testScheduler.currentTime },
        elapsedRealtimeNanos = { testScheduler.currentTime * 1_000_000L },
        sound = null,
        media = media,
        metered = metered,
        mediaCostChanges = mediaCostChanges,
        decoderExecutor = decoderExecutor,
        codecFactory = codecFactory,
        phoneClipboard = phoneClipboard,
        cursorPicturesFactory = cursorPicturesFactory,
    )
    if (attachSurface) {
        controller.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
    }
    return ControllerHarness(
        host = host,
        transport = transport,
        channel = channel,
        controllerScope = controllerScope,
        controller = controller,
    )
}

internal fun sampleSessionReady(
    viewerId: String = "rd_ready_1",
    mode: RemoteDesktopMode = RemoteDesktopMode.CONTROL,
    capabilities: List<String> = emptyList(),
) =
    RemoteDesktopHostToViewerControl.SessionReady(
        viewerId = viewerId,
        mode = mode,
        displays = listOf(RemoteDesktopDisplay(id = 1, index = 0, name = "Main", width = 1920, height = 1080, primary = true)),
        activeDisplayIndex = 0,
        codec = RemoteDesktopCodec.H264,
        hardware = true,
        width = 1920,
        height = 1080,
        activeController = null,
        agentOperator = null,
        capabilities = capabilities,
    )

internal fun RemoteDesktopHostToViewerControl.SessionReady.withSideDisplay() =
    copy(displays = displays + displays.single().copy(id = 2, index = 1, primary = false))

internal fun TestScope.bringToLive(
    session: FakeBinarySession,
    routeKind: RemoteDesktopRouteKind,
    viewerId: String = session.viewerId,
    ready: RemoteDesktopHostToViewerControl.SessionReady = sampleSessionReady(viewerId),
) {
    session.emit(RemoteDesktopBinaryInbound.Control(ready))
    session.emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.LIVE, routeKind))
    runCurrent()
}

internal fun TestScope.notify(h: ControllerHarness, code: String, message: String = "", afterSeq: Long? = null) {
    h.transport!!.openedSessions.last().emit(
        RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.Notice(code, message, afterSeq)),
    )
    runCurrent()
}

internal fun legacyOpen(id: String) = buildJsonObject {
    put("viewerId", id)
    put("mode", "control")
    put("displays", buildJsonArray {})
    put("activeDisplayIndex", 0)
    put("codec", "h264")
    put("hardwareEncoder", true)
    put("width", 1920)
    put("height", 1080)
}

internal fun TestScope.legacyPacket(
    channel: FakeHostChannel,
    kind: RemoteDesktopFrameKind,
    seq: Int,
    index: Int,
    included: Boolean? = null,
    capturedUs: Long? = null,
    viewer: String = "rpc",
) {
    val data = when (kind) {
        RemoteDesktopFrameKind.CONFIG -> buildValidAvcC()
        RemoteDesktopFrameKind.DELTA -> buildAvccAccessUnit(64, nalHeader = 0x41)
        else -> buildAvccAccessUnit(64)
    }
    channel.emit(buildJsonObject {
        put("type", "remoteDesktop.frame")
        put("viewerId", viewer)
        put("kind", kind.rawValue)
        put("seq", seq.toUInt().toLong())
        if (capturedUs != null) put("timestampUs", capturedUs)
        put("displayIndex", index)
        if (included != null) put("cursorIncluded", included)
        put("data", Base64.getEncoder().encodeToString(data))
    })
    runCurrent()
}

internal fun displayTable(list: List<RemoteDesktopDisplay>) = buildJsonArray {
    for (screen in list) add(buildJsonObject {
        if (screen.id >= 0) put("id", screen.id)
        put("index", screen.index)
        put("primary", screen.primary)
        put("width", screen.width)
        put("height", screen.height)
    })
}

internal fun TestScope.sendVideoPacket(
    session: FakeBinarySession,
    kind: RemoteDesktopFrameKind,
    seq: UInt,
    display: Int = 0,
    included: Boolean = false,
    capturedUs: Long = testScheduler.currentTime * 1_000 + seq.toLong(),
) {
    val payload = when (kind) {
        RemoteDesktopFrameKind.CONFIG -> buildValidAvcC()
        RemoteDesktopFrameKind.DELTA -> buildAvccAccessUnit(64, nalHeader = 0x41)
        else -> buildAvccAccessUnit(64)
    }
    session.emit(RemoteDesktopBinaryInbound.Video(RemoteDesktopVideoPacket(
        kind = kind, displayIndex = display, cursorIncluded = included, hardwareEncoded = true,
        seq = seq, timestampUs = capturedUs.toULong(), width = 1920, height = 1080, payload = payload,
    )))
    runCurrent()
}

internal fun TestScope.renderVideo(session: FakeBinarySession, display: Int = 0, included: Boolean = false) {
    sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 1u, display, included)
    sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 2u, display, included)
}
