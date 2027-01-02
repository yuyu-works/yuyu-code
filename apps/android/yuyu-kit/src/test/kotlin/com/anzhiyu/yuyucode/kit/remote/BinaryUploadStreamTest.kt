package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.addAttachment
import com.anzhiyu.yuyucode.kit.core.BINARY_UPLOAD_REF_KEY
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.binaryUploadRef
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import java.io.ByteArrayOutputStream
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

/**
 * End-to-end tests for channel binary upload streams (`stream.open` -> chunked `Bytes` frames ->
 * `stream.end` -> `{"$stream": id}` request substitution) and `HostClient.addAttachment`.
 */
class BinaryUploadStreamTest {

    private val testClient = ClientInfo(kind = "android", version = "0.0.9", platform = "android 15", account = "acct_1")

    private fun testHost(hostKey: NoiseKeyPair, addr: DirectAddress): KnownHost = KnownHost(
        name = "Test Mac",
        publicKey = hostKey.publicKey,
        addresses = listOf(addr),
        platform = "darwin",
        version = "0.1.25",
    )

    private fun welcomeJson(
        resumeToken: String? = "resume_tok_1",
        resumedRequest: Int? = null,
        features: List<String> = listOf(BYTES_FEATURE),
    ): JsonObject {
        val map = LinkedHashMap<String, JsonElement>()
        map["type"] = JsonPrimitive("welcome")
        map["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
        map["host"] = jsonObj("name" to "Test Mac", "platform" to "darwin", "version" to "0.1.25")
        map["features"] = JsonArray(features.map { JsonPrimitive(it) })
        map["terminal"] = JsonPrimitive(true)
        map["addresses"] = JsonArray(emptyList())
        map["account"] = JsonPrimitive("acct_1")
        if (resumeToken != null) map["resume"] = JsonPrimitive(resumeToken)
        if (resumedRequest != null) map["resumed"] = jsonObj("request" to resumedRequest)
        return JsonObject(map)
    }

    private suspend fun acceptHostHandshake(
        serverTransport: Transport,
        hostKey: NoiseKeyPair,
    ): NoiseChannel {
        val hs = NoiseHandshake(
            pattern = NoisePattern.IK,
            role = NoiseHandshake.Role.Responder { true },
            staticKey = hostKey,
        )
        hs.readMessage(serverTransport.receive())
        serverTransport.send(hs.writeMessage())
        return NoiseChannel(hs.split())
    }

    private fun sendJson(transport: Transport, channel: NoiseChannel, payload: JsonObject) {
        for (frame in channel.seal(NoiseChannel.Message.Json(payload))) {
            transport.send(frame)
        }
    }

    private fun makePngPayload(totalBytes: Int): ByteArray {
        val header = byteArrayOf(
            0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        )
        return ByteArray(totalBytes) { i ->
            if (i < header.size) header[i] else ((i * 29 + 13) and 0xFF).toByte()
        }
    }

    private fun makeJpegPayload(totalBytes: Int): ByteArray {
        val header = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())
        return ByteArray(totalBytes) { i ->
            if (i < header.size) header[i] else ((i * 17 + 5) and 0xFF).toByte()
        }
    }

    /**
     * Minimal host-side upload assembler mirroring `kettu/src/remote-host/uploads.ts` and
     * `server.ts` (`isDeviceStream`, strictly ascending odd IDs, exact byte counts, and `$stream`
     * claim validation).
     */
    internal class MockHostUploads {
        data class Entry(
            val stream: UInt,
            val expectedSize: Int,
            val chunks: MutableList<ByteArray> = mutableListOf(),
            val buffer: ByteArrayOutputStream = ByteArrayOutputStream(),
            var ended: Boolean = false,
            var claimed: Boolean = false,
        )

        var lastId: Long = 0L
        val entries = LinkedHashMap<UInt, Entry>()
        val cancelledStreams = Collections.synchronizedList(mutableListOf<UInt>())
        val wireOrder = Collections.synchronizedList(mutableListOf<String>())

