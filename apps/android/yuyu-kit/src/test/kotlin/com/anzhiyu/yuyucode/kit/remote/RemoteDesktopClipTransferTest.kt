package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.CLIP_MAX_BYTES
import com.anzhiyu.yuyucode.kit.model.CLIP_PART
import com.anzhiyu.yuyucode.kit.model.CLIP_WINDOW
import com.anzhiyu.yuyucode.kit.model.ClipDecoder
import com.anzhiyu.yuyucode.kit.model.ClipFrame
import com.anzhiyu.yuyucode.kit.model.ClipImage
import com.anzhiyu.yuyucode.kit.model.ClipImageTooLarge
import com.anzhiyu.yuyucode.kit.model.ClipJpeg
import com.anzhiyu.yuyucode.kit.model.ClipPhotoCodec
import com.anzhiyu.yuyucode.kit.model.ClipSource
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioOutput
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopImageFiles
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardPart
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardShare
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControlDecoder
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.nio.ByteBuffer
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class RemoteDesktopClipTransferTest {
    private val png = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    )
    private val image = ClipImage("image/png", 1, 1)
    private val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var control: MuxStream
    private lateinit var clip: MuxStream
    private lateinit var share: RemoteDesktopClipboardShare
    private lateinit var host: CoroutineScope
    private val lanes = mutableListOf<InMemoryDataLaneHarness>()
    private var decoder = ClipDecoder()
    private lateinit var video: MuxStream
    @Volatile private var afterSend: () -> Unit = {}
    @Volatile private var drain: suspend () -> Unit = {}
    private val frames = ArrayDeque<ClipFrame>()
    private val notices = mutableListOf<RemoteDesktopClipboardShare.Notice>()
    private var progress: Int? = null
    private var active = true
    private var writes = 0
    private var reads = 0
    private var received: ByteArray? = null
    private var storing: CompletableDeferred<Unit>? = null
    private var stored = false
    private var load: suspend () -> ByteArray? = { png }
    private var text = ""
    private var sensitive = false
    private var readable = true
    private var empty = false
    private var cacheFiles: RemoteDesktopImageFiles? = null
    private var cleanup: CompletableDeferred<Unit>? = null
    private var beforePublish: () -> Unit = {}
    private var dropsWrites = false
    private var macHost = false
    private val phone = object : RemoteDesktopPhoneClipboard {
        override var stamp = 1L
        override val revision get() = if (readable) RemoteDesktopPhoneClipboard.Revision(stamp.takeUnless { empty }) else null
        override fun read(images: Boolean, physical: Boolean) =
            RemoteDesktopPhoneClipboard.Held(stamp, text, sensitive) { reads++; load() }
        override fun write(text: String): Boolean {
            if (dropsWrites) return true
            this@RemoteDesktopClipTransferTest.text = text
            stamp++
            return true
        }
        override suspend fun writeImage(
            image: ClipImage,
            bytes: ByteArray,
            current: () -> Boolean,
            published: (Long?) -> Unit,
        ): Boolean {
            writes++
            if (dropsWrites) {
                published(stamp)
                return true
            }
            withContext(NonCancellable) { storing?.await() }
            stored = true
            fun publish(): Boolean {
                received = bytes
                empty = false
                stamp++
                published(stamp)
                return true
            }
            val ok = cacheFiles?.write(image, bytes, {
                beforePublish()
                current()
            }) { publish() } ?: (current() && publish())
            cleanup?.await()
            cleanup = null
            return ok
        }
    }

    private suspend fun connect(window: Int = CLIP_WINDOW, controlWindow: Int = 262144) {
        val connection = createInMemoryDataLaneHarness(
            host, drain = { drain() }, afterSend = { afterSend() },
        ) { incoming.trySend(it) }
        lanes += connection
        session = RemoteDesktopBinarySession.attach(connection.lane, RemoteDesktopBinaryOpenParams(clipboard = true))
        control = incoming.receive().accept(controlWindow)
        video = incoming.receive().accept()
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.PhaseChanged)
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "session.ready", "viewerId" to session.viewerId, "mode" to "control", "clipboard" to true,
            "capabilities" to JsonArray(listOf(JsonPrimitive("clipboard.image"), JsonPrimitive("audio.listen"))),
        )))
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
        val request = incoming.receive()
        assertEquals(jsonObj("viewerId" to session.viewerId, "v" to 1), request.meta)
        clip = request.accept(window)
        val path = checkNotNull(session.clipPath)
        share.attach(path)
        while (!path.connected) delay(1)
    }

    private fun exercise(window: Int = CLIP_WINDOW, controlWindow: Int = 262144, block: suspend () -> Unit): Unit =
        runBlocking {
            host = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            share = RemoteDesktopClipboardShare(
                phone, { session.send(RemoteDesktopViewerToHostControl.Clipboard(it)) },
                { error("Unexpected typing") }, { notices.add(it) }, this, { active }, { progress = it },
                macHost = { macHost },
            )
            try {
                withTimeout(10000) {
                    connect(window, controlWindow)
                    block()
                }
            } finally {
                storing?.complete(Unit)
                cleanup?.complete(Unit)
                share.reset()
                if (::session.isInitialized) session.close()
                lanes.forEach { it.close() }
                host.cancel()
            }
        }

    private suspend fun next(kind: Int, id: Long): ClipFrame {
        while (frames.isEmpty()) {
            val bytes = (clip.events.receive() as MuxStreamEvent.Data).data
            frames.addAll(decoder.push(bytes))
            clip.consume(bytes.size)
        }
        return frames.removeFirst().also {
            assertEquals(kind, it.kind)
            assertEquals(id, it.id)
        }
    }

    private suspend fun controlMessage() = RemoteDesktopControlDecoder().push(
        (control.events.receive() as MuxStreamEvent.Data).data,
    ).single()

    private suspend fun offer(id: Long, data: ByteArray = png) {
        clip.write(ClipFrame.offer(id, image, data.size, false).encode())
        next(ClipFrame.WANT, id)
    }

    private suspend fun receipt(id: Long?, status: String) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "clipboard.image", "id" to id, "status" to status,
        )))
        val event = session.events.receive() as RemoteDesktopBinaryInbound.Control
        share.imageStatus(event.message as RemoteDesktopHostToViewerControl.ClipboardImage)
    }

    @Test
    fun targetBeforeOfferDoublePasteAndMatchingReceipt() = exercise(controlWindow = 8) {
        assertTrue(share.paste())
        assertTrue(share.paste())
        val decoder = RemoteDesktopControlDecoder()
        val first = (control.events.receive() as MuxStreamEvent.Data).data
        assertTrue(decoder.push(first).isEmpty())
        delay(25)
        assertTrue(clip.events.tryReceive().isFailure)
        control.grantCredit(4096)
        val rest = (control.events.receive() as MuxStreamEvent.Data).data
        assertEquals(jsonObj("type" to "clipboard.target", "id" to 1), decoder.push(rest).single())
        val frame = next(ClipFrame.OFFER, 1)
        assertEquals(image, frame.image())
        assertTrue(frame.paste)
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode() + ClipFrame(ClipFrame.WANT, 1).encode())
        assertArrayEquals(png, next(ClipFrame.CONTENT, 1).data)
        receipt(2, "stored")
        receipt(null, "pasted")
        assertTrue(share.paste())
        assertEquals(1, reads)
        assertTrue(notices.isEmpty())
        receipt(1, "pasted")
        assertFalse(share.paste())
        assertTrue(clip.events.tryReceive().isFailure)
        assertTrue(control.events.tryReceive().isFailure)
    }

    @Test
    fun supersededImageCannotClaimATargetWhenControlDrains() = exercise {
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        assertTrue(share.paste())
        blocked.await()
        phone.stamp++
        assertTrue(share.paste())
        release.complete(Unit)
        assertEquals(jsonObj("type" to "clipboard.target", "id" to 3), controlMessage())
        assertTrue(next(ClipFrame.OFFER, 3).paste)
        assertTrue(clip.events.tryReceive().isFailure)
    }

    @Test
    fun anUnchangedImageRevisionCannotSwallowText() = exercise {
        startSingleFrame()
        text = "words"
        assertTrue(share.paste())
        assertTrue(share.paste())
        next(ClipFrame.CANCEL, 1)
        repeat(2) { assertEquals(JsonPrimitive("words"), controlMessage()["text"]) }
        assertEquals(1, reads)
    }

    private suspend fun expectText(words: String) {
        assertEquals(JsonPrimitive(words), controlMessage()["text"])
        // The same loop writes both, so the text has left whole once the key is here.
        session.send(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyA")))
        assertEquals(JsonPrimitive("input"), controlMessage()["type"])
    }

    @Test
    fun anImageOnBothSidesMakesTheEarlierTextGoAgain() = exercise {
        text = "words"
        val words = phone.stamp
        assertTrue(share.paste())
        expectText("words")
        assertFalse(share.paste())
        text = ""
        phone.stamp++
        startSingleFrame()
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        assertArrayEquals(png, next(ClipFrame.CONTENT, 1).data)
        receipt(1, "pasted")
        assertFalse(share.paste())
        text = "words"
        phone.stamp = words
        assertTrue(share.paste())
        expectText("words")
        assertFalse(share.paste())
    }

    @Test
    fun aTextStoppedOnItsWayGoesAgain() = exercise {
        val stops = listOf<() -> Unit>(
            { share.loseFocus() },
            { share.interrupt() },
            { share.forgetCopies() },
            { share.notice("screen_locked"); share.notice("screen_unlocked") },
        )
        text = "words"
        for (stop in stops) {
            val blocked = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            drain = { blocked.complete(Unit); release.await() }
            phone.stamp++
            assertTrue(share.paste())
            blocked.await()
            stop()
            release.complete(Unit)
            assertTrue(share.paste())
            expectText("words")
            assertFalse(share.paste())
        }
    }

    @Test
    fun aCopyFromThereGoesBackWhenAnEarlierPasteIsStillOnItsWay() = exercise {
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "here"
        assertTrue(share.paste())
        blocked.await()
        share.receive(RemoteDesktopClipboardPart(1, 0, 1, "there"))
        release.complete(Unit)
        expectText("here")
        assertTrue(share.paste())
        expectText("there")
        assertFalse(share.paste())
    }

    @Test
    fun aCopyTheSystemDropsIsPastedThereUntilSomethingElseIsCopiedHere() = exercise {
        dropsWrites = true
        val copies = listOf<suspend () -> Unit>(
            { share.receive(RemoteDesktopClipboardPart(1, 0, 1, "there")) },
            {
                offer(7)
                clip.write(ClipFrame(ClipFrame.CONTENT, 7, 0, png).encode())
                while (writes == 0) delay(1)
            },
        )
        for (copy in copies) {
            text = "here"
            phone.stamp++
            copy()
            assertFalse(share.paste(physical = true))
            assertFalse(share.paste())
            text = "newer"
            phone.stamp++
            assertTrue(share.paste())
            expectText("newer")
        }
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.DROPPED), notices)
    }

    @Test
    fun onlyPressingCopyOrCutThereOutdatesWhatIsHere() = exercise {
        text = "words"
        val ctrl = listOf(RemoteDesktopModifier.CTRL)
        val others = listOf(
            RemoteDesktopInputEvent.Key("KeyC"),
            RemoteDesktopInputEvent.Key("KeyC", RemoteDesktopKeyAction.UP, ctrl),
            RemoteDesktopInputEvent.Key("KeyA", modifiers = ctrl),
        )
        for (event in others) {
            phone.stamp++
            share.noteInput(event)
            assertTrue(share.paste(physical = true))
            expectText("words")
        }
        for (code in listOf("KeyC", "KeyX")) {
            for (modifier in listOf(RemoteDesktopModifier.CTRL, RemoteDesktopModifier.META)) {
                macHost = modifier == RemoteDesktopModifier.META
                phone.stamp++
                share.noteInput(RemoteDesktopInputEvent.Key(code, modifiers = listOf(modifier)))
                assertFalse(share.paste(physical = true))
                assertTrue(share.paste())
                expectText("words")
            }
        }
    }

    @Test
    fun textWinsOverAnImageAndSensitiveImagesAreNeverOpened() = exercise {
        text = "words"
        assertTrue(share.paste())
        assertEquals(JsonPrimitive("words"), controlMessage()["text"])
        text = ""
        phone.stamp++
        sensitive = true
        assertFalse(share.paste())
        assertEquals(0, reads)
        assertTrue(clip.events.tryReceive().isFailure)
    }

    @Test
    fun changedFocusStoresInsteadOfPastingButMovesAreHarmless() = exercise {
        val events = listOf(
            RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK),
            RemoteDesktopInputEvent.Key("KeyA"), RemoteDesktopInputEvent.Text("input"),
            RemoteDesktopInputEvent.MouseMove(0.5, 0.5),
            RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP),
            RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP),
        )
        for ((index, event) in events.withIndex()) {
            val gate = CompletableDeferred<ByteArray>()
            load = { gate.await() }
            phone.stamp++
            val id = 2L * index + 1
            assertTrue(share.paste())
            share.noteInput(event)
            session.send(RemoteDesktopViewerToHostControl.Input(event))
            assertEquals(JsonPrimitive("input"), controlMessage()["type"])
            gate.complete(png)
            val frame = next(ClipFrame.OFFER, id)
            assertEquals(JsonPrimitive("clipboard.target"), controlMessage()["type"])
            assertEquals(index >= 3, frame.paste)
            clip.write(ClipFrame(ClipFrame.WANT, id).encode())
            next(ClipFrame.CONTENT, id)
            receipt(id, if (frame.paste) "pasted" else "stored")
        }
        assertEquals(List(3) { RemoteDesktopClipboardShare.Notice.IMAGE_STORED }, notices)
    }

    @Test
    fun realStreamReplacesOffersAndVerifiesBytesBeforePublishingWithoutEcho() = exercise {
        offer(7)
        clip.write(ClipFrame.offer(8, image, png.size, false).encode())
        next(ClipFrame.CANCEL, 7)
        next(ClipFrame.WANT, 8)
        clip.write(ClipFrame(ClipFrame.CONTENT, 7, 0, png).encode())
        clip.write(ClipFrame(ClipFrame.CONTENT, 8, 0, png.copyOf().also { it[19] = 2 }).encode())
        next(ClipFrame.CANCEL, 8)
        assertEquals(0, writes)
        offer(9)
        clip.write(ClipFrame(ClipFrame.CONTENT, 9, 0, png).encode())
        while (received == null) delay(1)
        assertArrayEquals(png, received)
        assertFalse(share.paste())
        assertEquals(0, reads)
        assertTrue(notices.isEmpty())
    }

    @Test
    fun localChangesDuringDownloadKeepNewCopiesAndClears() = exercise {
        for ((index, change) in listOf("words", "image", "clear", "private", "unreadable").withIndex()) {
            val id = 10L + index
            offer(id)
            clip.write(ClipFrame(ClipFrame.CONTENT, id, 0, png.copyOf(20)).encode())
            phone.stamp++
            empty = change == "clear"
            sensitive = change == "private"
            readable = change != "unreadable"
            text = if (change == "words") "local" else ""
            clip.write(ClipFrame(ClipFrame.CONTENT, id, 20, png.copyOfRange(20, png.size)).encode())
            next(ClipFrame.CANCEL, id)
            assertNull(received, change)
            assertEquals(0, writes, change)
        }
        clip.write(ClipFrame.offer(20, image, png.size, false).encode())
        next(ClipFrame.CANCEL, 20)
        readable = true
        empty = true
        offer(21)
        clip.write(ClipFrame(ClipFrame.CONTENT, 21, 0, png).encode())
        while (received == null) delay(1)
        assertArrayEquals(png, received)
    }

    @Test
    fun localChangeAfterStagingDiscardsOnlyTheLateFile(@TempDir cache: File) = exercise {
        val files = RemoteDesktopImageFiles(cache)
        cacheFiles = files
        val directory = File(cache, "rd-clipboard")
        assertTrue(files.write(image, png, { true }) { true })
        val previous = directory.listFiles()!!.single()
        offer(30)
        beforePublish = {
            assertEquals(2, directory.listFiles()!!.size)
            phone.stamp++
        }
        clip.write(ClipFrame(ClipFrame.CONTENT, 30, 0, png).encode())
        next(ClipFrame.CANCEL, 30)
        assertNull(received)
        assertEquals(listOf(previous), directory.listFiles()!!.toList())
        assertTrue(share.paste())
        next(ClipFrame.OFFER, 1)
        share.cancelImage()
        next(ClipFrame.CANCEL, 1)
        beforePublish = {}
        offer(31)
        clip.write(ClipFrame(ClipFrame.CONTENT, 31, 0, png).encode())
        while (received == null || previous.exists()) delay(1)
        assertArrayEquals(png, received)
    }

    @Test
    fun pasteDuringCleanupDoesNotEchoThePublishedImage() = exercise {
        val gate = CompletableDeferred<Unit>()
        cleanup = gate
        offer(40)
        clip.write(ClipFrame(ClipFrame.CONTENT, 40, 0, png).encode())
        while (received == null) delay(1)
        try {
            assertFalse(share.paste())
            assertEquals(0, reads)
            assertTrue(control.events.tryReceive().isFailure)
            assertTrue(clip.events.tryReceive().isFailure)
        } finally {
            gate.complete(Unit)
        }
        while (cleanup != null) delay(1)
        offer(41)
        assertEquals(0, reads)
    }

    @Test
    fun firstFrameAndPngUseTheRealPasteAndTransferPath(@TempDir cache: File) = exercise {
        val files = RemoteDesktopImageFiles(cache)
        val jpeg = byteArrayOf(-1, -40, -1, -64, 0, 11, 8, 0, 1, 0, 2, 1, 1, 17, 0, -1, -39)
        val codec = object : ClipPhotoCodec {
            override fun inspect(file: File) =
                if (file.length() == png.size.toLong()) ClipSource(1, 1, 1) else ClipSource(1, 2, 6)

            override fun encodeFirstFrame(source: File, output: File, info: ClipSource, target: ClipJpeg): Boolean {
                assertEquals(ClipJpeg(2, 1, 90), target)
                output.writeBytes(jpeg)
                return true
            }
        }
        for ((index, expected) in listOf(png, jpeg).withIndex()) {
            phone.stamp++
            val source = if (index == 0) png else byteArrayOf(7)
            load = { files.read(codec) { source.inputStream() } }
            assertTrue(share.paste())
            val id = 1L + 2L * index
            val offer = next(ClipFrame.OFFER, id)
            assertEquals(if (index == 0) image else ClipImage("image/jpeg", 2, 1), offer.image())
            clip.write(ClipFrame(ClipFrame.WANT, id).encode())
            assertArrayEquals(expected, next(ClipFrame.CONTENT, id).data)
            receipt(id, "pasted")
        }
        assertTrue(cache.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun incomingProgressAndCancellationDiscardPartialBytes() = exercise {
        val bytes = png.copyOf(100)
        offer(23, bytes)
        clip.write(ClipFrame(ClipFrame.CONTENT, 23, 0, bytes.copyOf(37)).encode())
        while (progress != 37) delay(2)
        share.cancelImage()
        next(ClipFrame.CANCEL, 23)
        clip.write(ClipFrame(ClipFrame.CONTENT, 23, 37, bytes.copyOfRange(37, 100)).encode())
        offer(24)
        assertEquals(0, writes)
        assertNull(progress)
    }

    @Test
    fun sharedCancellationVectorsOverMux() = exercise {
        val file = File("../../../src/shared/remote/rd-clip-vectors.json")
        for (row in Json.parseToJsonElement(file.readText()).jsonArray.map { it.jsonObject }) {
            val offers = row["offers"]?.jsonArray ?: continue
            val cancelled = row.getValue("cancelled").jsonArray.map { it.jsonPrimitive.content.toLong() }
            val observed = mutableListOf<Long>()
            for ((index, item) in offers.withIndex()) {
                val id = item.jsonPrimitive.content.toLong()
                clip.write(ClipFrame.offer(id, image, png.size, false).encode())
                if (index > 0) observed += next(ClipFrame.CANCEL, cancelled[index - 1]).id
                next(ClipFrame.WANT, id)
            }
            for (chunk in row.getValue("chunks").jsonArray) {
                clip.write(checkNotNull(HexCodec.decodeOrNull(chunk.jsonPrimitive.content)))
            }
            for (id in cancelled.drop(observed.size)) observed += next(ClipFrame.CANCEL, id).id
            assertEquals(cancelled, observed)
            assertEquals(0, writes)
        }
    }

    @Test
    fun imageBodiesStayWithinTheFrameLimit() = exercise {
        load = { png.copyOf(CLIP_PART * 2 + 1) }
        assertTrue(share.paste())
        next(ClipFrame.OFFER, 1)
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        for (size in listOf(CLIP_PART, CLIP_PART, 1)) assertEquals(size, next(ClipFrame.CONTENT, 1).data.size)
        receipt(1, "pasted")
        assertFalse(share.paste())
    }

    private suspend fun startSingleFrame(consumeOffer: Boolean = true) {
        assertTrue(share.paste())
        assertEquals(JsonPrimitive("clipboard.target"), controlMessage()["type"])
        if (consumeOffer) {
            next(ClipFrame.OFFER, 1)
        } else {
            val bytes = (clip.events.receive() as MuxStreamEvent.Data).data
            assertEquals(ClipFrame.OFFER, decoder.push(bytes).single().kind)
        }
        assertNull(progress)
    }

    private suspend fun retrySingleFrame() {
        assertTrue(share.paste())
        assertEquals(JsonPrimitive("clipboard.target"), controlMessage()["type"])
        assertTrue(next(ClipFrame.OFFER, 3).paste)
        clip.write(ClipFrame(ClipFrame.WANT, 3).encode())
        assertArrayEquals(png, next(ClipFrame.CONTENT, 3).data)
        receipt(3, "pasted")
        assertFalse(share.paste())
        assertTrue(clip.events.tryReceive().isFailure)
        assertFalse(video.isClosed)
        assertFalse(control.isClosed)
        assertFalse(session.isClosed)
    }

    @Test
    fun progressWaitsAtNinetyNineForTheMatchingReceipt() = exercise {
        startSingleFrame()
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        assertArrayEquals(png, next(ClipFrame.CONTENT, 1).data)
        while (progress == null) delay(5)
        assertEquals(99, progress)
        receipt(2, "pasted")
        receipt(null, "stored")
        assertEquals(99, progress)
        assertTrue(notices.isEmpty())
        receipt(1, "pasted")
        assertNull(progress)
        assertFalse(share.paste())
    }

    @Test
    fun receiptDuringFinalSendWaitsForItsReturn() = exercise {
        startSingleFrame()
        val release = CountDownLatch(1)
        afterSend = { check(release.await(5, TimeUnit.SECONDS)) }
        try {
            clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
            assertArrayEquals(png, next(ClipFrame.CONTENT, 1).data)
            receipt(1, "stored")
            assertTrue(notices.isEmpty())
        } finally {
            release.countDown()
        }
        while (notices.isEmpty()) delay(1)
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.IMAGE_STORED), notices)
        assertFalse(share.paste())
    }

    @Test
    fun clickDuringBlockedContentReplacesOnlyThePasteOffer() = exercise {
        startSingleFrame()
        val waiting = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { if (waiting.complete(Unit)) release.await() }
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        waiting.await()
        share.noteInput(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
        share.noteInput(RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP))
        share.noteInput(RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP))
        assertTrue(clip.events.tryReceive().isFailure)
        share.noteInput(RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOWN))
        share.loseFocus()
        next(ClipFrame.CANCEL, 1)
        release.complete(Unit)
        assertEquals(jsonObj("type" to "clipboard.target", "id" to 3), controlMessage())
        assertFalse(next(ClipFrame.OFFER, 3).paste)
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode() + ClipFrame(ClipFrame.WANT, 3).encode())
        assertArrayEquals(png, next(ClipFrame.CONTENT, 3).data)
        receipt(3, "stored")
        assertFalse(share.paste())
        assertEquals(1, reads)
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.IMAGE_STORED), notices)
    }

    @Test
    fun cancelledFinalFrameLeavesTheDrainWait() = exercise {
        startSingleFrame()
        val entered = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        val exited = CompletableDeferred<Unit>()
        drain = {
            if (entered.complete(Unit)) {
                try { resume.await() } finally { exited.complete(Unit) }
            }
        }
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        entered.await()
        while (progress == null) delay(5)
        receipt(1, "stored")
        assertTrue(notices.isEmpty())
        assertEquals(0, progress)
        share.cancelImage()
        exited.await()
        resume.complete(Unit)
        next(ClipFrame.CANCEL, 1)
        assertNull(progress)
        retrySingleFrame()
    }

    @Test
    fun interruptedFinalFrameCannotSpendRestoredCredit() =
        exercise(window = ClipFrame.offer(1, image, png.size, true).encode().size) {
            startSingleFrame(consumeOffer = false)
            clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
            while (progress == null) delay(5)
            active = false
            share.interrupt()
            active = true
            clip.grantCredit(CLIP_WINDOW)
            next(ClipFrame.CANCEL, 1)
            retrySingleFrame()
        }

    @Test
    fun shortCreditWaitsForAWholeFinalFrame() = exercise(window = 120) {
        startSingleFrame(consumeOffer = false)
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        while (progress == null) delay(5)
        share.cancelImage()
        clip.grantCredit(CLIP_WINDOW)
        next(ClipFrame.CANCEL, 1)
        assertFalse(clip.isClosed)
        retrySingleFrame()
    }

    @Test
    fun cancellingAPartialFinalFrameReopensOnlyImages() = exercise(window = 48) {
        val played = CompletableDeferred<Short>()
        val listener = host.launch {
            checkNotNull(session.audioPath).listen(createOutput = {
                object : RemoteDesktopAudioOutput {
                    override fun decode(payload: ByteArray) = ShortArray(1920) { 800 }
                    override fun play(samples: ShortArray) { played.complete(samples[960]) }
                    override fun reset() = Unit
                    override fun close() = Unit
                }
            })
        }
        val sound = incoming.receive().accept()
        startSingleFrame()
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        val prefix = (clip.events.receive() as MuxStreamEvent.Data).data
        assertTrue(decoder.push(prefix).isEmpty())
        assertEquals(ClipFrame.CONTENT, prefix[1].toInt())
        while (progress == null) delay(5)
        share.cancelImage()
        assertTrue(clip.events.receive() is MuxStreamEvent.Closed)
        val replacement = incoming.receive()
        assertEquals(jsonObj("viewerId" to session.viewerId, "v" to 1), replacement.meta)
        assertEquals("rd/clip", (replacement.target as LaneTarget.Plugin).channel)
        decoder = ClipDecoder()
        clip = replacement.accept(CLIP_WINDOW)
        retrySingleFrame()
        val samples = ByteBuffer.allocate(51)
        repeat(3) { samples.put(1).put(0).putShort(1).putInt(it).putLong(0).put(1) }
        sound.write(samples.array())
        assertEquals(800, played.await().toInt())
        sound.end()
        listener.join()
    }

    @Test
    fun unreadableUriPastesThereOnlyWhileTheTargetIsUnchanged() = exercise {
        var shortcuts = 0
        load = { throw SecurityException() }
        assertTrue(share.paste { shortcuts++ })
        while (reads == 0) delay(1)
        assertEquals(1, shortcuts)
        val gate = CompletableDeferred<ByteArray?>()
        load = { gate.await() }
        assertTrue(share.paste { shortcuts++ })
        while (reads < 2) delay(1)
        share.noteInput(RemoteDesktopInputEvent.Text("new target"))
        gate.complete(null)
        offer(12)
        assertEquals(1, shortcuts)
        assertTrue(control.events.tryReceive().isFailure)
    }

    @Test
    fun oversizeUnavailableAndHostLimitKeepTheNextPasteAvailable() = exercise {
        load = { throw ClipImageTooLarge() }
        assertTrue(share.paste())
        while (notices.isEmpty()) delay(1)
        load = { throw SecurityException() }
        assertTrue(share.paste())
        while (reads < 2) delay(1)
        assertTrue(control.events.tryReceive().isFailure)
        load = { png }
        assertTrue(share.paste())
        val frame = next(ClipFrame.OFFER, 5)
        receipt(frame.id, "large")
        assertEquals(List(2) { RemoteDesktopClipboardShare.Notice.IMAGE_LARGE }, notices)
        clip.write(ClipFrame.offer(12, image, CLIP_MAX_BYTES + 1, false).encode())
        next(ClipFrame.CANCEL, 12)
        assertEquals(0, writes)
    }

    @Test
    fun lockedInactiveAndInterruptedTransfersDoNotResume() = exercise {
        for (locked in listOf(true, false)) {
            assertTrue(share.paste())
            val id = if (locked) 1L else 3L
            next(ClipFrame.OFFER, id)
            if (locked) share.notice("screen_locked") else {
                active = false
                share.interrupt()
            }
            next(ClipFrame.CANCEL, id)
            assertFalse(share.paste())
            clip.write(ClipFrame.offer(8, image, png.size, false).encode())
            next(ClipFrame.CANCEL, 8)
            active = true
            share.notice("screen_unlocked")
            clip.write(ClipFrame(ClipFrame.CONTENT, 8, 0, png).encode())
            receipt(id, "stored")
        }
        assertEquals(0, writes)
        assertTrue(notices.isEmpty())
    }

    /** The same computer again. One drop can reset more than once. */
    private suspend fun reconnect() {
        repeat(2) { share.reset() }
        session.close()
        connect()
    }

    @Test
    fun copyShortcutsMatchTheRemoteHostOs() = exercise {
        macHost = true
        for (code in listOf("KeyC", "KeyX")) {
            text = "mac ctrl $code"
            phone.stamp++
            share.noteInput(RemoteDesktopInputEvent.Key(code, modifiers = listOf(RemoteDesktopModifier.CTRL)))
            assertTrue(share.paste(physical = true))
            expectText(text)

            text = "mac both $code"
            phone.stamp++
            share.noteInput(
                RemoteDesktopInputEvent.Key(
                    code,
                    modifiers = listOf(RemoteDesktopModifier.CTRL, RemoteDesktopModifier.META),
                ),
            )
            assertTrue(share.paste(physical = true))
            expectText(text)

            text = "mac cmd $code"
            phone.stamp++
            share.noteInput(RemoteDesktopInputEvent.Key(code, modifiers = listOf(RemoteDesktopModifier.META)))
            assertFalse(share.paste(physical = true))
        }

        macHost = false
        for (code in listOf("KeyC", "KeyX")) {
            text = "win meta $code"
            phone.stamp++
            share.noteInput(RemoteDesktopInputEvent.Key(code, modifiers = listOf(RemoteDesktopModifier.META)))
            assertTrue(share.paste(physical = true))
            expectText(text)

            text = "win ctrl $code"
            phone.stamp++
            share.noteInput(RemoteDesktopInputEvent.Key(code, modifiers = listOf(RemoteDesktopModifier.CTRL)))
            assertFalse(share.paste(physical = true))
        }

        text = "linux terminal copy"
        phone.stamp++
        share.noteInput(
            RemoteDesktopInputEvent.Key(
                "KeyC",
                modifiers = listOf(RemoteDesktopModifier.CTRL, RemoteDesktopModifier.SHIFT),
            ),
        )
        assertFalse(share.paste(physical = true))
    }

    @Test
    fun theKeyboardKeepsToTheComputersOwnCopyAfterAReconnect() = exercise {
        val ways = listOf<suspend () -> Unit>(
            { share.receive(RemoteDesktopClipboardPart(1, 0, 1, "words")) },
            { share.noteInput(RemoteDesktopInputEvent.Key("KeyC", modifiers = listOf(RemoteDesktopModifier.CTRL))) },
        )
        for (way in ways) {
            text = "words"
            phone.stamp++
            way()
            reconnect()
            assertFalse(share.paste(physical = true))
            assertTrue(share.paste())
            expectText("words")
            reconnect()
            text = "newer"
            phone.stamp++
            assertTrue(share.paste(physical = true))
            expectText("newer")
        }
    }

    @Test
    fun aTextThatMayBeLostWithTheConnectionGoesAgainFromTheKeyboard() = exercise {
        share.receive(RemoteDesktopClipboardPart(1, 0, 1, "older"))
        text = "words"
        phone.stamp++
        assertTrue(share.paste(physical = true))
        expectText("words")
        assertFalse(share.paste(physical = true))
        reconnect()
        assertTrue(share.paste(physical = true))
        expectText("words")
    }

    @Test
    fun aTextCutOffByAReconnectGoesAgainFromTheKeyboard() = exercise {
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "words"
        assertTrue(share.paste(physical = true))
        blocked.await()
        share.reset()
        release.complete(Unit)
        reconnect()
        assertTrue(share.paste(physical = true))
        expectText("words")
        assertFalse(share.paste(physical = true))
        text = "newer"
        phone.stamp++
        assertTrue(share.paste(physical = true))
        expectText("newer")
    }

    @Test
    fun theKeyboardDoesNotSendASharedImageAgainAfterAReconnect() = exercise {
        startSingleFrame()
        clip.write(ClipFrame(ClipFrame.WANT, 1).encode())
        assertArrayEquals(png, next(ClipFrame.CONTENT, 1).data)
        receipt(1, "pasted")
        reconnect()
        assertFalse(share.paste(physical = true))
        assertEquals(1, reads)
        phone.stamp++
        assertTrue(share.paste(physical = true))
        assertEquals(JsonPrimitive("clipboard.target"), controlMessage()["type"])
        assertTrue(next(ClipFrame.OFFER, 3).paste)
    }

    @Test
    fun reconnectAndRouteSwitchCannotCommitAnOldWrite() = exercise {
        repeat(2) { index ->
            val gate = CompletableDeferred<Unit>()
            storing = gate
            stored = false
            val old = session.viewerId
            offer(4)
            clip.write(ClipFrame(ClipFrame.CONTENT, 4, 0, png).encode())
            while (writes <= index) delay(1)
            val previous = session
            if (index == 0) previous.close()
            share.reset()
            connect()
            assertNotEquals(old, session.viewerId)
            gate.complete(Unit)
            while (!stored) delay(1)
            assertNull(received)
            previous.close()
        }
        offer(5)
        clip.write(ClipFrame(ClipFrame.CONTENT, 5, 0, png).encode())
        while (received == null) delay(1)
        assertEquals(3, writes)
    }

    @Test
    fun localChangesDuringTextTransferPreserveNewerPhoneCopyAndOlderState() = exercise {
        for ((index, change) in listOf("words", "image", "clear", "private", "unreadable").withIndex()) {
            val id = 70L + index
            readable = true
            empty = false
            sensitive = false
            text = "before $change"
            phone.stamp++
            share.receive(RemoteDesktopClipboardPart(id, 0, 2, "remote "))
            if (change != "clear" && change != "unreadable") phone.stamp++
            empty = change == "clear"
            sensitive = change == "private"
            readable = change != "unreadable"
            val kept = if (change == "words") "local newer" else text
            text = kept
            share.receive(RemoteDesktopClipboardPart(id, 1, 2, "old"))
            assertEquals(kept, text, change)
            assertTrue(notices.isEmpty(), change)
        }

        readable = true
        empty = false
        sensitive = false
        text = "before clean"
        phone.stamp++
        share.receive(RemoteDesktopClipboardPart(80, 0, 2, "clean "))
        share.receive(RemoteDesktopClipboardPart(80, 1, 2, "remote"))
        assertEquals("clean remote", text)

        // Combined with older (dropped writes) and host-OS copy shortcut rules on macOS.
        dropsWrites = true
        macHost = true
        text = "stale here"
        phone.stamp++
        share.receive(RemoteDesktopClipboardPart(81, 0, 1, "from mac"))
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.DROPPED), notices)
        assertFalse(share.paste())
        assertFalse(share.paste(physical = true))

        share.receive(RemoteDesktopClipboardPart(82, 0, 2, "stale "))
        text = "phone newer"
        phone.stamp++
        share.receive(RemoteDesktopClipboardPart(82, 1, 2, "mac"))
        assertEquals("phone newer", text)
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.DROPPED), notices)

        share.noteInput(RemoteDesktopInputEvent.Key("KeyC", modifiers = listOf(RemoteDesktopModifier.CTRL)))
        assertTrue(share.paste(physical = true))
        expectText("phone newer")

        text = "phone next"
        phone.stamp++
        share.noteInput(RemoteDesktopInputEvent.Key("KeyC", modifiers = listOf(RemoteDesktopModifier.META)))
        assertFalse(share.paste(physical = true))
    }
}
