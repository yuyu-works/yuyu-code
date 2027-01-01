package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.LaneTarget
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

enum class RemoteDesktopAudioFailure(val code: String) {
    UNSUPPORTED("audio_unsupported"),
    DENIED("audio_denied"),
    FAILED("audio_failed"),
}

/** Bound to one accepted viewer. Closing sound never participates in deciding the lane's fate. */
class RemoteDesktopAudioPath internal constructor(
    private val lane: ClientDataLane,
    private val viewerId: String,
    private val control: MuxStream,
    @Volatile private var video: MuxStream?,
) {
    private var reader: Job? = null
    private var stream: MuxStream? = null
    @Volatile private var retired = false
    // The audio stream belongs to the viewer. Keep it alive during a video-only swap.
    internal fun bindVideo(stream: MuxStream?) { video = stream }
    internal val live get() = !retired && !lane.isClosed && !control.isClosed && video?.isClosed != true

    internal fun retire() {
        val (job, opened) = synchronized(this) {
            retired = true
            reader to stream
        }
        job?.cancel()
        opened?.cancel()
    }

    // Keep unknown wire codes distinct from a clean end until retry policy has been applied.
    internal suspend fun listen(
        createOutput: suspend () -> RemoteDesktopAudioOutput,
        onOpened: () -> Unit = {},
    ): String? {
        if (!live) return null
        val job = currentCoroutineContext().job
        synchronized(this) {
            if (retired || reader != null) return null
            reader = job
        }
        var opened: MuxStream? = null
        try {
            val audio = lane.openStream(
                LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, RemoteDesktopBinaryConstants.AUDIO_CHANNEL),
                initWindow = 65536, meta = jsonObj("viewerId" to viewerId, "v" to 1),
            )
            opened = audio
            synchronized(this) {
                if (retired) return null
                stream = audio
            }
            job.ensureActive()
            if (audio.isClosed) return audio.finalError?.code
            createOutput().use { output ->
                onOpened()
                return read(audio, RemoteDesktopAudioBuffer(output))
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (failure: HostRpcException) {
            return failure.code
        } catch (_: Exception) {
            return RemoteDesktopAudioFailure.FAILED.code
        } finally {
            opened?.cancel()
            synchronized(this) {
                stream = null
                reader = null
            }
        }
    }

    // One coroutine owns decoding, playout and disposal. When the queue dries up, sleep on
    // the stream indefinitely. A timeout must never discard a concurrently arriving packet.
    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun read(audio: MuxStream, buffer: RemoteDesktopAudioBuffer): String? {
        fun now() = System.nanoTime() / 1_000_000L
        var due: Long? = null
        while (true) {
            currentCoroutineContext().ensureActive()
            val deadline = if (buffer.canPlay) due ?: (now() + RemoteDesktopAudioBuffer.FRAME_MS) else null
            due = deadline
            val event = if (deadline == null) {
                audio.events.receiveCatching().getOrNull() ?: return null
            } else if (deadline <= now()) {
                null
            } else {
                select<MuxStreamEvent?> {
                    onTimeout((deadline - now()).coerceAtLeast(0L)) { null }
                    audio.events.onReceiveCatching { it.getOrNull() ?: MuxStreamEvent.End }
                }
            }
            when (event) {
                null -> {
                    buffer.tick()
                    val next = checkNotNull(deadline) + RemoteDesktopAudioBuffer.FRAME_MS
                    due = if (next <= now()) now() + RemoteDesktopAudioBuffer.FRAME_MS else next
                }
                is MuxStreamEvent.Data -> {
                    buffer.receive(event.data, now())
                    audio.consume(event.data.size)
                }
                MuxStreamEvent.End -> return null
                is MuxStreamEvent.Closed -> return event.error?.code
            }
        }
    }
}

interface RemoteDesktopAudioFocus {
    enum class State { GRANTED, WAITING, LOST }
    fun request(change: (State) -> Unit): State
    fun release()
}

/** Called on the viewer's UI scope. The saved choice survives temporary interruptions and handoffs. */
class RemoteDesktopSound(
    private val scope: CoroutineScope,
    initiallyEnabled: Boolean,
    private val save: (Boolean) -> Unit,
    createOutput: (suspend () -> RemoteDesktopAudioOutput)? = null,
    private val focus: RemoteDesktopAudioFocus,
    private val onFailure: (RemoteDesktopAudioFailure) -> Unit,
    private val onState: (visible: Boolean, selected: Boolean) -> Unit = { _, _ -> },
) {
    private var createOutput = createOutput
    private var path: RemoteDesktopAudioPath? = null
    private var wanted = initiallyEnabled
    private var ended = false
    private var active = true
    private var locked = false
    private var speaking = false
    private var focusState: RemoteDesktopAudioFocus.State? = null
    private var requestId = 0
    private var listener: Job? = null
    private val playback = Mutex()
    private val _listening = MutableStateFlow(false)
    val listening: StateFlow<Boolean> = _listening.asStateFlow()
    val visible get() = path != null && createOutput != null
    val selected get() = visible && wanted && !ended

    fun decoderAvailable(factory: suspend () -> RemoteDesktopAudioOutput) {
        createOutput = factory
        update()
    }

    fun attach(next: RemoteDesktopAudioPath?) {
        if (path === next) return
        stop()
        path = next
        ended = false
        update()
    }

    fun toggle() {
        if (visible) choose(!selected)
    }

    fun headphonesRemoved() {
        if (wanted) choose(false)
    }

    private fun choose(enabled: Boolean) {
        wanted = enabled
        ended = false
        save(enabled)
        update()
    }

    fun setActive(value: Boolean) {
        active = value
        update()
    }

    fun setLocked(value: Boolean) {
        locked = value
        update()
    }

    fun setSpeaking(value: Boolean) {
        speaking = value
        update()
    }

    /** Wait for AudioTrack to flush and release before opening the microphone. */
    suspend fun awaitQuiet() = playback.withLock { Unit }

    private fun stop() {
        listener?.cancel()
        listener = null
        _listening.value = false
        if (focusState != null) {
            requestId++
            focusState = null
            focus.release()
        }
    }

    private fun update() {
        onState(visible, selected)
        if (!selected || !active || locked || speaking) return stop()
        if (focusState == null) {
            val id = ++requestId
            focusState = try {
                focus.request { state ->
                    if (id == requestId) {
                        focusState = state
                        update()
                    }
                }
            } catch (_: RuntimeException) {
                RemoteDesktopAudioFocus.State.LOST
            }
        }
        when (focusState) {
            RemoteDesktopAudioFocus.State.GRANTED -> if (listener == null) start()
            RemoteDesktopAudioFocus.State.WAITING -> {
                listener?.cancel()
                listener = null
                _listening.value = false
            }
            else -> {
                ended = true
                stop()
                onState(visible, selected)
            }
        }
    }

    private fun start() {
        val current = path ?: return
        val output = createOutput ?: return
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val self = currentCoroutineContext().job
            for (attempt in 0..1) {
                if (attempt == 1) delay(1000)
                val error = try {
                    withContext(Dispatchers.IO) {
                        playback.withLock {
                            currentCoroutineContext().ensureActive()
                            current.listen(output) {
                                scope.launch {
                                    if (listener === self && current === path && current.live) {
                                        _listening.value = true
                                    }
                                }
                            }
                        }
                    }
                } finally {
                    if (listener === self || listener == null) _listening.value = false
                }
                if (current !== path || !current.live) return@launch
                if (error == RemoteDesktopAudioFailure.FAILED.code && attempt == 0) continue
                listener = null
                if (error == null) {
                    // A clean end can precede a handoff. Keep the choice for the next viewer.
                    ended = true
                    update()
                } else {
                    choose(false)
                    onFailure(RemoteDesktopAudioFailure.entries.find { it.code == error } ?: RemoteDesktopAudioFailure.FAILED)
                }
                return@launch
            }
        }
        listener = job
        job.start()
    }
}

/** One activity's microphones and its visible desktop players, all registered on the UI thread. */
class RemoteDesktopVoicePlayback {
    private class Player(val pause: (Boolean) -> Unit, val quiet: suspend () -> Unit)
    private val players = mutableSetOf<Player>()
    private val stopping = mutableSetOf<Player>()
    private var microphones = 0

    fun register(pause: (Boolean) -> Unit, quiet: suspend () -> Unit): () -> Unit {
        val player = Player(pause, quiet)
        players += player
        if (microphones > 0) {
            stopping += player
            pause(true)
        }
        // A disposed player may still be flushing when a sheet starts listening.
        return { players.remove(player) }
    }

    fun setSpeaking(value: Boolean) {
        if (value) {
            if (++microphones != 1) return
            stopping.addAll(players)
        } else {
            if (microphones == 0 || --microphones != 0) return
            stopping.clear()
        }
        for (player in players) player.pause(value)
    }

    suspend fun awaitQuiet() {
        for (player in stopping.toList()) player.quiet()
    }
}
