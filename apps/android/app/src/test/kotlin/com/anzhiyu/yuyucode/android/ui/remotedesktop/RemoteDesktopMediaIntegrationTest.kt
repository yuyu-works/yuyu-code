@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.core.*
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.remote.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.*
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong

// Drive the real controller and binary session independently of the ICE peer,
// the UI event collector and the decoder executor.
class RemoteDesktopMediaIntegrationTest {
    private val ui = TestScope()
    private val decoder = InlineDecoderExecutor()
    private val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
    private val time = AtomicLong(100)
    private val closed = CompletableDeferred<Unit>()
    private val trackOpen = CompletableDeferred<Unit>()
    private lateinit var events: RemoteDesktopMediaEvents
    private lateinit var control: MuxStream
    private lateinit var video: MuxStream
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var controller: RemoteDesktopSessionController
    private var expensive = true
    private var opened = 0
    private var sequence = 0
    private var frame = 0
    private var serial = 0
    private val rendered = AtomicLong()
    private val reports = AtomicLong()
    private val state get() = controller.uiState.value
    private val sdp = "v=0\r\no=- 1 1 IN IP4 192.0.2.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n"
    private val factory = RemoteDesktopMediaFactory { callbacks, _ ->
        events = callbacks
        callbacks.offer(sdp)
        object : RemoteDesktopMediaPeer {
            override fun answer(sdp: String) = callbacks.open()
            override fun candidate(value: String) = Unit
            override fun send(packet: ByteArray) {
                if (packet[12].toInt() == 2) reports.incrementAndGet()
                trackOpen.complete(Unit)
            }
            override fun close() { closed.complete(Unit) }
        }
    }

    private suspend fun pump(until: () -> Boolean) {
        do {
            ui.runCurrent()
            if (until()) return
            delay(2)
        } while (true)
    }

    private suspend fun read(stream: MuxStream): JsonObject {
        val packet = stream.events.receive() as MuxStreamEvent.Data
        stream.consume(packet.data.size)
        return RemoteDesktopControlDecoder().push(packet.data).single()
    }

    private suspend fun take(type: String): JsonObject {
        while (true) {
            val message = read(control)
            if (message.str("type") == type) return message
            assertTrue(message.str("type") in listOf("video.ack", "video.requestKeyframe", "session.ping"), message.toString())
        }
    }

