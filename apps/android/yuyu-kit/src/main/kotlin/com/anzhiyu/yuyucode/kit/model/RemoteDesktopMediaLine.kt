package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import java.nio.ByteBuffer
import kotlin.random.Random

fun interface RemoteDesktopMediaFactory {
    suspend fun create(events: RemoteDesktopMediaEvents, ssrc: Long): RemoteDesktopMediaPeer
}

interface RemoteDesktopMediaPeer : AutoCloseable {
    fun answer(sdp: String)
    fun candidate(value: String)
    fun send(packet: ByteArray)
}

interface RemoteDesktopMediaEvents {
    fun offer(sdp: String)
    fun candidate(value: String)
    fun open()
    fun packet(data: ByteArray)
    fun failed()
}

private sealed interface Event {
    data class Offer(val value: String) : Event
    data class Candidate(val value: String) : Event
    data object Open : Event
    data class Packet(val value: ByteArray) : Event
    data class Side(val value: ByteArray) : Event
    data class Signal(val value: MuxStreamEvent?) : Event
}

// The peer is owned by one background coroutine. Native callbacks only queue events.
// Losing a data packet is preferable to holding the ICE callback or filling memory.
internal class MediaLine(
    private val stream: MuxStream,
    private val clock: () -> Long,
    private val opened: () -> Unit,
    private val show: (MediaPicture) -> Unit,
    private val cursor: (ByteArray) -> Unit,
    private val detached: () -> Unit,
) : RemoteDesktopMediaEvents {
    private val queue = Channel<Event>(1024)
    private val outgoing = Channel<JsonObject>(34)
    private val decoder = RemoteDesktopControlDecoder()
    private val pending = mutableListOf<JsonObject>()
    private val ssrc = Random.nextLong(1, 1L shl 32)
    private var sequence = Random.nextInt(32768)
    private var offered = false
    private var answered = false
    private var local = 0
    private var remote = 0
    private var viewer: MediaViewer? = null
    private var peer: RemoteDesktopMediaPeer? = null

    private fun required(event: Event) {
        if (queue.trySend(event).isFailure) failed()
    }
    override fun offer(sdp: String) = required(Event.Offer(sdp))
    override fun candidate(value: String) = required(Event.Candidate(value))
    override fun open() = required(Event.Open)
    override fun failed() { queue.close() }
    override fun packet(data: ByteArray) {
        if (data.size in 13..MEDIA_MTU + 12 && data[0] == 0x80.toByte() && data[1].toInt() == 96)
            queue.trySend(Event.Packet(data))
    }

    fun side(data: ByteArray) { queue.trySend(Event.Side(data)) }

    fun retire() {
        queue.close()
        stream.cancel()
    }

    private fun send(data: ByteArray) {
        if (data.isEmpty() || data.size > MEDIA_MTU) return
        val packet = ByteBuffer.allocate(data.size + 12)
            .put(0x80.toByte()).put(96).putShort((sequence++).toShort())
            .putInt((clock() * 90).toInt()).putInt(ssrc.toInt()).put(data)
        peer?.send(packet.array())
    }

    private fun write(msg: JsonObject) {
        check(outgoing.trySend(msg).isSuccess)
    }

    private fun signal(msg: JsonObject): Boolean {
        when (msg.str("type")) {
            "media.answer" -> {
                check(offered && !answered)
                val sdp = checkNotNull(msg.str("sdp"))
                remote = checkNotNull(mediaSdp(sdp))
                answered = true
                peer?.answer(sdp)
            }
            "media.candidate" -> {
                val value = checkNotNull(msg.str("candidate"))
                check(answered && mediaCandidate(value,msg.str("mid")) && ++remote <= 32)
                peer?.candidate(value)
            }
            "media.back" -> {
                check(msg.str("reason") in setOf("silent","stuck","closed","failed"))
                return false
            }
            else -> error("Unknown media message")
        }
        return true
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun exchange(deadline: Long): String? {
        while (true) {
            currentCoroutineContext().ensureActive()
            if (stream.isClosed) return null
            val now = clock()
            val rx = viewer
            val wait = (rx?.due ?: deadline) - now
            if (wait <= 0) {
                if (rx == null) return "failed"
                rx.tick(now)?.let { return it }
                continue
            }
            val event = select<Event?> {
                stream.events.onReceiveCatching { Event.Signal(it.getOrNull()) }
                queue.onReceiveCatching { it.getOrNull() }
                onTimeout(wait) { null }
            }
            when (event) {
                null -> if (queue.isClosedForReceive) return "failed"
                is Event.Signal -> {
                    val data = event.value as? MuxStreamEvent.Data ?: return null
                    val messages = decoder.push(data.data)
                    stream.consume(data.data.size)
                    for (msg in messages) if (!signal(msg)) return null
                }
                is Event.Offer -> if (!offered) {
                    local += checkNotNull(mediaSdp(event.value))
                    check(local <= 32)
                    offered = true
                    write(jsonObj("type" to "media.offer","sdp" to event.value))
                    pending.forEach(::write)
                    pending.clear()
                }
                is Event.Candidate -> if (rx == null && local < 32 && mediaCandidate(event.value,"v")) {
                    local++
                    val value = jsonObj("type" to "media.candidate","candidate" to event.value,"mid" to "v")
                    if (offered) write(value) else pending.add(value)
                }
                Event.Open -> if (rx == null && answered) {
                    viewer = MediaViewer(clock(),::send,show)
                    opened()
                }
                is Event.Side -> if (rx != null) mediaSide(event.value)?.let(::send)
                is Event.Packet -> if (rx != null) {
                    val p = event.value
                    if (p[12].toInt() == 4) cursor(p.copyOfRange(13,p.size))
                    else rx.receive(p.copyOfRange(12,p.size),clock())
                }
            }
        }
    }

    suspend fun run(factory: RemoteDesktopMediaFactory) = coroutineScope {
        val writer = launch {
            try {
                for (msg in outgoing) stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(msg))
            } catch (_: Exception) {
                failed()
            }
        }
        var back: String? = null
        try {
            val deadline = clock() + 10000
            val ready = withTimeoutOrNull(10000) {
                peer = factory.create(this@MediaLine,ssrc)
                true
            }
            back = if (ready == true) exchange(deadline) else "failed"
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            back = "failed"
        } catch (_: LinkageError) {
            back = "failed"
        } finally {
            queue.cancel()
            outgoing.cancel()
            writer.cancel()
            detached()
            runCatching { peer?.close() }
            peer = null
            try {
                if (back != null && !stream.isClosed) withContext(NonCancellable) {
                    withTimeoutOrNull(1000) {
                        runCatching { stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(
                            jsonObj("type" to "media.back","reason" to back))) }
                    }
                }
            } finally {
                stream.cancel()
            }
        }
    }
}
