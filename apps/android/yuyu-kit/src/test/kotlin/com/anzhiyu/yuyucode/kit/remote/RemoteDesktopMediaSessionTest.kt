package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.*
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl as Control
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.CRC32
import java.util.zip.Deflater

class RemoteDesktopMediaSessionTest {
    private val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
    private val sent = Channel<ByteArray>(Channel.UNLIMITED)
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var control: MuxStream
    private lateinit var video: MuxStream
    private lateinit var events: RemoteDesktopMediaEvents
    @Volatile private var expensive = true
    private val time = AtomicLong(100)
    private val active = Channel<Boolean>(Channel.UNLIMITED)
    private val closed = CompletableDeferred<Unit>()
    private val sdp = "v=0\r\no=- 1 1 IN IP4 192.0.2.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n"
    private val factory = RemoteDesktopMediaFactory { callbacks, _ ->
        events = callbacks
        callbacks.offer(sdp)
        object : RemoteDesktopMediaPeer {
            override fun answer(sdp: String) = callbacks.open()
            override fun candidate(value: String) = Unit
            override fun send(packet: ByteArray) { sent.trySend(packet) }
            override fun close() { closed.complete(Unit) }
        }
    }

    private fun exercise(
        feature: Boolean = true, metered: Boolean = true, quality: RemoteDesktopQuality? = RemoteDesktopQuality.AUTO,
        codec: String = "h264", rate: Boolean = true, images: Boolean = false,
        cursorImages: Boolean = false,
        route: DataLaneRouteKind = DataLaneRouteKind.P2P,
        block: suspend () -> Unit,
    ): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        expensive = metered
        val enabled = feature && route != DataLaneRouteKind.OWN_RELAY
        val h = createInMemoryDataLaneHarness(scope, routeKind = route, media = feature) { incoming.trySend(it) }
        try {
            withTimeout(8000) {
                session = RemoteDesktopBinarySession.attach(h.lane, RemoteDesktopBinaryOpenParams(
                    quality = quality, media = factory, metered = { expensive }, mediaNow = time::get,
                    mediaChanged = { active.trySend(it) }, clipboard = images,
                ))
                val first = incoming.receive()
                assertEquals("rd/control", (first.target as LaneTarget.Plugin).channel)
                assertEquals(enabled.takeIf { it }, first.meta.bool("media"))
                if (quality == null) assertFalse("quality" in first.meta.orEmpty())
                else assertEquals(quality.rawValue, first.meta.str("quality"))
                assertFalse("maxBitrateBps" in first.meta.orEmpty())
                control = first.accept()
                val second = incoming.receive()
                assertEquals("rd/video", (second.target as LaneTarget.Plugin).channel)
                assertEquals(enabled.takeIf { it }, second.meta.bool("media"))
                val automatic = quality == null || quality == RemoteDesktopQuality.AUTO
                assertEquals(4_000_000.takeIf { enabled && metered && automatic },
                    second.meta.int("maxBitrateBps"))
                control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                    "type" to "session.ready","viewerId" to session.viewerId,"codec" to codec,
                    "clipboard" to images, "capabilities" to JsonArray(buildList {
                        if (rate) add(JsonPrimitive("video.rate"))
                        if (images) add(JsonPrimitive("clipboard.image"))
                        if (cursorImages) add(JsonPrimitive(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY))
                    })
                )))
                assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
                video = second.accept()
                assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.PhaseChanged)
                reliable(0)
                assertNull(withTimeoutOrNull(30) { control.events.receive() })
                session.pictureShown()
                block()
            }
        } finally {
            if (::session.isInitialized) session.close()
            h.close()
            scope.cancel()
        }
    }

    private suspend fun reliable(seq: Int) {
        val frame = RemoteDesktopVideoPacket(RemoteDesktopFrameKind.KEY, 1, false, true, seq.toUInt(), 1uL, 1280, 720, byteArrayOf(1))
        video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(frame))
        assertEquals(frame, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet)
    }

    private suspend fun read(stream: MuxStream): JsonObject {
        val packet = stream.events.receive() as MuxStreamEvent.Data
        stream.consume(packet.data.size)
        return RemoteDesktopControlDecoder().push(packet.data).single()
    }

    private suspend fun probes(fast: Boolean = false) {
        repeat(3) {
            val request = read(control)
            assertEquals("session.ping", request.str("type"))
            time.addAndGet(if (fast && it == 1) 24 else 25)
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                "type" to "session.pong","id" to request.int("id")!!
            )))
        }
    }

    private suspend fun offer(): MuxStream {
        probes()
        val request = incoming.receive()
        assertEquals("rd/media", (request.target as LaneTarget.Plugin).channel)
        assertEquals(jsonObj("viewerId" to session.viewerId), request.meta)
        assertEquals(262144, request.initWindow)
        val stream = request.accept()
        assertEquals("media.offer", read(stream).str("type"))
        return stream
    }

    private suspend fun switch(): MuxStream {
        val stream = offer()
        reliable(1)
        answer(stream)
        return stream
    }

    private suspend fun answer(stream: MuxStream) {
        stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "media.answer","sdp" to sdp)))
        val feedback = sent.receive()
        assertEquals(128, feedback[0].toInt() and 255)
        assertEquals(96, feedback[1].toInt())
        assertEquals(2, feedback[12].toInt())
        val vectors = Json.parseToJsonElement(checkNotNull(javaClass.getResourceAsStream("/rd-media-vectors.json"))
            .bufferedReader().use { it.readText() })
        val first = Base64.getDecoder().decode(vectors.arr("shards")!!.first().str("bytes")!!)
        events.packet(feedback.copyOf(12) + first)
        for (seq in listOf(1u, 2u))
            assertEquals(seq, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet?.seq)
        assertTrue(active.receive())
    }

    @Test fun oldHostAndUnsupportedEncodersStayReliable() {
        exercise(feature = false) { noProbe() }
        exercise(feature = false, quality = null) { noProbe() }
        exercise(quality = null, rate = false) { noProbe() }
        exercise(quality = null, metered = false, rate = false) { noProbe() }
        exercise(route = DataLaneRouteKind.OWN_RELAY) { noProbe() }
        exercise(codec = "jpeg", metered = false) { noProbe() }
        exercise(quality = RemoteDesktopQuality.CRISP, rate = false) { noProbe() }
        exercise(quality = RemoteDesktopQuality.NATIVE, rate = false) { noProbe() }
    }

    private suspend fun noProbe() {
        assertNull(withTimeoutOrNull(80) { control.events.receive() })
        assertTrue(incoming.tryReceive().isFailure)
        session.send(Control.VideoAck(7, 8, 9))
        assertEquals(9, read(control).int("bytes"))
    }

    @Test fun oneFastRoundTripKeepsVideoOnThePair() = exercise(route = DataLaneRouteKind.LAN_DIRECT) {
        probes(fast = true)
        assertNull(withTimeoutOrNull(150) { incoming.receive() })
        reliable(1)
    }

    @Test fun mediaAcksCopiesAndFailureLeaveBothReliableStreamsRunning() = exercise {
        switch()
        session.send(Control.VideoAck(2, 0, 25))
        session.send(Control.VideoAck(2, 0, 25, 1.5))
        assertEquals(jsonObj("type" to "video.ack","seq" to 2,"decodeMs" to 1.5), read(control))
        time.addAndGet(499)
        session.send(Control.VideoAck(3, decodeMs = 2.5))
        time.incrementAndGet()
        session.send(Control.VideoAck(4, decodeMs = 3.5))
        assertEquals(jsonObj("type" to "video.ack","seq" to 4,"decodeMs" to 3.5), read(control))
        session.send(Control.SessionTakeOver)
        assertEquals(1, read(control).int("n"))
        val queue = RemoteDesktopQueuedInput()
        val withdrawn = queue.message(RemoteDesktopInputEvent.Key("KeyX", RemoteDesktopKeyAction.DOWN))
        queue.withdrawUnsentKeys()
        session.send(withdrawn)
        session.send(Control.Input(RemoteDesktopInputEvent.MouseMove(0.5, 0.25)))
        assertEquals(2, read(control).int("n"))
        var packet = sent.receive()
        while (packet[12].toInt() != 4) packet = sent.receive()
        val copy = Json.parseToJsonElement(packet.copyOfRange(13, packet.size).decodeToString()).jsonArray.single()
        assertEquals(2, copy.int("n"))
        assertEquals("mouseMove", copy.obj("event").str("kind"))
        assertTrue(requireNotNull(withdrawn.delivery).written.isCancelled)
        events.failed()
        closed.await()
        assertFalse(active.receive())
        reliable(4)
        session.send(Control.VideoAck(4, 1, 100))
        assertEquals(100, read(control).int("bytes"))
        assertFalse(session.isClosed)
    }

    @Test fun invalidAnswerLeavesReliableVideoAndInputAvailable() = exercise(route = DataLaneRouteKind.DIRECT) {
        val stream = offer()
        stream.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "media.answer","sdp" to "bad")))
        closed.await()
        assertTrue(active.tryReceive().isFailure)
        reliable(3)
        session.send(Control.Input(RemoteDesktopInputEvent.MouseMove(0.5, 0.25)))
        assertEquals("input", read(control).str("type"))
    }

    @Test fun offerTimeoutOnlyClosesSignaling() = exercise {
        val stream = offer()
        time.addAndGet(10001)
        events.candidate("candidate:1 1 UDP 123 192.0.2.1 1234 typ host")
        closed.await()
        while (!stream.isClosed) delay(5)
        reliable(3)
    }

    @Test fun cursorCopiesRaceTheReliableStreamWithoutRepeatingOlderPositions() = exercise {
        switch()
        fun state(n: Int) = jsonObj(
            "type" to "cursor.state", "shape" to "arrow", "x" to n * 0.125,
            "y" to 0.5, "visible" to true, "n" to n,
        )
        fun copy(n: Int) {
            val header = ByteArray(12)
            header[0] = 0x80.toByte()
            header[1] = 96
            events.packet(header + byteArrayOf(4) + state(n).toString().encodeToByteArray())
        }
        suspend fun position(): Double {
            val message = (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
            return (message as RemoteDesktopHostToViewerControl.CursorState).cursor.x
        }
        copy(2)
        assertEquals(0.25, position())
        for (n in 1..3) control.write(RemoteDesktopBinaryCodec.encodeControlMessage(state(n)))
        assertEquals(0.375, position())
        copy(3)
        copy(4)
        assertEquals(0.5, position())
    }

    @Test fun reliableCursorWithSameSequenceStillArrivesAfterFastLaneDropsUnknownImage() = exercise(cursorImages = true) {
        switch()
        fun validPngBase64(): String {
            val width = 4
            val height = 4
            val raw = ByteArray(height * (1 + width * 4))
            val deflater = Deflater()
            deflater.setInput(raw)
            deflater.finish()
            val idat = ByteArrayOutputStream()
            val buf = ByteArray(128)
            while (!deflater.finished()) {
                val n = deflater.deflate(buf)
                if (n > 0) idat.write(buf, 0, n)
            }
            deflater.end()
            fun chunk(type: String, data: ByteArray): ByteArray {
                val typeBytes = type.toByteArray(Charsets.US_ASCII)
                val crc = CRC32().apply {
                    update(typeBytes)
                    update(data)
                }
                return ByteArray(12 + data.size).apply {
                    RemoteDesktopBinaryCodec.writeUInt32BE(this, 0, data.size.toUInt())
                    typeBytes.copyInto(this, destinationOffset = 4)
                    data.copyInto(this, destinationOffset = 8)
                    RemoteDesktopBinaryCodec.writeUInt32BE(this, 8 + data.size, crc.value.toUInt())
                }
            }
            val ihdr = ByteArray(13).apply {
                RemoteDesktopBinaryCodec.writeUInt32BE(this, 0, width.toUInt())
                RemoteDesktopBinaryCodec.writeUInt32BE(this, 4, height.toUInt())
                this[8] = 8
                this[9] = 6
            }
            val png = ByteArrayOutputStream().apply {
                write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
                write(chunk("IHDR", ihdr))
                write(chunk("IDAT", idat.toByteArray()))
                write(chunk("IEND", ByteArray(0)))
            }.toByteArray()
            return Base64.getEncoder().encodeToString(png)
        }
        fun state(n: Int, image: String, shape: String = "arrow") = jsonObj(
            "type" to "cursor.state", "shape" to shape, "x" to n * 0.25,
            "y" to 0.5, "visible" to true, "n" to n, "image" to image,
        )
        fun copy(n: Int, image: String, shape: String = "arrow") {
            val header = ByteArray(12)
            header[0] = 0x80.toByte()
            header[1] = 96
            events.packet(header + byteArrayOf(4) + state(n, image, shape).toString().encodeToByteArray())
        }

        val idA = "0123456789abcdef"
        val idB = "fedcba9876543210"
        val png = validPngBase64()

        // 1) Fast lane drops n=1 because idA is unknown; reliable control with same n=1 still arrives.
        copy(1, idA, "ibeam")
        assertNull(withTimeoutOrNull(80) { session.events.receive() })
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(state(1, idA, "ibeam")))
        val first = (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
            as RemoteDesktopHostToViewerControl.CursorState
        assertEquals(0.25, first.cursor.x)
        assertEquals("ibeam", first.cursor.shape)
        assertEquals(idA, first.cursor.image)

        // 2) Fast lane drops n=2 because idB is unknown; reliable cursor.image + cursor.state with same n=2 both arrive.
        copy(2, idB, "crosshair")
        assertNull(withTimeoutOrNull(80) { session.events.receive() })
        control.write(
            RemoteDesktopBinaryCodec.encodeControlMessage(
                jsonObj(
                    "type" to "cursor.image", "id" to idB, "width" to 4, "height" to 4,
                    "hotX" to 1, "hotY" to 2, "png" to png,
                ),
            ),
        )
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(state(2, idB, "crosshair")))
        val imageMsg = (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
            as RemoteDesktopHostToViewerControl.CursorImage
        val second = (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
            as RemoteDesktopHostToViewerControl.CursorState
        assertEquals(idB, imageMsg.image.id)
        assertEquals(0.5, second.cursor.x)
        assertEquals("crosshair", second.cursor.shape)
        assertEquals(idB, second.cursor.image)

        // Verify the delivered image + cursor state resolve in the cache for drawing.
        val cacheScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val cache = RemoteDesktopCursorImageCache(
                scope = cacheScope,
                decodeDispatcher = Dispatchers.Unconfined,
                decode = { "decoded:${it.id}" },
            )
            cache.ready(session.viewerId, listOf(REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY))
            requireNotNull(cache.add(imageMsg.image)).join()
            assertNull(cache.picture(first.cursor))
            assertEquals("decoded:$idB", cache.picture(second.cursor))
        } finally {
            cacheScope.cancel()
        }

        // Duplicate fast-lane copy with n=2 is ignored; n=3 with now-known idB is accepted directly on fast lane.
        copy(2, idB, "crosshair")
        copy(3, idB, "crosshair")
        val third = (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
            as RemoteDesktopHostToViewerControl.CursorState
        assertEquals(0.75, third.cursor.x)
        assertEquals(idB, third.cursor.image)
    }

    @Test fun stableMediaRetriesWithoutOpeningAnotherControlOrVideo() = exercise {
        switch()
        time.addAndGet(10001)
        closed.await()
        assertFalse(active.receive())
        reliable(4)
        val retry = incoming.receive()
        assertEquals("rd/media", (retry.target as LaneTarget.Plugin).channel)
        assertEquals(jsonObj("viewerId" to session.viewerId), retry.meta)
        retry.reject()
        reliable(5)
        assertFalse(session.isClosed)
    }

    @Test fun idleMediaReturnsToReliableWithoutDisconnecting() = exercise {
        switch()
        time.addAndGet(4001)
        closed.await()
        assertFalse(active.receive())
        reliable(4)
        assertFalse(session.isClosed)
    }

    @Test fun pendingControlAndVideoAlwaysUseTheLatestBudget(): Unit = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            for (duringVideo in listOf(false, true)) {
                for (change in listOf("crisp", "auto", "metered")) {
                    val h = createInMemoryDataLaneHarness(scope, media = true) { incoming.trySend(it) }
                    expensive = change != "metered"
                    val initial = if (change == "auto") RemoteDesktopQuality.CRISP else RemoteDesktopQuality.AUTO
                    val quality = if (change == "crisp") RemoteDesktopQuality.CRISP else RemoteDesktopQuality.AUTO
                    val capped = change != "crisp"
                    session = RemoteDesktopBinarySession.attach(h.lane, RemoteDesktopBinaryOpenParams(
                        quality = initial, media = factory, metered = { expensive },
                    ))
                    try {
                        withTimeout(4000) {
                            val first = incoming.receive()
                            assertEquals("rd/control", (first.target as LaneTarget.Plugin).channel)
                            val stale = if (duringVideo) {
                                control = first.accept()
                                incoming.receive()
                            } else null
                            if (change == "metered") {
                                // No notification: both open and adoption must read the network directly.
                                expensive = true
                            } else session.send(Control.SessionSetQuality(quality))
                            if (stale != null) {
                                assertEquals("rd/video", (stale.target as LaneTarget.Plugin).channel)
                                assertEquals(!capped, "maxBitrateBps" in stale.meta.orEmpty())
                                stale.accept()
                            } else control = first.accept()
                            val next = incoming.receive()
                            assertEquals("rd/video", (next.target as LaneTarget.Plugin).channel)
                            assertEquals(session.viewerId, next.meta.str("viewerId"))
                            assertEquals(4_000_000.takeIf { capped }, next.meta.int("maxBitrateBps"))
                            if (change != "metered") assertEquals(quality.rawValue, read(control).str("quality"))
                            assertTrue(session.events.tryReceive().isFailure)
                            video = next.accept()
                            assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.PhaseChanged)
                            reliable(1)
                            assertFalse(control.isClosed)
                        }
                    } finally {
                        session.close()
                        h.close()
                    }
                }
            }
        } finally {
            scope.cancel()
        }
    }

    @Test fun changingNetworkResetsMediaAndRechecksAutoBudget() = exercise {
        switch()
        expensive = false
        session.networkChanged()
        closed.await()
        assertFalse(active.receive())
        val old = video
        val next = incoming.receive()
        assertEquals("rd/video", (next.target as LaneTarget.Plugin).channel)
        assertNull(next.meta.int("maxBitrateBps"))
        old.cancel()
        session.send(Control.SessionTakeOver)
        assertEquals("session.takeOver", read(control).str("type"))
        video = next.accept()
        reliable(4)
        assertFalse(control.isClosed)
    }

    @Test fun mediaPicturePacesClipboardAfterReliableVideoGoesIdle() = exercise(images = true) {
        val request = incoming.receive()
        assertEquals("rd/clip", (request.target as LaneTarget.Plugin).channel)
        request.accept()
        val clip = requireNotNull(session.clipPath)
        assertTrue(clip.awaitReady())
        val stream = offer()
        reliable(1)
        delay(350)
        assertTrue(clip.pace.allow(32 * 1024))
        answer(stream)
        assertFalse(clip.pace.allow(32 * 1024))
    }

    @Test fun clipboardStaysWithTheViewerWhenTheVideoStreamChanges() = exercise(images = true) {
        val request = incoming.receive()
        assertEquals("rd/clip", (request.target as LaneTarget.Plugin).channel)
        val images = request.accept()
        val clip = requireNotNull(session.clipPath)
        assertTrue(clip.awaitReady())
        switch()
        session.send(Control.SessionSetQuality(RemoteDesktopQuality.CRISP))
        closed.await()
        assertEquals("session.setQuality", read(control).str("type"))
        val next = incoming.receive()
        assertEquals("rd/video", (next.target as LaneTarget.Plugin).channel)
        video.cancel()
        assertTrue(clip.awaitReady())
        video = next.accept()
        reliable(4)
        assertSame(clip, session.clipPath)
        assertTrue(clip.awaitReady())
        assertFalse(images.isClosed)
        assertFalse(control.isClosed)
    }

    @Test fun qualityChangeClosesTheTrackAndKeepsControl() = exercise {
        switch()
        session.send(Control.SessionSetQuality(RemoteDesktopQuality.CRISP))
        closed.await()
        assertEquals("session.setQuality", read(control).str("type"))
        val next = incoming.receive()
        assertNull(next.meta.int("maxBitrateBps"))
        val old = video
        video = next.accept()
        reliable(4)
        old.cancel()
        reliable(5)
        assertFalse(control.isClosed)
    }

    @Test fun displayChangeClosesTheTrackAndIgnoresOldCallbacks() = exercise {
        switch()
        session.send(Control.SessionSelectDisplay(2))
        closed.await()
        assertFalse(active.receive())
        assertEquals("session.selectDisplay", read(control).str("type"))
        events.open()
        events.failed()
        val config = RemoteDesktopVideoPacket(RemoteDesktopFrameKind.CONFIG, 2, false, true, 3u, 1uL, 1280, 720, byteArrayOf(1))
        val key = config.copy(kind = RemoteDesktopFrameKind.KEY, seq = 4u)
        video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(config) + RemoteDesktopBinaryCodec.encodeVideoPacket(key))
        assertEquals(config, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet)
        assertEquals(key, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet)
        assertTrue(active.tryReceive().isFailure)
    }

    @Test fun controllerChangeRetiresMedia() = exercise {
        switch()
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "mode.changed", "viewerId" to session.viewerId, "mode" to "view"
        )))
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
        closed.await()
        assertFalse(active.receive())
        reliable(4)
    }

    @Test fun closingSessionDetachesCallbacks() = exercise {
        switch()
        session.close()
        closed.await()
        events.failed()
        assertFalse(active.receive())
        assertTrue(session.isClosed)
    }

    @Test fun backgroundTearsDownOnlyTheOptionalTrack() = exercise {
        val stream = switch()
        session.send(Control.VideoPause(true))
        closed.await()
        while (!stream.isClosed) delay(5)
        assertEquals("video.pause", read(control).str("type"))
        session.send(Control.VideoPause(false))
        assertEquals("video.pause", read(control).str("type"))
        assertNull(withTimeoutOrNull(50) { control.events.receive() })
        reliable(5)
        assertTrue(incoming.tryReceive().isFailure)
        session.pictureShown()
        probes()
        assertEquals("rd/media", (incoming.receive().target as LaneTarget.Plugin).channel)
    }
}
