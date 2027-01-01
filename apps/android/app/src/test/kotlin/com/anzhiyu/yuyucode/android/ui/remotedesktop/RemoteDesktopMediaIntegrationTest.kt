@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.net.ConnectivityManager
import com.anzhiyu.yuyucode.kit.core.*
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.remote.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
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
    private var closed = CompletableDeferred<Unit>()
    private var trackOpen = CompletableDeferred<Unit>()
    private val waits = Channel<Pair<Long, CompletableDeferred<Unit>>>(Channel.UNLIMITED)
    private val received = mutableListOf<JsonObject>()
    private lateinit var codec: RemoteDesktopVideoDecoderTest.FakeCodecInstance
    private lateinit var firstPicture: ByteArray
    private var peerCloses = 0
    private lateinit var events: RemoteDesktopMediaEvents
    private lateinit var control: MuxStream
    private lateinit var video: MuxStream
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var controller: RemoteDesktopSessionController
    private val costChanges = MutableSharedFlow<Unit>()
    @Volatile private var metered = true
    @Volatile private var dataSaver = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED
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
            override fun close() {
                peerCloses++
                closed.complete(Unit)
            }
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
        return RemoteDesktopControlDecoder().push(packet.data).single().also {
            if (stream === control) received.add(it)
        }
    }

    private suspend fun take(type: String): JsonObject {
        while (true) {
            val message = read(control)
            if (message.str("type") == type) return message
            assertTrue(message.str("type") in listOf("video.ack", "video.requestKeyframe", "session.ping"), message.toString())
        }
    }

    private suspend fun displays(
        type: String = "session.ready", id: Long? = 1L, index: Int = 0, dual: Boolean = false, reported: Int = index,
    ) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to type, "viewerId" to session.viewerId, "codec" to "h264", "mode" to "control",
            "capabilities" to JsonArray(listOf(JsonPrimitive("video.rate"))), "activeDisplayIndex" to reported,
            "displays" to JsonArray(buildList {
                if (id != null) add(jsonObj("id" to id, "index" to index, "width" to 1920, "height" to 1080))
                if (dual) add(jsonObj("id" to 2L, "index" to 1, "width" to 1920, "height" to 1080))
            }),
        )))
    }

    private fun wire(kind: RemoteDesktopFrameKind, size: Int = 64, screen: Int = 0, capturedUs: Long? = null): ByteArray {
        val payload = when (kind) {
            RemoteDesktopFrameKind.CONFIG -> buildValidAvcC()
            RemoteDesktopFrameKind.DELTA -> buildAvccAccessUnit(size, nalHeader = 0x41)
            else -> buildAvccAccessUnit(64)
        }
        sequence++
        // Capture time keeps moving even if a new video stream restarts its sequence.
        val stamp = capturedUs ?: (ui.testScheduler.currentTime * 1_000L + sequence)
        return RemoteDesktopBinaryCodec.encodeVideoPacket(RemoteDesktopVideoPacket(
            kind, screen, false, true, sequence.toUInt(), stamp.toULong(), 1920, 1080, payload,
        ))
    }

    private suspend fun reliable(screen: Int = 0) {
        val data = wire(RemoteDesktopFrameKind.CONFIG, screen = screen) + wire(RemoteDesktopFrameKind.KEY, screen = screen)
        if (!::firstPicture.isInitialized) firstPicture = data
        video.write(data)
    }

    private fun media(
        key: Boolean, size: Int = 64, capturedUs: Long? = null,
        deliver: (ByteArray) -> Unit = events::packet,
    ) {
        val data = if (key) wire(RemoteDesktopFrameKind.CONFIG) + wire(RemoteDesktopFrameKind.KEY, capturedUs = capturedUs)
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
                deliver(packet.array())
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

    private suspend fun openTrack() {
        val request = incoming.receive()
        assertEquals("rd/media", (request.target as LaneTarget.Plugin).channel)
        assertEquals(session.viewerId, request.meta.str("viewerId"))
        closed = CompletableDeferred()
        trackOpen = CompletableDeferred()
        serial = 0
        frame = 0
        val line = request.accept()
        assertEquals("media.offer", read(line).str("type"))
        line.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "media.answer", "sdp" to sdp)))
        trackOpen.await()
        val before = rendered.get()
        media(key = true)
        pump { state.mediaActive && rendered.get() == before + 1 }
    }

    private fun live(
        ms: Int = 25, startSeq: Int = 0, dual: Boolean = false, missing: Boolean = false,
        route: DataLaneRouteKind = DataLaneRouteKind.P2P, test: suspend () -> Unit,
    ): Unit = runBlocking {
        val owner = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val path = createInMemoryDataLaneHarness(owner, routeKind = route, media = true) { incoming.trySend(it) }
        val h = ui.createHarness(
            media = factory, metered = { desktopVideoLimited(metered, dataSaver) },
            mediaCostChanges = costChanges, decoderExecutor = decoder,
            codecFactory = VideoCodecFactory { _, config ->
                RemoteDesktopVideoDecoderTest.FakeCodecInstance(
                    config, inputCapacity = 1024, onReleaseOutputHook = { rendered.incrementAndGet() },
                ).also { codec = it }
            },
        )
        controller = h.controller
        requireNotNull(h.transport).openSession = { params ->
            opened++
            session = RemoteDesktopBinarySession.attach(path.lane, params.copy(
                mediaNow = time::get,
                mediaRetryDelay = { ms ->
                    val release = CompletableDeferred<Unit>()
                    waits.send(ms to release)
                    release.await()
                },
            ))
            RealRemoteDesktopBinarySessionHandle(session)
        }
        try {
            withTimeout(20000) {
                sequence = startSeq
                controller.start()
                ui.runCurrent()
                val first = incoming.receive()
                assertEquals("rd/control", (first.target as LaneTarget.Plugin).channel)
                assertFalse("quality" in first.meta.orEmpty())
                control = first.accept()
                val second = incoming.receive()
                assertEquals(4_000_000, second.meta.int("maxBitrateBps"))
                if (missing) displays(index = 1, reported = 0) else displays(dual = dual)
                pump { state.viewerId == session.viewerId }
                video = second.accept()
                pump { state.phase is RemoteDesktopSessionUiState.Phase.Live }
                if (!missing) {
                    reliable()
                    pump { state.canControl }
                    probe(ms)
                    if (ms >= 25) openTrack()
                    else assertNull(withTimeoutOrNull(100) { incoming.receive() })
                }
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

    @Test fun firstAutoOverridesTheHostOnceWithoutReopeningMeteredVideo() = live(ms = 24) {
        val viewer = state.viewerId
        assertNull(state.quality)
        repeat(2) { controller.setQuality(RemoteDesktopQuality.AUTO) }
        assertEquals("auto", take("session.setQuality").str("quality"))
        controller.sendInput(RemoteDesktopInputEvent.Key("KeyB"))
        assertEquals("KeyB", take("input").obj("event").str("code"))
        assertNull(withTimeoutOrNull(150) { incoming.receive() })
        assertEquals(viewer, state.viewerId)
        assertEquals(1, opened)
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
        // A packet dequeued after the jump can wake an idle receiver and schedule its next
        // report one tick in the future. Keep the media clock moving even when the UI is frozen.
        while (!closed.isCompleted && reports.get() == before) {
            delay(2)
            if (reports.get() == before) time.addAndGet(8)
        }
    }

    private suspend fun holdKey() {
        controller.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN))
        assertEquals("down", take("input").obj("event").str("action"))
    }

    private suspend fun checkKeys(releasedBySwitch: Boolean = false) {
        if (!releasedBySwitch) controller.sendInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP))
        session.send(RemoteDesktopViewerToHostControl.SessionPing(99999, 0))
        while (read(control).int("id") != 99999) Unit
        val keys = received.filter { it.str("type") == "input" }.mapNotNull { it.obj("event") }
        assertEquals(listOf("down", "up"), keys.filter { it.str("code") == "KeyA" }.map { it.str("action") })
        assertEquals(1, opened)
        assertFalse(control.isClosed)
        assertEquals(session.viewerId, state.viewerId)
    }

    private fun overload(blockUi: Boolean, size: Int, limit: Int) = live {
        holdKey()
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
        assertEquals(1, peerCloses)
        checkKeys()
    }

    @Test fun stalledUiDropsStaleFramesButKeepsControls() = overload(true, 64, 64)
    @Test fun stalledDecoderLimitsFramesThroughConsumption() = overload(false, 64, 64)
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

    private suspend fun acceptReplacement(): Int? {
        val next = incoming.receive()
        assertEquals("rd/video", (next.target as LaneTarget.Plugin).channel)
        assertEquals(session.viewerId, next.meta.str("viewerId"))
        val previous = video
        video = next.accept()
        pump { previous.isClosed }
        return next.meta.int("maxBitrateBps")
    }

    @Test fun meteringAndDataSaverOnTheSameNetworkReplaceOnlyVideoAndOnlyOnce() = live {
        holdKey()
        suspend fun unchanged() {
            costChanges.emit(Unit)
            assertNull(withTimeoutOrNull(100) { incoming.receive() })
            assertTrue(state.canControl)
        }
        unchanged()
        assertFalse(closed.isCompleted)
        metered = false
        costChanges.emit(Unit)
        assertNull(acceptReplacement())
        closed.await()
        unchanged()
        dataSaver = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
        costChanges.emit(Unit)
        assertEquals(4_000_000, acceptReplacement())
        metered = true
        unchanged()
        dataSaver = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED
        unchanged()
        metered = false
        costChanges.emit(Unit)
        assertNull(acceptReplacement())
        metered = true
        costChanges.emit(Unit)
        assertEquals(4_000_000, acceptReplacement())
        unchanged()
        assertEquals(1, peerCloses)
        checkKeys()
    }

    @Test fun mediaRetryRechecksTheVideoBudgetBeforeACostNotificationArrives() = live {
        holdKey()
        events.failed()
        val (ms, retry) = waits.receive()
        assertEquals(30_000L, ms)
        metered = false
        retry.complete(Unit)
        assertNull(acceptReplacement())
        costChanges.emit(Unit)
        assertNull(withTimeoutOrNull(100) { incoming.receive() })
        checkKeys()
    }

    private fun receipts() = received.filter { it.str("type") == "video.ack" && it.int("bytes") != null }

    // Model a host with four outstanding frames. A keyframe request alone
    // cannot advance its send window.
    private inner class FourFrameHost {
        private var acknowledged = receipts().maxOf { it.int("seq")!! }
        private var last = sequence
        private val pending = ArrayDeque<ByteArray>()

        fun capture() {
            assertEquals(10, acknowledged)
            repeat(4) {
                check(last - acknowledged < 4)
                pending.add(wire(RemoteDesktopFrameKind.DELTA))
                last++
            }
        }

        suspend fun deliver() {
            while (pending.isNotEmpty()) video.write(pending.removeFirst())
        }

        suspend fun newPicture() {
            withTimeout(2000) {
                while (acknowledged < last) {
                    ui.runCurrent()
                    val message = withTimeoutOrNull(10) { read(control) } ?: continue
                    if (message.str("type") == "video.ack" && message.int("bytes") != null) {
                        acknowledged = maxOf(acknowledged, message.int("seq")!!)
                    }
                }
            }
            assertEquals(14, acknowledged)
            assertFalse(state.canControl)
            assertEquals(1L, rendered.get())
            assertEquals(3, received.count { it.str("type") == "session.ping" && it.int("id")!! < 0 })
            check(last - acknowledged < 4)
            reliable(screen = 1)
            pump { state.canControl }
            assertEquals(2L, rendered.get())
        }
    }

    private enum class Order { BEFORE_TAP, BEFORE_LIST, AFTER_LIST }

    private fun switchWithFullWindow(order: Order) = live(ms = 24, startSeq = 8, dual = true) {
        holdKey()
        val host = FourFrameHost()
        host.capture()
        // Before the tap the packets can already be on their way to the UI.
        if (order == Order.BEFORE_TAP) host.deliver()
        controller.selectDisplay(1)
        if (order == Order.BEFORE_LIST) host.deliver()
        displays("displays.changed", 2, index = 1)
        pump { state.activeDisplay?.id == 2L && state.displays.size == 1 }
        if (order == Order.AFTER_LIST) host.deliver()
        host.newPicture()
        checkKeys(releasedBySwitch = true)
        assertEquals((11..16).toList(), receipts().mapNotNull { it.int("seq") }.filter { it >= 11 }.sorted())
        assertTrue(received.none { (it.int("seq") ?: 0) in 11..14 && it.double("decodeMs") != null })
        assertEquals(1, received.count { it.str("type") == "session.selectDisplay" })
    }

    @Test fun fullWindowBeforeTap() = switchWithFullWindow(Order.BEFORE_TAP)
    @Test fun fullWindowBeforeDisplayList() = switchWithFullWindow(Order.BEFORE_LIST)
    @Test fun fullWindowAfterDisplayList() = switchWithFullWindow(Order.AFTER_LIST)

    @Test fun aMissingIndexAtOpenStillReachesTheTimeoutPage() = live(missing = true) {
        assertTrue(state.canSelectDisplay)
        assertTrue(controller.isFirstFrameWatchdogActive)
        reliable()
        ui.advanceTimeBy(15_000)
        ui.runCurrent()
        assertEquals(RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout), state.phase)
        assertEquals(0L, rendered.get())
        assertEquals(1, opened)
    }

    @Test fun advertisedMediaRequiresTheListedIndexEvenOnFastReliableVideo() = live(ms = 24) {
        displays("displays.changed", 2, index = 1, reported = 0)
        pump { state.canSelectDisplay }
        assertFalse(state.canControl)
        assertTrue(controller.isFirstFrameWatchdogActive)
        reliable()
        while (receipts().none { it.int("seq") == sequence }) read(control)
        assertEquals(1L, rendered.get())
        ui.advanceTimeBy(10_000)
        displays("displays.changed", null)
        pump { state.displays.isEmpty() }
        assertFalse(controller.isFirstFrameWatchdogActive)
        ui.advanceTimeBy(20_000)
        displays("displays.changed", 2, index = 1, reported = 0)
        pump { state.canSelectDisplay }
        ui.advanceTimeBy(10_000)
        displays("displays.changed", 3, index = 1, reported = 0)
        pump { state.singleOtherDisplay?.id == 3L }
        ui.advanceTimeBy(4_999)
        assertFalse(session.isClosed)
        assertTrue(incoming.tryReceive().isFailure)
        ui.advanceTimeBy(1)
        ui.runCurrent()
        assertEquals(RemoteDesktopSessionUiState.Phase.Failed(RemoteDesktopFailure.FirstFrameTimeout), state.phase)
    }

    @Test fun aMissingScreenRetiresMediaAndAllowsSelectingTheRemainingOne() = live {
        holdKey()
        displays("displays.changed", 2, index = 1, reported = 0)
        closed.await()
        pump { state.canSelectDisplay }
        assertFalse(state.canControl)
        checkKeys(releasedBySwitch = true)
        assertTrue(received.none { it.str("type") == "session.selectDisplay" })
        lockAfter(sequence)
        assertTrue(controller.isFirstFrameWatchdogActive)
        controller.selectDisplay(requireNotNull(state.singleOtherDisplay).index)
        assertEquals(1, take("session.selectDisplay").int("displayIndex"))
        acceptReplacement()
        reliable(screen = 1)
        pump { state.canControl }
        assertEquals(2L, state.activeDisplay?.id)
        assertEquals(1, opened)
    }

    @Test fun unpluggedDisplayReturnsAtAnotherIndexWithAFreshDeadline() = live {
        holdKey()
        displays("displays.changed", null)
        closed.await()
        pump { state.displays.isEmpty() }
        assertFalse(controller.isFirstFrameWatchdogActive)
        val skipped = sequence + 1
        video.write(wire(RemoteDesktopFrameKind.DELTA))
        while (receipts().none { it.int("seq") == skipped }) read(control)
        video.cancel()
        ui.advanceTimeBy(20000)
        ui.runCurrent()
        assertFalse(session.isClosed)
        assertTrue(incoming.tryReceive().isFailure)
        displays("displays.changed", 2, index = 1)
        displays("displays.changed", 2, index = 1)
        acceptReplacement()
        pump { state.activeDisplayIndex == 1 && state.activeDisplay?.id == 2L }
        assertTrue(controller.isFirstFrameWatchdogActive)
        ui.advanceTimeBy(14999)
        ui.runCurrent()
        assertFalse(state.canControl)
        assertFalse(session.isClosed)
        assertTrue(incoming.tryReceive().isFailure)
        checkKeys(releasedBySwitch = true)
        assertTrue(received.none { it.str("type") == "session.selectDisplay" })
        // A new rd/video stream may start its sequence over.
        sequence = 0
        reliable(screen = 1)
        pump { state.canControl }
        assertFalse(controller.isFirstFrameWatchdogActive)
        assertEquals(3L, rendered.get())
    }

    @Test fun undatedMediaAfterSleepRequestsOneKeyframeOnControlAfterResume() = live {
        val page = RemoteDesktopFocusTest.Page(controller)
        page.resume()
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "notice", "code" to "display_asleep",
        )))
        pump { state.hostWait.display == "display_asleep" }
        page.pause()
        decoder.blocked = true
        media(key = true, capturedUs = 0L)
        pump { controller.decoder.pendingDecodeCount == 1 }
        decoder.blocked = false
        suspend fun requests(): Int {
            session.send(RemoteDesktopViewerToHostControl.SessionPing(99999, 0))
            while (read(control).int("id") != 99999) Unit
            return received.count { it.str("type") == "video.requestKeyframe" }
        }
        ui.advanceTimeBy(3_001)
        assertEquals(0, requests())
        assertFalse(state.canControl)
        page.resume()
        ui.runCurrent()
        assertEquals(1, requests())
        assertTrue(state.mediaActive)
        media(key = true)
        pump { state.canControl }
        assertEquals(3L, rendered.get())
        assertEquals(1, opened)
        assertEquals(0, peerCloses)
    }

    private suspend fun lockAfter(seq: Int) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "notice", "code" to "screen_locked", "afterSeq" to seq,
        )))
        pump { state.noticeCode == "screen_locked" && !state.hasRenderedVideo }
        assertFalse(state.canControl)
        assertTrue(state.hostWait.locked)
    }

    private fun lockAcrossMedia(oldArrived: Boolean) = live(startSeq = 800) {
        holdKey()
        val shown = rendered.get()
        val old = mutableListOf<ByteArray>()
        media(key = true) { old.add(it) }
        if (oldArrived) {
            decoder.blocked = true
            old.forEach(events::packet)
            pump { controller.decoder.pendingDecodeCount == 2 }
        }
        lockAfter(sequence)
        checkKeys(releasedBySwitch = true)
        assertTrue(received.any { it.str("type") == "video.requestKeyframe" })
        assertEquals(0, controller.decoder.pendingDecodeCount)
        decoder.blocked = false
        time.addAndGet(501)
        if (!oldArrived) old.forEach(events::packet)
        media(key = true)
        pump { codec.queuedInputs.lastOrNull()?.presentationTimeUs == sequence.toLong() }
        assertEquals(shown + 1, rendered.get())
        assertTrue(state.mediaActive)
        assertTrue(state.canControl)
        session.send(RemoteDesktopViewerToHostControl.SessionPing(99998, 0))
        while (read(control).int("id") != 99998) Unit
        val report = received.last { it.str("type") == "video.ack" }
        assertEquals(sequence, report.int("seq"))
        assertNotNull(report["decodeMs"])
        assertNull(report["bytes"])
        assertNull(state.noticeCode)
        assertEquals(0, peerCloses)
    }

    @Test fun lockDropsMediaAlreadyWaitingInTheDecoder() = lockAcrossMedia(oldArrived = true)
    @Test fun lockPrecedesOldMediaWithALaterTransportNumber() = lockAcrossMedia(oldArrived = false)

    @Test fun aRepeatedLockAfterSleepChecksCaptureTimeAndSequenceOnMedia() = live {
        val shown = rendered.get()
        val lastCapture = sequence.toLong()
        ui.advanceTimeBy(500)
        lockAfter(sequence)
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "notice", "code" to "display_asleep",
        )))
        pump { state.canWake(false) }
        lockAfter(sequence)
        // A sequenced lock replaces the sleep notice, but the capture boundary still applies.
        assertFalse(state.canWake(false))
        assertTrue(state.waitingForLockPicture)
        assertNull(state.pictureNotice)
        media(key = true, capturedUs = lastCapture)
        media(key = true)
        pump { codec.queuedInputs.lastOrNull()?.presentationTimeUs == ui.testScheduler.currentTime * 1_000 + sequence }
        assertEquals(shown + 1, rendered.get())
        assertTrue(state.canControl)
        assertTrue(state.mediaActive)
        assertFalse(state.canWake(false))
        assertNull(state.hostWait.display)
    }

    @Test fun aLockStillRejectsOldReliableVideoAfterMediaFallsBack() = live {
        val delayed = wire(RemoteDesktopFrameKind.CONFIG) + wire(RemoteDesktopFrameKind.KEY)
        val stale = sequence
        val shown = rendered.get()
        lockAfter(stale)
        events.failed()
        closed.await()
        pump { !state.mediaActive }
        video.write(delayed)
        reliable()
        pump { codec.queuedInputs.lastOrNull()?.presentationTimeUs == sequence.toLong() }
        assertEquals(shown + 1, rendered.get())
        assertTrue(state.canControl)
        assertFalse(control.isClosed)
        assertEquals(1, opened)
    }

    @Test fun reliableDeltasAfterSleepReachTheDecoderAndRequestOneKeyframe() = live(ms = 24) {
        ui.advanceTimeBy(500)
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "notice", "code" to "display_asleep",
        )))
        pump { state.hostWait.display == "display_asleep" }
        val before = received.size
        decoder.blocked = true
        repeat(3) { video.write(wire(RemoteDesktopFrameKind.DELTA)) }
        pump { controller.decoder.pendingDecodeCount == 3 }
        decoder.blocked = false
        ui.runCurrent()
        session.send(RemoteDesktopViewerToHostControl.SessionPing(99999, 0))
        while (read(control).int("id") != 99999) Unit
        assertEquals(1, received.drop(before).count { it.str("type") == "video.requestKeyframe" })
        assertFalse(state.canControl)
        assertEquals(1L, rendered.get())
        reliable()
        pump { state.canControl }
        assertEquals(2L, rendered.get())
    }

    @Test fun activeMediaKeepsDecodeOnlyAcksForSkippedReliableFrames() = live {
        holdKey()
        val old = sequence + 1
        video.write(wire(RemoteDesktopFrameKind.DELTA, screen = 1))
        video.write(wire(RemoteDesktopFrameKind.DELTA))
        media(key = false)
        pump { rendered.get() == 3L }
        checkKeys()
        assertFalse(receipts().any { (it.int("seq") ?: 0) >= old })
    }

    @Test fun aRepairedGapReleasesFortyFollowingFramesInOrder() = live {
        holdKey()
        decoder.blocked = true
        val missing = mutableListOf<ByteArray>()
        val first = sequence + 1
        media(key = false) { missing.add(it) }
        repeat(40) { media(key = false) }
        advance(220)
        ui.runCurrent()
        assertEquals(0, controller.decoder.pendingDecodeCount)
        missing.forEach(events::packet)
        pump { controller.decoder.pendingDecodeCount == 41 }
        assertFalse(closed.isCompleted)
        decoder.blocked = false
        assertEquals((first..first + 40).map { it.toLong() }, codec.queuedInputs.takeLast(41).map { it.presentationTimeUs })
        assertEquals(43L, rendered.get())
        checkKeys()
    }

    private suspend fun overflow(expectedDelay: Long): CompletableDeferred<Unit> {
        decoder.blocked = true
        repeat(64) { media(key = false) }
        pump { controller.decoder.pendingDecodeCount == 64 }
        assertFalse(closed.isCompleted)
        media(key = false)
        closed.await()
        val (ms, gate) = waits.receive()
        assertEquals(expectedDelay, ms)
        pump { controller.decoder.pendingDecodeCount == 0 }
        decoder.blocked = false
        assertTrue(state.canControl)
        return gate
    }

    @Test fun aReliablePictureUnderAnOverlayCompletesMediaRecovery() = live {
        val page = RemoteDesktopFocusTest.Page(controller)
        page.resume()
        page.pause()
        assertTrue(state.mediaActive)
        val wait = overflow(30_000)
        val before = rendered.get()
        reliable()
        pump { rendered.get() == before + 1 }
        page.resume()
        wait.complete(Unit)
        openTrack()
        assertEquals(1, opened)
        assertFalse(control.isClosed)
        assertEquals(1, peerCloses)
    }

    @Test fun overflowWaitsForBothBackoffAndReliablePresentation() = live {
        holdKey()
        val first = overflow(30000)
        val shown = rendered.get()
        first.complete(Unit)
        video.write(firstPicture)
        video.write(wire(RemoteDesktopFrameKind.KEY))
        while (receipts().none { it.int("seq") == sequence }) read(control)
        ui.runCurrent()
        assertEquals(shown, rendered.get())
        assertTrue(incoming.tryReceive().isFailure)
        decoder.blocked = true
        reliable()
        pump { controller.decoder.pendingDecodeCount == 2 }
        assertNull(withTimeoutOrNull(80) { incoming.receive() })
        decoder.blocked = false
        openTrack()
        val second = overflow(60000)
        val before = rendered.get()
        reliable()
        pump { rendered.get() == before + 1 }
        video.write(firstPicture)
        video.write(wire(RemoteDesktopFrameKind.DELTA))
        pump { rendered.get() >= before + 2 }
        assertEquals(before + 2, rendered.get())
        assertNull(withTimeoutOrNull(80) { incoming.receive() })
        second.complete(Unit)
        openTrack()
        for (ms in listOf(120000L, 300000L, 300000L)) {
            val gate = overflow(ms)
            val last = rendered.get()
            reliable()
            pump { rendered.get() == last + 1 }
            gate.complete(Unit)
            openTrack()
        }
        checkKeys()
        assertEquals(3, received.count { it.str("type") == "session.ping" && it.int("id")!! < 0 })
        assertEquals(5, peerCloses)
    }

    @Test fun stableMediaOverflowUsesShortRetryAndCloseCancelsIt() = live {
        holdKey()
        repeat(11) {
            val packet = ByteBuffer.allocate(17)
            packet.put(0x80.toByte()).put(96).position(12)
            packet.put(3).putInt(frame)
            events.packet(packet.array())
            advance(1000)
        }
        val retry = overflow(3000)
        val before = rendered.get()
        reliable()
        pump { rendered.get() == before + 1 }
        checkKeys()
        controller.closeAndRelease()
        retry.complete(Unit)
        assertNull(withTimeoutOrNull(100) { incoming.receive() })
    }

    private fun switchDisplay(type: String, replacement: Long?) = live {
        holdKey()
        displays(type, 1)
        cursor("ibeam")
        pump { state.cursorShape == "ibeam" }
        assertFalse(closed.isCompleted)
        assertTrue(state.canControl)
        val before = rendered.get()
        decoder.blocked = true
        media(key = false)
        pump { controller.decoder.pendingDecodeCount == 1 }
        val cutoff = sequence.toLong()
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
            acceptReplacement()
        }
        pump { state.activeDisplay?.id == (replacement ?: 2L) }
        assertFalse(state.canControl)
        assertEquals(before, rendered.get())
        checkKeys(releasedBySwitch = true)
        video.write(wire(RemoteDesktopFrameKind.KEY))
        video.write(wire(RemoteDesktopFrameKind.CONFIG) + wire(RemoteDesktopFrameKind.KEY, capturedUs = cutoff))
        while (receipts().none { it.int("seq") == sequence }) {
            ui.runCurrent()
            withTimeoutOrNull(10) { read(control) }
        }
        assertFalse(state.canControl)
        assertEquals(before, rendered.get())
        reliable()
        pump { state.canControl }
        assertEquals(before + 1, rendered.get())
        probe(25)
        openTrack()
        old.failed()
        // Even the new peer must respect the same capture boundary as rd/video.
        val active = rendered.get()
        media(key = true, capturedUs = 0L)
        media(key = true)
        pump { codec.queuedInputs.lastOrNull()?.presentationTimeUs == sequence.toLong() }
        assertEquals(active + 1, rendered.get())
        assertTrue(state.canControl)
    }

    @Test fun appCoverRetiresDirectMediaUntilANewReliablePicture() = live(route = DataLaneRouteKind.DIRECT) {
        holdKey()
        val before = rendered.get()
        controller.visibilityChanged(true) { true }
        closed.await()
        pump { !state.mediaActive }
        assertFalse(session.isClosed)
        assertFalse(state.canControl)
        checkKeys(releasedBySwitch = true)
        controller.visibilityChanged(false) { false }
        assertEquals(false, take("video.pause").bool("paused"))
        assertTrue(incoming.tryReceive().isFailure)
        reliable()
        pump { rendered.get() == before + 1 }
        probe(25)
        openTrack()
        assertTrue(state.canControl)
        assertEquals(1, opened)
    }

    @Test fun appCoverRetiresThePeerAndItsQueuedPictures() = live {
        val before = rendered.get()
        decoder.blocked = true
        media(key = false)
        pump { controller.decoder.pendingDecodeCount == 1 }
        controller.visibilityChanged(true) { true }
        closed.await()
        media(key = true)
        decoder.blocked = false
        ui.runCurrent()
        assertTrue(session.isClosed)
        assertFalse(state.canControl)
        assertEquals(before, rendered.get())
        assertEquals(1, peerCloses)
        assertTrue(incoming.tryReceive().isFailure)
    }

    @Test fun changedDisplayIdRetiresOldTrackBeforeInput() = switchDisplay("displays.changed", 4_294_967_295L)
    @Test fun repeatedReadyWithNewIdRetiresOldTrackBeforeInput() = switchDisplay("session.ready", 2)
    @Test fun unpluggedDisplayStopsOldTrackUntilReliablePicture() = switchDisplay("displays.changed", null)
    @Test fun emptyReadyStopsOldTrackUntilReliablePicture() = switchDisplay("session.ready", null)

    @Test fun qualityPreservesHeldKeysOnFastReliableVideo() = changeQuality(24)
    @Test fun qualityPreservesHeldKeysOnActiveMedia() = changeQuality(25)
}
