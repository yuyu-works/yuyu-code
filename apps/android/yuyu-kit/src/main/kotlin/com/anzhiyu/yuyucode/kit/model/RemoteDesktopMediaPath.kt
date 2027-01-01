package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl as Control
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl as Message
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.DataLaneRouteKind
import com.anzhiyu.yuyucode.kit.remote.LaneTarget
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

private val supported = setOf(DataLaneRouteKind.DIRECT, DataLaneRouteKind.LAN_DIRECT, DataLaneRouteKind.P2P)
private val retryDelays = longArrayOf(30000, 60000, 120000, 300000)

internal val ClientDataLane.supportsDesktopMedia get() = "remote-desktop-media" in welcomeFeatures

internal fun mediaOffered(lane: ClientDataLane, params: RemoteDesktopBinaryOpenParams) =
    params.media != null && lane.routeKind in supported && lane.supportsDesktopMedia

internal fun mediaBudget(quality: RemoteDesktopQuality?, metered: Boolean) =
    metered && (quality == null || quality == RemoteDesktopQuality.AUTO)

// The binary session's lock orders the two sources, cursor states and reliable writes.
// No network, decoder or native call runs while that lock is held.
internal class RemoteDesktopMediaPath(
    private val lock: Any,
    private val lane: ClientDataLane,
    private val control: MuxStream,
    private val viewerId: String,
    private val params: RemoteDesktopBinaryOpenParams,
    private val write: (Control) -> Unit,
    private val received: (Int) -> Unit,
    private val recheckBudget: () -> Unit,
    private val emit: (RemoteDesktopBinaryInbound) -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val clock = params.mediaNow
    private var quality = params.quality
    var capped = false
    fun budget() = mediaBudget(quality, runCatching { params.metered() }.getOrDefault(true))
    private var cycle: Job? = null
    private var epoch = 0
    private var line: MediaLine? = null
    private var ping = 0
    private var pong: CompletableDeferred<Long>? = null
    private var switched: Long? = null
    private var lastAck: Long? = null
    private var paused = false
    private var seen = false
    private var shown = false
    private var ready = false
    private var mode: RemoteDesktopMode? = null
    private var controller: String? = null
    private var screen: Int? = null
    private var screens = emptyList<RemoteDesktopDisplay>()
    private var present = false
    var displayWait: CompletableDeferred<Unit>? = null
        private set
    var videoRevision = 0
        private set
    private var installedRevision = 0
    val retiredVideo get() = installedRevision != videoRevision
    private var recovery: CompletableDeferred<Unit>? = null
    private val frames = RemoteDesktopMediaFrames(lock, emit)
    private var repeats: Job? = null
    private val display = MediaDisplay { emit(RemoteDesktopBinaryInbound.Video(it)) }
    private val cursor = MediaCursor()
    private val copies = MediaInputs { line?.side(it) }
    private val live get() = scope.isActive && !control.isClosed && !lane.isClosed

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            params.mediaCostChanges.collect {
                synchronized(lock) { if (live && !paused) recheckBudget() }
            }
        }
    }

    fun installedVideo() {
        if (displayWait == null) installedRevision = videoRevision
        display.replaceVideo()
    }

    fun video(packet: RemoteDesktopVideoPacket) {
        if (!live) return
        if (!retiredVideo && (!present || packet.displayIndex == screen)) {
            if (display.video(packet)) {
                if (!paused) seen = true
                return
            }
            if (packet.kind == RemoteDesktopFrameKind.CONFIG) return // Held for its key.
        }
        // Mux credit covers bytes. The encoder also needs frame receipts,
        // even when this viewer cannot present the old display.
        if (switched == null) {
            write(Control.VideoAck(packet.seq.toInt(), clock() * 1000L, packet.wireByteCount))
        }
    }

    fun pictureShown() {
        if (!seen || paused) return
        shown = true
        recovery?.complete(Unit)
        recovery = null
        start()
    }

    private fun updateScreen(displays: List<RemoteDesktopDisplay>, index: Int) {
        val available = RemoteDesktopDisplay.listed(displays, index)
        val changed = if (screen == null) !available else screen != index || present != available ||
            RemoteDesktopDisplay.lostIdentity(screens, screen, displays)
        if (changed) {
            reset()
            display.restart()
        }
        if (!available && displayWait == null) {
            videoRevision++
            displayWait = CompletableDeferred()
        } else if (available) {
            displayWait?.complete(Unit)
            displayWait = null
        }
        present = available
        screen = index
        screens = displays
    }

    fun receive(json: JsonObject, message: Message): Boolean {
        when (message) {
            is Message.SessionReady -> if (message.viewerId == viewerId) {
                val capable = json.str("codec") == "h264" && "video.rate" in message.capabilities
                if (message.displaysKnown) updateScreen(message.displays, message.activeDisplayIndex)
                if (ready && (!capable || mode != message.mode ||
                        controller != message.activeController?.viewerId)) reset()
                controller = message.activeController?.viewerId
                ready = capable
                mode = message.mode
                start()
            }
            is Message.DisplaysChanged -> updateScreen(message.displays, message.activeDisplayIndex)
            is Message.ModeChanged -> if (message.viewerId == viewerId &&
                (mode != message.mode || controller != message.activeController?.viewerId)) {
                controller = message.activeController?.viewerId
                mode = message.mode
                reset()
            }
            is Message.SessionPong -> if (message.id < 0) {
                if (message.id == ping) pong?.complete(clock())
                return false
            }
            is Message.CursorState -> return cursor.reliable(json)
            else -> if (json.str("type") == "cursor.image") json.str("id")?.let(cursor::image)
        }
        return true
    }

    fun take(message: Control): Control? {
        when (message) {
            is Control.VideoPause -> if (paused != message.paused) {
                paused = message.paused
                reset()
            }
            is Control.SessionSelectDisplay -> {
                if (displayWait != null && RemoteDesktopDisplay.listed(screens, message.displayIndex)) {
                    updateScreen(screens, message.displayIndex)
                } else {
                    reset()
                    display.restart()
                    screen = message.displayIndex
                }
            }
            is Control.SessionSetQuality -> {
                quality = message.quality
                reset()
            }
            is Control.VideoAck -> if (switched != null) {
                val now = clock()
                if (message.decodeMs?.let { it.isFinite() && it >= 0 } != true ||
                    lastAck?.let { now - it < 500 } == true) return null
                lastAck = now
                return message.copy(bytes = null, recvAtUs = null)
            }
            else -> Unit
        }
        return message
    }

    fun prepare(message: JsonObject) = copies.prepare(message)

    fun written(message: JsonObject) {
        copies.written(message, clock())
        if (message.str("type") == "input" && copies.due != Long.MAX_VALUE) {
            repeats?.cancel()
            repeats = scope.launch {
                while (isActive) {
                    val due = synchronized(lock) { copies.due }
                    if (due == Long.MAX_VALUE) break
                    delay(maxOf(1L, due-clock()))
                    synchronized(lock) { if (isActive) copies.repeat(clock()) }
                }
            }
        }
    }

    private fun detach() {
        line = null
        repeats?.cancel()
        copies.open(false)
        if (switched != null) params.mediaChanged(false)
        switched = null
        lastAck = null
        display.back()
    }

    fun reset() {
        epoch++
        frames.discard()
        cycle?.cancel()
        cycle = null
        pong = null
        recovery = null
        seen = false
        shown = false
        val old = line
        detach()
        old?.retire()
    }

    fun close() {
        reset()
        scope.cancel()
    }

    private fun start() {
        if (!live || cycle != null || !ready || !shown || paused) return
        val generation = epoch
        cycle = scope.launch {
            var best = Long.MAX_VALUE
            repeat(3) { i ->
                if (i > 0) delay(200)
                val reply = CompletableDeferred<Long>()
                val before = synchronized(lock) {
                    if (!live || generation != epoch) return@launch
                    pong = reply
                    val start = clock()
                    write(Control.SessionPing(--ping, 0L))
                    start
                }
                withTimeoutOrNull(2000) { reply.await() }?.let { best = minOf(best, it-before) }
            }
            if (best < 25) return@launch
            var short = 0
            var failures = 0
            while (isActive) {
                val ran = attempt(generation)
                if (ran >= 60000) {
                    short = 0
                    failures = 0
                } else short++
                val wait = if (ran >= 10000 && short < 3) 3000L else retryDelays[minOf(failures++, 3)]
                params.mediaRetryDelay(wait)
                synchronized(lock) { recovery }?.await()
                // A policy change during backoff can precede its notification. Replacing
                // the video stream cancels this cycle before it can reopen media.
                synchronized(lock) {
                    if (!live || generation != epoch) return@launch
                    recheckBudget()
                }
            }
        }
    }

    private suspend fun attempt(generation: Int): Long {
        var stream: MuxStream? = null
        var duration = 0L
        try {
            val opened = lane.openStream(
                LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID,"rd/media"),
                initWindow = 262144, meta = jsonObj("viewerId" to viewerId), timeoutMs = 10000,
            )
            stream = opened
            currentCoroutineContext().ensureActive()
            lateinit var current: MediaLine
            fun valid() = live && generation == epoch && line === current && !opened.isClosed
            fun finish() {
                if (line !== current) return
                duration = switched?.let { clock() - it } ?: 0
                detach()
            }
            current = MediaLine(opened, clock,
                opened = { synchronized(lock) { if (valid()) copies.open(true) } },
                show = { picture ->
                    synchronized(lock) {
                        if (valid() && !retiredVideo && (!present || picture.frame.displayIndex == screen)) {
                            display.media(picture) { accepted ->
                                if (!frames.offer(accepted)) {
                                    // Retire only this attempt. The outer loop owns the retry budget.
                                    finish()
                                    current.retire()
                                    frames.discard()
                                    seen = false
                                    shown = false
                                    recovery = CompletableDeferred()
                                    display.restart()
                                    emit(RemoteDesktopBinaryInbound.ResetDecoder)
                                    write(Control.VideoRequestKeyframe)
                                } else {
                                    received(accepted.frame.wireByteCount)
                                    if (switched == null) {
                                        switched = clock()
                                        params.mediaChanged(true)
                                    }
                                }
                            }
                        }
                    }
                },
                cursor = { bytes ->
                    synchronized(lock) {
                        if (valid()) cursor.copy(bytes)?.let { Message.fromJson(it) }?.let {
                            emit(RemoteDesktopBinaryInbound.Control(it, viewerId))
                        }
                    }
                },
                detached = { synchronized(lock) { finish() } },
            )
            synchronized(lock) {
                if (!live || generation != epoch) return 0
                line = current
            }
            current.run(checkNotNull(params.media))
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            // The video and control streams stay open across optional media failures.
        } finally {
            stream?.cancel()
        }
        return duration
    }
}