        fun open(stream: Long, size: Int) {
            assertTrue(stream > 0 && stream <= 0xFFFFFFFFL && stream % 2L == 1L, "Stream ID must be an odd 32-bit unsigned int: $stream")
            assertTrue(stream > lastId, "Stream ID $stream must be strictly greater than last ID $lastId")
            assertTrue(size >= 0, "Stream size must be non-negative: $size")
            lastId = stream
            val sid = stream.toUInt()
            entries[sid] = Entry(stream = sid, expectedSize = size)
            wireOrder.add("stream.open:$stream:$size")
        }

        fun bytes(stream: UInt, data: ByteArray) {
            val entry = entries[stream] ?: error("Received bytes for unknown stream $stream")
            assertFalse(entry.ended, "Received bytes after stream.end for stream $stream")
            assertTrue(data.size <= RemoteChannel.BYTES_PER_FRAME, "Chunk exceeds BYTES_PER_FRAME: ${data.size}")
            entry.chunks.add(data.copyOf())
            entry.buffer.write(data)
            assertTrue(entry.buffer.size() <= entry.expectedSize, "Received more bytes than declared size")
            wireOrder.add("bytes:${stream.toLong()}:${data.size}")
        }

        fun end(stream: UInt) {
            val entry = entries[stream] ?: error("Received stream.end for unknown stream $stream")
            assertFalse(entry.ended, "Duplicate stream.end for stream $stream")
            assertEquals(entry.expectedSize, entry.buffer.size(), "Ended stream byte count mismatch")
            entry.ended = true
            wireOrder.add("stream.end:${stream.toLong()}")
        }

        fun cancel(stream: UInt) {
            cancelledStreams.add(stream)
            entries.remove(stream)
            wireOrder.add("stream.cancel:${stream.toLong()}")
        }

        fun claim(ref: JsonElement?): Pair<UInt, ByteArray> {
            val obj = ref as? JsonObject
                ?: error("Expected {\"\$stream\": id} object, but received: $ref")
            assertEquals(setOf("\$stream"), obj.keys, "Upload ref must contain only \$stream key")
            val id = obj.long("\$stream") ?: error("Upload ref \$stream must be numeric: $obj")
            val sid = id.toUInt()
            val entry = entries[sid] ?: error("Stream $sid not found for claim")
            assertTrue(entry.ended, "Request claimed stream $sid before stream.end")
            assertFalse(entry.claimed, "Stream $sid claimed more than once")
            entry.claimed = true
            return sid to entry.buffer.toByteArray()
        }
    }