    private suspend fun displays(type: String = "session.ready", id: Int? = 1) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to type, "viewerId" to session.viewerId, "codec" to "h264", "mode" to "control",
            "capabilities" to JsonArray(listOf(JsonPrimitive("video.rate"))), "activeDisplayIndex" to 0,
            "displays" to JsonArray(listOfNotNull(id?.let {
                jsonObj("id" to it, "index" to 0, "width" to 1920, "height" to 1080)
            })),
        )))
    }

    private fun wire(kind: RemoteDesktopFrameKind, size: Int = 64): ByteArray {
        val payload = when (kind) {
            RemoteDesktopFrameKind.CONFIG -> buildValidAvcC()
            RemoteDesktopFrameKind.DELTA -> buildAvccAccessUnit(size, nalHeader = 0x41)
            else -> buildAvccAccessUnit(64)
        }
        sequence++
        return RemoteDesktopBinaryCodec.encodeVideoPacket(RemoteDesktopVideoPacket(
            kind, 0, false, true, sequence.toUInt(), sequence.toULong(), 1920, 1080, payload,
        ))
    }

    private suspend fun reliable() {
        video.write(wire(RemoteDesktopFrameKind.CONFIG) + wire(RemoteDesktopFrameKind.KEY))
    }

    private fun media(key: Boolean, size: Int = 64) {
        val data = if (key) wire(RemoteDesktopFrameKind.CONFIG) + wire(RemoteDesktopFrameKind.KEY)
            else wire(RemoteDesktopFrameKind.DELTA, size)
        val shards = (data.size + 1059) / 1060
        val blocks = (shards + 47) / 48
        val bytes = (data.size + shards - 1) / shards
        frame++
        for (block in 0 until blocks) {
            val start = shards * block / blocks
            val count = shards * (block + 1) / blocks - start
            repeat(count) { index ->
                val packet = ByteBuffer.allocate(52 + bytes)
                packet.put(0x80.toByte()).put(96).position(12)
                packet.put(1).put(if (key) 1.toByte() else 0.toByte()).put(block.toByte()).put(blocks.toByte())
                packet.put(count.toByte()).put(0).put(index.toByte()).put(0)
                packet.putInt(++serial).putInt(frame).putInt(data.size)
                packet.putDouble(10.0).putDouble(15.0).putShort(25).putShort(1)
                val at = bytes * (start + index)
                packet.put(data, at, minOf(bytes, data.size - at))
                events.packet(packet.array())
            }
        }
    }

    private suspend fun probe(ms: Int) {
        repeat(3) {
            var ping: JsonObject
            do { ping = take("session.ping") } while (ping.int("id")!! >= 0)
            time.addAndGet(ms.toLong())
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                "type" to "session.pong", "id" to ping.int("id")!!,
            )))
        }
    }

    private fun live(ms: Int = 25, test: suspend () -> Unit): Unit = runBlocking {
        val owner = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val path = createInMemoryDataLaneHarness(owner, media = true) { incoming.trySend(it) }
        val h = ui.createHarness(
            media = factory, metered = { expensive }, decoderExecutor = decoder,
            codecFactory = VideoCodecFactory { _, config ->
                RemoteDesktopVideoDecoderTest.FakeCodecInstance(
                    config, inputCapacity = 1024, onReleaseOutputHook = { rendered.incrementAndGet() },
                )
            },
        )
        controller = h.controller
        requireNotNull(h.transport).openReal = { params ->
            opened++
            session = RemoteDesktopBinarySession.attach(path.lane, params.copy(mediaNow = time::get))
            RealRemoteDesktopBinarySessionHandle(session)
        }
        try {
            withTimeout(12000) {
                controller.start()
                ui.runCurrent()
                val first = incoming.receive()
                assertEquals("rd/control", (first.target as LaneTarget.Plugin).channel)
                control = first.accept()
                val second = incoming.receive()
                assertEquals(4_000_000, second.meta.int("maxBitrateBps"))
                displays()
                pump { state.viewerId == session.viewerId }
                video = second.accept()
                pump { state.phase is RemoteDesktopSessionUiState.Phase.Live }
                reliable()
                pump { state.canControl }
                probe(ms)
                if (ms >= 25) {
                    val request = incoming.receive()
                    assertEquals("rd/media", (request.target as LaneTarget.Plugin).channel)
                    val line = request.accept()
                    assertEquals("media.offer", read(line).str("type"))
                    line.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "media.answer", "sdp" to sdp)))
                    trackOpen.await()
                    media(key = true)
                    pump { state.mediaActive && rendered.get() == 2L }
                } else assertNull(withTimeoutOrNull(100) { incoming.receive() })
                test()
            }
        } finally {
            decoder.blocked = false
            h.tearDown()
            path.close()
            owner.cancel()
            ui.cancel()
        }
    }

    private fun changeQuality(ms: Int) = live(ms) {
        val viewer = state.viewerId
        controller.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN))
        assertEquals("down", take("input").obj("event").str("action"))
        for (quality in listOf(RemoteDesktopQuality.CRISP, RemoteDesktopQuality.AUTO)) {
            controller.setQuality(quality)
            assertEquals(quality.rawValue, take("session.setQuality").str("quality"))
            val next = incoming.receive()
            assertEquals("rd/video", (next.target as LaneTarget.Plugin).channel)
            assertEquals(viewer, next.meta.str("viewerId"))
            assertEquals(4_000_000.takeIf { quality == RemoteDesktopQuality.AUTO }, next.meta.int("maxBitrateBps"))
            val old = video
            if (quality == RemoteDesktopQuality.CRISP) old.cancel()
            ui.runCurrent()
            assertTrue(state.canControl)
            assertFalse(control.isClosed)
            controller.sendInput(RemoteDesktopInputEvent.Key("KeyB", RemoteDesktopKeyAction.PRESS))
            assertEquals("KeyB", take("input").obj("event").str("code"))
            val before = rendered.get()
            video = next.accept()
            reliable()
            pump { old.isClosed && rendered.get() > before }
            ui.runCurrent()
            assertEquals(viewer, state.viewerId)
            assertTrue(state.canControl)
        }
        controller.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP))
        assertEquals("up", take("input").obj("event").str("action"))
        assertEquals(1, opened)
        assertFalse(control.isClosed)
    }

    private suspend fun cursor(shape: String) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "cursor.state", "x" to 0.25, "y" to 0.5, "shape" to shape, "visible" to true,
        )))
    }

    private suspend fun advance(ms: Long) {
        val before = reports.get()
        time.addAndGet(ms)
        while (!closed.isCompleted && reports.get() == before) delay(2)
    }

    private fun overload(blockUi: Boolean, size: Int, limit: Int) = live {
        val shown = rendered.get()
        decoder.blocked = !blockUi
        repeat(limit) { i ->
            media(key = false, size = size)
            if (!blockUi) pump { controller.decoder.pendingDecodeCount == i + 1 }
            if (i == 2) cursor("crosshair")
            advance(700)
            assertFalse(closed.isCompleted)
        }
        media(key = false, size = size)
        closed.await()
        pump { state.cursorShape == "crosshair" && controller.decoder.pendingDecodeCount == 0 }
        assertFalse(state.mediaActive)
        assertTrue(state.canControl)
        controller.sendInput(RemoteDesktopInputEvent.Key("KeyC"))
        assertEquals("KeyC", take("input").obj("event").str("code"))
        decoder.blocked = false
        assertEquals(shown, rendered.get())
        video.write(wire(RemoteDesktopFrameKind.DELTA) + wire(RemoteDesktopFrameKind.KEY))
        reliable()
        pump { rendered.get() > shown }
        assertEquals(shown + 1, rendered.get())
        assertFalse(control.isClosed)
    }

    @Test fun stalledUiDropsStaleFramesButKeepsControls() = overload(true, 64, 12)
    @Test fun stalledDecoderLimitsFramesThroughConsumption() = overload(false, 64, 12)
    @Test fun stalledDecoderHitsByteLimitBeforeFrameLimit() = overload(false, 1_000_000, 8)

    @Test fun stillPictureWithKeepalivesDoesNotFallBack() = live {
        repeat(8) {
            val ping = ByteBuffer.allocate(17)
            ping.put(0x80.toByte()).put(96).position(12)
            ping.put(3).putInt(frame)
            events.packet(ping.array())
            advance(900)
        }
        ui.runCurrent()
        assertTrue(state.mediaActive)
        assertFalse(closed.isCompleted)
        assertEquals(2L, rendered.get())
    }

    private fun switchDisplay(type: String, replacement: Int?) = live {
        displays(type, 1)
        cursor("ibeam")
        pump { state.cursorShape == "ibeam" }
        assertFalse(closed.isCompleted)
        assertTrue(state.canControl)
        val before = rendered.get()
        decoder.blocked = true
        media(key = false)
        pump { controller.decoder.pendingDecodeCount == 1 }
        displays(type, replacement)
        closed.await()
        pump { !state.canControl }
        val old = events
        media(key = true)
        decoder.blocked = false
        if (replacement == null) {
            reliable()
            cursor("arrow")
            pump { state.cursorShape == "arrow" }
            assertFalse(state.canControl)
            displays("displays.changed", 2)
        }
        pump { state.activeDisplay?.id == 2 }
        assertFalse(state.canControl)
        assertEquals(before, rendered.get())
        video.write(wire(RemoteDesktopFrameKind.KEY))
        reliable()
        pump { state.canControl }
        assertEquals(before + 1, rendered.get())
        probe(25)
        assertEquals("rd/media", (incoming.receive().target as LaneTarget.Plugin).channel)
        old.failed()
        assertTrue(state.canControl)
    }

    @Test fun changedDisplayIdRetiresOldTrackBeforeInput() = switchDisplay("displays.changed", 2)
    @Test fun repeatedReadyWithNewIdRetiresOldTrackBeforeInput() = switchDisplay("session.ready", 2)
    @Test fun unpluggedDisplayStopsOldTrackUntilReliablePicture() = switchDisplay("displays.changed", null)
    @Test fun emptyReadyStopsOldTrackUntilReliablePicture() = switchDisplay("session.ready", null)

    @Test fun qualityPreservesHeldKeysOnFastReliableVideo() = changeQuality(24)
    @Test fun qualityPreservesHeldKeysOnActiveMedia() = changeQuality(25)
}
