package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.agentInboxListResponse
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.bots
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.client.usageSummary
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentInboxListStatus
import com.anzhiyu.yuyucode.kit.model.UsageScope
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * End-to-end tests for conditional list revalidation (`list-etag`) over real [RemoteChannel],
 * [NoiseHandshake], [NoiseChannel], [RawDeflate], and [MemoryTransport].
 */
class ConditionalListChannelTest {

    private val canonicalJson = Json {
        isLenient = false
        encodeDefaults = true
        explicitNulls = true
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val chars = CharArray(digest.size * 2)
        val hex = "0123456789abcdef"
        for (i in digest.indices) {
            val v = digest[i].toInt() and 0xFF
            chars[i * 2] = hex[v ushr 4]
            chars[i * 2 + 1] = hex[v and 0x0F]
        }
        return String(chars)
    }

    private fun canonicalUtf8(element: JsonElement): ByteArray =
        canonicalJson.encodeToString(JsonElement.serializer(), NoiseChannel.sortKeys(element)).toByteArray(Charsets.UTF_8)

    private class CountingTransport(
        private val delegate: Transport,
        val sentBytes: AtomicLong = AtomicLong(0L),
        val receivedBytes: AtomicLong = AtomicLong(0L),
    ) : Transport {
        override fun send(message: ByteArray) {
            sentBytes.addAndGet(message.size.toLong())
            delegate.send(message)
        }

        override suspend fun receive(): ByteArray {
            val frame = delegate.receive()
            receivedBytes.addAndGet(frame.size.toLong())
            return frame
        }

        override fun close() = delegate.close()

        override suspend fun drained(below: Int) = delegate.drained(below)
    }

    private class RecordedRequest(
        val connection: Int,
        val wireId: Int,
        val method: String,
        val params: JsonElement,
        val hasIfNoneMatch: Boolean,
        val ifNoneMatch: String?,
        val rawJsonBytes: ByteArray,
    )

