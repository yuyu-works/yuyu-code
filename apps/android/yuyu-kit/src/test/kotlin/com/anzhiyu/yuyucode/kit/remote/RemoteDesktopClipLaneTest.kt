package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.ClipFrame
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioOutput
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardPart
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControlDecoder
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.ByteBuffer

class RemoteDesktopClipLaneTest {
    private val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var control: MuxStream
    private lateinit var video: MuxStream

    private fun exercise(block: suspend CoroutineScope.() -> Unit): Unit = runBlocking {
        val host = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val harness = createInMemoryDataLaneHarness(host) { incoming.trySend(it) }
        try {
            withTimeout(10000) {
                session = RemoteDesktopBinarySession.attach(harness.lane, RemoteDesktopBinaryOpenParams(clipboard = true))
                control = incoming.receive().accept()
                block()
            }
        } finally {
            if (::session.isInitialized) session.close()
            harness.close()
            host.cancel()
        }
    }

    private suspend fun open(readyFirst: Boolean, images: Boolean = true, shared: Boolean = true) {
        val picture = incoming.receive()
        suspend fun ready() {
            val capabilities = listOfNotNull("audio.listen", "clipboard.image".takeIf { images })
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                "type" to "session.ready", "viewerId" to session.viewerId, "mode" to "control",
                "clipboard" to shared, "capabilities" to JsonArray(capabilities.map { JsonPrimitive(it) }),
            )))
            assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
        }
        if (readyFirst) ready()
        assertNull(session.clipPath)
        video = picture.accept()
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.PhaseChanged)
        if (!readyFirst) ready()
    }

    private suspend fun request(): MuxIncomingRequest {
        val request = incoming.receive()
        assertEquals(LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, "rd/clip"), request.target)
        assertEquals(jsonObj("viewerId" to session.viewerId, "v" to 1), request.meta)
        assertEquals(32768, request.initWindow)
        return request
    }

    private suspend fun checkPair() {
        val text = RemoteDesktopViewerToHostControl.Clipboard(RemoteDesktopClipboardPart(1, 0, 1, "hello", true))
        session.send(text)
        val data = control.events.receive() as MuxStreamEvent.Data
        assertEquals(text.toJson(), RemoteDesktopControlDecoder().push(data.data).single())
        val packet = RemoteDesktopVideoPacket(RemoteDesktopFrameKind.KEY, 0, false, true, 1u, 1uL, 16, 16, byteArrayOf(1))
        video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(packet))
        assertEquals(packet, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet)
        assertFalse(session.isClosed)
    }

    @Test
    fun oldHostKeepsTextAndTwoStreams() = exercise {
        open(readyFirst = true, images = false)
        checkPair()
        assertNull(session.clipPath)
        assertTrue(incoming.tryReceive().isFailure)
    }

    @Test
    fun capabilityAloneDoesNotOpenImages() = exercise {
        open(readyFirst = false, shared = false)
        assertNull(session.clipPath)
        assertTrue(incoming.tryReceive().isFailure)
    }

    @Test
    fun rejectionAfterEarlyReadyLeavesTextAndVideo() = exercise {
        open(readyFirst = true)
        val path = checkNotNull(session.clipPath)
        request().reject()
        assertTrue(path.frames.receiveCatching().isClosed)
        checkPair()
    }

    @Test
    fun malformedClipDoesNotEndAudioTextOrVideo() = exercise {
        open(readyFirst = false)
        val path = checkNotNull(session.clipPath)
        val request = request()
        val played = Channel<ShortArray>(Channel.UNLIMITED)
        val listener = launch {
            checkNotNull(session.audioPath).listen(createOutput = {
                object : RemoteDesktopAudioOutput {
                    override fun decode(payload: ByteArray) = ShortArray(1920) { 800 }
                    override fun play(samples: ShortArray) { played.trySend(samples) }
                    override fun reset() = Unit
                    override fun close() = Unit
                }
            })
        }
        val audio = incoming.receive()
        assertEquals("rd/audio", (audio.target as LaneTarget.Plugin).channel)
        val sound = audio.accept()
        val clip = request.accept(32768)
        while (!path.connected) delay(1)
        clip.write(ClipFrame(2, 1).encode().also { it[0] = 9 })
        assertTrue(path.frames.receiveCatching().isClosed)
        while (!clip.isClosed) delay(1)
        val frames = ByteBuffer.allocate(51)
        repeat(3) { frames.put(1).put(0).putShort(1).putInt(it).putLong(0).put(1) }
        sound.write(frames.array())
        assertEquals(800, played.receive()[960].toInt())
        checkPair()
        sound.end()
        listener.join()
    }

    @Test
    fun controlLossRetiresPendingClip() = exercise {
        open(readyFirst = false)
        val path = checkNotNull(session.clipPath)
        val pending = request()
        control.cancel()
        assertTrue(path.frames.receiveCatching().isClosed)
        while (!video.isClosed) delay(1)
        val late = pending.accept()
        while (!late.isClosed) delay(1)
    }
}