    @Test
    fun `binary upload stream frames multi-chunk payload with stream open, chunked Bytes, stream end, and stream ref`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.1", 42420)
        val payloadSize = RemoteChannel.BYTES_PER_FRAME * 2 + 137
        val pngBytes = makePngPayload(payloadSize)
        val uploads = MockHostUploads()
        val receivedRequest = CompletableDeferred<JsonObject>()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        assertEquals("hello", hello.value.str("type"))
                        sendJson(sMem, ch, welcomeJson())
                        while (true) {
                            when (val msg = ch.open(sMem.receive())) {
                                is NoiseChannel.Message.Bytes -> uploads.bytes(msg.stream, msg.data)
                                is NoiseChannel.Message.Json -> {
                                    val obj = msg.value.jsonObject
                                    when (obj.str("type")) {
                                        "stream.open" -> uploads.open(obj.long("stream")!!, obj.int("size")!!)
                                        "stream.end" -> uploads.end(obj.long("stream")!!.toUInt())
                                        "request" -> {
                                            uploads.wireOrder.add("request:${obj.str("method")}")
                                            receivedRequest.complete(obj)
                                            val params = obj["params"]!!.jsonObject
                                            val source = params["source"]!!.jsonObject
                                            val (_, assembled) = uploads.claim(source["bytes"])
                                            sendJson(
                                                sMem,
                                                ch,
                                                jsonObj(
                                                    "type" to "response",
                                                    "id" to obj.int("id")!!,
                                                    "result" to jsonObj(
                                                        "id" to "att-png-1",
                                                        "type" to "image",
                                                        "name" to source.str("name")!!,
                                                        "mimeType" to source.str("mimeType")!!,
                                                        "size" to assembled.size,
                                                    ),
                                                ),
                                            )
                                        }
                                        "ping" -> sendJson(sMem, ch, pongMessage())
                                    }
                                }
                                null -> Unit
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }

            val client = HostClient(channel)
            val attachment = withTimeout(5_000L) {
                client.addAttachment(
                    bytes = pngBytes,
                    mimeType = "image/png",
                    name = "Screenshot_20261127.png",
                    thumb = null,
                )
            }

            assertEquals("att-png-1", attachment.id)
            assertEquals("image", attachment.type)
            assertEquals("image/png", attachment.mimeType)
            assertEquals("Screenshot_20261127.png", attachment.name)
            assertEquals(payloadSize.toLong(), attachment.size)

            val req = receivedRequest.await()
            assertEquals("attachments.add", req.str("method"))
            val params = req["params"]!!.jsonObject
            assertEquals(JsonNull, params["thumb"])
            val source = params["source"]!!.jsonObject
            assertEquals(jsonObj("\$stream" to 1L), source["bytes"])
            assertEquals("image/png", source.str("mimeType"))
            assertEquals("Screenshot_20261127.png", source.str("name"))

            val streamEntry = uploads.entries[1U]
            assertNotNull(streamEntry)
            assertEquals(
                listOf(RemoteChannel.BYTES_PER_FRAME, RemoteChannel.BYTES_PER_FRAME, 137),
                streamEntry!!.chunks.map { it.size },
            )
            assertArrayEquals(pngBytes, streamEntry.buffer.toByteArray())
            assertEquals(
                listOf(
                    "stream.open:1:$payloadSize",
                    "bytes:1:${RemoteChannel.BYTES_PER_FRAME}",
                    "bytes:1:${RemoteChannel.BYTES_PER_FRAME}",
                    "bytes:1:137",
                    "stream.end:1",
                    "request:attachments.add",
                ),
                uploads.wireOrder,
            )
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `HostClient addAttachment handles PNG and JPEG uploads with ascending odd stream IDs and optional thumb`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.2", 42420)
        val pngBytes = makePngPayload(4096)
        val jpegBytes = makeJpegPayload(8192)
        val jpegThumb = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
        val uploads = MockHostUploads()
        val claimedPayloads = Collections.synchronizedList(mutableListOf<Triple<UInt, String, ByteArray>>())
        val receivedThumbs = Collections.synchronizedList(mutableListOf<JsonElement?>())
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson())
                        var seq = 0
                        while (true) {
                            when (val msg = ch.open(sMem.receive())) {
                                is NoiseChannel.Message.Bytes -> uploads.bytes(msg.stream, msg.data)
                                is NoiseChannel.Message.Json -> {
                                    val obj = msg.value.jsonObject
                                    when (obj.str("type")) {
                                        "stream.open" -> uploads.open(obj.long("stream")!!, obj.int("size")!!)
                                        "stream.end" -> uploads.end(obj.long("stream")!!.toUInt())
                                        "request" -> {
                                            seq++
                                            val params = obj["params"]!!.jsonObject
                                            val source = params["source"]!!.jsonObject
                                            val (sid, bytes) = uploads.claim(source["bytes"])
                                            val mimeType = source.str("mimeType")!!
                                            claimedPayloads.add(Triple(sid, mimeType, bytes))
                                            receivedThumbs.add(params["thumb"])
                                            sendJson(
                                                sMem,
                                                ch,
                                                jsonObj(
                                                    "type" to "response",
                                                    "id" to obj.int("id")!!,
                                                    "result" to jsonObj(
                                                        "id" to "att-$seq",
                                                        "type" to "image",
                                                        "name" to source.str("name")!!,
                                                        "mimeType" to mimeType,
                                                        "size" to bytes.size,
                                                        "thumb" to params["thumb"],
                                                    ),
                                                ),
                                            )
                                        }
                                        "ping" -> sendJson(sMem, ch, pongMessage())
                                    }
                                }
                                null -> Unit
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }

            val client = HostClient(channel)
            val pngAtt = withTimeout(3_000L) {
                client.addAttachment(pngBytes, "image/png", "screenshot.png", thumb = null)
            }
            val jpegAtt = withTimeout(3_000L) {
                client.addAttachment(jpegBytes, "image/jpeg", "photo.jpg", thumb = jpegThumb)
            }

            assertEquals("att-1", pngAtt.id)
            assertNull(pngAtt.thumb)
            assertEquals("att-2", jpegAtt.id)
            assertEquals(jpegThumb, jpegAtt.thumb)

            assertEquals(2, claimedPayloads.size)
            assertEquals(1U, claimedPayloads[0].first)
            assertEquals("image/png", claimedPayloads[0].second)
            assertArrayEquals(pngBytes, claimedPayloads[0].third)

            assertEquals(3U, claimedPayloads[1].first)
            assertEquals("image/jpeg", claimedPayloads[1].second)
            assertArrayEquals(jpegBytes, claimedPayloads[1].third)

            assertEquals(JsonNull, receivedThumbs[0])
            assertEquals(JsonPrimitive(jpegThumb), receivedThumbs[1])
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `binary upload placeholder does not collide with filenames matching upload keys`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.3", 42420)
        val payload = makePngPayload(128)
        val trickyName = "$BINARY_UPLOAD_REF_KEY:bytes"
        val uploads = MockHostUploads()
        val receivedName = CompletableDeferred<String>()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson())
                        while (true) {
                            when (val msg = ch.open(sMem.receive())) {
                                is NoiseChannel.Message.Bytes -> uploads.bytes(msg.stream, msg.data)
                                is NoiseChannel.Message.Json -> {
                                    val obj = msg.value.jsonObject
                                    when (obj.str("type")) {
                                        "stream.open" -> uploads.open(obj.long("stream")!!, obj.int("size")!!)
                                        "stream.end" -> uploads.end(obj.long("stream")!!.toUInt())
                                        "request" -> {
                                            val source = obj["params"]!!.jsonObject["source"]!!.jsonObject
                                            uploads.claim(source["bytes"])
                                            val name = source.str("name")!!
                                            receivedName.complete(name)
                                            sendJson(
                                                sMem,
                                                ch,
                                                jsonObj(
                                                    "type" to "response",
                                                    "id" to obj.int("id")!!,
                                                    "result" to jsonObj(
                                                        "id" to "att-tricky",
                                                        "type" to "image",
                                                        "name" to name,
                                                        "mimeType" to "image/png",
                                                        "size" to payload.size,
                                                    ),
                                                ),
                                            )
                                        }
                                        "ping" -> sendJson(sMem, ch, pongMessage())
                                    }
                                }
                                null -> Unit
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val att = withTimeout(3_000L) {
                HostClient(channel).addAttachment(payload, "image/png", trickyName, null)
            }
            assertEquals(trickyName, att.name)
            assertEquals(trickyName, receivedName.await())
            assertEquals(1, uploads.entries.size)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `zero-byte binary upload emits stream open size 0 and stream end with no byte frames`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.4", 42420)
        val uploads = MockHostUploads()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson())
                        while (true) {
                            when (val msg = ch.open(sMem.receive())) {
                                is NoiseChannel.Message.Bytes -> uploads.bytes(msg.stream, msg.data)
                                is NoiseChannel.Message.Json -> {
                                    val obj = msg.value.jsonObject
                                    when (obj.str("type")) {
                                        "stream.open" -> uploads.open(obj.long("stream")!!, obj.int("size")!!)
                                        "stream.end" -> uploads.end(obj.long("stream")!!.toUInt())
                                        "request" -> {
                                            uploads.wireOrder.add("request:${obj.str("method")}")
                                            val source = obj["params"]!!.jsonObject["source"]!!.jsonObject
                                            val (_, bytes) = uploads.claim(source["bytes"])
                                            sendJson(
                                                sMem,
                                                ch,
                                                jsonObj(
                                                    "type" to "response",
                                                    "id" to obj.int("id")!!,
                                                    "result" to jsonObj("size" to bytes.size),
                                                ),
                                            )
                                        }
                                        "ping" -> sendJson(sMem, ch, pongMessage())
                                    }
                                }
                                null -> Unit
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val result = withTimeout(3_000L) {
                channel.request(
                    method = "files.upload",
                    params = jsonObj("source" to jsonObj("bytes" to binaryUploadRef("bytes"))),
                    binaryUploads = mapOf("bytes" to ByteArray(0)),
                )
            }
            assertEquals(0, result?.int("size"))
            assertEquals(
                listOf("stream.open:1:0", "stream.end:1", "request:files.upload"),
                uploads.wireOrder,
            )
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `upload exceeding MAX_UPLOAD_BYTES fails locally with invalid_params without opening stream`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.5", 42420)
        val openCount = AtomicInteger(0)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson())
                        while (true) {
                            val msg = ch.open(sMem.receive())
                            if (msg is NoiseChannel.Message.Json && msg.value.str("type") == "stream.open") {
                                openCount.incrementAndGet()
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val oversized = ByteArray(MAX_UPLOAD_BYTES + 1)
            val err = runCatching {
                HostClient(channel).addAttachment(oversized, "image/png", "huge.png", null)
            }.exceptionOrNull()
            assertTrue(err is HostRpcException, "Expected HostRpcException, got $err")
            assertEquals("invalid_params", (err as HostRpcException).code)
            delay(50L)
            assertEquals(0, openCount.get(), "Oversized upload must not send stream.open")
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `host stream cancel rejects addAttachment cleanly with host error`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.6", 42420)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson())
                        while (true) {
                            val msg = ch.open(sMem.receive())
                            if (msg is NoiseChannel.Message.Json && msg.value.str("type") == "stream.open") {
                                val stream = msg.value.long("stream")!!
                                sendJson(
                                    sMem,
                                    ch,
                                    jsonObj(
                                        "type" to "stream.cancel",
                                        "stream" to stream,
                                        "error" to jsonObj("code" to "busy", "message" to "Too many uploads in progress"),
                                    ),
                                )
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val err = withTimeout(3_000L) {
                runCatching {
                    HostClient(channel).addAttachment(makePngPayload(RemoteChannel.BYTES_PER_FRAME + 32), "image/png", "busy.png", null)
                }.exceptionOrNull()
            }
            assertTrue(err is HostRpcException, "Expected HostRpcException, got $err")
            assertEquals("busy", (err as HostRpcException).code)
            assertEquals("Too many uploads in progress", err.message)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `disconnect during non-resumable upload fails call cleanly without hanging`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.7", 42420)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())
        val connectedOnce = AtomicInteger(0)

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(backoffMs = 500L, maxBackoffMs = 500L),
            connect = {
                if (connectedOnce.incrementAndGet() > 1) throw java.io.IOException("host gone")
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        // No resume token -> disconnect ends session immediately.
                        sendJson(sMem, ch, welcomeJson(resumeToken = null))
                        while (true) {
                            val msg = ch.open(sMem.receive())
                            if (msg is NoiseChannel.Message.Bytes) {
                                // Drop transport mid-upload before stream.end arrives.
                                sMem.close()
                                break
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val err = withTimeout(3_000L) {
                runCatching {
                    HostClient(channel).addAttachment(
                        bytes = makePngPayload(RemoteChannel.BYTES_PER_FRAME * 2 + 10),
                        mimeType = "image/png",
                        name = "drop.png",
                        thumb = null,
                    )
                }.exceptionOrNull()
            }
            assertTrue(err is HostRpcException, "Expected HostRpcException, got $err")
            assertEquals("host_restarted", (err as HostRpcException).code)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `cancelling in-flight upload sends stream cancel to host`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.8", 42420)
        val firstChunkSent = CompletableDeferred<Unit>()
        val releaseDrain = CompletableDeferred<Unit>()
        val hostSawCancel = CompletableDeferred<Long>()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            connect = {
                val (cMem, sMem) = MemoryTransport.pair()
                val gatedTransport = object : Transport by cMem {
                    override suspend fun drained(below: Int) {
                        firstChunkSent.complete(Unit)
                        releaseDrain.await()
                    }
                }
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson())
                        while (true) {
                            val msg = ch.open(sMem.receive())
                            if (msg is NoiseChannel.Message.Json && msg.value.str("type") == "stream.cancel") {
                                hostSawCancel.complete(msg.value.long("stream")!!)
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                gatedTransport
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val uploadJob = async(Dispatchers.Default) {
                HostClient(channel).addAttachment(
                    bytes = makePngPayload(RemoteChannel.BYTES_PER_FRAME * 2 + 50),
                    mimeType = "image/png",
                    name = "cancel.png",
                    thumb = null,
                )
            }
            withTimeout(3_000L) { firstChunkSent.await() }
            uploadJob.cancel(CancellationException("user cancelled"))
            uploadJob.join()

            assertEquals(1L, withTimeout(3_000L) { hostSawCancel.await() })
            releaseDrain.complete(Unit)
        } finally {
            releaseDrain.complete(Unit)
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `resumable reconnect replays interrupted upload with strictly larger odd stream ID`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("192.168.10.9", 42420)
        val payload = makeJpegPayload(RemoteChannel.BYTES_PER_FRAME + 256)
        val uploads = MockHostUploads()
        val attempts = AtomicInteger(0)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = testHost(hostKey, addr),
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(backoffMs = 30L, maxBackoffMs = 60L),
            connect = {
                val idx = attempts.incrementAndGet()
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        val resumed = if (hello.value.obj("resume") != null) 0 else null
                        sendJson(sMem, ch, welcomeJson(resumeToken = "tok_$idx", resumedRequest = resumed))
                        while (true) {
                            when (val msg = ch.open(sMem.receive())) {
                                is NoiseChannel.Message.Bytes -> {
                                    uploads.bytes(msg.stream, msg.data)
                                    if (idx == 1) {
                                        // Simulate drop mid-upload; host discards unfinished stream 1.
                                        uploads.entries.remove(msg.stream)
                                        sMem.close()
                                        break
                                    }
                                }
                                is NoiseChannel.Message.Json -> {
                                    val obj = msg.value.jsonObject
                                    when (obj.str("type")) {
                                        "stream.open" -> uploads.open(obj.long("stream")!!, obj.int("size")!!)
                                        "stream.end" -> uploads.end(obj.long("stream")!!.toUInt())
                                        "request" -> {
                                            val source = obj["params"]!!.jsonObject["source"]!!.jsonObject
                                            val (sid, assembled) = uploads.claim(source["bytes"])
                                            assertEquals(3U, sid, "Replayed upload on resumed session must use next odd stream ID")
                                            assertArrayEquals(payload, assembled)
                                            sendJson(
                                                sMem,
                                                ch,
                                                jsonObj(
                                                    "type" to "response",
                                                    "id" to obj.int("id")!!,
                                                    "result" to jsonObj(
                                                        "id" to "att-resumed",
                                                        "type" to "image",
                                                        "name" to source.str("name")!!,
                                                        "mimeType" to source.str("mimeType")!!,
                                                        "size" to assembled.size,
                                                    ),
                                                ),
                                            )
                                        }
                                        "ping" -> sendJson(sMem, ch, pongMessage())
                                    }
                                }
                                null -> Unit
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }

            val attachment = withTimeout(5_000L) {
                HostClient(channel).addAttachment(payload, "image/jpeg", "resumed.jpg", null)
            }
            assertEquals("att-resumed", attachment.id)
            assertEquals(payload.size.toLong(), attachment.size)
            assertEquals(2, attempts.get())
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }
}