    private class FakeHost(
        val hostKey: NoiseKeyPair = NoiseKeyPair.generate(),
        val deviceKey: NoiseKeyPair = NoiseKeyPair.generate(),
        val addr: DirectAddress = DirectAddress("203.0.113.80", 42420),
    ) {
        @Volatile var supportsListEtag: Boolean = true
        @Volatile var listEpoch: String? = "11111111-2222-3333-4444-555555555555"
        @Volatile var hostAccount: String? = null
        @Volatile var deviceId: String = "dev-1"
        @Volatile var resumeEnabled: Boolean = false
        @Volatile var streamOverBytes: Int = 65_536

        val connections = AtomicInteger(0)
        val receivedHellos = CopyOnWriteArrayList<JsonObject>()
        val receivedRequests = CopyOnWriteArrayList<RecordedRequest>()
        val downlinkBytesPerConnection = CopyOnWriteArrayList<AtomicLong>()
        val pongBytesPerConnection = CopyOnWriteArrayList<AtomicLong>()
        val activeServerTransport = AtomicReference<Transport?>(null)
        val activeChannel = AtomicReference<NoiseChannel?>(null)
        val jobs = Collections.synchronizedList(mutableListOf<Job>())
        private val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

        @Volatile
        var customHandler: (suspend (conn: Int, req: JsonObject, send: (JsonObject) -> Unit, sendBytes: (UInt, ByteArray, Int) -> Unit, close: () -> Unit) -> Boolean)? = null

        private val answersLock = Any()
        private val answers = HashMap<String, (JsonElement) -> JsonElement>()

        fun setAnswer(method: String, provider: (JsonElement) -> JsonElement) {
            synchronized(answersLock) { answers[method] = provider }
        }

        fun setAnswer(method: String, value: JsonElement) {
            setAnswer(method) { value }
        }

        fun dropCurrent() {
            activeServerTransport.get()?.close()
        }

        fun sendClosing(reason: ClosingReason) {
            val tr = activeServerTransport.get() ?: return
            val ch = activeChannel.get() ?: return
            synchronized(ch) {
                for (frame in ch.seal(NoiseChannel.Message.Json(jsonObj("type" to "closing", "reason" to reason.rawValue)))) {
                    tr.send(frame)
                }
            }
            tr.close()
        }

        fun emitEvent(event: JsonObject) {
            val tr = activeServerTransport.get() ?: return
            val ch = activeChannel.get() ?: return
            synchronized(ch) {
                for (frame in ch.seal(NoiseChannel.Message.Json(jsonObj("type" to "event", "event" to event)))) {
                    tr.send(frame)
                }
            }
        }

        fun createChannel(
            clientProvider: () -> ClientInfo = {
                ClientInfo(kind = "android", version = "0.0.42", platform = "android 15")
            },
            timing: RemoteChannel.Timing = RemoteChannel.Timing(
                attemptMs = 2_000L,
                backoffMs = 20L,
                maxBackoffMs = 60L,
                quietMs = 60_000L,
                waitingQuietMs = 60_000L,
            ),
            canonicalJson: Json,
            sha256: (ByteArray) -> String,
        ): RemoteChannel {
            val host = KnownHost(
                name = "Bench Studio",
                publicKey = hostKey.publicKey,
                addresses = listOf(addr),
                platform = "darwin",
                version = "0.2.0",
            )
            return RemoteChannel(
                host = host,
                clientProvider = clientProvider,
                deviceKey = { deviceKey },
                timing = timing,
                connect = {
                    val connIndex = connections.incrementAndGet()
                    val (cMem, sMemRaw) = MemoryTransport.pair()
                    val counter = AtomicLong(0L)
                    val pongCounter = AtomicLong(0L)
                    downlinkBytesPerConnection.add(counter)
                    pongBytesPerConnection.add(pongCounter)
                    val sMem = CountingTransport(sMemRaw, sentBytes = counter)
                    activeServerTransport.set(sMem)
                    val job = serverScope.launch {
                        try {
                            val hs = NoiseHandshake(
                                pattern = NoisePattern.IK,
                                role = NoiseHandshake.Role.Responder { true },
                                staticKey = hostKey,
                            )
                            hs.readMessage(sMem.receive())
                            sMem.send(hs.writeMessage())
                            val ch = NoiseChannel(hs.split())
                            activeChannel.set(ch)

                            fun sendJson(obj: JsonObject) = synchronized(ch) {
                                for (frame in ch.seal(NoiseChannel.Message.Json(obj))) {
                                    sMem.send(frame)
                                }
                            }

                            fun sendBytes(sid: UInt, data: ByteArray, chunkSize: Int) = synchronized(ch) {
                                var off = 0
                                while (off < data.size) {
                                    val end = minOf(off + chunkSize, data.size)
                                    val part = data.copyOfRange(off, end)
                                    for (frame in ch.seal(NoiseChannel.Message.Bytes(sid, part))) {
                                        sMem.send(frame)
                                    }
                                    off = end
                                }
                            }

                            val hello = (ch.open(sMem.receive()) as NoiseChannel.Message.Json).value as JsonObject
                            receivedHellos.add(hello)
                            val resumeReq = hello["resume"] as? JsonObject

                            val feats = mutableListOf(RESPONSE_STREAM_FEATURE, BYTES_FEATURE)
                            if (supportsListEtag) feats.add(LIST_ETAG_FEATURE)
                            val welcomeMap = LinkedHashMap<String, JsonElement>()
                            welcomeMap["type"] = JsonPrimitive("welcome")
                            welcomeMap["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
                            welcomeMap["host"] = jsonObj("name" to "Bench Studio", "platform" to "darwin", "version" to "0.2.0")
                            welcomeMap["features"] = JsonArray(feats.map { JsonPrimitive(it) })
                            welcomeMap["terminal"] = JsonPrimitive(true)
                            welcomeMap["addresses"] = JsonArray(listOf(jsonObj("host" to addr.host, "port" to addr.port)))
                            welcomeMap["device"] = jsonObj("id" to deviceId, "name" to "Pixel")
                            hostAccount?.let { welcomeMap["account"] = JsonPrimitive(it) }
                            listEpoch?.let { welcomeMap["listEpoch"] = JsonPrimitive(it) }
                            if (resumeEnabled) {
                                welcomeMap["resume"] = JsonPrimitive("tok_resume_$connIndex")
                                if (resumeReq != null) {
                                    welcomeMap["resumed"] = jsonObj("request" to 0)
                                }
                            }
                            sendJson(JsonObject(welcomeMap))

                            var nextStream = 2U
                            while (true) {
                                val opened = ch.open(sMem.receive()) as? NoiseChannel.Message.Json ?: continue
                                val msg = opened.value as? JsonObject ?: continue
                                when (msg.str("type")) {
                                    "ping" -> {
                                        val before = counter.get()
                                        sendJson(pongMessage())
                                        pongCounter.addAndGet(counter.get() - before)
                                    }
                                    "request" -> {
                                        val wireId = msg.int("id") ?: continue
                                        val method = msg.str("method") ?: continue
                                        val params = msg["params"] ?: jsonObj()
                                        val rawBytes = canonicalJson.encodeToString(
                                            JsonElement.serializer(),
                                            NoiseChannel.sortKeys(msg),
                                        ).toByteArray(Charsets.UTF_8)
                                        val hasCond = "ifNoneMatch" in msg
                                        val cond = msg.str("ifNoneMatch")
                                        receivedRequests.add(
                                            RecordedRequest(
                                                connection = connIndex,
                                                wireId = wireId,
                                                method = method,
                                                params = params,
                                                hasIfNoneMatch = hasCond,
                                                ifNoneMatch = cond,
                                                rawJsonBytes = rawBytes,
                                            ),
                                        )

                                        val handled = customHandler?.invoke(
                                            connIndex,
                                            msg,
                                            ::sendJson,
                                            ::sendBytes,
                                            { sMem.close() },
                                        ) == true
                                        if (handled) continue

                                        val provider = synchronized(answersLock) { answers[method] }
                                        val result = provider?.invoke(params) ?: jsonObj()
                                        val rawResult = canonicalJson.encodeToString(
                                            JsonElement.serializer(),
                                            NoiseChannel.sortKeys(result),
                                        ).toByteArray(Charsets.UTF_8)

                                        val conditional = supportsListEtag && method in ListAnswers.METHODS && cond != null && cond.length <= 64
                                        val etag = if (conditional) sha256(rawResult) else null
                                        if (etag != null && cond == etag) {
                                            sendJson(
                                                jsonObj(
                                                    "type" to "response",
                                                    "id" to wireId,
                                                    "notModified" to true,
                                                    "etag" to etag,
                                                ),
                                            )
                                            continue
                                        }
                                        if (rawResult.size > streamOverBytes) {
                                            val sid = nextStream
                                            nextStream += 2U
                                            val compressed = RawDeflate.deflate(rawResult)
                                            val header = LinkedHashMap<String, JsonElement>()
                                            header["type"] = JsonPrimitive("response.stream")
                                            header["id"] = JsonPrimitive(wireId)
                                            header["stream"] = JsonPrimitive(sid.toLong())
                                            header["size"] = JsonPrimitive(compressed.size)
                                            header["encoding"] = JsonPrimitive("deflate")
                                            if (etag != null) header["etag"] = JsonPrimitive(etag)
                                            sendJson(JsonObject(header))
                                            sendBytes(sid, compressed, RemoteChannel.BYTES_PER_FRAME)
                                            sendJson(streamEndMessage(sid))
                                        } else {
                                            val resp = LinkedHashMap<String, JsonElement>()
                                            resp["type"] = JsonPrimitive("response")
                                            resp["id"] = JsonPrimitive(wireId)
                                            resp["result"] = result
                                            if (etag != null) resp["etag"] = JsonPrimitive(etag)
                                            sendJson(JsonObject(resp))
                                        }
                                    }
                                }
                            }
                        } catch (_: Throwable) {
                        }
                    }
                    jobs.add(job)
                    cMem
                },
            )
        }

        fun stop() {
            activeServerTransport.get()?.close()
            jobs.forEach { it.cancel() }
            serverScope.cancel()
        }
    }

    private suspend fun awaitConnection(channel: RemoteChannel, expectedCount: Int) {
        withTimeout(5_000L) {
            channel.computerLiveConnection.first { (it ?: 0) >= expectedCount }
        }
    }

    @Test
    fun `first full fetch with etag, reconnect notModified hit, changed value refresh, and event ordering`(): Unit = runBlocking {
        val fake = FakeHost()
        var routinesVersion = 1
        fake.setAnswer("bots.list", jsonObj("bots" to JsonArray(emptyList()), "requests" to JsonArray(emptyList()), "channels" to JsonArray(emptyList())))
        fake.setAnswer("routines.list") {
            // Exceed 64 KiB to exercise deflated response.stream with etag
            val filler = "routine-v$routinesVersion-payload-".repeat(2500)
            buildJsonObject {
                put("routines", JsonArray(listOf(
                    buildJsonObject {
                        put("id", "rt-1")
                        put("name", "Nightly v$routinesVersion")
                        put("prompt", filler)
                        put("agentId", "claude-code")
                        put("trigger", buildJsonObject {
                            put("kind", "schedule")
                            put("schedule", buildJsonObject {
                                put("kind", "every")
                                put("minutes", 60)
                                put("from", 0.0)
                            })
                        })
                        put("enabled", true)
                    },
                )))
                put("active", JsonArray(emptyList()))
                put("timeZone", "Asia/Shanghai")
            }
        }
        fake.setAnswer("agents.list", JsonArray(listOf(jsonObj("id" to "claude-code", "name" to "Claude Code", "state" to "ready"))))
        fake.setAnswer("agents.options", JsonArray(listOf(jsonObj("agentId" to "claude-code", "config" to JsonArray(emptyList())))))
        fake.setAnswer("agentInbox.list", jsonObj("items" to JsonArray(emptyList()), "muted" to JsonArray(emptyList())))
        fake.setAnswer("artifacts.list") { params ->
            val deleted = (params as? JsonObject)?.get("deleted") == JsonPrimitive(true)
            JsonArray(
                listOf(
                    jsonObj(
                        "id" to if (deleted) "art-del" else "art-live",
                        "title" to if (deleted) "Trashed" else "Live",
                        "project" to "/work/repo",
                        "type" to "document",
                        "version" to 1,
                        "updatedAt" to 1.0,
                    ),
                ),
            )
        }
        fake.setAnswer("usage.summary") { params ->
            val scope = params.str("scope") ?: "computer"
            jsonObj(
                "days" to JsonArray(emptyList()),
                "clock" to JsonArray(emptyList()),
                "models" to JsonArray(emptyList()),
                "projects" to JsonArray(emptyList()),
                "sources" to jsonObj(),
                "agents" to JsonArray(listOf(JsonPrimitive(scope))),
            )
        }
        fake.setAnswer("sessions.list", JsonArray(emptyList()))

        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        val client = HostClient(channel)
        try {
            channel.start()
            awaitConnection(channel, 1)

            // 1. First read across all 7 methods + 1 non-list method
            val bots1 = withTimeout(5_000L) { client.bots() }
            val routines1 = withTimeout(5_000L) { client.routines() }
            val agents1 = withTimeout(5_000L) { client.agents() }
            val options1 = withTimeout(5_000L) { client.agentOptions() }
            val inbox1 = withTimeout(5_000L) { client.agentInboxListResponse() }
            val liveArts1 = withTimeout(5_000L) { client.artifacts(deleted = false) }
            val delArts1 = withTimeout(5_000L) { client.artifacts(deleted = true) }
            val usage1 = withTimeout(5_000L) {
                client.usageSummary(listOf(1000.0), 1000.0, 2000.0, UsageScope.COMPUTER)
            }
            withTimeout(5_000L) { channel.request("sessions.list") }

            assertEquals("Nightly v1", routines1.routines.single().name)
            assertEquals("art-live", liveArts1.single().id)
            assertEquals("art-del", delArts1.single().id)

            // First reads send ifNoneMatch = ""; non-list omits it
            val conn1Reqs = fake.receivedRequests.filter { it.connection == 1 }
            assertEquals(9, conn1Reqs.size)
            for (req in conn1Reqs.dropLast(1)) {
                assertTrue(req.hasIfNoneMatch, "${req.method} must send ifNoneMatch")
                assertEquals("", req.ifNoneMatch, "First read of ${req.method} must send empty ifNoneMatch")
            }
            assertFalse(conn1Reqs.last().hasIfNoneMatch, "sessions.list must not send ifNoneMatch")

            // 2. Ordinary disconnect & reconnect (same listEpoch) keeps cache
            fake.dropCurrent()
            awaitConnection(channel, 2)

            // Emit an event before reading to verify PlacedAnswer.place tracks events on notModified hit
            fake.emitEvent(jsonObj("type" to "routine.changed", "marker" to 1))
            val placedAgents = withTimeout(5_000L) { channel.requestPlaced("agents.list") }
            assertTrue((placedAgents.place ?: 0L) >= 1L, "notModified hit must preserve event ordering place")

            val bots2 = withTimeout(5_000L) { client.bots() }
            val routines2 = withTimeout(5_000L) { client.routines() }
            val agents2 = withTimeout(5_000L) { client.agents() }
            val options2 = withTimeout(5_000L) { client.agentOptions() }
            val inbox2 = withTimeout(5_000L) { client.agentInboxListResponse() }
            val liveArts2 = withTimeout(5_000L) { client.artifacts(deleted = false) }
            val delArts2 = withTimeout(5_000L) { client.artifacts(deleted = true) }
            val usage2 = withTimeout(5_000L) {
                client.usageSummary(listOf(1000.0), 1000.0, 2000.0, UsageScope.COMPUTER)
            }

            assertEquals(bots1, bots2)
            assertEquals(routines1, routines2)
            assertEquals(agents1, agents2)
            assertEquals(options1, options2)
            assertEquals(inbox1, inbox2)
            assertEquals(liveArts1, liveArts2)
            assertEquals(delArts1, delArts2)
            assertEquals(usage1, usage2)

            val conn2Reqs = fake.receivedRequests.filter { it.connection == 2 }
            for (req in conn2Reqs) {
                assertTrue(req.hasIfNoneMatch)
                assertTrue(ListAnswers.isValidEtag(req.ifNoneMatch), "Reconnect ${req.method} must send cached 64-hex etag")
            }
            val liveTag = conn2Reqs.first { it.method == "artifacts.list" && (it.params as JsonObject)["deleted"] == null }.ifNoneMatch
            val delTag = conn2Reqs.first { it.method == "artifacts.list" && (it.params as JsonObject)["deleted"] == JsonPrimitive(true) }.ifNoneMatch
            assertNotEquals(liveTag, delTag, "Different params must cache separately")

            // 3. Content changes -> host sends fresh full streamed list + new etag -> subsequent read hits new etag
            val oldRoutinesTag = conn2Reqs.first { it.method == "routines.list" }.ifNoneMatch
            routinesVersion = 2
            val routines3 = withTimeout(5_000L) { client.routines() }
            assertEquals("Nightly v2", routines3.routines.single().name)

            val routines4 = withTimeout(5_000L) { client.routines() }
            assertEquals(routines3, routines4)
            val routineTags = fake.receivedRequests.filter { it.method == "routines.list" }.map { it.ifNoneMatch }
            assertEquals(4, routineTags.size)
            assertEquals("", routineTags[0])
            assertEquals(oldRoutinesTag, routineTags[1])
            assertEquals(oldRoutinesTag, routineTags[2])
            assertTrue(ListAnswers.isValidEtag(routineTags[3]))
            assertNotEquals(oldRoutinesTag, routineTags[3])
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `computer restart with new listEpoch clears cache`(): Unit = runBlocking {
        val fake = FakeHost()
        fake.setAnswer("agents.list", JsonArray(listOf(jsonObj("id" to "claude-code", "name" to "Claude Code", "state" to "ready"))))
        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        try {
            channel.start()
            awaitConnection(channel, 1)
            withTimeout(5_000L) { channel.request("agents.list") }
            withTimeout(5_000L) { channel.request("agents.list") }
            assertTrue(ListAnswers.isValidEtag(fake.receivedRequests.last().ifNoneMatch))

            // Simulate computer restart with a new listEpoch
            fake.listEpoch = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
            fake.dropCurrent()
            awaitConnection(channel, 2)

            withTimeout(5_000L) { channel.request("agents.list") }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch)
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `account change clears cache and prevents stale writeback or cross-account notModified reuse`(): Unit = runBlocking {
        val fake = FakeHost()
        var currentAccount: String? = "acct-1"
        val gate = CompletableDeferred<Unit>()
        val inFlightReached = CompletableDeferred<Unit>()
        val mode = AtomicInteger(0)

        fake.setAnswer("agents.list", JsonArray(listOf(jsonObj("id" to "claude-code", "name" to "Claude Code", "state" to "ready"))))
        val channel = fake.createChannel(
            clientProvider = { ClientInfo(kind = "android", version = "0.0.42", platform = "android 15", account = currentAccount) },
            canonicalJson = canonicalJson,
            sha256 = ::sha256Hex,
        )
        try {
            channel.start()
            awaitConnection(channel, 1)

            // Seed cache on unbound LAN connection
            val first = withTimeout(5_000L) { channel.request("agents.list") }
            assertNotNull(first)
            withTimeout(5_000L) { channel.request("agents.list") }
            val cachedTag = checkNotNull(fake.receivedRequests.last().ifNoneMatch)
            assertTrue(ListAnswers.isValidEtag(cachedTag))

            // Hold next full response while accountChanged() runs -> stale response must not populate cache
            fake.customHandler = { _, req, send, _, _ ->
                val wireId = req.int("id")!!
                val m = mode.get()
                if (m == 1) {
                    inFlightReached.complete(Unit)
                    gate.await()
                    val fresh = JsonArray(listOf(jsonObj("id" to "codex", "name" to "Codex", "state" to "ready")))
                    send(jsonObj("type" to "response", "id" to wireId, "result" to fresh, "etag" to sha256Hex(canonicalUtf8(fresh))))
                    true
                } else if (m == 2) {
                    inFlightReached.complete(Unit)
                    gate.await()
                    send(jsonObj("type" to "response", "id" to wireId, "notModified" to true, "etag" to cachedTag))
                    true
                } else {
                    false
                }
            }

            // 1. Account switch during in-flight full response -> response returns to caller but is NOT cached
            mode.set(1)
            val staleFull = async { channel.request("agents.list") }
            withTimeout(3_000L) { inFlightReached.await() }
            currentAccount = "acct-2"
            channel.accountChanged()
            gate.complete(Unit)
            withTimeout(3_000L) { staleFull.await() }

            mode.set(0)
            fake.customHandler = null
            withTimeout(3_000L) { channel.request("agents.list") }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch, "Stale response across accountChanged must not be cached")

            // 2. Account switch while conditional request is in flight -> notModified must fail rather than reuse/retry across accounts
            val gate2 = CompletableDeferred<Unit>()
            val reached2 = CompletableDeferred<Unit>()
            val reqTag2 = AtomicReference<String?>()
            fake.customHandler = { _, req, send, _, _ ->
                reqTag2.set(req.str("ifNoneMatch"))
                reached2.complete(Unit)
                gate2.await()
                send(jsonObj("type" to "response", "id" to req.int("id")!!, "notModified" to true, "etag" to reqTag2.get()))
                true
            }
            val crossAcct = async { runCatching { channel.request("agents.list") } }
            withTimeout(3_000L) { reached2.await() }
            assertTrue(ListAnswers.isValidEtag(reqTag2.get()))
            currentAccount = "acct-3"
            channel.accountChanged()
            gate2.complete(Unit)
            val outcome = withTimeout(3_000L) { crossAcct.await() }
            assertTrue(outcome.isFailure, "Cross-account notModified must fail")
            val err = outcome.exceptionOrNull() as? HostRpcException
            assertNotNull(err)
            assertEquals(HostRpcException.REASON_MALFORMED_RESPONSE, err!!.reason)

            // 3. Reconnect with a different welcome.account clears live cache
            fake.customHandler = null
            withTimeout(3_000L) { channel.request("agents.list") }
            withTimeout(3_000L) { channel.request("agents.list") }
            assertTrue(ListAnswers.isValidEtag(fake.receivedRequests.last().ifNoneMatch))
            fake.hostAccount = "acct-3"
            fake.dropCurrent()
            awaitConnection(channel, 2)
            withTimeout(3_000L) { channel.request("agents.list") }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch)

            // 4. Closing with REMOVED clears cache and ends channel
            withTimeout(3_000L) { channel.request("agents.list") }
            assertTrue(ListAnswers.isValidEtag(fake.receivedRequests.last().ifNoneMatch))
            fake.sendClosing(ClosingReason.REMOVED)
            withTimeout(3_000L) {
                channel.connectionState.first { it is ConnectionState.Failed && it.reason == ClosingReason.REMOVED }
            }
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `losing list-etag capability on reconnect or quiet resume disables conditional mode and clears cache`(): Unit = runBlocking {
        val fake = FakeHost()
        fake.resumeEnabled = true
        fake.setAnswer("bots.list", jsonObj("bots" to JsonArray(emptyList()), "requests" to JsonArray(emptyList()), "channels" to JsonArray(emptyList())))
        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        try {
            channel.start()
            awaitConnection(channel, 1)
            withTimeout(3_000L) { channel.request("bots.list") }
            withTimeout(3_000L) { channel.request("bots.list") }
            assertTrue(ListAnswers.isValidEtag(fake.receivedRequests.last().ifNoneMatch))

            // Quiet resume drops list-etag -> must immediately disable and omit ifNoneMatch
            fake.supportsListEtag = false
            fake.dropCurrent()
            awaitConnection(channel, 2)
            withTimeout(3_000L) { channel.request("bots.list") }
            assertFalse(fake.receivedRequests.last().hasIfNoneMatch, "Must omit ifNoneMatch once list-etag disappears")

            // Re-enabling list-etag on next welcome starts from empty cache (proving old cache was cleared)
            fake.supportsListEtag = true
            fake.dropCurrent()
            awaitConnection(channel, 3)
            withTimeout(3_000L) { channel.request("bots.list") }
            assertTrue(fake.receivedRequests.last().hasIfNoneMatch)
            assertEquals("", fake.receivedRequests.last().ifNoneMatch)
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `legacy host without list-etag gets byte-for-byte identical hello and requests`(): Unit = runBlocking {
        val fake = FakeHost()
        fake.supportsListEtag = false
        fake.listEpoch = null
        fake.setAnswer("routines.list", jsonObj("routines" to JsonArray(emptyList()), "active" to JsonArray(emptyList())))
        fake.setAnswer("artifacts.list", JsonArray(emptyList()))
        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        try {
            channel.start()
            awaitConnection(channel, 1)
            withTimeout(3_000L) { channel.request("routines.list", jsonObj()) }
            withTimeout(3_000L) { channel.request("artifacts.list", jsonObj("deleted" to true)) }

            val hello = fake.receivedHellos.single()
            val helloFeatures = hello["features"]!!.jsonArray.map { it.toString().trim('"') }
            assertFalse(LIST_ETAG_FEATURE in helloFeatures, "hello.features must not carry list-etag")

            val req1 = fake.receivedRequests[0]
            val req2 = fake.receivedRequests[1]
            assertFalse(req1.hasIfNoneMatch)
            assertFalse(req2.hasIfNoneMatch)
            assertArrayEquals(
                """{"id":1,"method":"routines.list","params":{},"type":"request"}""".toByteArray(Charsets.UTF_8),
                req1.rawJsonBytes,
            )
            assertArrayEquals(
                """{"id":2,"method":"artifacts.list","params":{"deleted":true},"type":"request"}""".toByteArray(Charsets.UTF_8),
                req2.rawJsonBytes,
            )
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `wrong notModified tag retries once unconditionally and second bad reply errors without empty list`(): Unit = runBlocking {
        val fake = FakeHost()
        val initialArts = JsonArray(listOf(jsonObj("id" to "art-1", "title" to "Spec", "project" to "/work/repo", "type" to "document", "version" to 1, "updatedAt" to 1.0)))
        val refreshedArts = JsonArray(listOf(jsonObj("id" to "art-2", "title" to "Updated", "project" to "/work/repo", "type" to "document", "version" to 2, "updatedAt" to 2.0)))
        fake.setAnswer("artifacts.list", initialArts)
        fake.setAnswer("agentInbox.list", jsonObj("items" to JsonArray(emptyList())))

        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        val client = HostClient(channel)
        try {
            channel.start()
            awaitConnection(channel, 1)

            // Seed artifacts cache
            val seed = withTimeout(3_000L) { client.artifacts() }
            assertEquals("art-1", seed.single().id)

            // 1. Host replies notModified with wrong etag -> client retries ONCE without ifNoneMatch -> succeeds
            val beforeRetryCount = fake.receivedRequests.size
            fake.customHandler = { _, req, send, _, _ ->
                val wireId = req.int("id")!!
                if ("ifNoneMatch" in req) {
                    send(jsonObj("type" to "response", "id" to wireId, "notModified" to true, "etag" to "f".repeat(64)))
                } else {
                    send(jsonObj("type" to "response", "id" to wireId, "result" to refreshedArts))
                }
                true
            }
            val recovered = withTimeout(3_000L) { client.artifacts() }
            assertEquals("art-2", recovered.single().id)
            val pair = fake.receivedRequests.subList(beforeRetryCount, fake.receivedRequests.size)
            assertEquals(2, pair.size)
            assertTrue(pair[0].hasIfNoneMatch)
            assertFalse(pair[1].hasIfNoneMatch, "Unconditional retry must omit ifNoneMatch")
            assertNotEquals(pair[0].wireId, pair[1].wireId)

            // 2. Host replies notModified TWICE -> fails with HostRpcException (never becomes empty artifacts list)
            val beforeDoubleBad = fake.receivedRequests.size
            fake.customHandler = { _, req, send, _, _ ->
                send(jsonObj("type" to "response", "id" to req.int("id")!!, "notModified" to true, "etag" to "0".repeat(64)))
                true
            }
            val doubleErr = assertThrows(HostRpcException::class.java) {
                runBlocking { withTimeout(3_000L) { client.artifacts() } }
            }
            assertEquals(HostRpcException.REASON_MALFORMED_RESPONSE, doubleErr.reason)
            assertEquals(2, fake.receivedRequests.size - beforeDoubleBad, "Must retry exactly once")

            // 3. Missing result field without notModified on conditional list fails instead of becoming empty inbox list
            fake.customHandler = { _, req, send, _, _ ->
                send(jsonObj("type" to "response", "id" to req.int("id")!!))
                true
            }
            val missingResultErr = assertThrows(HostRpcException::class.java) {
                runBlocking { withTimeout(3_000L) { client.agentInboxListResponse(AgentInboxListStatus.ALL) } }
            }
            assertEquals(HostRpcException.REASON_MALFORMED_RESPONSE, missingResultErr.reason)
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `half-received stream disconnect, cancel, truncation, or corrupt deflate never caches`(): Unit = runBlocking {
        val fake = FakeHost()
        val big = jsonObj("routines" to JsonArray(emptyList()), "active" to JsonArray(emptyList()), "pad" to "x".repeat(70_000))
        val raw = canonicalUtf8(big)
        val compressed = RawDeflate.deflate(raw)
        val validTag = sha256Hex(raw)
        val scenario = AtomicInteger(0)
        val nextSid = AtomicInteger(2)

        fake.customHandler = { _, req, send, sendBytes, close ->
            val wireId = req.int("id")!!
            val sid = nextSid.getAndAdd(2).toUInt()
            when (scenario.get()) {
                1 -> {
                    // Disconnect halfway through stream
                    send(jsonObj("type" to "response.stream", "id" to wireId, "stream" to sid.toLong(), "size" to compressed.size, "encoding" to "deflate", "etag" to validTag))
                    sendBytes(sid, compressed.copyOfRange(0, compressed.size / 2), 1024)
                    close()
                    true
                }
                2 -> {
                    // Truncated stream.end (wrong byte count)
                    send(jsonObj("type" to "response.stream", "id" to wireId, "stream" to sid.toLong(), "size" to compressed.size, "encoding" to "deflate", "etag" to validTag))
                    sendBytes(sid, compressed.copyOfRange(0, compressed.size / 2), 1024)
                    send(streamEndMessage(sid))
                    true
                }
                3 -> {
                    // Corrupt deflate bytes
                    val bad = byteArrayOf(0x01, 0x02, 0x03, 0x04)
                    send(jsonObj("type" to "response.stream", "id" to wireId, "stream" to sid.toLong(), "size" to bad.size, "encoding" to "deflate", "etag" to validTag))
                    sendBytes(sid, bad, 4)
                    send(streamEndMessage(sid))
                    true
                }
                else -> false
            }
        }
        fake.setAnswer("routines.list", big)

        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        try {
            channel.start()
            awaitConnection(channel, 1)

            // 1. Halfway disconnect
            scenario.set(1)
            assertThrows(HostRpcException::class.java) {
                runBlocking { withTimeout(3_000L) { channel.request("routines.list") } }
            }
            awaitConnection(channel, 2)

            // 2. Truncated stream.end
            scenario.set(2)
            assertThrows(HostRpcException::class.java) {
                runBlocking { withTimeout(3_000L) { channel.request("routines.list") } }
            }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch)

            // 3. Corrupt deflate
            scenario.set(3)
            assertThrows(HostRpcException::class.java) {
                runBlocking { withTimeout(3_000L) { channel.request("routines.list") } }
            }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch)

            // 4. Normal read still sends empty ifNoneMatch because none of the failures cached
            scenario.set(0)
            withTimeout(3_000L) { channel.request("routines.list") }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch)
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `cancelled request never writes back and trimListCache evicts cleanly`(): Unit = runBlocking {
        val fake = FakeHost()
        val payload = jsonObj("bots" to JsonArray(emptyList()), "requests" to JsonArray(emptyList()), "channels" to JsonArray(emptyList()))
        val payloadTag = sha256Hex(canonicalUtf8(payload))
        val reached = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()

        fake.customHandler = { _, req, send, _, _ ->
            reached.complete(Unit)
            release.await()
            send(jsonObj("type" to "response", "id" to req.int("id")!!, "result" to payload, "etag" to payloadTag))
            true
        }
        fake.setAnswer("bots.list", payload)

        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        try {
            channel.start()
            awaitConnection(channel, 1)

            // 1. Cancel before reply arrives -> late reply must NOT populate cache
            val cancelledJob = launch(start = CoroutineStart.UNDISPATCHED) {
                channel.request("bots.list")
            }
            withTimeout(3_000L) { reached.await() }
            cancelledJob.cancel()
            cancelledJob.join()
            release.complete(Unit)

            // Synchronize with a probe so the cancelled reply has been processed by serveLoop
            fake.customHandler = null
            withTimeout(3_000L) { channel.request("probe") }

            // Next bots.list still sends empty ifNoneMatch
            withTimeout(3_000L) { channel.request("bots.list") }
            assertEquals("", fake.receivedRequests.last { it.method == "bots.list" }.ifNoneMatch)

            // 1b. Cancel mid-stream on response.stream -> late stream.end must NOT populate cache
            val bigStream = jsonObj("routines" to JsonArray(emptyList()), "active" to JsonArray(emptyList()), "pad" to "s".repeat(70_000))
            val bigRaw = canonicalUtf8(bigStream)
            val bigCompressed = RawDeflate.deflate(bigRaw)
            val bigTag = sha256Hex(bigRaw)
            val halfSent = CompletableDeferred<Unit>()
            val finishStream = CompletableDeferred<Unit>()
            fake.customHandler = { _, req, send, sendBytes, _ ->
                if (req.str("method") == "routines.list") {
                    val wireId = req.int("id")!!
                    val sid = 10U
                    send(jsonObj("type" to "response.stream", "id" to wireId, "stream" to sid.toLong(), "size" to bigCompressed.size, "encoding" to "deflate", "etag" to bigTag))
                    sendBytes(sid, bigCompressed.copyOfRange(0, bigCompressed.size / 2), 1024)
                    halfSent.complete(Unit)
                    finishStream.await()
                    sendBytes(sid, bigCompressed.copyOfRange(bigCompressed.size / 2, bigCompressed.size), 1024)
                    send(streamEndMessage(sid))
                    true
                } else {
                    false
                }
            }
            fake.setAnswer("routines.list", bigStream)
            val cancelledStreamJob = launch(start = CoroutineStart.UNDISPATCHED) {
                channel.request("routines.list")
            }
            withTimeout(3_000L) { halfSent.await() }
            cancelledStreamJob.cancel()
            cancelledStreamJob.join()
            finishStream.complete(Unit)
            fake.customHandler = null
            withTimeout(3_000L) { channel.request("probe") }
            withTimeout(3_000L) { channel.request("routines.list") }
            assertEquals("", fake.receivedRequests.last { it.method == "routines.list" }.ifNoneMatch)

            // Verify bots.list is now cached
            withTimeout(3_000L) { channel.request("bots.list") }
            assertEquals(payloadTag, fake.receivedRequests.last { it.method == "bots.list" }.ifNoneMatch)

            // 2. trimListCache clears entries -> next read sends empty ifNoneMatch
            channel.trimListCache()
            withTimeout(3_000L) { channel.request("bots.list") }
            assertEquals("", fake.receivedRequests.last { it.method == "bots.list" }.ifNoneMatch)

            // 3. trimListCache during in-flight conditional request -> notModified retries once unconditionally
            val reachedTrim = CompletableDeferred<Unit>()
            val releaseTrim = CompletableDeferred<Unit>()
            fake.customHandler = { _, req, send, _, _ ->
                if ("ifNoneMatch" in req) {
                    reachedTrim.complete(Unit)
                    releaseTrim.await()
                    send(jsonObj("type" to "response", "id" to req.int("id")!!, "notModified" to true, "etag" to payloadTag))
                    true
                } else {
                    false
                }
            }
            val inFlight = async { channel.request("bots.list") }
            withTimeout(3_000L) { reachedTrim.await() }
            channel.trimListCache()
            releaseTrim.complete(Unit)
            assertEquals(payload, withTimeout(3_000L) { inFlight.await() })
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `exceeding 4 MiB evicts least recently used entry over real channel`(): Unit = runBlocking {
        val fake = FakeHost()
        val bigText = "z".repeat(1_600_000)
        fake.setAnswer("usage.summary") { params ->
            jsonObj("page" to (params.int("page") ?: 0), "blob" to bigText)
        }
        val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
        try {
            channel.start()
            awaitConnection(channel, 1)

            // Store page 1 (~1.6 MiB) and page 2 (~1.6 MiB) -> total ~3.2 MiB
            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 1)) }
            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 2)) }

            // Re-read page 1 (notModified hit) -> page 1 is MRU, page 2 is LRU
            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 1)) }
            val tag1 = fake.receivedRequests.last().ifNoneMatch
            assertTrue(ListAnswers.isValidEtag(tag1))

            // Store page 3 (~1.6 MiB) -> exceeds 4 MiB -> evicts LRU page 2
            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 3)) }

            // Verify page 1 and page 3 stay cached while page 2 sends empty ifNoneMatch
            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 1)) }
            assertEquals(tag1, fake.receivedRequests.last().ifNoneMatch)

            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 3)) }
            assertTrue(ListAnswers.isValidEtag(fake.receivedRequests.last().ifNoneMatch))

            withTimeout(5_000L) { channel.request("usage.summary", jsonObj("page" to 2)) }
            assertEquals("", fake.receivedRequests.last().ifNoneMatch, "LRU page 2 must have been evicted")
        } finally {
            channel.stop()
            fake.stop()
        }
    }

    @Test
    fun `measures reconnect downlink bytes before and after list-etag on the same workload`(): Unit = runBlocking {
        val vocab = arrayOf(
            "alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet",
            "kilo", "lima", "mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango",
            "uniform", "victor", "whiskey", "xray", "yankee", "zulu", "build", "cache", "check", "debug",
            "deploy", "frame", "graph", "index", "merge", "model", "patch", "queue", "relay", "route",
            "scope", "shell", "stack", "state", "store", "token", "trace", "watch", "worker", "yield",
        )
        fun noiseText(seed: Long, words: Int): String {
            var s = seed
            val sb = StringBuilder(words * 10)
            for (i in 0 until words) {
                s = (s * 1_664_525L + 1_013_904_223L) and 0xFFFF_FFFFL
                if (i > 0) sb.append(' ')
                sb.append(vocab[(s % vocab.size).toInt()])
                sb.append('-')
                sb.append(((s ushr 8) and 0xFFFL).toString(16))
            }
            return sb.toString()
        }

        val workloads: List<Pair<String, JsonElement>> = listOf(
            "bots.list" to buildJsonObject {
                put("bots", JsonArray((0 until 14).map { i ->
                    buildJsonObject {
                        put("id", "bot-$i")
                        put("name", "Bot $i")
                        put("agentId", "claude-code")
                        put("instructions", noiseText(100L + i, 520))
                        put("chats", JsonArray(listOf(buildJsonObject {
                            put("id", "chat-$i")
                            put("title", "Thread $i")
                            put("updatedAt", 1_700_000_000 + i)
                        })))
                    }
                }))
                put("requests", JsonArray(emptyList()))
                put("channels", JsonArray(emptyList()))
            },
            "routines.list" to buildJsonObject {
                put("routines", JsonArray((0 until 16).map { i ->
                    buildJsonObject {
                        put("id", "rtn-$i")
                        put("name", "Routine $i")
                        put("agentId", "claude-code")
                        put("enabled", true)
                        put("prompt", noiseText(200L + i, 450))
                        put("trigger", buildJsonObject {
                            put("kind", "schedule")
                            put("schedule", buildJsonObject {
                                put("kind", "every")
                                put("minutes", 60)
                                put("from", 0)
                            })
                        })
                        put("updatedAt", 1_700_000_000 + i)
                    }
                }))
                put("active", JsonArray(emptyList()))
                put("timeZone", "Asia/Shanghai")
            },
            "agents.list" to JsonArray((0 until 6).map { i ->
                buildJsonObject {
                    put("id", "agent-$i")
                    put("name", "Agent $i")
                    put("state", "ready")
                    put("version", "1.2.$i")
                    put("notes", noiseText(300L + i, 120))
                }
            }),
            "agents.options" to JsonArray((0 until 6).map { i ->
                buildJsonObject {
                    put("agentId", "agent-$i")
                    put("config", JsonArray((0 until 8).map { j ->
                        buildJsonObject {
                            put("id", "opt-$j")
                            put("name", "Option $j")
                            put("type", "select")
                            put("value", "val-$j")
                            put("description", noiseText(400L + i * 20L + j, 30))
                        }
                    }))
                }
            }),
            "agentInbox.list" to buildJsonObject {
                put("items", JsonArray((0 until 12).map { i ->
                    buildJsonObject {
                        put("id", "inbox-$i")
                        put("status", "open")
                        put("title", "Inbox $i")
                        put("body", noiseText(500L + i, 140))
                    }
                }))
                put("muted", JsonArray(emptyList()))
            },
            "artifacts.list" to JsonArray((0 until 15).map { i ->
                buildJsonObject {
                    put("id", "art-$i")
                    put("title", "Artifact $i")
                    put("kind", "document")
                    put("version", 3)
                    put("summary", noiseText(600L + i, 260))
                }
            }),
            "usage.summary" to buildJsonObject {
                put("days", JsonArray((0 until 30).map { i ->
                    buildJsonObject {
                        put("day", i)
                        put("agentId", "claude-code")
                        put("input", 10_000 + i * 137)
                        put("output", 3_000 + i * 53)
                        put("tag", noiseText(700L + i, 120))
                    }
                }))
                put("clock", JsonArray(emptyList()))
                put("models", JsonArray(emptyList()))
                put("projects", JsonArray(emptyList()))
                put("sources", JsonObject(emptyMap()))
                put("agents", JsonArray(listOf(JsonPrimitive("claude-code"))))
            },
        )
        val snapshotPayload = buildJsonObject {
            put("session", buildJsonObject {
                put("id", "sess-1")
                put("agentId", "claude-code")
                put("status", "ready")
            })
            put("entries", JsonArray((0 until 41).map { i ->
                buildJsonObject {
                    put("id", "turn-$i")
                    put("kind", "agent")
                    put("markdown", noiseText(900L + i, 520))
                }
            }))
            put("seq", 41)
            put("older", 0)
        }

        val totalListJsonBytes = workloads.sumOf { canonicalUtf8(it.second).size }
        val snapshotJsonBytes = canonicalUtf8(snapshotPayload).size
        assertEquals(275_347, totalListJsonBytes)
        assertEquals(217_930, snapshotJsonBytes)

        suspend fun runScenario(
            enableListEtag: Boolean,
            selectedLists: List<Pair<String, JsonElement>>,
            includeSnapshot: Boolean,
        ): Triple<Long, Long, Pair<Long, Long>> {
            val fake = FakeHost()
            fake.supportsListEtag = enableListEtag
            fake.listEpoch = if (enableListEtag) "11111111-2222-3333-4444-555555555555" else null
            for ((method, value) in selectedLists) fake.setAnswer(method, value)
            fake.setAnswer("sessions.snapshot", snapshotPayload)
            val channel = fake.createChannel(canonicalJson = canonicalJson, sha256 = ::sha256Hex)
            try {
                channel.start()
                awaitConnection(channel, 1)
                for ((method, expected) in selectedLists) {
                    assertEquals(expected, withTimeout(5_000L) { channel.request(method) })
                }
                if (includeSnapshot) {
                    assertEquals(snapshotPayload, withTimeout(5_000L) { channel.request("sessions.snapshot") })
                }
                val initialDownlink = fake.downlinkBytesPerConnection[0].get()
                val initialPongs = fake.pongBytesPerConnection[0].get()

                fake.dropCurrent()
                awaitConnection(channel, 2)
                for ((method, expected) in selectedLists) {
                    assertEquals(expected, withTimeout(5_000L) { channel.request(method) })
                }
                if (includeSnapshot) {
                    assertEquals(snapshotPayload, withTimeout(5_000L) { channel.request("sessions.snapshot") })
                }
                val reconnectDownlink = fake.downlinkBytesPerConnection[1].get()
                val reconnectPongs = fake.pongBytesPerConnection[1].get()
                return Triple(initialDownlink, reconnectDownlink, initialPongs to reconnectPongs)
            } finally {
                channel.stop()
                fake.stop()
            }
        }

        // Every fresh connection performs one initial RTT check ping/pong (272 B) right after welcome.
        val (legacyListsInit, legacyListsReconnect, legacyListsPongs) =
            runScenario(enableListEtag = false, selectedLists = workloads, includeSnapshot = false)
        val (etagListsInit, etagListsReconnect, etagListsPongs) =
            runScenario(enableListEtag = true, selectedLists = workloads, includeSnapshot = false)
        assertEquals(272L to 272L, legacyListsPongs)
        assertEquals(272L to 272L, etagListsPongs)
        assertEquals(120_576L, legacyListsInit)
        assertEquals(120_576L, legacyListsReconnect)
        assertEquals(120_832L, etagListsInit)
        assertEquals(2_752L, etagListsReconnect)

        val (legacyAllInit, legacyAllReconnect, legacyAllPongs) =
            runScenario(enableListEtag = false, selectedLists = workloads, includeSnapshot = true)
        val (etagAllInit, etagAllReconnect, etagAllPongs) =
            runScenario(enableListEtag = true, selectedLists = workloads, includeSnapshot = true)
        assertEquals(272L to 272L, legacyAllPongs)
        assertEquals(272L to 272L, etagAllPongs)
        assertEquals(194_863L, legacyAllInit)
        assertEquals(194_863L, legacyAllReconnect)
        assertEquals(195_119L, etagAllInit)
        assertEquals(77_039L, etagAllReconnect)

        val routinesOnly = listOf(workloads.first { it.first == "routines.list" })
        val (legacyRoutinesInit, legacyRoutinesReconnect, legacyRoutinesPongs) =
            runScenario(enableListEtag = false, selectedLists = routinesOnly, includeSnapshot = false)
        val (etagRoutinesInit, etagRoutinesReconnect, etagRoutinesPongs) =
            runScenario(enableListEtag = true, selectedLists = routinesOnly, includeSnapshot = false)
        assertEquals(272L to 272L, legacyRoutinesPongs)
        assertEquals(272L to 272L, etagRoutinesPongs)
        assertEquals(33_920L, legacyRoutinesInit)
        assertEquals(33_920L, legacyRoutinesReconnect)
        assertEquals(34_176L, etagRoutinesInit)
        assertEquals(1_120L, etagRoutinesReconnect)
    }
}
